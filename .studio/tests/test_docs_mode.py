# SPDX-License-Identifier: GPL-3.0-or-later
"""Docs mode (issue 130): one shared documentation mapping behind a global header toggle.

The mapping and the interception run entirely in the browser (mia-ui/docs-catalog.js and docs-mode.js, qualified by
tests/browser/verify-docs-catalog.mjs and verify-docs-mode.cjs). These tests pin the boundary: both modules are served,
the mapping is pure data, documentation makes no request and writes nothing, and the relocated prose lives in the
mapping instead of the normal interface."""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_docs_modules_are_served_and_loaded_by_the_app():
    for name in ("docs-mode.js", "docs-catalog.js", "docs-placement.js"):
        assert mia_http.STATIC[f"/{name}"] == name
    assert 'import {createDocsMode} from "/docs-mode.js";' in code("app.js")
    page = (UI / "index.html").read_text()
    assert 'id="docs-toggle"' in page and 'id="docs-sheet"' in page
    assert page.index('id="docs-toggle"') < page.index('id="theme-toggle"')


def test_the_mapping_is_pure_data_and_documentation_makes_no_request():
    catalog = code("docs-catalog.js")
    assert not re.search(r"^\s*import\b", catalog, re.M)
    for name in ("docs-catalog.js", "docs-mode.js", "docs-placement.js"):
        source = code(name)
        assert not re.search(r"\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource|localStorage|op\()", source), name
    mode = code("docs-mode.js")
    for event in ("pointerdown", "click", "keydown", "input", "change", "submit"):
        assert f"'{event}'" in mode, event
    assert "stopImmediatePropagation" in mode and "addEventListener(type, guard, true)" in mode


def test_relocated_explanations_live_in_the_mapping_not_in_the_interface():
    relocated = {
        "Double-click a lane to add an event": "composition.js",
        "Meter changes relabel bars and never move material": "composition.js",
        "Measured levels of the rendered strips": "production-ui.js",
        "Staged in the browser only": "production-ui.js",
        "Keeping registers the complete take as a private project Recording": "creative-dock.js",
        "Lanes, edits and previews live in this page": "sample-lab.js",
        "Annotations cite material and are never retargeted": "understanding.js",
        "Every lesson starts with sound": "academy.js",
        "Defaults: 96 BPM in 4/4": "index.html",
        "keys type as usual": "keyboard-panel.js",
        "Use headphones: the microphone records what reaches it": "overdub.js",
        "Select a Pattern or Clip to inspect its events": "composition.js",
        "Render the project with track stems to use synchronized monitoring": "stem-monitor.js",
        "record a short whistle or hum": "sample-lab.js",
        "Reusable resources live in the Library": "studio-resources.js",
        "Give a project a title and start composing": "app.js",
    }
    catalog = (UI / "docs-catalog.js").read_text()
    for text, owner in relocated.items():
        assert text in catalog, text
        assert text not in (UI / owner).read_text(), (owner, text)
    for name in ("verify-docs-catalog.mjs", "verify-docs-mode.cjs", "verify-docs-placement.mjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()


def test_panels_show_controls_and_states_while_explanations_wait_for_docs_mode():
    style = (UI / "style.css").read_text()
    hidden = next(line for line in style.splitlines() if line.startswith(".sr-only,"))
    assert ":root:not([data-docs=on]) :is(.ui-note" in hidden and ".dock-title" in hidden and "clip:rect(0,0,0,0)" in hidden
    assert "keys type as usual" not in (UI / "academy.js").read_text()
    for owner in ("creative-dock.js", "keyboard-panel.js", "overdub.js"):
        source = code(owner)
        assert "function say(text, isAlert = false)" in source, owner
        assert "'alert' : 'ui-note'" in source or "classList.toggle('ui-note', !alert)" in source, owner
