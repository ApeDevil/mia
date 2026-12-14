# SPDX-License-Identifier: GPL-3.0-or-later
"""Mia's sfizz host (#124, docs/architecture/sfizz-host.md): `mia_core.sfizz_render` makes the ctypes adapter's
sfizz calls in one native loop on the same library, so its PCM is bit-identical; the switch MIA_NATIVE_SFIZZ selects
it and a realization it renders carries its identity (D2)."""
import sys
import time
import types
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from tools import sfizz

RATE = 48000


def host_available():
    try:
        import mia_core
    except ImportError:
        return False
    return hasattr(mia_core, "sfizz_render") and sfizz.library_path() is not None


needs_host = pytest.mark.skipif(not host_available(), reason="Mia's sfizz host and the sfizz library come with the image")


def bits(samples):
    return np.ascontiguousarray(samples, np.float32).view(np.uint32)


def note(beat, duration, pitch=60, velocity=90, **extra):
    return SimpleNamespace(beat=beat, duration=duration, pitch=pitch, velocity=velocity, **extra)


@pytest.fixture
def bank(tmp_path):
    """An original SFZ that reaches every event kind and several sfizz paths: two keyswitched articulations of
    looped samples, velocity layers, sfizz's own oscillator with velocity tracking and filter, and release envelopes."""
    t = np.arange(RATE) / RATE
    sf.write(tmp_path / "sine.wav", (.3 * np.sin(2 * np.pi * 261.63 * t)).astype(np.float32), RATE)
    sf.write(tmp_path / "saw.wav", (.2 * (2 * ((261.63 * t) % 1) - 1)).astype(np.float32), RATE)
    loop = f"loop_mode=loop_continuous loop_start=0 loop_end={RATE - 1} ampeg_attack=0.002 ampeg_release=0.05"
    (tmp_path / "bank.sfz").write_text(
        "<global> sw_lokey=24 sw_hikey=26 sw_default=24\n"
        f"<group> sw_last=24\n<region> sample=sine.wav pitch_keycenter=60 lokey=36 hikey=71 hivel=80 {loop}\n"
        f"<region> sample=saw.wav pitch_keycenter=60 lokey=36 hikey=71 lovel=81 {loop} volume=-3\n"
        f"<group> sw_last=26\n<region> sample=saw.wav pitch_keycenter=60 lokey=36 hikey=71 {loop} cutoff=1800 fil_type=lpf_2p\n"
        "<group>\n<region> sample=*saw lokey=72 hikey=96 pitch_keycenter=72 amp_veltrack=80 ampeg_release=0.2 "
        "cutoff=2500 fil_veltrack=1200\n")
    return tmp_path / "bank.sfz"


def material():
    """Notes on block boundaries (512, 1023, 1024 frames), overlapping and equal-key notes, high-resolution velocity,
    keyswitches, a negative performance offset and releases into the tail."""
    frame = 1 / RATE * 2   # beats at 120 BPM
    return [note(0, .5, 60, 70), note(512 * frame, .25, 64, 100), note(1023 * frame, .3, 67, 85, velocity_hd=85.25),
            note(1024 * frame, .4, 74, 40), note(.5, 1, 76, 120, velocity_hd=119.5), note(.75, .5, 60, 90, keyswitch=26),
            note(.75, .25, 62, 64, offset_ms=-3.5), note(1, 1, 60, 81), note(1.25, .25, 60, 60, keyswitch=24),
            note(1.5, .75, 84, 100, offset_ms=7.25), note(2, .01, 79, 1), note(2.5, .5, 72, 127)]


@needs_host
@pytest.mark.parametrize("seconds", [2.0, 3.0 + 77 / RATE, 300 / RATE])
def test_the_rust_host_is_bit_identical_to_ctypes(bank, monkeypatch, seconds):
    monkeypatch.setenv(sfizz.SWITCH, "off")
    reference = sfizz.render(bank, material(), 120, RATE, seconds)
    monkeypatch.setenv(sfizz.SWITCH, "on")
    rendered = sfizz.render(bank, material(), 120, RATE, seconds)
    assert rendered.shape == reference.shape == (2, round(seconds * RATE))
    assert np.array_equal(bits(rendered), bits(reference))
    if seconds > 1:
        assert np.abs(rendered).max() > .01   # the fixture sounds


