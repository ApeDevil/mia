# SPDX-License-Identifier: GPL-3.0-or-later
"""Musical Time (Mia 0.12): the Tempo Map, Meter Map and TimeMap projections on synthetic definitions."""
from fractions import Fraction
from types import SimpleNamespace

import numpy as np
import pytest
from pydantic import ValidationError

from tools.musical_time import MusicalTime
from tools.timemap import PPQ, TimeMap, frame_beats, midi_meta, of_value, performed_beat


def time(tempo, meter=None, pickup=0):
    return MusicalTime.model_validate({"tempo": tempo, "meter": meter or [{"id": "m0", "beat": 0, "numerator": 4, "denominator": 4}],
                                       **({"pickup": pickup} if pickup else {})})


def mapped(tempo, meter=None, pickup=0, header=None, meter_text="4/4", rate=48000):
    t = time(tempo, meter, pickup)
    project = SimpleNamespace(tempo=header or float(t.tempo[0].quarter_bpm), meter=meter_text, time=t, sample_rate=rate)
    return TimeMap.of(project)


RAMP = [{"id": "a", "beat": 0, "bpm": 120}, {"id": "b", "beat": 8, "bpm": 120, "transition": "linear"},
        {"id": "c", "beat": 16, "bpm": 60}, {"id": "d", "beat": 24, "bpm": 60, "unit": "3/8"}]


def numeric(map_, beat, steps=200000):
    """Elapsed seconds by midpoint integration of 60 / tempo(b): independent of the closed form."""
    edges = np.linspace(0, beat, steps + 1)
    middle = (edges[:-1] + edges[1:]) / 2
    return float(np.sum(60 / np.array([map_.tempo_at(b) for b in middle]) * np.diff(edges)))


# ---- Historical constant tempo stays bit-identical ---------------------------------------------------------------------

@pytest.mark.parametrize("tempo", [92.0, 120.0, 133.33, 71.5])
def test_constant_expressions_are_the_historical_ones(tempo):
    m = TimeMap(tempo, 48000)
    for beat in [0, .25, 1 / 3, 7.125, 63.999, 1000.5]:
        assert m.seconds(beat) == beat * 60 / tempo
        assert m.duration_seconds(beat, .75) == .75 * 60 / tempo
        assert m.frame_float_round(beat) == round(beat * 60 / tempo * 48000)
    frames = frame_beats(4800, 48000, tempo)
    assert np.array_equal(frames, np.arange(4800, dtype=np.float64) / 48000 * tempo / 60)
    assert np.array_equal(m.beats_of_frames(4800), frames)
    assert m.tempo_identity() is None and m.constant_tempo


def test_a_single_point_map_is_constant():
    m = mapped([{"id": "a", "beat": 0, "bpm": 96}])
    assert m.constant_tempo and m.tempo_identity() is None and m.seconds(3) == 3 * 60 / 96


def test_historical_midi_meta_is_unchanged():
    import mido
    events, report = midi_meta(TimeMap(117.0), 64)
    assert events == [(0, "set_tempo", mido.bpm2tempo(117.0)), (0, "time_signature", (4, 4))]
    assert report["limitations"] == []


# ---- Tempo Map mathematics ---------------------------------------------------------------------------------------------

def test_ramp_matches_its_closed_form_and_numeric_integration():
    m = mapped(RAMP)
    import math
    for beat in [0, 4, 8, 9.5, 12, 15.99, 16, 20, 24, 30]:
        assert m.seconds(beat) == pytest.approx(numeric(m, beat), abs=2e-6)
    # Closed form inside the ramp: 4 s for 8 beats at 120, then 60 L/(t1-t0) ln(t(b)/t0).
    expected = 4 + 60 * 8 / (60 - 120) * math.log(90 / 120)
    assert m.seconds(12) == pytest.approx(expected, abs=1e-12)


def test_mapping_is_continuous_strictly_increasing_and_invertible():
    m = mapped(RAMP)
    beats = np.linspace(0, 40, 4001)
    seconds = np.array([m.seconds(b) for b in beats])
    assert np.all(np.diff(seconds) > 0)
    for point in [8, 16, 24]:      # continuity at every point
        assert m.seconds(point - 1e-9) == pytest.approx(m.seconds(point), abs=1e-8)
    for b in beats[::37]:
        assert m.beats(m.seconds(b)) == pytest.approx(b, abs=1e-9)


def test_reference_units_normalize_to_quarter_notes():
    m = mapped(RAMP)
    assert m.tempo_at(30) == pytest.approx(90)   # 60 dotted quarters per minute
    assert m.tempo_at(12) == pytest.approx(90)   # halfway through the 120 -> 60 ramp
    assert m.tempo_at(2) == 120


def test_intervals_depend_on_where_they_start():
    m = mapped(RAMP)
    assert m.duration_seconds(0, 4) == pytest.approx(2)
    assert m.duration_seconds(16, 4) == pytest.approx(4)
    assert m.interval_beats(16, 4) == pytest.approx(4)
    assert m.interval_beats(0, 2) == pytest.approx(4)


