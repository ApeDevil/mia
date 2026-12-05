# SPDX-License-Identifier: GPL-3.0-or-later
"""Syllable alignment and optional headless OpenUtau/DiffSinger projection."""
from decimal import Decimal
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

from pydantic import Field, model_validator

from .model import Strict

ENGINE = "diffsinger"
PROFILE = "chiaki-v1-6"
BANK_ARCHIVE_SHA = "6b01a2d7cd6ec8efcea2051813153d603d97ed6d009b884db68f5bced1005522"
BANK_CONTENT_SHA = "b4d05caf54c00a8004d7ddbe6cd3c501632e5f59b5f9659cda462e30084cac5f"
TICKS = 480
PREFERENCES = {"OnnxRunner": "CPU", "DiffSingerSteps": 20,
               "DiffSingerStepsVariance": 40, "DiffSingerStepsPitch": 10}
# IPA is authored. The bank token vocabulary is an adapter detail.
CHIAKI_PHONES = {
    "a": "a", "aɪ": "ei", "aʊ": "au", "ɛ": "eh", "eː": "e", "ɐ": "er", "ə": "ex",
    "ɪ": "ih", "iː": "i", "ɔ": "oh", "oː": "o", "ʊ": "uh", "uː": "u",
    "ʏ": "ueh", "yː": "ue", "œ": "oeh", "øː": "oe", "ɔʏ": "eu",
    "b": "b", "d": "d", "f": "f", "ɡ": "g", "h": "h", "j": "j", "k": "k",
    "l": "l", "m": "m", "n": "n", "ŋ": "ng", "p": "p", "ʁ": "r", "s": "s",
    "ʃ": "sh", "t": "t", "v": "v", "x": "xh", "ç": "ch", "z": "z",
    "pf": "pf", "ts": "ts", "tʃ": "tsh", "ʔ": "cl",
}


class Syllable(Strict):
    id: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")
    text: str = Field(min_length=1, max_length=60, pattern=r"^[^\[\]\r\n\x00-\x1F+]+$")
    ipa: list[str] = Field(default_factory=list, max_length=16)


class Vibrato(Strict):
    length_percent: float = Field(gt=0, le=100)
    period_ms: float = Field(ge=5, le=500)
    depth_cents: float = Field(ge=5, le=200)


class VocalNote(Strict):
    id: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")
    syllable: str
    beat: float = Field(ge=0, strict=True)
    duration: float = Field(gt=0, strict=True)
    pitch: int = Field(ge=0, le=127, strict=True)
    vibrato: Vibrato | None = Field(default=None, exclude_if=lambda value: value is None)


class Melody(Strict):
    syllables: list[Syllable] = Field(default_factory=list, max_length=128)
    notes: list[VocalNote] = Field(min_length=1, max_length=128)

    @model_validator(mode="after")
    def validate_alignment(self):
        ids = [syllable.id for syllable in self.syllables]
        if len(set(ids)) != len(ids) or len({note.id for note in self.notes}) != len(self.notes):
            raise ValueError("Duplicate syllable or vocal note identity")
        order = []
        end = Decimal(0)
        for note in self.notes:
            start = Decimal(str(note.beat))
            if start < end:
                raise ValueError("Vocal notes must be ordered and monophonic")
            if order and note.syllable == order[-1]:
                if start != end:
                    raise ValueError("A melisma must continue across adjacent notes")
            else:
                order.append(note.syllable)
            end = start + Decimal(str(note.duration))
        if ids and order != ids:
            raise ValueError("Vocal notes must use every syllable in authored order")
        return self


