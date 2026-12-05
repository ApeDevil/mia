# SPDX-License-Identifier: GPL-3.0-or-later
"""Compositional Intelligence (Mia 0.11, P3): harmonic function, cadences and voice leading on original fixtures."""
import copy

import pytest

from tests.mi_support import events, install, manifest

PROJECT = "MI-SYNTH"

# An original four-voice phrase in C major, one chord per bar (4 beats): I  IV  ii  V7/V  V  I  vi  V  |  I
# The last two bars give an authentic cadence at the section end.
CHORALE = {
    "soprano": [72, 72, 74, 74, 74, 72, 72, 74, 72],
    "alto":    [67, 69, 69, 72, 71, 67, 69, 71, 67],
    "tenor":   [64, 65, 65, 66, 67, 64, 64, 67, 64],
    "bass":    [48, 53, 50, 50, 43, 48, 45, 43, 48],
}
# A deliberate parallel fifth between tenor and bass from bar 1 to bar 2 is NOT present; this line adds one:
PARALLEL = {"upper": [67, 69], "lower": [60, 62]}


def chorale(bars=CHORALE, parallel=False):
    value = manifest()
    length = 4 * len(bars["soprano"])
    value.update(beats=length + (8 if parallel else 0), key="C major", harmony=[],
                 sections=[{"id": "s-a", "name": "A", "start": 0, "end": length}]
                 + ([{"id": "s-b", "name": "B", "start": length, "end": length + 8}] if parallel else []))
    patterns, clips, tracks = [], [], []
    track = lambda tid: {"id": tid, "name": tid.title(), "instrument": "mi-sine", "bus": "classical", "gain_db": -6, "pan": 0, "effects": {"reverb": 0}}
    for voice, keys in bars.items():
        rows = [(4 * i, 4, k) for i, k in enumerate(keys)]
        if parallel:
            rows += [(length + 4 * i, 4, k) for i, k in enumerate(PARALLEL.get({"alto": "upper", "bass": "lower"}.get(voice), []))]
            if voice in {"soprano", "tenor"}:
                rows += [(length, 8, keys[-1])]
        patterns.append({"id": f"p-{voice}", "revision": 1, "name": voice, "duration": value["beats"], "events": events(voice[:2], rows)})
        clips.append({"id": f"c-{voice}", "pattern": f"p-{voice}", "pattern_revision": 1, "track": voice, "start": 0, "duration": value["beats"]})
        tracks.append(track(voice))
    value.update(patterns=patterns, clips=clips, tracks=tracks)
    return value


@pytest.fixture
def dispatch(tmp_path, monkeypatch):
    def setup(value):
        install(tmp_path, monkeypatch, value)
        from tools.mia_core import dispatch as call
        return call
    return setup


def run(call, method, **parameters):
    result = call("analysis_run", {"project_id": PROJECT, "method": method, "parameters": parameters})
    from tools.intelligence_contracts import ObservationResult
    ObservationResult.model_validate(result)
    return result["observation"]


def test_chord_candidates_name_inversions_and_extended_qualities(dispatch):
    call = dispatch(chorale())
    observation = run(call, "chord-candidates", vocabulary="extended", inversions=True)
    first = observation["result"]["spans"][0]["candidates"][0]
    assert first["symbol"] == "C" and first["bass"]["position"] == "root position"
    third = observation["result"]["spans"][2]["candidates"][0]          # D F A C over D: Dm7 in root position.
    assert third["root"] == "D" and third["quality"] in {"min7", "min"}
    assert "western-tonal-chord-qualities-extended" in {k["id"] for k in observation["dependencies"]["knowledge"]}
    # The 0.7 default is unchanged in meaning: basic vocabulary, no bass fields.
    basic = run(call, "chord-candidates")
    assert "bass" not in basic["result"]["spans"][0]["candidates"][0]


def test_harmonic_function_reads_numerals_in_the_given_key(dispatch):
    call = dispatch(chorale())
    observation = run(call, "harmonic-function", key="C major")
    assert observation["category"] == "estimated" and observation["status"] in {"ok", "ambiguous"}
    first = [s["readings"][0]["numeral"] for s in observation["result"]["spans"]]
    assert first[0] in {"I", "Imaj7"} and first[1] in {"IV", "IVmaj7"} and first[4] in {"V", "V7"}
    assert first[3] in {"V/V", "V7/V"}, first
    secondary = next(r for r in observation["result"]["spans"][3]["readings"] if r["kind"] == "secondary")
    assert secondary["target"] == "V" and secondary["function"] == "dominant"
    assert observation["result"]["keys"][0]["basis"] == "given"
    assert any("not wrong" in a for a in observation["assumptions"])


