# SPDX-License-Identifier: GPL-3.0-or-later
"""The Beat Maker's panels and moving strokes (owner request, 2026-12-19).

Play stays at the top of the right panel while it scrolls. The right panel holds actions; a Part's facts and its
selected step's position open in a details dialog beside the Part's row on the left. In Select a struck step is
dragged to any step of its Part, swapping with a stroke already there, as one step edit. A Part can be cleared, the
Empty start gives one silent Part, and a silent loop still plays so keys can be recorded into it. The running
behaviour is checked by tests/browser/verify-beat-maker-panels.cjs and the model by verify-beat-maker-model.mjs."""
import re

from tools import studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def section(text, start, end):
    return text[text.index(start):text.index(end)]


def test_play_stays_at_the_top_of_the_right_panel():
    css = (UI / "style.css").read_text()
    assert re.search(r"\.beat-side > \.beat-transport \{[^}]*position:sticky; top:-2px", css)
    paint = section(code("beat-maker.js"), "function paint() {", "function onClick(event)")
    assert paint.index("data-beat-transport") < paint.index("settingsMarkup()")


def test_the_step_inspector_shows_actions_and_the_details_show_facts():
    editor = code("beat-maker.js")
    step = section(editor, "function stepMarkup(", "function detailsMarkup(")
    for fact in ("positionMarkup(", "data-beat-step-velocity", "beat-step-note"):
        assert fact not in step, fact
    for action in ('data-beat="step-cell"', 'data-beat="step-accent"', 'data-beat="step-length"', 'data-beat="step-audition"', "detailsButton(i"):
        assert action in step, action
    facts = section(editor, "function detailsMarkup(r, i)", "function positionMarkup(")
    assert "positionMarkup(positionOf(stepGrid(r.steps, c), s), c)" in facts and "data-beat-step-velocity" in facts
    for write in ("setRing(", "commitStep(", "edited()", "value ="):
        assert write not in facts, write
    rows = section(editor, "function ringsMarkup()", "function settingsMarkup()")
    assert rows.index("detailsButton(i)") < rows.index('class="beat-ring-remove') and "detailsMarkup(r, i)" in rows


def test_a_moved_stroke_is_one_step_edit_and_esc_puts_it_back():
    model = code("beat-maker-model.js")
    move = section(model, "export function moveStroke(", "export const drawAction")
    assert "if (displaced) displaced.at = from;" in move and "Only a struck step can be moved." in move
    editor = code("beat-maker.js")
    moving = section(editor, "function moveTo(step)", "function nudge(")
    assert "moveStroke(gesture.before, gesture.from, step)" in moving and "commitStep(" not in moving
    up = section(editor, "function onPointerUp(event)", "function onPointerCancel(")
    assert "done.kind === 'move'" in up and "swallowClick = true" in up
    assert "if (done.kind === 'move') inspected = {ring: done.ring, step: done.from};" in section(editor, "function cancelGesture()", "function addRing()")


def test_an_empty_part_plays_and_records():
    model = code("beat-maker-model.js")
    assert re.search(r"empty: \{label: 'Empty', make: \(countsPerBar = 4\) => rhythm\(\{rings: \[ring\(\{id: 'r1', steps: countsPerBar", model)
    editor = code("beat-maker.js")
    play = section(editor, "async function play() {", "function stop() {")
    assert "return; }" not in play.split("stopDemo();")[0].replace("if (!detail) return;", "")
    assert "cells: r.cells.map(() => 'rest')" in section(editor, "function clearPart(index)", "function loadPreset(id)")
