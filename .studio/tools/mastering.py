# SPDX-License-Identifier: GPL-3.0-or-later
"""Master measurement, signal integrity and target feasibility (Mia 0.10, T2).

Loudness follows ITU-R BS.1770-4 (K-weighting, 400 ms gated blocks) and EBU Tech 3341/3342 (momentary 400 ms,
short-term 3 s, loudness range). True peak is measured on a 4x oversampled signal (BS.1770-4 Annex 2). All
values are measurements of the given PCM; none of them is a quality score, and no target here is an artistic
requirement.

Signal integrity separates five conditions that are often conflated:

* ``float_over_full_scale``: a floating-point signal above 0 dBFS. It is *not* clipped: float carries it intact.
* ``insufficient_headroom``: the true peak exceeds the declared ceiling (or 0 dBTP when none is declared).
* ``clipped_samples``: runs of consecutive samples held at the signal's extreme value, the trace of actual
  clipping that already happened upstream (fixed-point full scale, or a flat-topped float signal).
* ``delivery_clipping``: samples a fixed-point delivery would clip because the signal exceeds its full scale.
* ``true_peak_violation``: the inter-sample peak of the delivery exceeds the declared ceiling.
"""
import math

import numpy as np

ABSOLUTE_GATE = -70.0
RELATIVE_GATE = -10.0
LRA_RELATIVE_GATE = -20.0
CLIP_RUN = 3          # consecutive samples at the extreme value that count as a clipped run
PCM24_FULL_SCALE = (2 ** 23 - 1) / 2 ** 23


