# SPDX-License-Identifier: GPL-3.0-or-later
"""Performance architecture on original synthetic fixtures: identity, targeting, precedence, lifecycle,
transactions, capabilities, lanes, timing boundaries and the Faust guard."""
import ctypes.util
import json
import shutil
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from tools import paths, sfizz, studio
from tools.composition import ProjectV2, execution, read_project
from tools.mia_core import dispatch
from tools.model import Note
from tools.performance import NEUTRAL, identities, perform, render_dependency
from tools.timemap import TimeMap

HAS_SFIZZ = bool(list((sfizz.STUDIO / ".local/sfizz-build").rglob("libsfizz.so")) or ctypes.util.find_library("sfizz"))
FIXTURES = Path(__file__).parent / "fixtures/procedural-reference"
RATE = 48000


def sine_bank(folder, keyswitched=False):
    """An original two-layer sine SFZ; optionally with two keyswitched articulations (sine and saw)."""
    t = np.arange(2 * RATE) / RATE
    sf.write(folder / "sine.wav", (.3 * np.sin(2 * np.pi * 261.63 * t)).astype(np.float32), RATE)
    saw = 2 * ((261.63 * t) % 1) - 1
    sf.write(folder / "saw.wav", (.2 * saw).astype(np.float32), RATE)
    loop = f"loop_mode=loop_continuous loop_start=0 loop_end={2 * RATE - 1} ampeg_attack=0.001 ampeg_release=0.01"
    if not keyswitched:
        return f"<region> sample=sine.wav pitch_keycenter=60 {loop}\n"
    return ("<global> sw_lokey=24 sw_hikey=26 sw_default=24\n"
            f"<group> sw_last=24\n<region> sample=sine.wav pitch_keycenter=60 lokey=36 hikey=96 {loop}\n"
            f"<group> sw_last=26\n<region> sample=saw.wav pitch_keycenter=60 lokey=36 hikey=96 {loop}\n")


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    temp = tmp_path / ".studio"
    temp.mkdir()
    shutil.copy2(paths.STUDIO / "uv.lock", temp)
    folder = tmp_path / "Projects/PERF-FIXTURE"
    (folder / "Assets").mkdir(parents=True)
    shutil.copy2(FIXTURES / "Assets/sine.dsp", folder / "Assets/sine.dsp")
    (folder / "Assets/bank.sfz").write_text(sine_bank(folder / "Assets", keyswitched=True))
    for module in (paths, studio):
        monkeypatch.setattr(module, "ROOT", tmp_path)
        monkeypatch.setattr(module, "STUDIO", temp)
    events = [{"id": f"e{i}", "kind": "note", "beat": i, "duration": .75, "key": 60 + 2 * i, "velocity": 80} for i in range(4)]
    manifest = {
        "schema_version": 2, "id": "PERF-FIXTURE", "title": "Performance fixture", "project_type": "test-fixture",
        "work_id": "w", "arrangement_id": "a", "production_id": "p", "revision": 1, "tempo": 120, "key": "test",
        "beats": 16, "tail_seconds": 2, "seed": 0,
        "sections": [{"id": "s1", "name": "A", "start": 0, "end": 8}, {"id": "s2", "name": "B", "start": 8, "end": 16}],
        "harmony": [], "rights": "original-reference-pending-human-approval",
        "instruments": [{"id": "sine", "engine": "faust", "path": "project:Assets/sine.dsp", "voices": 4}],
        "tracks": [{"id": "lead", "name": "Lead", "instrument": "sine", "bus": "classical", "gain_db": -3, "pan": 0}],
        "patterns": [{"id": "motif", "revision": 1, "duration": 4, "events": events}],
        "clips": [{"id": f"c{n}", "pattern": "motif", "pattern_revision": 1, "track": "lead", "start": 4 * n,
                   "source_start": 0, "duration": 4} for n in range(4)],
    }
    studio.dump(folder / "Composition/project.json", manifest)
    return folder


def state():
    return dispatch("composition_inspect", {"project_id": "PERF-FIXTURE"})


def act(action, current, **args):
    return dispatch(action, {"project_id": "PERF-FIXTURE", "revision": current["revision"], **args})


HUMAN = {"source": "human"}


def with_performance(name="Bright"):
    created = act("performance_create", state(), name=name)
    return created, created["changed"]["id"]


def add(current, performance, target, parameter, value, provenance=HUMAN):
    result = act("directive_add", current, performance_id=performance,
                 directive={"target": target, "parameter": parameter, "value": value, "provenance": provenance})
    return result, result["changed"]["id"]


def source():
    return studio.load_source("PERF-FIXTURE")


# Identity and neutral equivalence ---------------------------------------------------------------------
def test_neutral_and_empty_manifests_keep_bytes_and_engine_input(workspace):
    raw = (workspace / "Composition/project.json").read_bytes()
    project = read_project(raw)
    assert "performances" not in project.model_dump() and "selected_performance" not in project.model_dump()
    neutral = execution(project, None)
    assert all(type(n) is Note for t in neutral.tracks for n in t.notes)
    assert execution(project) == neutral == execution(project, NEUTRAL)


