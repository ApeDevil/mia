# SPDX-License-Identifier: GPL-3.0-or-later
"""Read-only project and production evidence for the Studio and CLI."""
import hashlib
import json
from pathlib import PurePosixPath

from . import paths, studio
from .timemap import TimeMap, synthesis_tempo

AUDIO_SUFFIXES = {".mp3", ".wav", ".flac"}
AUDIO_GROUPS = {"Masters", "Mixes", "Stems"}


def read_record(path):
    if not path.is_file():
        return {}
    try:
        record = json.loads(path.read_text())
    except (ValueError, UnicodeError):
        return {}
    return record if isinstance(record, dict) else {}


def review_path(project, run=None):
    folder = f"Review/Runs/{paths.identifier(run)}" if run else "Review"
    return paths.resolve(f"project:{folder}", project)


def render_path(project, run=None):
    folder = f"Renders/Runs/{paths.identifier(run)}" if run else "Renders"
    return paths.resolve(f"project:{folder}", project)


def review_file(project, name, run=None):
    if PurePosixPath(name).name != name or name in {"", ".", ".."}:
        raise ValueError("Invalid production review file")
    folder = review_path(project, run)
    candidate = (folder / name).resolve()
    if not candidate.is_relative_to(folder):
        raise ValueError("Review file escapes its owner")
    return candidate


def default_run(project, run=None):
    """The render a request without `run` means (0.14). The project render folder when it holds a render;
    otherwise (Studio and the Core `render` operation write job runs) the newest run whose recorded dependency is
    current, else the newest run. A named run is returned unchanged."""
    if run is not None or review_file(project, "render.json").is_file():
        return run
    source = studio.read_project(paths.locate(project.id).read_bytes())
    found = []
    for name in review_runs(project):
        record = manifest(project, name)
        if record.get("project_revision") is None:
            continue
        current, _ = render_dependency_current(record, source)
        found.append((bool(current), review_file(project, "render.json", name).stat().st_mtime_ns, name))
    return max(found)[2] if found else None


def manifest(project, run=None, *, spec=None):
    record = read_record(review_file(spec or project, "render.json", run))
    return record if record.get("project") == project.id else {}


def render_dependency_current(record, source):
    """(current, selected Performance): whether a render's recorded dependency equals the current source's.

    A render stays current while everything it depends on is unchanged, even when the manifest has a new
    revision: an edit to an inactive Performance or Production, an unrelated take selection or context."""
    from .performance import SELECTED, find, render_dependency
    identity = record.get("identity") or {}
    performance = identity.get("performance")
    if not identity.get("render_dependency") or getattr(source, "schema_version", 1) != 2:
        return False, performance
    chosen = find(source, SELECTED)
    selected = chosen.id if chosen else "neutral"
    try:
        return (performance == selected and render_dependency(source, selected) == identity["render_dependency"]), selected
    except ValueError:
        return False, selected


def production_state(project, record, analysis, source, spec=None):
    revision = record.get("project_revision")
    outputs = record.get("outputs") or {}
    analyzed = analysis.get("output_checksums") or {}
    confirmed = bool(analyzed) and all(outputs.get(name) == digest for name, digest in analyzed.items())
    path = (spec or paths.locate(project.id)).relative_to(paths.ROOT).as_posix()
    inputs = record.get("relocated_source_checksums") or record.get("source_checksums") or {}
    source_digest = inputs.get(path)
    identity = record.get("identity") or {}
    exact = revision == project.revision and source_digest == source
    performance = identity.get("performance")
    dependency_current, selected = False, performance
    outdated, alternative_current = [], False
    if identity.get("render_dependency"):
        current_source = studio.read_project((spec or paths.locate(project.id)).read_bytes())
        dependency_current, selected = render_dependency_current(record, current_source)
        outdated, alternative_current = _outdated(record, current_source, selected)
    produced = record.get("production") or {}
    reuse = record.get("stage_reuse") or {}
    return {
        "revision": revision,
        "duration": record.get("duration"),
        "current": (exact and performance in (None, selected)) or dependency_current,
        "source_known": bool(source_digest),
        "source_revision": source_digest,
        "performance": performance,
        "dependency": identity.get("render_dependency"),
        # Renders of one composition (any Performance or production change) share a timeline and can be compared
        # at the same listening position.
        "composition": identity.get("composition"),
        "validation": ("Passed" if analysis.get("passed") else "Needs review") if confirmed else None,
        # Production pairing and evidence (0.10).
        "production": {"id": produced.get("id", "legacy"), "name": produced.get("name", "Legacy")},
        "production_current": alternative_current,
        "loudness_mode": (record.get("loudness_stage") or {}).get("actual_mode"),
        "measured_headroom": produced.get("measured_headroom"),
        "stage_reuse": {key: len(reuse.get(key) or []) for key in ("reused", "computed", "corrupt")} if reuse else None,
        "outdated": outdated,
        "meters": (record.get("meters") or {}).get("strips"),
        "master_measurement": _master_summary(record.get("master_measurement")),
    }


