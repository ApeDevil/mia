# SPDX-License-Identifier: GPL-3.0-or-later
"""Per-channel measurements of native graph audio. Stereo evidence is never folded into mono silently: every
channel is measured on its own, and the combined mid signal is reported as such."""
import numpy as np


def _channel(signal):
    from .mia_sound import characterize
    signal = signal.astype(np.float64)
    peak = float(np.max(np.abs(signal))) if signal.size else 0.0
    rms = float(np.sqrt(np.mean(signal ** 2))) if signal.size else 0.0
    row = {"peak": peak, "rms": rms, "dc": float(signal.mean()) if signal.size else 0.0,
           "waveform": [[float(c.min()), float(c.max())] for c in np.array_split(signal, 128)],
           "state": "silent" if peak <= 1e-5 else "audio"}
    if row["state"] == "audio" and peak < .8:
        row["profile"] = characterize(signal)
    elif row["state"] == "audio":
        row["profile"] = None
        row["profile_unavailable"] = "the preview descriptors are defined below 0.8 peak"
    else:
        row["profile"] = None
    return row


def measure(pcm, rate):
    """Peak, RMS, DC, waveform and power profile per channel; for stereo also correlation, level difference and
    the mid/side energy relation."""
    pcm = np.asarray(pcm, dtype=np.float64)
    if not np.isfinite(pcm).all():
        raise ValueError("Non-finite audio cannot be measured")
    left, right = pcm[0], pcm[1] if pcm.shape[0] > 1 else pcm[0]
    identical = pcm.shape[0] == 1 or np.array_equal(left, right)
    result = {"channels": int(pcm.shape[0]), "frames": int(pcm.shape[1]), "sample_rate": rate,
              "layout": "mono" if identical else "stereo",
              "peak": float(np.max(np.abs(pcm))) if pcm.size else 0.0}
    result["state"] = "silent" if result["peak"] <= 1e-5 else "audio"
    if identical:
        result["mono"] = _channel(left)
        result["profile"] = result["mono"].get("profile")
        return result
    result["left"], result["right"] = _channel(left), _channel(right)
    energy_left, energy_right = float(np.sum(left ** 2)), float(np.sum(right ** 2))
    mid, side = (left + right) / 2, (left - right) / 2
    denominator = np.sqrt(energy_left * energy_right)
    result["stereo"] = {
        "correlation": float(np.sum(left * right) / denominator) if denominator > 0 else None,
        "level_difference_db": float(10 * np.log10(energy_left / energy_right)) if energy_left > 0 and energy_right > 0 else None,
        "side_to_mid_db": float(10 * np.log10(np.sum(side ** 2) / np.sum(mid ** 2))) if np.sum(mid ** 2) > 0 and np.sum(side ** 2) > 0 else None,
        "mono_sum_peak": float(np.max(np.abs(mid))),
        "mono_sum_loss_db": float(10 * np.log10(np.sum(mid ** 2) * 2 / (energy_left + energy_right)))
        if energy_left + energy_right > 0 and np.sum(mid ** 2) > 0 else None,
    }
    result["mid"] = _channel(mid)
    result["mid"]["note"] = "mean of left and right, reported separately from the channels"
    result["profile"] = None
    return result