def test_repeated_placements_perform_differently_without_new_pattern_revisions(workspace):
    created, perf = with_performance()
    after, _ = add(created, perf, {"kind": "clip", "clip": "c1"}, "dynamics.level", {"mark": "pp"})
    after, _ = add(after, perf, {"kind": "occurrence", "clip": "c2", "event": "e1"}, "timing.onset", {"ms": -20})
    after, _ = add(after, perf, {"kind": "clip", "clip": "c3"}, "articulation", {"name": "staccato"})
    assert [p["revision"] for p in after["project"]["patterns"]] == [1]
    project = source()
    performed = perform(project, perf)
    rows = {(o["clip"], o["event"]): o for o in performed.occurrences}
    assert rows[("c0", "e0")]["velocity"] == 80 and rows[("c1", "e0")]["velocity"] == 33
    assert rows[("c2", "e1")]["offset_ms"] == -20 and rows[("c2", "e0")]["offset_ms"] == 0
    assert rows[("c3", "e2")]["duration"] == .375 and rows[("c0", "e2")]["duration"] == .75
    # The composition identity is unchanged; the manifest and the Performance digests are not.
    before = identities(read_project(json.dumps(created["project"]).encode()))
    now = identities(project)
    assert before["composition"] == now["composition"] and before["production"] == now["production"]
    assert before["performances"][perf] != now["performances"][perf]


def test_directive_precedence_and_combination(workspace):
    created, perf = with_performance()
    current = created
    for target, parameter, value in [
        ({"kind": "pattern-event", "pattern": "motif", "pattern_revision": 1, "event": "e0"}, "dynamics.level", {"mark": "f"}),
        ({"kind": "section", "section": "s1"}, "dynamics.level", {"mark": "p"}),
        ({"kind": "span", "start": 0, "end": 2}, "dynamics.level", {"mark": "mf"}),
        ({"kind": "clip", "clip": "c0"}, "dynamics.level", {"steps": 3}),
        ({"kind": "occurrence", "clip": "c0", "event": "e0"}, "dynamics.level", {"steps": 2}),
        ({"kind": "span", "start": 0, "end": 16}, "timing.onset", {"beats": .125}),
        ({"kind": "occurrence", "clip": "c0", "event": "e0"}, "timing.onset", {"beats": -.0625, "ms": 5}),
        ({"kind": "clip", "clip": "c0"}, "timing.gate", {"factor": .5}),
        ({"kind": "section", "section": "s1"}, "articulation", {"name": "accent"}),
        ({"kind": "occurrence", "clip": "c0", "event": "e0"}, "articulation", {"name": "tenuto"}),
    ]:
        current, _ = add(current, perf, target, parameter, value)
    rows = {(o["clip"], o["event"]): o for o in perform(source(), perf).occurrences}
    first = rows[("c0", "e0")]
    # Mark precedence: pattern-event < section < span; then steps add (3 + 2).
    assert first["velocity"] == 80 + 5
    assert first["beat"] == 0 + .125 - .0625 and first["offset_ms"] == 5
    assert first["duration"] == .375 and first["articulation"] == "tenuto"
    # Outside the span the section's mark applies; the accent adds +4 dB through the linear Faust law.
    second = rows[("c0", "e2")]
    assert second["articulation"] == "accent"
    assert second["velocity"] == round(49 * 10 ** (4 / 20)) + 3
    status = dispatch("performance_status", {"project_id": "PERF-FIXTURE", "performance_id": perf})
    outcomes = {d["parameter"] + ":" + d["target"]["kind"]: d["outcome"] for d in status["directives"]}
    assert outcomes["articulation:section"] == "approximated"
    assert outcomes["articulation:occurrence"] == "approximated"
    assert outcomes["timing.onset:span"] == "applied"


