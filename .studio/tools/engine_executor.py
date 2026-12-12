# SPDX-License-Identifier: GPL-3.0-or-later
"""One owner thread for every in-process native engine call (DawDreamer, sfizz, Surge XT).

DawDreamer 0.9.0 can hang when consecutive renders run on different, newly created threads, which is how the
loopback server handles every request (#74). A call made on the main thread (the CLI, a render worker, a test) runs
in place, as before. A call made on any other thread is handed to one long-lived owner thread through a bounded
queue and waited for until a deadline. Past the deadline the caller gets a plain `deadline` refusal and the rest of
the operation API keeps answering; an engine call that later finishes has its result discarded. A call already
on the owner thread (an engine call nested in another) also runs in place.

Only the thread changes: the work, its inputs and its outputs are the same as a call made in place."""
import contextvars
import functools
import os
import queue
import threading
import time
from concurrent.futures import Future

QUEUE_LIMIT = 4
# Default waits, in seconds, by kind of engine work. MIA_ENGINE_DEADLINE (seconds) overrides all of them.
DEADLINES = {"preview": 120.0, "audition": 600.0, "render": 3600.0}


class EngineRefusal(RuntimeError):
    """The engine did not take or finish the call. `reason` is `deadline` or `busy`."""

    def __init__(self, reason, message):
        super().__init__(message)
        self.reason = reason


def deadline_for(kind):
    override = os.environ.get("MIA_ENGINE_DEADLINE")
    if override:
        value = float(override)
        if not 0 < value < float("inf"):
            raise ValueError("MIA_ENGINE_DEADLINE must be a positive number of seconds")
        return value
    return DEADLINES[kind]


class EngineExecutor:
    def __init__(self, limit=QUEUE_LIMIT):
        self._queue = queue.Queue(maxsize=limit)
        self._start = threading.Lock()
        self._thread = None
        self._current = None     # (label, started, deadline) of the call running on the owner thread

    @property
    def thread(self):
        return self._thread

    def _owner(self):
        while True:
            future, call, label, deadline = self._queue.get()
            try:
                # A caller that already gave up cancelled its future: skip the work entirely.
                if not future.set_running_or_notify_cancel():
                    continue
                self._current = (label, time.monotonic(), deadline)
                try:
                    future.set_result(call())
                except BaseException as error:  # handed back to the waiting caller
                    future.set_exception(error)
                finally:
                    self._current = None
            finally:
                self._queue.task_done()

    def _ensure(self):
        with self._start:
            if self._thread is None:
                self._thread = threading.Thread(target=self._owner, name="mia-engine", daemon=True)
                self._thread.start()

    def inline(self):
        """Whether a call from the current thread runs in place."""
        current = threading.current_thread()
        return current is threading.main_thread() or current is self._thread

    def stuck(self):
        """The label and age of a call still running past its own deadline, or None."""
        running = self._current
        if running is None:
            return None
        label, started, deadline = running
        age = time.monotonic() - started
        return (label, age) if age > deadline else None

    def call(self, function, *args, label="engine call", deadline=None, **kwargs):
        if self.inline():
            return function(*args, **kwargs)
        wait = deadline_for("preview") if deadline is None else deadline
        overdue = self.stuck()
        if overdue:
            raise EngineRefusal("deadline", f"deadline: the native engine is still busy with an earlier {overdue[0]} "
                                            f"({overdue[1]:.0f} s, past its deadline). Try again later or restart Mia.")
        self._ensure()
        future = Future()
        context = contextvars.copy_context()
        try:
            self._queue.put_nowait((future, functools.partial(context.run, function, *args, **kwargs), label, wait))
        except queue.Full:
            raise EngineRefusal("busy", f"busy: the native engine queue is full ({self._queue.maxsize} calls waiting). "
                                        "Try again in a moment.") from None
        try:
            return future.result(timeout=wait)
        except TimeoutError:
            future.cancel()
            raise EngineRefusal("deadline", f"deadline: the {label} did not finish within {wait:g} s; "
                                            "its result will be discarded.") from None


EXECUTOR = EngineExecutor()


def owned(kind):
    """Run the decorated engine function on the owner thread when it is called from another thread."""
    def decorate(function):
        @functools.wraps(function)
        def wrapper(*args, **kwargs):
            if EXECUTOR.inline():
                return function(*args, **kwargs)
            return EXECUTOR.call(function, *args, label=f"{kind} ({function.__name__})",
                                 deadline=deadline_for(kind), **kwargs)
        return wrapper
    return decorate
