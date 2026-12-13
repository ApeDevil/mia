# SPDX-License-Identifier: GPL-3.0-or-later
"""Application / workspace / machine-state separation (#35): the path contract, its guards and relocation.

Synthetic fixtures only. Every workspace here is a disposable folder with its own absolute location."""
import hashlib
import json
import os
import shutil
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from tools import paths, source_audit, studio, workspace

FIXTURE = Path(__file__).parent / "fixtures/procedural-reference"


def make_app(root):
    """A minimal stand-in for an application checkout (configure() only looks at its layout)."""
    (root / ".studio/tools").mkdir(parents=True)
    (root / "Shared").mkdir()
    (root / "music").write_text("#!/bin/sh\n")
    return root


def make_workspace(root):
    root.mkdir(parents=True)
    (root / paths.MARKER).write_text("{}")
    for name in paths.CREATIVE:
        (root / name).mkdir()
    return root


def configure(app, tmp_path, **environ):
    environ.setdefault("HOME", str(tmp_path / "home"))
    return paths.configure(environ, app=app)


# --- Configuration ----------------------------------------------------------------------------------------

def test_clean_application_is_unconfigured_and_never_becomes_a_workspace(tmp_path):
    app = make_app(tmp_path / "app")
    (app / "Projects").mkdir()
    (app / "Projects/.gitkeep").write_text("")
    result = configure(app, tmp_path)
    assert result["layout"] == "unconfigured" and result["workspace"] is None and result["problem"] is None
    assert result["state_root"] == tmp_path / "home/.local/state/mia"
    assert result["cache"] == result["state_root"] / "cache" and result["settings"] == result["state_root"] / "mia.env"


def test_separate_workspace_from_environment_or_machine_settings(tmp_path):
    app = make_app(tmp_path / "apps/mia")
    one, two = make_workspace(tmp_path / "music/one"), make_workspace(tmp_path / "music/two")
    state = tmp_path / "state"
    state.mkdir()
    (state / "mia.env").write_text(f"# machine settings\nMIA_WORKSPACE={one}\n")
    result = configure(app, tmp_path, MIA_STATE_ROOT=str(state))
    assert (result["layout"], result["workspace"], result["origin"]) == ("separate", one, str(state / "mia.env"))
    # Selecting another workspace does not touch the application installation.
    result = configure(app, tmp_path, MIA_STATE_ROOT=str(state), MIA_WORKSPACE=str(two))
    assert (result["workspace"], result["origin"]) == (two, "MIA_WORKSPACE")
    assert result["cache"] == state / "cache" and result["state"] == state / "state"


def test_legacy_combined_layout_is_explicit_or_detected_and_reported(tmp_path):
    app = make_app(tmp_path / "app")
    explicit = configure(app, tmp_path, MIA_WORKSPACE=str(app))
    assert explicit["layout"] == "legacy-combined" and explicit["workspace"] == app
    (app / "Projects/OLD-Old/Composition").mkdir(parents=True)
    (app / "Projects/OLD-Old/Composition/project.json").write_text('{"id":"OLD"}')
    detected = configure(app, tmp_path)
    assert detected["layout"] == "legacy-combined" and "detected" in detected["origin"]
    # The legacy layout keeps its .studio caches and settings, so an existing installation keeps working.
    assert detected["cache"] == app / ".studio/.cache" and detected["settings"] == app / ".studio/state/container.env"


@pytest.mark.parametrize("case, message", [
    ("missing", "does not exist"), ("relative", "absolute path"), ("inside", "overlaps the application"),
    ("parent", "overlaps the application"), ("unmarked", "not a Mia workspace"),
    ("state-in-app", "inside the application"), ("state-in-workspace", "overlaps the workspace"),
])
def test_unsafe_or_ambiguous_configuration_fails_with_guidance(tmp_path, case, message):
    app = make_app(tmp_path / "apps/mia")
    good = make_workspace(tmp_path / "music")
    environ = {"MIA_WORKSPACE": str(good), "MIA_STATE_ROOT": str(tmp_path / "state")}
    if case == "missing":
        environ["MIA_WORKSPACE"] = str(tmp_path / "unmounted")
    elif case == "relative":
        environ["MIA_WORKSPACE"] = "music"
    elif case == "inside":
        environ["MIA_WORKSPACE"] = str(make_workspace(app / "workspace"))
    elif case == "parent":
        (tmp_path / "apps" / paths.MARKER).write_text("{}")
        environ["MIA_WORKSPACE"] = str(tmp_path / "apps")
    elif case == "unmarked":
        (tmp_path / "plain").mkdir()
        environ["MIA_WORKSPACE"] = str(tmp_path / "plain")
    elif case == "state-in-app":
        environ["MIA_STATE_ROOT"] = str(app / "state")
    elif case == "state-in-workspace":
        environ["MIA_STATE_ROOT"] = str(good / "state")
    result = configure(app, tmp_path, **environ)
    assert result["layout"] == "invalid" and result["workspace"] is None and message in result["problem"]