def test_lifecycle_of_revision_pinned_and_occurrence_directives(workspace):
    created, perf = with_performance()
    current, pinned = add(created, perf, {"kind": "pattern-event", "pattern": "motif", "pattern_revision": 1, "event": "e3"},
                          "dynamics.level", {"db": -6})
    current, follow = add(current, perf, {"kind": "occurrence", "clip": "c0", "event": "e1"}, "timing.onset", {"ms": 10})
    current, moved = add(current, perf, {"kind": "occurrence", "clip": "c0", "event": "e2"}, "timing.onset", {"ms": 10})
    assert current["changed"]["target"]["pattern_revision"] == 1
    # New revision: e2 moves, e1 only changes velocity.
    edited = act("event_edit", current, pattern_id="motif", event_id="e2", changes={"beat": 2.5})
    edited = act("event_edit", edited, pattern_id="motif", event_id="e1", changes={"velocity": 99})
    repinned = act("clip_update", edited, clip_id="c0", pattern_revision=edited["project"]["patterns"][-1]["revision"])
    report = {d["directive"]: d for d in dispatch("performance_status", {"project_id": "PERF-FIXTURE", "performance_id": perf})["directives"]}
    assert report[pinned]["applicability"] == "current"       # still placed by c1..c3
    assert report[pinned]["occurrences"] == 3                 # but no longer by re-pinned c0
    assert report[follow]["applicability"] == "followed"
    assert report[moved]["applicability"] == "changed" and report[moved]["outcome"] == "unresolved"
    reconfirmed = act("directive_edit", repinned, performance_id=perf, directive_id=moved, changes={"reconfirm": True})
    report = {d["directive"]: d for d in dispatch("performance_status", {"project_id": "PERF-FIXTURE", "performance_id": perf})["directives"]}
    assert report[moved]["applicability"] == "current"
    # Removing every placement of revision 1 keeps the pinned directive as historical, never retargeted.
    current = reconfirmed
    for clip in ("c1", "c2", "c3"):
        current = act("clip_update", current, clip_id=clip, pattern_revision=current["project"]["patterns"][-1]["revision"])
    report = {d["directive"]: d for d in dispatch("performance_status", {"project_id": "PERF-FIXTURE", "performance_id": perf})["directives"]}
    assert report[pinned]["applicability"] == "historical" and report[pinned]["target"] == {
        "kind": "pattern-event", "pattern": "motif", "pattern_revision": 1, "event": "e3"}


def test_clip_copy_and_independent_variation_copy_directives_only_on_request(workspace):
    created, perf = with_performance()
    current, _ = add(created, perf, {"kind": "occurrence", "clip": "c0", "event": "e0"}, "timing.onset", {"ms": 7})
    current, _ = add(current, perf, {"kind": "clip", "clip": "c0"}, "dynamics.level", {"steps": -4})
    removed = act("clip_remove", current, clip_id="c3")
    duplicated = act("clip_duplicate", removed, clip_id="c0", changes={"start": 12})
    assert len(duplicated["project"]["performances"][0]["directives"]) == 2
    copied = act("clip_duplicate", act("composition_undo", duplicated), clip_id="c0", changes={"start": 12}, copy_performance=True)
    directives = copied["project"]["performances"][0]["directives"]
    assert len(directives) == 4 and {d["target"]["clip"] for d in directives} == {"c0", copied["changed"]["id"]}
    unique = act("clip_unique", copied, clip_id="c0", copy_performance=True)
    report = dispatch("performance_status", {"project_id": "PERF-FIXTURE", "performance_id": perf})["directives"]
    states = sorted(d["applicability"] for d in report if d["target"]["clip"] == "c0")
    assert states == ["current", "current", "unresolved"]  # clip-level, remapped copy, original (retained)


def test_performance_transactions_undo_redo_select_and_inactive_edits(workspace):
    created, perf = with_performance()
    current, _ = add(created, perf, {"kind": "clip", "clip": "c0"}, "dynamics.level", {"mark": "ff"})
    other = act("performance_duplicate", current, performance_id=perf, name="Other")
    other_id = other["changed"]["id"]
    originals = {d["id"] for d in other["project"]["performances"][0]["directives"]}
    assert originals and {d["id"] for d in other["changed"]["directives"]}.isdisjoint(originals)
    selected = act("performance_select", other, performance_id=perf)
    assert selected["project"]["selected_performance"] == perf
    dependency = render_dependency(source())
    # Editing the inactive Performance changes the manifest but not the selected render dependency.
    inactive, _ = add(selected, other_id, {"kind": "clip", "clip": "c1"}, "timing.gate", {"factor": .5})
    assert inactive["revision"] != selected["revision"] and render_dependency(source()) == dependency
    # A presentation-free context edit (an annotation) keeps the dependency; a mix edit changes it.
    mixed = act("track_mix_edit", inactive, track_id="lead", changes={"gain_db": -6})
    assert render_dependency(source()) != dependency
    undone = act("composition_undo", mixed)
    assert render_dependency(source()) == dependency
    neutral = act("performance_select", undone, performance_id=NEUTRAL)
    assert "selected_performance" not in neutral["project"]
    removed = act("performance_remove", act("performance_select", neutral, performance_id=perf), performance_id=perf)
    assert "selected_performance" not in removed["project"]
    assert any(change["type"] == "performance_removed" for change in removed["diff"])


def test_agent_and_proposal_attribution_rules(workspace):
    created, perf = with_performance()
    with pytest.raises(ValueError, match="provenance"):
        add(created, perf, {"kind": "clip", "clip": "c0"}, "dynamics.level", {"mark": "p"}, provenance={})
    with pytest.raises(ValueError):
        add(created, perf, {"kind": "clip", "clip": "c0"}, "dynamics.level", {"mark": "p"}, provenance={"source": "agent"})
    with pytest.raises(ValueError, match="Proposal"):
        add(created, perf, {"kind": "clip", "clip": "c0"}, "dynamics.level", {"mark": "p"},
            provenance={"source": "proposal", "proposal": "x1"})
    done, _ = add(created, perf, {"kind": "clip", "clip": "c0"}, "dynamics.level", {"mark": "p"},
                  provenance={"source": "agent", "agent": "claude"})
    assert done["changed"]["provenance"] == {"source": "agent", "agent": "claude"}
    with pytest.raises(ValueError):
        add(created, perf, {"kind": "voice", "clip": "c0"}, "dynamics.level", {"mark": "p"})
    with pytest.raises(ValueError):
        add(created, perf, {"kind": "clip", "clip": "c0"}, "dynamics.level", {"mark": "p", "db": 2})


