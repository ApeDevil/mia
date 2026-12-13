# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared Mia operations. Projects remain authoritative in Composition/project.json."""
import fcntl
import json
from pathlib import PurePosixPath
import os
import tempfile
import shutil
import subprocess
import time
import uuid
from threading import Thread
from collections import Counter
from pathlib import Path

from pydantic import TypeAdapter

from .lazy import numeric

numeric()   # before Mia's modules import numpy or soundfile (#94)

from . import mia_sound as sound, paths, studio, workspace
from .model import SamplePitch, sampler_region

PROFILES = {
    "Classical": ["Studio", "Projects", "Library"],
    "Sample-based": ["Library", "Matrix", "Studio"],
    "Electronic": ["Lab", "Atlas", "Studio"],
    "Experimental": ["Atlas", "Lab", "Experiments", "Studio"],
}


def entity(s, measured=False, cached=False, *, palette=None, versions=None):
    palette = palette or sound.primitives()
    value = s.model_dump()
    value.update(revision=sound.digest(value), entity_type="sound-object",
                 owner="Shared", engine="Faust", parameter_schema=palette["parameters"])
    if measured or cached:
        value["preview"] = sound.preview(s, render=measured, palette=palette, versions=versions)
    return value


def library(query="", morphology="", kind="sound-object", sort="name", band=None, owner="", measure=True,
            project_id=None, definition=""):
    if band is not None and (type(band) is not int or not 0 <= band < len(sound.BANDS)-1):
        raise ValueError("Unknown frequency band")
    def matches(item):
        return query.casefold() in " ".join(str(item.get(k, "")) for k in
                                            ("id", "name", "tags", "primitive", "source", "owner", "license", "rights", "engine", "clearance", "purpose")).casefold()

    if kind == "sound-object":
        measured = measure or band is not None or sort == "centroid"
        palette = sound.primitives()
        versions = sound.preview_versions()
        from .sound_graph_resources import catalog_graph_sounds
        if definition not in {"", "legacy", "graph"}:
            raise ValueError("Unknown sound definition type")
        items = [entity(s, measured, cached=not measured, palette=palette, versions=versions)
                 for s in sound.sounds(palette).values()
                 if definition != "graph" and (not morphology or morphology == s.morphology)
                 and matches({**s.model_dump(), "owner": "Shared", "engine": "Faust"})]
        for item in items:
            item.pop("parameter_schema")
            if item["preview"]:
                item["preview"].pop("source")
                item["preview"]["profile"].pop("spectrogram_db", None)
        if definition != "legacy":
            items.extend(item for item in catalog_graph_sounds(project_id, measured)
                         if (not morphology or morphology == item["morphology"]) and matches(item))
    elif kind == "recording":
        from .audio_assets import list_audio

        if project_id is None:
            raise ValueError("Select an owning project to browse its recordings")
        items = [{**item, "owner": project_id, "entity_type": item["category"]}
                 for item in list_audio(project_id) if matches({**item, "owner": project_id})]
    elif kind == "sample":
        items = [{**a, "owner": "Shared" if a["path"].startswith("shared:") else a["owner"],
                  "entity_type": "sample"} for a in assets() if matches(a)]
    elif kind == "instrument":
        catalog = json.loads(paths.resolve("shared:Instruments/registry.json").read_text())
        items = [{"name": item.get("name", item["id"]), **item, "owner": "Shared",
                  "entity_type": "instrument"} for item in catalog.values() if matches(item)]
    elif kind == "voice":
        from .voice_library import entries

        items = [item for item in entries() if matches(item)]
    elif kind == "primitive":
        items = [{"id": key, "name": key, "owner": "Shared", **value}
                 for key, value in sound.primitives()["generators"].items()
                 if matches({"id": key})]
    else:
        raise ValueError("Unknown library type")
    if owner:
        items = [item for item in items if item["owner"] == owner]
    if band is not None and kind == "sound-object":
        items = [item for item in items if item["preview"] and item["preview"]["profile"]["band_energy"][band] >= .2]
    if sort == "centroid" and kind == "sound-object":
        return sorted(items, key=lambda i: i["preview"]["profile"]["centroid"] if i["preview"] else float("inf"))
    return sorted(items, key=lambda i: i["name"].casefold())


