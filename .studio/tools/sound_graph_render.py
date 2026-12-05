# SPDX-License-Identifier: GPL-3.0-or-later
"""Cache, verify and serve graph previews without touching the legacy renderer."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

import numpy as np
import soundfile as sf

from . import paths
from .mia_sound import METHOD, atomic_json, digest, preview_versions
from .sound_graph import SAMPLE_RATE
from .sound_graph_compile import compile_graph

HASH = re.compile(r"[0-9a-f]{64}")
EXECUTION = "mia-faust-graph-v1"
TIMEOUT = 18


def checksum(data):
    return hashlib.sha256(data).hexdigest()


def preview_folder(key):
    if not HASH.fullmatch(key):
        raise ValueError("Invalid graph preview key")
    return paths.resolve(f"studio:.cache/mia/graph-previews/{key}")


def cached(folder):
    try:
        result = json.loads((folder / "render.json").read_text())
        if (result["key"] == folder.name
                and checksum((folder / "audio.wav").read_bytes()) == result["sha256"]
                and checksum((folder / "graph.dsp").read_bytes()) == result["dsp_sha256"]):
            return result
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return None


def audio_file(key):
    folder = preview_folder(key)
    if cached(folder) is None:
        raise ValueError("Graph preview is missing or damaged. Render it again.")
    return folder / "audio.wav"


def render_graph(graph):
    if isinstance(graph, dict) and graph.get("schema_version") == 2:
        from .native_instruments import preview
        return preview(graph)
    compiled = compile_graph(graph)
    source = compiled["source"].encode()
    dsp_sha256 = checksum(source)
    version, scipy_version = preview_versions()
    frames = round(compiled["graph"]["duration"] * SAMPLE_RATE)
    settings = {
        "execution": EXECUTION, "revision": compiled["revision"], "dsp_sha256": dsp_sha256,
        "sample_rate": SAMPLE_RATE, "frames": frames, "channels": 1, "block_frames": 512,
        "dawdreamer": version, "scipy": scipy_version, "numpy": np.__version__,
        "libsndfile": sf.__libsndfile_version__, "analysis_method": METHOD,
    }
    key = digest(settings)
    folder = preview_folder(key)
    if hit := cached(folder):
        return hit
    folder.parent.mkdir(parents=True, exist_ok=True)
    with (folder.parent / "render.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ValueError("Another graph preview is running. Retry after it completes.") from error
        if hit := cached(folder):
            return hit
        with tempfile.TemporaryDirectory(dir=folder.parent) as temp:
            scratch = Path(temp)
            (scratch / "graph.dsp").write_bytes(source)
            env = dict(os.environ, OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", MKL_NUM_THREADS="1")
            try:
                status = subprocess.run(
                    [sys.executable, "-m", "tools.sound_graph_worker", str(scratch), str(frames)],
                    cwd=Path(__file__).resolve().parents[1], env=env, capture_output=True,
                    text=True, timeout=TIMEOUT,
                )
            except subprocess.TimeoutExpired as error:
                raise ValueError(f"Graph compilation or rendering exceeded {TIMEOUT} seconds") from error
            if status.returncode:
                error = status.stderr.strip().splitlines()
                detail = error[-1][:400] if error else "CPU or memory limit reached"
                raise ValueError(f"Graph preview failed: {detail}")
            analysis = json.loads((scratch / "analysis.json").read_text())
            pcm, _ = sf.read(scratch / "audio.wav", dtype="int32")
            audio_hash = checksum((scratch / "audio.wav").read_bytes())
            result = {
                **settings, **analysis, "key": key, "duration": frames / SAMPLE_RATE,
                "sha256": audio_hash, "pcm_sha256": checksum(pcm.astype("<i4", copy=False).tobytes()),
                "source": compiled["source"], "graph": compiled["graph"],
                "audio": {"graph_preview": key},
            }
            folder.mkdir(exist_ok=True)
            for name in ("audio.wav", "graph.dsp"):
                os.replace(scratch / name, folder / name)
            atomic_json(folder / "render.json", result, replace=True)
    return result