def _k_weighting(rate):
    """BS.1770-4 K-weighting as two biquads, derived for any sample rate (identical to the published 48 kHz values)."""
    # Stage 1: high shelf
    f0, gain_db, q = 1681.974450955533, 3.999843853973347, 0.7071752369554196
    k = math.tan(math.pi * f0 / rate)
    vh = 10 ** (gain_db / 20)
    vb = vh ** 0.4996667741545416
    a0 = 1 + k / q + k * k
    shelf_b = [(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0]
    shelf_a = [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0]
    # Stage 2: RLB high pass
    f0, q = 38.13547087602444, 0.5003270373238773
    k = math.tan(math.pi * f0 / rate)
    a0 = 1 + k / q + k * k
    high_b = [1, -2, 1]
    high_a = [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0]
    return (shelf_b, shelf_a), (high_b, high_a)


def _weighted(x, rate):
    (b1, a1), (b2, a2) = _k_weighting(rate)
    from scipy import signal as sps   # imported when measuring: strip meters and reused measurements need no SciPy
    return sps.lfilter(b2, a2, sps.lfilter(b1, a1, x, axis=-1), axis=-1)


def _block_power(weighted, rate, seconds, step=0.1):
    """Mean square per block (summed over channels with unit weights for L and R)."""
    size, hop = int(round(seconds * rate)), int(round(step * rate))
    frames = weighted.shape[-1]
    if frames < size:
        return np.array([])
    squared = np.cumsum(np.concatenate([np.zeros((weighted.shape[0], 1)), weighted ** 2], axis=1), axis=1)
    starts = np.arange(0, frames - size + 1, hop)
    return ((squared[:, starts + size] - squared[:, starts]) / size).sum(axis=0)


def _lufs(power):
    with np.errstate(divide="ignore"):
        return -0.691 + 10 * np.log10(power)


def _finite(value):
    return None if value is None or not np.isfinite(value) else round(float(value), 3)


def loudness(x, rate):
    """Integrated (gated), maximum momentary and short-term loudness and loudness range of (channels, frames)."""
    x = np.asarray(x, dtype=np.float64)
    weighted = _weighted(x, rate)
    momentary = _block_power(weighted, rate, 0.4)
    short = _block_power(weighted, rate, 3.0)
    integrated = None
    if momentary.size:
        gated = momentary[_lufs(momentary) > ABSOLUTE_GATE]
        if gated.size:
            relative = _lufs(gated.mean()) + RELATIVE_GATE
            final = gated[_lufs(gated) > relative]
            integrated = _lufs(final.mean()) if final.size else None
    lra = None
    if short.size:
        levels = _lufs(short)
        levels = levels[levels > ABSOLUTE_GATE]
        if levels.size:
            relative = _lufs((10 ** ((levels + 0.691) / 10)).mean()) + LRA_RELATIVE_GATE
            levels = levels[levels > relative]
            if levels.size:
                lra = float(np.percentile(levels, 95) - np.percentile(levels, 10))
    return {"integrated_lufs": _finite(integrated),
            "momentary_max_lufs": _finite(_lufs(momentary).max()) if momentary.size else None,
            "short_term_max_lufs": _finite(_lufs(short).max()) if short.size else None,
            "loudness_range_lu": _finite(lra)}


TRUE_PEAK_BLOCK = 1 << 16    # input frames oversampled at a time
TRUE_PEAK_MARGIN = 64        # input frames of context on each side; the 4x filter reaches about 10


def true_peak(x):
    """Maximum absolute value of the 4x oversampled signal, in dBTP (BS.1770-4 Annex 2).

    The signal is oversampled in blocks with TRUE_PEAK_MARGIN frames of context on each side and only each block's
    own output is kept, so every oversampled value equals the whole-signal computation (`true_peak_whole`, the
    test oracle) while memory stays bounded instead of four float64 copies of the program (#84)."""
    x = np.asarray(x)
    if not x.size:
        return None
    if x.ndim == 1:
        x = x[None, :]
    from scipy import signal as sps
    peak = float(np.max(np.abs(x)))
    frames = x.shape[-1]
    for start in range(0, frames, TRUE_PEAK_BLOCK):
        end = min(frames, start + TRUE_PEAK_BLOCK)
        lo, hi = max(0, start - TRUE_PEAK_MARGIN), min(frames, end + TRUE_PEAK_MARGIN)
        up = sps.resample_poly(np.asarray(x[:, lo:hi], dtype=np.float64), 4, 1, axis=-1, window=("kaiser", 8.0))
        peak = max(peak, float(np.max(np.abs(up[:, 4 * (start - lo):4 * (end - lo)]))))
    return _finite(20 * math.log10(peak)) if peak > 0 else None


def true_peak_whole(x):
    """The whole-signal form of `true_peak` (one oversampled copy of the program): the oracle of its parity test."""
    x = np.asarray(x, dtype=np.float64)
    if not x.size:
        return None
    from scipy import signal as sps
    up = sps.resample_poly(x, 4, 1, axis=-1, window=("kaiser", 8.0))
    peak = max(float(np.max(np.abs(up))), float(np.max(np.abs(x))))
    return _finite(20 * math.log10(peak)) if peak > 0 else None


def _runs(x, level):
    """Count samples in runs of >= CLIP_RUN consecutive samples at +-level (per channel)."""
    total = 0
    for channel in np.atleast_2d(x):
        at = np.abs(channel) >= level
        if not at.any():
            continue
        edges = np.diff(np.concatenate([[0], at.astype(np.int8), [0]]))
        starts, ends = np.flatnonzero(edges == 1), np.flatnonzero(edges == -1)
        lengths = ends - starts
        total += int(lengths[lengths >= CLIP_RUN].sum())
    return total


def correlation(x, rate):
    """Pearson correlation of left and right overall and over 400 ms windows (None for mono or silence)."""
    x = np.asarray(x, dtype=np.float64)
    if x.shape[0] < 2:
        return {"overall": None, "minimum_400ms": None, "negative_fraction": None}
    left, right = x[0], x[1]

    def pearson(a, b):
        a, b = a - a.mean(), b - b.mean()
        denominator = math.sqrt(float((a * a).sum() * (b * b).sum()))
        return float((a * b).sum() / denominator) if denominator > 1e-20 else None
    size = int(0.4 * rate)
    windows = [pearson(left[i:i + size], right[i:i + size]) for i in range(0, len(left) - size + 1, size)]
    windows = [w for w in windows if w is not None]
    return {"overall": _finite(pearson(left, right)),
            "minimum_400ms": _finite(min(windows)) if windows else None,
            "negative_fraction": _finite(sum(w < 0 for w in windows) / len(windows)) if windows else None}


def measure(x, rate, *, ceiling_dbtp=None, fixed_point=False):
    """Every master measurement of (channels, frames) PCM. `fixed_point` marks decoded integer PCM."""
    x = np.asarray(x, dtype=np.float32)
    if x.ndim == 1:
        x = x[None, :]
    level = loudness(x, rate)
    tp = true_peak(x)
    sample_peak = float(np.max(np.abs(x))) if x.size else 0.0
    sample_peak_db = _finite(20 * math.log10(sample_peak)) if sample_peak > 0 else None
    extreme = sample_peak if sample_peak > 0 else 1.0
    clip_level = PCM24_FULL_SCALE if fixed_point else extreme
    clipped = _runs(x, clip_level - 1e-7) if (fixed_point or sample_peak >= 0.5) else 0
    overs = int(np.count_nonzero(np.abs(x) > 1.0))
    ceiling = 0.0 if ceiling_dbtp is None else ceiling_dbtp
    integrity = {
        "float_over_full_scale": {"samples": 0 if fixed_point else overs, "present": (not fixed_point) and overs > 0,
                                  "meaning": "floating-point samples above 0 dBFS; intact in float, not clipped"},
        "insufficient_headroom": {"present": tp is not None and tp > ceiling, "ceiling_dbtp": ceiling,
                                  "headroom_db": _finite(ceiling - tp) if tp is not None else None},
        "clipped_samples": {"samples": clipped, "present": clipped > 0, "run_length": CLIP_RUN,
                            "meaning": "consecutive samples held at the signal's extreme: clipping that already happened"},
        "delivery_clipping": {"samples": overs if not fixed_point else 0, "present": (not fixed_point) and overs > 0,
                              "meaning": "samples a fixed-point delivery of this signal would clip"},
        "true_peak_violation": {"present": ceiling_dbtp is not None and tp is not None and tp > ceiling_dbtp,
                                "ceiling_dbtp": ceiling_dbtp},
    }
    dc = [float(c.mean()) for c in x]
    return {**level, "true_peak_dbtp": tp, "sample_peak_dbfs": sample_peak_db,
            "peak_to_loudness_ratio_db": _finite(tp - level["integrated_lufs"]) if tp is not None and level["integrated_lufs"] is not None else None,
            "peak_to_short_term_ratio_db": _finite(tp - level["short_term_max_lufs"]) if tp is not None and level["short_term_max_lufs"] is not None else None,
            "correlation": correlation(x, rate), "dc_offset": [_finite(v) for v in dc], "integrity": integrity,
            "channels": int(x.shape[0]), "frames": int(x.shape[1]), "sample_rate": int(rate),
            "method": "ITU-R BS.1770-4 / EBU Tech 3341-3342; 4x oversampled true peak"}


def meter(x, rate):
    """Strip meter of a rendered signal: per-channel sample peak and RMS over the program, the loudest 300 ms RMS
    (12 hops of 25 ms, a console-style hold value) and whether the float signal exceeds full scale. Measured from
    the rendered samples, not simulated."""
    x = np.asarray(x, dtype=np.float32)
    if x.ndim == 1:
        x = x[None, :]
    db = lambda v: None if v <= 0 else round(10 * math.log10(v), 2)
    hop = max(1, int(.025 * rate))
    frames = x.shape[1] // hop * hop
    peaks, means, holds = [], [], []
    for row in x:
        peak = float(np.max(np.abs(row))) if row.size else 0.0
        peaks.append(None if peak <= 0 else round(20 * math.log10(peak), 2))
        squares = np.square(row, dtype=np.float64) if row.size else np.zeros(1)
        means.append(db(float(squares.mean())))
        if frames >= 12 * hop:
            blocks = squares[:frames].reshape(-1, hop).mean(axis=1)
            total = np.concatenate([[0.0], np.cumsum(blocks)])
            holds.append(db(float(((total[12:] - total[:-12]) / 12).max())))
        else:
            holds.append(means[-1])
    return {"peak_dbfs": peaks, "rms_dbfs": means, "max_rms_300ms_dbfs": holds,
            "over_full_scale": any(v is not None and v > 0 for v in peaks), "silent": all(v is None for v in peaks)}


def feasibility(measured, loudness):
    """Whether a declared loudness target and true-peak ceiling can both be met by static gain alone.

    Static gain moves integrated loudness and true peak together, so the peak-to-loudness ratio is fixed: a
    target T with ceiling C is reachable by gain only when PLR <= C - T. Otherwise reaching both needs dynamic
    processing, which Mia never adds silently; the report says so instead."""
    integrated, tp = measured.get("integrated_lufs"), measured.get("true_peak_dbtp")
    target, ceiling = loudness["target_lufs"], loudness["max_true_peak"]
    if integrated is None or tp is None:
        return {"status": "unmeasurable", "reason": "the signal is silent or too short to measure"}
    required = target - integrated
    allowed = ceiling - tp
    plr, budget = tp - integrated, ceiling - target
    result = {"required_gain_db": round(required, 3), "max_gain_db_for_ceiling": round(allowed, 3),
              "peak_to_loudness_ratio_db": round(plr, 3), "ratio_budget_db": round(budget, 3)}
    if required <= allowed + 1e-9:
        return {"status": "feasible", **result}
    return {"status": "infeasible-without-dynamics", **result, "shortfall_lu": round(required - allowed, 3),
            "options": ["lower the loudness target", "raise the true-peak ceiling",
                        "add explicit dynamic processing (compressor or limiter) to the master and render again"]}


def compliance(measured, loudness, *, tolerance_lu=0.5):
    """Measured delivery against declared targets (technical facts, not artistic judgment)."""
    rows = []
    if loudness.get("mode") in {"gain", "legacy-loudnorm", "loudnorm-dynamic"}:
        integrated = measured.get("integrated_lufs")
        rows.append({"target": "integrated_lufs", "declared": loudness["target_lufs"], "measured": integrated,
                     "tolerance": tolerance_lu,
                     "met": integrated is not None and abs(integrated - loudness["target_lufs"]) <= tolerance_lu})
    tp = measured.get("true_peak_dbtp")
    rows.append({"target": "true_peak_dbtp", "declared": loudness["max_true_peak"], "measured": tp,
                 "met": tp is not None and tp <= loudness["max_true_peak"] + 1e-6})
    return {"rows": rows, "met": all(r["met"] for r in rows)}


# Reference configurations: documented starting points, never requirements. Each is a complete loudness stage.
REFERENCES = [
    {"id": "preserve", "name": "Preserve dynamics", "loudness": {"mode": "none", "target_lufs": -16, "max_true_peak": -1, "peak_policy": "limit-gain"},
     "note": "Deliver the master unchanged; measurements are reported only."},
    {"id": "streaming-reference", "name": "Streaming reference (-14 LUFS, -1 dBTP, gain only)",
     "loudness": {"mode": "gain", "target_lufs": -14, "max_true_peak": -1, "peak_policy": "limit-gain"},
     "note": "A common playback normalization level. Reaching it with gain alone needs PLR <= 13 dB."},
    {"id": "dynamic-reference", "name": "Dynamic reference (-16 LUFS, -1 dBTP, gain only)",
     "loudness": {"mode": "gain", "target_lufs": -16, "max_true_peak": -1, "peak_policy": "limit-gain"},
     "note": "More headroom for wide-dynamic material."},
    {"id": "broadcast-r128", "name": "Broadcast EBU R 128 (-23 LUFS, -1 dBTP, gain only)",
     "loudness": {"mode": "gain", "target_lufs": -23, "max_true_peak": -1, "peak_policy": "refuse"},
     "note": "Programme loudness for broadcast exchange; refuses instead of falling short."},
]


def references():
    return {"references": REFERENCES,
            "note": "Starting points for technical delivery. No loudness target is an artistic requirement; choosing one "
                    "with gain only never adds dynamics processing."}


def report(project_id, run=None):
    """The master measurement recorded by a render (`render.json`), with whether that render is current."""
    from . import mia_review, paths, studio
    project = studio.load(project_id)
    run = mia_review.default_run(project, run)
    record = mia_review.manifest(project, run)
    if not record:
        return {"project_id": project_id, "run": run, "current": False, "available": False, "reason": "No render"}
    source = studio.read_project(paths.locate(project_id).read_bytes())
    current, _ = mia_review.render_dependency_current(record, source)
    measured = record.get("master_measurement")
    base = {"project_id": project_id, "run": run, "production": (record.get("production") or {}).get("id"),
            "current": bool(current)}
    if not measured:
        return {**base, "available": False, "reason": "This render predates master measurement; render again"}
    return {**base, "available": True, **measured}
