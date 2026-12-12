# SPDX-License-Identifier: GPL-3.0-or-later
"""Lazy imports, the daemon-first command line and heavy operations in worker processes (#94).

A real server runs in its own process on a disposable workspace (tests/daemon_server.py), so its worker processes
see the same workspace through the environment, exactly as `mia start` arranges it."""
import io
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

import mi_support
from tools import launcher, mia_client, mia_http, op_worker, paths
from test_engine_executor import free_port

STUDIO = Path(__file__).resolve().parents[1]
PYTHON = sys.executable
PROJECT = mi_support.PROJECT


def workspace(root):
    """A disposable separate workspace with the synthetic MI-SYNTH project, and its machine state."""
    from tools.composition import ProjectV2
    from tools.composition_ops import anchor
    ws = root / "ws"
    ws.mkdir()
    (ws / paths.MARKER).write_text("{}")
    for name in paths.CREATIVE:
        (ws / name).mkdir()
    folder = ws / "Projects" / PROJECT
    (folder / "Composition").mkdir(parents=True)
    shutil.copytree(STUDIO / "tests/fixtures/procedural-reference/Assets", folder / "Assets")
    project = ProjectV2.model_validate(mi_support.manifest()).model_dump()
    project["journal"]["anchor"] = anchor(project)
    (folder / "Composition/project.json").write_text(json.dumps(project, indent=2) + "\n")
    environment = {**os.environ, "MIA_WORKSPACE": str(ws), "MIA_STATE_ROOT": str(root / "state"),
                   "MIA_DAEMON": "0", "PYTHONDONTWRITEBYTECODE": "1"}
    environment.pop("MIA_PORT", None)
    return ws, environment


def identity(environment):
    """The instance identity the server reports for this workspace (computed by the same code, in that setup)."""
    return subprocess.run([PYTHON, "-B", "-c", "from tools import paths; print(paths.instance_identity())"],
                          cwd=STUDIO, env=environment, capture_output=True, text=True, check=True).stdout.strip()


@pytest.fixture(scope="module")
def served(tmp_path_factory):
    root = tmp_path_factory.mktemp("daemon")
    ws, environment = workspace(root)
    port = free_port()
    server = subprocess.Popen([PYTHON, "-B", str(STUDIO / "tests/daemon_server.py"), str(port)], cwd=STUDIO,
                              env={**environment, "MIA_WORKER_IDLE": "2"}, stdout=subprocess.PIPE, text=True)
    try:
        assert server.stdout.readline().strip() == "ready"
        yield port, identity(environment), environment, server
    finally:
        server.terminate()
        server.wait(10)


def worker_processes(parent):
    """Command lines of the parent's child processes (from /proc: no ps needed)."""
    found = []
    for entry in Path("/proc").iterdir():
        try:
            if entry.name.isdigit() and int((entry / "stat").read_text().rsplit(")", 1)[1].split()[1]) == parent:
                found.append((entry / "cmdline").read_bytes().replace(b"\0", b" ").decode())
        except (OSError, ValueError, IndexError):
            continue
    return " ".join(found)


def in_process(environment, *argv):
    """`music ...` without a server: a new Mia process (the CLI as it has always run)."""
    result = subprocess.run([PYTHON, "-B", "-m", "tools.mia_cli", *argv], cwd=STUDIO, env=environment,
                            capture_output=True, text=True)
    return result.returncode, result.stdout, result.stderr


def daemon(port, workspace_id, *argv):
    out, err = io.StringIO(), io.StringIO()
    status = mia_client.run(list(argv), port, workspace_id, out=out, err=err)
    return status, out.getvalue(), err.getvalue()


def test_json_paths_load_neither_numpy_nor_the_render_modules():
    code = ("import sys; from tools import mia_core, operations, mia_http; operations.registry(); "
            "mia_core.dispatch('jobs', {}); "
            "real = lambda n: n in sys.modules and type(sys.modules[n]).__name__ not in {'_Deferred', '_LazyModule'}; "
            "print(sorted(n for n in ('numpy', 'soundfile', 'scipy', 'librosa', 'dawdreamer') if real(n)))")
    result = subprocess.run([PYTHON, "-B", "-c", code], cwd=STUDIO, capture_output=True, text=True, check=True)
    assert result.stdout.strip() == "[]"


