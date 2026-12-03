# SPDX-License-Identifier: GPL-3.0-or-later
"""Decoded PCM identity: the content address of audio, independent of its container.

Float WAVs written by libsndfile carry a timestamped PEAK chunk, so sample-identical files can differ in
bytes. Audio identity is therefore the SHA-256 of the decoded samples in one declared layout: 32-bit IEEE
float, little-endian, interleaved frames, channels in file order (0 = left, 1 = right), with the sample rate,
channel count and frame count stated beside the digest. Original and retained assets keep their exact file
checksums in their own registries; this identity is for derived audio.
"""
import hashlib

import numpy as np

FORMAT = "float32le-interleaved"


def identity(source, sample_rate=None):
    """Identity of a file path (decoded) or of an array shaped (frames, channels) at `sample_rate`."""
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
    return {"format": FORMAT, "channel_order": "file", "channels": int(frames.shape[1]),
            "sample_rate": rate, "frames": int(frames.shape[0]),
            "sha256": hashlib.sha256(frames.tobytes()).hexdigest()}


def same(a, b):
    """Sample identity: equal digest and equal declared layout."""
    keys = ("format", "channel_order", "channels", "sample_rate", "frames", "sha256")
    return all(a.get(k) == b.get(k) for k in keys)
