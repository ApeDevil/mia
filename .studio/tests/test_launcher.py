# SPDX-License-Identifier: GPL-3.0-or-later
"""The host launcher's container contract, checked without running Podman."""
import os
import subprocess
from pathlib import Path

import pytest

from tools import launcher


@pytest.fixture
def config(monkeypatch):
    monkeypatch.setattr(launcher, "source_environment", lambda: {"MIA_SOURCE_COMMIT": "a" * 40})
    for key in ("MIA_PORT", "MIA_CONTAINER_NETWORK", "MIA_DIFFSINGER_BANK", "MIA_PIPER_MODELS", "MIA_MEMORY",
                "MIA_BUILD_JOBS", "MIA_PROFILE"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setattr(launcher, "SETTINGS", Path("/nonexistent/container.env"))
    return launcher.settings()


def separate(monkeypatch, tmp_path):
    """A separate workspace and machine state folder, outside the application."""
    workspace, state = tmp_path / "workspace", tmp_path / "state"
    workspace.mkdir()
    (workspace / launcher.PATHS.MARKER).write_text("{}")
    for name, value in {"LAYOUT": "separate", "WORKSPACE": workspace, "STATE_ROOT": state,
                        "CACHE": state / "cache", "STATE": state / "state"}.items():
        monkeypatch.setattr(launcher.PATHS, name, value)
    monkeypatch.setattr(launcher, "STATE", state / "state")
    return workspace, state


def test_server_runs_rootless_on_loopback_with_only_workspace_mounts(config, monkeypatch, tmp_path):
    monkeypatch.setenv("MIA_CONTAINER_NETWORK", "published")
    monkeypatch.delenv("XDG_RUNTIME_DIR", raising=False)
    monkeypatch.setattr(launcher.os, "geteuid", lambda: 1000)
    workspace, state = separate(monkeypatch, tmp_path)
    command = launcher.server_command(launcher.settings(), "d" * 64, "localhost/mia:env-dddddddddddd")
    joined = " ".join(command)
    assert "--userns=keep-id" in command and "--cap-drop=all" in command and "--read-only" in command
    assert "--publish=127.0.0.1:8765:8765" in command
    assert not any(option.startswith("--privileged") for option in command)
    volumes = [option.split("=", 1)[1] for option in command if option.startswith("--volume=")]
    modes = {volume.split(":")[0]: volume.split(":")[2] for volume in volumes}
    root = launcher.APP
    # The application is read-only; only the workspace and machine state are writable.
    expected = {str(root / ".studio"): "ro", str(root / "music"): "ro", str(workspace): "rw", str(state): "rw"}
    if (root / "Shared").is_dir():
        expected[str(root / "Shared")] = "ro"
    assert modes == expected
    assert all(volume.split(":")[0] == volume.split(":")[1] for volume in volumes), "same absolute paths inside"
    assert str(root / ".git") not in joined and str(Path.home()) + ":" not in joined
    assert f"--env=MIA_WORKSPACE={workspace}" in command and f"--env=MIA_STATE_ROOT={state}" in command
    assert f"--name={launcher.CONTAINER}" in command and "--rm" in command
    assert command[-1].endswith(f"ui --port 8765 >> {launcher.LOG} 2>&1")


def test_the_client_socket_folder_is_shared_with_the_service_front(config, monkeypatch, tmp_path):
    separate(monkeypatch, tmp_path)
    runtime = tmp_path / "run-user"
    runtime.mkdir()
    monkeypatch.setenv("XDG_RUNTIME_DIR", str(runtime))
    command = launcher.server_command(launcher.settings(), "d" * 64, "image")
    folder = runtime / "mia"
    assert f"--volume={folder}:{folder}:rw" in command and f"--env=MIA_SOCKET={folder / 'mia.sock'}" in command
    assert folder.is_dir() and (folder.stat().st_mode & 0o777) == 0o700
    assert "--env=MIA_SERVICE_FRONT=0" not in command
    monkeypatch.setenv("MIA_SERVICE_FRONT", "0")
    assert "--env=MIA_SERVICE_FRONT=0" in launcher.server_command(launcher.settings(), "d" * 64, "image")
    monkeypatch.delenv("XDG_RUNTIME_DIR")
    assert not any("MIA_SOCKET" in option for option in launcher.server_command(launcher.settings(), "d" * 64, "image"))


def test_client_commands_keep_only_token_digests(monkeypatch, tmp_path, capsys):
    from tools import front_clients
    assert front_clients.command(tmp_path, ["add", "densho", "read,render"], tmp_path / "mia.sock") == 0
    token = capsys.readouterr().out.split("\n")[1]
    registry = front_clients.registry_path(tmp_path)
    text = registry.read_text()
    assert token not in text and (registry.stat().st_mode & 0o777) == 0o600
    assert front_clients.describe(registry)[0]["scopes"] == ["read", "render"]
    assert front_clients.command(tmp_path, ["add", "densho", "read"], None) == 2      # one token per name
    assert front_clients.command(tmp_path, ["add", "Bad Name", "read"], None) == 2
    assert front_clients.command(tmp_path, ["add", "x", "admin"], None) == 2
    assert front_clients.command(tmp_path, ["remove", "densho"], None) == 0
    assert front_clients.describe(registry) == []


def test_legacy_combined_layout_keeps_its_mounts(config, monkeypatch):
    monkeypatch.setattr(launcher.PATHS, "LAYOUT", "legacy-combined")
    monkeypatch.setattr(launcher.PATHS, "WORKSPACE", launcher.APP)
    monkeypatch.setattr(launcher.PATHS, "STATE_ROOT", launcher.STUDIO)
    monkeypatch.setattr(launcher.PATHS, "CACHE", launcher.STUDIO / ".cache")
    monkeypatch.setattr(launcher.PATHS, "STATE", launcher.STUDIO / "state")
    root = launcher.APP
    assert launcher.mounts() == [(root / name, "rw") for name in launcher.LEGACY_MOUNTS] + [(root / "music", "ro")]


def test_development_and_test_mounts_are_explicit(config, monkeypatch, tmp_path):
    workspace, state = separate(monkeypatch, tmp_path)
    assert (launcher.STUDIO, "rw") in launcher.mounts(development=True)
    application = {launcher.STUDIO, launcher.PATHS.FACTORY, launcher.APP / "music"}
    assert all(mode == "ro" for path, mode in launcher.mounts() if path in application)
    assert (workspace, "rw") in launcher.mounts(development=True)
    tests = launcher.mounts(development="test")
    assert (launcher.STUDIO, "rw") in tests and all(path not in (workspace, state) for path, _ in tests)
    options = launcher.container_options(config, "d" * 64, network="none", development="test")
    assert f"--env=MIA_STATE_ROOT={launcher.TEST_STATE}" in options
    assert not any(option.startswith("--env=MIA_WORKSPACE=") for option in options)


def test_host_network_mode_keeps_the_loopback_binding(config, monkeypatch):
    monkeypatch.setenv("MIA_CONTAINER_NETWORK", "host")
    command = launcher.server_command(launcher.settings(), "d" * 64, "image")
    assert "--network=host" in command
    assert not any(option.startswith(("--publish", "--env=MIA_BIND_ADDRESS")) for option in command)


def test_models_are_mounted_read_only_and_must_exist(config, monkeypatch, tmp_path):
    (tmp_path / "Chiaki").mkdir()
    monkeypatch.setenv("MIA_DIFFSINGER_BANK", str(tmp_path / "Chiaki"))
    assert launcher.model_mounts(launcher.settings()) == [
        (tmp_path / "Chiaki", "/opt/mia/models/diffsinger/Chiaki", "ro")]
    monkeypatch.setenv("MIA_PIPER_MODELS", str(tmp_path / "missing"))
    with pytest.raises(launcher.LauncherError, match="not a directory"):
        launcher.model_mounts(launcher.settings())


def test_one_off_commands_have_no_network(config):
    options = launcher.container_options(config, "d" * 64, network="none")
    assert "--network=none" in options
    assert "--env=MIA_SOURCE_COMMIT=" + "a" * 40 in options


def test_environment_digest_covers_the_dependency_definition_only(tmp_path):
    digest = launcher.environment_digest()
    assert len(digest) == 64 and digest == launcher.environment_digest()
    script = (launcher.STUDIO / "container/environment-digest").read_text()
    for definition in ("uv.lock", "pyproject.toml", "environment/upstream-lock.json"):
        assert definition in script
    assert "tools/studio.py" not in script, "source edits must not demand an image rebuild"
    allowed = [line[1:].rstrip("/") for line in (launcher.STUDIO / ".containerignore").read_text().splitlines()
               if line.startswith("!")]
    assert allowed and all(path in script for path in allowed), "every build input is part of the digest"


def test_build_runs_independent_stages_side_by_side_only_when_the_image_is_missing(config, monkeypatch):
    calls, present = [], set()
    monkeypatch.setattr(launcher, "environment_digest", lambda: "e" * 64)
    monkeypatch.setattr(launcher, "podman_binary", lambda _config: "/usr/bin/podman")
    monkeypatch.setattr(launcher, "image_exists", lambda _config, image: image in present)
    monkeypatch.setattr(launcher, "podman", lambda *args, **kwargs: subprocess.CompletedProcess(args, 0, stdout=""))
    def run(command, **kwargs):
        if command[1:2] == ["build"]:
            calls.append(command)
            present.add(command[command.index("--tag") + 1])
        return subprocess.CompletedProcess(command, 0)
    monkeypatch.setattr(launcher.subprocess, "run", run)
    image, built = launcher.build(config, quiet=True)
    assert built and len(calls) == 1 and "--jobs=3" in calls[0] and "--target" in calls[0]
    assert launcher.build(config, quiet=True) == (image, False) and len(calls) == 1, "a current image is reused"
    assert launcher.build_jobs({"MIA_BUILD_JOBS": "1"}) == 1
    with pytest.raises(launcher.LauncherError):
        launcher.build_jobs({"MIA_BUILD_JOBS": "0"})


def test_profiles_name_their_images_and_build_their_targets(config, monkeypatch):
    """core, studio (the default, unsuffixed tag) and vocal are Containerfile targets of one definition (#105)."""
    digest = "0123456789abcdef" * 4
    assert launcher.image_name(digest, "core") == "localhost/mia:env-0123456789ab-core"
    assert launcher.image_name(digest, "vocal") == "localhost/mia:env-0123456789ab-vocal"
    assert launcher.image_name(digest, "studio") == launcher.image_name(digest) == "localhost/mia:env-0123456789ab"
    assert launcher.profile({}) == "studio"
    with pytest.raises(launcher.LauncherError, match="MIA_PROFILE"):
        launcher.profile({"MIA_PROFILE": "full"})
    containerfile = launcher.CONTAINERFILE.read_text()
    for name in launcher.PROFILES:
        assert f" AS {name}\n" in containerfile
    calls = []
    monkeypatch.setattr(launcher, "environment_digest", lambda: digest)
    monkeypatch.setattr(launcher, "podman_binary", lambda _config: "/usr/bin/podman")
    monkeypatch.setattr(launcher, "image_exists", lambda _config, image: False)
    monkeypatch.setattr(launcher, "podman", lambda *args, **kwargs: subprocess.CompletedProcess(args, 0, stdout=""))
    monkeypatch.setattr(launcher.subprocess, "run", lambda command, **kwargs: calls.append(command) or subprocess.CompletedProcess(command, 0))
    image, _ = launcher.build({**config, "MIA_PROFILE": "core"}, quiet=True)
    assert image.endswith("-core") and calls[0][calls[0].index("--target") + 1] == "core"
    options = launcher.container_options({**config, "MIA_PROFILE": "vocal"}, digest, network="none")
    assert f"--label={launcher.PROFILE_LABEL}=vocal" in options


def test_image_name_and_settings_file(tmp_path, monkeypatch):
    assert launcher.image_name("0123456789abcdef" * 4) == "localhost/mia:env-0123456789ab"
    settings = tmp_path / "container.env"
    settings.write_text("# comment\nMIA_PORT=8799\nMIA_PIPER_MODELS=\"/models/piper\"\n")
    monkeypatch.setattr(launcher, "SETTINGS", settings)
    monkeypatch.delenv("MIA_PORT", raising=False)
    monkeypatch.delenv("MIA_PIPER_MODELS", raising=False)
    values = launcher.settings()
    assert launcher.url(values) == "http://127.0.0.1:8799" and values["MIA_PIPER_MODELS"] == "/models/piper"


def test_music_entry_point_runs_directly_inside_the_container_only():
    text = (launcher.ROOT / "music").read_text()
    assert 'if [[ ${MIA_CONTAINER:-} == 1 ]]' in text and "/opt/mia/venv/bin/python" in text
    assert 'launcher.py" music "$@"' in text, "on the host every Core command goes to the container"
    assert "uv run" not in text


def test_unknown_command_lists_help(capsys):
    assert launcher.main(["frobnicate"]) == 2
    assert "mia build" in capsys.readouterr().err


def test_runtime_identity_prefers_the_launcher_source(monkeypatch):
    from tools import runtime_identity
    monkeypatch.setenv("MIA_SOURCE_COMMIT", "b" * 40)
    monkeypatch.setenv("MIA_SOURCE_MODIFIED", "1")
    assert runtime_identity.source_revision() == ("b" * 40, True)
    assert runtime_identity.source_identity()["commit"] == "b" * 10
    monkeypatch.setenv("MIA_CONTAINER", "1")
    assert runtime_identity.environment()["execution"] == "container"


def test_a_root_host_user_gets_no_user_namespace(config, monkeypatch):
    monkeypatch.setattr(launcher.os, "geteuid", lambda: 0)
    assert "--userns=keep-id" not in launcher.container_options(config, "d" * 64, network="host")


@pytest.mark.parametrize("machine_is_rootless, expected", [(False, "--user=501:20"), (True, "--userns=keep-id")])
def test_macos_publishes_the_port_and_runs_as_the_folder_owner(config, monkeypatch, machine_is_rootless, expected):
    monkeypatch.setattr(launcher.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(launcher, "rootless", lambda config: machine_is_rootless)
    for name, value in {"getuid": 501, "getgid": 20, "geteuid": 501}.items():
        monkeypatch.setattr(launcher.os, name, lambda value=value: value)
    assert launcher.network_mode(config) == "published"
    assert launcher.user_options(config) == [expected]
    options = launcher.container_options(config, "d" * 64, network="none")
    temporary = next(option for option in options if option.startswith("--env=TMPDIR=")).split("=", 2)[2]
    assert f"--mount=type=volume,destination={temporary},U=true" in options


def macos_podman(monkeypatch, tmp_path, *, machine, responds=True, containers=""):
    """A Mac whose Podman virtual machine is in the given state; returns the Podman commands that ran."""
    calls, state = [], {"machine": machine}
    def podman(_config, *args, check=True, **kwargs):
        calls.append(args)
        if args[:2] == ("machine", "inspect"):
            return subprocess.CompletedProcess(args, 0, stdout=state["machine"] + "\n")
        if args[:2] == ("machine", "start"):
            state["machine"] = "running"
        if args[0] == "ps":
            return subprocess.CompletedProcess(args, 0, stdout=containers)
        reachable = state["machine"] == "running" and responds
        absent = args[:2] == ("container", "inspect")
        return subprocess.CompletedProcess(args, 0 if reachable and not absent else 125, stdout="", stderr="")
    monkeypatch.setattr(launcher.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(launcher, "podman", podman)
    monkeypatch.setattr(launcher, "session", lambda _config: ("free", None))
    monkeypatch.setattr(launcher, "RUNTIME", tmp_path / "launcher")
    return calls


@pytest.mark.parametrize("action, code, message", [("status", 1, "Podman's virtual machine is off."),
                                                    ("stop", 0, "Mia is stopped."),
                                                    ("info", 0, '"image_built": null')])
def test_macos_reports_and_stops_without_starting_the_virtual_machine(config, monkeypatch, tmp_path, capsys,
                                                                       action, code, message):
    calls = macos_podman(monkeypatch, tmp_path, machine="stopped")
    assert launcher.main([action]) == code
    assert message in capsys.readouterr().out
    assert ("machine", "start") not in calls


def test_macos_status_says_when_the_virtual_machine_runs_without_mia(config, monkeypatch, tmp_path, capsys):
    calls = macos_podman(monkeypatch, tmp_path, machine="running")
    assert launcher.main(["status"]) == 1
    output = capsys.readouterr().out
    assert "Mia is stopped." in output and "podman machine stop" in output
    assert ("machine", "start") not in calls


def test_macos_status_does_not_call_an_unresponsive_podman_stopped(config, monkeypatch, tmp_path, capsys):
    macos_podman(monkeypatch, tmp_path, machine="running", responds=False)
    assert launcher.main(["status"]) == 1
    captured = capsys.readouterr()
    assert "did not respond" in captured.err and "Mia is stopped" not in captured.out


def test_macos_starts_the_virtual_machine_for_actions_that_need_a_container(config, monkeypatch, tmp_path):
    calls = macos_podman(monkeypatch, tmp_path, machine="stopped")
    monkeypatch.setattr(launcher, "start", lambda _config: None)
    assert launcher.main(["start"]) == 0
    assert ("machine", "start") in calls


def test_a_started_mia_ends_with_its_last_page_unless_the_settings_keep_it(config):
    option = "--env=MIA_STOP_WHEN_CLOSED=1"
    assert option in launcher.server_command(config, "d" * 64, "image")
    assert option not in launcher.server_command({**config, "MIA_STOP_WHEN_CLOSED": "0"}, "d" * 64, "image")


@pytest.mark.parametrize("containers, build, stops", [("", False, True), ("4f1d\n", False, False), ("", True, False)])
def test_macos_shuts_the_virtual_machine_down_after_mia_unless_it_has_other_work(config, monkeypatch, tmp_path,
                                                                                  containers, build, stops):
    calls = macos_podman(monkeypatch, tmp_path, machine="running", containers=containers)
    monkeypatch.setattr(launcher.subprocess, "run", lambda command, **kwargs:
                        subprocess.CompletedProcess(command, 0 if build else 1))
    assert launcher.main([launcher.MACHINE_WATCH]) == 0
    assert calls[0] == ("wait", launcher.CONTAINER)
    assert (("machine", "stop") in calls) == stops


def test_macos_leaves_a_virtual_machine_that_is_already_off_alone(config, monkeypatch, tmp_path):
    calls = macos_podman(monkeypatch, tmp_path, machine="stopped")
    assert launcher.main([launcher.MACHINE_WATCH]) == 0
    assert not {("machine", "start"), ("machine", "stop")} & set(calls)


def test_an_overlaid_workspace_reports_its_recorded_source_not_its_private_head(tmp_path, monkeypatch):
    """A workstation keeps its private Git history; the running source is the recorded public export."""
    from tools import source_record
    export, workspace = tmp_path / "export", tmp_path / "workspace"
    for root in (export, workspace):
        (root / ".studio/tools").mkdir(parents=True)
        (root / "music").write_text("#!/bin/sh\n")
        (root / ".studio/tools/core.py").write_text("VALUE = 1\n")
        (root / "README.md").write_text("not software\n")
    (workspace / ".studio/state").mkdir()
    (workspace / "README.md").write_text("workstation readme\n")
    commit = "c" * 40
    with pytest.raises(ValueError, match="40-character"):
        source_record.write(workspace, "c0ffee", export)
    record, modified = source_record.write(workspace, commit, export)
    assert not modified and record["files"] == [".studio/tools/core.py", "music"]
    monkeypatch.setattr(launcher, "ROOT", workspace)
    assert launcher.source_environment() == {"MIA_SOURCE_COMMIT": commit, "MIA_SOURCE_BRANCH": "main",
                                             "MIA_SOURCE_MODIFIED": "0", "MIA_SOURCE_KIND": "overlay"}
    (workspace / ".studio/tools/core.py").write_text("VALUE = 2\n")
    assert launcher.source_environment()["MIA_SOURCE_MODIFIED"] == "1"
    from tools import paths, runtime_identity
    monkeypatch.delenv("MIA_SOURCE_COMMIT", raising=False)
    monkeypatch.setattr(paths, "APP", workspace)
    assert runtime_identity.source_identity() == {"commit": "c" * 10, "branch": "main", "modified": True,
                                                  "installed": "overlay"}
    assert runtime_identity.source_revision() == (commit, True)
    (workspace / source_record.RECORD).unlink()
    assert "MIA_SOURCE_KIND" not in launcher.source_environment()


def test_status_command_reaches_its_handler(config, monkeypatch, tmp_path):
    """`mia status` once failed with UnboundLocalError: a local variable in main() shadowed status() (#122)."""
    calls = []
    monkeypatch.setattr(launcher, "status", lambda config: calls.append("status") or 0)
    monkeypatch.setattr(launcher, "RUNTIME", tmp_path / "runtime")
    assert launcher.main(["status"]) == 0 and calls == ["status"]
