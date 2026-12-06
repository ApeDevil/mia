# SPDX-License-Identifier: GPL-3.0-or-later
"""Native Graph Instruments (0.13): contracts, acoustic qualification and integration on synthetic fixtures only.

Mathematical correctness (pitch, timing, envelopes, channel identity), runtime behaviour (voices, stealing,
repeatability) and integration (score, Performance, stage identity) are tested separately. None of these tests
says anything about whether an Instrument sounds musically good."""
from copy import deepcopy
import json
from pathlib import Path
import shutil
import time

import numpy as np
import pytest

from tools import composition_ops, mia_core, native_voices, paths, studio
from tools.model import Instrument, Note
from tools.native_graph import compile_graph, resolve
from tools.native_instruments import _execute, effective_graph
from tools.performance import PerformedNote
from tools.sound_graph_compile import compile_graph as compile_any, registry
from tools.timemap import TimeMap

from native_fixtures import FIXTURES, beat_probe, g1_lead, g2_poly, g3_texture, g4_percussion, g5_modulation, \
    graph, mod, node, probe_sine, wire

RATE = 48000
FIXTURE_DIR = Path(__file__).parent / "fixtures"


def instrument(voices=8, policy="refuse", **binding):
    return Instrument.model_validate({"id": "probe", "engine": "graph", "path": "probe", "assets": [], "voices": voices,
                                      "native": {"graph": {"owner": None, "id": "probe", "revision": "0" * 64},
                                                 "policy": policy, **binding}})


def play(definition, notes, seconds=3.0, voices=8, policy="refuse", time_map=None, **binding):
    resolved = resolve(definition)
    return _execute(resolved, instrument(voices, policy, **binding), notes, round(seconds * RATE), RATE,
                    time_map or TimeMap(120.0, RATE), "test", time.monotonic())


def n(beat, duration, key=69, velocity=100, **expression):
    if expression:
        return PerformedNote(beat=beat, duration=duration, pitch=key, velocity=velocity, expression=expression)
    return Note(beat=beat, duration=duration, pitch=key, velocity=velocity)


def frequency(signal, rate=RATE):
    """Peak frequency with parabolic interpolation on a zero-padded Hann spectrum."""
    window = np.hanning(len(signal))
    spectrum = np.abs(np.fft.rfft(signal * window, 16 * len(signal)))
    k = int(np.argmax(spectrum))
    a, b, c = np.log(spectrum[k - 1:k + 2])
    shift = .5 * (a - c) / (a - 2 * b + c)
    return (k + shift) * rate / (16 * len(signal))


