# SPDX-License-Identifier: GPL-3.0-or-later
"""Native identity primitives (#85, docs/architecture/rust-core.md): the Rust core's canonical JSON, SHA-256,
PCM identity and WAV read/write give the Python oracle's results byte for byte, and tools/identity.py
dispatches to them behind MIA_NATIVE_IDENTITY.

Gates: 0 canonical-JSON mismatches in >= 1 000 000 differential fuzz cases (MIA_IDENTITY_FUZZ_CASES raises the
count) and on every JSON document in the checkout and the synthetic projects; PCM identity equal for every WAV
format Mia writes (FLOAT, PCM_24) and the others it reads."""
import collections
import enum
import hashlib
import json
import math
import os
import random
import struct
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

from tools import identity

STUDIO = Path(__file__).resolve().parents[1]
ROOT = STUDIO.parent
FUZZ_CASES = int(os.environ.get("MIA_IDENTITY_FUZZ_CASES", "1000000"))

try:
    import mia_core
except ImportError:
    mia_core = None

needs_core = pytest.mark.skipif(mia_core is None and os.environ.get("MIA_CONTAINER") != "1",
                                reason="the native core is built and installed by the container image only")


@pytest.fixture
def native(monkeypatch):
    monkeypatch.setenv(identity.SWITCH, "on")
    return identity.native()


def dumps(value, allow_nan=False):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=allow_nan).encode()


# --- Switch -----------------------------------------------------------------------------------------------------

def test_switch_off_uses_python(monkeypatch):
    monkeypatch.setenv(identity.SWITCH, "off")
    before = collections.Counter(identity.counts)
    assert identity.native() is None
    assert identity.canonical({"b": 1, "a": [0.1]}) == b'{"a":[0.1],"b":1}'
    assert identity.counts["canonical:python"] == before["canonical:python"] + 1


def test_switch_rejects_unknown_values(monkeypatch):
    monkeypatch.setenv(identity.SWITCH, "maybe")
    with pytest.raises(ValueError, match="auto, on or off"):
        identity.native()


@needs_core
def test_switch_on_and_auto_use_the_native_core(monkeypatch):
    for value in ("on", "auto", ""):
        monkeypatch.setenv(identity.SWITCH, value)
        assert identity.native() is mia_core
    before = collections.Counter(identity.counts)
    identity.digest({"a": 1})
    assert identity.counts["digest:native"] == before["digest:native"] + 1
    assert mia_core.PCM_FORMAT == identity.PCM_FORMAT


# --- Canonical JSON ---------------------------------------------------------------------------------------------

ALPHABET = ["a", "b", "Z", "é", "—", "\U0001F3B5", "\n", '"', "\\", "\x00", "\x1f", "\x7f", " ", "￿",
            "퟿", "", " ", "~", "\t", "\b", "\f", "\r"]


def fuzz_float(rnd):
    c = rnd.random()
    if c < 0.4:                                                     # Any finite double (mostly 17 digits).
        while True:
            x = struct.unpack("<d", rnd.getrandbits(64).to_bytes(8, "little"))[0]
            if math.isfinite(x):
                return x
    if c < 0.55:                                                    # #75's generator: 22 / 20 000 mismatches.
        return rnd.random() * 10 ** rnd.randint(-12, 20)
    if c < 0.65:                                                    # Powers of two: asymmetric intervals.
        return math.ldexp(1.0, rnd.randint(-1074, 1023)) * rnd.choice((1, -1))
    if c < 0.75:
        return math.nextafter(math.ldexp(1.0, rnd.randint(-1022, 1023)), rnd.choice((0, math.inf)))
    if c < 0.85:                                                    # Musical-looking decimals.
        return round(rnd.uniform(-1e6, 1e6), rnd.randint(0, 17))
    if c < 0.95:
        return rnd.randint(-2 ** 60, 2 ** 60) / 10 ** rnd.randint(0, 20)
    return rnd.choice((0.0, -0.0, 1e-5, 1e-4, 1e15, 1e16, 9999999999999998.0, 0.1 + 0.2, 5e-324,
                       1.7976931348623157e308, 2.2250738585072014e-308, 123456789012345678.0))


