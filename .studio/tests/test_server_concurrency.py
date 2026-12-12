# SPDX-License-Identifier: GPL-3.0-or-later
"""Per-resource locking, the bounded request pool and the job event stream of the loopback server (#83)."""
import json
import socket
import threading
import time
import urllib.request

import pytest

import legacy_equivalence as harness
from tools import mia_core, mia_http
from test_engine_executor import client, free_port

PROJECT = harness.PROJECT


@pytest.fixture
def served(tmp_path, monkeypatch):
    port = free_port()
    instance = mia_http.make_server(port)   # reads the application's own version before the fixture moves it
    harness.install(tmp_path, monkeypatch)
    threading.Thread(target=instance.serve_forever, daemon=True).start()
    yield port, client(port)
    instance.shutdown()
    instance.server_close()


def test_lock_keys_follow_the_operation_effect():
    assert mia_http.lock_key("jobs", {}) is None
    assert mia_http.lock_key("composition_inspect", {"project_id": "X"}) is None
    assert mia_http.lock_key("event_add", {"project_id": "X"}) == ("project", "X")
    assert mia_http.lock_key("analysis_run", {"project_id": "X"}) == ("project", "X")
    assert mia_http.lock_key("preview", {"sound_id": "a"}) == ("workspace", None)
    assert mia_http.lock_key("no_such_operation", {}) is None   # refused by dispatch itself


def slow(monkeypatch, name, seconds, entered):
    """Make one operation take `seconds` while it holds its lock."""
    original = mia_core.dispatch

    def dispatch(operation, arguments):
        if operation == name:
            entered.set()
            time.sleep(seconds)
            return {"slow": True}
        return original(operation, arguments)

    monkeypatch.setattr(mia_core, "dispatch", dispatch)


def test_reads_and_other_projects_do_not_wait_for_a_slow_change(served, monkeypatch):
    port, operation = served
    entered = threading.Event()
    slow(monkeypatch, "event_add", 1.5, entered)
    slow_call = threading.Thread(target=operation, args=("event_add", {"project_id": PROJECT}), daemon=True)
    slow_call.start()
    assert entered.wait(10)
    started = time.monotonic()
    status, body = operation("jobs", {})
    read = time.monotonic() - started
    status2, _ = operation("composition_inspect", {"project_id": PROJECT})
    assert status == 200 and status2 == 200 and read < 0.5, read
    # A second change to the same project waits for the first: edits of one project stay serialized.
    started = time.monotonic()
    status, body = operation("event_add", {"project_id": PROJECT})
    assert status == 200 and time.monotonic() - started > 0.5
    slow_call.join(10)


def test_a_change_waits_a_bounded_time_for_its_project(served, monkeypatch):
    port, operation = served
    monkeypatch.setattr(mia_http, "LOCK_WAIT", 0.3)
    entered = threading.Event()
    slow(monkeypatch, "event_add", 2, entered)
    threading.Thread(target=operation, args=("event_add", {"project_id": PROJECT}), daemon=True).start()
    assert entered.wait(10)
    status, body = operation("event_edit", {"project_id": PROJECT})
    assert status == 503 and body["refusal"] == "busy" and PROJECT in body["error"]


def test_parallel_reads_are_answered_without_resets(served):
    port, operation = served
    results, failures = [], []

    def call():
        started = time.monotonic()
        try:
            status, _ = operation("composition_inspect", {"project_id": PROJECT}, timeout=20)
            results.append((status, time.monotonic() - started))
        except OSError as error:
            failures.append(repr(error))

    callers = [threading.Thread(target=call, daemon=True) for _ in range(32)]
    for caller in callers:
        caller.start()
    for caller in callers:
        caller.join(30)
    assert not failures and len(results) == 32 and all(status == 200 for status, _ in results)
    assert max(seconds for _, seconds in results) < 1.0   # no 1 s SYN retransmit (#74 baseline 1.03 s)


