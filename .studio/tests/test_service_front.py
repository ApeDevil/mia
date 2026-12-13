# SPDX-License-Identifier: GPL-3.0-or-later
"""The service front (#114, docs/architecture/service-front.md): the Rust process the browser, the command line and
local clients talk to, with the Python server behind it as its operation worker.

The front runs as `music ui` starts it, on a disposable workspace, next to a Python server started directly on the
same workspace, and every answer is compared: results, refusals, exit statuses and served files must not depend on
which of the two answered."""
import io
import json
import os
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import pytest

import mi_support
from tools import front_clients, mia_client
from test_daemon_cli import identity, in_process, workspace
from test_engine_executor import free_port

STUDIO = Path(__file__).resolve().parents[1]
PYTHON = sys.executable
PROJECT = mi_support.PROJECT


def front_binary():
    for candidate in (os.environ.get("MIA_ENGINE_DIR"), "/opt/mia/engine" if os.environ.get("MIA_CONTAINER") == "1" else None,
                      STUDIO / "engine/target/release"):
        if candidate and (Path(candidate) / "mia-front").is_file():
            return Path(candidate) / "mia-front"
    return None


FRONT = front_binary()
if FRONT is None:
    if os.environ.get("MIA_CONTAINER") == "1":
        raise AssertionError("the image has no service front (/opt/mia/engine/mia-front): rebuild it with mia build")
    pytest.skip("no mia-front executable outside the image (cargo build --release -p mia-front)", allow_module_level=True)


def read_until(stream, marker, timeout=60):
    deadline = time.monotonic() + timeout
    lines = []
    while time.monotonic() < deadline:
        line = stream.readline()
        if not line:
            break
        lines.append(line)
        if marker in line:
            return line
    raise AssertionError(f"no {marker!r} in {lines}")


@pytest.fixture(scope="module")
def pair(tmp_path_factory):
    """(front port, direct port, socket path, environment, front process): the front and a direct Python server on
    one disposable workspace."""
    # A workspace outside the application (the test base folder lies inside .studio in the container), so
    # operations answer instead of refusing the workspace.
    holder = tempfile.TemporaryDirectory(prefix="mia-front-", dir="/tmp")
    root = Path(holder.name)
    ws, environment = workspace(root)
    environment = {**environment, "MIA_WORKER_IDLE": "2", "MIA_CONTAINER": "0"}
    direct_port, front_port = free_port(), free_port()
    direct = subprocess.Popen([PYTHON, "-B", str(STUDIO / "tests/daemon_server.py"), str(direct_port)], cwd=STUDIO,
                              env=environment, stdout=subprocess.PIPE, text=True)
    sock = root / "run/mia/mia.sock"
    front = subprocess.Popen([str(FRONT), "--port", str(front_port), "--socket", str(sock), "--",
                              PYTHON, "-B", "-m", "tools.mia_cli", "ui"], cwd=STUDIO, env=environment,
                             stdout=subprocess.PIPE, text=True)
    try:
        assert direct.stdout.readline().strip() == "ready"
        read_until(front.stdout, "Mia front: ready")
        yield front_port, direct_port, sock, environment, front
    finally:
        for process in (front, direct):
            process.terminate()
            process.wait(10)
        holder.cleanup()


def raw(port, data):
    with socket.create_connection(("127.0.0.1", port), timeout=60) as connection:
        connection.sendall(data)
        return receive(connection)


def receive(connection):
    chunks = []
    while chunk := connection.recv(65536):
        chunks.append(chunk)
    head, _, body = b"".join(chunks).partition(b"\r\n\r\n")
    lines = head.decode("latin-1").split("\r\n")
    headers = dict(line.split(": ", 1) for line in lines[1:])
    return int(lines[0].split()[1]), headers, body


def via_socket(path, method, target, token=None, body=b"", content_type="application/json"):
    lines = [f"{method} {target} HTTP/1.1", "Host: mia"]
    if token:
        lines.append(f"Authorization: Bearer {token}")
    if body:
        lines += [f"Content-Type: {content_type}", f"Content-Length: {len(body)}"]
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(60)
        connection.connect(str(path))
        connection.sendall(("\r\n".join(lines) + "\r\n\r\n").encode() + body)
        status, headers, content = receive(connection)
    return status, json.loads(content) if headers.get("Content-Type") == "application/json" else content