def project_ustx(melody, tempo, expression=None, tempos=None):
    """Serialize a single derived voice part. JSON strings are valid quoted YAML scalars.

    `expression` is a realized Performance for this phrase (vocal_expression.resolve): sung note position,
    duration and vibrato overrides in ticks, and USTX curves. Without it the output is unchanged.
    `tempos` are phrase-local step tempos [[tick, bpm], ...] under a Tempo Map (USTX tempos are steps; a ramp
    arrives already divided into steps within 1 ms). Without them the single historical tempo is written."""
    overrides = (expression or {}).get("notes", {})
    syllables = {syllable["id"]: syllable for syllable in melody["syllables"]}
    notes = melody["notes"]
    def place(note):
        own = overrides.get(note["id"], {})
        return own.get("position", ticks(note["beat"])), own.get("duration", ticks(note["duration"]))
    extent = max(sum(place(note)) for note in notes)
    tempo_rows = "\n".join(f"- {{position: {position}, bpm: {bpm}}}" for position, bpm in (tempos or [[0, tempo]]))
    header = f'''name: Mia vocal phrase
ustx_version: "0.10"
resolution: {TICKS}
bpm: {tempo}
beat_per_bar: 4
beat_unit: 4
time_signatures:
- {{bar_position: 0, beat_per_bar: 4, beat_unit: 4}}
tempos:
{tempo_rows}
tracks:
- singer: Chiaki
  phonemizer: OpenUtau.Core.DiffSinger.DiffSingerGermanPhonemizer
  renderer_settings:
    renderer: DIFFSINGER
  track_name: voice
  volume: 0
  pan: 0
voice_parts:
- duration: {extent + TICKS}
  name: Phrase
  track_no: 0
  position: 0
  notes:
'''
    result = [header]
    previous = None
    for note in notes:
        identity = note["syllable"]
        syllable = syllables[identity]
        lyric = syllable["text"]
        if identity == previous:
            lyric = "+~"
        elif syllable["ipa"]:
            phones = " ".join(CHIAKI_PHONES[p] for p in syllable["ipa"])
            lyric = f"{lyric} [{phones}]"
        previous = identity
        vibrato = note.get("vibrato") or {"length_percent": 0, "period_ms": 175, "depth_cents": 25}
        vibrato = {"length": vibrato["length_percent"], "period": vibrato["period_ms"], "depth": vibrato["depth_cents"],
                   "in": 20, "out": 20}
        vibrato.update(overrides.get(note["id"], {}).get("vibrato", {}))
        position, duration = place(note)
        result.append(
            f'  - position: {position}\n    duration: {duration}\n'
            f'    tone: {note["pitch"]}\n    lyric: {json.dumps(lyric, ensure_ascii=False)}\n'
            '    pitch:\n      data:\n      - {x: -25, y: 0, shape: io}\n'
            '      - {x: 25, y: 0, shape: io}\n      snap_first: true\n'
            f'    vibrato: {{length: {vibrato["length"]}, period: {vibrato["period"]}, '
            f'depth: {vibrato["depth"]}, in: {vibrato["in"]}, out: {vibrato["out"]}, shift: 0, drift: 0, vol_link: 0}}\n'
        )
    curves = (expression or {}).get("curves", {})
    if not curves:
        result.append("  curves: []\nwave_parts: []\n")
        return "".join(result)
    result.append("  curves:\n")
    for abbr, knots in sorted(curves.items()):
        xs = ", ".join(str(x) for x, _ in knots)
        ys = ", ".join(str(y) for _, y in knots)
        result.append(f"  - xs: [{xs}]\n    ys: [{ys}]\n    abbr: {abbr}\n")
    result.append("wave_parts: []\n")
    return "".join(result)


def ticks(beats):
    value = Decimal(str(beats)) * TICKS
    if value != value.to_integral_value():
        raise ValueError("DiffSinger notes must align to the 480 ticks-per-beat grid")
    return int(value)


def installation():
    configured = os.environ.get("MIA_DIFFSINGER_HOME")
    if not configured:
        raise ValueError("Set MIA_DIFFSINGER_HOME to the prepared local Chiaki and OpenUtau CPU runner directory.")
    home = Path(configured).expanduser().resolve()
    if not (home / "render").is_file() or not os.access(home / "render", os.X_OK):
        raise ValueError("DiffSinger installation is missing its executable render wrapper")
    if not (home / "Chiaki/dsconfig.yaml").is_file() or not (home / "Chiaki/terms.txt").is_file():
        raise ValueError("DiffSinger installation is missing the local Chiaki bank or its terms")
    return home


@lru_cache(maxsize=4)
def files_digest(root, signatures):
    result = hashlib.sha256()
    for name, _, _ in signatures:
        checksum = hashlib.sha256()
        with (root / name).open("rb") as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                checksum.update(block)
        result.update(name.encode() + b"\0" + checksum.digest())
    return result.hexdigest()


def fingerprint_tree(root, *, exclude=()):
    entries = []
    for path in sorted(root.rglob("*")):
        if path.relative_to(root).parts[0] not in exclude and path.is_file():
            stat = path.stat()
            entries.append((path.relative_to(root).as_posix(), stat.st_size, stat.st_mtime_ns))
    return files_digest(root, tuple(entries))


def declared_expression():
    """Variance embeddings the installed voicebank declares (its acoustic dsconfig), or an error without one."""
    flags = {}
    for line in (installation() / "Chiaki/dsconfig.yaml").read_text().splitlines():
        key, _, value = line.partition(":")
        if key.startswith("use_") and key.endswith("_embed"):
            flags[key[4:-6]] = value.strip().lower() == "true"
    return {name: flags.get(name, False) for name in ("energy", "breathiness", "voicing", "tension")}


