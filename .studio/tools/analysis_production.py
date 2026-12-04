# SPDX-License-Identifier: GPL-3.0-or-later
"""Production Intelligence (Mia 0.10, T3): measured evidence about one render of a Production.

The `production-mix` method reads what a render recorded and the audio it wrote, never a simulation:

- gain staging: each strip's measured output (sample peak, loudest 300 ms RMS, float overs) and its headroom;
- headroom: the mix after trim and the master stage, and the level change across the master inserts;
- signal balance: each channel's level relative to the mix, and its share of summed channel power;
- loudness and dynamics: integrated, momentary and short-term loudness, loudness range, PLR, PSR and crest factor;
- frequency distribution: the premaster's power in fixed bands and its spectral centroid;
- stereo relationships: left/right correlation and the side-to-mid power ratio;
- potential clipping: the five signal-integrity conditions of the premaster and the delivery;
- processor behavior: the inserts on each strip and the measured level change across the master inserts.

These are measurements, not judgments. No value is a mix-quality score, and none says what the music needs.
"""
import math
from typing import Literal

import numpy as np
from pydantic import Field

from .analysis import Method, Outcome, Parameters, register
from .analysis_acoustic import bound, project_and_record, render_dependency

BANDS = ((20, 60, "sub"), (60, 250, "low"), (250, 500, "low-mid"), (500, 2000, "mid"),
         (2000, 4000, "upper-mid"), (4000, 6000, "presence"), (6000, 20000, "air"))
NONLINEAR = {"compressor", "limiter", "legacy.compressor"}


class ProductionParameters(Parameters):
    run: str | None = Field(default=None, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$",
                            description="Render job; the project's current render when omitted")
    spectrum: Literal["include", "skip"] = "include"
    maximum_seconds: float = Field(default=1200, gt=0, le=7200, description="Longest render whose audio is read")


def _db(value):
    return None if value is None or value <= 0 else round(10 * math.log10(value), 2)


def _peak(meter):
    values = [v for v in (meter or {}).get("peak_dbfs") or [] if v is not None]
    return max(values) if values else None


def _hold(meter):
    values = [v for v in (meter or {}).get("max_rms_300ms_dbfs") or [] if v is not None]
    return max(values) if values else None


def _mean_power(meter):
    values = [10 ** (v / 10) for v in (meter or {}).get("rms_dbfs") or [] if v is not None]
    return sum(values) / len((meter or {}).get("rms_dbfs") or [1]) if values else 0.0


def _strips(production, meters):
    """Gain staging rows for every strip the render metered, in signal order."""
    from . import production as productions
    rows = []
    inserts = {}
    for channel in production.channels:
        inserts["channel:" + channel.track] = channel.inserts
    for bus in production.buses:
        inserts["bus:" + bus.id] = bus.inserts
    for name, meter in meters.items():
        kind = name.split(":", 1)[0]
        role = {"channel": "channel", "mix": "mix after trim", "master": "master after inserts"}.get(kind)
        if kind == "bus":
            bus = next((b for b in production.buses if b.id == name[4:]), None)
            role = f"{bus.kind} bus" if bus else "bus"
        peak = _peak(meter)
        rows.append({"strip": name, "role": role, "peak_dbfs": peak, "max_rms_300ms_dbfs": _hold(meter),
                     "headroom_db": None if peak is None else round(-peak, 2),
                     "crest_db": None if peak is None or _hold(meter) is None else round(peak - _hold(meter), 2),
                     "over_full_scale": bool(meter.get("over_full_scale")), "silent": bool(meter.get("silent")),
                     "inserts": [{"id": i.id, "processor": i.processor, "bypass": i.bypass,
                                  "nonlinear": i.processor in NONLINEAR} for i in inserts.get(name, ())]})
        if name == "master":
            rows[-1]["inserts"] = [{"id": i.id, "processor": i.processor, "bypass": i.bypass, "nonlinear": i.processor in NONLINEAR}
                                   for i in production.master.inserts]
    del productions
    return rows


def _balance(meters):
    """Channel level relative to the mix (loudest 300 ms), and share of summed channel power (program mean)."""
    mix = _hold(meters.get("mix"))
    channels = {name[8:]: meter for name, meter in meters.items() if name.startswith("channel:")}
    total = sum(_mean_power(m) for m in channels.values())
    rows = []
    for track, meter in channels.items():
        hold = _hold(meter)
        rows.append({"channel": track, "max_rms_300ms_dbfs": hold,
                     "relative_to_mix_db": None if hold is None or mix is None else round(hold - mix, 2),
                     "power_share": None if not total else round(_mean_power(meter) / total, 4)})
    return rows


def _spectrum(x, rate):
    from scipy.signal import welch
    mono = x.mean(axis=0) if x.ndim == 2 else x
    if mono.size < 4096 or not np.any(mono):
        return {"status": "silent or too short"}
    freqs, power = welch(mono.astype(np.float64), fs=rate, nperseg=8192)
    total = float(power[(freqs >= 20) & (freqs <= 20000)].sum())
    bands = []
    for low, high, name in BANDS:
        share = float(power[(freqs >= low) & (freqs < high)].sum()) / total if total else 0.0
        bands.append({"band": name, "low_hz": low, "high_hz": high, "power_share": round(share, 4),
                      "relative_db": _db(share)})
    centroid = float((freqs * power).sum() / power.sum()) if power.sum() else None
    return {"bands": bands, "centroid_hz": None if centroid is None else round(centroid, 1),
            "method": "Welch power spectral density of the mono sum, 8192-point segments"}


