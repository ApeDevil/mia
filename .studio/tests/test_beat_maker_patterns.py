# SPDX-License-Identifier: GPL-3.0-or-later
"""The Beat Maker's Ring patterns (issue 180, program 177).

Patterns beside the selected Ring's steps lists Straight, Offbeat, Triplet, Syncopated, Four-on-the-floor, Shuffle,
Euclidean and Empty for the meter and bars of the loop, and says why one does not fit. A choice is heard on the running
loop through the same timing as every other edit, with the other Rings; only Apply changes the Ring, and Undo takes it
back. The shapes and refusals are checked by tests/browser/verify-beat-maker-model.mjs, the running behaviour and the
whole program 177 workflow by tests/browser/verify-beat-maker-patterns.cjs."""
import re

from tools import studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def section(text, start, end):
    return text[text.index(start):text.index(end)]


def test_the_tried_pattern_is_heard_through_the_loop_timing():
    editor = code("beat-maker.js")
    assert "const timing = () => timingOf(heardValue(), map(), origin());" in editor
    heard = section(editor, "const candidate = () =>", "const timing = () =>")
    assert "ringPattern(trial.pattern, r, cycle())" in heard and "shownRings()" in heard


def test_only_apply_changes_the_ring_and_undo_restores_it():
    editor = code("beat-maker.js")
    trying = section(editor, "async function tryPattern(", "function applyPattern(")
    assert "setRing(" not in trying and "value =" not in trying
    applying = section(editor, "function applyPattern(", "function cancelPatterns(")
    assert "setRing(index, tried)" in applying and "patternUndo = {" in applying
    cancelling = section(editor, "function cancelPatterns(", "function closePatterns(")
    assert "setRing(" not in cancelling
    assert "setRing(index, before)" in section(editor, "function undoPattern(", "function onPatternsKey(")


def test_add_and_drawing_wait_for_the_pattern():
    editor = code("beat-maker.js")
    assert "if (!writable() || busy || compare || trial) return;" in editor
    assert "Apply or cancel the pattern of Ring" in editor
    assert "Apply or cancel it to draw on it." in editor


def test_patterns_are_made_for_the_cycle_and_explain_refusals():
    model = code("beat-maker-model.js")
    assert "export const RING_PATTERNS" in model and "export function ringPattern(" in model
    for name in ("straight", "offbeat", "triplet", "syncopated", "four", "shuffle", "euclidean", "empty"):
        assert f"  {name}: {{label:" in model
    assert "a Ring holds at most ${BEAT_LIMITS.maxSteps}: choose fewer bars." in model
    markup = section(code("beat-maker.js"), "function patternsMarkup(", "function paintCompareState(")
    assert 'aria-disabled="true"' in markup and "p.refused" in markup


def test_the_check_exists_and_is_documented():
    assert (studio.STUDIO / "tests" / "browser" / "verify-beat-maker-patterns.cjs").is_file()
    catalog = (UI / "docs-catalog.js").read_text()
    assert "'beats.patterns'" in catalog and "[data-beat=patterns], [data-beat-patterns], [data-beat=pattern-undo]" in catalog
