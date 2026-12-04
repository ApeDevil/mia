# SPDX-License-Identifier: GPL-3.0-or-later
"""Production Proposals (Mia 0.10, T3): bounded, evidence-cited changes to a named Production.

A Production Proposal uses the existing Proposal architecture (proposals.py): an inert record bound to the exact
source revision, alternatives as exact composition batches (one `production_edit`) with predicted diff and
digest, detached audio previews, explicit attested decisions, at-most-once application and undo through the
composition history. Each proposal cites the `production-mix` Observation it was computed from: the current
render of exactly that Production at exactly this revision. Without such a render nothing is proposed.

Every alternative states what it is expected to change in a new render, as measurements with tolerances, and
`verify` compares a later render with those expectations. Only consequences that follow from the signal path are
promised: a fader or trim scales a signal exactly, static loudness gain moves integrated loudness and true peak
together. Where a nonlinear processor sits downstream the level it then produces is not predicted, and the
proposal says so.

The rules are technical, not artistic. Mia makes no claim that an alternative sounds better or suits the music;
measured evidence may inform a decision but never replaces it.
"""
import math
import statistics

from . import proposals
from .mia_sound import digest

GENERATOR = {"id": "production-gain", "version": 1}
NOT_BETTER = ("Technical alternatives computed from measurements of one render. Mia makes no claim that any "
              "alternative sounds better or suits the music; listening and the decision stay with the artist.")
NONLINEAR = {"compressor", "limiter", "legacy.compressor"}
KINDS = {
    "master-trim": "Set the master trim so the mix (after trim) peaks at the requested sample peak.",
    "gain-staging": "Lower every channel fader (and pre-fader send) by the same amount so no channel output peaks above "
                    "the requested level, and raise the master trim by that amount, so the mix level is kept where the "
                    "signal path is linear.",
    "loudness-target": "Normalize the delivery to a loudness target with static gain only and refuse at the true-peak "
                       "ceiling; offered only when gain alone can reach both.",
    "balance-reference": "A reference balance: every channel's loudest 300 ms at the same level (the median of the "
                         "channels). A starting point for listening, not a recommendation.",
}


def kinds():
    return {"generator": GENERATOR, "kinds": KINDS, "rationale": NOT_BETTER}


def _peak(meter):
    values = [v for v in (meter or {}).get("peak_dbfs") or [] if v is not None]
    return max(values) if values else None


def _hold(meter):
    values = [v for v in (meter or {}).get("max_rms_300ms_dbfs") or [] if v is not None]
    return max(values) if values else None


def _channels(production, project):
    """Every channel explicitly, in summation order: defaulted Tracks get their version-1 default entry, which
    renders identically, so a changed fader can be written."""
    from . import production as productions, studio
    tracks = studio.load(project.id).tracks
    return [productions.channel_for(production, t).model_dump(mode="json") for t in productions.summation_order(production, tracks)]


def _lanes(production):
    from .automation import index
    return index(production)


def _bound_render(project_id, revision, production_id, render=None):
    """The production-mix Observation of a render (the current one by default) of exactly this Production at this revision."""
    from .analysis import run
    observed = run(project_id, "production-mix", revision=revision,
                   parameters={"spectrum": "skip", **({"run": render} if render else {})})
    observation = observed["observation"]
    if observation["status"] != "ok":
        raise ValueError(f"No measured render to propose from: {observation.get('reason')}")
    rendered = observation["result"]["production"]["id"]
    if rendered != production_id:
        raise ValueError(f"The current render is of Production {rendered}; render {production_id} first")
    from . import mia_review, studio
    record = mia_review.manifest(studio.load(project_id), render)
    return observation, record


def _expect(measure, strip, value, tolerance, note=None):
    row = {"measure": measure, "strip": strip, "value": round(value, 3), "tolerance": tolerance}
    return {**row, "note": note} if note else row


