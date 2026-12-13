# SPDX-License-Identifier: GPL-3.0-or-later
"""Mia's libfaust host (#103, docs/architecture/faust-host.md): `mia_faust` renders Faust programs in process,
compiles each program once per process and gives PCM bit-identical to DawDreamer's FaustProcessor."""
import os
import random
import time
import uuid
from pathlib import Path

import numpy as np
import pytest

mia_faust = pytest.importorskip("mia_faust", reason="Mia's libfaust host is built by the container image")

import native_fixtures as fixtures
from tools import faust_host

RATE, BLOCK = 48000, 512
ASSETS = Path(__file__).parent / "fixtures/procedural-reference/Assets"


def bits(samples):
    return np.ascontiguousarray(samples, np.float32).view(np.uint32)


def voice_inputs(resolved, slots, frames):
    from tools import native_graph
    rows = []
    for slot in range(slots):
        period = int(RATE * (0.6 + 0.05 * slot))
        phase = (np.arange(frames) + slot * 977) % period
        gate = np.where(phase < int(period * 0.7), 0.8, -1.0).astype(np.float32)
        gate[:slot * 977] = 0.0
        signals = {"gate_velocity": gate, "gate": gate, "pitch": np.full(frames, 110 * 2 ** (slot / 4), np.float32),
                   "expression": np.full(frames, 0.5, np.float32)}
        rows += [signals[name] for name in native_graph.voice_inputs(resolved)]
    return np.stack(rows).astype(np.float32)


def dawdreamer_mono(code, inputs, frames):
    import dawdreamer as daw
    from tools.studio import render_frames
    engine = daw.RenderEngine(RATE, BLOCK)
    player = engine.make_playback_processor("notes", inputs)
    voices = engine.make_faust_processor("voices")
    voices.set_dsp_string(code)
    engine.load_graph([(player, []), (voices, ["notes"])])
    return render_frames(engine, frames / RATE, RATE)


def dawdreamer_poly(path, voices, notes, frames, parameters=()):
    import dawdreamer as daw
    engine = daw.RenderEngine(RATE, BLOCK)
    engine.set_bpm(120)
    processor = engine.make_faust_processor("instrument")
    processor.set_dsp(str(path))
    processor.num_voices = voices
    for name, value in parameters:
        processor.set_parameter(name, value)
    for note in notes:
        processor.add_midi_note(*note)
    engine.load_graph([(processor, [])])
    engine.render(frames / RATE)
    return np.asarray(engine.get_audio(), np.float32)[:, :frames]


@pytest.fixture(autouse=True)
def host_selected(monkeypatch):
    monkeypatch.setenv(faust_host.SWITCH, "on")


@pytest.mark.parametrize("name", sorted(name for name in fixtures.FIXTURES if name.startswith("g")))
def test_native_voice_programs_are_bit_identical_to_dawdreamer(name):
    """Native Graph voices: several slots, gates and blocks, a length that is no multiple of the block."""
    from tools import native_graph
    resolved = native_graph.resolve(fixtures.FIXTURES[name]())
    for slots in (1, 3):
        code = native_graph.voice_program(resolved, slots)
        frames = RATE + 123
        inputs = voice_inputs(resolved, slots, frames)
        rendered = faust_host.render_mono(code, inputs, frames, RATE, BLOCK)
        reference = dawdreamer_mono(code, inputs, frames)
        assert rendered.shape == reference.shape
        assert np.array_equal(bits(rendered), bits(reference)), f"{name} with {slots} slots"


@pytest.mark.parametrize("voices", [4, 1])
@pytest.mark.parametrize("dsp", sorted(ASSETS.glob("*.dsp")), ids=lambda path: path.stem)
def test_polyphonic_instruments_are_bit_identical_to_dawdreamer(dsp, voices):
    """Faust Instruments: overlapping notes, voice stealing, equal start frames and a note-off at a note-on."""
    rnd = random.Random(voices)
    notes = [(rnd.randint(40, 80), rnd.randint(1, 127), 0.05 + k * 0.11 + rnd.random() * 0.05,
              rnd.choice([0.05, 0.3, 0.8, 1.5])) for k in range(24)]
    notes += [(60, 100, 2.0, 0.5), (64, 90, 2.0, 0.5), (60, 80, 2.5, 0.2)]
    frames = 4 * RATE + 77
    code = dsp.read_text()
    rendered = faust_host.render_poly(code + "\n", voices, notes, frames, RATE)
    reference = dawdreamer_poly(dsp, voices, notes, frames)
    assert np.abs(reference).max() > 0, "the notes sound"
    assert np.array_equal(bits(rendered), bits(reference))
    assert rendered.flags.writeable, "lanes are mixed and scaled in place"


def test_host_sets_parameters_by_dawdreamers_addresses(tmp_path):
    """The host's parameter path (DawDreamer's addresses after compile) gives DawDreamer's PCM."""
    import dawdreamer as daw
    dsp = tmp_path / "tone.dsp"
    dsp.write_text('declare name "tone";\n'
                   'freq = hslider("freq", 220, 20, 2000, 0.01);\n'
                   'gain = hslider("gain", 0.5, 0, 1, 0.01);\n'
                   'gate = button("gate");\n'
                   'bright = hslider("bright", 0.3, 0, 1, 0.001);\n'
                   'process = os.sawtooth(freq) * gain * en.asr(0.01, 1, 0.2, gate) : fi.lowpass(2, 200 + bright * 8000);\n')
    notes = [(57, 100, 0.0, 0.4), (64, 80, 0.1, 0.5), (69, 90, 0.3, 0.2)]
    frames = RATE
    engine = daw.RenderEngine(RATE, BLOCK)
    processor = engine.make_faust_processor("instrument")
    processor.set_dsp(str(dsp))
    processor.num_voices = 2
    for note in notes:
        processor.add_midi_note(*note)
    processor.compile()
    bright = next(entry["name"] for entry in processor.get_parameters_description() if entry["name"].endswith("bright"))
    processor.set_parameter(bright, 0.85)
    engine.load_graph([(processor, [])])
    engine.render(frames / RATE)
    reference = np.asarray(engine.get_audio(), np.float32)[:, :frames]
    rendered = faust_host.render_poly(dsp.read_text(), 2, notes, frames, RATE, [(bright, 0.85)])
    assert not np.array_equal(bits(rendered), bits(faust_host.render_poly(dsp.read_text(), 2, notes, frames, RATE)))
    assert np.array_equal(bits(rendered), bits(reference))


