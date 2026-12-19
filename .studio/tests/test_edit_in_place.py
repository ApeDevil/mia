# SPDX-License-Identifier: GPL-3.0-or-later
"""Editing Clips in place (issue 150).

Which editor a Clip opens is a pure browser module checked by tests/browser/verify-clip-editing.mjs; the running Studio
by tests/browser/verify-edit-in-place.cjs (a song playing while each kind of Clip is edited and left again). These
tests pin the contract on the source: the module makes no request, the edits go through the existing revision-checked
forms and gestures, and Esc returns to the originating Clip.
"""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_editor_choice_is_served_and_pure():
    assert mia_http.STATIC["/clip-editing.js"] == "clip-editing.js"
    model = code("clip-editing.js")
    assert "import " not in model
    assert not re.search(r"\bop\(|fetch\(|localStorage|sessionStorage|history\.|location\.|document\.|window\.", model)


def test_double_click_enter_and_the_inspector_share_one_path():
    app = code("app.js")
    assert app.count("editInPlace(") >= 4
    dblclick = app[app.index("document.addEventListener('dblclick',event=>{\n  const block"):]
    assert "editInPlace(block)" in dblclick.split("});", 1)[0]
    assert "event.key==='Enter'" in app and "getAttribute('aria-pressed')==='true'" in app
    detail = app[app.index("'open-detail':()=>{"):app.index("'run-monitor':")]
    assert "editInPlace(block)" in detail and "navigate(" not in detail


def test_a_placed_rhythm_opens_the_beat_maker_and_returns_to_its_clip():
    app = code("app.js")
    body = app[app.index("async function editInPlace(block){"):app.index("async function closeEditor(){")]
    assert "placedRhythm" in body and "creator.editRhythm(editor.id)" in body and "toolOpener=" in body
    dock = code("creative-dock.js")
    assert "['beats', 'bass'].includes(tool) && event.target.closest('.creative-dock')" in dock


def test_esc_closes_the_editor_and_returns_to_the_clip_but_not_from_a_field():
    app = code("app.js")
    keys = app[app.index("document.addEventListener('keydown',async event=>{"):]
    guard = keys.index("closest('input,textarea,select,[contenteditable=true]')")
    esc = keys.index("closest('#detail-dock')){")
    assert guard < esc < keys.index("composition.clearSelection?.()")
    close = app[app.index("async function closeEditor(){"):app.index("async function openTool(")]
    assert "clipSelector(target)" in close and ".focus(" in close


def test_audio_edits_moved_to_the_editor_unchanged():
    composition = code("composition.js")
    editor = composition[composition.index("function audioEditor(detail) {"):composition.index("function phraseSelection(detail) {")]
    for form in ("form('audio_clip_edit'", "form('audio_clip_duplicate'", "form('audio_clip_split'", "btn('Remove Audio Clip','audio_clip_remove')"):
        assert form in editor
    inspector = composition[composition.index("function inspector(detail) {"):]
    assert "form('audio_clip_edit'" not in inspector and "'open-detail'" in inspector


def test_docs_explain_editing_in_place():
    catalog = code("docs-catalog.js")
    assert "'studio.edit-in-place':" in catalog and "['#detail-subject', 'studio.edit-in-place']" in catalog
    assert "on the selected Clip, edit it in place" in code("actions.js")