def _master_trim(production, record, parameters):
    master = production.master
    if master.headroom != "none":
        return None, "The master uses Legacy peak headroom; set an explicit trim first"
    if ("master", None, None, None, None, "trim_db") in _lanes(production):
        return None, "The master trim is automated; the lane replaces the static trim"
    peak = _peak(record["meters"]["strips"].get("mix"))
    if peak is None:
        return None, "The mix is silent"
    change = round(parameters["peak_dbfs"] - peak, 2)
    if abs(change) < 0.01:
        return None, "The mix already peaks at the requested level"
    trim = round(master.trim_db + change, 2)
    if not -60 <= trim <= 24:
        return None, f"The trim would be {trim:+.2f} dB, outside the range -60 to +24 dB"
    after = any(i.processor in NONLINEAR and not i.bypass for i in master.inserts)
    return {"changes": {"master": {**master.model_dump(mode="json"), "trim_db": trim}},
            "evidence": {"mix_peak_dbfs": peak, "trim_db": master.trim_db},
            "rationale": f"The mix peaks at {peak:+.2f} dBFS; a trim of {trim:+.2f} dB ({change:+.2f} dB) places it at "
                         f"{parameters['peak_dbfs']:+.2f} dBFS.",
            "expected": [_expect("peak_dbfs", "mix", parameters["peak_dbfs"], 0.02)],
            "not_predicted": ["master stage level: nonlinear master inserts respond to the new level"] if after else []}, None


def _linear_downstream(production):
    return [f"bus {b.id}: {i.processor}" for b in production.buses for i in b.inserts if i.processor in NONLINEAR and not i.bypass]


def _gain_staging(production, project, record, parameters):
    if production.master.headroom != "none":
        return None, "The master uses Legacy peak headroom, which rescales the mix; set an explicit trim first"
    lanes = _lanes(production)
    if any(key[0] in ("channel", "send") and key[5] in ("gain_db", "level_db") for key in lanes) or \
            ("master", None, None, None, None, "trim_db") in lanes:
        return None, "Channel fader, send or master trim lanes replace the static values this alternative would change"
    strips = record["meters"]["strips"]
    peaks = {name[8:]: _peak(meter) for name, meter in strips.items() if name.startswith("channel:")}
    loudest = max((v for v in peaks.values() if v is not None), default=None)
    if loudest is None:
        return None, "Every channel is silent"
    change = round(loudest - parameters["peak_dbfs"], 2)
    if change <= 0.01:
        return None, f"No channel output peaks above {parameters['peak_dbfs']:+.2f} dBFS"
    channels = _channels(production, project)
    for channel in channels:
        channel["gain_db"] = round(channel["gain_db"] - change, 2)
        for send in channel["sends"]:
            if send["tap"] == "pre-fader":
                send["level_db"] = round(send["level_db"] - change, 2)
        if channel["gain_db"] < -80 or any(s["level_db"] < -80 for s in channel["sends"]):
            return None, f"Lowering by {change:.2f} dB would take a fader or send below -80 dB"
    trim = round(production.master.trim_db + change, 2)
    if trim > 24:
        return None, f"The compensating trim would be {trim:+.2f} dB, above +24 dB"
    nonlinear = _linear_downstream(production)
    expected = [_expect("peak_dbfs", "channel:" + track, peak - change, 0.02) for track, peak in sorted(peaks.items()) if peak is not None]
    if not nonlinear:
        mix = _peak(strips.get("mix"))
        expected.append(_expect("peak_dbfs", "mix", mix, 0.02, "unchanged: every stage between the faders and the trim is linear"))
    return {"changes": {"channels": channels, "master": {**production.master.model_dump(mode="json"), "trim_db": trim}},
            "evidence": {"channel_peaks_dbfs": peaks, "loudest_dbfs": loudest},
            "rationale": f"The loudest channel output peaks at {loudest:+.2f} dBFS. Every fader and pre-fader send moves "
                         f"{-change:+.2f} dB and the master trim {change:+.2f} dB.",
            "expected": expected,
            "not_predicted": [f"mix and bus levels after nonlinear inserts ({', '.join(nonlinear)})"] if nonlinear else []}, None


def _loudness_target(production, record, parameters):
    from .mastering import feasibility
    premaster = record["master_measurement"]["premaster"]
    declared = {"mode": "gain", "target_lufs": parameters["target_lufs"], "max_true_peak": parameters["max_true_peak"],
                "peak_policy": "refuse"}
    verdict = feasibility(premaster, declared)
    if verdict["status"] != "feasible":
        options = "; ".join(verdict.get("options") or [])
        short = f", short by {verdict['shortfall_lu']} LU" if "shortfall_lu" in verdict else ""
        return None, (f"Not reachable with gain alone ({verdict['status']}{short}). Mia never adds dynamics to meet "
                      f"a target." + (f" Options: {options}" if options else ""))
    current = production.master.loudness.model_dump(mode="json")
    if current == declared:
        return None, "The Production already declares this target"
    tp = premaster["true_peak_dbtp"] + verdict["required_gain_db"]
    return {"changes": {"master": {**production.master.model_dump(mode="json"), "loudness": declared}},
            "evidence": {"integrated_lufs": premaster["integrated_lufs"], "true_peak_dbtp": premaster["true_peak_dbtp"],
                         "feasibility": verdict},
            "rationale": f"The premaster measures {premaster['integrated_lufs']:.2f} LUFS and {premaster['true_peak_dbtp']:+.2f} dBTP; "
                         f"static gain of {verdict['required_gain_db']:+.2f} dB reaches {parameters['target_lufs']:.1f} LUFS "
                         f"at {tp:+.2f} dBTP, within the {parameters['max_true_peak']:+.1f} dBTP ceiling.",
            "expected": [_expect("integrated_lufs", "delivery", parameters["target_lufs"], 0.5,
                                 "the delivery compliance tolerance: the loudness stage measures with FFmpeg, and blocks "
                                 "that cross the -70 LUFS absolute gate change the gated integral slightly"),
                         _expect("true_peak_dbtp_max", "delivery", parameters["max_true_peak"], 0.05)],
            "not_predicted": []}, None


