# SPDX-License-Identifier: GPL-3.0-or-later
"""Select and Draw on the beat circle and the Step inspector (issue 191, program 189).

Select is the default: a click selects its Part and step, strikes a rest and rests the stroke already selected, each as
one step edit; selecting alone writes nothing. Draw adds or erases by click and drag along one Part; Esc cancels a drag; Undo gives back exactly the steps
of one edit. The running behaviour is checked by tests/browser/verify-beat-maker-steps.cjs and the model by
tests/browser/verify-beat-maker-model.mjs."""
import re

from tools import studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def section(text, start, end):
    return text[text.index(start):text.index(end)]


def test_select_is_the_default_and_inspecting_writes_nothing():
    editor = code("beat-maker.js")
    assert "let tool = 'select'" in editor
    inspecting = section(editor, "function inspect(index, step)", "function inspectedStep()")
    for write in ("setRing(", "value =", "commitStep(", "edited()", "stop()", "stepEdits"):
        assert write not in inspecting, write
    clicking = section(editor, "function onClick(event)", "const target = event.target.closest('[data-beat]')")
    assert "if (tool !== 'draw') clickStep(i, s);" in clicking


def test_a_click_strikes_a_rest_and_rests_only_the_selected_stroke():
    click = section(code("beat-maker.js"), "function clickStep(index, step)", "function setTool(next)")
    assert "if (cell === 'rest') editStep(index, step, stroke === 'accent' ? 'accent' : 'hit');" in click
    assert "else if (alreadySelected && cell !== 'hold') editStep(index, step, 'rest');" in click
    assert click.index("trialRefusal(index)") < click.index("inspect(index, step)") < click.index("editStep(")


def test_a_drag_stays_on_its_part_and_commits_once():
    editor = code("beat-maker.js")
    under = section(editor, "function stepUnder(event)", "function drawAt(step)")
    assert "value.rings.findIndex(r => r.id === gesture.ring)" in under and "stepAtPoint(at, {index," in under
    assert "RADIUS.gap / 2" in section(code("rhythm-surface.js"), "export function stepAtPoint(", "return Math.round(")
    drawing = section(editor, "function drawAt(step)", "function between(")
    assert "gesture.visited.has(step)" in drawing and "commitStep(" not in drawing
    assert "commitStep(index, done.before, after" in section(editor, "function onPointerUp(event)", "function onPointerCancel(")
    assert "setRing(index, done.before)" in section(editor, "function cancelGesture()", "function soundSelect(")


def test_undo_writes_back_only_the_changed_steps():
    model = code("beat-maker-model.js")
    revert = section(model, "export function revertCells(", "export function previewRing(")
    assert "for (const change of changes) cells[change[0]] = change[side];" in revert
    editor = code("beat-maker.js")
    assert "!showsChanges(value.rings[index], entry.changes, expected)" in editor
    assert "current.cells[change[0]] === change[side]" in section(model, "export const showsChanges", "export function revertCells(")


def test_velocity_and_length_are_what_playback_and_add_write():
    model = code("beat-maker-model.js")
    facts = section(model, "export function stepFacts(", "export const stepGrid")
    assert "VELOCITY[current.cells[stroke]]" in facts and "strokeSpans(current).find(span => span.step === stroke)?.lasts" in facts
    length = section(model, "export function setLength(", "export const drawAction")
    assert "k < n ? 'hold' : 'rest'" in length and "roomOf(current, index)" in length


def test_the_keys_and_docs_exist():
    actions = (UI / "actions.js").read_text()
    for entry in ("action('rhythm.draw', 'Draw', 'edit', 'rhythm', ['D']", "action('rhythm.undo'", "action('rhythm.redo'"):
        assert entry in actions, entry
    catalog = (UI / "docs-catalog.js").read_text()
    assert "'beats.step': {title: 'Step inspector'" in catalog and "'beats.draw': {title: 'Select and Draw'" in catalog
    assert (studio.STUDIO / "tests" / "browser" / "verify-beat-maker-steps.cjs").is_file()
