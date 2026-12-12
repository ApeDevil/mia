# SPDX-License-Identifier: GPL-3.0-or-later
"""Decoded PCM identity: the content address of audio, independent of its container.

Float WAVs written by libsndfile carry a timestamped PEAK chunk, so sample-identical files can differ in
bytes. Audio identity is therefore the SHA-256 of the decoded samples in one declared layout: 32-bit IEEE
float, little-endian, interleaved frames, channels in file order (0 = left, 1 = right), with the sample rate,
channel count and frame count stated beside the digest. Original and retained assets keep their exact file
checksums in their own registries; this identity is for derived audio.
"""

FORMAT = "float32le-interleaved"


def identity(source, sample_rate=None):
    """Identity of a file path (decoded) or of an array shaped (frames, channels) at `sample_rate`.
    Native or Python behind MIA_NATIVE_IDENTITY (tools/identity.py); both give the same digest."""
    from . import identity as primitives
    return primitives.pcm_identity(source, sample_rate)


def same(a, b):
    """Sample identity: equal digest and equal declared layout."""
    keys = ("format", "channel_order", "channels", "sample_rate", "frames", "sha256")
    return all(a.get(k) == b.get(k) for k in keys)