def _balance_reference(production, project, record, parameters):
    lanes = _lanes(production)
    strips = record["meters"]["strips"]
    holds = {name[8:]: _hold(meter) for name, meter in strips.items() if name.startswith("channel:")}
    audible = {t: v for t, v in holds.items() if v is not None}
    if len(audible) < 2:
        return None, "A balance needs at least two audible channels"
    reference = round(statistics.median(audible.values()), 2)
    channels = _channels(production, project)
    expected, kept = [], []
    for channel in channels:
        track = channel["track"]
        if track not in audible:
            continue
        if ("channel", track, None, None, None, "gain_db") in lanes:
            kept.append(track)
            continue
        channel["gain_db"] = round(channel["gain_db"] + reference - audible[track], 2)
        if not -80 <= channel["gain_db"] <= 24:
            return None, f"Channel {track} would need {channel['gain_db']:+.2f} dB, outside -80 to +24 dB"
        expected.append(_expect("max_rms_300ms_dbfs", "channel:" + track, reference, 0.05))
    if not expected:
        return None, "Every audible channel fader is automated"
    return {"changes": {"channels": channels},
            "evidence": {"channel_max_rms_300ms_dbfs": holds, "reference_dbfs": reference},
            "rationale": f"Each channel's loudest 300 ms is set to {reference:+.2f} dBFS, the median of the channels. "
                         "Equal meter levels are a reference for listening, not a target.",
            "expected": expected,
            "not_predicted": ["perceived balance", *(f"channel {t} (automated fader kept)" for t in kept),
                              *(f"levels after nonlinear inserts ({', '.join(_linear_downstream(production))})"
                                for _ in [0] if _linear_downstream(production))]}, None


