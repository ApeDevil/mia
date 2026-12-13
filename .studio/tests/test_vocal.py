# SPDX-License-Identifier: GPL-3.0-or-later
import json

import numpy as np
import pytest
import soundfile as sf

from tools import paths, studio, vocal
from tools.composition import ProjectV2, migrate_projection
from test_composition import fixture_workspace  # pytest fixture shared with composition checks


def speech(**changes):
    return {"id":"line-de", "start":2, "duration":5, "language":"de", "text":"Der Weg ist frei.", **changes}


def authored(fixture_workspace, phrases=None):
    old = studio.load("MIA-FIXTURE")
    data = migrate_projection(old, studio.sha(paths.locate(old.id))).model_dump()
    data.update(
        voices=[{"id":"first", "name":"Formant Narrator", "profile":"deep"},
                {"id":"second", "name":"Formant Reply", "profile":"bright"}],
        vocal_tracks=[
            {"id":"narrator", "name":"Narrator", "voice":"first", "bus":"classical", "gain_db":-6, "pan":-.2,
             "effects":{"reverb":0}, "phrases":phrases if phrases is not None else [speech()]},
            {"id":"reply", "name":"Response", "voice":"second", "bus":"electronic", "gain_db":-8, "pan":.2,
             "effects":{"reverb":0}, "phrases":[speech(id="line-en",language="en",text="One step at a time.")]},
        ])
    return data


def test_vocal_round_trip_and_midi_isolation(fixture_workspace):
    p = ProjectV2.model_validate(authored(fixture_workspace))
    studio.dump(paths.locate(p.id), p.model_dump())
    assert studio.load_source(p.id) == p
    result = studio.load(p.id)
    assert len(result.tracks) == 4
    assert studio.compile_project(result)["tracks"] == 2


@pytest.mark.parametrize("phrase,error", [
    (speech(delivery="sung"), "spoken delivery"),
    (speech(delivery="whispered"), "spoken delivery"),
    (speech(language="fr"), "no Mia mapping"),
    (speech(duration=20), "after the end of the arrangement"),
    (speech(text=" "), "plain UTF-8"),
])
def test_invalid_delivery_and_extent(fixture_workspace, phrase, error):
    with pytest.raises(ValueError,match=error):
        ProjectV2.model_validate(authored(fixture_workspace,[phrase]))


def test_overlapping_phrase_and_invalid_engine(fixture_workspace):
    with pytest.raises(ValueError,match="overlap"):
        ProjectV2.model_validate(authored(fixture_workspace,[speech(),speech(id="next",start=3)]))
    value = authored(fixture_workspace)
    value["voices"][0]["renderer"] = "missing"
    with pytest.raises(ValueError,match="No registered"):
        ProjectV2.model_validate(value)


def test_missing_runtime_is_actionable(monkeypatch):
    monkeypatch.setenv("MIA_ESPEAK_LIBRARY","/no-such-library")
    assert not vocal.capabilities()[0]["available"]
    with pytest.raises(ValueError,match="Install libespeak-ng1"):
        vocal.fingerprint()
    monkeypatch.setenv("MIA_ESPEAK_DATA","/no-such-voice-data")
    monkeypatch.delenv("MIA_ESPEAK_LIBRARY")
    if (vocal.Path("/usr/lib") / (vocal.sysconfig.get_config_var("MULTIARCH") or "") / "libespeak-ng.so.1").is_file():
        with pytest.raises(ValueError,match="Install espeak-ng-data"):
            vocal.fingerprint()


def test_conversion():
    pcm = np.sin(np.arange(2205)*2*np.pi*440/22050)*.5
    normalized = vocal.normalize(pcm,22050)
    assert normalized.shape == (4800,) and np.isfinite(normalized).all()
    assert .49 < np.max(np.abs(normalized)) < .51


@pytest.fixture
def native_voice():
    if not vocal.capabilities()[0]["available"]:
        pytest.skip("Vocal add-on (eSpeak NG C library and German/English voice data) required")


def test_native_render_cache_stereo_placement_and_full_production(fixture_workspace,native_voice):
    p = ProjectV2.model_validate(authored(fixture_workspace))
    studio.dump(paths.locate(p.id),p.model_dump())
    projected = studio.load(p.id)
    result = studio.render_project(projected)
    for track in ("narrator","reply"):
        data,sr = sf.read(paths.audio_path(projected,track+".wav"),always_2d=True)
        entry, = result["vocals"][track]
        assert sr == 48000 and data.shape == (528000,2)
        assert entry["start_sample"]==48000 and entry["window_end_sample"]==168000
        assert np.max(np.abs(data[:48000]))==0 and np.max(np.abs(data[48000:168000]))>.001
        assert entry["renderer"]["model"] is None and len(entry["renderer"]["voice_data_sha256"])==64
        assert np.isfinite(data).all() and not np.array_equal(data[:,0],data[:,1])
    assert studio.analyze(projected)["passed"]
    assert vocal.Path(studio.report(projected)["review"]).is_file()
    assert not json.loads((paths.repdir(projected)/"rights.json").read_text())["release_approved"]
    track = p.vocal_tracks[0]
    phrase = track.phrases[0]
    first,a = vocal.synthesize(p.voices[0],phrase,use_cache=False)
    second,b = vocal.synthesize(p.voices[0],phrase,use_cache=False)
    cached,c = vocal.synthesize(p.voices[0],phrase)
    np.testing.assert_array_equal(first,second)
    np.testing.assert_array_equal(first,cached)
    assert a["audio_sha256"]==b["audio_sha256"]==c["audio_sha256"] and c["cache_hit"]
    _, different = vocal.synthesize(p.voices[0],phrase.model_copy(update={"words_per_minute":180}))
    assert different["cache_key"]!=a["cache_key"]
    with pytest.raises(ValueError,match="Extend its window"):
        short = track.model_copy(update={"phrases":[phrase.model_copy(update={"duration":.1})]})
        vocal.render_track(short,p.voices[0],120,11)


def test_create_v2_voice_only_draft(tmp_path, monkeypatch):
    from tools.mia_core import dispatch
    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    pid = "VOICE-DRAFT"
    dispatch("create", {"id":pid, "title":"Voice draft", "schema_version":2})
    initial = dispatch("composition_inspect", {"project_id":pid})
    assert initial["project"]["schema_version"] == 2 and not initial["renderable"]
    voice = dispatch("voice_add", {"project_id":pid, "revision":initial["revision"], "name":"A voice"})
    changed = dispatch("vocal_track_add", {"project_id":pid, "revision":voice["revision"],
        "voice":voice["changed"]["id"], "name":"Spoken part",
        "phrases":[speech(start=0,duration=3,text="Guten Tag.")]})
    assert changed["renderable"] and studio.compile_project(studio.load(pid))["tracks"] == 0
    restored = dispatch("composition_undo", {"project_id":pid,"revision":changed["revision"]})
    assert not restored["renderable"] and restored["can_redo"]
    reapplied = dispatch("composition_redo", {"project_id":pid, "revision":restored["revision"]})
    assert reapplied["renderable"] and reapplied["can_undo"]
