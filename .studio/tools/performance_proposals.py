# SPDX-License-Identifier: GPL-3.0-or-later
"""Performance Proposals: inert, rule-based expression alternatives for one target.

A Performance Proposal uses the existing Proposal architecture (proposals.py): an immutable record bound to
the exact source revision, alternatives as exact composition batches with predicted diff and digest,
detached audio previews, explicit attested decisions and at-most-once application. Its alternatives only
add directives to a Performance (a new one, or a named existing one) and select it, so applying one never
creates or changes a Pattern, Clip or Event. Each written directive cites the Proposal as its provenance.

The styles are fixed, documented rules. Mia makes no claim that a style suits the music or is better than
the written material or another style.
"""
from contextvars import ContextVar

from pydantic import TypeAdapter

from . import proposals
from .mia_sound import digest

GENERATOR = {"id": "performance-shaping", "version": 1}
NOT_BETTER = ("Rule-based expression alternatives for audition. Mia makes no claim that any alternative suits the "
              "music or is better than the written material or another alternative.")
APPLYING = ContextVar("performance_proposal_applying", default=None)   # Proposal identity during its own batch


def _span(project, target):
    """Length in beats of an instrumental target, or of a vocal phrase."""
    if target["kind"] == "clip":
        return next(c for c in project.clips if c.id == target["clip"]).duration
    if target["kind"] == "section":
        section = next(s for s in project.sections if s.id == target["section"])
        return section.end - section.start
    if target["kind"] == "span":
        return target["end"] - target["start"]
    track = next(t for t in project.vocal_tracks if t.id == target["track"])
    return next(p for p in track.phrases if p.id == target["phrase"]).duration


def _curve(points):
    return {"points": [{"beat": float(b), "db": float(d)} for b, d in points]}


def _vocal(points):
    return {"points": [{"beat": float(b), "value": float(v)} for b, v in points]}


# Style -> (description, directives builder(length) -> [(parameter, value)])
INSTRUMENTAL = {
    "swell": ("Grow from 6 dB under to the written level across the target.",
              lambda n: [("dynamics.curve", _curve([(0, -6), (n, 0)]))]),
    "fade": ("Recede from the written level to 6 dB under across the target.",
             lambda n: [("dynamics.curve", _curve([(0, 0), (n, -6)]))]),
    "arch": ("Rise to the written level at the middle of the target and recede again, 4 dB at each end.",
             lambda n: [("dynamics.curve", _curve([(0, -4), (n / 2, 0), (n, -4)]))]),
    "push": ("Play 12 ms ahead of the beat.", lambda n: [("timing.onset", {"ms": -12.0})]),
    "lay-back": ("Play 12 ms behind the beat.", lambda n: [("timing.onset", {"ms": 12.0})]),
    "detached": ("Shorten every note to 80 % of its written gate.", lambda n: [("timing.gate", {"factor": 0.8})]),
    "softer": ("One dynamic softer than written: 3 dB less through each Instrument's velocity law.",
               lambda n: [("dynamics.level", {"db": -3.0})]),
}
VOCAL = {
    "breathy": ("More breath across the phrase (breath +40).", lambda n: [("vocal.breathiness", _vocal([(0, 40)]))]),
    "intense": ("More tension and 1.5 dB more level (tension +30).",
                lambda n: [("vocal.tension", _vocal([(0, 30)])), ("dynamics.curve", _curve([(0, 1.5)]))]),
    "gentle": ("Less tension and 2 dB less level (tension -25).",
               lambda n: [("vocal.tension", _vocal([(0, -25)])), ("dynamics.curve", _curve([(0, -2)]))]),
    "vibrato": ("A moderate vibrato on the later 60 % of each note (40 cents, 170 ms).",
                lambda n: [("pitch.vibrato", {"length_percent": 60.0, "period_ms": 170.0, "depth_cents": 40.0})]),
    "swell": ("Grow from 4 dB under to the written level across the phrase.",
              lambda n: [("dynamics.curve", _curve([(0, -4), (n, 0)]))]),
}