def generate(project_id, revision, production_id, kinds=None, peak_dbfs=-6.0, target_lufs=-16.0, max_true_peak=-1.0, run=None):
    from .composition_ops import apply_batch, checksum
    from . import production as productions
    project = proposals._source(project_id, revision)
    if production_id == productions.LEGACY:
        raise ValueError("Legacy is frozen; derive a named Production from Legacy and propose changes to it")
    production = next((p for p in getattr(project, "productions", []) or [] if p.id == production_id), None)
    if production is None:
        raise ValueError(f"Unknown Production {production_id}")
    chosen = list(kinds or KINDS)
    if any(k not in KINDS for k in chosen) or len(set(chosen)) != len(chosen):
        raise ValueError(f"Choose distinct kinds of: {', '.join(KINDS)}")
    for name, value, low, high in (("peak_dbfs", peak_dbfs, -30, 0), ("target_lufs", target_lufs, -30, -8),
                                   ("max_true_peak", max_true_peak, -6, -.1)):
        if not (isinstance(value, (int, float)) and math.isfinite(value) and low <= value <= high):
            raise ValueError(f"{name} must be between {low} and {high}; values are refused, never clamped")
    observation, record = _bound_render(project_id, revision, production_id, run)
    parameters = {"peak_dbfs": float(peak_dbfs), "target_lufs": float(target_lufs), "max_true_peak": float(max_true_peak)}
    request = {"production_id": production_id, "kinds": chosen, "parameters": parameters, **({"run": run} if run else {})}
    proposal_id = digest({"project": project.id, "source": revision, "generator": GENERATOR, "request": request,
                          "evidence": observation["id"]})
    existing = proposals.folder(project_id, proposal_id) / "proposal.json"
    if existing.exists():
        return proposals.inspect(project_id, proposal_id)
    builders = {"master-trim": lambda: _master_trim(production, record, parameters),
                "gain-staging": lambda: _gain_staging(production, project, record, parameters),
                "loudness-target": lambda: _loudness_target(production, record, parameters),
                "balance-reference": lambda: _balance_reference(production, project, record, parameters)}
    alternatives = []
    for index, kind in enumerate(chosen, 1):
        identifier = f"alt-{index}"
        built, reason = builders[kind]()
        item = {"id": identifier, "style": kind, "description": KINDS[kind]}
        if built is None:
            alternatives.append({**item, "status": "excluded", "reason": reason})
            continue
        steps = [{"action": "production_edit", "args": {"production_id": production_id, "changes": built["changes"]}}]
        seed = digest({"proposal": proposal_id, "alternative": identifier})
        try:
            predicted = apply_batch(project_id, revision, steps, identity_seed=seed, dry_run=True)
        except ValueError as error:
            alternatives.append({**item, "status": "excluded", "reason": f"Not valid: {proposals._readable(error)}"})
            continue
        alternatives.append({**item, "status": "offered", "rationale": built["rationale"], "evidence": built["evidence"],
                             "expected": built["expected"], "not_predicted": built["not_predicted"],
                             "steps": steps, "identity_seed": seed,
                             "predicted": {"diff": predicted["diff"], "anchor": predicted["anchor"],
                                           "revision": checksum(predicted["manifest"]), "changed": predicted["changed"]}})
    record_value = {
        "schema_version": 1, "id": proposal_id, "kind": "proposal", "category": "proposal", "project_id": project.id,
        "source": {"revision": revision, "project_revision": project.revision},
        "scope": {"kind": "production", "production_id": production_id, "evidence": observation["id"]},
        "generator": GENERATOR, "request": request, "rationale": NOT_BETTER, "created_at": proposals.now(),
        "alternatives": alternatives, "notes": [
            f"Computed from Observation {observation['id']} (production-mix) of "
            + (f"render {run} of {production.name}." if run else f"the current render of {production.name}."),
            "Applying an alternative edits only this Production; Composition and Performances stay unchanged. "
            "Render again and use production_proposal_verify to compare the result with the expectations."],
    }
    proposals.write_once(existing, record_value)
    return proposals.inspect(project_id, proposal_id)


def _measured(record, measure, strip):
    if strip == "delivery":
        delivery = record.get("master_measurement", {}).get("delivery", {})
        return delivery.get("integrated_lufs" if measure == "integrated_lufs" else "true_peak_dbtp")
    meter = (record.get("meters") or {}).get("strips", {}).get(strip)
    return _peak(meter) if measure == "peak_dbfs" else _hold(meter)


def verify(project_id, proposal_id, alternative_id, run=None):
    """Compare a render with an applied alternative's expectations. Facts about the signal, not approval."""
    from . import mia_review, studio
    inspected = proposals.inspect(project_id, proposal_id)
    proposal = inspected["proposal"]
    if proposal["generator"]["id"] != GENERATOR["id"]:
        raise ValueError("Not a Production Proposal")
    alternative = next((a for a in proposal["alternatives"] if a["id"] == alternative_id and a["status"] == "offered"), None)
    if alternative is None:
        raise ValueError("Choose an offered alternative of this Proposal")
    applied = next((d for d in inspected["decisions"] if d["kind"] == "applied" and d["alternative"] == alternative_id), None)
    project = studio.load(project_id)
    record = mia_review.manifest(project, run)
    if not record:
        return {"state": "unavailable", "reason": "No render to compare; render the Production after applying"}
    from .mia_review import _outdated
    from . import paths
    raw = paths.locate(project_id).read_bytes()
    # Current as a render of its own Production and Performance, whichever is selected.
    current = _outdated(record, studio.read_project(raw), None)[1]
    rendered = (record.get("production") or {}).get("id")
    rows = []
    for expectation in alternative["expected"]:
        value = _measured(record, expectation["measure"].replace("_max", ""), expectation["strip"])
        if expectation["measure"].endswith("_max"):
            met = value is not None and value <= expectation["value"] + expectation["tolerance"]
        else:
            met = value is not None and abs(value - expectation["value"]) <= expectation["tolerance"]
        rows.append({**expectation, "measured": value, "met": met})
    return {"state": "compared", "applied": bool(applied), "render_current": bool(current),
            "render_production": rendered, "production_matches": rendered == proposal["scope"]["production_id"],
            "rows": rows, "met": all(r["met"] for r in rows) and bool(current) and rendered == proposal["scope"]["production_id"],
            "not_predicted": alternative.get("not_predicted", []),
            "meaning": "Whether the measured render shows the technical consequences the alternative promised; "
                       "not a judgment of the music."}
