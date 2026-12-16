# SPDX-License-Identifier: GPL-3.0-or-later
"""The unified Studio interaction model (issue 144): one Studio entry with the song as persistent context.

The routes and the selection-to-tool rule are a pure browser module checked by tests/browser/verify-studio-model.mjs;
the behaviour in the running Studio by tests/browser/verify-studio-model.cjs. These tests pin the contract on the
source: no Core operation, request or storage is added, tools never become history entries, and each project keeps
its own view of the song.
"""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_model_is_served_and_pure():
    assert mia_http.STATIC["/studio-model.js"] == "studio-model.js"
    model = code("studio-model.js")
    assert "import " not in model
    assert not re.search(r"\bop\(|fetch\(|localStorage|sessionStorage|history\.|location\.|document\.|window\.", model)


def test_studio_routes_come_from_the_model():
    app = (UI / "app.js").read_text()
    assert "const studio=readStudioRoute(args);" in app
    assert "studioRouteParams({view:mode,project:state.project,tool:dock.open&&!dock.collapsed?dock.tool:null})" in app
    assert "studioModes" not in app


def test_opening_or_closing_a_tool_is_not_a_history_entry():
    app = code("app.js")
    changed = app[app.index("function toolChanged(){"):app.index("let toolOpener=null;")]
    assert "history.replaceState(" in changed and "pushState" not in changed
    dock = code("creative-dock.js")
    assert "changed = () => {}" in dock
    assert dock.count("changed();") >= 3


def test_closing_a_tool_returns_the_focus_to_where_it_was_opened():
    app = code("app.js")
    assert "if(!dock.open)returnFocus();" in app
    assert ".music-block[aria-pressed=true]" in app[app.index("function returnFocus(){"):app.index("async function openTool(")]
    assert "get control() { return returnFocus; }" in (UI / "arrangement-create.js").read_text()


def test_the_dock_offers_no_second_tool_switch():
    dock = code("creative-dock.js")
    assert 'data-dock="tool"' not in dock
    assert "data-dock-title" in dock
    assert "[data-dock=tool]" not in (UI / "docs-catalog.js").read_text()


def test_each_project_keeps_its_own_view_of_the_song():
    composition = code("composition.js")
    assert "viewOfProject.set(selection.project," in composition
    assert "Object.assign(selection,fresh,viewOfProject.get(p.id),{project:p.id});" in composition
    app = code("app.js")
    assert "rememberStudioScroll();" in app and "restoreStudioScroll(detail.project.id);" in app


def test_the_interaction_model_is_specified():
    page = (studio.STUDIO / "docs" / "architecture" / "creative-workspace.md").read_text()
    assert "## Unified Studio interaction model" in page
    for view in ("`#studio?view=Editor", "`#studio?view=Keyboard", "`#studio?view=Mixer", "`#studio?view=Review"):
        assert view in page


def test_every_studio_view_and_tool_has_a_workspace_area():
    model = code("studio-model.js")
    views = dict(re.findall(r"(\w+): '(\w+)'", re.search(r"VIEW_AREAS = Object\.freeze\(\{([^}]*)\}", model)[1]))
    tools = dict(re.findall(r"(\w+): '(\w+)'", re.search(r"TOOL_AREAS = Object\.freeze\(\{([^}]*)\}", model)[1]))
    assert set(views) == set(re.findall(r"'(\w+)'", re.search(r"STUDIO_VIEWS = Object\.freeze\(\[([^\]]*)\]", model)[1]))
    assert set(tools) == set(re.findall(r"'(\w+)'", re.search(r"STUDIO_TOOLS = Object\.freeze\(\[([^\]]*)\]", model)[1]))
    tokens = (UI / "tokens.css").read_text()
    for area in {*views.values(), *tools.values(), "nav", "resources", "monitor"}:
        assert f"[data-area={area}]" in tokens, area
    page = (UI / "index.html").read_text()
    assert 'class="app-header" data-area="nav"' in page and 'data-area="monitor"' in page and 'id="inspector" aria-label="Inspector" data-area="resources"' in page
    assert "view.dataset.area=VIEW_AREAS[state.mode]" in code("app.js")
    assert code("creative-dock.js").count("root.dataset.area = TOOL_AREAS[tool];") == 2
