# SPDX-License-Identifier: GPL-3.0-or-later
"""Mia's glyphs come from one registry: every name a control asks for exists, and every glyph is used."""
import re
from pathlib import Path

UI = Path(__file__).resolve().parents[1] / "mia-ui"
REGISTRY = UI / "glyphs.js"
SOURCES = [path for path in sorted(UI.glob("*.js")) if path.name not in {"glyphs.js", "lynx-v4-layout.js"}]
GLYPH_CALL = re.compile(r"\b(?:icon|iconButton|iconOnly|kbButton|kbTool|glyphBtn)\(([^()]*?)(?:,|\))")
TOOL_CALL = re.compile(r"\btool\(\s*'([\w-]+)'")
LANE_TOOL_CALL = re.compile(r"\btool\('[\w-]*', '[^']*', '([\w-]+)'")
COMPARISON = re.compile(r"[=!]==?\s*['\"][\w-]*['\"]|['\"][\w-]*['\"]\s*[=!]==?")
GLYPH_FIELD = re.compile(r"\bglyph\s*:\s*['\"]([\w-]+)['\"]")
QUOTED = re.compile(r"['\"]([\w-]+)['\"]")


def registry():
    text = REGISTRY.read_text()
    body = text[text.index("export const GLYPHS"):text.index("export function icon")]
    return re.findall(r"^\s+'?([\w-]+)'?: (?:line|solid)\(", body, re.M)


def requested():
    found = {}
    for path in SOURCES:
        text = path.read_text()
        names = [name for argument in GLYPH_CALL.findall(text) for name in QUOTED.findall(COMPARISON.sub("", argument))]
        names += (LANE_TOOL_CALL if path.name == "lab-timeline.js" else TOOL_CALL).findall(text) + GLYPH_FIELD.findall(text)
        for name in names:
            found.setdefault(name, path.name)
    return found


def test_every_glyph_name_is_defined_once():
    names = registry()
    assert len(names) > 60
    assert len(names) == len(set(names)), sorted({n for n in names if names.count(n) > 1})


def test_every_requested_glyph_exists():
    names = set(registry())
    missing = {name: where for name, where in requested().items() if name not in names}
    assert not missing, missing


def test_every_glyph_is_used_somewhere():
    sources = "\n".join(path.read_text() for path in SOURCES)
    unused = [name for name in registry() if not re.search(rf"['\"]{re.escape(name)}['\"]", sources)]
    assert not unused, unused


def test_the_studio_program_glyphs_exist():
    names = set(registry())
    assert {"lynx", "beats", "timeline", "notes", "microphone", "mixer", "review", "academy", "library",
            "hit", "accent", "hold", "rest", "subdivision", "sustain", "velocity", "quantize"} <= names


def test_icon_markup_and_sizes_have_one_owner():
    ui = (UI / "ui.js").read_text()
    assert "from '/glyphs.js'" in ui and "viewBox" not in ui
    style = re.sub(r"/\*.*?\*/", "", (UI / "style.css").read_text(), flags=re.S)
    literal = [selector.strip() for selector, body in re.findall(r"([^{}]+)\{([^{}]*)\}", style)
               if selector.strip().endswith(".icon") and re.search(r"(?:width|height)\s*:\s*\d", body)]
    assert not literal, literal
    tokens = (UI / "tokens.css").read_text()
    for token in ("--icon-size", "--icon-size-compact", "--icon-size-small", "--icon-size-large", "--icon-stroke"):
        assert f"{token}:" in tokens, token


def test_the_glyph_module_is_served():
    assert '"/glyphs.js": "glyphs.js"' in (UI.parent / "tools" / "mia_http.py").read_text()