def fuzz_text(rnd):
    return "".join(rnd.choice(ALPHABET) if rnd.random() < 0.5 else chr(rnd.randint(0x20, 0x7e))
                   for _ in range(rnd.randint(0, 6)))


def fuzz_value(rnd, depth=0):
    c = rnd.random()
    if depth > 3 or c < 0.6:
        k = rnd.random()
        if k < 0.55:
            return fuzz_float(rnd)
        if k < 0.75:
            return rnd.randint(-2 ** 63, 2 ** 63)
        if k < 0.9:
            return fuzz_text(rnd)
        return rnd.choice((True, False, None))
    if c < 0.8:
        items = [fuzz_value(rnd, depth + 1) for _ in range(rnd.randint(0, 4))]
        return tuple(items) if rnd.random() < 0.2 else items
    return {fuzz_text(rnd): fuzz_value(rnd, depth + 1) for _ in range(rnd.randint(0, 4))}


@needs_core
def test_canonical_json_matches_python_on_a_million_fuzz_cases(native):
    rnd, cases, mismatches = random.Random(85), 0, []
    while cases < FUZZ_CASES:
        batch = [fuzz_value(rnd) for _ in range(min(2000, FUZZ_CASES - cases))]
        # One call per batch: a list's canonical form equals Python's only if every element's does.
        if native.canonical_json(batch) != dumps(batch):
            mismatches += [value for value in batch if native.canonical_json(value) != dumps(value)]
        if native.canonical_digest(batch) != hashlib.sha256(dumps(batch)).hexdigest():
            mismatches.append(("digest", batch[:3]))
        cases += len(batch)
    assert cases >= 1_000_000 and mismatches == [], mismatches[:5]


@needs_core
def test_every_power_of_two_and_its_neighbours_match_repr(native):
    values = []
    for exponent in range(-1074, 1024):
        x = math.ldexp(1.0, exponent)
        values += [x, math.nextafter(x, 0), math.nextafter(x, math.inf), -x]
    values = [x for x in values if math.isfinite(x)]
    assert native.canonical_json(values) == dumps(values)


@needs_core
@pytest.mark.parametrize("value", [264987171545048.12, 0.30000000000000004, 1e-05, 1e16, -0.0, 5e-324, 1e22, 1e23])
def test_known_float_cases(native, value):
    assert native.canonical_json(value) == repr(value).encode()


def checkout_json_documents():
    skip = {".git", "node_modules", "target", ".cache", "__pycache__"}
    for path in sorted(ROOT.rglob("*.json")):
        if skip.isdisjoint(path.relative_to(ROOT).parts) and path.is_file():
            try:
                yield path, json.loads(path.read_text())
            except (UnicodeDecodeError, json.JSONDecodeError):
                continue


@needs_core
def test_every_json_document_in_the_checkout_matches(native):
    documents = list(checkout_json_documents())
    assert len(documents) >= 20, "fixtures, goldens, schemas and shared resources"
    names = {path.relative_to(STUDIO).as_posix() for path, _ in documents if path.is_relative_to(STUDIO)}
    assert "tests/fixtures/legacy-equivalence/goldens.json" in names
    for path, value in documents:
        for allow_nan in (False, True):
            assert native.canonical_json(value, allow_nan) == dumps(value, allow_nan), path


@needs_core
def test_synthetic_projects_have_identical_revision_digests(monkeypatch):
    import copy

    from tests import mi_support
    from tools import composition_ops, mia_sound

    projects = [mi_support.manifest(), mi_support.sung(mi_support.manifest())]
    scaled = copy.deepcopy(projects[0])
    for index in range(1, 40):           # A larger project: shifted, fractional copies of every Pattern.
        for pattern in projects[0]["patterns"]:
            twin = copy.deepcopy(pattern)
            twin["id"] = f"{pattern['id']}-{index}"
            for event in twin["events"]:
                event["id"] = f"{event['id']}-{index}"
                event["beat"] = max(0, event["beat"] - 0.001 * (index % 7)) / 3
            scaled["patterns"].append(twin)
    projects.append(scaled)
    for project in projects:
        digests = {}
        for switch in ("off", "on"):
            monkeypatch.setenv(identity.SWITCH, switch)
            digests[switch] = (mia_sound.digest(project), composition_ops.anchor(project), mia_sound.canonical(project))
        assert digests["on"] == digests["off"]
        assert digests["on"][2] == dumps(project)