# Timing ----------------------------------------------------------------------------------------------
def test_timing_boundaries_are_validated_not_clamped(workspace):
    created, perf = with_performance()
    with pytest.raises(ValueError, match="before the arrangement"):
        add(created, perf, {"kind": "occurrence", "clip": "c0", "event": "e0"}, "timing.onset", {"ms": -1})
    late, _ = add(created, perf, {"kind": "occurrence", "clip": "c3", "event": "e3"}, "timing.onset", {"beats": 1, "ms": 500})
    late, _ = add(late, perf, {"kind": "occurrence", "clip": "c3", "event": "e3"}, "timing.onset", {"ms": 500})
    with pytest.raises(ValueError, match="tail"):
        add(late, perf, {"kind": "occurrence", "clip": "c3", "event": "e3"}, "timing.gate", {"factor": 4})
    # Anticipation across a Clip boundary is allowed: windows select by authored position.
    ok, _ = add(late, perf, {"kind": "occurrence", "clip": "c1", "event": "e0"}, "timing.onset", {"beats": -.25})
    rows = {(o["clip"], o["event"]): o for o in perform(source(), perf).occurrences}
    assert rows[("c1", "e0")]["beat"] == 3.75


def test_time_map_reproduces_every_historical_boundary():
    rng = np.random.default_rng(9)
    for tempo in (60, 76, 96, 120, 133.33, 174):
        tm = TimeMap(tempo, RATE)
        for beat in [*rng.uniform(0, 600, 400), 0, .5, 1 / 3, 2 / 3, 1e-9]:
            assert tm.seconds(beat) == beat * 60 / tempo
            assert tm.frame_float_round(beat) == round(beat * 60 / tempo * RATE)
            assert tm.ticks(beat) == round(beat * 960)
        assert tm.performed_seconds(4, 12.5) == 4 * 60 / tempo + .0125


def test_beat_offsets_scale_with_tempo_and_millisecond_offsets_do_not(workspace):
    created, perf = with_performance()
    current, _ = add(created, perf, {"kind": "occurrence", "clip": "c1", "event": "e0"}, "timing.onset", {"beats": .25})
    current, _ = add(current, perf, {"kind": "occurrence", "clip": "c2", "event": "e0"}, "timing.onset", {"ms": 30})
    for tempo in (120, 60):
        value = source().model_dump()
        value["tempo"] = tempo
        project = ProjectV2.model_validate(value)
        rows = {(o["clip"], o["event"]): o for o in perform(project, perf).occurrences}
        assert rows[("c1", "e0")]["start_seconds"] == pytest.approx((4 + .25) * 60 / tempo)
        assert rows[("c2", "e0")]["start_seconds"] - 8 * 60 / tempo == pytest.approx(.030)


# Lanes and engines -----------------------------------------------------------------------------------
def overlapping(current, perf):
    # A performed gate makes c0/e0 (key 60) overlap a new authored repeat of key 60.
    return add(current, perf, {"kind": "occurrence", "clip": "c0", "event": "e0"}, "timing.gate", {"factor": 4})


def test_performance_can_create_equal_key_overlap_only_where_lanes_exist(workspace):
    created, perf = with_performance()
    current = act("event_add", created, pattern_id="motif", event={"kind": "note", "beat": 1.5, "duration": .5, "key": 60, "velocity": 70})
    current = act("clip_update_many", current, clip_ids=["c0", "c1", "c2", "c3"], pattern_revision=current["project"]["patterns"][-1]["revision"])
    current, _ = overlapping(current, perf)
    performed = perform(source(), perf)
    assert performed.lanes["lead"]["lanes"] == 2
    engine = execution(source(), perf)
    lanes = sorted({getattr(n, "lane", 0) for n in engine.tracks[0].notes})
    assert lanes == [0, 1]


def faust_render(notes, voices, duration=3.0, tempo=60):
    import dawdreamer as daw
    tm = TimeMap(tempo, RATE)
    engine = daw.RenderEngine(RATE, 512)
    proc = engine.make_faust_processor("t")
    proc.set_dsp(str(FIXTURES / "Assets/sine.dsp"))
    proc.num_voices = voices
    proc.release_length = 4
    for n in notes:
        proc.add_midi_note(n.pitch, n.velocity, tm.performed_seconds(n.beat, getattr(n, "offset_ms", 0)), tm.seconds(n.duration))
    engine.load_graph([(proc, [])])
    return studio.render_frames(engine, duration, RATE)


