# SPDX-License-Identifier: GPL-3.0-or-later
"""One Ring to start and one panel for the selected Ring (issue 178, program 177).

A new Beat Maker opens on one playable Ring; Rings are chosen from a compact list or the circle, and one settings panel
holds the selected Ring's sound, steps, division, stroke, solo, mute, duplicate and delete. Rings wear named swatches of
the presentation palette, never colour values, and new percussion Tracks take their Ring's colour only where they have
none. The running behaviour is checked by tests/browser/verify-beat-maker-rings.cjs and the model by
tests/browser/verify-beat-maker-model.mjs."""
import re

from tools import presentation, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_a_new_rhythm_is_one_ring_and_the_last_ring_stays():
    editor = code("beat-maker.js")
    assert "value = freshRhythm()" in editor and "PRESETS.straight.make(), stroke" not in editor
    assert "if (value.rings.length <= 1) return;" in editor
    assert "cursor = {ring: value.rings.length - 1, step: 0};" in editor


def test_ring_colours_are_named_palette_swatches():
    model = code("beat-maker-model.js")
    colours = re.search(r"RING_COLOURS = Object\.freeze\(\[([^\]]+)\]\)", model).group(1)
    names = re.findall(r"'([a-z]+)'", colours)
    assert len(names) == 4 and len(set(names)) == 4 and set(names) <= set(presentation.TRACK_COLORS)
    style = (UI / "style.css").read_text()
    block = style[style.index(".beat-track {"):style.index(".beat-blocked")]
    assert not re.search(r"#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(", block)
    assert "var(--tag)" in block


def test_every_ring_setting_names_the_ring_it_changes():
    editor = code("beat-maker.js")
    panel = editor[editor.index("function settingsMarkup()"):editor.index("function transportMarkup()")]
    for action in ("steps", "division", "solo", "mute", "duplicate", "remove"):
        assert re.search(rf'data-beat="(\$\{{action\}}|{action})" data-ring="\$\{{i\}}"', panel), action
    assert "soundSelect(r, i)" in panel and 'data-beat-settings data-ring="${i}"' in panel
    assert "setDivision(target.dataset.value, index)" in editor


def test_solo_is_for_listening_only():
    model = code("beat-maker-model.js")
    timing = model[model.index("export function timingOf("):model.index("export function scheduleWindow(")]
    pattern = model[model.index("export function patternOf("):model.index("export function timingOf(")]
    assert "heardRings(value)" in timing and "soloed" not in pattern


def test_new_tracks_take_the_ring_colour_without_recolouring():
    editor = code("beat-maker.js")
    colour = editor[editor.index("async function colourTracks("):editor.index("async function undo()")]
    assert "!old.has(entry.id)" in colour and "!state.tracks?.[id]?.color" in colour
    assert "op('presentation_edit', {project_id: project, revision: state.revision, tracks})" in colour


def test_the_check_exists_and_is_documented():
    assert (studio.STUDIO / "tests" / "browser" / "verify-beat-maker-rings.cjs").is_file()
    catalog = (UI / "docs-catalog.js").read_text()
    assert "'beats.settings'" in catalog and "[data-beat=duplicate]" in catalog