def test_no_drift_over_many_points():
    points = [{"id": f"p{i}", "beat": i * 1.0, "bpm": 100 + (i % 7) * 3.3} for i in range(1000)]
    m = mapped(points, header=100.0)
    exact = sum(Fraction(60) / (Fraction(repr(100 + (i % 7) * 3.3))) for i in range(1000))
    assert abs(float(m.seconds_exact(1000)) - float(exact)) < 1e-12


def test_frames_and_ticks():
    m = mapped(RAMP, rate=44100)
    assert m.frame_float_round(16) == round(m.seconds(16) * 44100)
    assert TimeMap.ticks(1.5) == 1440
    positions = m.beats_of_frames(44100 * 20, 44100)
    for frame in [0, 44100 * 3, 44100 * 7 + 11, 44100 * 19]:
        assert positions[frame] == pytest.approx(m.beats(frame / 44100), abs=1e-9)


def test_identity_changes_with_tempo_and_not_with_meter():
    a = mapped(RAMP)
    b = mapped(RAMP, meter=[{"id": "m0", "beat": 0, "numerator": 4, "denominator": 4},
                            {"id": "m1", "beat": 8, "numerator": 7, "denominator": 8}])
    c = mapped([*RAMP[:3], {**RAMP[3], "bpm": 61}])
    assert a.tempo_identity() == b.tempo_identity() != c.tempo_identity()


def test_performed_beat_applies_milliseconds_in_elapsed_time():
    m = mapped(RAMP)
    assert performed_beat(m, 16, 0) == 16
    assert m.seconds(performed_beat(m, 16, 250)) == pytest.approx(m.seconds(16) + .25)
    assert performed_beat(TimeMap(120.0), 4, 250) == 4 + TimeMap(120.0).beats(.25)


# ---- Step approximation (MIDI and USTX) ----------------------------------------------------------------------------------

def test_ramp_steps_stay_within_a_millisecond_and_do_not_drift():
    m = mapped(RAMP)
    steps, error = m.tempo_steps(0, 32)
    assert error < .001 and len(steps) > 3
    events, report = midi_meta(m, 32)
    assert report["max_timing_error_seconds"] < .001
    assert any("MIDI tempo steps" in text for text in report["limitations"])
    # The MIDI time at the end equals the exact time within the error bound.
    tempos = [(t, v) for t, k, v in events if k == "set_tempo"]
    total, edges = 0, [t for t, _ in tempos] + [32 * PPQ]
    for (tick, micro), end in zip(tempos, edges[1:]):
        total += (end - tick) / PPQ * micro / 1e6
    assert abs(total - m.seconds(32)) < 1e-4


def test_phrase_steps_are_rebased_and_constant_regions_keep_one_tempo():
    m = mapped(RAMP)
    assert m.tempo_steps(2, 6, 480) == ([(0, 120.0)], 0.0)
    steps, _ = m.tempo_steps(10, 14, 480)
    assert steps[0][0] == 0 and 60 < steps[-1][1] < steps[0][1] < 120
    assert m.tempo_slice(10, 14) == m.tempo_slice(10, 14)


# ---- Meter Map ------------------------------------------------------------------------------------------------------------

METERS = [{"id": "m0", "beat": 0, "numerator": 4, "denominator": 4},
          {"id": "m1", "beat": 8, "numerator": 7, "denominator": 8, "grouping": [2, 2, 3]},
          {"id": "m2", "beat": 15, "numerator": 6, "denominator": 8}]


def test_bars_and_labels_follow_meter_changes():
    m = mapped([{"id": "a", "beat": 0, "bpm": 120}], METERS)
    assert m.bar_of(0)["bar"] == 1 and m.bar_of(8)["bar"] == 3 and m.bar_of(8)["meter"] == "7/8"
    assert m.bar_of(11)["bar"] == 3 and m.bar_of(11)["offset"] == 3 and m.bar_of(11.5)["bar"] == 4
    assert m.bar_of(15)["bar"] == 5 and m.bar_of(18)["bar"] == 6 and m.bar_of(15)["meter"] == "6/8"
    assert m.position(5, 0) == 15 and m.position(3, 1) == 9
    assert m.bar_lines(0, 22) == [0, 4, 8, 11.5, 15, 18, 21]


def test_groups_and_grid():
    m = mapped([{"id": "a", "beat": 0, "bpm": 120}], METERS)
    assert m.grid(8, 11.5, "group") == [8, 9, 10]          # 2+2+3 eighths
    assert m.grid(15, 18, "group") == [15, 16.5]           # compound 6/8: 3+3
    assert m.grid(0, 2, Fraction(1, 3)) == pytest.approx([0, 1 / 3, 2 / 3, 1, 4 / 3, 5 / 3])
    assert m.grid(0, 8, "bar") == [0, 4]


def test_pickup_is_bar_zero():
    m = mapped([{"id": "a", "beat": 0, "bpm": 120}], pickup=1)
    assert m.bar_of(0)["bar"] == 0 and m.bar_of(1)["bar"] == 1 and m.bar_of(5)["bar"] == 2
    assert m.position(1, 0) == 1
    events, report = midi_meta(m, 16)
    assert (0, "time_signature", (1, 4)) in events and (PPQ, "time_signature", (4, 4)) in events
    assert any("pickup" in text for text in report["limitations"])


