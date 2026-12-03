# SPDX-License-Identifier: GPL-3.0-or-later
"""Check published contracts without downloading recordings or private scores."""
import json

import pytest

from tools import mia_sound, paths
from tools.model import Instrument, Project
from tools.composition import Clip, Event, Pattern, ProjectV2
from tools.performance import Performance


@pytest.mark.parametrize(("name", "model"), [
    ("project", Project), ("sound", mia_sound.Sound), ("project-v2", ProjectV2),
    ("pattern", Pattern), ("event", Event), ("clip", Clip), ("performance", Performance),
])
def test_checked_in_schema_matches_model(name, model):
    schema = paths.resolve(f"studio:schemas/{name}.schema.json")
    assert json.loads(schema.read_text()) == model.model_json_schema()


def test_shared_instruments_reference_declared_samples():
    catalog = json.loads(paths.resolve("shared:Instruments/registry.json").read_text())
    assets = paths.registry()
    for authored in catalog.values():
        instrument = Instrument.model_validate(authored)
        definition = paths.resolve(instrument.path)
        assert definition.is_file()
        if instrument.engine != "sfizz":
            continue
        mapped = {
            (definition.parent / line.split("sample=", 1)[1].split(" pitch_keycenter=", 1)[0]).resolve()
            for line in definition.read_text().splitlines() if "sample=" in line
        }
        declared = {paths.resolve(assets[asset]["path"]) for asset in instrument.assets}
        assert mapped and mapped == declared