def operation(name, arguments):
    return json.dumps({"operation": name, "arguments": arguments}).encode()


def session(port):
    status, content = mia_client.request(port, "GET", "/api/session", timeout=30)
    assert status == 200
    return json.loads(content)


def test_the_session_is_the_workers_for_the_public_port(pair):
    front_port, direct_port, _, environment, front = pair
    data, direct = session(front_port), session(direct_port)
    for key in ("version", "build", "runtime", "workspace", "location", "code"):
        assert data[key] == direct[key]
    assert data["workspace"] == identity(environment) and data["token"] and data["pid"] != front.pid


def test_interface_files_are_served_as_the_python_server_serves_them(pair):
    front_port, direct_port, *_ = pair
    for route in ("/", "/app.js", "/style.css", "/mia-logo.svg"):
        answers = []
        for port in (front_port, direct_port):
            status, headers, body = raw(port, f"GET {route} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n".encode())
            answers.append((status, headers["Content-Type"], headers["Content-Security-Policy"], body))
        assert answers[0] == answers[1] and answers[0][0] == 200
    for spec in ("bytes=0-9", "bytes=-5", "bytes=3-"):
        answers = [raw(port, f"GET /app.js HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nRange: {spec}\r\n\r\n".encode())
                   for port in (front_port, direct_port)]
        assert [(s, h["Content-Range"], b) for s, h, b in answers][0] == [(s, h["Content-Range"], b) for s, h, b in answers][1]
        assert answers[0][0] == 206
    # A Range the front does not take goes to the worker, which answers as it always has.
    bad = [raw(port, f"GET /app.js HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nRange: bytes=9-2\r\n\r\n".encode())[0]
           for port in (front_port, direct_port)]
    assert bad == [416, 416]


def test_refusals_and_media_errors_are_the_python_servers(pair):
    front_port, direct_port, *_ = pair
    cases = [
        lambda port: f"GET /app.js HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n".encode(),
        lambda port: f"GET /nowhere HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n".encode(),
        lambda port: f"GET /audio?project=NOPE&group=x&name=y HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n".encode(),
        lambda port: f"GET /api/front HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n".encode(),
        lambda port: (f"POST /api/operation HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\n"
                      f"Content-Length: 2\r\n\r\n{{}}").encode(),
    ]
    for case in cases:
        (s1, _, b1), (s2, _, b2) = raw(front_port, case(front_port)), raw(direct_port, case(direct_port))
        assert (s1, b1) == (s2, b2) and s1 in (403, 404)


def test_the_command_line_through_the_front_answers_like_a_new_process(pair):
    front_port, _, _, environment, _ = pair
    workspace_id = identity(environment)
    for argv in (["mia", "projects"], ["mia", "composition_inspect", json.dumps({"project_id": PROJECT})], ["mia", "jobs"],
                 ["mia", "composition_inspect", '{"project_id": "NOPE"}'], ["mia", "no_such_operation"],
                 ["mia", "event_add", json.dumps({"project_id": PROJECT, "revision": "0" * 64})]):
        out, err = io.StringIO(), io.StringIO()
        status = mia_client.run(list(argv), front_port, workspace_id, out=out, err=err)
        assert (status, out.getvalue(), err.getvalue()) == in_process(environment, *argv)


def test_the_page_operation_route_answers_like_the_python_server(pair):
    front_port, direct_port, *_ = pair
    answers = []
    for port in (front_port, direct_port):
        token = session(port)["token"]
        headers = (("Content-Type", "application/json"), ("X-Mia-Token", token), ("Origin", f"http://127.0.0.1:{port}"))
        answers.append([mia_client.request(port, "POST", "/api/operation", body, headers, timeout=60) for body in (
            operation("composition_inspect", {"project_id": PROJECT}), operation("composition_inspect", {"project": 1}),
            b"not json")])
    assert answers[0] == answers[1]
    assert [status for status, _ in answers[0]] == [200, 400, 400], answers[0]


def test_the_socket_is_private_and_needs_a_client_token(pair):
    _, _, sock, environment, _ = pair
    assert stat.S_IMODE(sock.stat().st_mode) == 0o600 and stat.S_IMODE(sock.parent.stat().st_mode) == 0o700
    status, document = via_socket(sock, "GET", "/api/session")
    assert status == 401 and document["refusal"] == "unauthorized"
    status, _ = via_socket(sock, "GET", "/api/session", token="x" * 43)
    assert status == 401


