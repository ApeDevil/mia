# SPDX-License-Identifier: GPL-3.0-or-later
"""Heavy operations in a recycled worker process (#94).

The loopback server is a long-lived process. Operations that render previews or analyze audio load DawDreamer,
librosa, scipy and numba, and once loaded those stay for the life of the process (#74: 58 MiB idle became 241 MiB
after one measured library call). The server therefore sends those operations to a worker process that runs the
same Core dispatch, with the same transport, on its main thread, and is ended after it has been idle for a while
or has grown too large, which returns its memory to the system. The server keeps every lock it takes for the
operation while the worker runs it, so the locking and the exact-revision checks are unchanged.

Which operations go to the worker is declared in tools.operations (`in_worker`). The worker answers with the
result or with the same refusal the operation raised in process; an exception the server cannot name becomes the
usual 500. Past its deadline a worker is killed, and the caller gets the engine `deadline` refusal.

Protocol: one JSON line per request on the worker's standard input, one JSON line per answer on a private copy of
its standard output. The worker's own standard output goes to standard error (the server log), so nothing an
operation prints can corrupt an answer."""
import json
import os
import select
import subprocess
import sys
import threading
import time
import traceback

from .engine_executor import EngineRefusal, deadline_for
from .paths import STUDIO

IDLE_SECONDS = 60.0       # an idle worker is ended after this long (MIA_WORKER_IDLE)
RSS_LIMIT_MIB = 1024      # a worker larger than this after a call is ended (MIA_WORKER_RSS_MIB)
WORKERS = 2               # at most this many workers at once (MIA_WORKERS)
WAIT_SECONDS = 30.0       # how long a call waits for a free worker before the `busy` refusal
REFUSALS = {"ValueError": ValueError, "TypeError": TypeError, "KeyError": KeyError,
            "FileNotFoundError": FileNotFoundError, "FileExistsError": FileExistsError,
            "TimeoutError": TimeoutError}


def _setting(name, default, kind=float):
    try:
        value = kind(os.environ.get(name, default))
    except ValueError:
        return default
    return value if value > 0 else default


class WorkerFailure(RuntimeError):
    """The operation failed in the worker with an exception the server does not report as a refusal."""


def relayed(kind, message):
    """The refusal the operation raised in the worker, with exactly its message (KeyError included)."""
    base = REFUSALS[kind]
    cls = type(kind, (base,), {"__str__": lambda self: message, "__module__": base.__module__})
    return cls(message)