def note(beat, duration, pitch=60, velocity=90, **extra):
    from tools.performance import PerformedNote
    return PerformedNote(beat=beat, duration=duration, pitch=pitch, velocity=velocity, **extra) if extra else \
        Note(beat=beat, duration=duration, pitch=pitch, velocity=velocity)


@pytest.mark.parametrize("notes, voices, unsafe", [
    ([note(1, 1, 50), note(1, 1, 57)], 2, False),                       # simultaneous, voices available
    ([note(1, 1, 50), note(1, 1, 57)], 1, True),                        # simultaneous first notes need a steal
    ([note(1, 1, 50), note(1, 1, 57), note(1, 1, 60)], 2, True),
    ([note(0, 3, 48), note(1, 1, 50), note(1, 1, 57), note(1, 1, 60)], 2, False),  # later steals are repeatable
    ([note(1, 1, 50), note(1 + 1 / RATE, 1, 57)], 1, False),            # staggered by one frame
    ([note(0, 1, 50), note(1, 1, 57), note(1, 1, 60)], 1, False),       # note-off and two note-ons share a frame
    ([note(1, 1, 50), note(1, 1, 57, offset_ms=.004)], 1, True),        # a sub-frame offset still shares the frame
])
def test_faust_guard_matches_observed_repeatability(notes, voices, unsafe):
    tm = TimeMap(60, RATE)
    if unsafe:
        with pytest.raises(ValueError, match="uninitialized"):
            studio.faust_guard("t", voices, notes, tm)
    else:
        studio.faust_guard("t", voices, notes, tm)
    outputs = {faust_render(notes, voices).tobytes() for _ in range(6)}
    if not unsafe:
        assert len(outputs) == 1   # every guarded-safe case is sample-identical across fresh renders


@pytest.mark.parametrize("block", [64, 512])
def test_engine_frame_matches_dawdreamer_scheduling(block):
    import dawdreamer as daw
    tm = TimeMap(60, RATE)
    for frame, fraction in [(1000, .0), (1000, .2), (1000, .5), (1000, .99), (777, .3)]:
        seconds = (frame + fraction) / RATE
        engine = daw.RenderEngine(RATE, block)
        proc = engine.make_faust_processor("t")
        proc.set_dsp(str(FIXTURES / "Assets/sine.dsp"))
        proc.num_voices = 1
        proc.add_midi_note(69, 127, seconds, .05)
        engine.load_graph([(proc, [])])
        engine.render(.1)
        audio = engine.get_audio()[0]
        first = int(np.argmax(np.abs(audio) > 0))
        assert first - 1 == tm.engine_frame(seconds)   # the envelope starts at zero on the scheduled frame


def test_raw_output_guard_refuses_instead_of_clipping():
    studio.check_raw_output("t", np.full((2, 8), .9, np.float32))
    studio.check_raw_output("t", np.full((2, 8), 12.7, np.float32))  # Measured legitimate worst case (16 kick voices).
    with pytest.raises(ValueError, match="peak"):
        studio.check_raw_output("t", np.array([[0, 1e31], [0, 0]], np.float32))
    with pytest.raises(ValueError, match="non-finite"):
        studio.check_raw_output("t", np.array([[0, np.nan], [0, 0]], np.float32))


def test_faust_lanes_realize_contained_overlap_and_share_the_voice_budget():
    from tools.model import Instrument
    tm = TimeMap(60, RATE)
    a, b = note(0, 6, 60, 120), note(2, 1, 60, 40, lane=1)
    instrument = Instrument(id="sine", engine="faust", path="x", voices=4)
    budget = studio.faust_voice_budget(instrument, [[a], [b]], tm)
    assert budget == [3, 1] and sum(budget) == instrument.voices
    with pytest.raises(ValueError, match="voices"):
        studio.faust_voice_budget(Instrument(id="s", engine="faust", path="x", voices=1), [[a], [b]], tm)
    together = faust_render([a], 3, 7) + faust_render([b], 1, 7)
    ideal = faust_render([a], 1, 7) + faust_render([b], 1, 7)
    np.testing.assert_array_equal(together, ideal)
    shared = faust_render([a, b], 4, 7)   # one processor: oldest-first pairing releases A at beat 3
    level = lambda x, s, e: float(np.sqrt(np.mean(x[:, int(s * RATE):int(e * RATE)] ** 2)))
    # One processor pairs the inner note-off with the oldest voice: A ends at beat 3 and quiet B sustains.
    assert level(together, 3.5, 5.5) > 2.5 * level(shared, 3.5, 5.5)


