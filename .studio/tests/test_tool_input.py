# SPDX-License-Identifier: GPL-3.0-or-later
"""A tool with an Input: the Beat Maker played from the LYNXtone under it (docs/architecture/creative-workspace.md,
Tools and their Input). The key assignment and the nearest step are checked by tests/browser/verify-beat-maker-model.mjs,
the running Input by tests/browser/verify-beat-input.cjs."""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_input_is_served_and_names_its_device():
    assert mia_http.STATIC["/tool-input.js"] == "tool-input.js"
    frame = code("tool-input.js")
    assert "{id: 'lynxtone', name: 'LYNXtone', glyph: 'lynx', layout: LYNX_V4}" in frame
    assert "fetch(" not in frame and "op(" not in frame


def test_keys_go_to_the_tool_only_while_keys_are_on():
    frame = code("tool-input.js")
    assert "if (!listening || !host?.isConnected) return;" in frame
    assert "event.code === 'Escape'" in frame and "editable(event.target)" in frame
    assert "window.addEventListener(name, fn, capture)" in frame


def test_the_beat_maker_mounts_its_input_under_the_tool():
    dock = code("creative-dock.js")
    assert "<div class=\"tool-body\" data-beat-body></div><div data-beat-input></div>" in dock
    assert "{input: root.querySelector('[data-beat-input]')}" in dock
    editor = code("beat-maker.js")
    assert "createToolInput({tool: 'beats'" in editor


def test_a_recorded_hit_is_one_step_edit_and_never_sounds_twice():
    editor = code("beat-maker.js")
    record = editor[editor.index("function recordHit("):editor.index("function paintInput(")]
    assert "commitStep(index, current, next" in record and "skipped.add(" in record
    assert "skip: skips" in editor and ".filter(event => !skips(event))" in editor
    assert "if (skip(event)) continue;" in code("beat-maker-audio.js")


def test_the_check_exists():
    assert (studio.STUDIO / "tests" / "browser" / "verify-beat-input.cjs").is_file()
    assert "'beats.input': {title: 'Input'" in (UI / "docs-catalog.js").read_text()