class Worker:
    def __init__(self):
        environment = {**os.environ, "MIA_OP_WORKER": "1"}
        self.process = subprocess.Popen(
            [sys.executable, *(["-B"] if sys.flags.dont_write_bytecode else []), "-m", "tools.op_worker"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=None, cwd=STUDIO, env=environment,
            start_new_session=True)
        self.idle_since = time.monotonic()
        self.calls = 0

    def alive(self):
        return self.process.poll() is None

    def rss_mib(self):
        try:
            with open(f"/proc/{self.process.pid}/status") as status:
                for line in status:
                    if line.startswith("VmRSS:"):
                        return int(line.split()[1]) / 1024
        except (OSError, ValueError):
            pass
        return 0.0

    def call(self, request, deadline):
        self.process.stdin.write(json.dumps(request, allow_nan=False).encode() + b"\n")
        self.process.stdin.flush()
        stream = self.process.stdout
        end = time.monotonic() + deadline
        while True:
            remaining = end - time.monotonic()
            if remaining <= 0:
                raise EngineRefusal("deadline", f"deadline: {request['operation']} did not finish within "
                                                f"{deadline:g} s; the worker was stopped. Try again.")
            ready, _, _ = select.select([stream], [], [], min(remaining, 1.0))
            if ready:
                line = stream.readline()
                if not line:
                    raise WorkerFailure(f"the worker for {request['operation']} exited "
                                        f"({self.process.poll()}) before it answered")
                return json.loads(line)

    def stop(self):
        try:
            self.process.stdin.close()
        except OSError:
            pass
        try:
            self.process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            self.kill()

    def kill(self):
        try:
            os.killpg(self.process.pid, 9)
        except OSError:
            self.process.kill()
        self.process.wait()


class WorkerPool:
    """At most WORKERS worker processes, each running one call at a time; idle ones are ended by a reaper."""

    def __init__(self, workers=None, idle=None, rss_limit=None):
        self.limit = workers or int(_setting("MIA_WORKERS", WORKERS, int))
        self.idle = idle or _setting("MIA_WORKER_IDLE", IDLE_SECONDS)
        self.rss_limit = rss_limit or _setting("MIA_WORKER_RSS_MIB", RSS_LIMIT_MIB)
        self._free = []
        self._count = 0
        self._closed = False
        self._condition = threading.Condition()
        self._reaper = None

    def _acquire(self):
        with self._condition:
            end = time.monotonic() + WAIT_SECONDS
            while True:
                if self._closed:
                    raise EngineRefusal("busy", "busy: Mia is stopping")
                while self._free:
                    worker = self._free.pop()
                    if worker.alive():
                        return worker
                    self._count -= 1
                if self._count < self.limit:
                    self._count += 1
                    break
                remaining = end - time.monotonic()
                if remaining <= 0:
                    raise EngineRefusal("busy", "busy: every worker is still running an earlier operation. "
                                                "Try again in a moment.")
                self._condition.wait(remaining)
        try:
            worker = Worker()
        except BaseException:
            with self._condition:
                self._count -= 1
                self._condition.notify()
            raise
        self._start_reaper()
        return worker

    def _release(self, worker, keep):
        with self._condition:
            if keep and not self._closed and worker.alive():
                worker.idle_since = time.monotonic()
                self._free.append(worker)
                worker = None
            else:
                self._count -= 1
            self._condition.notify()
        if worker is not None and worker.alive():
            worker.stop()

    def call(self, operation, arguments, transport, kind="audition"):
        worker = self._acquire()
        keep = False
        try:
            answer = worker.call({"operation": operation, "arguments": arguments, "transport": transport},
                                 deadline_for(kind))
            worker.calls += 1
            keep = worker.rss_mib() <= self.rss_limit
        except BaseException:
            worker.kill()
            raise
        finally:
            self._release(worker, keep)
        if "result" in answer:
            return answer["result"]
        if "refusal" in answer:
            raise EngineRefusal(answer["refusal"], answer["message"])
        if answer.get("error") in REFUSALS:
            raise relayed(answer["error"], answer["message"])
        raise WorkerFailure(answer.get("message") or "the operation failed in the worker")

    def _start_reaper(self):
        with self._condition:
            if self._reaper is not None:
                return
            self._reaper = threading.Thread(target=self._reap, name="mia-worker-reaper", daemon=True)
            self._reaper.start()

    def _reap(self):
        while True:
            time.sleep(min(5.0, self.idle / 2))
            expired = []
            with self._condition:
                now = time.monotonic()
                for worker in list(self._free):
                    if now - worker.idle_since >= self.idle or not worker.alive():
                        self._free.remove(worker)
                        self._count -= 1
                        expired.append(worker)
                if expired:
                    self._condition.notify_all()
                if self._closed or self._count == 0:
                    self._reaper = None
            for worker in expired:
                worker.stop()
            with self._condition:
                if self._reaper is None:
                    return

    def workers(self):
        """Process ids of the running workers (for measurements and tests)."""
        with self._condition:
            return [worker.process.pid for worker in self._free]

    def close(self):
        with self._condition:
            self._closed = True
            free, self._free = self._free, []
            self._count -= len(free)
            self._condition.notify_all()
        for worker in free:
            worker.stop()


def serve():
    """The worker's loop: answer requests on standard input until it closes."""
    answers = os.fdopen(os.dup(1), "w", buffering=1)
    os.dup2(2, 1)                    # anything an operation prints goes to the log, never into an answer
    sys.stdout = sys.stderr
    from .mia_core import dispatch
    from .operations import TRANSPORT
    for line in sys.stdin.buffer:
        request = json.loads(line)
        token = TRANSPORT.set(request["transport"])
        try:
            answer = {"result": dispatch(request["operation"], request["arguments"])}
        except EngineRefusal as error:
            answer = {"refusal": error.reason, "message": str(error)}
        except tuple(REFUSALS.values()) as error:
            answer = {"error": next(name for name, kind in REFUSALS.items() if isinstance(error, kind)),
                      "message": str(error)}
        except Exception as error:
            traceback.print_exc()
            answer = {"failure": type(error).__name__, "message": str(error)}
        finally:
            TRANSPORT.reset(token)
        try:
            text = json.dumps(answer, allow_nan=False)
        except ValueError as error:
            text = json.dumps({"error": "ValueError", "message": str(error)})
        answers.write(text + "\n")


if __name__ == "__main__":
    serve()
