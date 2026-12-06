# SPDX-License-Identifier: GPL-3.0-or-later
"""Read one render's verified layout. The browser verifies WAV bytes before decoding."""
import math
import re
from pathlib import PurePosixPath

from . import mia_review, paths, studio

PCM_BUDGET = 256 * 1024 * 1024
CHECKSUM = re.compile(r"[0-9a-f]{64}")


def audio_file(project, run, name):
    if name.startswith("bus-") or not name.endswith(".wav"):
        raise ValueError("Monitoring requires an individual rendered WAV stem")
    return mia_review.archived_audio(project, run, "Stems", name)


def manifest(project_id, run=None):
    """Describe frame-aligned post-track stems from one owner-scoped render."""
    import soundfile as sf

    if run is not None:
        paths.identifier(run)
    project = studio.load(project_id)
    run = mia_review.default_run(project, run)
    record = mia_review.manifest(project, run)
    if not record or record.get("project_revision") is None:
        raise ValueError("Choose a finished render with a production manifest")
    sample_rate, duration = record.get("sample_rate"), record.get("duration")
    if type(sample_rate) is not int or sample_rate < 8000 or sample_rate > 192000:
        raise ValueError("The render has no supported sample rate")
    if type(duration) not in (int, float) or not math.isfinite(duration) or duration <= 0:
        raise ValueError("The render has no valid duration")
    frames = round(duration * sample_rate)
    if frames < 1:
        raise ValueError("The render has no playable frames")
    info = record.get("monitor_layout")
    if info is not None:
        if not isinstance(info, dict) or info.get("origin_frames") != 0:
            raise ValueError("Only aligned stems with timeline origin zero can be monitored")
        labels = {item["id"]: item for item in info["tracks"]}
    else:
        if not isinstance(record.get("stems"), str) or not record["stems"].startswith("post-track-effects, post-pan/expression;"):
            raise ValueError("The render does not declare Mia's aligned track-stem format")
        labels = {track.id: {"name": track.name, "bus": track.bus,
                            "kind": "vocal" if hasattr(track, "voice") else "instrumental"} for track in project.tracks}
    stems = []
    folder = mia_review.render_path(project, run)
    for relative, digest in sorted((record.get("outputs") or {}).items()):
        path = PurePosixPath(relative)
        if path.parent.as_posix() != "Stems" or path.suffix != ".wav" or path.stem.startswith("bus-"):
            continue
        if not isinstance(digest, str) or not CHECKSUM.fullmatch(digest):
            raise ValueError(f"{path.name} has no indexed checksum")
        try:
            file = mia_review.archived_audio(project, run, "Stems", path.name, record=record, folder=folder)
            wav = sf.info(file)
        except (FileNotFoundError, sf.LibsndfileError) as error:
            raise ValueError(f"Missing or unreadable stem {path.name}. Use the master or rerender.") from error
        if wav.format not in {"WAV", "WAVEX"} or (wav.samplerate, wav.channels, wav.frames) != (sample_rate, 2, frames):
            raise ValueError(f"{path.name} has incompatible length, rate, or channel count")
        label = labels.get(path.stem, {})
        stems.append({"id": path.stem, "name": label.get("name", path.stem), "bus": label.get("bus"),
                      "kind": label.get("kind"), "sha256": digest, "decoded_bytes": frames * 2 * 4,
                      "audio": {"project": project.id, "monitor_stem": path.name, **({"archive": run} if run else {})}})
    if not stems or (info is not None and set(labels) != {stem["id"] for stem in stems}):
        raise ValueError("The render is missing its declared track stems. Choose another render or rerender with stems.")
    spec = paths.locate(project_id)
    source = mia_review.production_state(project, record, {}, studio.sha(spec), spec)
    return {"project": project.id, "title": project.title, "run": run, "revision": source["revision"],
            "source": source["source_revision"], "current": source["current"], "sample_rate": sample_rate,
            "frames": frames, "channels": 2, "origin_frames": 0, "duration": frames / sample_rate,
            "pcm_budget": PCM_BUDGET, "stems": stems}
