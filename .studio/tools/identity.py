# SPDX-License-Identifier: GPL-3.0-or-later
"""Byte-exact identity primitives, native (Rust, `mia_core`) or Python (docs/architecture/rust-core.md).

Every content identity in Mia is built from these: canonical JSON and its SHA-256 digest, plain SHA-256,
decoded PCM identity, and the WAV files Mia reads and writes. The Rust core reproduces the Python results
byte for byte; the Python implementations here stay as the oracle (tests/test_native_identity.py).

The switch is the environment variable MIA_NATIVE_IDENTITY:
- `auto` (default): native when the image carries `mia_core`, otherwise Python;
- `on`: native, and an error if `mia_core` is missing;
- `off`: Python only.

Inputs the native core does not reproduce exactly (non-str dict keys, objects that need `default`, str with
lone surrogates, integers beyond 128 bits, non-finite floats, WAV formats other than PCM/float RIFF, float64
signals written as integer PCM) raise `mia_core.Unsupported`, and the Python implementation handles them, including
its own errors. `counts` records which side served each call.
"""
import hashlib
import json
import os
from collections import Counter

import numpy as np

SWITCH = "MIA_NATIVE_IDENTITY"
PCM_FORMAT = "float32le-interleaved"
counts = Counter()
_core = None


def mode():
    value = os.environ.get(SWITCH, "auto").strip().lower() or "auto"
    if value not in ("auto", "on", "off"):
        raise ValueError(f"{SWITCH} must be auto, on or off, not {value!r}")
    return value


def native():
    """The `mia_core` module when the switch selects it, otherwise None."""
    global _core
    selected = mode()
    if selected == "off":
        return None
    if _core is None:
        try:
            import mia_core
        except ImportError:
            if selected == "on":
                raise RuntimeError(f"{SWITCH}=on but the native core (mia_core) is not installed") from None
            return None
        _core = mia_core
    return _core


def _served(name, side):
    counts[f"{name}:{side}"] += 1


# --- Python oracles -------------------------------------------------------------------------------------------

def py_canonical(value, *, allow_nan=False, default=None):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=allow_nan, default=default).encode()


def py_pcm_identity(source, sample_rate=None):
    if isinstance(source, np.ndarray):
        if sample_rate is None:
            raise ValueError("An in-memory signal needs its sample rate")
        data = source if source.ndim == 2 else source[:, None]
        rate = int(sample_rate)
    else:
        import soundfile as sf
        data, rate = sf.read(source, dtype="float32", always_2d=True)
    frames = np.ascontiguousarray(data, dtype="<f4")
    if not np.isfinite(frames).all():
        raise ValueError("Audio contains non-finite samples")
    return {"format": PCM_FORMAT, "channel_order": "file", "channels": int(frames.shape[1]),
            "sample_rate": rate, "frames": int(frames.shape[0]),
            "sha256": hashlib.sha256(frames.tobytes()).hexdigest()}


def py_read_wav(path):
    import soundfile as sf
    return sf.read(path, dtype="float32", always_2d=True)


def py_write_wav(path, signal, sample_rate, subtype):
    import soundfile as sf
    sf.write(path, signal, sample_rate, subtype=subtype)


# --- Dispatch -------------------------------------------------------------------------------------------------

def canonical(value, *, allow_nan=False, default=None):
    """json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=allow_nan, default=default).encode()
    (`default` is only consulted for objects JSON cannot represent, which the native core leaves to Python)."""
    core = native()
    if core is not None:
        try:
            result = core.canonical_json(value, allow_nan)
            _served("canonical", "native")
            return result
        except core.Unsupported:
            pass
    _served("canonical", "python")
    return py_canonical(value, allow_nan=allow_nan, default=default)


def digest(value, *, allow_nan=False, default=None):
    """SHA-256 (hex) of canonical(value)."""
    core = native()
    if core is not None:
        try:
            result = core.canonical_digest(value, allow_nan)
            _served("digest", "native")
            return result
        except core.Unsupported:
            pass
    _served("digest", "python")
    return hashlib.sha256(py_canonical(value, allow_nan=allow_nan, default=default)).hexdigest()


def sha256(data):
    """SHA-256 (hex) of a bytes-like object."""
    core = native()
    if core is not None:
        _served("sha256", "native")
        return core.sha256(data)
    _served("sha256", "python")
    return hashlib.sha256(data).hexdigest()


def _frames(signal):
    data = signal if signal.ndim == 2 else signal[:, None]
    return np.ascontiguousarray(data, dtype="<f4")


def pcm_identity(source, sample_rate=None):
    """Identity of a file path (decoded) or of an array shaped (frames, channels) at `sample_rate`."""
    core = native()
    if core is not None:
        if isinstance(source, np.ndarray):
            if sample_rate is None:
                raise ValueError("An in-memory signal needs its sample rate")
            frames = _frames(source)
            count, checksum = core.pcm_identity(memoryview(frames).cast("B"), frames.shape[1], int(sample_rate))
            _served("pcm", "native")
            return {"format": PCM_FORMAT, "channel_order": "file", "channels": int(frames.shape[1]),
                    "sample_rate": int(sample_rate), "frames": count, "sha256": checksum}
        if str(source).lower().endswith(".wav"):
            try:
                channels, rate, count, checksum = core.wav_pcm_identity(os.fspath(source))
                _served("pcm", "native")
                return {"format": PCM_FORMAT, "channel_order": "file", "channels": channels,
                        "sample_rate": rate, "frames": count, "sha256": checksum}
            except (core.Unsupported, OSError):
                pass
    _served("pcm", "python")
    return py_pcm_identity(source, sample_rate)


def read_wav(path):
    """(float32 array shaped (frames, channels), sample rate), as sf.read(path, dtype="float32", always_2d=True)."""
    core = native()
    if core is not None and str(path).lower().endswith(".wav"):
        try:
            data, channels, rate = core.wav_read(os.fspath(path))
            _served("wav_read", "native")
            return np.frombuffer(data, dtype="<f4").reshape(-1, channels), rate
        except (core.Unsupported, OSError):
            pass
    _served("wav_read", "python")
    return py_read_wav(path)


def write_wav(path, signal, sample_rate, subtype):
    """sf.write(path, signal, sample_rate, subtype=subtype) for a WAV path; `signal` is (frames[, channels]).
    Only float32 signals are written natively: libsndfile converts float64 to integer samples in double
    precision, which the native writer does not reproduce."""
    core = native()
    signal = np.asarray(signal)
    if core is not None and str(path).lower().endswith(".wav") and signal.dtype == np.float32:
        frames = _frames(signal)
        try:
            core.wav_write(os.fspath(path), memoryview(frames).cast("B"), frames.shape[1], int(sample_rate), subtype)
            _served("wav_write", "native")
            return
        except core.Unsupported:
            pass
    _served("wav_write", "python")
    py_write_wav(path, signal, sample_rate, subtype)