def test_symlinked_workspace_resolves_and_escaping_projects_are_refused(tmp_path, monkeypatch):
    app = make_app(tmp_path / "app")
    real = make_workspace(tmp_path / "disk/music")
    (tmp_path / "link").symlink_to(real, target_is_directory=True)
    assert configure(app, tmp_path, MIA_WORKSPACE=str(tmp_path / "link"))["workspace"] == real
    outside = tmp_path / "elsewhere/X-Escape/Composition"
    outside.mkdir(parents=True)
    (outside / "project.json").write_text('{"id":"X"}')
    (real / "Projects/X-Escape").symlink_to(outside.parent, target_is_directory=True)
    monkeypatch.setattr(paths, "WORKSPACE", real)
    with pytest.raises(ValueError, match="escapes the workspace"):
        paths.discover()


# --- Write guards and the Shared layers -------------------------------------------------------------------

@pytest.fixture
def separated(tmp_path, monkeypatch):
    """The real application with a separate synthetic workspace and machine state folder."""
    root = make_workspace(tmp_path / "workspace")
    state = tmp_path / "state"
    for name, value in {"WORKSPACE": root, "LAYOUT": "separate", "STATE_ROOT": state, "CACHE": state / "cache",
                        "STATE": state / "state", "RUN": None, "OUTPUT": None}.items():
        monkeypatch.setattr(paths, name, value)
    return root


def test_creative_writes_never_enter_the_application(separated):
    for target in (paths.STUDIO / "tools/new.json", paths.FACTORY / "Sounds/variant-new.json", paths.APP / "Projects/X"):
        with pytest.raises(paths.WorkspaceError, match="inside the application"):
            paths.guard_write(target)
        with pytest.raises(paths.WorkspaceError):
            studio.dump(target, {})
    assert paths.guard_write(separated / "Projects/X/Notes.md")
    assert paths.guard_write(paths.CACHE / "mia/previews/x")
    assert paths.guard_write(paths.STUDIO / ".cache/ci/report.xml")  # explicit development scratch
    assert paths.resolve("studio:.cache/mia/jobs") == paths.CACHE / "mia/jobs"
    assert paths.resolve("studio:mia-ui/app.js") == paths.STUDIO / "mia-ui/app.js"


def test_unconfigured_workspace_refuses_creation_without_writing(monkeypatch):
    monkeypatch.setattr(paths, "WORKSPACE", None)
    monkeypatch.setattr(paths, "CONFIGURATION", {**paths.CONFIGURATION, "problem": None})
    before = sorted(p.name for p in (paths.APP / "Projects").iterdir()) if (paths.APP / "Projects").is_dir() else []
    with pytest.raises(paths.WorkspaceError, match="mia workspace init"):
        workspace.create_project(title="Never in the checkout")
    after = sorted(p.name for p in (paths.APP / "Projects").iterdir()) if (paths.APP / "Projects").is_dir() else []
    assert before == after and paths.discover() == {} and workspace.list_masters() == []


def test_shared_layers_resolve_factory_and_custom_without_shadowing(separated):
    factory = paths.FACTORY / "Primitives/palette.json"
    assert paths.resolve("shared:Primitives/palette.json") == factory
    custom = separated / "Shared/Sounds/variant-mine.json"
    custom.parent.mkdir(parents=True)
    custom.write_text("[]\n")
    assert paths.resolve("shared:Sounds/variant-mine.json") == custom
    assert paths.resolve("shared:Sounds/variant-new.json") == separated / "Shared/Sounds/variant-new.json"
    assert custom in paths.shared_listing("shared:Sounds", "variant-*.json")
    assert paths.FACTORY / "Sounds/reference.json" in paths.shared_listing("shared:Sounds", "*.json")
    # An identical workspace copy of a Factory file (a copied legacy Shared) is the same resource...
    copy = separated / "Shared/Primitives/palette.json"
    copy.parent.mkdir(parents=True)
    shutil.copy2(factory, copy)
    assert paths.resolve("shared:Primitives/palette.json") == factory
    # ...a different one is never silently preferred.
    copy.write_text("{}\n")
    with pytest.raises(ValueError, match="differs between the Factory and the workspace"):
        paths.resolve("shared:Primitives/palette.json")
    with pytest.raises(ValueError, match="differs"):
        paths.shared_listing("shared:Primitives", "*.json")


