# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared audition and provenance for qualified local voice profiles."""
from . import paths, vocal, vocal_takes
from .piper_renderer import SOURCE as PIPER_SOURCE, VOICES as PIPER_VOICES

NAMES = {
    "neutral": "eSpeak NG · Neutral",
    "deep": "eSpeak NG · Deep",
    "bright": "eSpeak NG · Bright",
    "thorsten-medium": "Piper · Thorsten Medium",
    "kerstin-medium": "Piper · Kerstin Medium",
    "chiaki-v1-6": "DiffSinger · Chiaki",
}


ESPEAK_RIGHTS = {
    "engine_license": "GPL-3.0-or-later",
    "model_license": "No trained model. Upstream packaged voice rules and data.",
    "private_use": "Local synthesis permitted under upstream software and data terms.",
    "commercial_use": "The engine license permits commercial operation.",
    "output_terms": "No separate generated-output terms identified in the pinned engine materials. Clear the text and production separately.",
    "redistribution": "Preserve upstream GPL and data notices for any runtime redistribution.",
    "outstanding_permissions": "No bundled runtime. Review individual production rights before release.",
    "qualification": "Native German and English formant speech on CPU. Registers are synthetic profiles.",
}

PIPER_RIGHTS = {
    "engine_license": "GPL-3.0",
    "model_license": "MIT repository designation with model-specific dataset lineage",
    "private_use": "Local synthesis with the pinned weights.",
    "commercial_use": "Exact retrained lineage is on the maintainer's commercial-use list.",
    "output_terms": "Clear source text and output separately. Preserve applicable training-data attribution.",
    "redistribution": "Mia ships no weights. Review the exact weights, model card and dependency notices before redistribution.",
    "outstanding_permissions": "No further voice-specific permissions identified for the pinned lineage and documented uses.",
    "qualification": "Native German CPU speech. Three zero-noise trials repeated PCM and duration.",
}

CHIAKI_RIGHTS = {
    "engine_license": "OpenUtau MIT, OpenVPI DiffSinger Apache-2.0, ONNX Runtime MIT",
    "model_license": "Chiaki Voicebank Terms. Separate bundled vocoder Apache-2.0 with notices.",
    "private_use": "Local use of the original bank under the publisher terms.",
    "commercial_use": "Publisher permits commercial works generated with the voicebank, with credit.",
    "output_terms": "Credit Vocal: Chiaki. Publisher terms apply to generated output, including restrictions on impersonation and downstream model use.",
    "redistribution": "Standalone redistribution of the voicebank is prohibited. Retain separate vocoder license and notices.",
    "outstanding_permissions": "Release and listening approval for Mia recordings are pending.",
    "qualification": "German headless CPU singing and independent ensemble stems. Tested MIDI bounds come from the private study.",
}


def entries():
    rows = []
    for capability in vocal.capabilities():
        engine = capability["id"]
        profiles = PIPER_VOICES if engine == "piper" else capability["profiles"]
        for profile in profiles:
            available = capability["available"] and profile in capability["profiles"]
            metadata = {
                "id": f"{engine}-{profile}", "name": NAMES[profile], "engine": engine,
                "profile": profile, "languages": capability["languages"], "delivery": capability["delivery"],
                "available": available, "entity_type": "voice", "owner": "Shared",
                "availability_note": capability["error"] or capability.get("profile_errors", {}).get(profile, ""),
                "validated_pitch_midi": None,
            }
            if engine == "diffsinger":
                metadata.update(model_revision="1.6 · e45b105", validated_pitch_midi=[45,70], rights=CHIAKI_RIGHTS.copy(),
                                license="Chiaki Voicebank Terms", attribution="Vocal: Chiaki",
                                source="https://chiaki.ch/character/chiaki",
                                installation="Local Chiaki v1.6 and the CPU OpenUtau runner. Set MIA_DIFFSINGER_HOME.")
            elif engine == "piper":
                metadata.update(model_revision="7d19129", license="MIT model repository, model-specific lineage",
                                attribution=PIPER_VOICES[profile][2], source=PIPER_SOURCE, rights=PIPER_RIGHTS.copy(),
                                installation="Piper 1.8.0 and exact ONNX/config files. Set MIA_PIPER_PYTHON and MIA_PIPER_MODELS.")
            else:
                metadata.update(model_revision=None, license="GPL-3.0-or-later engine and packaged voice data",
                                attribution=None, source="https://github.com/espeak-ng/espeak-ng", rights=ESPEAK_RIGHTS.copy(),
                                installation="Local libespeak-ng1 and espeak-ng-data packages.")
            if profile == "kerstin-medium":
                metadata["rights"]["output_terms"] = (
                    "Preserve credit for Cori Samuel, reader 92, and Hi-Fi TTS (CC BY 4.0)."
                )
            if profile == "thorsten-medium":
                metadata["rights"]["output_terms"] = (
                    "Thorsten German recordings and the rdh base are CC0. Clear the text and production separately."
                )
            rows.append(metadata)
    return rows


def preview_path(checksum):
    if not isinstance(checksum, str) or not vocal_takes.SHA.fullmatch(checksum):
        raise ValueError("Invalid voice preview checksum")
    return paths.resolve(f"studio:.cache/mia/voice-previews/{checksum}.wav")


def audition(voice_id):
    entry = next((row for row in entries() if row["id"] == voice_id), None)
    if entry is None:
        raise ValueError("Unknown shared voice profile")
    if not entry["available"]:
        raise ValueError(entry["availability_note"])
    voice = vocal.Voice(id=entry["id"], name=entry["name"], renderer=entry["engine"], profile=entry["profile"])
    phrase = vocal.Phrase(id="voice-audition", start=0, duration=5, language="de", text="Guten Tag.")
    if "sung" in entry["delivery"]:
        syllables = [
            {"id":"gu", "text":"Gu", "ipa":["ɡ","uː"]},
            {"id":"ten", "text":"ten", "ipa":["t","ə","n"]},
            {"id":"tag", "text":"Tag", "ipa":["t","a","k"]},
        ]
        notes = [
            {"id":"n1", "syllable":"gu", "beat":1, "duration":0.5, "pitch":62},
            {"id":"n2", "syllable":"ten", "beat":1.5, "duration":0.5, "pitch":65},
            {"id":"n3", "syllable":"tag", "beat":2, "duration":1.5, "pitch":69},
        ]
        phrase = vocal.Phrase.model_validate(
            {**phrase.model_dump(), "delivery":"sung", "melody":{"syllables":syllables,"notes":notes}}
        )
    _, info = vocal.synthesize(voice, phrase, tempo=85)
    wav = vocal_takes.cache_path(info["cache_key"]).read_bytes()
    identity = vocal_takes.digest(wav)
    if identity != info["wav_sha256"]:
        raise ValueError("Voice audition changed during rendering. Try again.")
    vocal_takes.put(preview_path(identity), wav)
    return {"name": entry["name"], "audio": {"voice_preview":identity},
            "attribution": entry["attribution"], "sha256":identity}