def test_socket_clients_hold_scopes(pair):
    front_port, _, sock, environment, _ = pair
    registry = front_clients.registry_path(Path(environment["MIA_STATE_ROOT"]) / "state")
    reader = front_clients.add(registry, "reader", ["read"])
    editor = front_clients.add(registry, "editor", ["read", "edit"])
    # The session without its token, and with the client's own name and scopes.
    status, document = via_socket(sock, "GET", "/api/session", token=reader)
    assert status == 200 and "token" not in document and document["client"] == {"name": "reader", "scopes": ["read"]}
    assert document["workspace"] == identity(environment)
    # A read operation answers exactly as through the loopback port.
    status, document = via_socket(sock, "POST", "/api/operation", reader, operation("composition_inspect", {"project_id": PROJECT}))
    token = session(front_port)["token"]
    expected = mia_client.send(front_port, token, "composition_inspect", {"project_id": PROJECT})[1]
    assert status == 200 and document == expected
    # An edit needs `edit`; with it, the worker's own refusal (a stale revision) comes back unchanged.
    edit = operation("event_add", {"project_id": PROJECT, "revision": "0" * 64})
    status, document = via_socket(sock, "POST", "/api/operation", reader, edit)
    assert status == 403 and document["refusal"] == "scope" and "edit" in document["error"]
    status, document = via_socket(sock, "POST", "/api/operation", editor, edit)
    assert (status, document) == tuple(mia_client.send(front_port, token, "event_add", {"project_id": PROJECT, "revision": "0" * 64}))
    status, document = via_socket(sock, "POST", "/api/operation", editor, operation("render", {"project_id": PROJECT}))
    assert status == 403 and "render" in document["error"]
    # A body the front cannot read needs every scope.
    status, document = via_socket(sock, "POST", "/api/operation", editor, b"not json")
    assert status == 403 and document["refusal"] == "scope"
    # Reads of media and events need `read`; uploads are refused on the socket.
    status, _ = via_socket(sock, "POST", "/api/audio-import?project=" + PROJECT, editor, b"x", "application/octet-stream")
    assert status == 403
    # Removing a client takes effect at once.
    front_clients.remove(registry, "reader")
    assert via_socket(sock, "GET", "/api/session", token=reader)[0] == 401


def test_the_operation_scopes_follow_the_declared_effects():
    from tools import mia_http
    from tools.operations import Effect, registry
    table = mia_http.front_table("token")
    assert set(table["scopes"]) == set(registry())
    for name, declared in registry().items():
        expected = {Effect.READ: "read", Effect.DERIVE: "read", Effect.RENDER: "render"}.get(declared.effect, "edit")
        assert table["scopes"][name] == expected
    assert table["scopes"]["composition_inspect"] == "read" and table["scopes"]["render"] == "render"
    assert set(table["static"]) >= set(mia_http.STATIC) | {"/live-graph.wasm", "/mia-logo.svg"}


def test_the_worker_ends_with_the_front(tmp_path):
    ws, environment = workspace(tmp_path)
    port = free_port()
    front = subprocess.Popen([str(FRONT), "--port", str(port), "--no-socket", "--", PYTHON, "-B", "-m", "tools.mia_cli", "ui"],
                             cwd=STUDIO, env={**environment, "MIA_CONTAINER": "0"}, stdout=subprocess.PIPE, text=True)
    try:
        read_until(front.stdout, "Mia front: ready")
        worker = session(port)["pid"]
        front.send_signal(signal.SIGTERM)
        assert front.wait(10) == 128 + signal.SIGTERM
        deadline = time.monotonic() + 10
        while Path(f"/proc/{worker}").exists() and time.monotonic() < deadline:
            time.sleep(.05)
        assert not Path(f"/proc/{worker}").exists() or "Z" in Path(f"/proc/{worker}/stat").read_text().split(")")[1][:3]
    finally:
        if front.poll() is None:
            front.kill()
            front.wait(10)


def test_the_front_refuses_a_non_loopback_bind():
    result = subprocess.run([str(FRONT), "--port", str(free_port()), "--no-socket", "--", "true"], capture_output=True,
                            text=True, env={**os.environ, "MIA_BIND_ADDRESS": "0.0.0.0", "MIA_CONTAINER": "0"})
    assert result.returncode == 2 and "loopback only" in result.stderr
