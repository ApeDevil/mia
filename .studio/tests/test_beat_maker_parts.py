# SPDX-License-Identifier: GPL-3.0-or-later
"""Parts from the centre outward and the Part inspector (issue 190, program 189).

Part 1 is the innermost ring and new or duplicated Parts are appended outside the others, so existing Parts keep their
identity, number and colour. Selecting a Part changes neither the rhythm nor playback. The running behaviour is checked
by tests/browser/verify-beat-maker-parts.cjs and the model by tests/browser/verify-beat-maker-model.mjs."""
import re

from tools import studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def section(text, start, end):
    return text[text.index(start):text.index(end)]


def test_part_one_is_innermost_and_parts_are_appended_outward():
    model = code("beat-maker-model.js")
    assert "outer - (count - 1 - index) * gap" in model
    duplicate = section(model, "export function duplicateRing(", "export function freeRingId(")
    assert "rings: [...value.rings, copy]" in duplicate and "splice" not in duplicate
    editor = code("beat-maker.js")
    assert "ringRadius(i, rings.length, RADIUS)" in code("rhythm-surface.js") and "rings = value.rings.map(" in editor
    assert "ArrowUp: () => across(1), ArrowDown: () => across(-1)" in editor


def test_selection_never_edits_or_stops_the_loop():
    editor = code("beat-maker.js")
    selecting = section(editor, "function select(index)", "function loadPreset(")
    assert "setRing(" not in selecting and "value =" not in selecting and "stop()" not in selecting and "edited()" not in selecting
    assert "cancelPatterns('', {keepPlaying: true})" in selecting


def test_the_part_inspector_names_one_part():
    editor = code("beat-maker.js")
    panel = section(editor, "function settingsMarkup()", "function compareMarkup()")
    assert "data-beat-settings-ring>Part ${i + 1}" in panel
    facts = section(editor, "function detailsMarkup(r, i)", "function positionMarkup(")
    for hook in ("data-beat-part-rhythm", "data-beat-part-plays", "data-beat-part-mix"):
        assert hook in facts and hook not in panel, hook
    assert not re.search(r"\bRings?\b", editor)


def test_the_check_exists_and_is_documented():
    assert (studio.STUDIO / "tests" / "browser" / "verify-beat-maker-parts.cjs").is_file()
    catalog = (UI / "docs-catalog.js").read_text()
    assert "'beats.settings': {title: 'Part inspector'" in catalog and "Part 1 is innermost" in catalog


def test_each_part_row_deletes_its_part_and_restore_brings_the_last_one_back():
    editor = code("beat-maker.js")
    rows = section(editor, "function ringsMarkup()", "function settingsMarkup()")
    assert 'class="beat-ring-remove icon-only" data-beat="remove" data-ring="${i}"' in rows
    assert 'data-beat="restore-ring"' in rows
    restore = section(editor, "function restoreRing()", "function select(index)")
    assert "deleted = null" in restore and "origins.set(back.id, origin)" in restore
    assert "event.target.matches?.('.beat-ring-pick')" in editor