def test_a_deferred_module_is_the_real_module_once_used():
    code = ("import sys; from tools import mia_core, mia_sound, studio; import numpy, soundfile; "
            "assert type(numpy).__name__ == '_Deferred' and studio.np is numpy is sys.modules['numpy']; "
            "assert numpy.zeros(3).shape == (3,) and type(numpy).__name__ == 'module'; "
            "assert mia_sound.sf is soundfile and callable(soundfile.write) and type(soundfile).__name__ == 'module'; "
            "from numpy.linalg import norm; assert norm(numpy.ones(4)) == 2.0")
    subprocess.run([PYTHON, "-B", "-c", code], cwd=STUDIO, check=True)


@pytest.mark.parametrize("argv, expected", [
    (["mia", "jobs"], ("jobs", {})),
    (["mia", "composition_inspect", '{"project_id": "X"}'], ("composition_inspect", {"project_id": "X"})),
    (["library", "search", "air", "--kind", "voice"], ("library", {"query": "air", "kind": "voice", "project_id": None})),
    (["library", "coverage"], ("coverage", {})),
    (["experiment", "run", "s", "--values", "[1, 2]"], ("sweep", {"sound_id": "s", "parameter": "frequency", "values": [1, 2]})),
    (["sound", "variant", "s", "--name", "n", "--revision", "r", "--parameters", '{"a": 1}'],
     ("variant", {"sound_id": "s", "changes": {"a": 1}, "name": "n", "revision": "r"})),
])
def test_command_lines_mean_the_same_operations(argv, expected):
    operation, arguments, _ = mia_client.parse(argv)
    assert (operation, arguments) == expected


def test_daemon_answers_like_a_new_process(served):
    port, workspace_id, environment, _ = served
    for argv in (["mia", "projects"], ["mia", "composition_inspect", json.dumps({"project_id": PROJECT})],
                 ["mia", "time_describe", json.dumps({"project_id": PROJECT})], ["mia", "jobs"]):
        assert daemon(port, workspace_id, *argv) == in_process(environment, *argv)


def test_refusals_are_the_same(served):
    port, workspace_id, environment, _ = served
    for argv in (["mia", "composition_inspect", '{"project_id": "NOPE"}'], ["mia", "no_such_operation"],
                 ["mia", "composition_inspect", '{"project": 1}'],
                 ["mia", "event_add", json.dumps({"project_id": PROJECT, "revision": "0" * 64})]):
        status, out, err = daemon(port, workspace_id, *argv)
        expected = in_process(environment, *argv)
        assert (status, out, err) == expected and status == 2 and err


def test_a_heavy_operation_runs_in_a_worker_with_the_same_answer(served):
    port, workspace_id, environment, server = served
    argv = ["mia", "library", json.dumps({"query": "air", "measure": False})]
    assert daemon(port, workspace_id, *argv) == in_process(environment, *argv)
    assert "tools.op_worker" in worker_processes(server.pid)
    refused = ["mia", "sound", '{"sound_id": "no-such-sound"}']
    status, out, err = daemon(port, workspace_id, *refused)
    assert (status, out, err) == in_process(environment, *refused) and status == 2


def test_an_idle_worker_is_ended(served):
    port, workspace_id, _, server = served
    daemon(port, workspace_id, "mia", "library", json.dumps({"measure": False}))
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        children = worker_processes(server.pid)
        if "tools.op_worker" not in children:
            break
        time.sleep(.5)
    assert "tools.op_worker" not in children


def test_the_daemon_is_used_only_for_its_own_workspace_and_source(served, monkeypatch):
    port, workspace_id, _, _ = served
    with pytest.raises(mia_client.Fallback, match="another workspace"):
        daemon(port, "0" * 64, "mia", "jobs")
    monkeypatch.setattr(mia_client, "code_stamp", lambda root=None: "older")
    with pytest.raises(mia_client.Fallback, match="restart"):
        daemon(port, workspace_id, "mia", "jobs")
    monkeypatch.setenv("MIA_DAEMON", "0")
    with pytest.raises(mia_client.Fallback):
        daemon(port, workspace_id, "mia", "jobs")
    with pytest.raises(mia_client.Fallback, match="no Mia server"):
        mia_client.session(free_port(), workspace_id)