def _stereo(x):
    if x.ndim != 2 or x.shape[0] < 2:
        return {"side_to_mid_db": None}
    mid, side = (x[0] + x[1]) / 2, (x[0] - x[1]) / 2
    m, s = float(np.mean(np.square(mid, dtype=np.float64))), float(np.mean(np.square(side, dtype=np.float64)))
    return {"side_to_mid_db": None if m <= 0 or s <= 0 else round(10 * math.log10(s / m), 2)}


def compute(view, rows, parameters):
    from . import mia_review, studio
    project, record = project_and_record(view, parameters.run)
    if not record:
        return Outcome("unavailable", None, [], "No finished render; render this revision first")
    if not bound(view, record):
        return Outcome("unavailable", None, [], "The render was made from a different composition revision; render this revision")
    if not record.get("meters") or not record.get("master_measurement"):
        return Outcome("unavailable", None, [], "This render predates Production meters and master measurement; render again")
    chosen, _ = studio.analysis_production(project, record)
    meters = record["meters"]["strips"]
    measured = record["master_measurement"]
    premaster, delivery = measured["premaster"], measured["delivery"]
    strips = _strips(chosen, meters)
    mix, master = _peak(meters.get("mix")), _peak(meters.get("master"))
    result = {
        "render": {"run": parameters.run, "source_revision": view["source"]["revision"], "duration": record.get("duration"),
                   "sample_rate": record.get("sample_rate")},
        "production": {"id": (record.get("production") or {}).get("id"), "name": chosen.name,
                       "headroom_mode": chosen.master.headroom, "trim_db": chosen.master.trim_db,
                       "loudness": chosen.master.loudness.model_dump(mode="json")},
        "gain_staging": strips,
        "headroom": {"mix_peak_dbfs": mix, "master_peak_dbfs": master,
                     "mix_headroom_db": None if mix is None else round(-mix, 2),
                     "premaster_true_peak_dbtp": premaster.get("true_peak_dbtp"),
                     "delivery_true_peak_dbtp": delivery.get("true_peak_dbtp"),
                     "float_overs": [s["strip"] for s in strips if s["over_full_scale"]]},
        "processors": {"master_inserts_peak_change_db": None if mix is None or master is None else round(master - mix, 2),
                       "master_inserts_rms_change_db": None if _hold(meters.get("mix")) is None or _hold(meters.get("master")) is None
                       else round(_hold(meters["master"]) - _hold(meters["mix"]), 2),
                       "nonlinear_inserts": [f"{s['strip']}:{i['id']}" for s in strips for i in s["inserts"] if i["nonlinear"] and not i["bypass"]]},
        "balance": _balance(meters),
        "loudness": {stage: {k: values.get(k) for k in ("integrated_lufs", "momentary_max_lufs", "short_term_max_lufs",
                                                       "loudness_range_lu", "true_peak_dbtp", "sample_peak_dbfs",
                                                       "peak_to_loudness_ratio_db", "peak_to_short_term_ratio_db")}
                     for stage, values in (("premaster", premaster), ("delivery", delivery))},
        "stereo": {"correlation": premaster.get("correlation"), "dc_offset": premaster.get("dc_offset")},
        "clipping": {"premaster": premaster.get("integrity"), "delivery": delivery.get("integrity")},
        "feasibility": measured.get("feasibility"), "compliance": measured.get("compliance"),
    }
    assumptions = ["Strip values are the render's own meters; balance power shares ignore correlation between channels"]
    if parameters.spectrum == "include":
        if (record.get("duration") or 0) > parameters.maximum_seconds:
            result["spectrum"] = {"status": f"skipped: render longer than maximum_seconds {parameters.maximum_seconds}"}
        else:
            try:
                import soundfile as sf
                file = mia_review.archived_audio(project, parameters.run, "Mixes", "premaster.wav", record=record)
                x, rate = sf.read(file, dtype="float32", always_2d=True)
                result["spectrum"] = _spectrum(x.T, rate)
                result["stereo"].update(_stereo(x.T))
            except (OSError, ValueError) as error:
                result["spectrum"] = {"status": f"unavailable: {error}"}
    return Outcome("ok", result, assumptions)


def production_dependency(view, parameters):
    return render_dependency(view, parameters)


register(Method(
    id="production-mix", version=1, category="measured", level="acoustic",
    purpose="Measure gain staging, headroom, balance, loudness, dynamics, spectrum, stereo, clipping and processor level "
            "change of one render of a Production.",
    facets=("track_context",), compute=compute, parameters=ProductionParameters, extra=production_dependency,
    applicability="Needs a render of exactly this revision made by Mia 0.10 or later (with strip meters and master measurement).",
    score={"name": "dBFS, dB, LUFS, LU and ratios", "probability": False,
           "meaning": "Measurements of one render; none is a quality score or a statement of what the mix should be",
           "comparable": "Across renders of the same project measured by the same method version"}))
