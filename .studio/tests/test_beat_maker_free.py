# SPDX-License-Identifier: GPL-3.0-or-later
"""Snap or free placement of the Beat Maker's strokes (owner request, 2026-12-29).

Each Part chooses for itself. The model is checked by verify-beat-maker-model.mjs and the running editor by
tests/browser/verify-beat-maker-free.cjs. Here a freely placed beat passes the composition's own Pattern contract:
fixtures/free-beat.json is what the model writes for it, which verify-beat-maker-model.mjs holds the model to."""
import json

from tools import studio
from tools.composition import Pattern

UI = studio.STUDIO / "mia-ui"


def test_a_freely_placed_beat_is_a_valid_pattern_without_overlaps():
    beat = json.loads((studio.STUDIO / "tests/fixtures/free-beat.json").read_text())
    events = [{"id": f"e{n}", **event} for n, event in enumerate(beat["events"])]
    pattern = Pattern.model_validate({"id": "beat", "duration": 4, "events": events, "description": beat["description"]})
    assert [event.beat for event in pattern.events] == [0.5, 1.333, 3, 3.95]
    assert all(a.beat + a.duration <= b.beat for a, b in zip(pattern.events, pattern.events[1:]))


def test_the_choice_belongs_to_one_part_and_is_documented():
    editor = (UI / "beat-maker.js").read_text()
    assert editor.count("${placementMarkup(i)}") == 2 and 'data-beat="placement" data-ring="${i}"' in editor
    catalog = (UI / "docs-catalog.js").read_text()
    assert "'beats.placement': {title: 'Snap or free'" in catalog and "[data-beat=placement]" in catalog