def assets():
    records = [{**a, "owner": "Shared"} for a in paths.registry().values()]
    for project_id in paths.discover():
        records.extend({**a, "owner": project_id} for a in paths.registry(project_id).values()
                       if a["path"].startswith("project:")
                       and a.get("origin_kind") not in {"recording", "audio-recipe", "recorded-sampler"})
    return records


def coverage():
    items = library()
    energy = [sum(p["preview"] is not None and p["preview"]["profile"]["band_energy"][i] > .05 for p in items)
              for i in range(len(sound.BANDS) - 1)]
    return {"count": len(items), "morphology": Counter(p["morphology"] for p in items),
            "generators": Counter(p["primitive"] for p in items),
            "band_edges_hz": sound.BANDS, "sounds_above_five_percent": energy}


def experiment(sound_id, parameter, values):
    s = sound.get_sound(sound_id)
    if not isinstance(values, list) or not 2 <= len(values) <= 6:
        raise ValueError("Provide two to six sweep values")
    variants = [{"changes": {parameter: value}, "preview": sound.preview(s, {parameter: value})}
                for value in values]
    source = entity(s)
    record = {"schema_version": 1, "source": source, "parameter": parameter, "variants": variants}
    record["id"] = "sweep-" + sound.digest([source["revision"], parameter, values])[:20]
    file = paths.resolve(f"shared:Sounds/Experiments/{record['id']}.json")
    retain_experiment_audio(record)
    try:
        sound.atomic_json(file, record)
    except FileExistsError:
        return json.loads(file.read_text())
    return record


def retain_experiment_audio(record):
    """Freeze audio by checksum independently of the disposable preview cache."""
    directory = paths.resolve("shared:Sounds/Experiments/Audio")
    directory.mkdir(parents=True, exist_ok=True)
    for index, item in enumerate(record["variants"]):
        take = item["preview"]
        target = directory / (take["sha256"] + ".wav")
        if not target.exists():
            cached = sound.cache_location(take["key"]) / "audio.wav"
            if not cached.is_file():
                source = sound.Sound.model_validate({
                    key: record["source"][key] for key in sound.Sound.model_fields
                })
                newer = sound.preview(source, item["changes"])
                cached = sound.cache_location(newer["key"]) / "audio.wav"
            with tempfile.NamedTemporaryFile(dir=directory) as pending:
                shutil.copyfile(cached, pending.name)
                if studio.sha(pending.name) != take["sha256"]:
                    raise ValueError("Experiment audio checksum changed")
                try:
                    os.link(pending.name, target)
                except FileExistsError:
                    pass
        if studio.sha(target) != take["sha256"]:
            raise ValueError("Retained experiment audio checksum mismatch")
        item["audio"] = {"experiment": record["id"], "index": index}
    return record


def experiment_audio(experiment_id, index):
    record = next((item for item in experiments() if item["id"] == experiment_id), None)
    if record is None or not 0 <= index < len(record["variants"]):
        raise ValueError("Unknown experiment audio")
    digest = record["variants"][index]["preview"]["sha256"]
    sound.cache_location(digest)  # Validate hex identity before resolving the retained file.
    file = paths.resolve(f"shared:Sounds/Experiments/Audio/{digest}.wav")
    if studio.sha(file) != digest:
        raise ValueError("Retained experiment audio checksum mismatch")
    return file


def experiments():
    files = paths.resolve("shared:Sounds/Experiments").glob("sweep-*.json")
    return [json.loads(f.read_text()) for f in sorted(files, key=lambda p: p.stat().st_mtime, reverse=True)]


def render_current(p, record, source, rendered, render_hash):
    """The default render is current when it is the exact source, or when everything it depends on is unchanged
    (an edit to an inactive Performance keeps it current). See docs/architecture/performance.md."""
    from .mia_review import production_state
    if record.get("identity"):
        return production_state(p, record, {}, source)["current"]
    return rendered == p.revision and not bool(render_hash and render_hash != source)


def newest_render(p, name):
    """The render a request without a run means (``mia_review.default_run``), with the composition digest it was
    rendered from and a Masters file to play: the Arrangement playhead can cue it and verify its timing (0.15)."""
    from .mia_review import default_run, manifest
    try:
        run = default_run(p)
        record = manifest(p, run)
    except (ValueError, OSError):
        return None
    inputs = record.get("relocated_source_checksums") or record.get("source_checksums") or {}
    source = inputs.get(paths.key(paths.locate(p.id)))
    masters = sorted(PurePosixPath(relative).name for relative in (record.get("outputs") or {})
                     if PurePosixPath(relative).parent.as_posix() == "Masters")
    if record.get("project_revision") is None or not source or not masters:
        return None
    return {"run": run, "revision": record["project_revision"], "source": source,
            "name": name if name in masters else masters[0]}