class Mode(enum.IntEnum):
    A = 7


class Label(str):
    pass


@needs_core
@pytest.mark.parametrize("value", [
    {1: "int key"}, {"a": {2.5: "float key"}}, {None: 1, True: 2}, ["lone \ud800 surrogate"], {"k\udc00": 1},
    2 ** 200, [-(2 ** 130)], [Mode.A, Label("x"), collections.OrderedDict(b=1, a=2)], {"set": {1}},
])
def test_unsupported_inputs_fall_back_to_python(native, value):
    try:
        expected = dumps(value)
    except (TypeError, ValueError) as error:
        with pytest.raises(type(error)):
            identity.canonical(value)
        return
    assert identity.canonical(value) == expected


@needs_core
def test_python_errors_and_default_are_preserved(native):
    with pytest.raises(ValueError, match="not JSON compliant"):
        identity.canonical([math.nan])
    assert identity.canonical([math.nan, math.inf, -math.inf], allow_nan=True) == b"[NaN,Infinity,-Infinity]"
    circular = []
    circular.append(circular)
    with pytest.raises(ValueError, match="Circular reference"):
        identity.canonical(circular)
    with pytest.raises(TypeError, match="not JSON serializable"):
        identity.canonical({"path": Path("/x")})
    assert identity.digest({"path": Path("/x")}, default=str) == hashlib.sha256(b'{"path":"/x"}').hexdigest()
    from tools import stages
    value = {"path": Path("/x"), "n": math.nan, "f": 0.1}
    assert stages.digest(value) == hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()


