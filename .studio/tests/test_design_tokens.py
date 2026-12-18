# SPDX-License-Identifier: GPL-3.0-or-later
"""The interface has one token source with two themes; colours stay legible and distinguishable."""
import json
import re
from pathlib import Path

import pytest

UI = Path(__file__).resolve().parents[1] / "mia-ui"
TOKENS = UI / "tokens.css"
MIRROR = Path(__file__).resolve().parents[1] / "docs" / "design" / "tokens.json"
FAMILIES = ("intent", "composition", "sound", "voice", "audio")
AREAS = ("nav", "arrangement", "notes", "lynxtone", "voice", "beats", "mixer", "sample", "resources", "monitor", "review")
LEVELS = ("base", "group", "raised", "hover", "press")
COLOUR = re.compile(r"#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\(")

# Machado, Oliveira and Fernandes (2009), severity 1.0, applied in linear sRGB. Qualification only.
CVD = {
    "normal": ((1, 0, 0), (0, 1, 0), (0, 0, 1)),
    "protan": ((0.152286, 1.052583, -0.204868), (0.114503, 0.786281, 0.099216), (-0.003882, -0.048116, 1.051998)),
    "deutan": ((0.367322, 0.860646, -0.227968), (0.280085, 0.672501, 0.047413), (-0.011820, 0.042940, 0.968881)),
    "tritan": ((1.255528, -0.076749, -0.178779), (-0.078411, 0.930809, 0.147602), (0.004733, 0.691367, 0.303900)),
}


def blocks():
    text = re.sub(r"/\*.*?\*/", "", TOKENS.read_text(), flags=re.S)
    found = {}
    for selector, body in re.findall(r"([^{}]+)\{([^{}]*)\}", text):
        found[selector.strip()] = dict(re.findall(r"--([\w-]+)\s*:\s*([^;]+);", body))
    return found


def themes():
    found = blocks()
    ref, dark = found[":root"], found[":root, [data-theme=dark]"]
    light = {**dark, **found["[data-theme=light]"]}

    def resolve(table, name, depth=0):
        value = table.get(name, ref.get(name, "")).strip()
        match = re.fullmatch(r"var\(--([\w-]+)\)", value)
        return resolve(table, match[1], depth + 1) if match and depth < 8 else value

    return {theme: {name: resolve(table, name) for name in table} for theme, table in (("dark", dark), ("light", light))}


def rgb(value):
    value = value.lstrip("#")
    if len(value) in (3, 4):
        value = "".join(c * 2 for c in value)
    return tuple(int(value[i:i + 2], 16) / 255 for i in (0, 2, 4))


def linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def contrast(a, b):
    def luminance(colour):
        r, g, b_ = (linear(c) for c in rgb(colour))
        return 0.2126 * r + 0.7152 * g + 0.0722 * b_
    high, low = sorted((luminance(a), luminance(b)), reverse=True)
    return (high + 0.05) / (low + 0.05)


def oklab(colour, matrix):
    lin = [linear(c) for c in rgb(colour)]
    r, g, b = (max(0.0, min(1.0, sum(m * c for m, c in zip(row, lin)))) for row in matrix)
    l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) ** (1 / 3)
    m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) ** (1 / 3)
    s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) ** (1 / 3)
    return (0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s)


def test_colour_values_live_only_in_the_token_file():
    offenders = []
    for file in sorted(UI.glob("*.css")) + sorted(UI.glob("*.js")) + [UI / "index.html"]:
        if file.name == "tokens.css":
            continue
        for number, line in enumerate(file.read_text().splitlines(), 1):
            if COLOUR.search(re.sub(r"(?:paths|'M|\"M)[^'\"]*", "", line)):
                offenders.append(f"{file.name}:{number}: {line.strip()[:90]}")
    assert not offenders, "Colour literals outside tokens.css:\n" + "\n".join(offenders)