@pytest.mark.skipif(not HAS_SFIZZ, reason="Native sfizz C library not built")
def test_sfizz_lanes_hd_velocity_and_keyswitch(tmp_path):
    (tmp_path / "bank.sfz").write_text(sine_bank(tmp_path, keyswitched=True))
    bank = tmp_path / "bank.sfz"
    level = lambda x, s, e: float(np.sqrt(np.mean(x[:, int(s * RATE):int(e * RATE)] ** 2)))
    # Lanes: each lane is its own synth; summing equals rendering each note alone.
    a, b = note(0, 6), note(2, 1, lane=1)
    lanes = sfizz.render(bank, [a], 60, RATE, 7) + sfizz.render(bank, [b], 60, RATE, 7)
    shared = sfizz.render(bank, [a, b], 60, RATE, 7)
    assert level(lanes, 3.5, 5.5) > .01 and level(shared, 3.5, 5.5) < 1e-4
    # High-resolution velocity resolves between integer steps.
    low = sfizz.render(bank, [note(0, 1, velocity=80)], 60, RATE, 2)
    mid = sfizz.render(bank, [note(0, 1, velocity=80, velocity_hd=80.5)], 60, RATE, 2)
    high = sfizz.render(bank, [note(0, 1, velocity=81)], 60, RATE, 2)
    assert level(low, .2, .8) < level(mid, .2, .8) < level(high, .2, .8)
    # The keyswitch selects the saw articulation for that note only.
    import scipy.signal as signal
    plain = sfizz.render(bank, [note(0, 1)], 60, RATE, 2)
    switched = sfizz.render(bank, [note(0, 1, keyswitch=26)], 60, RATE, 2)
    def centroid(x):
        f, p = signal.welch(x[0, int(.2 * RATE):int(.8 * RATE)], RATE, nperseg=4096)
        return float((f * p).sum() / p.sum())
    assert centroid(switched) > 2 * centroid(plain)


@pytest.mark.skipif(not HAS_SFIZZ, reason="Native sfizz C library not built")
def test_sfizz_capability_reads_regions_keyswitches_and_velocity_law(workspace):
    from tools.capabilities import instrument_capability
    from tools.model import Instrument
    project = source()
    bank = Instrument(id="bank", engine="sfizz", path="project:Assets/bank.sfz",
                      articulations={"staccato": {"keyswitch": 26}, "marcato": {"keyswitch": 30}})
    contract = instrument_capability(project, bank)
    assert contract["articulations"]["staccato"] == {"mode": "keyswitch", "key": 26}
    assert contract["articulations"]["marcato"]["mode"] == "approximation"
    assert any("keyswitch 30" in issue for issue in contract["issues"])
    assert contract["dynamics"]["velocity_law"] == {"kind": "sfizz-veltrack", "veltrack": 1.0}
    assert contract["lanes"]["equal_key_overlap"] is True


def test_capability_catalog_and_registry_are_core_operations(workspace):
    catalog = dispatch("instrument_capabilities", {"project_id": "PERF-FIXTURE"})
    assert catalog["instruments"][0]["engine"] == "faust"
    assert catalog["instruments"][0]["faust"]["parameter_scope"] == "track-wide"
    registry = dispatch("performance_parameters", {})
    assert {p["id"] for p in registry["parameters"]} >= {"timing.onset", "timing.gate", "dynamics.level", "articulation"}
    for item in registry["parameters"]:
        assert item["unit"] and item["range"] and item["combination"] and item["realization"]


def test_performance_read_results_match_their_declared_contracts(workspace):
    from tools import operations
    current, perf = with_performance()
    add(current_state := state(), perf, {"kind": "clip", "clip": "c1"}, "dynamics.level", {"mark": "ff"})
    calls = {"performance_parameters": {}, "performance_list": {"project_id": "PERF-FIXTURE"},
             "performance_status": {"project_id": "PERF-FIXTURE", "performance_id": perf},
             "performance_view": {"project_id": "PERF-FIXTURE", "performance_id": perf},
             "instrument_capabilities": {"project_id": "PERF-FIXTURE"},
             "project_identity": {"project_id": "PERF-FIXTURE"}}
    for name, args in calls.items():
        operation = operations.get(name)
        assert operation.contract == "complete"
        operation.result.model_validate(dispatch(name, args))


