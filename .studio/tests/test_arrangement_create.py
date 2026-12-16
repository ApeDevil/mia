# SPDX-License-Identifier: GPL-3.0-or-later
"""Creating in the Arrangement (issue 133): a browser module that opens the creative dock at a lane position.

It adds no Core operation, schema or route and writes nothing itself: capture and Add stay the dock's existing
revision-checked handoffs. The browser behaviour is checked by tests/browser/verify-arrangement-create.cjs.
"""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_module_is_served():
    assert mia_http.STATIC["/arrangement-create.js"] == "arrangement-create.js"


def test_creating_reaches_no_core_operation_or_network_itself():
    source = code("arrangement-create.js")
    assert not re.search(r"\bop\(|fetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|getUserMedia|AudioContext", source)
    assert "import('/melody-plan.js')" in source


def test_voice_lynxtone_and_the_beat_maker_are_offered():
    tools = re.findall(r"id: '([a-z]+)', label: '([A-Za-z ]+)'", code("arrangement-create.js"))
    assert tools == [("microphone", "Voice"), ("keyboard", "LYNXtone"), ("beats", "Beat Maker")]
    # Issue 135: the Beat Maker's target and a placed rhythm come from its pure model, with no request.
    assert "from '/beat-maker-model.js'" in (UI / "arrangement-create.js").read_text()
    assert "'beat-edit':(clip,control)=>{toolOpener=control;return creator.editRhythm(clip);}" in (UI / "app.js").read_text()
    assert "creation?.rhythmMarkup?.(detail,clip.id)" in (UI / "composition.js").read_text()


def test_studio_hands_the_choice_to_the_creative_dock():
    app = (UI / "app.js").read_text()
    assert 'from "/arrangement-create.js"' in app
    assert "begin:choice=>{toolOpener=creator.control;return dock.begin(choice);}" in app
    assert "'arrangement-create':(_,control)=>creator.open(control)" in app
    dock = code("creative-dock.js")
    begin = dock[dock.index("async begin("):dock.index("async close()")]
    assert "op(" not in begin and "fetch(" not in begin
    panel = (UI / "keyboard-panel.js").read_text()
    target = panel[panel.index("    setTarget(value) {"):panel.index("    draft() {")]
    assert "op(" not in target and "fetch(" not in target


def test_the_affordance_is_documented_for_docs_mode():
    catalog = (UI / "docs-catalog.js").read_text()
    for entry in ("'studio.create'", "'studio.create-voice'", "'studio.create-lynxtone'", "'studio.create-beats'"):
        assert entry in catalog
    assert 'data-doc="studio.create"' in (UI / "arrangement-create.js").read_text()