# ---- Invalid definitions are refused ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("tempo, meter, pickup, message", [
    ([{"id": "a", "beat": 1, "bpm": 120}], None, 0, "beat 0"),
    ([{"id": "a", "beat": 0, "bpm": 120}, {"id": "b", "beat": 0, "bpm": 100}], None, 0, "strictly increasing"),
    ([{"id": "a", "beat": 0, "bpm": 120}, {"id": "a", "beat": 4, "bpm": 100}], None, 0, "Duplicate"),
    ([{"id": "a", "beat": 0, "bpm": 400}], None, 0, "range"),
    ([{"id": "a", "beat": 0, "bpm": 250, "unit": "3/8"}], None, 0, "range"),      # 375 quarter BPM
    ([{"id": "a", "beat": 0, "bpm": 120, "transition": "linear"}], None, 0, "last tempo point"),
    ([{"id": "a", "beat": 0, "bpm": 120}], [{"id": "m0", "beat": 0, "numerator": 4, "denominator": 4},
                                            {"id": "m1", "beat": 6, "numerator": 3, "denominator": 4}], 0, "bar line"),
    ([{"id": "a", "beat": 0, "bpm": 120}], [{"id": "m0", "beat": 0, "numerator": 7, "denominator": 8, "grouping": [3, 3]}], 0, "add up"),
    ([{"id": "a", "beat": 0, "bpm": 120}], None, 4, "pickup"),
])
def test_invalid_definitions_are_refused(tempo, meter, pickup, message):
    with pytest.raises(ValidationError, match=message):
        time(tempo, meter, pickup)


def test_composition_dict_projection():
    value = {"tempo": 120.0, "meter": "4/4", "sample_rate": 48000,
             "time": time(RAMP).model_dump(mode="json")}
    assert of_value(value).seconds(16) == mapped(RAMP).seconds(16)
    assert of_value({"tempo": 90.0}).constant_tempo


# ---- Position display normalizes rounding at boundaries (cosmetic fix after 0.12) ---------------------------------------

LABEL_CASES = [
    # (tempo map, meter, pickup, beat, label): a position within display rounding of a beat reads as that beat.
    (None, 0, 0.9996, "1.2"),                       # beat boundary
    (None, 0, 3.9996, "2.1"),                       # bar boundary, not "1.4+1.000" or "1.5"
    (None, 0, 1.0004, "1.2"),                       # just after a beat
    (None, 0, 1.4996, "1.2+.500"),                  # the rounded remainder, not a beat
    (METERS, 0, 7.9997, "3.1"),                     # into a meter change (4/4 -> 7/8)
    (METERS, 0, 8.4998, "3.2"),                     # eighth units of 7/8
    (METERS, 0, 11.4998, "4.1"),                    # 7/8 bar boundary at a half beat
    (METERS, 0, 14.9999, "5.1"),                    # 7/8 -> 6/8
    (None, 1, 0.9997, "1.1"),                       # pickup end -> first full bar
    (None, 0, 63 / 64 - 1e-9 + 3, "1.4+63/64"),    # a musical subdivision stays exact
    (None, 0, 4 - 1 / 10**7, "2.1"),                # a musical value that rounds to the full beat
]


@pytest.mark.parametrize("meter, pickup, beat, expected", LABEL_CASES)
def test_position_labels_normalize_display_rounding(meter, pickup, beat, expected):
    m = mapped([{"id": "a", "beat": 0, "bpm": 120}], meter, pickup)
    assert m.meters.label(beat) == expected


def test_browser_position_labels_match_the_core_rounding(tmp_path):
    import json
    import shutil
    import subprocess
    from pathlib import Path
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed")
    module = (Path(__file__).resolve().parents[1] / "mia-ui" / "musical-time.js").as_uri()
    cases = [{"meter": meter, "pickup": pickup, "beat": beat} for meter, pickup, beat, _ in LABEL_CASES if "/" not in _]
    script = tmp_path / "labels.mjs"
    script.write_text(f"""import {{timeMap}} from {json.dumps(module)};
const cases = {json.dumps(cases)};
console.log(JSON.stringify(cases.map(c => timeMap({{tempo: 120, meter: "4/4", time: {{tempo: [{{id: "a", beat: 0, bpm: 120}}],
  meter: c.meter || [{{id: "m0", beat: 0, numerator: 4, denominator: 4}}], pickup: c.pickup}}}}).label(c.beat))));""")
    labels = json.loads(subprocess.run([node, str(script)], capture_output=True, text=True, check=True).stdout)
    # The browser writes remainders as decimals; the bar and beat it names must be the Core's.
    assert [label.split("+")[0] for label in labels] == [expected.split("+")[0] for *_, expected in LABEL_CASES
                                                         if "/" not in expected]
    assert not any(label.endswith("+1") for label in labels)