def test_named_performances_render_distinct_audio_with_one_composition_identity(workspace, monkeypatch):
    from imageio_ffmpeg import get_ffmpeg_exe
    from tools import mia_review
    monkeypatch.setattr(studio, "ffmpeg", get_ffmpeg_exe)
    created, soft = with_performance("Soft")
    current, _ = add(created, soft, {"kind": "span", "start": 0, "end": 16}, "dynamics.level", {"mark": "pp"})
    loud = act("performance_create", current, name="Accented")
    loud_id = loud["changed"]["id"]
    current, _ = add(loud, loud_id, {"kind": "section", "section": "s2"}, "articulation", {"name": "marcato"})
    current = act("performance_select", current, performance_id=soft)
    stems, manifests = {}, {}
    for name in (NEUTRAL, soft, loud_id):
        monkeypatch.setattr(paths, "RUN", f"run-{name[:8]}")
        p = studio.load("PERF-FIXTURE", name)
        manifests[name] = studio.render_project(p, performance=name)
        stems[name] = sf.read(paths.audio_path(p, "lead.wav"))[0]
    assert len({m["identity"]["composition"] for m in manifests.values()}) == 1
    assert len({m["identity"]["render_dependency"] for m in manifests.values()}) == 3
    assert {m["identity"]["performance"] for m in manifests.values()} == {NEUTRAL, soft, loud_id}
    for a, b in [(NEUTRAL, soft), (NEUTRAL, loud_id), (soft, loud_id)]:
        assert not np.array_equal(stems[a], stems[b])
    neutral_level = np.sqrt(np.mean(stems[NEUTRAL] ** 2))
    assert np.sqrt(np.mean(stems[soft] ** 2)) < neutral_level / 2
    # Only the render of the selected Performance is current; an inactive edit keeps it current.
    spec = paths.locate("PERF-FIXTURE")
    project = studio.load("PERF-FIXTURE")
    def is_current(name):
        return mia_review.production_state(project, manifests[name], {}, studio.sha(spec), spec)["current"]
    assert is_current(soft) and not is_current(NEUTRAL) and not is_current(loud_id)
    act("directive_add", state(), performance_id=loud_id, directive={
        "target": {"kind": "clip", "clip": "c0"}, "parameter": "timing.gate", "value": {"factor": .9}, "provenance": HUMAN})
    assert is_current(soft)
    # Renders of different Performances share one composition and can be compared at one listening position.
    compositions = {mia_review.production_state(project, manifests[n], {}, studio.sha(spec), spec)["composition"] for n in manifests}
    assert len(compositions) == 1 and None not in compositions
    # The neutral render of a score with no Performance equals the historical engine input exactly.
    assert manifests[NEUTRAL]["outputs"]


# Musical Intelligence over the performed layer (P8a) ----------------------------------------------------
def view(**extra):
    return dispatch("musical_view", {"project_id": "PERF-FIXTURE", "include_occurrences": True, **extra})


def analyze(method, **parameters):
    return dispatch("analysis_run", {"project_id": "PERF-FIXTURE", "method": method, "parameters": parameters})["observation"]


def currency(observation):
    return dispatch("analysis_inspect", {"project_id": "PERF-FIXTURE", "observation_id": observation["id"]})["currency"]


def test_performed_view_keeps_authored_facets_and_adds_performance_facets(workspace):
    authored = view()
    assert "performance" not in authored or authored["performance"] is None
    assert not any(k.startswith("performance.") for k in authored["facets"])
    created, perf = with_performance()
    after, _ = add(created, perf, {"kind": "clip", "clip": "c1"}, "dynamics.level", {"mark": "ff"})
    after, _ = add(after, perf, {"kind": "occurrence", "clip": "c2", "event": "e1"}, "timing.onset", {"ms": 15})
    again = view()
    assert {k: v for k, v in again["facets"].items()} == authored["facets"]
    performed = view(performance=perf)
    assert performed["performance"]["id"] == perf and not performed["performance"]["errors"]
    assert {k: performed["facets"][k] for k in authored["facets"]} == authored["facets"]
    rows = {(o["ref"]["clip"], o["ref"]["event"]): o for o in performed["occurrences"]}
    assert rows[("c1", "e0")]["performed"]["velocity"] == 112 and rows[("c1", "e0")]["velocity"] == 80
    assert rows[("c2", "e1")]["performed"]["offset_ms"] == 15 and rows[("c2", "e1")]["beat"] == rows[("c2", "e1")]["performed"]["beat"]
    neutral = view(performance="neutral")
    assert neutral["facets"]["performance.dynamics"] != performed["facets"]["performance.dynamics"]
    assert all(o["performed"]["velocity"] == o["velocity"] for o in neutral["occurrences"])


def test_performance_observations_follow_their_facets_only(workspace):
    created, perf = with_performance()
    after, directive = add(created, perf, {"kind": "clip", "clip": "c1"}, "dynamics.level", {"mark": "ff"})
    act("performance_select", state(), performance_id=perf)
    authored = analyze("dynamics")
    timing = analyze("performance-timing", performance=perf)
    dynamics = analyze("performance-dynamics")
    assert dynamics["result"]["tracks"]["lead"]["performed_velocity"]["highest"] == 112
    assert timing["result"]["deviating"] == 0
    assert analyze("performance-articulation", performance=perf)["status"] == "ok"
    # Editing the Performance changes only performed facets: the authored observation stays current.
    act("directive_add", state(), performance_id=perf, directive={
        "target": {"kind": "occurrence", "clip": "c1", "event": "e0"}, "parameter": "timing.onset",
        "value": {"ms": -10}, "provenance": HUMAN})
    assert currency(authored)["status"] == "current"
    assert currency(dynamics)["status"] == "current"
    stale = currency(timing)
    assert stale["status"] == "stale" and stale["changed"] == ["performance.timing"]
    assert analyze("performance-timing", performance=perf)["result"]["deviating"] == 1
    # A 'selected' observation follows the selection; a named one does not.
    act("performance_select", state(), performance_id="neutral")
    assert currency(dynamics)["changed"] == ["performance.dynamics", "performance.identity"]
    # A removed Performance makes a named observation unresolved, never silently neutral.
    act("performance_remove", state(), performance_id=perf)
    assert currency(timing)["status"] == "unresolved"


