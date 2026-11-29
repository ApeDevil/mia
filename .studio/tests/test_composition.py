# SPDX-License-Identifier: GPL-3.0-or-later
from pathlib import Path
import shutil

import numpy as np
import pytest
import soundfile as sf

from tools import paths, studio
from tools.composition import Clip, Event, Pattern, project_events
from tools.model import Project, Track


def test_window_projection_is_pure_and_preserves_silence():
    pattern = Pattern(id="phrase", duration=4, events=[
        Event(id="a", kind="note", beat=1.5, duration=.25, key=48, velocity=91)])
    clip = Clip(id="first", pattern="phrase", pattern_revision=1, track="bass", start=8, source_start=1, duration=2)
    track = Track(id="bass", name="Bass", instrument="sine", gain_db=0, pan=0, bus="electronic", notes=[])
    original = pattern.model_dump()
    event, = project_events([pattern], [clip], [track], 12)["bass"]
    assert event[:3] == ("first", "a", "note")
    assert event[3].model_dump() == dict(beat=8.5, duration=.25, pitch=48, velocity=91)
    assert pattern.model_dump() == original
    with pytest.raises(ValueError, match="trims"):
        project_events([pattern], [clip.model_copy(update={"source_start": 1.6})], [track], 12)
    with pytest.raises(ValueError, match="Overlapping"):
        project_events([pattern], [clip, clip.model_copy(update={"id": "other"})], [track], 12)


@pytest.fixture
def fixture_workspace(tmp_path, monkeypatch):
    temp = tmp_path / ".studio"
    temp.mkdir()
    shutil.copy2(paths.STUDIO / "uv.lock", temp)
    folder = tmp_path / "Projects/MIA-FIXTURE"
    shutil.copytree(Path(__file__).parent / "fixtures/procedural-reference", folder)
    for module in (paths, studio):
        monkeypatch.setattr(module, "ROOT", tmp_path)
        monkeypatch.setattr(module, "STUDIO", temp)
    from imageio_ffmpeg import get_ffmpeg_exe
    monkeypatch.setattr(studio, "ffmpeg", get_ffmpeg_exe)
    return folder


def test_fixture_projection_matches_real_pipeline(fixture_workspace, monkeypatch):
    p = studio.load("MIA-FIXTURE")
    patterns, clips = [], []
    for track in p.tracks:
        patterns.append(Pattern(id=f"pat-{track.id}", duration=p.beats, events=[
            Event(id=f"{track.id}-{i}", kind="trigger" if track.id == "pulse" else "note",
                  beat=note.beat, duration=note.duration, key=note.pitch, velocity=note.velocity)
            for i, note in enumerate(track.notes)]))
        clips.append(Clip(id=f"clip-{track.id}", pattern=f"pat-{track.id}", pattern_revision=1,
                          track=track.id, start=0, duration=p.beats))
    resolved = project_events(patterns, clips, p.tracks, p.beats, p.instruments)
    data = p.model_dump()
    for track in data["tracks"]:
        track["notes"] = [item[3].model_dump() for item in resolved[track["id"]]]
    projected = Project.model_validate(data)
    assert projected == p
    outputs = []
    for label, source in (("legacy",p),("projected",projected)):
        monkeypatch.setattr(paths,"RUN",label)
        studio.render_project(source)
        outputs.append(((paths.midi_dir(source)/(source.id+".mid")).read_bytes(),
                        [sf.read(paths.audio_path(source, name))[0] for name in ["tone.wav","pulse.wav","master.wav"]]))
    assert outputs[0][0] == outputs[1][0]
    for left,right in zip(outputs[0][1],outputs[1][1]):
        np.testing.assert_array_equal(left,right)
