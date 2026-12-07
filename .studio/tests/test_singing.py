# SPDX-License-Identifier: GPL-3.0-or-later
"""Exercise score alignment, adapter boundaries and opt-in native audio."""
import numpy as np
import pytest

from tools import paths, singing, vocal


def melody():
    return {
        "syllables": [{"id": "a", "text": "Weg", "ipa": ["v", "eː", "k"]},
                      {"id": "b", "text": "geh", "ipa": ["ɡ", "eː"]}],
        "notes": [{"id": "n1", "syllable": "a", "beat": 1, "duration": 1, "pitch": 65},
                  {"id": "n2", "syllable": "a", "beat": 2, "duration": 1, "pitch": 67},
                  {"id": "n3", "syllable": "b", "beat": 4, "duration": 1, "pitch": 62}],
    }


def request():
    return vocal.Phrase(id="phrase", text="Weg, geh!", start=0, duration=6,
                        language="de", delivery="sung", melody=melody())


def test_syllable_alignment_and_derived_score():
    phrase = request()
    authored = phrase.model_dump()
    assert vocal.Phrase.model_validate(authored) == phrase
    assert authored["melody"]["syllables"][0]["ipa"] == ["v", "eː", "k"]
    projection = singing.project_ustx(phrase.melody.model_dump(), 76)
    assert 'lyric: "Weg [v e k]"' in projection
    assert 'lyric: "+~"' in projection and "position: 1920" in projection
    assert 'tone: 67' in projection

    bad = melody()
    bad["notes"][1]["beat"] = 2.5
    with pytest.raises(ValueError, match="adjacent"):
        singing.Melody.model_validate(bad)
    bad = melody()
    bad["notes"][1]["beat"] = 1.5
    with pytest.raises(ValueError, match="monophonic"):
        singing.Melody.model_validate(bad)
    with pytest.raises(ValueError, match="phrase duration"):
        vocal.Phrase.model_validate({**authored, "duration": 4.5})


def test_vocal_capabilities_and_legacy_serialization_without_optional_engines(monkeypatch):
    for variable in ("MIA_DIFFSINGER_HOME", "MIA_PIPER_PYTHON", "MIA_PIPER_MODELS"):
        monkeypatch.delenv(variable, raising=False)
    capabilities = {row["id"]: row for row in vocal.capabilities()}
    assert not capabilities["diffsinger"]["available"] and capabilities["diffsinger"]["explicit_midi_pitch"]
    assert not capabilities["piper"]["available"] and capabilities["piper"]["model_required"]
    spoken = vocal.Phrase(id="sp", text="Guten Tag.", start=0, duration=4, language="de")
    assert "melody" not in spoken.model_dump()
    voice = vocal.Voice(id="voice", name="Chiaki", renderer="diffsinger", profile="chiaki-v1-6")
    vocal.validate_request(voice, request())
    with pytest.raises(ValueError, match="MIA_DIFFSINGER_HOME"):
        vocal.synthesize(voice, request(), tempo=76)
    piper = vocal.Voice(id="voice", name="Thorsten", renderer="piper", profile="thorsten-medium")
    with pytest.raises(ValueError, match="MIA_PIPER_PYTHON"):
        vocal.synthesize(piper, spoken)
    with pytest.raises(ValueError, match="plain text"):
        vocal.validate_request(piper, spoken.model_copy(update={"text": "[[a]]"}))


def test_optional_diffsinger_stem(tmp_path, monkeypatch):
    if not vocal.RENDERERS["diffsinger"].describe()["available"]:
        pytest.skip("Optional Chiaki v1.6 and Linux headless OpenUtau renderer required")
    monkeypatch.setattr(paths, "STUDIO", tmp_path)
    monkeypatch.setattr(paths, "CACHE", (tmp_path) / ".cache")
    voice = vocal.Voice(id="voice", name="Chiaki", renderer="diffsinger", profile="chiaki-v1-6")
    phrase = request()
    track = vocal.VocalTrack(id="melody", name="Singer", voice=voice.id, bus="classical",
                             pan=0, gain_db=0, phrases=[phrase])
    audio, evidence = vocal.render_track(track, voice, 76, 6)
    assert audio.shape == (2, 288000) and np.max(np.abs(audio)) > 0.02
    again, cached = vocal.render_track(track, voice, 76, 6)
    np.testing.assert_array_equal(audio, again)
    assert cached[0]["cache_hit"] and evidence[0]["renderer"]["attribution"] == "Vocal: Chiaki"
    assert {item["renderer"]["model"] for item in evidence} == {"chiaki-v1-6"}


def test_optional_piper_voice(tmp_path, monkeypatch):
    if not vocal.RENDERERS["piper"].describe()["available"]:
        pytest.skip("Optional pinned German Piper model and Piper 1.8 environment required")
    monkeypatch.setattr(paths, "STUDIO", tmp_path)
    monkeypatch.setattr(paths, "CACHE", (tmp_path) / ".cache")
    voice = vocal.Voice(id="voice", name="Thorsten", renderer="piper", profile="thorsten-medium")
    spoken = vocal.Phrase(id="sp", text="Guten Tag.", start=0, duration=4, language="de")
    pcm, evidence = vocal.synthesize(voice, spoken)
    again, cached = vocal.synthesize(voice, spoken)
    np.testing.assert_array_equal(pcm, again)
    assert np.max(np.abs(pcm)) > 0.02 and evidence["renderer"]["model"] == "thorsten-medium"
    assert cached["cache_hit"]
