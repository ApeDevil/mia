# SPDX-License-Identifier: GPL-3.0-or-later
"""Optional German Piper voices with pinned, independently reviewed lineage."""
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import subprocess

ENGINE = "piper"
SOURCE = "https://huggingface.co/rhasspy/piper-voices/tree/7d1912925c997866f80a3948d2122926c87a6058"
VOICES = {
    "thorsten-medium": (
        "fd270eb3d1ebf91d763f8a0f949b1b1bebdfefaea18c3aaf8577dd34536e064f",
        "e5bb7410dcbbcc0be6f4544f6bc66612b315ab5cb3099ec44bb46d860bc7cca9",
        "Thorsten Voice (CC0), fine-tuned from rdh (CC0)",
    ),
    "kerstin-medium": (
        "c56d70475fb99248a20e60dafbcd107475e60d7e01deec18ba65201d288d015d",
        "cf620f4fa16400f7e49d16b08fda3979d50f12d245870c0657e3b2e7ebf05081",
        "Kerstin (CC0), fine-tuned from Hi-Fi TTS reader 92, Cori Samuel (CC BY 4.0)",
    ),
}


def installation():
    executable = os.environ.get("MIA_PIPER_PYTHON")
    models = os.environ.get("MIA_PIPER_MODELS")
    if not executable or not models or not os.access(executable, os.X_OK):
        raise ValueError("Set MIA_PIPER_PYTHON to the optional Piper virtualenv's Python and MIA_PIPER_MODELS to local models")
    return executable, Path(models).expanduser().resolve()


def model_path(folder, profile):
    path = folder / f"de_DE-{profile}.onnx"
    if not path.is_file() or not path.with_suffix(".onnx.json").is_file():
        raise ValueError(f"Missing pinned Piper model or config for {profile}")
    return path


@lru_cache(maxsize=8)
def checksum(path, size, modified):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def file_hash(path):
    stat = path.stat()
    return checksum(path, stat.st_size, stat.st_mtime_ns)


def verified_model(folder, profile):
    path = model_path(folder, profile)
    weight, config, _ = VOICES[profile]
    if file_hash(path) != weight or file_hash(path.with_suffix(".onnx.json")) != config:
        raise ValueError(f"Piper model and config must match the qualified {profile} revision")
    return path


def worker(executable, path=None, request=None):
    command = [executable, "-I", str(Path(__file__).with_name("piper_worker.py"))]
    if path is not None:
        command.append(str(path))
    try:
        result = subprocess.run(command, input=json.dumps(request).encode(),
                                capture_output=True, check=True, timeout=30)
    except subprocess.TimeoutExpired as exc:
        raise ValueError("Optional Piper worker exceeded 30 seconds") from exc
    except subprocess.CalledProcessError as exc:
        detail = exc.stderr.decode(errors="replace").strip().splitlines()
        raise ValueError("Optional Piper worker failed: " + (detail[-1] if detail else str(exc.returncode))) from exc
    return result.stdout


class PiperRenderer:
    def describe(self):
        profiles = []
        failures = {}
        error = None
        try:
            executable, folder = installation()
            for profile in VOICES:
                try:
                    verified_model(folder, profile)
                except (ValueError, OSError) as exc:
                    failures[profile] = str(exc)
                    continue
                profiles.append(profile)
            if not profiles:
                raise ValueError("; ".join(failures.values()))
            worker(executable)
        except (ValueError, OSError) as exc:
            error = str(exc)
        return {"id": ENGINE, "available": error is None, "error": error,
                "languages": ["de"], "profiles": profiles or sorted(VOICES), "profile_errors": failures,
                "delivery": ["spoken"], "sample_rates": [48000], "hardware": "CPU",
                "model_required": True, "phoneme_input": False, "explicit_midi_pitch": False,
                "exact_duration": False, "expression": ["words_per_minute", "profile"]}

    def validate(self, voice, phrase):
        if voice.profile not in VOICES or phrase.delivery != "spoken" or phrase.language != "de":
            raise ValueError("Piper requires thorsten-medium or kerstin-medium and German spoken delivery")
        if "[[" in phrase.text:
            raise ValueError("Piper phrases accept plain text without phoneme markup")

    def fingerprint(self, voice):
        executable, folder = installation()
        verified_model(folder, voice.profile)
        weight, config, attribution = VOICES[voice.profile]
        return {"engine": ENGINE, "model": voice.profile, "source": SOURCE,
                "model_sha256": weight, "config_sha256": config, "attribution": attribution,
                **json.loads(worker(executable))}

    def settings(self, voice, phrase, *, tempo=None):
        return {"text": phrase.text, "profile": voice.profile,
                "length_scale": 155 / phrase.words_per_minute, "noise_scale": 0.0, "noise_w_scale": 0.0}

    def render_native(self, request):
        executable, folder = installation()
        return worker(executable, model_path(folder, request["profile"]), request)
