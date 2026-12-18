# SPDX-License-Identifier: GPL-3.0-or-later
"""A browser microphone take reaches Sample Lab through the existing recording import (issue #29).

The browser encodes a take as mono PCM 24-bit WAV (mia-ui/mic-capture.js encodeWav). These tests build the same bytes
from a synthetic hum, so no microphone is needed. They import it with a full attested declaration; the browser's own
keep declares nothing and is checked by test_voice_add.py.
"""
import io
import json
import struct

import numpy as np
import pytest
import soundfile as sf

from tools import audio_assets, mia_core, paths, studio
from test_recorded_audio import PROJECT, project  # noqa: F401  (fixture)

DATE = "2026-12-06"
# A full attested self-recorded declaration.
TAKE_RIGHTS = {
    "creator": "Fixture artist", "source": "Microphone take recorded in Mia from Fake microphone",
    "acquired": DATE, "method": "original",
    "evidence": f"Self-recorded in Mia on {DATE}; the creator attests that they performed and recorded this take.",
    "license": "Self-recorded; all rights reserved by the creator",
    "recording_rights": "Owned by the creator (self-recorded)",
    "composition_rights": "Original material by the creator", "attribution": "",
    "use": True, "modify": True, "commercial": False, "redistribute": False,
}


def browser_wav(samples, rate=48_000):
    """Mirror of encodeWav: RIFF header, mono, 24-bit little-endian integers scaled by 2**23 and clamped."""
    ints = np.clip(np.round(np.clip(samples, -1, 1) * 8_388_608), -8_388_608, 8_388_607).astype("<i4")
    data = b"".join(int(v).to_bytes(3, "little", signed=True) for v in ints)
    header = (b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVE" + b"fmt " +
              struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 3, 3, 24) + b"data" + struct.pack("<I", len(data)))
    return header + data


def hum(seconds=1.5, rate=48_000, frequency=220.0):
    t = np.arange(int(seconds * rate)) / rate
    return .3 * np.sin(2 * np.pi * frequency * t) + .1 * np.sin(2 * np.pi * 2 * frequency * t)


def keep(data, name="Take 20:15"):
    return audio_assets.import_recording(PROJECT, "take-2026-12-06-2015.wav", io.BytesIO(data), len(data),
                                         TAKE_RIGHTS, name)


def test_kept_take_is_private_immutable_and_reaches_sample_lab(project):  # noqa: F811
    before = studio.sha(project)
    data = browser_wav(hum())
    record = keep(data)
    assert record["category"] == "recording" and record["name"] == "Take 20:15"
    assert record["channels"] == 1 and record["sample_rate"] == 48_000 and record["frames"] == 72_000
    assert record["rights"]["method"] == "original" and record["rights"]["review_status"] == "user-attested"
    assert record["clearance"] == "private-use-review"
    original = paths.resolve(record["original"], PROJECT)
    assert original.read_bytes() == data
    working, rate = sf.read(paths.resolve(record["path"], PROJECT), always_2d=True)
    assert rate == 48_000 and working.shape == (72_000, 1)
    np.testing.assert_allclose(working[:, 0], hum(), atol=2 / 8_388_608)
    # Keeping a take changes no arrangement and the same take with the same declaration reuses its identity.
    assert studio.sha(project) == before
    assert keep(data)["id"] == record["id"]

    # Sample Lab: waveform, a selected region, a disposable pitch-preserving audition and a named derivative.
    args = {"project_id": PROJECT, "asset_id": record["id"], "expected": record["sha256"]}
    wave = mia_core.dispatch("audio_waveform", {**args, "start": 12_000, "end": 60_000})
    assert len(wave["channels"]) == 1 and wave["start"] == 12_000
    recipe = {"start": 12_000, "end": 60_000, "steps": [{"op": "pitch-shift", "semitones": 5}]}
    preview = mia_core.dispatch("audio_transform", {**args, "recipe": recipe})
    assert len(mia_core.dispatch("audio_list", {"project_id": PROJECT})) == 1, "an unnamed preview registers nothing"
    derived = mia_core.dispatch("audio_transform", {**args, "recipe": recipe, "name": "Hum up a fourth"})
    assert derived["sha256"] == preview["sha256"] and derived["source_asset"] == record["id"]
    stretched = mia_core.dispatch("audio_transform", {**args, "name": "Hum slower",
                                                      "recipe": {**recipe, "steps": [{"op": "time-stretch", "speed": .75}]}})
    assert stretched["frames"] == pytest.approx(64_000, abs=512)
    assert original.read_bytes() == data and studio.sha(paths.resolve(record["path"], PROJECT)) == record["sha256"]
    names = {row["name"] for row in mia_core.dispatch("audio_list", {"project_id": PROJECT})}
    assert names == {"Take 20:15", "Hum up a fourth", "Hum slower"}
    assert studio.sha(project) == before


def test_failed_or_oversized_take_registers_nothing(project):  # noqa: F811
    before = studio.sha(project)
    data = browser_wav(hum())
    with pytest.raises(ValueError, match="truncated|ended before"):
        audio_assets.import_recording(PROJECT, "take.wav", io.BytesIO(data[:-300]), len(data), TAKE_RIGHTS, "Take")
    long_take = browser_wav(np.zeros(8_000 * 121), rate=8_000)
    with pytest.raises(ValueError):
        keep(long_take)
    with pytest.raises(ValueError):
        keep(data, name=" ")
    with pytest.raises(ValueError):
        audio_assets.import_recording(PROJECT, "take.wav", io.BytesIO(data), len(data), {**TAKE_RIGHTS, "creator": ""}, "Take")
    assert not mia_core.dispatch("audio_list", {"project_id": PROJECT})
    folder = paths.resolve("project:Assets/Audio", PROJECT)
    assert not folder.exists() or not any(item.name.startswith("recording-") for item in folder.iterdir())
    assert studio.sha(project) == before


def test_silent_and_clipped_takes_are_declared_honestly(project):  # noqa: F811
    # The browser warns about silence and clipping but does not alter the take: the import keeps what was recorded.
    silent = keep(browser_wav(np.zeros(24_000)), "Silent take")
    assert silent["frames"] == 24_000
    clipped = np.clip(hum() * 4, -1, 1)
    record = keep(browser_wav(clipped), "Clipped take")
    working, _ = sf.read(paths.resolve(record["path"], PROJECT), always_2d=True)
    assert np.max(np.abs(working)) <= 1 and np.isfinite(working).all()
    rows = json.loads(paths.resolve("project:Assets/Audio/registry.json", PROJECT).read_text())
    assert {row["name"] for row in rows} == {"Silent take", "Clipped take"}
