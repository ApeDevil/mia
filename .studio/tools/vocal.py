# SPDX-License-Identifier: GPL-3.0-or-later
"""Engine-independent vocal intent and an optional local speech renderer."""
import hashlib
import io
import json
import math
import os
import subprocess
import sys
import sysconfig
import tempfile
from functools import lru_cache
from pathlib import Path
from typing import Literal

import numpy as np
import soundfile as sf
from pydantic import Field, field_validator, model_validator

from . import vocal_takes
from .model import MixTrack, Strict
from .piper_renderer import ENGINE as PIPER_ENGINE, PiperRenderer
from .singing import ENGINE as SINGING_ENGINE, DiffSingerRenderer, Melody, Syllable

RATE = 48000
ENGINE = "espeak-ng"
PROFILES = {"neutral": 50, "deep": 31, "bright": 62}
LANGUAGES = {"de": "de", "en": "en-us"}
ID = r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$"
SHA = r"^[a-f0-9]{64}$"
LANGUAGE = r"^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$"


def plain_vocal_text(value):
    if not value.strip() or any(ord(char) < 32 and char not in "\n\t" for char in value):
        raise ValueError("Vocal text must be nonempty, plain UTF-8 text")
    return value


class VocalLyrics(Strict):
    id: str = Field(pattern=ID)
    language: str = Field(pattern=LANGUAGE)
    text: str = Field(min_length=1, max_length=1000)
    syllables: list[Syllable] = Field(min_length=1, max_length=128)

    @field_validator("text")
    @classmethod
    def plain_text(cls, value):
        return plain_vocal_text(value)

    @model_validator(mode="after")
    def unique_syllables(self):
        if len({item.id for item in self.syllables}) != len(self.syllables):
            raise ValueError("Duplicate shared syllable identity")
        return self


class EnsemblePart(Strict):
    track: str = Field(pattern=ID)
    role: Literal["soprano", "alto", "tenor", "bass"] | None = None


class VocalEnsemble(Strict):
    id: str = Field(pattern=ID)
    name: str = Field(min_length=1, max_length=100)
    parts: list[EnsemblePart] = Field(min_length=1, max_length=32)
    bus: Literal["classical", "electronic"]
    gain_db: float = Field(default=0.0, ge=-80, le=12)


class Voice(Strict):
    id: str = Field(pattern=ID)
    name: str = Field(min_length=1, max_length=100)
    renderer: str = Field(default=ENGINE, pattern=ID)
    profile: str = Field(default="neutral", pattern=ID)


