# SPDX-License-Identifier: GPL-3.0-or-later
"""Acoustic realization against planted, known deviations in real Faust renders of original material."""
import pytest

from tools import paths, studio
from tools.mia_core import dispatch

from tests.mi_support import PROJECT, install, manifest

# Original CC0 test instruments: a sine tuned +10 cents and a noise hit delayed by 12 ms (576 frames at 48 kHz).
DETUNED = '''// SPDX-License-Identifier: CC0-1.0
import("stdfaust.lib");
freq = hslider("freq", 440, 20, 20000, 1);
gate = button("gate");
gain = hslider("gain", 0.5, 0, 1, 0.01);
tone = os.osc(freq * pow(2, 10/1200)) * en.adsr(0.008, 0.04, 0.8, 0.10, gate) * gain * 0.35;
process = tone, tone;
effect = _, _;
'''
LATE = '''// SPDX-License-Identifier: CC0-1.0
import("stdfaust.lib");
gate = button("gate");
gain = hslider("gain", 0.5, 0, 1, 0.01);
noise = no.noise : fi.highpass(1, 900) : fi.lowpass(1, 7000);
hit = noise * en.adsr(0.003, 0.03, 0.25, 0.035, gate) * gain * 0.5;
process = hit, hit;
effect = @(576), @(576);
'''


@pytest.fixture(scope="module")
def rendered(tmp_path_factory):
    monkeypatch = pytest.MonkeyPatch()
    tmp_path = tmp_path_factory.mktemp("realization")
    value = manifest()
    value["instruments"] += [{"id": "mi-detuned", "engine": "faust", "path": "project:Assets/detuned.dsp", "voices": 4},
                             {"id": "mi-late", "engine": "faust", "path": "project:Assets/late.dsp", "voices": 4}]
    tracks = {t["id"]: t for t in value["tracks"]}
    tracks["lead"]["instrument"] = "mi-detuned"
    tracks["kit"]["instrument"] = "mi-late"
    value["tracks"].append({**tracks["kit"], "id": "kit-reference", "name": "Kit reference", "instrument": "mi-noise"})
    value["clips"].append({"id": "c-beat-ref", "pattern": "beat", "pattern_revision": 1, "track": "kit-reference", "start": 0, "duration": 16})
    folder = install(tmp_path, monkeypatch, value)
    (folder / "Assets/detuned.dsp").write_text(DETUNED)
    (folder / "Assets/late.dsp").write_text(LATE)
    from imageio_ffmpeg import get_ffmpeg_exe
    monkeypatch.setattr(studio, "ffmpeg", get_ffmpeg_exe)
    studio.render_project(studio.load(PROJECT))
    yield folder
    monkeypatch.undo()


def realize(**parameters):
    return dispatch("realization", {"project_id": PROJECT, "parameters": parameters})


def test_planted_detune_and_delay_are_measured_with_their_estimators(rendered):
    result = realize()
    observation = result["observation"]
    assert observation["category"] == "measured" and observation["status"] == "ok"
    tracks = observation["result"]["tracks"]
    lead = tracks["lead"]["pitch"]["summary"]
    assert lead["measured"] >= 20 and abs(lead["median_cents"] - 10) <= 3, lead
    low = tracks["low"]["pitch"]["summary"]
    assert low["measured"] == 8 and abs(low["median_cents"]) <= 3, low
    late, reference = (tracks[t]["onsets"]["summary"] for t in ("kit", "kit-reference"))
    assert late["recall"] >= .9 and reference["recall"] >= .9
    assert abs((late["median_offset_ms"] - reference["median_offset_ms"]) - 12) <= 3.5, (late, reference)
    assert "estimator_bias_ms" in late and "median_offset_after_estimator_bias_ms" in late
    assert tracks["lead"]["pitch"]["estimator"]["name"].startswith("pYIN")
    # The pad overlaps itself, so single-f0 pitch estimation is skipped with its reason; nothing is guessed.
    assert "Polyphonic" in tracks["keys"]["pitch"]["skipped"] and "onsets" not in tracks["keys"]
    assert tracks["lead"]["pitch"]["notes"][0]["ref"]["kind"] == "pattern-event"
    terms = observation["result"]["terms"]
    assert {"authored_seconds", "acoustic_onset_seconds", "estimator_bias_ms", "render_latency", "deviation_cents"} <= set(terms)
    assert any("authored tempo" in a for a in observation["assumptions"])
    sections = observation["result"]["sections"]
    assert [s["section"] for s in sections] == ["mi-a", "mi-b"] and sections[0]["rms_dbfs"]["mix"] is not None


def test_skip_reasons_pitchedness_and_render_binding(rendered):
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    observation = realize()["observation"]
    dispatch("track_context_set", {"project_id": PROJECT, "revision": revision, "track_id": "low", "pitchedness": "unpitched"})
    currency = dispatch("analysis_inspect", {"project_id": PROJECT, "observation_id": observation["id"]})["currency"]
    assert currency["status"] == "stale" and "render" in currency["changed"]
    # The render now belongs to an older revision: an unavailable result, not a negative one.
    unavailable = realize()["observation"]
    assert unavailable["status"] == "unavailable" and "different composition revision" in unavailable["reason"]
    old = dispatch("realization", {"project_id": PROJECT, "revision": revision, "parameters": {}})["observation"]
    assert old["status"] == "ok" and old["source"]["revision"] == revision
    # After rendering the new revision, material authored as unpitched is measured for onsets, not pitch.
    studio.render_project(studio.load(PROJECT))
    low = realize()["observation"]["result"]["tracks"]["low"]
    assert low["pitch"] == {"skipped": "The Track is authored as unpitched"} and low["onsets"]["summary"]["authored"] == 8
    missing = dispatch("realization", {"project_id": PROJECT, "parameters": {"run": "no-such-run"}})["observation"]
    assert missing["status"] == "unavailable"
