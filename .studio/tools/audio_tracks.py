# SPDX-License-Identifier: GPL-3.0-or-later
"""Authoritative audio placements and their deterministic PCM execution."""
from decimal import Decimal, ROUND_HALF_UP
from math import gcd

from pydantic import Field, model_validator

from .model import MixTrack, Strict


class AudioTrack(MixTrack):
    """A production mix lane for recorded sound."""

    id: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")
    name: str = Field(min_length=1, max_length=120)


class AudioClip(Strict):
    id: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")
    track: str
    asset: str = Field(pattern=r"^(recording|sample)-[0-9a-f]{64}$")
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    source_rate: int = Field(strict=True, ge=8_000, le=96_000)
    source_start: int = Field(strict=True, ge=0)
    source_end: int = Field(strict=True, gt=0)
    start: float = Field(strict=True, ge=0)
    repeats: int = Field(default=1, strict=True, ge=1, le=16)
    gain_db: float = Field(default=0, ge=-72, le=12)
    fade_in: int = Field(default=0, strict=True, ge=0)
    fade_out: int = Field(default=0, strict=True, ge=0)

    @model_validator(mode="after")
    def validate_region(self):
        frames = self.source_end - self.source_start
        if frames <= 0 or frames * self.repeats > self.source_rate * 120:
            raise ValueError("Audio clip must select a nonempty region of at most 120 seconds after repetition")
        return self

    def frames(self, sample_rate):
        numerator = (self.source_end - self.source_start) * self.repeats * sample_rate
        return (numerator + self.source_rate - 1) // self.source_rate

    def placement(self, tempo, sample_rate):
        return beat_frame(self.start, tempo, sample_rate), self.frames(sample_rate)


class AudioExecutionTrack(AudioTrack):
    clips: list[AudioClip]


def beat_frame(beat, tempo, rate):
    """Audio Clip placement: the TimeMap's exact decimal, half-up execution boundary."""
    from .timemap import TimeMap
    return TimeMap(tempo, rate).frame_decimal_half_up(beat)


def dependencies(project, clip):
    from .audio_assets import lineage

    chain = list(lineage(project, clip.asset, clip.sha256, permission="use"))
    record, path = chain[0]
    if record["sample_rate"] != clip.source_rate or clip.source_end > record["frames"]:
        raise ValueError("Audio clip source region exceeds the pinned recording or has a different rate")
    return chain


def render_track(project, track, duration):
    import numpy as np
    import soundfile as sf
    from scipy.signal import resample_poly

    rate = project.sample_rate
    output = np.zeros((round(duration * rate), 2), dtype=np.float32)
    for clip in track.clips:
        when, count = clip.placement(project.tempo, rate)
        chain = dependencies(project, clip)
        record, path = chain[0]
        with sf.SoundFile(path) as source:
            if (source.samplerate, source.frames, source.channels) != (clip.source_rate, record["frames"], record["channels"]):
                raise ValueError("Audio clip source metadata differs from its registered file")
            source.seek(clip.source_start)
            pcm = source.read(clip.source_end - clip.source_start, dtype="float32", always_2d=True)
        if clip.repeats > 1:
            pcm = np.tile(pcm, (clip.repeats, 1))
        if clip.source_rate != rate:
            factor = gcd(clip.source_rate, rate)
            pcm = resample_poly(pcm, rate // factor, clip.source_rate // factor, axis=0)
        if len(pcm) != count or when + count > len(output):
            raise ValueError("Audio clip exceeds the render interval")
        if clip.fade_in:
            pcm[:clip.fade_in] *= np.linspace(0, 1, clip.fade_in, dtype=np.float32)[:, None]
        if clip.fade_out:
            pcm[-clip.fade_out:] *= np.linspace(1, 0, clip.fade_out, dtype=np.float32)[:, None]
            pcm[-1] = 0
        output[when:when + count] += pcm * 10 ** (clip.gain_db / 20)
    if not np.isfinite(output).all():
        raise ValueError("Audio track contains non-finite samples")
    return output.T


OPERATIONS = {
    "audio_track_create", "audio_clip_add", "audio_clip_edit", "audio_clip_remove",
    "audio_clip_duplicate", "audio_clip_split",
}


def edit(value, action, args, *, new_id, one, fields):
    tracks = value.setdefault("audio_tracks", [])
    clips = value.setdefault("audio_clips", [])
    mix = ["name", "bus", "gain_db", "pan", "effects", "expression"]
    clip_fields = [key for key in AudioClip.model_fields if key != "id"]
    if action == "audio_track_create":
        track = {"id": new_id(), "bus": "electronic", "gain_db": 0, "pan": 0,
                 **fields(args, mix)}
        tracks.append(track)
        return track
    if action == "audio_clip_add":
        placement = fields(args, [*clip_fields, "new_track"])
        if "new_track" in placement:
            if "track" in placement:
                raise ValueError("Choose an existing audio track or create a new one")
            track = edit(value, "audio_track_create", {"name": placement.pop("new_track")},
                         new_id=new_id, one=one, fields=fields)
            placement["track"] = track["id"]
        clip = {"id": new_id(), **placement}
        clips.append(clip)
        return clip
    clip = one(clips, args["clip_id"], "audio clip")
    if action == "audio_clip_remove":
        clips.remove(clip)
    elif action == "audio_clip_edit":
        clip.update(fields(args["changes"], clip_fields))
    elif action == "audio_clip_duplicate":
        change = fields(args, ["clip_id", "track", "start"])
        del change["clip_id"]
        clip = {**clip, **change, "id": new_id()}
        clips.append(clip)
    else:
        source_frame = args["source_frame"]
        if (clip["source_rate"] != value["sample_rate"] or clip["repeats"] != 1
                or clip["fade_in"] or clip["fade_out"]):
            raise ValueError("Split requires an unfaded, unrepeated clip at the production sample rate")
        if type(source_frame) is not int or not clip["source_start"] < source_frame < clip["source_end"]:
            raise ValueError("Split frame must lie inside the audio clip")
        first_frame = beat_frame(clip["start"], value["tempo"], value["sample_rate"])
        split_frame = first_frame + source_frame - clip["source_start"]
        start = split_frame * value["tempo"] / (60 * value["sample_rate"])
        second = {**clip, "id": new_id(), "source_start": source_frame, "start": start}
        clip["source_end"] = source_frame
        clips.append(second)
    return clip
