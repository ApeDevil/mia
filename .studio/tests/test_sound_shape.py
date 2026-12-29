# SPDX-License-Identifier: GPL-3.0-or-later
"""Shaped sounds: length and pitch change apart from each other, and a kit plays exactly the auditioned shape."""
import json
import re

import numpy as np
import pytest

from tools import mia_core, paths, sound_shape, studio
from tools.composition_contracts import SoundShape
from tools.sound_graph_render import audio_file
from tests.test_graph_instruments import authored_v2, perform  # noqa: F401  (pytest fixture)

RATE = 48000


def decaying_tone(hz=220, seconds=.6):
    time = np.arange(round(seconds * RATE)) / RATE
    return (.5 * np.sin(2 * np.pi * hz * time) * np.exp(-time * 4))[:, None]


def shaped(pcm, **changes):
    return sound_shape.shaped(pcm, RATE, {**sound_shape.NEUTRAL, **changes})


def strongest_hz(pcm):
    spectrum = np.abs(np.fft.rfft(pcm[:, 0] * np.hanning(len(pcm)), 1 << 18))
    return np.argmax(spectrum) * RATE / (1 << 18)


@pytest.mark.parametrize("length", [25, 60, 150, 400])
def test_length_keeps_the_pitch(length):
    tone = decaying_tone()
    out = shaped(tone, length=length)
    assert len(out) == round(len(tone) * length / 100)
    assert strongest_hz(out) == pytest.approx(220, rel=.02)
    assert np.max(np.abs(out)) <= np.max(np.abs(tone)) + 1e-9


@pytest.mark.parametrize("pitch", [-12, -5, 7, 12])
def test_pitch_keeps_the_length(pitch):
    tone = decaying_tone()
    out = shaped(tone, pitch=pitch)
    assert len(out) == len(tone)
    assert strongest_hz(out) == pytest.approx(220 * 2 ** (pitch / 12), rel=.02)


def test_a_longer_sound_has_no_holes_and_keeps_its_attack():
    tone = decaying_tone()
    out = shaped(tone, length=300)
    assert np.allclose(out[:480], tone[:480], atol=1e-6)
    frames = out[:len(out) // 480 * 480, 0].reshape(-1, 480)
    level = np.sqrt((frames ** 2).mean(axis=1))[:-2]
    assert np.all(level[1:] > level[:-1] * .5)


def test_soft_start_and_fade_shape_the_edges_only():
    tone = np.full((RATE // 2, 1), .5)
    soft = shaped(tone, attack=100)
    assert soft[0, 0] == 0 and soft[2400, 0] < .3 and soft[4800, 0] == pytest.approx(.5)
    faded = shaped(tone, fade=50)
    assert faded[RATE // 4 - 1, 0] == pytest.approx(.5) and faded[-1, 0] == 0 and faded[RATE * 3 // 8, 0] < .2


def test_noise_and_stereo_and_the_shortest_sounds_stay_finite():
    noise = np.random.default_rng(1).normal(0, .1, (3000, 2))
    for frames in (1, 7, 400, 3000):
        out = shaped(noise[:frames], length=400, pitch=-12, attack=200, fade=100)
        assert out.shape == (max(1, len(sound_shape.audible(noise[:frames])) * 4), 2) and np.all(np.isfinite(out))


def test_a_neutral_shape_is_the_sound_itself(authored_v2):
    call = {"project_id": "GRAPH-V2", "sound_id": "first"}
    plain = mia_core.dispatch("graph_sound_preview", call)
    assert mia_core.dispatch("graph_sound_preview", {**call, "shape": {"length": 100}})["key"] == plain["key"]
    with pytest.raises(ValueError):
        mia_core.dispatch("graph_sound_preview", {**call, "shape": {"length": 1000}})


def test_a_kit_plays_the_auditioned_shape_and_leaves_the_sound_alone(authored_v2):
    shape = {"length": 150, "pitch": 3, "attack": 0, "fade": 40}
    call = {"project_id": "GRAPH-V2", "sound_id": "first"}
    plain = mia_core.dispatch("graph_sound_preview", call)
    heard = mia_core.dispatch("graph_sound_preview", {**call, "shape": shape})
    assert heard["sha256"] != plain["sha256"]
    member = {"sound_id": "first", "owner_id": "GRAPH-V2"}
    kit = perform("graph_kit_create", members=[{**member, "key": 36}, {**member, "key": 38, "shape": shape}])["changed"]
    perform("instrument_track_create", instrument_id=kit["id"], changes={"name": "Beat"})
    records = paths.registry("GRAPH-V2")
    by_shape = {json.dumps(records[asset].get("shape"), sort_keys=True): records[asset] for asset in kit["assets"]}
    assert by_shape["null"]["sha256"] == plain["sha256"] and "shape_method" not in by_shape["null"]
    kept = by_shape[json.dumps(shape, sort_keys=True)]
    assert paths.resolve(kept["path"], "GRAPH-V2").read_bytes() == audio_file(heard["key"]).read_bytes()
    assert kept["shaped_from_sha256"] == plain["sha256"]
    studio.validate(studio.load_source("GRAPH-V2"), allow_empty=True)
    assert mia_core.dispatch("graph_sound_preview", call)["sha256"] == plain["sha256"]


def test_the_beat_maker_offers_the_same_ranges_as_core():
    interface = (studio.STUDIO / "mia-ui" / "beat-shape.js").read_text()
    offered = {field: re.search(rf"  {field}: Object\.freeze\({{label: '[^']+', neutral: (\S+), min: (\S+), max: (\S+?),", interface).groups()
               for field in SoundShape.model_fields}
    for field, (neutral, low, high) in offered.items():
        assert int(neutral) == SoundShape.model_fields[field].default
        edges = [round(100 * 2 ** (int(edge) / 12)) for edge in (low, high)] if field == "length" else [int(low), int(high)]
        for edge in edges:
            SoundShape.model_validate({field: edge})