@needs_host
def test_an_empty_and_a_silent_render_match(bank, monkeypatch):
    for notes, seconds in (([], 1.0), (material(), 0.0)):
        monkeypatch.setenv(sfizz.SWITCH, "off")
        reference = sfizz.render(bank, notes, 120, RATE, seconds)
        monkeypatch.setenv(sfizz.SWITCH, "on")
        assert np.array_equal(bits(sfizz.render(bank, notes, 120, RATE, seconds)), bits(reference))


@needs_host
def test_check_mode_refuses_any_difference(bank, monkeypatch):
    monkeypatch.setenv(sfizz.SWITCH, "check")
    checked = sfizz.render(bank, material(), 120, RATE, 1.0)
    real = sfizz._render_native

    def one_ulp_off(*arguments):
        out = real(*arguments)
        out.view(np.uint32)[1, 4000] ^= 1
        return out
    monkeypatch.setattr(sfizz, "_render_native", one_ulp_off)
    with pytest.raises(AssertionError, match="differs from ctypes at 1 samples, first at channel 1 frame 4000"):
        sfizz.render(bank, material(), 120, RATE, 1.0)
    assert checked.shape == (2, RATE)


@needs_host
def test_errors_match_the_ctypes_adapter(tmp_path, monkeypatch):
    (tmp_path / "nul.sfz").write_bytes(b"<region> sample=*sine\0")
    for switch in ("on", "off"):
        monkeypatch.setenv(sfizz.SWITCH, switch)
        with pytest.raises(ValueError, match="Invalid NUL in SFZ"):
            sfizz.render(tmp_path / "nul.sfz", [note(0, 1)], 120, RATE, 1)


def test_the_switch(monkeypatch):
    monkeypatch.setenv(sfizz.SWITCH, "sometimes")
    with pytest.raises(ValueError, match="auto, on, off or check"):
        sfizz.mode()
    monkeypatch.setenv(sfizz.SWITCH, "off")
    assert sfizz.host() is None and sfizz.identity() is None
    # A core without the host: auto falls back to ctypes, on and check refuse.
    monkeypatch.setattr(sfizz, "_host", None)
    monkeypatch.setitem(sys.modules, "mia_core", types.ModuleType("mia_core"))
    monkeypatch.setenv(sfizz.SWITCH, "auto")
    assert sfizz.host() is None
    for switch in ("on", "check"):
        monkeypatch.setenv(sfizz.SWITCH, switch)
        with pytest.raises(RuntimeError, match="sfizz host"):
            sfizz.host()


@needs_host
def test_a_realization_through_the_host_is_a_new_identity(synthetic_project, monkeypatch):
    """D2: the ctypes adapter keeps the historical request; the host (and its check mode) are new requests."""
    from tools import paths
    from tools.model import Instrument
    from tools.stages import realization_request
    p = synthetic_project
    folder = paths.locate(p.id).parent.parent
    (folder / "Assets/tone.sfz").write_text("<region> sample=*sine\n")
    p.instruments[0] = Instrument(id="fixture-faust", engine="sfizz", path="project:Assets/tone.sfz")
    requests = {}
    for switch in ("off", "on", "check"):
        monkeypatch.setenv(sfizz.SWITCH, switch)
        requests[switch] = realization_request(p, p.tracks[0], 4.0, "impl", {})
    assert len(set(requests.values())) == 3


@needs_host
def test_a_dense_part_through_both_hosts(bank, monkeypatch):
    """A dense part (4000 notes) is bit-identical too; the time of each host is printed, not asserted (sfizz's own
    synthesis dominates it)."""
    notes = [note(i / 8, .1, 36 + i % 60, 1 + i % 127) for i in range(4000)]
    timings = {}
    for switch in ("off", "on"):
        monkeypatch.setenv(sfizz.SWITCH, switch)
        started = time.perf_counter()
        timings[switch] = (sfizz.render(bank, notes, 120, RATE, 260), time.perf_counter() - started)
    assert np.array_equal(bits(timings["on"][0]), bits(timings["off"][0]))
    print(f"sfizz 4000 notes, 260 s: ctypes {timings['off'][1]:.3f} s, Rust host {timings['on'][1]:.3f} s")
