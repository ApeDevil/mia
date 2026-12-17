# SPDX-License-Identifier: GPL-3.0-or-later
"""The Beat Maker's sound drawer (issue 179, program 177).

Compare, beside the selected Ring's sound or in the centre of the circle, pairs every percussion sound with Hit, Accent,
Hold and Rest. A choice is heard once while the loop is stopped and on the running loop in that Ring only while it
plays; the Ring's sound changes only on Apply, the drawing stroke never. The running behaviour is checked by
tests/browser/verify-beat-maker-compare.cjs and the stroke previews by tests/browser/verify-beat-maker-model.mjs."""
import re

from tools import studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def section(text, start, end):
    return text[text.index(start):text.index(end)]


def test_the_running_loop_hears_the_candidate_through_the_same_timing():
    editor = code("beat-maker.js")
    assert "const timing = () => timingOf(heardValue(), map(), origin());" in editor
    assert "compare?.ring === id ? compare.heard : choices.get(id)" in editor
    audition = section(editor, "async function audition(", "function playDemo(")
    assert "edited();" in audition and "play()" not in audition and ".stop()" not in audition


def test_the_ring_changes_only_on_apply_and_the_drawing_stroke_never():
    editor = code("beat-maker.js")
    drawer = section(editor, "function openCompare(", "function ensurePlayer(")
    assert "choices.set(" not in drawer and "stroke =" not in drawer.replace("compare.stroke =", "")
    assert "void useSound(ringId, sound)" in section(editor, "function applyCompare(", "function cancelCompare(")


def test_add_waits_for_the_comparison():
    editor = code("beat-maker.js")
    assert "if (!writable() || busy || compare || trial) return;" in editor
    assert "Apply or cancel the sound comparison" in editor


def test_previews_leave_the_ring_unchanged():
    model = code("beat-maker-model.js")
    preview = section(model, "export function previewRing(", "export function strokeDemo(")
    assert "current.cells.map(" in preview and "current.cells[" not in preview.replace("current.cells.forEach", "")


def test_the_check_exists_and_is_documented():
    assert (studio.STUDIO / "tests" / "browser" / "verify-beat-maker-compare.cjs").is_file()
    catalog = (UI / "docs-catalog.js").read_text()
    assert "'beats.compare'" in catalog and "[data-beat=compare], [data-beat-compare]" in catalog