def _master_summary(measured):
    """The aligned delivery numbers Review compares; the full measurement stays in render.json."""
    if not measured:
        return None
    delivery = measured.get("delivery") or {}
    rows = (measured.get("compliance") or {}).get("rows") or []
    return {key: delivery.get(key) for key in ("integrated_lufs", "true_peak_dbtp", "loudness_range_lu", "peak_to_loudness_ratio_db",
                                               "short_term_max_lufs")} | {
        "correlation": (delivery.get("correlation") or {}).get("overall"),
        "clipped": bool(((delivery.get("integrity") or {}).get("clipped_samples") or {}).get("present")),
        "compliance": [{"target": row.get("target"), "met": row.get("met")} for row in rows],
        "feasibility": (measured.get("feasibility") or {}).get("status")}


def _outdated(record, source, selected):
    """Why a render is not current, by layer, and whether it is still current as an alternative render of its own
    Performance and Production."""
    from .performance import identities, render_dependency
    from .production import find
    identity = record.get("identity") or {}
    performance = identity.get("performance")
    production = identity.get("production_id", "legacy")
    reasons = []
    try:
        find(source, production)
        now = identities(source, production_id=production)
    except ValueError:
        return ["its Production was removed"], False
    for layer in ("composition", "instrumentation", "production"):
        if identity.get(layer) is not None and now.get(layer) != identity.get(layer):
            reasons.append(f"{layer} changed")
    if performance not in (None, "neutral") and performance not in now.get("performances", {}):
        reasons.append("its Performance was removed")
    try:
        same = render_dependency(source, performance or "neutral", production) == identity.get("render_dependency")
    except ValueError:
        same = False
    if same and not reasons:
        if performance != selected:
            reasons.append("another Performance is selected")
        if production != (getattr(source, "selected_production", None) or "legacy"):
            reasons.append("another Production is selected")
    elif not reasons:
        reasons.append("performance directives or take selections changed")
    return reasons, same


def project_catalog():
    projects = []
    for project_id, source in paths.discover().items():
        raw = source.read_bytes()
        project = studio.read_project(raw)
        record = manifest(project, spec=source)
        analysis = read_record(review_file(source, "analysis.json"))
        state = production_state(project, record, analysis, hashlib.sha256(raw).hexdigest(), source)
        candidate = paths.audio_path(project, "preview.mp3", spec=source)
        projects.append({
            "id": project_id, "title": project.title, "type": project.project_type,
            "revision": project.revision, "tempo": project.tempo, "key": project.key,
            "musical_duration": TimeMap.of(project).seconds(project.beats),
            "instrumental": len(project.tracks), "vocal": len(getattr(project, "vocal_tracks", ())),
            "candidate": candidate.name if candidate.is_file() else None, "render": state,
        })
    return projects


def review_runs(project):
    return sorted(folder.name for folder in (review_path(project) / "Runs").glob("*") if folder.is_dir())


def current_candidate(project, source, name):
    """The newest retained render of the current source that holds the named Masters candidate, if any."""
    candidates = []
    for run in [None, *review_runs(project)]:
        try:
            record = manifest(project, run)
            if not production_state(project, record, {}, source)["current"]:
                continue
            archived_audio(project, run, "Masters", name, record=record)
            written = review_file(project, "render.json", run).stat().st_mtime_ns
        except (ValueError, FileNotFoundError):
            continue
        candidates.append((written, run or ""))
    if candidates:
        return {"run": max(candidates)[1] or None, "name": name, "source": source, "revision": project.revision}
    return None


def archived_audio(project, run, group, name, *, record=None, folder=None):
    """Serve only owner-contained audio indexed by the named render manifest."""
    if group not in AUDIO_GROUPS or PurePosixPath(name).name != name or PurePosixPath(name).suffix not in AUDIO_SUFFIXES:
        raise ValueError("Invalid production audio")
    relative = f"{group}/{name}"
    record = manifest(project, run) if record is None else record
    if relative not in (record.get("outputs") or {}):
        raise ValueError("Audio is not indexed in this render")
    folder = render_path(project, run) if folder is None else folder
    candidate = (folder / relative).resolve()
    if not candidate.is_relative_to(folder) or not candidate.is_file():
        raise FileNotFoundError(relative)
    return candidate


def vocal_performance(project, phrase_id):
    for track in project.tracks:
        for phrase in getattr(track, "phrases", ()):
            if phrase.id == phrase_id:
                voice = next(voice for voice in project.voices if voice.id == track.voice)
                return track, voice, phrase
    raise ValueError("Unknown vocal phrase")


def retained_audio(project, phrase_id, take=None):
    """Resolve and verify a retained performance against the current phrase intent."""
    from . import vocal

    _, voice, phrase = vocal_performance(project, phrase_id)
    take = take if take is not None else phrase.retained_take
    if not take:
        raise ValueError("The phrase has no selected retained performance")
    selected = phrase.model_copy(update={"retained_take": take})
    _, evidence = vocal.synthesize(voice, selected, tempo=synthesis_tempo(project), project=project, use_cache=False)
    return paths.resolve(vocal.vocal_takes.reference(evidence["wav_sha256"], "wav"), project)


