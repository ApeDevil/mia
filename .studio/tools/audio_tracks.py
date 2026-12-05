# SPDX-License-Identifier: GPL-3.0-or-later
"""Authoritative audio placements and their deterministic PCM execution."""
from decimal import Decimal, ROUND_HALF_UP
from math import gcd
from typing import Literal

from pydantic import Field, model_validator

from .model import MixTrack, Strict


class AudioTrack(MixTrack):
    """A production mix lane for recorded sound."""

    id: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")
    name: str = Field(min_length=1, max_length=120)


from .timemap import of_value


class AudioClip(Strict):
    id: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")
    track: str
    asset: str = Field(pattern=r"^(recording|sample)-[0-9a-f]{64}$")
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    source_rate: int = Field(strict=True, ge=8_000, le=96_000)
    source_start: int = Field(strict=True, ge=0)
    source_end: int = Field(strict=True, gt=0)
    # Placement contract (0.12). "beat" (the historical default): the Clip starts at musical position `start` and its
    # elapsed start follows the Tempo Map. "time": the Clip starts `start_seconds` into the render whatever the tempo,
    # and its musical position follows the map. Either way the audio plays at its source rate, unstretched: its length
    # is source frames, never a musical interval, and fades stay in frames.
    anchor: Literal["beat", "time"] = Field(default="beat", exclude_if=lambda value: value == "beat")
    start: float | None = Field(default=None, strict=True, ge=0, exclude_if=lambda value: value is None)
    start_seconds: float | None = Field(default=None, ge=0, le=86400, exclude_if=lambda value: value is None)
    repeats: int = Field(default=1, strict=True, ge=1, le=16)
    gain_db: float = Field(default=0, ge=-72, le=12)
    fade_in: int = Field(default=0, strict=True, ge=0)
    fade_out: int = Field(default=0, strict=True, ge=0)

    @model_validator(mode="after")
    def validate_region(self):
        frames = self.source_end - self.source_start
        if frames <= 0 or frames * self.repeats > self.source_rate * 120:
            raise ValueError("Audio clip must select a nonempty region of at most 120 seconds after repetition")
        if self.anchor == "beat" and (self.start is None or self.start_seconds is not None):
            raise ValueError("A beat-anchored audio clip has a musical start and no start_seconds")
        if self.anchor == "time" and (self.start_seconds is None or self.start is not None):
            raise ValueError("A time-anchored audio clip has start_seconds and no musical start")
        return self

    def frames(self, sample_rate):
        numerator = (self.source_end - self.source_start) * self.repeats * sample_rate
        return (numerator + self.source_rate - 1) // self.source_rate

    def start_frame(self, time_map):
        if self.anchor == "time":
            return int((Decimal(str(self.start_seconds)) * time_map.sample_rate).to_integral_value(rounding=ROUND_HALF_UP))
        return time_map.frame_decimal_half_up(self.start)

    def start_beat(self, time_map):
        """Musical position of the Clip's start (derived for a time-anchored Clip)."""
        return self.start if self.anchor == "beat" else time_map.beats(self.start_seconds)

    def end_beat(self, time_map):
        """Musical position where the unstretched audio ends."""
        return time_map.beats((self.start_frame(time_map) + self.frames(time_map.sample_rate)) / time_map.sample_rate)

    def placement(self, time_map, sample_rate=None):
        """(first frame, frame count) in the render. ``time_map`` may be a constant tempo with its sample rate."""
        from .timemap import TimeMap
        if not isinstance(time_map, TimeMap):
            time_map = TimeMap(time_map, sample_rate)
        return self.start_frame(time_map), self.frames(time_map.sample_rate)


class AudioExecutionTrack(AudioTrack):
    clips: list[AudioClip]


def beat_frame(beat, time_map, sample_rate=None):
    """Audio Clip placement: the TimeMap's exact decimal, half-up execution boundary. ``time_map`` may also be a
    constant tempo with its sample rate (the historical signature)."""
    from .timemap import TimeMap
    if not isinstance(time_map, TimeMap):
        time_map = TimeMap(time_map, sample_rate)
    return time_map.frame_decimal_half_up(beat)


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

    from .timemap import TimeMap

    rate = project.sample_rate
    time_map = TimeMap.of(project)
    output = np.zeros((round(duration * rate), 2), dtype=np.float32)
    for clip in track.clips:
        when, count = clip.placement(time_map)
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
        changes = fields(args["changes"], clip_fields)
        clip.update(changes)
        _reanchor(value, clip, changes)
    elif action == "audio_clip_duplicate":
        change = fields(args, ["clip_id", "track", "start", "start_seconds"])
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
        time_map = of_value(value)
        first_frame = AudioClip.model_validate(clip).start_frame(time_map)
        split_frame = first_frame + source_frame - clip["source_start"]
        if clip.get("anchor") == "time":
            second = {**clip, "id": new_id(), "source_start": source_frame, "start_seconds": split_frame / value["sample_rate"]}
        else:
            start = (split_frame * value["tempo"] / (60 * value["sample_rate"]) if time_map.constant_tempo
                     else time_map.beat_of_frame(split_frame))
            second = {**clip, "id": new_id(), "source_start": source_frame, "start": start}
        clip["source_end"] = source_frame
        clips.append(second)
    return clip


def _reanchor(value, clip, changes):
    """Changing a Clip's anchor keeps where it sounds now: its start converts through the current TimeMap."""
    if "anchor" not in changes:
        return
    time_map = of_value(value)
    if clip["anchor"] == "time" and clip.get("start") is not None and "start_seconds" not in changes:
        clip["start_seconds"] = round(time_map.seconds(clip.pop("start")), 9)
    elif clip["anchor"] == "beat" and clip.get("start_seconds") is not None and "start" not in changes:
        clip["start"] = round(time_map.beats(clip.pop("start_seconds")), 9)
    if clip["anchor"] == "time" and "start" not in changes:
        clip.pop("start", None)
    if clip["anchor"] == "beat" and "start_seconds" not in changes:
        clip.pop("start_seconds", None)
