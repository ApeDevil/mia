# SPDX-License-Identifier: GPL-3.0-or-later
"""Engine owner thread (#79): native engine calls never run on a server request thread."""
import contextvars
import json
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from tools import engine_executor, mia_http, mia_sound as sound
from tools.engine_executor import EngineExecutor, EngineRefusal, owned


def on_new_thread(function, timeout=60):
    """Run function on a brand-new thread, as ThreadingHTTPServer does per request; fail instead of hanging."""
    box = {}

    def target():
        try:
            box["value"] = function()
        except BaseException as error:
            box["error"] = error

    thread = threading.Thread(target=target, daemon=True)
    thread.start()
    thread.join(timeout)
    assert not thread.is_alive(), "the call did not return (engine hang)"
    if "error" in box:
        raise box["error"]
    return box["value"]


def test_main_thread_runs_in_place_and_other_threads_share_one_owner():
    executor = EngineExecutor()
    assert executor.call(threading.current_thread) is threading.main_thread()
    assert executor.thread is None
    owners = {on_new_thread(lambda: executor.call(threading.get_ident)) for _ in range(5)}
    assert owners == {executor.thread.ident}
    # A nested engine call on the owner thread runs in place instead of waiting for itself.
    assert on_new_thread(lambda: executor.call(lambda: executor.call(threading.get_ident))) == executor.thread.ident


def test_context_results_and_errors_reach_the_caller():
    executor = EngineExecutor()
    variable = contextvars.ContextVar("transport", default="cli")

    def read():
        variable.set("browser")
        return executor.call(variable.get)

    assert on_new_thread(read) == "browser"

    def fail():
        raise ValueError("Faust preview render failed")

    with pytest.raises(ValueError, match="render failed"):
        on_new_thread(lambda: executor.call(fail))


def test_deadline_refuses_plainly_and_the_engine_recovers():
    executor = EngineExecutor()
    release = threading.Event()
    with pytest.raises(EngineRefusal) as refused:
        on_new_thread(lambda: executor.call(release.wait, 30, label="preview", deadline=.2))
    assert refused.value.reason == "deadline" and str(refused.value).startswith("deadline:")
    time.sleep(.05)
    # While the overdue call still holds the owner thread, further calls are refused at once instead of queueing.
    started = time.monotonic()
    with pytest.raises(EngineRefusal) as again:
        on_new_thread(lambda: executor.call(lambda: 1, deadline=10))
    assert again.value.reason == "deadline" and time.monotonic() - started < 1
    release.set()
    deadline = time.monotonic() + 5
    while executor.stuck() is not None and time.monotonic() < deadline:
        time.sleep(.01)
    assert on_new_thread(lambda: executor.call(lambda: "answered")) == "answered"


def test_bounded_queue_refuses_busy_and_skips_abandoned_calls():
    executor = EngineExecutor(limit=2)
    release, ran = threading.Event(), []
    first = threading.Thread(target=lambda: executor.call(release.wait, 30, deadline=30), daemon=True)
    first.start()
    while executor._current is None:
        time.sleep(.01)
    # The second call waits in the queue, gives up at its deadline and is never run.
    with pytest.raises(EngineRefusal, match="deadline"):
        on_new_thread(lambda: executor.call(ran.append, "abandoned", deadline=.1))
    third = threading.Thread(target=lambda: executor.call(ran.append, "kept", deadline=30), daemon=True)
    third.start()
    while executor._queue.qsize() < 2:   # the abandoned call keeps its slot until the owner skips it
        time.sleep(.01)
    with pytest.raises(EngineRefusal) as busy:
        on_new_thread(lambda: executor.call(ran.append, "refused", deadline=30))
    assert busy.value.reason == "busy"
    release.set()
    first.join(5), third.join(5)
    assert ran == ["kept"]


