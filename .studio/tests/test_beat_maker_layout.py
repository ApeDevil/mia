# SPDX-License-Identifier: GPL-3.0-or-later
"""The centred Beat Maker and its sound identity (issue 152, piece P9 of program 142).

The dock's Beat Maker lays out rhythm controls, the circle and the Ring, audition and arrangement controls in three
columns; sounds are known by a glyph from one pure module; its keys belong to their own shortcut scope. The running
layout, the listbox and the keys are checked by tests/browser/verify-beat-maker-layout.cjs, the pure module by
tests/browser/verify-sound-identity.mjs."""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"
BROWSER = studio.STUDIO / "tests" / "browser"


def test_the_new_modules_are_served():
    for name in ("sound-identity.js", "glyph-select.js"):
        assert mia_http.STATIC[f"/{name}"] == name


def test_sound_identity_is_pure_and_names_every_kind():
    source = (UI / "sound-identity.js").read_text()
    assert not re.search(r"^\s*import\b", source, re.M)
    assert not re.search(r"\b(fetch|document|window\.)", source)
    kinds = re.findall(r"kind\('([a-z]+)'", source)
    assert kinds == ["kick", "snare", "tom", "hat", "cymbal", "clap", "snap", "drop", "shaker", "click", "percussion"]
    glyphs = (UI / "glyphs.js").read_text()
    for name in kinds:
        assert re.search(rf"^\s+{name}: line\(", glyphs, re.M), name


def test_the_sound_choice_is_a_listbox_not_a_native_select():
    editor = (UI / "beat-maker.js").read_text()
    assert 'name="beat-sound"' not in editor and 'name="beat-track"' not in editor
    assert "glyphSelectMarkup({name: 'beat-sound'" in editor and "glyphSelectMarkup({name: 'beat-track'" in editor
    picker = (UI / "glyph-select.js").read_text()
    for part in ('role="listbox"', 'role="option"', "aria-activedescendant", 'aria-haspopup="listbox"', "aria-expanded", "'Escape'", "Home: 0", "End: all.length - 1"):
        assert part in picker


def test_rhythm_keys_have_their_own_scope():
    actions = (UI / "actions.js").read_text()
    assert "rhythm: {name: 'Beat Maker', within: 'studio'}" in actions
    for action, key in (("rhythm.hit", "'1'"), ("rhythm.accent", "'2'"), ("rhythm.hold", "'3'"), ("rhythm.rest", "'4'"),
                        ("rhythm.ring-add", "'Shift+R'"), ("rhythm.division", "'T'")):
        assert re.search(rf"action\('{re.escape(action)}', '[^']+', '[\w-]+', 'rhythm', \[{re.escape(key)}\]", actions), action
    assert "['rhythm', '[data-beat-maker]']" in (UI / "shortcuts.js").read_text()


def test_the_layout_is_three_columns_around_a_fitting_circle():
    style = (UI / "style.css").read_text()
    assert 'grid-template-areas:"rhythm centre side"' in style
    assert "minmax(200px,1fr) minmax(0,2fr) minmax(250px,1fr)" in style
    assert "width:min(100cqw,100cqh); height:min(100cqw,100cqh)" in style
    assert "container:beat-centre / size" in style


def test_the_checks_exist_and_are_documented():
    for name in ("verify-beat-maker-layout.cjs", "verify-sound-identity.mjs"):
        assert (BROWSER / name).is_file()
    catalog = (UI / "docs-catalog.js").read_text()
    for entry in ("'beats.sound'", "'beats.division'", "[data-glyph-select=beat-sound]", "[data-beat=division]"):
        assert entry in catalog