@needs_core
def test_sha256_matches_hashlib(native):
    rnd = random.Random(856)
    for size in [0, 1, 55, 56, 63, 64, 65, 1000, 2 ** 16 + 3] + [rnd.randint(0, 5000) for _ in range(300)]:
        data = rnd.randbytes(size)
        expected = hashlib.sha256(data).hexdigest()
        assert native.sha256(data) == expected
        assert native.sha256(bytearray(data)) == expected
        assert native.sha256(memoryview(data)) == expected
    assert identity.sha256(b"abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"


# --- PCM identity and WAV ---------------------------------------------------------------------------------------

# Every libsndfile WAV encoding this module reads natively; Mia writes FLOAT and PCM_24.
READ_FORMATS = [("WAV", "FLOAT"), ("WAV", "PCM_24"), ("WAV", "PCM_16"), ("WAV", "PCM_32"), ("WAV", "PCM_U8"),
                ("WAV", "DOUBLE"), ("WAVEX", "FLOAT"), ("WAVEX", "PCM_24"), ("WAVEX", "PCM_16")]


def signal(rnd_seed, frames, channels):
    rnd = np.random.default_rng(rnd_seed)
    x = rnd.uniform(-1, 1, (frames, channels)).astype(np.float32)
    edges = np.array([1.0, -1.0, 0.0, -0.0, 0.5, -0.5, 1 / 8388607, 0.5 / 8388607, 1.5 / 8388607,
                      2.5 / 32767, np.float32(0.99999994), 1e-30, 1.5, -2.0, 1.0000001], np.float32)
    x[:len(edges), 0] = edges[:frames]
    return x


@needs_core
@pytest.mark.parametrize("container,subtype", READ_FORMATS)
@pytest.mark.parametrize("channels", [1, 2, 6])
def test_wav_read_and_pcm_identity_match_libsndfile(native, tmp_path, container, subtype, channels):
    import soundfile as sf
    path = tmp_path / "x.wav"
    sf.write(path, signal(channels, 4801, channels), 48000, format=container, subtype=subtype)
    expected, rate = sf.read(path, dtype="float32", always_2d=True)
    data, got_rate = identity.read_wav(path)
    assert got_rate == rate and data.dtype == np.float32 and data.shape == expected.shape
    assert data.tobytes() == expected.tobytes()
    data[0, 0] = 0.25                                                # Writable, like sf.read's array.
    assert identity.pcm_identity(path) == identity.py_pcm_identity(path)
    assert identity.pcm_identity(expected, rate) == identity.py_pcm_identity(expected, rate)
    assert identity.counts["pcm:native"] > 0


@needs_core
@pytest.mark.parametrize("subtype", ["FLOAT", "PCM_24", "PCM_16"])
@pytest.mark.parametrize("channels", [1, 2])
def test_wav_write_matches_libsndfile(native, tmp_path, subtype, channels):
    import soundfile as sf
    x = signal(10 + channels, 9601, channels)
    reference, written = tmp_path / "reference.wav", tmp_path / "native.wav"
    sf.write(reference, x, 44100, subtype=subtype)
    before = identity.counts["wav_write:native"]
    identity.write_wav(written, x, 44100, subtype)
    assert identity.counts["wav_write:native"] == before + 1
    info = sf.info(written)
    assert (info.samplerate, info.channels, info.frames, info.subtype) == (44100, channels, 9601, subtype)
    assert identity.py_pcm_identity(written) == identity.py_pcm_identity(reference)
    data_of = lambda path: sf.read(path, dtype="int32" if subtype != "FLOAT" else "float32")[0].tobytes()
    assert data_of(written) == data_of(reference)


@needs_core
def test_wav_write_leaves_inexact_cases_to_libsndfile(native, tmp_path):
    import soundfile as sf
    before = identity.counts["wav_write:python"]
    identity.write_wav(tmp_path / "double.wav", np.array([0.1, 0.2]), 8000, "PCM_24")
    identity.write_wav(tmp_path / "x.flac", np.array([0.1, 0.2], np.float32), 8000, "PCM_24")
    identity.write_wav(tmp_path / "ulaw.wav", np.array([0.1, 0.2], np.float32), 8000, "ULAW")
    assert identity.counts["wav_write:python"] == before + 3
    assert sf.info(tmp_path / "ulaw.wav").subtype == "ULAW"
    assert sf.info(tmp_path / "x.flac").format == "FLAC"


@needs_core
def test_unreadable_and_other_formats_fall_back_with_python_errors(native, tmp_path):
    import soundfile as sf
    flac = tmp_path / "x.flac"
    sf.write(flac, signal(3, 1000, 2), 44100, subtype="PCM_24")
    assert identity.pcm_identity(flac) == identity.py_pcm_identity(flac)
    broken = tmp_path / "broken.wav"
    broken.write_bytes(b"RIFF\0\0\0\0WAVEjunk")
    for path in (broken, tmp_path / "missing.wav"):
        with pytest.raises(Exception) as native_error:
            identity.pcm_identity(path)
        with pytest.raises(Exception) as python_error:
            identity.py_pcm_identity(path)
        assert type(native_error.value) is type(python_error.value)
    nan = tmp_path / "nan.wav"
    sf.write(nan, np.array([0.0, np.nan], np.float32), 8000, subtype="FLOAT")
    with pytest.raises(ValueError, match="non-finite"):
        identity.pcm_identity(nan)
    with pytest.raises(ValueError, match="non-finite"):
        identity.pcm_identity(np.array([0.0, np.inf]), 8000)


@needs_core
def test_float64_and_mono_signals_have_the_python_identity(native):
    x = np.random.default_rng(5).normal(size=(5000, 2))
    assert identity.pcm_identity(x, 48000) == identity.py_pcm_identity(x, 48000)
    assert identity.pcm_identity(x[:, 0], 48000) == identity.py_pcm_identity(x[:, 0], 48000)
    assert identity.pcm_identity(np.asfortranarray(x), 48000) == identity.py_pcm_identity(x, 48000)
    with pytest.raises(ValueError, match="sample rate"):
        identity.pcm_identity(x)


@needs_core
def test_identity_modules_import_without_the_core(tmp_path):
    """With the switch off nothing imports mia_core: Core runs without it."""
    code = ("import sys, tools.identity as i, tools.pcm, tools.mia_sound as m; "
            "assert m.digest({'a': 1}); assert 'mia_core' not in sys.modules")
    environment = {**os.environ, identity.SWITCH: "off"}
    subprocess.run([sys.executable, "-c", code], cwd=STUDIO, env=environment, check=True)