def test_registry_layers_keep_one_identity_per_asset(separated):
    factory = json.loads((paths.FACTORY / "assets.json").read_text())
    own = separated / "Shared/assets.json"
    own.parent.mkdir(exist_ok=True)
    mine = {"id": "custom-sample", "path": "shared:Samples/mine.wav", "sha256": "0" * 64, "license": "CC0-1.0",
            "clearance": "verified-license"}
    own.write_text(json.dumps([*factory[:1], mine]))
    merged = paths.registry()
    assert "custom-sample" in merged and len(merged) == len({r["id"] for r in factory}) + 1
    if factory:
        changed = {**factory[0], "sha256": "f" * 64}
        own.write_text(json.dumps([changed]))
        with pytest.raises(ValueError, match="Duplicate asset identifier"):
            paths.registry()


def test_checksum_keys_keep_their_pre_separation_spelling(separated):
    spec = separated / "Projects/K-Key/Composition/project.json"
    spec.parent.mkdir(parents=True)
    spec.write_text("{}")
    assert paths.key(spec) == "Projects/K-Key/Composition/project.json"
    assert paths.key(paths.STUDIO / "uv.lock") == ".studio/uv.lock"
    assert paths.key(paths.FACTORY / "Primitives/palette.json") == "Shared/Primitives/palette.json"
    assert paths.resolve("Projects/K-Key/Composition/project.json") == spec
    assert paths.resolve("Shared/Primitives/palette.json") == paths.FACTORY / "Primitives/palette.json"


def test_instance_identity_binds_application_and_workspace(separated, monkeypatch):
    first = paths.instance_identity()
    monkeypatch.setattr(paths, "WORKSPACE", separated.parent / "other")
    assert paths.instance_identity() != first
    monkeypatch.setattr(paths, "WORKSPACE", paths.APP)
    assert paths.instance_identity() == hashlib.sha256(os.fsencode(paths.APP)).hexdigest()  # legacy unchanged


# --- Repository privacy -----------------------------------------------------------------------------------

def test_source_audit_refuses_tracked_creative_material_without_naming_it():
    allowed = [".studio/tools/paths.py", "Shared/Synthesis/kick.dsp", "Projects/.gitkeep", "Masters/.gitkeep",
               ".studio/tests/fixtures/sample-lab/take.wav", "music", "AGENTS.md"]
    assert source_audit.audit(allowed) == {}
    private = ["Projects/SECRET-Title/Notes.md", "Projects/SECRET-Title/Composition/project.json",
               "Masters/x.wav", "Shared/Samples/mine.wav", "Shared/Sounds/variant-mine.json",
               ".studio/state/source.json", ".studio/docs/take.flac", "loose.txt"]
    found = source_audit.audit(private)
    assert sum(len(v) for v in found.values()) == len(private)
    text = "\n".join(source_audit.summary(found))
    assert "project material: 2 tracked file(s) in 1 project folder(s)" in text and "SECRET" not in text


def test_source_audit_refuses_private_keyboard_configuration(tmp_path):
    """#50: a saved Vial keymap or a keyboard layout descriptor marked private never enters the repository; an
    ordinary synthetic descriptor may."""
    (tmp_path / ".studio/a").mkdir(parents=True)
    (tmp_path / ".studio/a/device.json").write_text('{"format": "mia-keyboard-layout/1", "id": "x", "private": true, "keys": []}')
    (tmp_path / ".studio/a/fixture.json").write_text('{"format": "mia-keyboard-layout/1", "id": "y", "private": false, "keys": []}')
    found = source_audit.audit([".studio/a/device.json", ".studio/a/fixture.json", ".studio/docs/board.vil"], tmp_path)
    assert sorted(found.get("private keyboard configuration", [])) == [".studio/a/device.json", ".studio/docs/board.vil"]
    assert ".studio/a/fixture.json" not in sum(found.values(), [])


# --- Relocation qualification -----------------------------------------------------------------------------

def fixture_project(root):
    folder = root / "Projects/MIA-FIXTURE"
    shutil.copytree(FIXTURE, folder)
    return folder


