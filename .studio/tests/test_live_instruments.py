# SPDX-License-Identifier: GPL-3.0-or-later
"""Live Instrument realization (#58): live_instruments and live_instrument_prepare on synthetic Instruments.

The Keyboard plays a sampled Instrument live only when its SFZ definition stays inside a small qualified subset that a
browser buffer player reproduces. These tests pin the Core side: which Instruments are playable live and why others
are not, the exact identity of a prepared program, the checksummed sample route, the bounds, and that the program's
pitch and velocity semantics match what sfizz renders offline from the same definition. Nothing is written."""
import io
import json
from pathlib import Path
import shutil

import numpy as np
import pytest
import soundfile as sf

from tools import audio_assets, live_instruments, mia_core, mia_http, operations, paths, studio
from tools.model import Note

PROJECT = "LIVE-SYNTH"
FIXTURES = Path(__file__).parent / "fixtures"
RATE = 48000
RIGHTS = {"creator": "Mia engineering fixture", "source": "Generated harmonic tone", "acquired": "2026-01-01",
          "method": "original", "evidence": "Analytic fixture in test source", "license": "CC0-1.0",
          "recording_rights": "Original procedural signal", "composition_rights": "Original procedural signal",
          "use": True, "modify": True, "commercial": True, "redistribute": True}


def tone(hz, seconds=1.5, harmonics=(1.0, .4, .2), decay=2.0, channels=1):
    t = np.arange(int(seconds * RATE)) / RATE
    wave = sum(a * np.sin(2 * np.pi * hz * (k + 1) * t) for k, a in enumerate(harmonics)) * np.exp(-decay * t)
    wave = .5 * wave / np.max(np.abs(wave))
    return np.stack([wave] * channels, axis=1) if channels > 1 else wave


def dominant(audio, rate, start, end):
    part = audio[int(start * rate):int(end * rate)]
    part = part.mean(axis=1) if part.ndim > 1 else part
    spectrum = np.abs(np.fft.rfft(part * np.hanning(len(part))))
    return np.fft.rfftfreq(len(part), 1 / rate)[int(np.argmax(spectrum))]


@pytest.fixture
def project(tmp_path, monkeypatch):
    draft = tmp_path / f"Projects/{PROJECT}"
    shutil.copytree(FIXTURES / "procedural-reference", draft)
    folder = draft / "Assets/Live"
    folder.mkdir(parents=True)
    sf.write(folder / "low.wav", tone(220.0), RATE, subtype="FLOAT")
    sf.write(folder / "high.wav", tone(523.2511, harmonics=(1.0, .0, .5, .0, .3), channels=2), RATE, subtype="FLOAT")
    (folder / "zones.sfz").write_text(
        "// Two zones, original synthetic tones\n<global> ampeg_attack=0.002 ampeg_release=0.3 amp_veltrack=70\n"
        "<group> loop_mode=no_loop\n<region> sample=low.wav pitch_keycenter=57 lokey=0 hikey=63\n"
        "<region> sample=high.wav pitch_keycenter=c5 lokey=64 hikey=127 volume=-3\n")
    (folder / "looped.sfz").write_text("<region> sample=low.wav pitch_keycenter=57 loop_mode=loop_continuous loop_start=4800 loop_end=52800 ampeg_release=0.2\n")
    (folder / "release.sfz").write_text("<region> sample=low.wav pitch_keycenter=57\n<region> sample=low.wav trigger=release\n")
    (folder / "include.sfz").write_text('#include "zones.sfz"\n')
    (folder / "missing.sfz").write_text("<region> sample=absent.wav pitch_keycenter=60\n")
    spec = draft / "Composition/project.json"
    data = json.loads(spec.read_text())
    instruments = [{"id": name, "name": name.capitalize(), "engine": "sfizz", "path": f"project:Assets/Live/{name}.sfz"}
                   for name in ("zones", "looped", "release", "include", "missing")]
    data.update(id=PROJECT, schema_version=2, tracks=[], instruments=instruments, patterns=[], clips=[])
    spec.write_text(json.dumps(data))
    (tmp_path / ".studio").symlink_to(studio.STUDIO, target_is_directory=True)
    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(paths, "STUDIO", tmp_path / "isolated-cache")
    monkeypatch.setattr(paths, "CACHE", (tmp_path / "isolated-cache") / ".cache")
    monkeypatch.setattr(studio, "STUDIO", tmp_path / ".studio")
    live_instruments._PROGRAMS.clear()
    return spec