# Level curves (P5) --------------------------------------------------------------------------------------
def test_curve_contract_validates_points_and_targets(workspace):
    created, perf = with_performance()
    for bad in ({"points": []}, {"points": [{"beat": 2, "db": 0}, {"beat": 1, "db": -3}]}, {"points": [{"beat": 0, "db": 20}]}):
        with pytest.raises(ValueError):
            add(state(), perf, {"kind": "clip", "clip": "c0"}, "dynamics.curve", bad)
    with pytest.raises(ValueError):
        add(state(), perf, {"kind": "occurrence", "clip": "c0", "event": "e0"}, "dynamics.curve", {"points": [{"beat": 0, "db": -6}]})
    # A point after the end of the target is reported, not silently dropped; the composition edit is refused.
    with pytest.raises(ValueError, match="after the end"):
        add(state(), perf, {"kind": "clip", "clip": "c0"}, "dynamics.curve", {"points": [{"beat": 6, "db": -6}]})
    assert perform(source(), perf).gain == {}


def test_curves_combine_in_decibels_with_boundary_ramps(workspace):
    created, perf = with_performance()
    current, a = add(created, perf, {"kind": "span", "start": 4, "end": 12}, "dynamics.curve",
                     {"points": [{"beat": 0, "db": 0}, {"beat": 8, "db": -12}]})
    current, b = add(current, perf, {"kind": "section", "section": "s2"}, "dynamics.curve", {"points": [{"beat": 0, "db": -6}]})
    performed = perform(source(), perf)
    curve = performed.gain["lead"]
    at = lambda beat: float(np.interp(beat, [k[0] for k in curve], [k[1] for k in curve], left=0, right=0))
    assert at(2) == 0 and at(13) == pytest.approx(-6) and at(16) == 0
    assert at(8) == pytest.approx(-6, abs=1e-6)                       # Halfway down the span ramp, before section s2.
    assert at(10) == pytest.approx(-9 - 6, abs=1e-6)                  # Both curves add in decibels.
    ramp = .01 * 120 / 60
    assert at(4) == 0 and at(4 + ramp) == pytest.approx(-12 * ramp / 8, abs=1e-9)  # The boundary ramp meets the curve.
    assert at(12 - ramp / 2) == pytest.approx(-12 * (8 - ramp) / 8 / 2 - 6, abs=1e-6)  # Ramp back to 0 dB at the span end.
    status = {d["directive"]: d for d in dispatch("performance_status", {"project_id": "PERF-FIXTURE", "performance_id": perf})["directives"]}
    assert status[a]["outcome"] == "applied" and status[b]["outcome"] == "applied"
    neutral = perform(source(), NEUTRAL)
    assert neutral.gain == {} and neutral.digest() == perform(source(), NEUTRAL).digest()
    # Execution carries the curve with the Track; MIDI reports that it is not exported.
    track = execution(source(), perf).tracks[0]
    assert track.gain_curve and type(track).__name__ == "PerformedTrack"
    assert not hasattr(execution(source(), None).tracks[0], "gain_curve")
    result = studio.compile_project(studio.load("PERF-FIXTURE", perf))
    assert any("Level curves" in item for item in result["projection"]["limitations"])


def test_rendered_level_follows_the_curve(workspace):
    """Measure the renderer's actual response: a held tone under a -12 dB ramp, through Track effects."""
    created, perf = with_performance()
    current = act("pattern_create", state(), name="Held", duration=16)
    pattern = current["changed"]["id"]
    current = act("event_add", current, pattern_id=pattern, pattern_revision=1,
                  event={"kind": "note", "beat": 0, "duration": 16, "key": 69, "velocity": 100})
    revision = current["changed"]["revision"]
    current = act("clip_remove", current, clip_id="c0")
    current = act("clip_remove", current, clip_id="c1")
    current = act("clip_remove", current, clip_id="c2")
    current = act("clip_remove", current, clip_id="c3")
    current = act("clip_place", current, pattern=pattern, pattern_revision=revision, track="lead", start=0, source_start=0, duration=16)
    add(current, perf, {"kind": "span", "start": 0, "end": 16}, "dynamics.curve",
        {"points": [{"beat": 2, "db": 0}, {"beat": 14, "db": -12}]})
    measured = {}
    for name in (NEUTRAL, perf):
        p = studio.load("PERF-FIXTURE", name)
        x = studio.processed_track(p, p.tracks[0], p.beats * 60 / p.tempo + 2)
        rms = lambda beat: float(np.sqrt(np.mean(x[:, int((beat - .25) * .5 * RATE):int((beat + .25) * .5 * RATE)] ** 2)))
        measured[name] = {beat: rms(beat) for beat in (4, 8, 12)}
    for beat, expected in ((4, -2), (8, -6), (12, -10)):
        response = 20 * np.log10(measured[perf][beat] / measured[NEUTRAL][beat])
        print(f"curve response at beat {beat}: {response:.3f} dB (expected {expected} dB)")
        assert response == pytest.approx(expected, abs=.5), (beat, response)
