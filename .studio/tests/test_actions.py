# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared actions and shortcuts (issue 147): one registry for keys, hints, the ? reference and Docs.

The metadata and chord rules are a pure browser module checked by tests/browser/verify-actions.mjs; the running
Studio by tests/browser/verify-shortcuts.cjs. These tests pin the contract on the source: the registry is pure and
served, owners read their keys from it instead of spelling them, and the one dispatcher keeps text fields, dialogs,
key repeats and musical keys out of actions.
"""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_registry_is_served_and_pure():
    assert mia_http.STATIC["/actions.js"] == "actions.js"
    assert mia_http.STATIC["/shortcuts.js"] == "shortcuts.js"
    registry = code("actions.js")
    assert "import " not in registry
    assert not re.search(r"\bop\(|fetch\(|localStorage|sessionStorage|document\.|window\.|navigator\.", registry)
    assert not re.search(r"\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource)\b|\bop\(", code("shortcuts.js"))


def test_owners_read_their_keys_from_the_registry():
    for name, ids in {"keyboard-take-view.js": ["capture.undo", "capture.redo", "capture.duplicate", "capture.play"],
                      "lab-timeline.js": ["lab.undo", "lab.redo", "lab.duplicate", "lab.play", "lab.split", "lab.loop"],
                      "docs-mode.js": ["docs.toggle"]}.items():
        source = code(name)
        for action in ids:
            assert f"matches(event, '{action}')" in source, (name, action)
    assert "key.toLowerCase() === 'd'" not in code("keyboard-take-view.js")
    assert "key === 'd'" not in code("lab-timeline.js")


def test_no_control_spells_its_keys_in_a_label():
    for name in ["composition.js", "keyboard-take-view.js", "lab-timeline.js", "docs-mode.js", "app.js"]:
        source = code(name)
        assert not re.search(r"\((Ctrl|⌘)\+[A-Z]", source), name
        assert not re.search(r"\((S|L|Space)\)'", source), name


def test_app_has_one_dispatcher_and_no_private_sheet():
    app = code("app.js")
    assert "installShortcuts({studio:()=>state.tab==='Studio'});" in app
    assert "openShortcuts" not in app and "shortcut-sheet" not in app
    assert "event.key==='?'" not in app and "event.key===' '" not in app
    assert "toLowerCase()==='z'" not in app


def test_the_dispatcher_guards_text_dialogs_repeats_and_musical_keys():
    shortcuts = code("shortcuts.js")
    dispatch = shortcuts[shortcuts.index("function onKeyDown(event) {"):shortcuts.index("function decorate(")]
    for guard in ["event.defaultPrevented", "event.isComposing", "closest?.(TEXT)", "querySelector(MODAL)",
                  "classList.contains('musical-keys') && !allowedWhileMusical(item, chord)", "event.repeat && !item.repeat"]:
        assert guard in dispatch, guard
    assert "remember(STORE, overridesOf(bindings))" in shortcuts


def test_tagged_controls_name_known_actions():
    registry = (UI / "actions.js").read_text()
    known = set(re.findall(r"action\('([a-z.]+)'", registry))
    tagged = set()
    for path in UI.glob("*.js"):
        tagged |= set(re.findall(r'data-shortcut="([a-z.]+)"', path.read_text()))
        tagged |= set(re.findall(r"shortcut: '([a-z.]+)'", path.read_text()))
        tagged |= set(re.findall(r"dataset\.shortcut ?= ?'([a-z.]+)'", path.read_text()))
    tagged |= {f"tool.{tool}" for tool in ("keyboard", "microphone", "beats")}
    tagged.discard("tool.")
    assert tagged and tagged <= known, tagged - known
