# SPDX-License-Identifier: GPL-3.0-or-later
"""Arrangement's creative dock (#65): a browser module over existing Core operations.

The dock adds no Core operation, schema or route. These checks pin its boundary: it is served, it reaches the Core
only through the operations its handoffs already use, the only request it makes itself is the existing Recording
import, and Studio wires it into the Arrangement only. The browser behaviour is checked by
tests/browser/verify-creative-dock.cjs.
"""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    """The module without its line comments."""
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_dock_module_is_served():
    assert mia_http.STATIC["/creative-dock.js"] == "creative-dock.js"
    assert (UI / "creative-dock.js").is_file()


def test_the_dock_uses_only_existing_operations_and_the_recording_import():
    dock = code("creative-dock.js")
    # audio_transform (#67): an edited voice pass is kept as the Audio Editor's existing sequence recipe.
    assert set(re.findall(r"op\('([a-z_]+)'", dock)) == {"composition_inspect", "composition_apply", "composition_undo", "audio_transform"}
    # Its one request of its own is the existing Recording import of a kept take.
    assert len(re.findall(r"\bfetch\(", dock)) == 1 and "fetch('/api/audio-import?' + new URLSearchParams({project: projectId()})" in dock
    assert not re.search(r"XMLHttpRequest|WebSocket|sendBeacon|EventSource|'render[_']|melody_audition", dock)
    # Its one batch places a kept take: the Audio Clip and, when the take passes the song end, the Section before it.
    assert dock.count("op('composition_apply'") == 1
    assert set(re.findall(r"action: '([a-z_]+)'", dock)) == {"section_append", "audio_clip_add"}
    # Playing and capture stay the Keyboard panel's; recording stays the take recorder's.
    assert "from '/take-recorder.js'" in (UI / "creative-dock.js").read_text()
    assert "getUserMedia" not in dock
    # Its voice clock (#67) is the page's one AudioContext (#88), in which the song plays and the microphone is captured.
    assert "AudioContext(" not in dock and "context: () => pageContext()" in dock


def test_the_keyboard_panel_exposes_the_dock_surface_without_writing():
    panel = (UI / "keyboard-panel.js").read_text()
    for name in ("observe(fn)", "setAnchor(beat)", "draft()", "unsaved:"):
        assert name in panel
    # The draft description reaches the Core nowhere.
    draft = panel[panel.index("    draft() {"):panel.index("    unsaved:")]
    assert "op(" not in draft and "fetch(" not in draft


def test_studio_wires_the_dock_into_the_arrangement_only():
    app = (UI / "app.js").read_text()
    assert 'from "/creative-dock.js"' in app
    assert "'creative-dock':(tool,control,event)=>control?.closest?.('#tool-row')?toolTab(tool,event):openTool(tool,control)" in app
    assert "return dock.toggle(tool);" in app
    assert '<div class="tool-row" id="tool-row" role="toolbar" aria-label="Tools">${toolRowMarkup()}</div>' in app and "creative-dock-slot" in app
    assert "void dock.attach($('creative-dock-slot'),detail)" in app
    # Delete and Undo inside the dock never edit the arrangement.
    assert "if(event.key!=='Delete'||!editableStudio()||event.target.closest?.('.creative-dock'))return;" in app
    assert "const outsideDock=event=>!event.target.closest?.('.creative-dock');" in app
    assert "registerAction('composition.undo',{available:event=>editableStudio()&&outsideDock(event)" in app
    assert "registerAction('composition.redo',{available:event=>editableStudio()&&outsideDock(event)" in app
    recorder = (UI / "take-recorder.js").read_text()
    assert "async finish()" in recorder
