# SPDX-License-Identifier: GPL-3.0-or-later
"""Verify shared vocal scores, routed stems and offline retention."""
import io
import json

import numpy as np
import pytest
import soundfile as sf

from tools import paths, studio, vocal, vocal_takes
from tools.composition import ProjectV2, execution
from tools.mia_core import dispatch


def test_shared_lyrics_independent_alignment_and_group_routing(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    project = "ENSEMBLE"
    dispatch("create", {"id": project, "title": "Ensemble", "schema_version": 2})
    state = dispatch("composition_inspect", {"project_id": project})

    def edit(operation, **args):
        nonlocal state
        state = dispatch(operation, {"project_id": project, "revision": state["revision"], **args})
        return state["changed"]["id"]

    lyric = edit("vocal_lyrics_add", language="de", text="Weg", syllables=[
        {"id":"word", "text":"Weg", "ipa":["v", "eː", "k"]}
    ])
    voice = edit("voice_add", name="Chiaki", renderer="diffsinger", profile="chiaki-v1-6")
    tracks = []
    for index, pitch in enumerate((65, 60)):
        phrase = dict(id=f"phrase-{index}", start=0, duration=4, language="de", delivery="sung",
                      lyrics=lyric, melody={"notes":[{"id":"note", "syllable":"word", "beat":1,
                                                     "duration":1, "pitch":pitch}]})
        if index:
            phrase["pronunciation"] = {"word":["v", "ɛ", "k"]}
        tracks.append(edit("vocal_track_add", name=f"Part {index}", voice=voice, phrases=[phrase]))

    ensemble = edit("vocal_ensemble_add", name="Pair", bus="classical", gain_db=-6,
                    parts=[{"track":tracks[0], "role":"soprano"},{"track":tracks[1], "role":"alto"}])
    source = ProjectV2.model_validate(state["project"])
    assert source.vocal_tracks[0].phrases[0].text is None
    rendered = execution(source)
    assert [track.bus for track in rendered.tracks] == ["classical", "classical"]
    assert [track.gain_db for track in rendered.tracks] == [-10, -10]
    lead, second = [track.phrases[0] for track in rendered.tracks]
    assert lead.text == second.text == "Weg"
    assert lead.melody.notes[0].pitch == 65 and second.melody.notes[0].pitch == 60
    assert lead.melody.syllables[0].ipa != second.melody.syllables[0].ipa
    with pytest.raises(ValueError, match="assignment"):
        edit("vocal_ensemble_add", name="Other", bus="electronic", parts=[{"track":tracks[0]}])
    with pytest.raises(ValueError, match="Unknown vocal lyric"):
        edit("vocal_lyrics_remove", id=lyric)
    edit("vocal_ensemble_remove", id=ensemble)
    restored = dispatch("composition_undo", {"project_id":project, "revision":state["revision"]})
    assert restored["project"]["vocal_ensembles"][0]["id"] == ensemble


def test_capture_and_render_retained_take_without_cache_or_engine(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(paths, "STUDIO", tmp_path / ".studio")
    monkeypatch.setattr(paths, "CACHE", (tmp_path / ".studio") / ".cache")
    engine = vocal.RENDERERS["espeak-ng"]
    monkeypatch.setattr(engine, "fingerprint", lambda _: {"engine":"espeak-ng", "version":"test"})
    calls = []

    def render(request):
        calls.append(request)
        wave = io.BytesIO()
        signal = (np.sin(np.arange(4800) * 0.04) * 0.25).astype("float32")
        sf.write(wave, signal, 48000, format="WAV", subtype="FLOAT")
        return wave.getvalue()

    monkeypatch.setattr(engine, "render_native", render)
    pid = "RETAIN"
    dispatch("create", {"id":pid, "title":"Retention", "schema_version":2})
    current = dispatch("composition_inspect", {"project_id":pid})
    v = dispatch("voice_add", {"project_id":pid,"revision":current["revision"],"name":"Narrator"})
    data = {"id":"test", "start":0, "duration":3, "language":"de","text":"Guten Tag."}
    changed = dispatch("vocal_track_add", {"project_id":pid,"revision":v["revision"],
        "name":"Narration","voice":v["changed"]["id"],"phrases":[data]})
    p = studio.load(pid)
    track = p.tracks[0]
    original, info = vocal.synthesize(p.voices[0], track.phrases[0], project=p, tempo=p.tempo)
    _, cached = vocal.synthesize(p.voices[0], track.phrases[0], project=p, tempo=p.tempo)
    assert cached["cache_hit"] and len(calls) == 1
    review = paths.repdir(p)
    review.mkdir(exist_ok=True)
    key = paths.locate(pid).relative_to(tmp_path).as_posix()
    (review / "render.json").write_text(json.dumps(
        {"source_checksums":{key:changed["revision"]}, "vocals":{track.id:[info]}}
    ))
    capture = {"project_id":pid, "revision":changed["revision"], "phrase_id":"test",
               "wav_sha256":info["wav_sha256"]}
    with pytest.raises(ValueError, match="checksum"):
        dispatch("vocal_take_retain", {**capture, "wav_sha256":"a"*64})
    retained = dispatch("vocal_take_retain", capture)
    assert retained == dispatch("vocal_take_retain", capture)
    cache = vocal_takes.cache_path(info["cache_key"])
    changed_text = track.phrases[0].model_copy(update={"text":"Anders."})
    _, new = vocal.synthesize(p.voices[0], changed_text, project=p, tempo=p.tempo)
    assert new["cache_key"] != info["cache_key"] and not new["cache_hit"]
    cache.unlink()
    cache.with_suffix(".sha256").unlink()

    def unavailable(*args):
        raise AssertionError("retained rendering must never contact the optional engine")

    monkeypatch.setattr(engine, "fingerprint", unavailable)
    monkeypatch.setattr(engine, "render_native", unavailable)
    selected = track.phrases[0].model_copy(update={"retained_take":retained["id"]})
    restored, used = vocal.synthesize(p.voices[0], selected, use_cache=False, project=p, tempo=p.tempo)
    np.testing.assert_array_equal(original, restored)
    assert used["audio_sha256"] == info["audio_sha256"] and not used["cache_hit"]
    assert set(used["retained_sources"].values()) == {retained["id"], retained["wav_sha256"]}
    with pytest.raises(ValueError, match="does not match"):
        vocal.synthesize(p.voices[0], selected.model_copy(update={"text":"Anders."}), project=p)
    # Add a second project-owned performance with the same intent and distinct PCM.
    alternate_pcm = -original
    encoded_wave = io.BytesIO()
    sf.write(encoded_wave, alternate_pcm, 48000, format="WAV", subtype="FLOAT")
    alternate_wav = encoded_wave.getvalue()
    alternate_info = {key: value for key, value in retained.items() if key != "id"}
    alternate_info.update(wav_sha256=vocal_takes.digest(alternate_wav),
                          audio_sha256=vocal_takes.digest(alternate_pcm.astype("<f4").tobytes()))
    encoded_metadata = vocal_takes.canonical(alternate_info)
    alternate = vocal_takes.digest(encoded_metadata)
    for digest, suffix, blob in ((alternate_info["wav_sha256"], "wav", alternate_wav),
                                 (alternate, "json", encoded_metadata)):
        vocal_takes.put(paths.resolve(vocal_takes.reference(digest, suffix), p), blob)
    choices, = dispatch("production_review", {"project_id": pid})["retained"]
    assert set(choices["choices"]) == {retained["id"], alternate}
    assert choices["take"] is None
    applied = dispatch("vocal_take_select", {"project_id": pid, "phrase_id": "test",
                                            "revision": changed["revision"], "take": alternate})
    assert applied["project"]["vocal_tracks"][0]["phrases"][0]["retained_take"] == alternate
    updated = studio.load(pid)
    listened, _ = vocal.synthesize(updated.voices[0], updated.tracks[0].phrases[0], project=updated)
    np.testing.assert_array_equal(listened, alternate_pcm)
    with pytest.raises(ValueError, match="Project changed"):
        dispatch("vocal_take_select", {"project_id": pid, "phrase_id": "test",
                                      "revision": changed["revision"], "take": retained["id"]})
    wav = paths.resolve(vocal_takes.reference(retained["wav_sha256"], "wav"), p)
    wav.write_bytes(b"invalid")
    with pytest.raises(ValueError, match="WAV checksum"):
        vocal.synthesize(p.voices[0], selected, project=p)


def test_shared_voice_library_and_audition_route(tmp_path, monkeypatch):
    from tools import mia_http, voice_library

    monkeypatch.setattr(paths, "STUDIO", tmp_path)
    monkeypatch.setattr(paths, "CACHE", (tmp_path) / ".cache")
    for key in ("MIA_DIFFSINGER_HOME", "MIA_PIPER_PYTHON", "MIA_PIPER_MODELS"):
        monkeypatch.delenv(key, raising=False)
    capabilities = dispatch("library", {"kind":"voice", "query":"Chiaki"})
    assert len(capabilities) == 1
    chiaki = capabilities[0]
    assert chiaki["entity_type"] == "voice" and not chiaki["available"]
    assert chiaki["attribution"] == "Vocal: Chiaki"
    assert "with credit" in chiaki["rights"]["commercial_use"]
    assert "prohibited" in chiaki["rights"]["redistribution"]
    with pytest.raises(ValueError, match="MIA_DIFFSINGER_HOME"):
        dispatch("voice_audition", {"voice_id":chiaki["id"]})
    with pytest.raises(ValueError, match="checksum"):
        mia_http.media({"voice_preview":["../outside"]})

    engine = vocal.RENDERERS["espeak-ng"]
    monkeypatch.setattr(engine, "fingerprint", lambda voice=None: {"engine":"espeak-ng", "version":"test"})

    def render(request):
        buffer = io.BytesIO()
        sf.write(buffer, np.full(1000, 0.1), 48000, format="WAV", subtype="FLOAT")
        return buffer.getvalue()

    monkeypatch.setattr(engine, "render_native", render)
    result = dispatch("voice_audition", {"voice_id":"espeak-ng-neutral"})
    rendered = mia_http.media({"voice_preview":[result["sha256"]]})
    assert rendered == voice_library.preview_path(result["sha256"])
    assert vocal_takes.digest(rendered.read_bytes()) == result["sha256"]



def test_mismatched_optional_models_stay_unavailable(tmp_path, monkeypatch):
    import sys

    models = tmp_path / "piper"
    models.mkdir()
    (models / "de_DE-thorsten-medium.onnx").write_bytes(b"not the pinned model")
    (models / "de_DE-thorsten-medium.onnx.json").write_text("{}")
    monkeypatch.setenv("MIA_PIPER_PYTHON", sys.executable)
    monkeypatch.setenv("MIA_PIPER_MODELS", str(models))
    diff = tmp_path / "diffsinger"
    bank = diff / "Chiaki"
    bank.mkdir(parents=True)
    (bank / "dsconfig.yaml").touch()
    (bank / "terms.txt").touch()
    runner = diff / "render"
    runner.touch()
    runner.chmod(0o700)
    (diff / "provenance.json").write_text("{}")
    monkeypatch.setenv("MIA_DIFFSINGER_HOME", str(diff))

    capabilities = {item["id"]: item for item in dispatch("vocal_capabilities", {})}
    assert not capabilities["piper"]["available"]
    assert "qualified thorsten-medium" in capabilities["piper"]["profile_errors"]["thorsten-medium"]
    assert not capabilities["diffsinger"]["available"]
    assert "qualified Chiaki v1.6" in capabilities["diffsinger"]["error"]


def test_vocal_authoring_preserves_take_history_on_intent_edit(tmp_path, monkeypatch):
    from tools import vocal_authoring

    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(paths, "STUDIO", tmp_path / ".studio")
    monkeypatch.setattr(paths, "CACHE", (tmp_path / ".studio") / ".cache")
    engine = vocal.RENDERERS["espeak-ng"]
    monkeypatch.setattr(engine, "fingerprint", lambda *_: {"engine": "test"})

    def render(_):
        wav = io.BytesIO()
        signal = (np.sin(np.arange(4800) * .04) * .25).astype("float32")
        sf.write(wav, signal, 48000, format="WAV", subtype="FLOAT")
        return wav.getvalue()

    monkeypatch.setattr(engine, "render_native", render)
    pid = "AUTHORED"
    dispatch("create", {"id": pid, "title": "Synthetic speech", "schema_version": 2})
    state = dispatch("composition_inspect", {"project_id": pid})
    state = dispatch("vocal_part_create", {
        "project_id": pid, "revision": state["revision"], "name": "Narrator", "voice_profile": "espeak-ng-neutral",
        "phrase": {"text": "Test fixture.", "language": "en", "start": 0, "duration": 2},
    })
    track = state["changed"]
    phrase = track["phrases"][0]
    audio = vocal_authoring.audition_phrase(pid, state["revision"], phrase["id"], new_take=True, retain=True)
    identity = audio["retained"]["id"]
    evidence = dispatch("vocal_take_inspect", {"project_id": pid, "phrase_id": phrase["id"], "take": identity})
    assert evidence["source_revision"] == state["revision"] and evidence["compatible"]
    assert evidence["duration"] == .1 and evidence["settings"]["language"] == "en"
    state = dispatch("vocal_take_select", {"project_id": pid, "revision": state["revision"],
                                           "phrase_id": phrase["id"], "take": identity})
    moved = dispatch("vocal_phrase_edit", {"project_id": pid, "revision": state["revision"], "track_id": track["id"],
                                          "phrase_id": phrase["id"], "changes": {"start": 1}})
    assert moved["project"]["vocal_tracks"][0]["phrases"][0]["retained_take"] == identity
    edited = dispatch("vocal_phrase_edit", {"project_id": pid, "revision": moved["revision"], "track_id": track["id"],
                                           "phrase_id": phrase["id"], "changes": {"text": "Different test text."}})
    assert edited["invalidated_takes"] == [phrase["id"]]
    assert "retained_take" not in edited["project"]["vocal_tracks"][0]["phrases"][0]
    assert paths.resolve(vocal_takes.reference(identity, "json"), studio.load(pid)).is_file()
    restored = dispatch("composition_undo", {"project_id": pid, "revision": edited["revision"]})
    assert restored["project"]["vocal_tracks"][0]["phrases"][0]["retained_take"] == identity
