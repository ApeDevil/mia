# SPDX-License-Identifier: GPL-3.0-or-later
"""Actual Instruments for an extracted melody in Sample Lab (#43): melody_instruments and melody_audition.

The notes of a transcription are realized offline on a real Instrument through the production realization
(studio.realize_track) of a detached copy of the project, without writing the project. A realization is identified by
the exact request identity (notes, Instrument definition, renderer and runtime), reused when identical, and refused
when the Instrument changed since it was chosen. The measured audio carries the requested pitches."""
import json
from pathlib import Path
import shutil

import numpy as np
import pytest
import soundfile as sf

from tools import melody_audition, mia_core, operations, paths, studio
from tools.sound_graph_store import graph_save

from native_fixtures import probe_sine

PROJECT = "MELODY-AUDITION"
FIXTURES = Path(__file__).parent / "fixtures"
NOTES = [{"key": 69, "onset": 0.0, "offset": 0.5, "velocity": 100}, {"key": 76, "onset": 0.6, "offset": 1.1, "velocity": 80}]


@pytest.fixture
def project(tmp_path, monkeypatch):
    draft = tmp_path / f"Projects/{PROJECT}"
    shutil.copytree(FIXTURES / "procedural-reference", draft)
    spec = draft / "Composition/project.json"
    data = json.loads(spec.read_text())
    data.update(id=PROJECT, schema_version=2, tracks=[], instruments=[], patterns=[], clips=[])
    spec.write_text(json.dumps(data))
    (tmp_path / ".studio").symlink_to(studio.STUDIO, target_is_directory=True)
    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(paths, "STUDIO", tmp_path / "isolated-cache")
    monkeypatch.setattr(paths, "CACHE", (tmp_path / "isolated-cache") / ".cache")
    monkeypatch.setattr(studio, "STUDIO", tmp_path / ".studio")
    graph_save(PROJECT, "probe", "Probe", probe_sine(release=.05))
    return spec


def call(operation, **arguments):
    result = mia_core.dispatch(operation, {"project_id": PROJECT, **arguments})
    operations.get(operation).result.model_validate(result)
    return result


def create_native(name="Probe", **binding):
    return mia_core.dispatch("native_instrument_create", {"project_id": PROJECT, "revision": studio.sha(paths.locate(PROJECT)),
                                                          "graph_id": "probe", "owner_id": PROJECT, "name": name, "voices": 2,
                                                          "binding": {"policy": "steal", **binding}})["changed"]["id"]


def row(listing, identity):
    return next(item for item in listing["instruments"] if item["source"] == "project" and item["id"] == identity)


def dominant(audio, rate, start, end):
    part = audio[int(start * rate):int(end * rate)].mean(axis=1)
    spectrum = np.abs(np.fft.rfft(part * np.hanning(len(part))))
    return np.fft.rfftfreq(len(part), 1 / rate)[int(np.argmax(spectrum))]


def test_an_empty_project_lists_no_project_instrument_and_reports_library_diagnostics(project):
    listing = call("melody_instruments")
    assert listing["revision"] == studio.sha(project)
    assert not [item for item in listing["instruments"] if item["source"] == "project"]
    for item in listing["instruments"]:
        assert item["source"] == "library" and item["collection"] == "Shared library"
        assert item["available"] or item["reason"], item       # unavailable says why (here: samples not installed)
    assert listing["limits"]["notes"] == melody_audition.LIMITS["notes"]


def test_a_native_instrument_realizes_the_notes_at_their_pitches_without_writing(project):
    identity = create_native()
    listing = call("melody_instruments")
    chosen = row(listing, identity)
    assert chosen["available"] and chosen["engine"] == "graph" and chosen["digest"]
    before = project.read_bytes()
    result = call("melody_audition", instrument={"source": "project", "id": identity}, notes=NOTES, expected=chosen["digest"])
    assert project.read_bytes() == before                    # nothing is written to the project
    assert not result["reused"] and result["realization"] == "deterministic" and result["notes"] == 2
    assert result["realtime"] is False and result["tempo"] == 60.0 and result["notes_end"] == pytest.approx(1.1)
    audio, rate = sf.read(melody_audition.audio_file(result["key"]), always_2d=True)
    assert audio.shape[0] == result["frames"] and rate == result["sample_rate"] and np.isfinite(audio).all()
    assert result["duration"] >= 1.1 and result["tail_seconds"] <= melody_audition.LIMITS["tail_seconds"]
    assert dominant(audio, rate, .1, .45) == pytest.approx(440, rel=.03)      # A4 sounds where the first note is
    assert dominant(audio, rate, .7, 1.05) == pytest.approx(659.26, rel=.03)  # E5 where the second is
    assert np.abs(audio[int(.52 * rate):int(.58 * rate)]).max() < np.abs(audio[int(.1 * rate):int(.4 * rate)]).max()

    again = call("melody_audition", instrument={"source": "project", "id": identity}, notes=NOTES)
    assert again["reused"] and again["key"] == result["key"] and again["sha256"] == result["sha256"]

    higher = call("melody_audition", instrument={"source": "project", "id": identity}, notes=NOTES, transpose=1, velocity=127)
    assert higher["key"] != result["key"] and higher["transpose"] == 1 and higher["velocity"] == 127
    audio, rate = sf.read(melody_audition.audio_file(higher["key"]), always_2d=True)
    assert dominant(audio, rate, .1, .45) == pytest.approx(880, rel=.03)


def test_another_instrument_is_another_realization_and_a_changed_one_is_refused(project):
    first, second = create_native("A"), create_native("B", velocity_curve=2)
    listing = call("melody_instruments")
    a = call("melody_audition", instrument={"source": "project", "id": first}, notes=NOTES)
    b = call("melody_audition", instrument={"source": "project", "id": second}, notes=NOTES)
    assert a["key"] != b["key"] and a["instrument"]["id"] == first and b["instrument"]["id"] == second
    with pytest.raises(ValueError, match="changed since it was chosen"):
        call("melody_audition", instrument={"source": "project", "id": first}, notes=NOTES, expected=row(listing, second)["digest"])


def test_requests_are_validated_and_bounded(project):
    identity = create_native()
    reference = {"source": "project", "id": identity}
    with pytest.raises(ValueError):
        call("melody_audition", instrument=reference, notes=[])
    with pytest.raises(ValueError):
        call("melody_audition", instrument=reference, notes=[{"key": 60, "onset": 1, "offset": .5}])
    with pytest.raises(ValueError):
        call("melody_audition", instrument=reference, notes=[{"key": 60, "onset": 0, "offset": melody_audition.LIMITS["seconds"] + 1}])
    with pytest.raises(ValueError):
        call("melody_audition", instrument={"source": "project", "id": "missing"}, notes=NOTES)
    with pytest.raises(ValueError):
        melody_audition.audio_file("../project.json")