def test_inspection_is_reused_for_an_unchanged_revision_and_recomputed_after_a_change(served):
    port, operation = served
    from tools import composition_ops
    status, first = operation("composition_inspect", {"project_id": PROJECT})
    assert status == 200 and first["result"]["revision"] in composition_ops._INSPECTED
    status, again = operation("composition_inspect", {"project_id": PROJECT})
    assert again == first
    revision = first["result"]["revision"]
    from tools import paths
    spec = paths.locate(PROJECT)
    spec.write_bytes(spec.read_bytes() + b"\n")   # other bytes, the same project
    status, after = operation("composition_inspect", {"project_id": PROJECT})
    assert status == 200 and after["result"]["revision"] != revision and after["result"]["project"] == first["result"]["project"]


def test_past_the_pool_a_connection_gets_busy_not_a_stall():
    hold = threading.Event()

    class Handler(mia_http.BaseHTTPRequestHandler):
        def do_GET(self):
            hold.wait(10)
            self.send_response(204)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = mia_http.PooledServer(("127.0.0.1", 0), Handler, threads=1, queued=1)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    try:
        sockets = []
        for _ in range(2):   # one served (held), one queued
            s = socket.create_connection(("127.0.0.1", port))
            s.sendall(b"GET / HTTP/1.0\r\n\r\n")
            sockets.append(s)
        time.sleep(0.2)
        started = time.monotonic()
        with socket.create_connection(("127.0.0.1", port), timeout=5) as extra:
            extra.sendall(b"GET / HTTP/1.0\r\n\r\n")
            reply = b""
            while chunk := extra.recv(4096):
                reply += chunk
        assert time.monotonic() - started < 2
        head, _, body = reply.partition(b"\r\n\r\n")
        assert head.startswith(b"HTTP/1.0 503") and b"Retry-After: 1" in head
        assert json.loads(body)["refusal"] == "busy"
        hold.set()
        for s in sockets:
            assert s.recv(64).startswith(b"HTTP/1.0 204")
            s.close()
    finally:
        hold.set()
        server.shutdown()
        server.server_close()


def read_event(stream):
    event = {}
    while True:
        line = stream.readline().decode()
        if not line:
            raise AssertionError("the event stream ended")
        line = line.rstrip("\n")
        if not line:
            if "data" in event:
                return event
            event = {}
            continue
        if line.startswith(":"):
            continue
        field, _, value = line.partition(": ")
        event[field] = value


def test_the_event_stream_reports_job_changes(served, monkeypatch):
    port, operation = served
    monkeypatch.setattr(mia_http, "EVENT_INTERVAL", 0.05)
    monkeypatch.setattr(mia_http, "EVENT_IDLE_INTERVAL", 0.05)
    host = f"127.0.0.1:{port}"
    request = urllib.request.Request(f"http://{host}/api/events", headers={"Host": host})
    with urllib.request.urlopen(request, timeout=10) as stream:
        assert stream.headers["Content-Type"] == "text/event-stream"
        first = read_event(stream)
        assert first["event"] == "jobs" and json.loads(first["data"]) == []
        folder = mia_core.job_root() / "mia-0000000000000001"
        folder.mkdir(parents=True)
        (folder / "job.json").write_text(json.dumps({"id": folder.name, "project": PROJECT, "revision": 1,
                                                     "source": "x", "admitted": time.time(), "worker_pid": 1,
                                                     "worker_start": "gone"}))
        (folder / "result.json").write_text(json.dumps({"state": "cancelled"}))
        update = read_event(stream)
        assert int(update["id"]) > int(first["id"])
        assert [(job["id"], job["state"]) for job in json.loads(update["data"])] == [(folder.name, "cancelled")]


def test_event_streams_are_bounded(served, monkeypatch):
    port, _ = served
    monkeypatch.setattr(mia_http, "EVENT_CLIENTS", 1)
    host = f"127.0.0.1:{port}"
    open_stream = urllib.request.urlopen(urllib.request.Request(f"http://{host}/api/events", headers={"Host": host}), timeout=10)
    try:
        with pytest.raises(urllib.error.HTTPError) as refused:
            urllib.request.urlopen(urllib.request.Request(f"http://{host}/api/events", headers={"Host": host}), timeout=10)
        assert refused.value.code == 503
    finally:
        open_stream.close()