def envelope(signal, size=48):
    return np.array([np.max(np.abs(chunk)) for chunk in np.array_split(signal, len(signal) // size)])


# ---- Contracts -----------------------------------------------------------------------------------------------------

def test_version_one_contract_is_unchanged():
    v1 = json.loads((FIXTURE_DIR / "sound-graph/graph.json").read_text())
    compiled = compile_any(v1)
    assert compiled["source"].startswith('import("stdfaust.lib");\ngraphTime') and "registry_version" not in compiled
    assert registry()["version"] == 1 and "note-pitch" not in registry()["nodes"]
    native = registry(2)["nodes"]
    for key, primitive in registry()["nodes"].items():   # every v1 primitive keeps its contract in v2
        assert native[key]["output_domain"] == primitive["output_domain"]
        assert set(native[key]["parameters"]) == set(primitive["parameters"])


@pytest.mark.parametrize("name", sorted(FIXTURES))
def test_fixtures_compile_with_declared_scope(name):
    result = compile_graph(FIXTURES[name]())
    assert result["playable"] and result["revision"] == compile_graph(result["graph"])["revision"]
    assert all(result["scope"][n] == "voice" for n in ("gate",))
    if name in {"g2-poly", "g3-texture"}:
        assert "global_source" in result and result["scope"]["out"] == "post"


@pytest.mark.parametrize("mutate, message", [
    (lambda g: g["connections"].append(wire("tone", "out")), "already has an input"),
    (lambda g: g["connections"].__setitem__(0, wire("gate", "tone", "pitch")), "accepts frequency"),
    (lambda g: g["modulation"].append(mod("tone", "out", "level", .1)), "needs a control signal"),
    (lambda g: g["modulation"].extend([mod("env", "out", "level", .5), mod("env2", "out", "level", .6)])
     or g["nodes"].append(node("env2", "adsr")) or g["connections"].append(wire("gate", "env2", "gate")),
     "outside 0 to 1"),
    (lambda g: g.update(channels=2), "needs stereo"),
])
def test_invalid_graphs_are_refused_explicitly(mutate, message):
    definition = probe_sine()
    mutate(definition)
    with pytest.raises(ValueError, match=message):
        resolve(definition)


def test_per_voice_signals_reach_global_processing_only_through_a_voice_mix():
    definition = g2_poly()
    definition["connections"] = [w for w in definition["connections"] if w["target"]["node"] != "out"]
    definition["nodes"].append(node("both", "mix"))
    definition["connections"] += [wire("voices", "both", "left"), wire("dynamics", "both", "right"), wire("both", "out")]
    with pytest.raises(ValueError, match="Voice mix"):
        resolve(definition)


def test_multiple_modulation_sources_sum_and_are_range_checked():
    definition = g5_modulation()
    resolved = resolve(definition)
    links = resolved.modulation[("carrier", "index")]
    assert [l["source"]["node"] for l in links] == ["expression"]
    definition["modulation"].append(mod("env", "carrier", "index", 8.5))      # 0 + 4 + 8.5 > 12 radians
    with pytest.raises(ValueError, match="0..12.5"):
        resolve(definition)


# ---- Pitch, timing and envelopes --------------------------------------------------------------------------------------

@pytest.mark.parametrize("key", [45, 57, 69, 81])
def test_pitch_accuracy_within_a_hundredth_of_a_cent(key):
    pcm, _ = play(probe_sine(), [n(0, 4, key)], seconds=2.2)
    measured = frequency(pcm[0, RATE // 4: RATE // 4 + RATE].astype(np.float64))
    expected = 440 * 2 ** ((key - 69) / 12)
    assert abs(1200 * np.log2(measured / expected)) < .01


def test_gate_and_envelope_timing_are_sample_exact():
    attack, release = .05, .2
    pcm, _ = play(probe_sine(attack=attack, decay=.05, sustain=.5, release=release, level=.5),
                  [n(.5, 1, 93)], seconds=2)     # onset 0.25 s, note-off 0.75 s at 120 BPM
    x = pcm[0].astype(np.float64)
    onset, off = 12000, 36000
    assert not x[:onset + 1].any() and x[onset + 2] != 0          # starts at the note's frame (level 0 at onset)
    env = envelope(x)
    peak_index = int(np.argmax(env)) * 48
    assert abs(peak_index - (onset + attack * RATE)) <= 96          # reaches 1 after the attack
    held = env[(onset + int(.2 * RATE)) // 48:(off - 480) // 48]
    assert np.allclose(held, .25, atol=.003)                        # sustain 0.5 x level 0.5
    assert np.max(np.abs(x[off + int(release * RATE) + 48:])) == 0   # released and terminated
    assert np.max(np.abs(x[off + int(.1 * RATE) - 48:off + int(.1 * RATE) + 48])) == pytest.approx(.125, abs=.004)


def test_release_tails_survive_later_notes_and_voices_are_independent():
    a, b = n(0, 1, 69), n(1.1, 1, 73)        # b starts during a's release
    together, evidence = play(g2_poly(), [a, b])
    alone_a, _ = play(g2_poly(), [a])
    alone_b, _ = play(g2_poly(), [b])
    assert evidence["slots"] == 2
    assert np.allclose(together, alone_a + alone_b, atol=2e-7)


def test_equal_pitch_overlap_keeps_both_authored_gates():
    first, second = n(0, 2, 69), n(1, 2, 69)
    together, _ = play(probe_sine(release=.05), [first, second], seconds=3)
    alone, _ = play(probe_sine(release=.05), [second], seconds=3)
    window = slice(int(1.2 * RATE), int(1.45 * RATE))      # after the first note-off (1.0 s), before the second's
    assert np.array_equal(together[0, window], alone[0, window])
    assert np.max(np.abs(alone[0, window])) > .2


def test_voice_exhaustion_refuses_by_default_and_names_the_position():
    chord = [n(0, 1, k) for k in (60, 64, 67, 71)]
    with pytest.raises(ValueError, match=r"4 notes would sound at beat 0 \(B4\).*3 voices"):
        play(g2_poly(), chord, voices=3)


def test_stealing_is_deterministic_reported_and_click_bounded():
    notes = [n(0, 2, 60), n(.25, 2, 64), n(.5, 2, 67), n(.75, 2, 72)]
    first, evidence = play(g2_poly(), notes, voices=3, policy="steal")
    again, _ = play(g2_poly(), notes, voices=3, policy="steal")
    assert np.array_equal(first, again) and np.isfinite(first).all()
    assert evidence["steals"] == [{"stolen": "test:0", "by": "test:3", "frame": 18000, "position": "beat 0.75 (C5)",
                                   "stolen_state": "held"}]
    # After the 5 ms fade only the remaining voices sound: identical to rendering them without the stolen note's tail.
    rest, _ = play(g2_poly(), [n(0, .75, 60)] + notes[1:], voices=4, release_override=True) if False else (None, None)
    steal = 18000
    tail = first[0, steal + native_voices.FADE_FRAMES:steal + 24000].astype(np.float64)
    others, _ = play(g2_poly(), notes[1:], voices=3)
    assert np.allclose(tail, others[0, steal + native_voices.FADE_FRAMES:steal + 24000], atol=2e-7)
    # The fade bounds the discontinuity: no sample step larger than the signal's own largest step without stealing.
    steps = np.abs(np.diff(first[0, steal - 480:steal + 480].astype(np.float64)))
    reference = np.abs(np.diff(play(g2_poly(), notes, voices=4)[0][0].astype(np.float64))).max()
    assert steps.max() <= reference * 1.05


def test_released_voices_are_stolen_first():
    notes = [n(0, .25, 60), n(.1, 3, 64), n(.5, 1, 67)]     # at beat .5 the first note is in release
    _, evidence = play(g2_poly(), notes, voices=2, policy="steal")
    assert evidence["steals"][0]["stolen"] == "test:0" and evidence["steals"][0]["stolen_state"] == "released"


def test_legato_continues_one_voice_without_retriggering():
    notes = [n(0, 1.25, 69), n(1, 1, 76)]
    pcm, evidence = play(probe_sine(attack=.3, decay=.01, sustain=1, release=.05), notes, voices=1, policy="legato",
                         seconds=2)
    assert evidence["legato"] == [{"from": "test:0", "to": "test:1", "frame": 24000}] and evidence["slots"] == 1
    env = envelope(pcm[0].astype(np.float64))
    around = env[(24000 - 960) // 48:(24000 + 960) // 48]
    assert around.min() > .24                                      # no new attack at the transition
    after = pcm[0, 24000 + 2400:24000 + 2400 + 24000].astype(np.float64)
    assert abs(1200 * np.log2(frequency(after) / 659.255)) < .5      # pitch moved to the new key


def test_legato_ends_a_release_tail_and_refuses_only_held_voices():
    # 0.14: a plain melody on a legato lead (gaps shorter than the release) is not refused. The next note ends
    # the released voice's tail, reported as a steal of a released voice; overlapping gates stay legato.
    notes = [n(0, .9, 69), n(1, .9, 72), n(1.8, 1, 76)]
    pcm, evidence = play(probe_sine(attack=.01, decay=.01, sustain=1, release=.4), notes, voices=1, policy="legato",
                         seconds=3)
    assert [s["stolen_state"] for s in evidence["steals"]] == ["released"]
    assert evidence["steals"][0]["stolen"] == "test:0" and evidence["steals"][0]["by"] == "test:1"
    assert [(t["from"], t["to"]) for t in evidence["legato"]] == [("test:1", "test:2")]
    assert np.isfinite(pcm).all() and np.abs(pcm).max() > .1
    with pytest.raises(ValueError, match="refuses to steal"):     # two held voices still need the steal policy
        play(probe_sine(), [n(0, 2, 69), n(0, 2, 72)], voices=1, policy="legato")


def test_simultaneous_notes_at_the_first_frame_are_repeatable():
    chord = [n(0, 1, 60 + k) for k in range(8)]
    runs = [play(g2_poly(), chord, voices=8)[0] for _ in range(3)]
    assert all(np.array_equal(runs[0], run) for run in runs[1:])
    steals = [play(g2_poly(), chord, voices=4, policy="steal")[0] for _ in range(3)]
    assert all(np.array_equal(steals[0], run) and np.isfinite(run).all() for run in steals[1:])


def test_output_is_independent_of_block_size_and_execution_groups(monkeypatch):
    notes = [n(i * .25, 1, 60 + 3 * i) for i in range(6)]
    reference, _ = play(g2_poly(), notes)
    monkeypatch.setattr("tools.native_instruments.BLOCK_FRAMES", 64)
    assert np.array_equal(play(g2_poly(), notes)[0], reference)
    monkeypatch.setattr(native_voices, "GROUP_BYTES", 1)          # one voice slot per execution group
    grouped, evidence = play(g2_poly(), notes)
    assert evidence["groups"] == evidence["slots"] and np.array_equal(grouped, reference)


def test_out_of_range_notes_are_refused_not_clamped():
    with pytest.raises(ValueError, match="this Instrument plays"):
        play(g1_lead(), [n(0, 1, 120)])       # 8372 Hz x filter ratio 2 x 2^2.5 octaves exceeds 18 kHz
    with pytest.raises(ValueError, match="does not clamp"):
        play(probe_sine(), [n(0, 1, 10)])     # 14.6 Hz is below the oscillator's 20 Hz


def test_non_finite_output_is_rejected_by_the_worker():
    plan = {"sample_rate": RATE, "frames": 4800, "block_frames": 512, "slots": 0, "voice_inputs": [],
            "boundary_channels": 0, "channels": 1, "global": True, "beat": False, "notes": []}
    with pytest.raises(ValueError, match="non-finite"):
        native_voices.run(plan, {"global.dsp": 'import("stdfaust.lib");\nprocess = -1.0 - ba.time : sqrt;\n'})


# ---- Per-note expression -------------------------------------------------------------------------------------------

def test_per_note_pitch_bend_is_independent_for_overlapping_notes():
    bent = n(0, 4, 69, bend=[[0, 0], [1, 100]])            # +100 cents after one beat
    plain = n(0, 4, 64)
    pcm, _ = play(probe_sine(release=.05), [bent, plain], seconds=2.2)
    solo_plain, _ = play(probe_sine(release=.05), [plain], seconds=2.2)
    solo_bent, _ = play(probe_sine(release=.05), [bent], seconds=2.2)
    assert np.allclose(pcm, solo_plain + solo_bent, atol=2e-7)
    late = solo_bent[0, int(.6 * RATE):int(1.6 * RATE)].astype(np.float64)
    assert abs(1200 * np.log2(frequency(late) / 466.164)) < .05      # A4 + 100 cents = A#4


def test_vibrato_depth_and_rate_are_measurable():
    spec = {"length_percent": 100, "period_ms": 200, "depth_cents": 50, "fade_in_percent": 0, "fade_out_percent": 0}
    pcm, _ = play(probe_sine(release=.05), [n(0, 4, 69, vibrato=spec)], seconds=2.2)
    x = pcm[0, 4800:4800 + RATE].astype(np.float64)
    rising = np.flatnonzero((x[:-1] <= 0) & (x[1:] > 0))
    crossings = rising - x[rising] / (x[rising + 1] - x[rising])      # linear interpolation between samples
    periods = np.diff(crossings) / RATE
    cents = 1200 * np.log2((1 / periods) / 440)
    assert 45 < cents.max() < 55 and -55 < cents.min() < -45


def test_note_expression_changes_the_modulation_index():
    quiet, _ = play(g5_modulation(), [n(0, 2, 57)], seconds=1.5, expression=0.0)
    bright, _ = play(g5_modulation(), [n(0, 2, 57, expression=[[0, 1], [4, 1]])], seconds=1.5, expression=0.0)
    def sidebands(x):
        spectrum = np.abs(np.fft.rfft(x[6000:6000 + 24000].astype(np.float64) * np.hanning(24000)))
        bins = lambda f: spectrum[int(round(f * 24000 / RATE))]
        return bins(220 + 440) / bins(220)
    assert sidebands(quiet[0]) < .01 and sidebands(bright[0]) > .3


# ---- Stereo ----------------------------------------------------------------------------------------------------------

def stereo_probe(left_ratio=1.0, right_ratio=1.5, after=None):
    nodes = [node("pitch", "note-pitch"), node("gate", "note-gate"), node("env", "adsr", attack=.001, sustain=1, release=.05),
             node("l", "pitched-sine", ratio=left_ratio), node("r", "pitched-sine", ratio=right_ratio),
             node("lv", "vca"), node("rv", "vca"), node("join", "stereo-join")]
    wires = [wire("pitch", "l", "pitch"), wire("pitch", "r", "pitch"), wire("gate", "env", "gate"), wire("l", "lv"),
             wire("env", "lv", "level"), wire("r", "rv"), wire("env", "rv", "level"), wire("lv", "join", "left"),
             wire("rv", "join", "right")]
    out = "join"
    for identity, primitive, parameters in after or []:
        nodes.append(node(identity, primitive, **parameters))
        wires.append(wire(out, identity))
        out = identity
    nodes.append(node("out", "stereo-gain", decibels=-12))
    wires.append(wire(out, "out"))
    return graph(nodes, wires, "out", channels=2)


def test_stereo_channels_keep_identity_order_and_independent_paths():
    pcm, evidence = play(stereo_probe(), [n(0, 2, 69)], seconds=1.2)
    left, right = pcm.astype(np.float64)
    assert evidence["layout"] == "stereo"
    assert abs(frequency(left[4800:4800 + RATE // 2]) - 440) < .1 and abs(frequency(right[4800:4800 + RATE // 2]) - 660) < .1
    assert np.flatnonzero(left)[0] == np.flatnonzero(right)[0]                # sample-aligned onsets


def test_mono_source_panning_balance_and_width_follow_their_laws():
    mono = graph([node("pitch", "note-pitch"), node("gate", "note-gate"), node("env", "adsr", attack=.001, sustain=1),
                  node("tone", "pitched-sine"), node("vca", "vca"), node("pan", "pan", pan=-1), node("out", "stereo-gain", decibels=-6)],
                 [wire("pitch", "tone", "pitch"), wire("gate", "env", "gate"), wire("tone", "vca"), wire("env", "vca", "level"),
                  wire("vca", "pan"), wire("pan", "out")], "out", channels=2)
    hard_left, _ = play(mono, [n(0, 1, 69)], seconds=1)
    assert np.max(np.abs(hard_left[1])) < 1e-7 and np.max(np.abs(hard_left[0])) > .4
    centre = deepcopy(mono)
    centre["nodes"][5]["parameters"]["pan"] = 0
    middle, _ = play(centre, [n(0, 1, 69)], seconds=1)
    assert np.array_equal(middle[0], middle[1])
    assert np.max(np.abs(middle[0])) == pytest.approx(np.max(np.abs(hard_left[0])) / np.sqrt(2), rel=1e-4)   # -3 dB
    balanced, _ = play(stereo_probe(after=[("bal", "balance", {"balance": .5})]), [n(0, 1, 69)], seconds=1)
    plain, _ = play(stereo_probe(), [n(0, 1, 69)], seconds=1)
    assert np.allclose(balanced[0], plain[0] * .5, atol=1e-7) and np.array_equal(balanced[1], plain[1])  # linear law
    narrow, _ = play(stereo_probe(after=[("w", "stereo-width", {"width": 0})]), [n(0, 1, 69)], seconds=1)
    assert np.array_equal(narrow[0], narrow[1])                               # width 0 is mono
    assert np.allclose(narrow[0], (plain[0] + plain[1]) / 2, atol=1e-7)


def test_mono_instruments_fill_both_channels_identically_and_stereo_analysis_stays_per_channel():
    from tools.native_analysis import measure
    pcm, evidence = play(probe_sine(), [n(0, 1, 69)], seconds=1)
    assert evidence["layout"].startswith("mono") and np.array_equal(pcm[0], pcm[1])
    assert measure(pcm, RATE)["layout"] == "mono"
    stereo, _ = play(g3_texture(), [n(0, 2, 57), n(0, 2, 64)], seconds=3)
    analysis = measure(stereo, RATE)
    assert analysis["layout"] == "stereo" and analysis["left"]["profile"] and analysis["right"]["profile"]
    assert -1 <= analysis["stereo"]["correlation"] < .99 and analysis["mid"]["note"]


# ---- Musical Time ---------------------------------------------------------------------------------------------------

def ramp_map(rate=RATE):
    from test_musical_time import mapped
    return mapped([{"id": "a", "beat": 0, "bpm": 90}, {"id": "b", "beat": 4, "bpm": 90, "transition": "linear"},
                   {"id": "c", "beat": 8, "bpm": 180}], rate=rate)


def test_notes_follow_the_tempo_map_and_seconds_envelopes_do_not():
    time_map = ramp_map()
    notes = [n(b, .5, 81) for b in (0, 4, 5, 6, 7, 8)]
    pcm, _ = play(probe_sine(release=.05), notes, seconds=6, time_map=time_map)
    x = pcm[0].astype(np.float64)
    onsets = [time_map.frame_float_round(b) for b in (0, 4, 5, 6, 7, 8)]
    for frame in onsets:
        assert not x[frame - 1] and x[frame + 2]                       # silent before, sounding right after
    # The 0.05 s release lasts 2400 frames wherever the note ends, at any tempo.
    for b in (4, 8):
        off = time_map.frame_float_round(b + .5)
        assert np.flatnonzero(x[off:off + 4800])[-1] < 2400 + 48


def test_beat_relative_modulation_follows_tempo_changes():
    time_map = ramp_map()
    pcm, _ = play(beat_probe(), [n(0, 11, 81)], seconds=6, time_map=time_map)
    x = np.abs(pcm[0].astype(np.float64))
    for beat in (2.5, 5.5, 7.5, 9.5):                                  # |sin(2π beat)| is zero at half beats
        frame = int(round(time_map.seconds(beat) * RATE))
        assert x[frame - 24:frame + 24].max() < .02
        quarter = int(round(time_map.seconds(beat + .25) * RATE))
        assert x[quarter - 480:quarter + 480].max() > .2


def test_adsr_in_beats_scales_with_tempo():
    beats = graph([node("pitch", "note-pitch"), node("gate", "note-gate"), node("tone", "pitched-sine"),
                   node("env", "adsr-beats", attack=.001, decay=.01, sustain=1, release=1), node("vca", "vca"),
                   node("out", "amplitude", level=.25)],
                  [wire("pitch", "tone", "pitch"), wire("gate", "env", "gate"), wire("tone", "vca"),
                   wire("env", "vca", "level"), wire("vca", "out")], "out")
    for tempo in (60.0, 120.0):
        pcm, _ = play(beats, [n(0, 1, 81)], seconds=4, time_map=TimeMap(tempo, RATE))
        off = round(60 / tempo * RATE)
        last = off + np.flatnonzero(pcm[0, off:])[-1]
        assert abs((last - off) / RATE - 60 / tempo) < .01            # one beat of release in seconds at that tempo


# ---- Repeatability, cost --------------------------------------------------------------------------------------------

@pytest.mark.parametrize("name", sorted(FIXTURES))
def test_fixtures_render_finite_and_repeatably(name):
    notes = [n(0, 1, 57), n(.5, 1, 64), n(1, 1, 69), n(1, 1, 69, 70), n(1.5, .1, 72)]
    first, evidence = play(FIXTURES[name](), notes, seconds=3)
    second, _ = play(FIXTURES[name](), notes, seconds=3)
    assert np.isfinite(first).all() and np.array_equal(first, second)
    assert np.max(np.abs(first)) > 1e-3 and evidence["notes"] == 5


def test_percussion_retriggers_every_repeated_note_identically():
    hop = 6000                                                         # a sixteenth at 120 BPM
    hits = [n(i * .25, .05, 60) for i in range(4)]
    together, _ = play(g4_percussion(), hits, seconds=1.5)
    alone = [play(g4_percussion(), [hit], seconds=1.5)[0].astype(np.float64) for hit in hits]
    assert np.allclose(together, sum(alone), atol=2e-7)                 # overlapping hits stay independent
    for i in range(1, 4):                                              # seeded noise and envelopes restart per hit
        assert not alone[i][:, :i * hop].any()
        assert np.allclose(alone[i][:, i * hop:], alone[0][:, :alone[0].shape[1] - i * hop], atol=1e-6)


def test_a_reused_slot_starts_every_note_from_rest():
    """A resonant per-voice filter does not carry the previous note's ringing into the next note in its slot."""
    ringing = graph([node("pitch", "note-pitch"), node("gate", "note-gate"), node("saw", "pitched-saw"),
                     node("env", "adsr", attack=.001, decay=.01, sustain=1, release=.01),
                     node("filter", "resonant-low-pass", cutoff=200, q=20), node("vca", "vca"),
                     node("out", "gain", decibels=-30)],
                    [wire("pitch", "saw", "pitch"), wire("gate", "env", "gate"), wire("saw", "vca"),
                     wire("env", "vca", "level"), wire("vca", "filter"), wire("filter", "out")], "out")
    first = n(0, .5, 45)                                 # off at 12000; release 480, tail 2400, fade 240
    reuse = (12000 + 480 + 2400 + native_voices.FADE_FRAMES) / 24000
    second = n(reuse, .5, 52)
    together, evidence = play(ringing, [first, second], voices=1, seconds=1.2)
    assert evidence["slots"] == 1                        # the second note reuses the slot at once
    alone, _ = play(ringing, [second], voices=1, seconds=1.2)
    start = round(reuse * 24000)
    assert np.allclose(together[0, start:], alone[0, start:], atol=1e-6)
    assert np.max(np.abs(together[0, start - 2000:start])) > 0     # the first note was still ringing nearby
