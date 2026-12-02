# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared Mia operations. Projects remain authoritative in Composition/project.json."""
import fcntl
import json
import os
import tempfile
import shutil
import subprocess
import uuid
from threading import Thread
from collections import Counter
from pathlib import Path

from pydantic import TypeAdapter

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


def project_info(project_id):
    from .composition_ops import inspect
    from .composition import execution
    status = inspect(project_id)
    p = studio.read_project(json.dumps(status["project"]))
    root = paths.project_dir(p)
    candidate = paths.audio_path(p, "preview.mp3")
    media = [f for f in paths.audio_files(p) if f.suffix in {".mp3", ".wav", ".flac"}]
    render_manifest = paths.repdir(p) / "render.json"
    manifest = json.loads(render_manifest.read_text()) if render_manifest.is_file() else {}
    rendered = manifest.get("project_revision")
    render_hash = manifest.get("source_checksums", {}).get(str(paths.locate(p.id).relative_to(paths.ROOT)))
    return {**status, "execution_tracks": [track.model_dump() for track in execution(p).tracks],
            "rendered_revision": rendered, "render_stale": rendered is not None and (rendered != p.revision or bool(render_hash and render_hash != status["revision"])),
            "description": (root / "Notes.md").read_text()[:3600] if (root / "Notes.md").is_file() else "",
            "assets": list(paths.registry(p).values()),
            "sessions": [str(f.relative_to(root)) for f in sorted((root / "Sessions/Ardour").glob("*/*.ardour"))],
            "experiments": [f.name for f in sorted((root / "Experiments").iterdir())] if (root / "Experiments").is_dir() else [],
            "review": str(root / "Review/index.html") if (root / "Review/index.html").is_file() else None,
            "candidate": candidate.name if candidate.is_file() else None,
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


def run_job(project_id, wait=False):
    p = studio.load(project_id)
    studio.validate(p)
    job = "mia-" + uuid.uuid4().hex[:16]
    folder = job_root() / job
    folder.mkdir(parents=True)
    record = {"id": job, "project": p.id, "revision": p.revision,
              "source": studio.sha(paths.locate(p.id))}
    sound.atomic_json(folder / "job.json", record)
    with (folder / "output.log").open("wb") as fd:
        try:
            process = subprocess.Popen([str(paths.ROOT / "music"), "mia-worker", p.id, job],
                                       stdin=subprocess.DEVNULL, stdout=fd, stderr=fd, start_new_session=True)
        except OSError as error:
            sound.atomic_json(folder / "result.json", {"state": "failed", "error": str(error)})
            return job_status(job)
    started = process_start(process.pid)
    if started is not None:
        sound.atomic_json(folder / "job.json", {**record, "worker_pid": process.pid, "worker_start": started},
                          replace=True)
    def reap():
        code = process.wait()
        outcome = folder / "result.json"
        if not outcome.exists():
            sound.atomic_json(outcome, {"state": "failed", "error": f"Worker exited ({code})"})

    if wait:
        reap()
    else:
        Thread(target=reap, daemon=True).start()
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


def job_status(job):
    folder = job_root() / paths.identifier(job)
    result = json.loads((folder / "job.json").read_text())
    outcome = folder / "result.json"
    if outcome.exists():
        result.update(json.loads(outcome.read_text()))
    elif result.get("worker_start") and process_start(result.get("worker_pid")) == result["worker_start"]:
        result["state"] = "running"
    elif result.get("worker_start"):
        result.update(state="failed", error="Worker stopped without writing a result. Check the job log and retry.")
    else:
        result.update(state="unknown", error="No completed result or verifiable worker record.")
    return result


def jobs():
    return [job_status(f.parent.name) for f in sorted(job_root().glob("*/job.json"),
            key=lambda f: f.stat().st_mtime, reverse=True)][:25]


def worker(project_id, job):
    record = job_status(job)
    paths.RUN = job
    try:
        with (job_root() / ".render.lock").open("a") as queue, (paths.locate(project_id).parent / ".mia-edit.lock").open("a") as lock:
            fcntl.flock(queue, fcntl.LOCK_EX)
            fcntl.flock(lock, fcntl.LOCK_SH)
            p = studio.load(project_id)
            if record["source"] != studio.sha(paths.locate(p.id)) or record["project"] != p.id:
                raise ValueError("Project changed before render")
            studio.render_project(p)
            analysis = studio.analyze(p)
            studio.report(p)
            result = {"state": "passed" if analysis["passed"] else "review",
                      "analysis": {"passed": analysis["passed"], "loudness": analysis["loudness"]},
                      "candidate": studio.audio_path(p, "preview.mp3").name,
                      "review": str(studio.repdir(p) / "index.html")}
    except Exception as error:
        result = {"state": "failed", "error": str(error)}
    sound.atomic_json(job_root() / job / "result.json", result, replace=True)
    return result



def library_summary():
    sounds_by_id = sound.sounds()
    variants = sorted(paths.resolve("shared:Sounds").glob("variant-*.json"),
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


def dispatch(operation, args):
    def inspect(sound_id):
        return entity(sound.get_sound(sound_id), True)

    operations = {
        "library": library, "coverage": coverage, "library_summary": library_summary,
        "projects": projects, "project": project_info,
        "create": workspace.create_project, "assets": assets, "sound": inspect,
        "preview": lambda sound_id, changes: sound.preview(sound.get_sound(sound_id), changes),
        "variant": lambda sound_id, name, changes, revision: entity(
            sound.variant(sound.get_sound(sound_id), name, changes, revision), True),
        "experiments": experiments, "sweep": experiment, "masters": workspace.list_masters,
        "add_sound": add_sound, "graph_sample_assign": graph_sample_assign, "render": run_job, "jobs": jobs, "job": job_status,
        "profiles": lambda: PROFILES, "recent_sounds": recent_sounds,
    }
    from .composition_ops import OPERATIONS
    from .mia_review import production_review, project_catalog
    from .stem_monitor import manifest as stem_monitor_manifest
    operations.update(production_review=production_review, project_catalog=project_catalog,
                      stem_monitor_manifest=stem_monitor_manifest)
    operations.update(OPERATIONS)
    if isinstance(operation, str) and operation.startswith("audio_"):
        from .audio_assets import list_audio
        from .audio_instruments import audio_instrument_create, audio_instrument_replace
        from .audio_analysis import audio_measure, audio_waveform
        from .audio_recipes import materialize_audio

        from .audio_segments import audio_segments, audio_segments_edit, audio_slice_sample

        operations.update(audio_segments=audio_segments, audio_segments_edit=audio_segments_edit,
                          audio_slice_sample=audio_slice_sample)
        operations.update(audio_list=list_audio, audio_waveform=audio_waveform, audio_measure=audio_measure,
                          audio_transform=materialize_audio, audio_instrument_create=audio_instrument_create,
                          audio_instrument_replace=audio_instrument_replace)
    from .graph_instruments import graph_instrument_create, graph_instrument_replace, graph_instrument_revisions
    operations.update(graph_instrument_create=graph_instrument_create, graph_instrument_replace=graph_instrument_replace,
                      graph_instrument_revisions=graph_instrument_revisions)
    from .sound_graph_compile import compile_graph, registry
    from .sound_graph_render import render_graph
    operations.update(graph_registry=registry, graph_compile=compile_graph, graph_render=render_graph)
    from .sound_graph_store import graph_fork, graph_inspect, graph_list, graph_save
    operations.update(graph_list=graph_list, graph_inspect=graph_inspect, graph_save=graph_save,
                      graph_fork=graph_fork)
    from .sound_graph_resources import (graph_preset_list, graph_preset_save, graph_sound_save, graph_sounds, graph_sound_inspect,
                                       graph_sound_preview, graph_sweep)
    operations.update(graph_preset_list=graph_preset_list, graph_preset_save=graph_preset_save, graph_sound_save=graph_sound_save,
                      graph_sounds=lambda project_id=None: [value.model_dump() for value in graph_sounds(project_id).values()],
                      graph_sound_preview=graph_sound_preview, graph_sound_inspect=graph_sound_inspect, graph_sweep=graph_sweep)
    from .vocal import capabilities
    from .voice_library import audition
    operations["vocal_capabilities"] = capabilities
    operations["voice_audition"] = audition
    if operation not in operations:
        raise ValueError(f"Unknown Mia operation {operation}")
    return operations[operation](**args)
