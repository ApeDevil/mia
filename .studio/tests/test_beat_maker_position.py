# SPDX-License-Identifier: GPL-3.0-or-later
"""Musical position in the Beat Maker and the Academy (issue 192, program 189).

The browser's Musical Time module says where a Step falls (bar, beat, subdivision and spoken count); the Step inspector and the
Academy's counting lesson both read it, so they never disagree. The positions themselves are checked by
tests/browser/verify-musical-position.mjs and the surfaces by tests/browser/verify-beat-maker-position.cjs."""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_position_lives_in_the_served_musical_time_module_and_stays_pure():
    assert mia_http.STATIC["/musical-time.js"] == "musical-time.js"
    position = code("musical-time.js")
    assert "export function positionOf(grid, index)" in position
    assert not re.search(r"^import ", position, re.M)
    assert not re.search(r"\b(fetch|document|window|localStorage|AudioContext)\b", position)


def test_the_step_inspector_and_the_academy_share_it():
    assert "export const stepGrid" in code("beat-maker-model.js")
    editor = code("beat-maker.js")
    assert "positionMarkup(positionOf(stepGrid(r.steps, c), s), c)" in editor
    for field in ("data-beat-step-bar", "data-beat-step-beat", "data-beat-step-subdivision", "data-beat-step-count"):
        assert field in editor, field
    academy = code("academy.js")
    assert "from '/musical-time.js'" in academy and "positionOf(g, i)" in academy
    assert re.search(r"id: 'counting-a-bar'[^\n]*requires: \['dividing-the-beat'\]", (UI / "academy-lessons.js").read_text())


def test_the_words_are_documented():
    catalog = (UI / "docs-catalog.js").read_text()
    for entry in ("'beats.position': {title: 'Where a step falls'", "'beats.terms': {title: 'Beat Maker words'",
                  "'academy.counting': {title: 'Step grid'", "['[data-beat-step-position]', 'beats.position']",
                  "['[data-ac-grid]', 'academy.counting']"):
        assert entry in catalog, entry
    sheets = catalog[catalog.index("'dock.beats'"):catalog.index("'dock.listen'")]
    assert not re.search(r"\bRings?\b", sheets)
    assert "'Beat Maker rhythm'" in (UI / "clip-editing.js").read_text()
    for name in ("verify-musical-position.mjs", "verify-beat-maker-position.cjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()
