# SPDX-License-Identifier: GPL-3.0-or-later
"""The Bass loop: a loop the artist plays in from the LYNXtone Input under it (docs/architecture/creative-workspace.md,
Tools and their Input). The model is checked by tests/browser/verify-bass-loop-model.mjs, the running tool by
tests/browser/verify-bass-input.cjs."""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_bass_loop_is_served_and_its_model_loads_without_a_browser():
    for name in ("bass-loop.js", "bass-loop-model.js"):
        assert mia_http.STATIC[f"/{name}"] == name
    model = code("bass-loop-model.js")
    assert all(line.startswith("import {") and "from './" in line for line in model.splitlines() if line.startswith("import"))
    assert "fetch(" not in model and not re.search(r"\bop\(", model)


def test_it_is_the_fourth_tool_with_its_input_under_it():
    dock = code("creative-dock.js")
    assert "['bass', 'Bass', 'waves']" in dock
    assert "<div class=\"tool-body\" data-bass-body></div><div data-bass-input></div>" in dock
    assert "{input: root.querySelector('[data-bass-input]')}" in dock
    assert "createToolInput({tool: 'bass'" in code("bass-loop.js")
    assert "action('tool.bass', 'Bass', 'waves', 'studio', ['Alt+N']" in code("actions.js")


def test_only_add_writes_and_it_carries_the_exact_revision():
    loop = code("bass-loop.js")
    writes = re.findall(r"op\('(\w+)'", loop)
    assert set(writes) <= {"composition_inspect", "composition_apply", "composition_undo", "live_instruments"}
    assert "op('composition_apply', {project_id: p.id, revision: current.revision, steps: plan.steps})" in loop
    assert "op('composition_undo', {project_id: added.project, revision: added.revision})" in loop


def test_a_recorded_note_never_sounds_twice():
    loop = code("bass-loop.js")
    assert "skipped.add(skipKey(" in loop and "if (skips(event)) continue;" in loop


def test_the_bass_loop_is_documented_and_checked():
    catalog = (UI / "docs-catalog.js").read_text()
    for entry in ("'dock.bass'", "'bass.input'", "'bass.add'"):
        assert entry in catalog
    for name in ("verify-bass-loop-model.mjs", "verify-bass-input.cjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()