def test_harmonic_function_estimates_the_key_when_none_is_given(dispatch):
    call = dispatch(chorale())
    observation = run(call, "harmonic-function")
    assert observation["result"]["keys"][0]["basis"] == "estimated"
    assert observation["result"]["keys"][0]["key"] in {"C major", "A minor"}
    assert "key-profiles" in {k["id"] for k in observation["dependencies"]["knowledge"]}


def test_open_fifths_leave_the_quality_undetermined(dispatch):
    # Bars 1-2: C-G open fifths; bar 3: G-D-F (a dominant seventh without its third); bar 4: a full C major triad.
    bare = {"soprano": [67, 67, 65, 67], "alto": [60, 60, 62, 64], "tenor": [55, 55, 55, 60], "bass": [48, 48, 43, 48]}
    observation = run(dispatch(chorale(bare)), "harmonic-function", key="C major", readings=1)
    spans = observation["result"]["spans"]
    open_fifth = {r["numeral"] for r in spans[0]["readings"]}
    # Every tonic entry the collection lists for this mode is a reading, each marked as having no sounding third.
    assert "I" in open_fifth and all(r.get("third") == "absent" for r in spans[0]["readings"]), open_fifth
    assert all(r.get("third") == "absent" for r in spans[2]["readings"]), "G-D-F is a dominant seventh without its third"
    assert all(r.get("third") != "absent" for r in spans[3]["readings"]), "a sounding third keeps its quality"


def test_atonal_material_is_unexplained_not_wrong(dispatch):
    whole_tone = {"soprano": [72, 74, 76, 78], "alto": [66, 68, 70, 72], "tenor": [60, 62, 64, 66], "bass": [48, 50, 52, 54]}
    observation = run(dispatch(chorale(whole_tone)), "harmonic-function", key="C major")
    assert observation["status"] in {"no_qualifying_result", "ok"}
    assert any(s["unexplained"] for s in observation["result"]["spans"])


def test_cadences_are_found_at_phrase_ends_with_their_evidence(dispatch):
    call = dispatch(chorale())
    observation = run(call, "cadence-candidates", key="C major")
    assert observation["status"] == "ok"
    final = [c for c in observation["result"]["cadences"] if c["end"] == 36]
    assert {c["cadence"] for c in final} & {"perfect-authentic", "imperfect-authentic"}
    assert all(c["evidence"]["penultimate"]["function"] == "dominant" for c in final)
    # With an eight-beat phrase grid, bar 7 to 8 (vi then V) ends a phrase on the dominant: a half cadence.
    grid = run(call, "cadence-candidates", key="C major", phrase_beats=32)
    assert any(c["cadence"] == "half" and c["end"] == 32 for c in grid["result"]["cadences"])


def test_voice_leading_reports_differences_from_convention(dispatch):
    call = dispatch(chorale(parallel=True))
    observation = run(call, "voice-leading")
    assert observation["category"] == "derived" and observation["status"] == "ok"
    result = observation["result"]
    assert result["order_high_to_low"][0] == "soprano" and result["order_high_to_low"][-1] == "bass"
    fifths = [d for d in result["differences"] if d["convention"] == "parallel-fifths"]
    assert fifths and fifths[0]["voices"] == ["alto", "bass"] and fifths[0]["beat"] == 40
    assert all(d["statement"].startswith("differs from convention") for d in result["differences"])
    assert sum(result["motion"].values()) > 0 and result["common_tones"] > 0


def test_polyphonic_tracks_are_not_guessed(dispatch):
    value = chorale()
    pad = [(4 * i, 4, k) for i, k in enumerate([60, 60, 62])] + [(4 * i, 4, k) for i, k in enumerate([64, 65, 65])]
    pad += [(8, 2, 69)]   # A changing number of simultaneous notes.
    value["patterns"].append({"id": "p-pad", "revision": 1, "name": "pad", "duration": 12, "events": events("pd", pad)})
    value["clips"].append({"id": "c-pad", "pattern": "p-pad", "pattern_revision": 1, "track": "keys", "start": 0, "duration": 12})
    value["tracks"].append({"id": "keys", "name": "Keys", "instrument": "mi-sine", "bus": "classical", "gain_db": -6, "pan": 0, "effects": {"reverb": 0}})
    call = dispatch(value)
    authored = run(call, "voice-leading")
    assert [s["track"] for s in authored["result"]["not_separated"]] == ["keys"]
    inferred = run(call, "voice-leading-inferred")
    assert inferred["category"] == "estimated"
    assert "abstained" in inferred["result"]["not_separated"][0]["reason"]