def project_info(project_id):
    from .composition_ops import inspect
    from .composition import execution
    from .mia_review import current_candidate
    status = inspect(project_id)
    p = studio.read_project(json.dumps(status["project"]))
    root = paths.project_dir(p)
    candidate = paths.audio_path(p, "preview.mp3")
    media = [f for f in paths.audio_files(p) if f.suffix in {".mp3", ".wav", ".flac"}]
    render_manifest = paths.repdir(p) / "render.json"
    manifest = json.loads(render_manifest.read_text()) if render_manifest.is_file() else {}
    rendered = manifest.get("project_revision")
    render_hash = manifest.get("source_checksums", {}).get(paths.key(paths.locate(p.id)))
    try:
        performed, performance_error = execution(p), None
    except ValueError as error:
        # A composition edit may leave the selected Performance unrenderable. Show the authored arrangement and
        # report the problem; production refuses to render it until the Performance is corrected.
        performed, performance_error = execution(p, None), str(error)
    return {**status, "execution_tracks": [track.model_dump() for track in performed.tracks],
            "performance_error": performance_error,
            "rendered_revision": rendered,
            # The composition digest the newest render was made from: the Arrangement playhead resolves its timing.
            "rendered_source": (manifest.get("relocated_source_checksums") or manifest.get("source_checksums") or {})
                .get(paths.key(paths.locate(p.id))),
            "render_stale": rendered is not None and not render_current(p, manifest, status["revision"], rendered, render_hash),
            "description": (root / "Notes.md").read_text()[:3600] if (root / "Notes.md").is_file() else "",
            "assets": list(paths.registry(p).values()),
            "sessions": [str(f.relative_to(root)) for f in sorted((root / "Sessions/Ardour").glob("*/*.ardour"))],
            "experiments": [f.name for f in sorted((root / "Experiments").iterdir())] if (root / "Experiments").is_dir() else [],
            "review": str(root / "Review/index.html") if (root / "Review/index.html").is_file() else None,
            "candidate": candidate.name if candidate.is_file() else None,
            "current_candidate": current_candidate(p, status["revision"], candidate.name),
            "newest_render": newest_render(p, candidate.name),
            "audio": [{"name": f.name, "group": f.parent.name} for f in media],
            "acceptance": [master for master in workspace.list_masters() if master["project"] == p.id]}


def projects():
    return [{"id": p.id, "title": p.title, "type": p.project_type, "revision": p.revision}
            for p in map(studio.load, paths.discover())]


def _sampler_target(project_id, revision):
    spec = paths.locate(project_id)
    project = studio.load_source(project_id)
    if project.id in {"MP-001", "MP-002"}:
        raise ValueError("MP-001 and MP-002 are preserved references. Use a separate project.")
    if project.schema_version == 2:
        raise ValueError("Add or replace sampler assets before explicit v2 migration.")
    if studio.sha(spec) != revision:
        raise ValueError("Project changed. Reload before saving.")
    return spec


def _sampler_notes(notes):
    if not isinstance(notes, list) or not 1 <= len(notes) <= 128:
        raise ValueError("Provide one to 128 notes")
    return notes