def test_the_command_line_needs_the_token_and_names_itself(served):
    port, _, _, _ = served
    token = json.loads(mia_client.request(port, "GET", "/api/session")[1])["token"]
    body = json.dumps({"operation": "jobs", "arguments": {}}).encode()
    base = (("Content-Type", "application/json"),)
    assert mia_client.request(port, "POST", "/api/operation", body, base + (("X-Mia-Token", token),))[0] == 403
    assert mia_client.request(port, "POST", "/api/operation", body, base + (("X-Mia-Transport", "cli"),))[0] == 403
    assert mia_client.request(port, "POST", "/api/operation", body, base + (
        ("X-Mia-Token", token), ("X-Mia-Transport", "cli"), ("Origin", "http://example.test")))[0] == 403
    assert mia_client.request(port, "POST", "/api/operation", body, base + (
        ("X-Mia-Token", token), ("X-Mia-Transport", "cli")))[0] == 200


def test_the_server_records_the_cli_transport(monkeypatch):
    from tools import mia_core
    from tools.operations import TRANSPORT
    seen = []
    monkeypatch.setattr(mia_core, "dispatch", lambda operation, arguments: seen.append(TRANSPORT.get()) or {})
    port = free_port()
    instance = mia_http.make_server(port)
    threading.Thread(target=instance.serve_forever, daemon=True).start()
    try:
        token = json.loads(mia_client.request(port, "GET", "/api/session")[1])["token"]
        assert mia_client.send(port, token, "jobs", {}) == (200, {"result": {}})
        status, _ = mia_client.request(port, "POST", "/api/operation", json.dumps(
            {"operation": "jobs", "arguments": {}}).encode(), (("Content-Type", "application/json"),
            ("X-Mia-Token", token), ("Origin", f"http://127.0.0.1:{port}")))
        assert status == 200 and seen == ["cli", "browser"]
    finally:
        instance.shutdown()
        instance.server_close()


def test_a_worker_past_its_deadline_is_stopped_and_refused(monkeypatch):
    monkeypatch.setenv("MIA_ENGINE_DEADLINE", "0.05")
    pool = op_worker.WorkerPool(workers=1)
    try:
        with pytest.raises(op_worker.EngineRefusal) as refused:
            pool.call("library", {"measure": False}, "cli")
        assert refused.value.reason == "deadline" and pool.workers() == []
    finally:
        pool.close()


def test_relayed_refusals_keep_their_type_and_message():
    error = op_worker.relayed("KeyError", "'missing'")
    assert isinstance(error, KeyError) and str(error) == "'missing'"
    assert isinstance(op_worker.relayed("FileNotFoundError", "gone"), FileNotFoundError)


def test_worker_operations_are_declared_operations():
    from tools.operations import IN_WORKER, in_worker, registry
    assert IN_WORKER <= set(registry())
    assert in_worker("library", {}) and not in_worker("library", {"kind": "voice"})
    assert in_worker("analysis_run", {"subject": {}}) and not in_worker("analysis_run", {"method": "key-candidates"})
    assert not any(in_worker(name, {}) for name in ("render", "job_cancel", "jobs", "composition_inspect", "event_add"))


def test_the_container_keeps_compiled_modules_and_knows_the_port(monkeypatch):
    for key in ("MIA_PORT", "MIA_DIFFSINGER_BANK", "MIA_PIPER_MODELS"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setattr(launcher, "SETTINGS", Path("/nonexistent/container.env"))
    monkeypatch.setattr(launcher, "source_environment", lambda: {})
    config = launcher.settings()
    options = launcher.container_options(config, "d" * 64, network="none")
    assert any(option.startswith("--env=PYTHONPYCACHEPREFIX=") for option in options)
    assert "--env=PYTHONDONTWRITEBYTECODE=" in options and f"--env=MIA_PORT={launcher.port(config)}" in options


def test_the_cached_environment_digest_matches_the_script(tmp_path):
    cache = tmp_path / "digest.json"
    first = mia_client.environment_digest(STUDIO, cache)
    assert first == launcher.environment_digest() and json.loads(cache.read_text())["digest"] == first
    assert mia_client.environment_digest(STUDIO, cache) == first