def render(root, monkeypatch):
    from legacy_equivalence import _locked_ffmpeg as get_ffmpeg_exe
    monkeypatch.setattr(paths, "WORKSPACE", root)
    # A cold machine cache for each render, so every workspace is rendered, not reused.
    monkeypatch.setattr(paths, "CACHE", paths.STATE_ROOT / f"cache-{root.name}")
    monkeypatch.setattr(studio, "ffmpeg", get_ffmpeg_exe)
    project = studio.load("MIA-FIXTURE")
    manifest = studio.render_project(project)
    pcm = {name: sf.read(paths.audio_path(project, name), always_2d=True, dtype="float32")[0]
           for name in ("tone.wav", "pulse.wav", "master.wav")}
    return project, manifest, pcm


def software_digest():
    total = hashlib.sha256()
    for folder in (paths.STUDIO / "tools", paths.STUDIO / "mia-ui", paths.FACTORY):
        for f in sorted(folder.rglob("*")):
            if f.is_file() and "__pycache__" not in f.parts and "Samples" not in f.parts:
                total.update(f"{f.relative_to(paths.APP)}\0".encode() + hashlib.sha256(f.read_bytes()).digest())
    return total.hexdigest()


def test_relocated_workspace_renders_identically_and_leaves_the_application_unchanged(separated, tmp_path,
                                                                                       monkeypatch):
    before = software_digest()
    # A simulated legacy combined workspace: projects beside a full copy of Shared (identical to the Factory).
    legacy = tmp_path / "legacy-checkout"
    fixture_project(legacy)
    shutil.copytree(paths.FACTORY, legacy / "Shared", ignore=shutil.ignore_patterns("Samples"), symlinks=True)
    project, legacy_manifest, legacy_pcm = render(legacy, monkeypatch)
    # Copy-based migration of the project only; the Factory stays with the application.
    fixture_project(separated)
    _, moved_manifest, moved_pcm = render(separated, monkeypatch)
    # A second, independent workspace at another absolute location.
    other = make_workspace(tmp_path / "elsewhere/second")
    shutil.copytree(separated / "Projects", other / "Projects", dirs_exist_ok=True, symlinks=True,
                    ignore=shutil.ignore_patterns("Renders", "Review"))
    _, other_manifest, other_pcm = render(other, monkeypatch)
    for name in legacy_pcm:
        assert np.array_equal(legacy_pcm[name], moved_pcm[name]) and np.array_equal(moved_pcm[name], other_pcm[name])
    keys = set(legacy_manifest["source_checksums"])
    assert keys == set(moved_manifest["source_checksums"]) == set(other_manifest["source_checksums"])
    assert all(not Path(key).is_absolute() for key in keys)
    assert "Projects/MIA-FIXTURE/Composition/project.json" in keys and ".studio/uv.lock" in keys
    assert legacy_manifest["source_checksums"] == moved_manifest["source_checksums"]
    # Each workspace holds only its own outputs; the software and the Factory are unchanged.
    assert (other / "Projects/MIA-FIXTURE/Renders").is_dir() and not (separated / "Projects/MIA-FIXTURE/Renders/Runs").exists()
    assert software_digest() == before
    monkeypatch.setattr(paths, "WORKSPACE", other)
    assert studio.check_render(project)["source_checksums"] == other_manifest["source_checksums"]


def test_relocated_accepted_masters_keep_their_relative_projection(separated, tmp_path, monkeypatch):
    folder = separated / "Projects/MP-REL-Relocation/History/AcceptedMasters/r1-abc"
    folder.mkdir(parents=True)
    (folder / "Relocation.wav").write_bytes(b"accepted audio")
    projection = separated / "Masters/Relocation — MP-REL r1-abc"
    projection.mkdir(parents=True)
    (projection / "Relocation.wav").symlink_to(os.path.relpath(folder / "Relocation.wav", projection))
    record = {"project": "MP-REL", "revision": 1, "title": "Relocation", "release_approved": False,
              "files": {"Relocation.wav": studio.sha(folder / "Relocation.wav")},
              "projection": str(projection.relative_to(separated))}
    (folder / "acceptance.json").write_text(json.dumps(record))
    assert workspace.list_masters()[0]["intact"]
    moved = tmp_path / "moved/workspace"
    shutil.copytree(separated, moved, symlinks=True)
    monkeypatch.setattr(paths, "WORKSPACE", moved)
    masters = workspace.list_masters()
    assert masters[0]["intact"] and masters[0]["path"].startswith(str(moved))