def test_faust_instrument_parameters_are_refused_as_dawdreamer_refuses_them(monkeypatch):
    """Mia's Faust lane sets Instrument parameters before DawDreamer compiles, which DawDreamer refuses; the host
    keeps that behaviour instead of rendering what was never rendered."""
    from types import SimpleNamespace
    from tools import studio
    project = SimpleNamespace(sample_rate=RATE, tempo=120, path=ASSETS.parent)
    instrument = SimpleNamespace(path="project:Assets/sine.dsp", parameters={"cutoff": 0.5})
    monkeypatch.setattr(studio, "safe_path", lambda path, p: ASSETS / "sine.dsp")
    for switch in ("on", "off"):
        monkeypatch.setenv(faust_host.SWITCH, switch)
        with pytest.raises(RuntimeError, match="Failed to set parameter: cutoff"):
            studio._faust_lane(project, SimpleNamespace(id="lead"), instrument, 2, [(60, 100, 0.0, 0.2)], 0.5)


def test_programs_compile_once_per_process_and_cached_setup_costs_nothing():
    """#103's setup target: a first compile in at most 0.5 s on the hosted runner class, none once cached."""
    from tools import native_graph
    code = native_graph.voice_program(native_graph.resolve(fixtures.FIXTURES["g5-modulation"]()), 5)
    code += f"\n// {uuid.uuid4()}\n"     # a program this process has not compiled yet
    source, arguments = faust_host.source(code), faust_host.arguments()
    before = mia_faust.cache_state()
    digest, first, cached = mia_faust.compile(source, arguments, False)
    assert not cached and digest == mia_faust.program_digest(source, arguments, False, -1)
    started = time.perf_counter()
    again, second, cached = mia_faust.compile(source, arguments, False)
    lookup = time.perf_counter() - started
    assert cached and again == digest and second == first, "a hit reports the program's one compile"
    assert lookup < 0.01
    held, hits, compiles = mia_faust.cache_state()
    assert compiles == before[2] + 1 and hits >= before[1] + 1 and 1 <= held <= mia_faust.CACHE_PROGRAMS
    print(f"first compile {first:.3f} s, cached lookup {lookup * 1000:.3f} ms")
    assert first <= 0.5 or os.environ.get("MIA_FAUST_SLOW_CPU"), f"first compile took {first:.3f} s"


def test_digest_binds_code_arguments_kind_and_optimisation():
    arguments = faust_host.arguments()
    base = mia_faust.program_digest("process = _;", arguments, False, -1)
    assert base == mia_faust.program_digest("process = _;", arguments, False, -1)
    assert len({base, mia_faust.program_digest("process = _*2;", arguments, False, -1),
                mia_faust.program_digest("process = _;", arguments[:2], False, -1),
                mia_faust.program_digest("process = _;", arguments, True, -1),
                mia_faust.program_digest("process = _;", arguments, False, 2)}) == 5


def test_host_reports_compile_errors_and_unknown_parameters():
    with pytest.raises(ValueError, match="undefined symbol|syntax|error"):
        faust_host.render_mono("process = undefined_thing;", None, 64, RATE)
    with pytest.raises(ValueError, match="Failed to set parameter: nothing"):
        faust_host.render_poly((ASSETS / "sine.dsp").read_text(), 2, [(60, 100, 0.0, 0.1)], 512, RATE,
                               [("nothing", 1.0)])


def test_versions_match_dawdreamers_embedded_libfaust():
    import importlib.metadata
    assert mia_faust.libfaust_version() == "2.85.9 (LLVM 15.0.7)"
    assert importlib.metadata.version("dawdreamer") == "0.9.0", "DawDreamer 0.9.0 embeds libfaust 2.85.9 on LLVM 15"
    assert mia_faust.HOST == "mia-faust/1" and mia_faust.machine_target()


def test_switch_selects_the_engine_and_names_it_in_identities(monkeypatch):
    monkeypatch.setenv(faust_host.SWITCH, "off")
    assert faust_host.host() is None and faust_host.identity()["host"] == "dawdreamer"
    monkeypatch.setenv(faust_host.SWITCH, "auto")
    assert faust_host.identity()["host"] == mia_faust.HOST
    assert faust_host.identity()["libfaust"] == mia_faust.libfaust_version()
    monkeypatch.setenv(faust_host.SWITCH, "sometimes")
    with pytest.raises(ValueError, match="auto, on, off or check"):
        faust_host.mode()


def test_check_mode_refuses_any_difference():
    reference = np.zeros((2, 8), np.float32)
    faust_host.same(reference, reference.copy(), "same")
    changed = reference.copy()
    changed[1, 5] = np.float32(1e-38)
    with pytest.raises(AssertionError, match="differs from DawDreamer at 1 samples, first at channel 1 frame 5"):
        faust_host.same(reference, changed, "lane")