def test_block_chords_give_inferred_voices(dispatch):
    value = chorale()
    rows = [(4 * i, 4, k) for i, chord in enumerate([(48, 64, 67), (53, 65, 69), (55, 62, 71)]) for k in chord]
    value["patterns"] = [{"id": "p-block", "revision": 1, "name": "block", "duration": 12, "events": events("bl", rows)}]
    value["clips"] = [{"id": "c-block", "pattern": "p-block", "pattern_revision": 1, "track": "soprano", "start": 0, "duration": 12}]
    observation = run(dispatch(value), "voice-leading-inferred")
    assert observation["status"] == "ok"
    assert all(v["basis"] == "inferred" for v in observation["result"]["voices"].values())
    assert len(observation["result"]["voices"]) == 3


# ---- Motif development and section contrast ---------------------------------------------------------------

MOTIF = [(0, 1, 60), (1, 1, 62), (2, 1, 64), (3, 1, 60)]   # C D E C, one note per beat.


def developed():
    """Planted development of MOTIF on its own Track, each at a known bar."""
    rows = [(b + 4, d, k + 2) for b, d, k in MOTIF] + [(b + 8, d, k + 4) for b, d, k in MOTIF]   # Sequence by +2.
    rows += [(16 + b, d, k) for b, d, k in [(0, 1, 67), (1, 1, 69), (2, 1, 71)]]               # Fragment: first three, transposed.
    rows += [(24 + b, d, k) for b, d, k in [(0, 1, 60), (1, 1, 64), (2, 1, 67), (3, 1, 60)]]    # Expansion: C E G C.
    rows += [(32 + b, d, k) for b, d, k in [(0, 1, 60), (1, 1, 61), (2, 1, 62), (3, 1, 60)]]    # Contraction: C C# D C.
    rows += [(40 + b, d, k) for b, d, k in [(0, 1, 60), (1, 1, 62), (2, 1, 64), (3, 1, 62)]]    # Substitution: C D E D.
    rows += [(48 + b, d, k) for b, d, k in [(0, 1, 60), (1, .5, 62), (1.5, .5, 63), (2, .5, 64), (2.5, .5, 62), (3, 1, 60)]]  # Embellished.
    value = manifest()
    value.update(beats=56, sections=[{"id": "s-1", "name": "A", "start": 0, "end": 24}, {"id": "s-2", "name": "B", "start": 24, "end": 56}])
    value["patterns"] = [{"id": "p-dev", "revision": 1, "name": "dev", "duration": 56, "events": events("dv", [*MOTIF, *rows])}]
    value["clips"] = [{"id": "c-dev", "pattern": "p-dev", "pattern_revision": 1, "track": "lead", "start": 0, "duration": 56}]
    return value


def test_motif_development_relations_are_found_at_planted_positions(dispatch):
    call = dispatch(developed())
    query = {"tracks": ["lead"], "beats": [0, 4]}
    result = call("analysis_run", {"project_id": PROJECT, "method": "motif-development", "scope": query})["observation"]
    assert result["category"] == "derived" and result["status"] == "ok"
    starts = {(r["relation"], r["start"]) for r in result["result"]["relations"]}
    assert ("sequence", 0.0) in starts
    sequence = next(r for r in result["result"]["relations"] if r["relation"] == "sequence")
    assert sequence["detail"]["step_semitones"] == 2 and sequence["detail"]["statements"] == 3
    # Nothing beyond the planted relations, plus the true diminished contraction inside the embellished statement.
    assert len(starts) == 7 and ("contraction", 49.0) in starts, sorted(starts)
    for relation, start in [("fragmentation", 16.0), ("expansion", 24.0), ("contraction", 32.0),
                            ("interval-substitution", 40.0), ("embellishment", 48.0)]:
        assert (relation, start) in starts, (relation, sorted(starts))
    assert any("never the composer's intent" in a for a in result["assumptions"])


def test_section_contrast_reports_factors_separately(dispatch):
    call = dispatch(manifest())
    observation = run(call, "section-contrast")
    assert observation["category"] == "estimated" and observation["status"] == "ok"
    contrast = observation["result"]["contrasts"][0]
    assert set(contrast["factors"]) >= {"onset_density", "texture", "instrumentation", "harmonic_rhythm", "register"}
    assert "keys" in contrast["factors"]["instrumentation"]["added"]
    assert not any(k in str(observation["result"]) for k in ("tension", "quality_score", "energy"))