def test_both_themes_define_the_same_semantic_vocabulary():
    found = blocks()
    dark, light = found[":root, [data-theme=dark]"], found["[data-theme=light]"]
    assert set(light) <= set(dark), set(light) - set(dark)
    for family in FAMILIES + ("structure",):
        for part in ("mark", "fill", "fill-hi", "ink"):
            assert f"{family}-{part}" in dark and f"{family}-{part}" in light
    for name in ("select", "focus", "focus-halo", "state-warning", "state-error", "state-positive", "text", "surface-canvas"):
        assert name in light, name


@pytest.mark.parametrize("theme", ["dark", "light"])
def test_text_and_states_are_legible(theme):
    t = themes()[theme]
    for surface in ("surface-canvas", "surface-panel", "surface-raised", "surface-header"):
        assert contrast(t["text"], t[surface]) >= 7, surface
        assert contrast(t["text-2"], t[surface]) >= 4.5, surface
        assert contrast(t["text-3"], t[surface]) >= 3.5, surface
    for family in FAMILIES + ("structure",):
        # Labels inside blocks, resting and selected.
        assert contrast(t[f"{family}-ink"], t[f"{family}-fill"]) >= 4.5, family
        assert contrast(t[f"{family}-ink"], t[f"{family}-fill-hi"]) >= 4.5, family
        # Stripes and glyphs are non-text graphics against the header surface.
        assert contrast(t[f"{family}-mark"], t["surface-header"]) >= 3, family
        # The selection outline is visible on every selected block.
        assert contrast(t["select"], t[f"{family}-fill-hi"]) >= 3, family
    for state in ("state-warning", "state-error", "state-positive"):
        assert contrast(t[state], t["surface-panel"]) >= 4.5, state
    assert contrast(t["focus"], t["surface-canvas"]) >= 3
    assert contrast(t["focus"], t["focus-halo"]) >= 3
    assert contrast(t["action-ink"], t["action-bg"]) >= 7
    for tag in ("red", "orange", "yellow", "lime", "cyan", "blue", "purple", "pink", "grey"):
        assert contrast(t[f"tag-{tag}"], t["surface-header"]) >= 3, tag


@pytest.mark.parametrize("theme", ["dark", "light"])
def test_entity_families_stay_distinct_under_colour_vision_deficiencies(theme):
    t = themes()[theme]
    for vision, matrix in CVD.items():
        marks = {family: oklab(t[f"{family}-mark"], matrix) for family in FAMILIES}
        distances = [100 * sum((x - y) ** 2 for x, y in zip(marks[a], marks[b])) ** .5
                     for i, a in enumerate(FAMILIES) for b in FAMILIES[i + 1:]]
        # Identity is also carried by glyph and wording; this keeps colour a reliable second cue.
        assert min(distances) >= 8, (theme, vision, min(distances))


def test_dtcg_mirror_matches_the_stylesheet():
    mirror = json.loads(MIRROR.read_text())
    t = themes()
    for theme in ("dark", "light"):
        group = mirror["color"][theme]
        flat = {}

        def walk(node, path):
            if "$value" in node:
                flat["-".join(path)] = node["$value"]
            else:
                for key, child in node.items():
                    if not key.startswith("$"):
                        walk(child, path + [key])
        walk(group, [])
        assert flat, theme
        for name, value in flat.items():
            assert t[theme][name].lower() == value.lower(), (theme, name)


@pytest.mark.parametrize("theme", ["dark", "light"])
def test_logo_ink_follows_the_theme_and_stays_visible(theme):
    t = themes()[theme]
    for name in ("brand", "brand-mid", "brand-end"):
        assert contrast(t[name], t["surface-panel"]) >= 3, (theme, name)


def test_sidebar_logo_draws_the_brand_asset_whole():
    brand = (Path(__file__).resolve().parents[1] / "docs" / "brand" / "mia-harmonic-ribbon.svg").read_text()
    page = (UI / "index.html").read_text()
    shapes = re.compile(r'<path d="[^"]+"|<circle [^/]*')
    assert len(shapes.findall(brand)) == 16
    assert shapes.findall(page) == [s.replace(' fill="#a8e4bf"', ' class="logo-dot"') for s in shapes.findall(brand)]
    assert 'viewBox="0 0 1020 208"' in page and 'aria-label="Mia"' in page


