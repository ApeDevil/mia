# SPDX-License-Identifier: GPL-3.0-or-later
"""Workstation integration checks against disposable copies of private reference projects.

These tests never run in the public suite or in hosted CI. They run only when requested with
``--workstation`` and skip when the reference projects are absent. Every test works on a copy in a
temporary folder, so a check can compile, render or mutate without touching the private workspace.

The workstation is the folder that holds ``Projects/`` and ``Shared/``: ``MIA_WORKSTATION`` when set,
otherwise this checkout's own root.
"""
import os
import shutil
from pathlib import Path

import pytest

from tools import paths

REAL_ROOT = paths.WORKSPACE or paths.APP
SHARED = ("assets.json", "Instruments", "Synthesis", "Samples", "Primitives", "Knowledge", "Sounds")
PROJECT_PARTS = ("Composition", "Notes.md", "Review/render.json")


def pytest_addoption(parser):
    parser.addoption("--workstation", action="store_true", default=False,
                     help="Run workstation checks on disposable copies of private reference projects")


def pytest_configure(config):
    config.addinivalue_line("markers", "workstation: needs private reference projects; runs on disposable copies")


def pytest_collection_modifyitems(config, items):
    if config.getoption("--workstation"):
        return
    skip = pytest.mark.skip(reason="workstation check; run with --workstation")
    for item in items:
        if "workstation" in item.keywords:
            item.add_marker(skip)


def workstation_root():
    return Path(os.environ.get("MIA_WORKSTATION") or REAL_ROOT).resolve()


def project_folder(root, identity):
    found = sorted(p for p in (root / "Projects").glob(f"{identity}-*") if (p / "Composition/project.json").is_file())
    exact = [p for p in found if p.name.split("-")[:2] == identity.split("-")[:2] and "ENSEMBLE" not in p.name and "SINGING" not in p.name]
    return (exact or found or [None])[0]


@pytest.fixture(scope="session")
def workstation_copy(tmp_path_factory):
    """Copy the shared resources once per session; each project is copied on demand."""
    root = workstation_root()
    if not (root / "Shared/assets.json").is_file():
        pytest.skip(f"No workstation resources under {root}")
    target = tmp_path_factory.mktemp("workstation")
    for name in SHARED:
        source = root / "Shared" / name
        if source.is_dir():
            shutil.copytree(source, target / "Shared" / name)
        elif source.is_file():
            (target / "Shared").mkdir(exist_ok=True)
            shutil.copy2(source, target / "Shared" / name)
    return root, target


@pytest.fixture
def reference(workstation_copy, monkeypatch):
    """Return a loader for a disposable copy of one reference project; paths.WORKSPACE points at the copy.

    Shared resources are copied once per session (and only read); projects are copied fresh per test."""
    root, target = workstation_copy
    shutil.rmtree(target / "Projects", ignore_errors=True)

    def copy(identity):
        folder = project_folder(root, identity)
        if folder is None:
            pytest.skip(f"Reference project {identity} is not on this workstation")
        for part in PROJECT_PARTS:
            source = folder / part
            destination = target / "Projects" / folder.name / part
            if source.is_dir():
                shutil.copytree(source, destination, ignore=shutil.ignore_patterns("MIDI"))
            elif source.is_file():
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, destination)
        return target / "Projects" / folder.name

    monkeypatch.setattr(paths, "WORKSPACE", target)
    return copy