class DiffSingerRenderer:
    def describe(self):
        try:
            self.fingerprint()
            error = None
        except (ValueError, OSError) as exc:
            error = str(exc)
        return {"id": ENGINE, "available": error is None, "error": error,
                "languages": ["de"], "profiles": [PROFILE], "delivery": ["sung"],
                "sample_rates": [48000], "hardware": "CPU", "model_required": True,
                "phoneme_input": True, "explicit_midi_pitch": True, "exact_duration": False,
                "expression": ["note_vibrato", "note_timing", "dyn", "brec", "tenc"]}

    def validate(self, voice, phrase):
        if voice.profile != PROFILE or phrase.language != "de" or phrase.delivery != "sung":
            raise ValueError("DiffSinger requires chiaki-v1-6 and German sung delivery")
        if phrase.melody is None:
            raise ValueError("DiffSinger requires note-to-syllable alignment")
        for note in phrase.melody.notes:
            ticks(note.beat)
            ticks(note.duration)
        for syllable in phrase.melody.syllables:
            if any(phone not in CHIAKI_PHONES for phone in syllable.ipa):
                raise ValueError(f"Unsupported German IPA override for syllable {syllable.id}")

    def settings(self, voice, phrase, *, tempo):
        if tempo is None:
            raise ValueError("A sung phrase requires the composition tempo")
        request = {"melody": phrase.melody.model_dump(), "tempo": tempo, "preferences": PREFERENCES}
        if not isinstance(tempo, (int, float)):
            # A TimeMap: the take depends on the tempo inside the phrase only, rebased to the phrase start (D5).
            # A phrase in a region of constant tempo keeps the historical request, so its takes stay valid.
            steps, _ = tempo.tempo_steps(phrase.start, phrase.start + phrase.duration, TICKS)
            request["tempo"] = steps[0][1]
            if len(steps) > 1:
                request["tempos"] = [list(row) for row in steps]
        expression = getattr(phrase, "expression", None)
        if expression:
            # Only renderer input; the directive list is evidence, not part of the synthesis request.
            request["expression"] = {"notes": expression["notes"], "curves": expression["curves"]}
        return request

    def fingerprint(self, voice=None):
        home = installation()
        source = home / "provenance.json"
        if not source.is_file():
            raise ValueError("DiffSinger installation is missing provenance.json")
        provenance = json.loads(source.read_text())
        if provenance.get("archive_sha256") != BANK_ARCHIVE_SHA:
            raise ValueError("DiffSinger installation does not identify the qualified Chiaki v1.6 archive")
        bank_hash = fingerprint_tree(home / "Chiaki")
        if bank_hash != BANK_CONTENT_SHA:
            raise ValueError("Installed Chiaki content does not match the qualified voicebank archive")
        return {"engine": ENGINE, "model": PROFILE, "source": provenance,
                "voicebank_sha256": bank_hash, "runner_sha256": fingerprint_tree(home, exclude=("Chiaki",)),
                "attribution": "Vocal: Chiaki",
                "voicebank_terms": "https://chiaki.ch/character/chiaki#terms"}

    def render_native(self, request):
        home = installation()
        with tempfile.TemporaryDirectory(prefix="mia-diffsinger-") as folder:
            root = Path(folder)
            bank_dir = root / "OpenUtau/Singers"
            bank_dir.mkdir(parents=True)
            (bank_dir / "Chiaki").symlink_to(home / "Chiaki", target_is_directory=True)
            (bank_dir.parent / "prefs.json").write_text(json.dumps(request["preferences"]))
            score = root / "phrase.ustx"
            score.write_text(project_ustx(request["melody"], request["tempo"], request.get("expression"), request.get("tempos")), encoding="utf-8")
            try:
                subprocess.run(
                    [str(home / "render"), str(score), str(root / "output.wav")],
                    check=True, capture_output=True, timeout=120, cwd=root,
                    env={**os.environ, "XDG_DATA_HOME": str(root), "XDG_CACHE_HOME": str(root / "cache")},
                )
            except subprocess.TimeoutExpired as exc:
                raise ValueError("DiffSinger exceeded its 120-second phrase render limit") from exc
            except subprocess.CalledProcessError as exc:
                detail = exc.stderr.decode(errors="replace").strip().splitlines()
                raise ValueError("DiffSinger failed: " + (detail[-1] if detail else str(exc.returncode))) from exc
            output = root / "output_voice.wav"
            if not output.is_file() or output.stat().st_size <= 64:
                raise ValueError("DiffSinger produced no usable vocal stem")
            return output.read_bytes()