@pytest.mark.parametrize("theme", ["dark", "light"])
def test_docs_mode_marks_stand_out_on_every_surface(theme):
    t = themes()[theme]
    for surface in ("surface-canvas", "surface-panel", "surface-raised", "surface-header", "surface-lane"):
        assert contrast(t["docs-mark"], t[surface]) >= 3, surface
    assert contrast(t["docs-ink"], t["docs-fill"]) >= 4.5
    assert contrast(t["docs-ink"], t["surface-panel"]) >= 4.5


def mix(base, lift, amount):
    """CSS color-mix(in srgb, base, lift amount%): interpolation of gamma-encoded sRGB channels."""
    share = float(amount.rstrip("%")) / 100
    return "#" + "".join(f"{round(255 * (a * (1 - share) + b * share)):02x}" for a, b in zip(rgb(base), rgb(lift)))


def area_surfaces(t, area):
    base = t[f"area-{area}"]
    levels = {"base": base}
    for level in LEVELS[1:]:
        levels[level] = mix(base, t[f"area-{level}-lift"], t[f"area-{level}-amount"])
    return levels


def test_every_area_scope_resolves_one_area_base():
    found = blocks()
    scope = found["[data-area]"]
    assert {"surface-canvas", "surface-lane", "surface-panel", "surface-header", "surface-raised", "surface-hover"} <= set(scope)
    for area in AREAS:
        assert found[f"[data-area={area}]"] == {"area-base": f"var(--area-{area})"}, area
    for theme in ("dark", "light"):
        assert {f"area-{area}" for area in AREAS} <= set(themes()[theme]), theme


@pytest.mark.parametrize("theme", ["dark", "light"])
def test_text_states_and_marks_stay_legible_on_every_area(theme):
    t = themes()[theme]
    for area in AREAS:
        levels = area_surfaces(t, area)
        for level in ("base", "group", "raised"):
            surface = levels[level]
            where = (theme, area, level)
            assert contrast(t["text"], surface) >= 7, where
            assert contrast(t["text-2"], surface) >= 4.5, where
            assert contrast(t["text-3"], surface) >= 3.5, where
            # Disabled stays readable as a word, yet reads quieter than the quietest enabled text.
            assert 2 <= contrast(t["text-disabled"], surface) < contrast(t["text-3"], surface), where
            for state in ("state-warning", "state-error", "state-positive"):
                assert contrast(t[state], surface) >= 4.5, (where, state)
            assert contrast(t["focus"], surface) >= 3, where
            assert contrast(t["select"], surface) >= 3, where
            assert contrast(t["docs-mark"], surface) >= 3, where
            for family in FAMILIES + ("structure",):
                assert contrast(t[f"{family}-mark"], surface) >= 3, (where, family)
            for tag in ("red", "orange", "yellow", "lime", "cyan", "blue", "purple", "pink", "grey"):
                assert contrast(t[f"tag-{tag}"], surface) >= 3, (where, tag)
        assert contrast(t["text"], levels["hover"]) >= 7, (theme, area, "hover")
        assert contrast(t["text"], levels["press"]) >= 7, (theme, area, "press")


@pytest.mark.parametrize("theme", ["dark", "light"])
def test_areas_are_subtle_and_distinct(theme):
    t = themes()[theme]
    bases = {area: oklab(t[f"area-{area}"], CVD["normal"]) for area in AREAS}
    neutral = oklab(t["surface-panel"], CVD["normal"])
    for area, lab in bases.items():
        # A tint, not a colour: chroma stays far below every entity mark.
        assert (lab[1] ** 2 + lab[2] ** 2) ** .5 < .035, (theme, area)
        assert abs(lab[0] - neutral[0]) < .08, (theme, area)

    def distance(a, b):
        return 100 * sum((x - y) ** 2 for x, y in zip(bases[a], bases[b])) ** .5
    assert min(distance("review", area) for area in AREAS if area != "review") >= 1.6, theme
    side_by_side = ("arrangement", "notes", "lynxtone", "voice", "beats", "sample", "mixer", "resources")
    for i, a in enumerate(side_by_side):
        for b in side_by_side[i + 1:]:
            assert distance(a, b) >= .6, (theme, a, b)