def test_deadline_override(monkeypatch):
    monkeypatch.setenv("MIA_ENGINE_DEADLINE", "2.5")
    assert engine_executor.deadline_for("render") == 2.5
    monkeypatch.setenv("MIA_ENGINE_DEADLINE", "0")
    with pytest.raises(ValueError):
        engine_executor.deadline_for("preview")


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def client(port):
    host = f"127.0.0.1:{port}"
    with urllib.request.urlopen(urllib.request.Request(f"http://{host}/api/session", headers={"Host": host}), timeout=30) as reply:
        token = json.load(reply)["token"]

    def operation(name, arguments, timeout=60):
        request = urllib.request.Request(
            f"http://{host}/api/operation", method="POST",
            data=json.dumps({"operation": name, "arguments": arguments}).encode(),
            headers={"Host": host, "Origin": f"http://{host}", "X-Mia-Token": token, "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(request, timeout=timeout) as reply:
                return reply.status, json.load(reply)
        except urllib.error.HTTPError as error:
            return error.code, json.load(error)

    return operation


@pytest.fixture
def server_process(tmp_path):
    """A real loopback server in its own process, as Mia runs it: no engine call ever made on another thread."""
    port = free_port()
    process = subprocess.Popen([sys.executable, str(Path(__file__).with_name("engine_server.py")), str(port), str(tmp_path)],
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    try:
        assert process.stdout.readline().strip() == "ready"
        yield client(port)
    finally:
        process.kill()
        process.wait(10)


def test_previews_through_the_api_never_hang(server_process, tmp_path, monkeypatch):
    """The #74 pattern: Faust previews, each on a new request thread. Before #79 four concurrent clients stalled
    the whole API after one or two previews, and back-to-back new threads hung within 3–7 calls."""
    monkeypatch.setattr(sound, "cache_location", lambda key: tmp_path / "reference" / key)
    expected = sound.preview(sound.get_sound("air-curtain"), {"frequency": 220})    # main thread, in place
    status, body = server_process("preview", {"sound_id": "air-curtain", "changes": {"frequency": 220}})
    assert status == 200 and body["result"]["sha256"] == expected["sha256"]
    for index in range(30):
        status, body = server_process("preview", {"sound_id": "air-curtain", "changes": {"frequency": 230 + index * .37}})
        assert status == 200, body
    failures, lock = [], threading.Lock()

    def concurrent(offset):
        for index in range(8):
            try:
                status, body = server_process("preview", {"sound_id": "air-curtain",
                                                          "changes": {"frequency": 260 + offset + index * .53}}, timeout=30)
            except OSError as error:      # a timed-out request: the engine hung and took the API with it
                status, body = None, repr(error)
            if status != 200:
                with lock:
                    failures.append(body)
                return

    callers = [threading.Thread(target=concurrent, args=(offset,), daemon=True) for offset in range(4)]
    for caller in callers:
        caller.start()
    for caller in callers:
        caller.join(120)
    assert not any(caller.is_alive() for caller in callers) and not failures


@pytest.fixture
def server(tmp_path, monkeypatch):
    monkeypatch.setattr(sound, "cache_location", lambda key: tmp_path / key)
    port = free_port()
    instance = mia_http.make_server(port)
    threading.Thread(target=instance.serve_forever, daemon=True).start()
    yield client(port)
    instance.shutdown()
    instance.server_close()


def test_a_stuck_engine_call_returns_deadline_and_the_api_keeps_answering(server, monkeypatch):
    release = threading.Event()
    monkeypatch.setenv("MIA_ENGINE_DEADLINE", "0.5")

    @owned("preview")
    def stuck(dsp, duration):
        release.wait(30)
        raise ValueError("released")

    monkeypatch.setattr(sound, "render_faust", stuck)
    try:
        started = time.monotonic()
        status, body = server("preview", {"sound_id": "air-curtain", "changes": {"cutoff": 4321}})
        assert status == 503 and body["refusal"] == "deadline" and time.monotonic() - started < 10
        status, body = server("library_summary", {}, timeout=10)
        assert status == 200 and body["result"]["count"] > 0
    finally:
        release.set()
