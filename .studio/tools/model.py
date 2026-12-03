# SPDX-License-Identifier: GPL-3.0-or-later
"""Small, strict authoritative production schema. Timeline units are quarter notes."""
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator
class Strict(BaseModel):
    model_config=ConfigDict(extra='forbid',allow_inf_nan=False)
class Note(Strict):
    beat: float=Field(ge=0)
    duration: float=Field(gt=0)
    pitch: int=Field(ge=0,le=127)
    velocity: int=Field(ge=1,le=127)
class Section(Strict):
    id: str
    name: str
    start: float=Field(ge=0)
    end: float=Field(gt=0)
class Point(Strict):
    beat: float=Field(ge=0)
    value: float=Field(ge=0,le=2)
class Effects(Strict):
    highpass: float=Field(default=30.0,ge=10,le=10000)
    lowpass: float=Field(default=18000.0,ge=50,le=20000)
    reverb: float=Field(default=.1,ge=0,le=1)
    room: float=Field(default=.65,ge=0,le=1)
class MixTrack(Strict):
    id: str
    name: str
    bus: Literal['classical','electronic']
    gain_db: float=Field(ge=-80,le=12)
    pan: float=Field(ge=-1,le=1)
    effects: Effects=Field(default_factory=Effects)
    expression: list[Point]=Field(default_factory=list)


class TrackContext(MixTrack):
    instrument: str


class Track(TrackContext):
    notes: list[Note]


class ChromaticSamplePitch(Strict):
    mode: Literal["chromatic"]
    root_key: int = Field(strict=True, ge=0, le=127)
    tune_cents: float = Field(default=0, strict=True, ge=-100, le=100)


class NativeSamplePitch(Strict):
    mode: Literal["native"]


SamplePitch = Annotated[ChromaticSamplePitch | NativeSamplePitch, Field(discriminator="mode")]


def sampler_region(mapping: SamplePitch | None) -> str:
    """Render the one-region SFZ used for a Mia-owned sample."""
    if mapping is None:
        return "<region> sample=sound.wav pitch_keycenter=60"
    if isinstance(mapping, NativeSamplePitch):
        return "<region> pitch_keytrack=0 sample=sound.wav"
    return (
        f"<region> pitch_keycenter={mapping.root_key} pitch_keytrack=100 "
        f"tune={mapping.tune_cents:.12g} sample=sound.wav"
    )


ARTICULATIONS = ("legato", "tenuto", "portato", "staccato", "staccatissimo", "accent", "marcato")


class KeyswitchArticulation(Strict):
    """An Instrument-specific realization of a musical articulation through an SFZ keyswitch."""
    keyswitch: int = Field(strict=True, ge=0, le=127)


class Instrument(Strict):
    id: str
    name: str | None = Field(default=None, min_length=1, max_length=120, exclude_if=lambda value: value is None)
    engine: Literal['sfizz','faust','surge']
    path: str
    voices: int=Field(default=16,ge=1,le=64)
    parameters: dict[str,float]=Field(default_factory=dict)
    assets: list[str]=Field(default_factory=list)
    sample_pitch: SamplePitch | None = None
    # Additive (0.9): explicit articulation realizations; omitted when empty so existing bytes are unchanged.
    articulations: dict[Literal[ARTICULATIONS], KeyswitchArticulation] = Field(
        default_factory=dict, exclude_if=lambda value: not value)

    @model_validator(mode="after")
    def validate_sample_pitch(self):
        if self.sample_pitch is not None and self.engine != "sfizz":
            raise ValueError("Sample pitch mapping requires an SFZ instrument")
        if self.articulations and self.engine != "sfizz":
            raise ValueError("Keyswitch articulations require an SFZ instrument")
        return self


class Master(Strict):
    target_lufs: float=Field(default=-16,ge=-30,le=-8)
    max_true_peak: float=Field(default=-1,ge=-6,le=-.1)
    compressor_threshold: float=-18
    compressor_ratio: float=Field(default=1.3,ge=1,le=4)
class Project(Strict):
    schema_version: Literal[1]=1
    id: str
    title: str
    project_type: str = "composition"
    work_id: str
    arrangement_id: str
    production_id: str
    revision: int=Field(ge=1)
    tempo: float=Field(gt=20,lt=300)
    meter: Literal['4/4']='4/4'
    key: str
    beats: float=Field(gt=0)
    tail_seconds: float=Field(default=8,ge=2,le=30)
    sample_rate: Literal[48000]=48000
    seed: int
    sections: list[Section]
    harmony: list[str]
    instruments: list[Instrument]
    tracks: list[Track]
    mastering: Master=Field(default_factory=Master)
    rights: Literal['original-reference-pending-human-approval']
    def validate_context(self):
        ids=[self.work_id,self.arrangement_id,self.production_id]+[s.id for s in self.sections]+[t.id for t in self.tracks]+[i.id for i in self.instruments]
        if len(ids)!=len(set(ids)):raise ValueError('Duplicate stable identifier')
        instruments={i.id for i in self.instruments}
        end=0
        for s in self.sections:
            if s.start!=end or s.end<=s.start:raise ValueError('Sections must cover timeline contiguously')
            end=s.end
        if end!=self.beats:raise ValueError('Sections do not cover project duration')
        for t in self.tracks:
            if t.instrument not in instruments:raise ValueError('Unresolved instrument '+t.instrument)
            times=[p.beat for p in t.expression]
            if times!=sorted(set(times)) or any(b>self.beats for b in times):raise ValueError('Invalid automation timeline')
        return self


    @model_validator(mode="after")
    def relationships(self):
        self.validate_context()
        for track in self.tracks:
            if not track.notes:
                raise ValueError("Empty musical track")
            if any(note.beat + note.duration > self.beats + 1e-6 for note in track.notes):
                raise ValueError("Note exceeds timeline")
        return self