def call(operation, **arguments):
    result = mia_core.dispatch(operation, {"project_id": PROJECT, **arguments})
    operations.get(operation).result.model_validate(result)
    return result


def rows(listing):
    return {(item["source"], item["id"]): item for item in listing["instruments"]}


def recorded_instrument(spec):
    stream = io.BytesIO()
    sf.write(stream, tone(440.0, seconds=1.0), RATE, format="WAV", subtype="PCM_24")
    data = stream.getvalue()
    record = audio_assets.import_recording(PROJECT, "whistle.wav", io.BytesIO(data), len(data), RIGHTS)
    result = mia_core.dispatch("audio_instrument_create", {"project_id": PROJECT, "revision": studio.sha(spec), "asset_id": record["id"],
                                                          "expected": record["sha256"], "name": "Whistle",
                                                          "sample_pitch": {"mode": "chromatic", "root_key": 69, "tune_cents": 0}})
    return result["changed"]["id"]


def test_listing_names_what_plays_live_and_why_the_rest_does_not(project):
    before = project.read_bytes()
    listing = call("live_instruments")
    found = rows(listing)
    zones = found[("project", "zones")]["live"]
    assert zones["mode"] == "sampled" and zones["regions"] == 2 and zones["samples"] == 2 and zones["keys"] == [0, 127]
    assert zones["family"] == "Project sampler (SFZ)" and not zones["layered"]
    assert found[("project", "looped")]["live"]["mode"] == "sampled"
    assert "trigger" in found[("project", "release")]["live"]["reason"]
    assert "#include" in found[("project", "include")]["live"]["reason"]
    assert found[("project", "missing")]["live"]["mode"] == "unavailable"
    for item in listing["instruments"]:
        assert item["live"]["mode"] == "sampled" or item["live"]["reason"], item
    assert listing["reference"]["name"] == "Reference tone"
    assert project.read_bytes() == before


def test_a_recorded_sample_instrument_is_prepared_with_its_exact_identity_and_served_checked(project):
    # The synthetic SFZ Instruments above register no assets, which an edit's validation refuses: leave them out here.
    data = json.loads(project.read_text())
    data["instruments"] = []
    project.write_text(json.dumps(data))
    identity = recorded_instrument(project)
    listing = call("live_instruments")
    row = rows(listing)[("project", identity)]
    assert row["live"]["mode"] == "sampled" and row["live"]["family"] == "Recorded sample"
    before = project.read_bytes()
    program = call("live_instrument_prepare", instrument={"source": "project", "id": identity}, expected=row["digest"])
    assert project.read_bytes() == before
    assert program["instrument"]["digest"] == row["digest"] and program["realtime"] is True
    [region] = program["regions"]
    assert region["root"] == 69 and region["keytrack"] == 100 and region["lokey"] == 0 and region["hikey"] == 127
    assert region["loop_mode"] == "no_loop" and region["release"] == 0
    [sample] = program["samples"]
    query = {key: [value] for key, value in sample["audio"].items()}
    file = mia_http.media(query)
    assert studio.sha(file) == sample["sha256"] and sf.info(str(file)).frames == sample["frames"]
    assert any("5 ms" in text for text in program["limitations"])
    # The same identity is the same program; a changed Instrument is refused, not played under the old name.
    assert call("live_instrument_prepare", instrument={"source": "project", "id": identity})["key"] == program["key"]
    with pytest.raises(ValueError, match="changed since it was chosen"):
        call("live_instrument_prepare", instrument={"source": "project", "id": identity}, expected="0" * 64)