def _save_sample_track(project_id, spec, revision, name, notes, mapping, audio, provenance,
                       *, replace_track=None, graph=None):
    """Reuse the legacy sampler transaction for both legacy and graph previews."""
    root = paths.project_dir(spec)
    with (spec.parent / ".mia-edit.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        _sampler_target(project_id, revision)
        project = studio.load(project_id)
        key = "mia-" + uuid.uuid4().hex[:16]
        folder = root / "Assets" / key
        registry = root / "Assets/assets.json"
        previous = json.loads(registry.read_text()) if registry.exists() else []
        instrument = {"id": key + "-instrument", "engine": "sfizz",
                      "path": f"project:Assets/{key}/sound.sfz", "assets": [key]}
        if mapping is not None:
            instrument["sample_pitch"] = mapping.model_dump()
        changed = project.model_dump()
        changed["revision"] += 1
        changed["instruments"].append(instrument)
        if replace_track is None:
            changed["tracks"].append({
                "id": key + "-track", "name": name, "instrument": instrument["id"],
                "bus": "electronic", "gain_db": -4, "pan": 0, "notes": notes,
            })
        else:
            lane = next((track for track in changed["tracks"] if track["id"] == replace_track), None)
            old_instrument = next((item for item in project.instruments
                                   if lane and item.id == lane["instrument"]), None)
            if old_instrument is None or not any(
                asset["id"] in old_instrument.assets and asset.get("origin_kind") == "graph-sound"
                for asset in previous
            ):
                raise ValueError("Choose an existing track with a project-owned graph sampler.")
            lane["instrument"] = instrument["id"]
        revised = studio.Project.model_validate(changed)
        snapshot = root / "History/Mia" / f"r{project.revision}-{revision[:12]}.json"
        if not snapshot.exists():
            sound.atomic_json(snapshot, project.model_dump())
        folder.mkdir(parents=True)
        registered = False
        try:
            wav = folder / "sound.wav"
            shutil.copyfile(audio, wav)
            if studio.sha(wav) != provenance["sha256"]:
                raise ValueError("Preview checksum mismatch")
            (folder / "sound.sfz").write_text(sampler_region(mapping) + "\n")
            record = {"id":key, "name":name, "category":"sample",
                      "path":f"project:Assets/{key}/sound.wav", **provenance}
            if graph is not None:
                saved_graph = folder / "graph.json"
                sound.atomic_json(saved_graph, graph)
                record.update(graph_snapshot=paths.reference(saved_graph, project),
                              graph_snapshot_sha256=studio.sha(saved_graph))
            sound.atomic_json(registry, previous + [record], replace=True)
            registered = True
            studio.validate(revised)
            if studio.sha(spec) != revision:
                raise ValueError("Project changed during save")
            sound.atomic_json(spec, revised.model_dump(), replace=True)
        except Exception:
            if registered:
                if previous:
                    sound.atomic_json(registry, previous, replace=True)
                else:
                    registry.unlink()
            shutil.rmtree(folder)
            raise
    return project_info(project_id)


def add_sound(project_id, revision, sound_id, notes, sample_pitch=None):
    """Add a legacy Sound Object as a playable sample in a project draft."""
    spec = _sampler_target(project_id, revision)
    _sampler_notes(notes)
    mapping = TypeAdapter(SamplePitch).validate_python(sample_pitch) if sample_pitch is not None else None
    resource = sound.get_sound(sound_id)
    take = sound.preview(resource)
    provenance = {
        "sha256":take["sha256"], "license":"original-workspace-use", "clearance":"original-procedural",
        "source":resource.id, "source_revision":sound.digest(resource.model_dump()),
        "parent":resource.parent, "generation":take["source"], "engine":take["engine"],
    }
    return _save_sample_track(project_id, spec, revision, resource.name, notes, mapping,
                              sound.cache_location(take["key"]) / "audio.wav", provenance)


def graph_sample_assign(project_id, revision, sound_id, sample_pitch, owner_id=None, notes=None, replace_track=None):
    """Materialize exact graph audio with an explicit sampler mapping."""
    from .sound_graph_render import audio_file
    from .sound_graph_resources import graph_sound_inspect

    spec = _sampler_target(project_id, revision)
    if owner_id is not None and paths.locate(owner_id) != spec:
        raise ValueError("Private graph Sound Objects must stay within their owner project.")
    if replace_track is None:
        _sampler_notes(notes)
    elif notes is not None:
        raise ValueError("Replacement preserves existing notes. Omit notes for this operation.")
    mapping = TypeAdapter(SamplePitch).validate_python(sample_pitch)
    resource = graph_sound_inspect(sound_id, owner_id)
    take = resource["preview"]
    if take["state"] != "audio":
        raise ValueError("A silent graph cannot become a sample instrument.")
    provenance = {
        "sha256":take["sha256"], "license":resource["rights"], "clearance":resource["origin"],
        "source":resource["resource_id"], "source_revision":resource["revision"], "origin_kind":"graph-sound",
        "graph_id":resource["graph_id"], "graph_revision":resource["graph_revision"],
        "execution_revision":take["revision"], "dsp_sha256":take["dsp_sha256"], "pcm_sha256":take["pcm_sha256"],
        "generation":take["source"], "engine":f"DawDreamer {take['dawdreamer']} / Faust",
    }
    return _save_sample_track(project_id, spec, revision, resource["name"], notes, mapping,
                              audio_file(take["key"]), provenance, replace_track=replace_track, graph=take["graph"])


def job_root():
    return paths.resolve("studio:.cache/mia/jobs")


# Resource contract (Cost-Efficient Design, see docs/architecture/cost-efficient-design.md): a render worker is a
# whole Python process holding a project's stems in memory and one CPU core. Admitted jobs wait in one FIFO queue
# of at most JOB_QUEUE_LIMIT unfinished jobs (queued and running together); an equal request (same project, source,
# Performance, Production and passage) joins the unfinished job instead of adding another. At most
# MIA_RENDER_JOBS worker processes are alive at once (one renders, one may still draw charts), and a worker is
# started only when no other worker is still waiting for the render lock, so a waiting job costs a file, not a
# process. Past the queue bound a new request is refused before any work. On a laptop-sized machine (at most
# SMALL_MACHINE_CORES usable cores) one job runs at a time, so its track workers get every core and a second job's
# stems never sit in memory beside the first's (#122 laptop budget); larger machines keep two.
DEFAULT_RENDER_JOBS = 2
SMALL_MACHINE_CORES = 4
JOB_QUEUE_LIMIT = 8


def default_render_jobs():
    from .track_workers import cores
    return 1 if cores() <= SMALL_MACHINE_CORES else DEFAULT_RENDER_JOBS


def render_job_limit():
    value = os.environ.get("MIA_RENDER_JOBS", "").strip()
    try:
        limit = int(value) if value else default_render_jobs()
    except ValueError:
        raise ValueError("MIA_RENDER_JOBS must be a whole number of concurrent render jobs") from None
    if limit < 1:
        raise ValueError("MIA_RENDER_JOBS must be at least 1")
    return limit


def _request_identity(record):
    """What makes two render jobs equal: they would produce the same result."""
    return {key: record.get(key) for key in ("project", "source", "performance", "production", "audition")}


def _alive(record):
    return bool(record.get("worker_start")) and process_start(record.get("worker_pid")) == record["worker_start"]


def _unfinished():
    """Admitted job records without a result, oldest admission first: each with `phase` waiting (no worker yet),
    starting (a worker waits for the render lock), running (it holds the lock) or lost (its worker is gone)."""
    found = []
    for file in job_root().glob("*/job.json") if job_root().exists() else []:
        if (file.parent / "result.json").exists():
            continue
        try:
            record = json.loads(file.read_text())
        except (OSError, ValueError):
            continue
        alive = _alive(record)   # before the result is looked at again: a worker writes its result, then exits
        if (file.parent / "result.json").exists():
            continue
        if not record.get("worker_start"):
            phase = "waiting" if "admitted" in record else "lost"
        elif not alive:
            phase = "lost"
        else:
            phase = "running" if (file.parent / "started.json").exists() or "admitted" not in record else "starting"
        found.append({**record, "phase": phase})
    return sorted(found, key=lambda r: (r.get("admitted", 0), r.get("id", "")))


def _active_jobs():
    """Job records whose worker process is still alive (rendering, or drawing charts after its result)."""
    active = []
    for file in job_root().glob("*/job.json") if job_root().exists() else []:
        try:
            record = json.loads(file.read_text())
        except (OSError, ValueError):
            continue
        if _alive(record):
            active.append(record)
    return active


class _Admission:
    """The cross-process admission lock: every caller (Studio, CLI, a worker, another server) admits, starts and
    cancels jobs under it."""

    def __enter__(self):
        job_root().mkdir(parents=True, exist_ok=True)
        self.file = open(job_root() / ".admission", "a+b")
        fcntl.flock(self.file, fcntl.LOCK_EX)
        return self

    def __exit__(self, *_):
        self.file.close()


def _spawn(record):
    """Start the worker of one waiting job (under the admission lock). Returns the process, or None."""
    folder = job_root() / record["id"]
    stored = {key: value for key, value in record.items() if key != "phase"}
    with (folder / "output.log").open("ab") as fd:
        try:
            process = subprocess.Popen([str(paths.APP / "music"), "mia-worker", record["project"], record["id"],
                                        *([record["performance"]] if record.get("performance") else [])],
                                       stdin=subprocess.DEVNULL, stdout=fd, stderr=fd, start_new_session=True)
        except OSError as error:
            sound.atomic_json(folder / "result.json", {"state": "failed", "error": str(error)})
            return None
    started = process_start(process.pid)
    if started is not None:
        sound.atomic_json(folder / "job.json", {**stored, "worker_pid": process.pid, "worker_start": started}, replace=True)
    return process


def _reaper(process, job):
    def reap():
        code = process.wait()
        outcome = job_root() / job / "result.json"
        try:
            sound.atomic_json(outcome, {"state": "failed", "error": f"Worker exited ({code})"})
        except FileExistsError:   # the worker (or a reconciliation) wrote the result
            pass
        start_queued()
    return reap


def start_queued(reap=True):
    """Start the oldest waiting job when a worker place is free and no other worker still waits for the render
    lock. Every admission, every finishing worker and the server's event stream call this; it is cheap when
    nothing waits. Returns the job id started, or None."""
    if not job_root().exists():
        return None
    with _Admission():
        pending = _unfinished()
        for record in pending:
            if record["phase"] == "lost" and record.get("worker_start"):   # its worker ended without a result
                try:
                    sound.atomic_json(job_root() / record["id"] / "result.json", {
                        "state": "failed", "error": "Worker stopped without writing a result. Check the job log and retry."})
                except FileExistsError:
                    pass
        alive = len(_active_jobs())
        waiting = [r for r in pending if r["phase"] == "waiting"]
        if not waiting or alive >= render_job_limit() or any(r["phase"] == "starting" for r in pending):
            return None
        process = _spawn(waiting[0])
    if process is not None and reap:
        Thread(target=_reaper(process, waiting[0]["id"]), daemon=True).start()
    return waiting[0]["id"]


def run_job(project_id, wait=False, performance=None, production=None, audition=None):
    """Render in an isolated job; `production` renders a named Production (or 'legacy') without selecting it.
    `audition` ({start, end} beats) renders only up to the master stage into a disposable folder and returns
    that passage: the edited Production heard exactly, before whole-program loudness and delivery.

    Admission is bounded: an equal unfinished job is returned with `joined` set, a new one waits in the FIFO
    queue (`queued`, with its `position`) until a worker can run it, and past JOB_QUEUE_LIMIT a request is
    refused."""
    if performance is not None:
        paths.identifier(performance)
    if production is not None:
        paths.identifier(production)
        from .production import find
        find(studio.load_source(project_id), production)   # refuse an unknown Production before starting
    p = studio.load(project_id, performance)
    studio.validate(p)
    render_job_limit()   # refuse a malformed MIA_RENDER_JOBS before admitting anything
    record = {"project": p.id, "revision": p.revision, "source": studio.sha(paths.locate(p.id))}
    if performance is not None:
        record["performance"] = performance
    if production is not None:
        record["production"] = production
    if audition is not None:
        if not (0 <= audition["start"] < audition["end"]):
            raise ValueError("A passage needs 0 <= start < end (beats)")
        record["audition"] = {"start": audition["start"], "end": audition["end"]}
    with _Admission():
        pending = [r for r in _unfinished() if r["phase"] != "lost"]
        equal = next((r for r in pending if _request_identity(r) == _request_identity(record)), None)
        if equal is None and len(pending) >= JOB_QUEUE_LIMIT:
            raise ValueError(f"{len(pending)} render jobs are queued or running; at most {JOB_QUEUE_LIMIT} wait at "
                             "once. Wait for one to finish or cancel a queued one, then render again.")
        if equal is None:
            job = "mia-" + uuid.uuid4().hex[:16]
            (job_root() / job).mkdir(parents=True)
            sound.atomic_json(job_root() / job / "job.json", {"id": job, **record, "admitted": time.time()})
    if equal is not None:
        if wait:
            _wait_for(equal["id"])
        return {**job_status(equal["id"]), "joined": True}
    start_queued()
    if wait:
        _wait_for(job)
    return job_status(job)


def process_start(pid):
    """Linux process identity, including PID reuse and terminated children."""
    if type(pid) is not int or pid < 2:
        return None
    try:
        # The command name may contain spaces and parentheses.
        fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
        return fields[19] if fields[0] != "Z" else None
    except (OSError, IndexError):
        return None


def _wait_for(job, interval=0.2):
    """Wait until a job has its result (its worker may be another process's child), starting queued work and
    recording a lost worker on the way."""
    while True:
        status = job_status(job)
        # Finished means the worker is done too: a render's charts are drawn after its result is written.
        if status["state"] not in {"queued", "running"} and not (status.get("charts") == "pending" and _alive(status)):
            return status
        if status["state"] == "queued":
            start_queued(reap=False)
        time.sleep(interval)


def job_status(job):
    """One job's state: queued (with its 1-based `position`), running, passed, review, failed or cancelled."""
    return _job_state(job)


def _job_state(job, order=None):
    folder = job_root() / paths.identifier(job)
    result = json.loads((folder / "job.json").read_text())
    outcome = folder / "result.json"
    if outcome.exists():
        result.update(json.loads(outcome.read_text()))
        if result.get("charts") == "pending" and result.get("worker_start") and not _alive(result):
            result.update(charts="error", charts_error="Chart drawing stopped before it finished. Retry with Draw charts in Review.")
    elif _alive(result):
        # A record from before the queue (no `admitted`) cannot tell waiting from rendering: it says running.
        if (folder / "started.json").exists() or "admitted" not in result:
            result["state"] = "running"
        else:
            result["state"] = "queued"
    elif result.get("worker_start"):
        result.update(state="failed", error="Worker stopped without writing a result. Check the job log and retry.")
    elif "admitted" in result:
        result["state"] = "queued"
    else:
        result.update(state="unknown", error="No completed result or verifiable worker record.")
    if result["state"] == "queued":
        queue = order if order is not None else [r["id"] for r in _unfinished() if r["phase"] in {"waiting", "starting"}]
        result["position"] = queue.index(result["id"]) + 1 if result["id"] in queue else None
    return result


def jobs():
    files = sorted(job_root().glob("*/job.json"), key=lambda f: f.stat().st_mtime, reverse=True)[:25] \
        if job_root().exists() else []
    order = [r["id"] for r in _unfinished() if r["phase"] in {"waiting", "starting"}]
    return [_job_state(f.parent.name, order) for f in files]


def job_cancel(job):
    """Cancel a queued job: it never starts, or its worker, still waiting for the render lock, is stopped before it
    reads anything. A running render is not stopped: its partial run would look like a render."""
    folder = job_root() / paths.identifier(job)
    if not (folder / "job.json").exists():
        raise ValueError(f"Unknown render job {job}")
    with _Admission():
        status = job_status(job)
        if status["state"] == "cancelled":
            return status
        if status["state"] != "queued":
            raise ValueError(f"Only a queued job can be cancelled; {job} is {status['state']}."
                             + (" A running render finishes; render again after it." if status["state"] == "running" else ""))
        sound.atomic_json(folder / "result.json", {"state": "cancelled", "error": "Cancelled before it started."})
        if _alive(status):
            import signal
            try:
                os.killpg(status["worker_pid"], signal.SIGTERM)
            except ProcessLookupError:
                pass
    start_queued()
    return job_status(job)


def audition(p, record, performance):
    """The audition branch of a worker: stages up to master (reusing stored realizations and stages), then an
    exact excerpt of that master stage. Nothing is written to Renders or Review."""
    from . import stage_store
    folder = stage_store.passages_root() / "auditions" / record["id"]
    paths.OUTPUT = folder
    try:
        manifest = studio.render_project(p, performance=performance, production=record.get("production"), until="master")
    finally:
        paths.OUTPUT = None
    stage = next(s for s in manifest["stages"]["stages"] if s["id"] == "master")
    passage = stage_store.excerpt(p, manifest["premaster"], stage["artifact"], record["audition"]["start"], record["audition"]["end"])
    reuse = manifest["stage_reuse"]
    return {"state": "passed", "audition": {
        **passage, "production": manifest["production"], "render_seconds": manifest["render_seconds"],
        "master_request": stage["request"], "stage_reuse": {key: len(reuse.get(key) or []) for key in ("reused", "computed", "corrupt")},
        "exactness": "exact master stage of the current source: a full render of this revision produces the same master stage",
        "not_included": ["loudness normalization (whole-program)", "delivery encoding"]}}


def production_audition(project_id, start, end, production_id=None, performance_id=None):
    """Start an audition job of the current source (the edited Production) for a passage."""
    return run_job(project_id, performance=performance_id, production=production_id, audition={"start": start, "end": end})


def _process_age():
    """Seconds since this process started (its start-up and imports, before the worker runs)."""
    try:
        ticks = int(Path("/proc/self/stat").read_text().rsplit(")", 1)[1].split()[19])
        return round(float(Path("/proc/uptime").read_text().split()[0]) - ticks / os.sysconf("SC_CLK_TCK"), 3)
    except (OSError, ValueError, IndexError):
        return None


def worker(project_id, job, performance=None):
    """Render, analyze and report a job; then draw its Review charts (0.14.1).

    The result is written as soon as the render is verified: audio, analysis and the report page are ready, and
    the result says the charts are pending. Charts (presentation only) are drawn or reused after the render and
    edit locks are released, and the result is updated with their state. `timings` records each phase."""
    record = job_status(job)
    paths.RUN = job
    timings = {"startup": _process_age()}
    clock = time.monotonic()

    def lap(name):
        nonlocal clock
        now = time.monotonic()
        timings[name] = round(now - clock, 3)
        clock = now

    p = None
    try:
        with (job_root() / ".render.lock").open("a") as queue, (paths.locate(project_id).parent / ".mia-edit.lock").open("a") as lock:
            fcntl.flock(queue, fcntl.LOCK_EX)
            fcntl.flock(lock, fcntl.LOCK_SH)
            lap("queue")
            with _Admission():
                if (job_root() / job / "result.json").exists():   # cancelled while it waited for the lock
                    return json.loads((job_root() / job / "result.json").read_text())
                sound.atomic_json(job_root() / job / "started.json", {"started": time.time()})
            p = studio.load(project_id, performance)
            if record["source"] != studio.sha(paths.locate(p.id)) or record["project"] != p.id:
                raise ValueError("Project changed before render")
            if record.get("audition"):
                result = audition(p, record, performance)
            else:
                studio.render_project(p, performance=performance, production=record.get("production"))
                lap("render")
                analysis = studio.analyze(p, charts="defer")
                lap("analysis")
                studio.report(p)
                lap("report")
                result = {"state": "passed" if analysis["passed"] else "review",
                          "analysis": {"passed": analysis["passed"], "loudness": analysis["loudness"]},
                          "candidate": studio.audio_path(p, "preview.mp3").name,
                          "review": str(studio.repdir(p) / "index.html"),
                          "charts": "pending", "timings": dict(timings)}
            sound.atomic_json(job_root() / job / "result.json", result, replace=True)
    except Exception as error:
        result = {"state": "failed", "error": str(error), "timings": timings}
        sound.atomic_json(job_root() / job / "result.json", result, replace=True)
        start_queued()
        return result
    start_queued()   # the render lock is free: the next queued job may start while charts are drawn
    if record.get("audition"):
        return result
    charts = studio.draw_charts(p)
    lap("charts")
    result.update(charts=charts["state"], timings=timings, **({"charts_error": charts["error"]} if charts.get("error") else {}))
    sound.atomic_json(job_root() / job / "result.json", result, replace=True)
    start_queued()
    return result



def library_summary():
    sounds_by_id = sound.sounds()
    variants = sorted(paths.shared_listing("shared:Sounds", "variant-*.json"),
                      key=lambda path: path.stat().st_mtime, reverse=True)
    from .sound_graph_resources import graph_sounds
    return {
        "count": len(sounds_by_id) + len(graph_sounds()),
        "generator_count": len({item.primitive for item in sounds_by_id.values()}),
        "recent": [{"id": file.stem, "name": sounds_by_id[file.stem].name}
                   for file in variants[:5] if file.stem in sounds_by_id],
    }


def recent_sounds():
    return library_summary()["recent"]


def sound_inspect(sound_id):
    return entity(sound.get_sound(sound_id), True)


def sound_preview(sound_id, changes):
    return sound.preview(sound.get_sound(sound_id), changes)


def sound_variant(sound_id, name, changes, revision):
    return entity(sound.variant(sound.get_sound(sound_id), name, changes, revision), True)


def graph_sound_list(project_id=None):
    from .sound_graph_resources import graph_sounds
    return [value.model_dump() for value in graph_sounds(project_id).values()]


def profile_catalog():
    return PROFILES


def dispatch(operation, args):
    """Invoke a registered Core operation; the registry is the source of truth for every client."""
    from .operations import get
    return get(operation).invoke(args)