def styles():
    """The fixed style catalog of this generator version."""
    return {"generator": GENERATOR,
            "instrumental": {k: v[0] for k, v in INSTRUMENTAL.items()}, "vocal": {k: v[0] for k, v in VOCAL.items()}}


def generate(project_id, revision, target, performance_id=None, name=None, styles=None):
    from .composition_ops import apply_batch, checksum
    from .performance import NEUTRAL, Target
    project = proposals._source(project_id, revision)
    target = TypeAdapter(Target).validate_python(target).model_dump()
    if target["kind"] not in {"clip", "section", "span", "vocal-phrase"}:
        raise ValueError("Performance Proposals shape a Clip, Section, span or vocal phrase")
    catalog = VOCAL if target["kind"] == "vocal-phrase" else INSTRUMENTAL
    chosen = list(styles or catalog)
    unknown = [s for s in chosen if s not in catalog]
    if unknown or len(set(chosen)) != len(chosen) or not 1 <= len(chosen) <= 12:
        raise ValueError(f"Choose 1 to 12 distinct styles of: {', '.join(catalog)}")
    if performance_id == NEUTRAL:
        raise ValueError("Neutral is the written score; propose into a new or an existing named Performance")
    if performance_id is not None and not any(p.id == performance_id for p in project.performances):
        raise ValueError(f"Unknown Performance: {performance_id}")
    try:
        length = _span(project, target)
    except StopIteration:
        raise ValueError("The target does not exist at this revision") from None
    request = {"target": target, "performance_id": performance_id, "name": name, "styles": chosen}
    proposal_id = digest({"project": project.id, "source": revision, "generator": GENERATOR, "request": request})
    existing = proposals.folder(project_id, proposal_id) / "proposal.json"
    if existing.exists():
        return proposals.inspect(project_id, proposal_id)
    alternatives = []
    for index, style in enumerate(chosen, 1):
        identifier = f"alt-{index}"
        rationale, build = catalog[style]
        directives = [{"target": target, "parameter": parameter, "value": value,
                       "provenance": {"source": "proposal", "proposal": proposal_id}} for parameter, value in build(length)]
        if performance_id is None:
            steps = [{"action": "performance_create", "args": {"name": name or f"Proposed: {style}"}}]
            into = {"$ref": [0, "id"]}
        else:
            steps, into = [], performance_id
        steps += [{"action": "directive_add", "args": {"performance_id": into, "directive": d}} for d in directives]
        if performance_id is None or project.selected_performance != performance_id:
            steps.append({"action": "performance_select", "args": {"performance_id": into}})
        seed = digest({"proposal": proposal_id, "alternative": identifier})
        item = {"id": identifier, "style": style, "rationale": rationale, "directives": directives}
        token = APPLYING.set(proposal_id)
        try:
            predicted = apply_batch(project_id, revision, steps, identity_seed=seed, dry_run=True)
        except ValueError as error:
            alternatives.append({**item, "status": "excluded", "reason": f"Cannot be performed: {proposals._readable(error)}"})
            continue
        finally:
            APPLYING.reset(token)
        alternatives.append({**item, "status": "offered", "steps": steps, "identity_seed": seed,
                             "predicted": {"diff": predicted["diff"], "anchor": predicted["anchor"],
                                           "revision": checksum(predicted["manifest"]), "changed": predicted["changed"]}})
    record = {
        "schema_version": 1, "id": proposal_id, "kind": "proposal", "category": "proposal", "project_id": project.id,
        "source": {"revision": revision, "project_revision": project.revision},
        "scope": {"kind": "performance", "target": target, "performance_id": performance_id},
        "generator": GENERATOR, "request": request, "rationale": NOT_BETTER, "created_at": proposals.now(),
        "alternatives": alternatives, "notes": [
            "Applying an alternative adds directives to " + (f"Performance {performance_id}" if performance_id else "a new Performance")
            + " and selects it. Patterns, Clips and Events stay unchanged."],
    }
    proposals.write_once(existing, record)
    return proposals.inspect(project_id, proposal_id)