def test_a_native_pitch_sampler_plays_in_the_song_but_not_as_a_melody(project):
    data = json.loads(project.read_text())
    data["instruments"] = []
    project.write_text(json.dumps(data))
    stream = io.BytesIO()
    sf.write(stream, tone(110.0, seconds=.5), RATE, format="WAV", subtype="PCM_24")
    raw = stream.getvalue()
    record = audio_assets.import_recording(PROJECT, "hit.wav", io.BytesIO(raw), len(raw), RIGHTS)
    identity = mia_core.dispatch("audio_instrument_create", {"project_id": PROJECT, "revision": studio.sha(project), "asset_id": record["id"],
                                                            "expected": record["sha256"], "name": "Hit",
                                                            "sample_pitch": {"mode": "native"}})["changed"]["id"]
    reference = {"source": "project", "id": identity}
    with pytest.raises(ValueError, match="own pitch"):
        call("live_instrument_prepare", instrument=reference)
    before = project.read_bytes()
    program = call("live_instrument_prepare", instrument=reference, material="song")
    assert project.read_bytes() == before
    [region] = program["regions"]
    assert program["mode"] == "sampled" and region["keytrack"] == 0 and region["lokey"] == 0 and region["hikey"] == 127
    [sample] = program["samples"]
    assert sample["audio"]["material"] == "song"
    query = {key: [value] for key, value in sample["audio"].items()}
    assert studio.sha(mia_http.media(query)) == sample["sha256"]
    with pytest.raises(ValueError, match="own pitch"):
        mia_http.media({**query, "material": ["melody"]})
    with pytest.raises(ValueError, match="Unknown live material"):
        mia_http.media({**query, "material": ["chord"]})


def test_a_changed_sample_is_refused_by_the_sample_route(project):
    program = call("live_instrument_prepare", instrument={"source": "project", "id": "zones"})
    query = {key: [value] for key, value in program["samples"][0]["audio"].items()}
    sf.write(project.parent.parent / "Assets/Live/low.wav", tone(330.0), RATE, subtype="FLOAT")
    with pytest.raises(ValueError):
        mia_http.media(query)
    with pytest.raises(ValueError):
        mia_http.media({**query, "live_sample": ["../../etc"]})


def test_unsupported_and_oversized_instruments_are_refused_with_the_reason(project, monkeypatch):
    with pytest.raises(ValueError, match="cannot be played live: it uses SFZ features"):
        call("live_instrument_prepare", instrument={"source": "project", "id": "release"})
    monkeypatch.setitem(live_instruments.LIMITS, "decoded_bytes", 1024)
    live_instruments._PROGRAMS.clear()
    with pytest.raises(ValueError, match="MiB of decoded audio"):
        call("live_instrument_prepare", instrument={"source": "project", "id": "zones"})


def test_the_live_program_reproduces_sfizz_pitch_and_velocity(project):
    """The program's pitch and velocity semantics, checked against sfizz rendering the same definition offline."""
    from tools import sfizz
    program = call("live_instrument_prepare", instrument={"source": "project", "id": "zones"})
    low, high = program["regions"]
    assert high["root"] == 72 and high["volume"] == -3 and low["release"] == pytest.approx(.3)
    definition = project.parent.parent / "Assets/Live/zones.sfz"

    def render(key, velocity):
        audio = sfizz.render(str(definition), [Note(beat=0, duration=.8, pitch=key, velocity=velocity)], 60.0, RATE, 1.4)
        return audio.T
    for key, region, base in ((60, low, 220.0), (64, high, 523.2511), (79, high, 523.2511)):
        audio = render(key, 127)
        assert dominant(audio, RATE, .05, .6) == pytest.approx(base * live_instruments.rate(region, key), rel=.01)
    loud, soft = np.abs(render(60, 127)[:RATE // 2]).max(), np.abs(render(60, 64)[:RATE // 2]).max()
    expected = live_instruments.gain(low, 64) / live_instruments.gain(low, 127)
    assert soft / loud == pytest.approx(expected, rel=.08)
    quiet = np.abs(render(64, 127)[:RATE // 2]).max()
    # The high zone is 3 dB down in the definition and in the program.
    assert live_instruments.gain(high, 127) == pytest.approx(10 ** (-3 / 20))
    assert quiet > 0