def retained_choices(project):
    """Retained takes per phrase: those sung for its current effective intent (selectable) and, as historical
    evidence, those retained for the same phrase under another intent (other words, voice or expression)."""
    from . import vocal, vocal_takes

    performances, by_phrase = {}, {}
    folder = paths.resolve("project:History/VocalTakes", project)
    for path in sorted(folder.glob("*.json")):
        try:
            info = vocal_takes.metadata(project, path.stem)
        except (ValueError, FileNotFoundError):
            continue
        if isinstance(info.get("intent_sha256"), str):
            performances.setdefault(info["intent_sha256"], []).append(path.stem)
            phrase = (info.get("provenance") or {}).get("phrase")
            if isinstance(phrase, str):
                by_phrase.setdefault(phrase, []).append((path.stem, info["intent_sha256"]))
    choices = []
    for track in project.tracks:
        for phrase in getattr(track, "phrases", ()):
            voice = next(voice for voice in project.voices if voice.id == track.voice)
            request = vocal.renderer(voice).settings(voice, phrase, tempo=synthesis_tempo(project))
            intent = vocal.performance_intent(voice, request)
            compatible = performances.get(intent, [])
            historical = [take for take, other in by_phrase.get(phrase.id, ()) if other != intent]
            if compatible or historical:
                choices.append({"track": track.name, "phrase": phrase.id, "take": phrase.retained_take,
                                "voice": voice.name, "intent": intent, "choices": compatible,
                                "historical": historical})
    return choices


def production_review(project_id):
    project = studio.load(project_id)
    source = studio.sha(paths.locate(project_id))
    records = []
    for run in [None, *review_runs(project)]:
        record = manifest(project, run)
        if not record:
            continue
        analysis = read_record(review_file(project, "analysis.json", run))
        entries = []
        folder = render_path(project, run)
        for relative in (record.get("outputs") or {}):
            parts = PurePosixPath(relative).parts
            if len(parts) != 2:
                continue
            group, name = parts
            try:
                archived_audio(project, run, group, name, record=record, folder=folder)
            except (ValueError, FileNotFoundError):
                continue
            entries.append({"group": group, "name": name})
        records.append({
            **production_state(project, record, analysis, source),
            "run": run, "report": review_file(project, "index.html", run).is_file(), "audio": entries,
            "loudness": analysis.get("loudness"),
            "charts": studio.chart_state(project, run)["state"],
        })
    return {"renders": records, "retained": retained_choices(project)}


def production_charts(project_id, run=None):
    """Draw the Review charts of a render whose charts are pending after an interruption or failed (0.14.1).
    Uses the chart request recorded with the render and verifies the master audio first; equal charts are
    reused, and a request another process is drawing waits for it instead of drawing twice."""
    project = studio.load(project_id)
    run = default_run(project, run)
    if not manifest(project, run):
        raise ValueError("There is no render to draw charts for")
    state = studio.chart_state(project, run)
    if state["state"] != "available":
        state = studio.draw_charts(project, run)
    return {"project_id": project_id, "run": run, **state}


TIMING_FIELDS = ("tempo", "meter", "time")


def playback_timing(project_id, source):
    """How audio rendered from the composition source ``source`` lines up with the open composition (Mia 0.15).

    The Arrangement playhead converts audible seconds to beats through the open composition's Tempo and Meter Map.
    That is honest only when the audio was rendered from a source with the same timing. The source is resolved
    by its exact digest: the current manifest, or a retained, checksum-verified History snapshot. Nothing else
    (an unretained source, another project's snapshot) can vouch for alignment."""
    from .composition_ops import load_snapshot

    paths.identifier(project_id)
    spec = paths.locate(project_id)
    raw = spec.read_bytes()
    current = studio.read_project(raw)
    digest = hashlib.sha256(raw).hexdigest()
    result = {"project_id": current.id, "source": source, "current_source": digest, "revision": None,
              "current_revision": current.revision, "differences": []}
    if source == digest:
        return {**result, "status": "exact", "revision": current.revision,
                "reason": "The audio was rendered from the open composition."}
    try:
        rendered = load_snapshot(current, source)
    except FileNotFoundError:
        return {**result, "status": "unverified",
                "reason": "The composition this audio was rendered from is not retained, so its timing cannot be verified."}
    except ValueError as error:
        return {**result, "status": "unverified", "reason": f"The retained composition cannot be verified: {error}."}
    timing = lambda project: {name: (project.model_dump().get(name)) for name in TIMING_FIELDS}
    before, now = timing(rendered), timing(current)
    differences = [name for name in TIMING_FIELDS if before[name] != now[name]]
    result.update(revision=rendered.revision, differences=differences)
    if differences:
        names = {"tempo": "tempo", "meter": "meter", "time": "Tempo and Meter Map"}
        return {**result, "status": "differs",
                "reason": f"This render of revision {rendered.revision} has a different {' and '.join(names[name] for name in differences)}, "
                          "so its audio cannot be placed on the open arrangement. Render again to follow it here; "
                          "the transport still plays and scrubs it on its own time axis."}
    return {**result, "status": "compatible",
            "reason": f"Outdated audio of revision {rendered.revision} with the same Tempo and Meter Map."}