class Phrase(Strict):
    id: str = Field(pattern=ID)
    start: float = Field(ge=0)
    duration: float = Field(gt=0)
    language: str = Field(pattern=LANGUAGE)
    text: str | None = Field(default=None, min_length=1, max_length=1000, exclude_if=lambda value: value is None)
    delivery: Literal["spoken", "sung", "whispered"] = "spoken"
    words_per_minute: int = Field(default=155, strict=True, ge=80, le=300)

    melody: Melody | None = Field(default=None, exclude_if=lambda value: value is None)
    lyrics: str | None = Field(default=None, pattern=ID, exclude_if=lambda value: value is None)
    pronunciation: dict[str, list[str]] = Field(default_factory=dict, max_length=128, exclude_if=lambda value: not value)
    retained_take: str | None = Field(default=None, pattern=SHA, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def validate_melody_window(self):
        if self.lyrics is not None:
            if self.text is not None or self.melody is None or self.melody.syllables:
                raise ValueError("A shared lyric uses a melody without inline text or syllables")
        elif self.text is None or self.pronunciation:
            raise ValueError("Provide inline text, or a shared lyric for pronunciation overrides")
        elif self.melody is not None and not self.melody.syllables:
            raise ValueError("An inline melody requires authored syllables")

        if self.melody is not None:
            if self.delivery != "sung":
                raise ValueError("Only sung phrases can contain a melody")
            from decimal import Decimal

            last = self.melody.notes[-1]
            if Decimal(str(last.beat)) + Decimal(str(last.duration)) > Decimal(str(self.duration)):
                raise ValueError("Vocal note exceeds its phrase duration")
        return self

    @field_validator("text")
    @classmethod
    def plain_text(cls, value):
        return plain_vocal_text(value) if value is not None else None


class PerformedPhrase(Phrase):
    """A phrase with the realized expression of a Performance: engine input only, never written to the score.

    `retained_take` here is the take selected for this phrase's *effective* synthesis intent (a project
    `take_selections` entry, Mia 0.10), or None. `neutral_take` is the authored phrase's own retained take,
    carried only as evidence that it does not apply to this expression."""
    expression: dict
    neutral_take: str | None = Field(default=None, pattern=SHA, exclude_if=lambda value: value is None)


def authored_phrase(phrase):
    """The phrase without a Performance's realized expression, with its own authored take."""
    if isinstance(phrase, PerformedPhrase):
        value = phrase.model_dump(exclude={"expression", "neutral_take", "retained_take"})
        if phrase.neutral_take is not None:
            value["retained_take"] = phrase.neutral_take
        return Phrase.model_validate(value)
    return phrase


def resolve_phrase(phrase, lyric):
    if lyric.language != phrase.language:
        raise ValueError(f"Shared lyric {lyric.id} has a different language")
    used = {note.syllable for note in phrase.melody.notes}
    available = {item.id for item in lyric.syllables}
    if used - available or set(phrase.pronunciation) - used:
        raise ValueError(f"Unknown or unused syllable in phrase {phrase.id}")
    syllables = [
        Syllable.model_validate({**item.model_dump(), "ipa": phrase.pronunciation.get(item.id, item.ipa)})
        for item in lyric.syllables if item.id in used
    ]
    melody = Melody(syllables=syllables, notes=phrase.melody.notes)
    return phrase.model_copy(update={"text": lyric.text, "melody": melody, "lyrics": None, "pronunciation": {}})



class VocalTrack(MixTrack):
    id: str = Field(pattern=ID)
    voice: str = Field(pattern=ID)
    phrases: list[Phrase] = Field(min_length=1, max_length=128)

    @model_validator(mode="after")
    def nonoverlapping(self):
        from decimal import Decimal

        end = Decimal(0)
        for phrase in sorted(self.phrases, key=lambda p: p.start):
            onset = Decimal(str(phrase.start))
            if onset < end:
                raise ValueError("Vocal phrase windows overlap on one track")
            end = onset + Decimal(str(phrase.duration))
        return self


class EspeakRenderer:
    """The adapter implements validation, discovery, fingerprinting and native synthesis."""
    languages = LANGUAGES
    profiles = PROFILES
    delivery = {"spoken"}

    def describe(self):
        try:
            self.fingerprint()
            available, error = True, None
        except (OSError, ValueError) as exc:
            available, error = False, str(exc)
        return {"id": ENGINE, "available": available, "error": error,
                "languages": sorted(self.languages), "profiles": sorted(self.profiles),
                "delivery": sorted(self.delivery), "sample_rates": [RATE], "hardware": "CPU",
                "model_required": False, "phoneme_input": False, "explicit_midi_pitch": False,
                "exact_duration": False, "expression": ["words_per_minute", "profile"]}

    def validate(self, voice, phrase):
        if voice.profile not in self.profiles:
            raise ValueError(f"Unknown {ENGINE} profile: {voice.profile}")
        if phrase.delivery not in self.delivery:
            raise ValueError(f"{ENGINE} supports spoken delivery only; {phrase.delivery} is unavailable")
        if phrase.language not in self.languages:
            raise ValueError(f"{ENGINE} has no Mia mapping for {phrase.language}")

    def fingerprint(self, voice=None):
        return fingerprint()

    def settings(self, voice, phrase, *, tempo=None):
        return {"text": phrase.text, "language": self.languages[phrase.language],
                "words_per_minute": phrase.words_per_minute, "pitch_setting": self.profiles[voice.profile]}

    def render_native(self, request):
        return worker(*locate_runtime(), request)


RENDERERS = {
    ENGINE: EspeakRenderer(),
    PIPER_ENGINE: PiperRenderer(),
    SINGING_ENGINE: DiffSingerRenderer(),
}


def renderer(voice):
    try:
        return RENDERERS[voice.renderer]
    except KeyError as exc:
        raise ValueError(f"No registered vocal renderer: {voice.renderer}") from exc


def capabilities():
    """Each voice engine as its own discovery finds it. In an image without the vocal add-on (#105) every row also
    says so: `addon` records the missing add-on and an unavailable engine's error leads with how to install it."""
    from .runtime_identity import addon, image_profile, missing_addon_note
    rows = [engine.describe() for engine in RENDERERS.values()]
    installed = addon("vocal")
    if installed is None:
        return rows
    note = missing_addon_note("vocal")
    for row in rows:
        row["addon"] = {"name": "vocal", "installed": installed, "profile": image_profile()}
        if note and not row["available"]:
            row["error"] = f"{note} ({row['error']})" if row["error"] else note
    return rows


def validate_request(voice, phrase):
    renderer(voice).validate(voice, phrase)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def locate_runtime():
    multiarch = sysconfig.get_config_var("MULTIARCH")
    base = Path("/usr/lib") / (multiarch or "")
    library = Path(os.environ.get("MIA_ESPEAK_LIBRARY", str(base / "libespeak-ng.so.1")))
    data = Path(os.environ.get("MIA_ESPEAK_DATA", str(base / "espeak-ng-data")))
    if not library.is_file():
        raise ValueError("Optional eSpeak NG library missing. Install libespeak-ng1 or set MIA_ESPEAK_LIBRARY.")
    if data.name != "espeak-ng-data" or not all((data / name).is_file() for name in ("phontab", "de_dict", "en_dict")):
        raise ValueError("Optional German/English eSpeak NG data missing. Install espeak-ng-data or set MIA_ESPEAK_DATA.")
    return library.resolve(), data.resolve()


def worker(library, data, request):
    command = [sys.executable, str(Path(__file__).with_name("espeak_worker.py")), str(library), str(data.parent)]
    try:
        result = subprocess.run(command, input=json.dumps(request).encode(), capture_output=True, timeout=30)
    except subprocess.TimeoutExpired as exc:
        raise ValueError("Vocal renderer exceeded 30 seconds") from exc
    if result.returncode:
        detail = result.stderr.decode(errors="replace").strip().splitlines()
        raise ValueError("eSpeak NG failed: " + (detail[-1] if detail else f"exit {result.returncode}"))
    return result.stdout


@lru_cache(maxsize=4)
def runtime_info(library, data, signatures, library_signature):
    hashes = hashlib.sha256()
    for name, _, _ in signatures:
        name = Path(name)
        hashes.update(name.relative_to(data).as_posix().encode() + b"\0")
        hashes.update(bytes.fromhex(digest(name.read_bytes())))
    return {**json.loads(worker(library, data, None)),
            "engine": ENGINE, "library_sha256": digest(library.read_bytes()),
            "voice_data_sha256": hashes.hexdigest(), "model": None,
            "software_license": "GPL-3.0-or-later",
            "source": "https://github.com/espeak-ng/espeak-ng"}


def fingerprint():
    library, data = locate_runtime()
    files = tuple((str(f), f.stat().st_size, f.stat().st_mtime_ns) for f in sorted(data.rglob("*")) if f.is_file())
    stat = library.stat()
    return runtime_info(library, data, files, (stat.st_size, stat.st_mtime_ns))


def normalize(pcm, source_rate):
    from scipy.signal import resample_poly

    if pcm.ndim != 1 or not len(pcm) or not np.isfinite(pcm).all() or not np.any(pcm):
        raise ValueError("Invalid or silent vocal PCM")
    divisor = math.gcd(RATE, source_rate)
    converted = resample_poly(pcm, RATE // divisor, source_rate // divisor).astype("float32")
    peak = float(np.max(np.abs(converted)))
    if peak >= 1:
        converted *= .98 / peak
    return converted


def performance_intent(voice, request):
    """Identify a performance independently of the workstation runtime."""
    return vocal_takes.digest(vocal_takes.canonical([1, voice.renderer, voice.profile, request, RATE]))


def synthesize(voice, phrase, *, use_cache=True, refresh=False, tempo=None, project=None):
    import scipy

    engine = renderer(voice)
    engine.validate(voice, phrase)
    request = engine.settings(voice, phrase, tempo=tempo)
    intent = performance_intent(voice, request)
    retained_sources = {}
    retained = None
    output = None
    hit = False
    elapsed = 0.0

    bypassed = None
    if getattr(phrase, "expression", None) and phrase.retained_take is None and getattr(phrase, "neutral_take", None):
        # The authored phrase's take realizes the written phrase, not this expression. Without a take selected for
        # the effective intent the phrase is synthesized; every retained file stays unchanged.
        bypassed = phrase.neutral_take
    if phrase.retained_take is not None:
        # Exact replay of the take selected for this intent; `load` refuses a take retained for another intent.
        try:
            output, retained, retained_sources = vocal_takes.load(project, phrase.retained_take, intent)
        except ValueError as error:
            raise ValueError(f"Phrase {phrase.id}: {error}. Its sung request changed (for example the tempo inside "
                             "the phrase); select a compatible take or unselect it to synthesize") from None
        identity = retained["renderer"]
        key = retained["cache_key"]
    else:
        identity = engine.fingerprint(voice)
        # Placement and mixing do not change a synthesized phrase.
        key = digest(json.dumps([1, identity, request, RATE, scipy.__version__], sort_keys=True).encode())
        file = vocal_takes.cache_path(key)
        meta = file.with_suffix(".sha256")
        if use_cache and not refresh and file.is_file() and meta.is_file():
            cached = file.read_bytes()
            if digest(cached) == meta.read_text().strip():
                output = cached
                hit = True
    if output is None:
        from time import perf_counter

        start = perf_counter()
        native = engine.render_native(request)
        samples, sr = sf.read(io.BytesIO(native), dtype="float32")
        pcm = normalize(samples, sr)
        target = io.BytesIO()
        sf.write(target, pcm, RATE, format="WAV", subtype="FLOAT")
        output = target.getvalue()
        elapsed = perf_counter() - start
        if use_cache:
            folder = file.parent
            folder.mkdir(parents=True, exist_ok=True)
            for target_file, content in ((file,output),(meta,(digest(output)+"\n").encode())):
                with tempfile.NamedTemporaryFile(dir=folder, delete=False) as pending:
                    pending.write(content)
                os.replace(pending.name, target_file)
    pcm, sample_rate = sf.read(io.BytesIO(output), dtype="float32")
    if sample_rate != RATE or pcm.ndim != 1 or not np.isfinite(pcm).all() or not np.any(pcm):
        raise ValueError("Invalid normalized vocal format")
    pcm_sha = digest(pcm.astype("<f4",copy=False).tobytes())
    if retained is not None and pcm_sha != retained["audio_sha256"]:
        raise ValueError("Retained vocal take decoded PCM checksum mismatch")
    info = {"phrase":phrase.id, "voice":voice.id, "profile":voice.profile,
                 "language":phrase.language, "words_per_minute":phrase.words_per_minute,
                 "text_sha256":digest(phrase.text.encode()), "cache_key":key, "cache_hit":hit,
                 "intent_sha256":intent, "audio_sha256":pcm_sha, "wav_sha256":digest(output),
                 "samples":len(pcm), "sample_rate":RATE,
                 "synthesis_seconds":elapsed, "renderer":identity}
    if retained_sources:
        info.update(retained_take=phrase.retained_take, retained_sources=retained_sources)
    if bypassed is not None:
        info["retained_take_bypassed"] = {"take": bypassed, "reason": "the selected Performance changes this phrase"}
    if getattr(phrase, "expression", None):
        info["performance_directives"] = phrase.expression["directives"]
        if retained is not None:
            info["take_selection"] = {"intent": intent, "take": phrase.retained_take}
    return pcm, info


def render_track(track, voice, tempo, duration, *, use_cache=True, project=None):
    values = np.zeros((2, round(duration * RATE)), dtype="float32")
    evidence = []
    from .timemap import TimeMap
    # ``tempo`` is the composition's TimeMap (or, from historical callers, a constant BPM).
    time_map = tempo if isinstance(tempo, TimeMap) else TimeMap(tempo, RATE)
    if time_map.sample_rate != RATE:
        time_map = time_map.with_rate(RATE)
    for phrase in sorted(track.phrases, key=lambda p:p.start):
        onset = time_map.frame_float_round(phrase.start)
        end = time_map.frame_float_round(phrase.start + phrase.duration)
        if not 0 <= onset < end <= values.shape[1]:
            raise ValueError(f"Vocal phrase {phrase.id} exceeds render bounds")
        pcm, info = synthesize(voice, phrase, use_cache=use_cache, tempo=time_map.tempo if time_map.constant_tempo else time_map, project=project)
        if len(pcm) > end-onset:
            raise ValueError(f"Vocal phrase {phrase.id} needs {len(pcm)/RATE:.2f}s but has "
                             f"{(end-onset)/RATE:.2f}s. Extend its window or adjust speech rate.")
        values[:,onset:onset+len(pcm)] = pcm
        evidence.append({**info, "start_sample":onset, "window_end_sample":end})
    return values, evidence
