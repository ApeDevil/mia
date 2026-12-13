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


class GraphPin(Strict):
    """An exact Sound Graph revision: project-owned (owner is the project ID) or Shared (owner null)."""
    owner: str | None = Field(default=None, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
    id: str = Field(pattern=r"^[a-z][a-z0-9-]{0,47}$")
    revision: str = Field(pattern=r"^[0-9a-f]{64}$")


class MacroDestination(Strict):
    parameter: str = Field(pattern=r"^[a-z][a-z0-9-]{0,47}$", description="An exposed parameter of the pinned graph")
    at_minimum: float
    at_maximum: float


class Macro(Strict):
    """An Instrument-level control mapped linearly onto exposed graph parameters. Its name states authored intent,
    not a measured acoustic property."""
    id: str = Field(pattern=r"^[a-z][a-z0-9-]{0,47}$")
    label: str = Field(min_length=1, max_length=48)
    minimum: float = 0.0
    maximum: float = 1.0
    value: float
    destinations: list[MacroDestination] = Field(min_length=1, max_length=8)

    @model_validator(mode="after")
    def bounded(self):
        if not self.minimum < self.maximum or not self.minimum <= self.value <= self.maximum:
            raise ValueError(f"Macro {self.id} needs minimum < maximum and a value between them")
        if len({d.parameter for d in self.destinations}) != len(self.destinations):
            raise ValueError(f"Macro {self.id} names a destination twice")
        return self


class NativeBinding(Strict):
    """How musical input plays a native Graph Instrument (Mia 0.13)."""
    graph: GraphPin
    policy: Literal["refuse", "steal", "legato"] = Field(
        default="refuse", description="At voice capacity: refuse the realization, steal (released first, then oldest) "
                                      "with a 5 ms fade, or continue one voice legato")
    pitch: Literal["key", "fixed"] = Field(default="key", description="Note pitch from the key, or one fixed key")
    fixed_key: int = Field(default=60, ge=0, le=127, strict=True)
    velocity_curve: float = Field(default=1.0, ge=.25, le=4, description="Exponent applied to velocity / 127")
    expression: float = Field(default=.5, ge=0, le=1, description="Resting Note expression without a curve")
    tail_seconds: float = Field(default=.05, ge=0, le=10, description="Sounding time after the envelopes end")
    macros: list[Macro] = Field(default_factory=list, max_length=8, exclude_if=lambda value: not value)

    @model_validator(mode="after")
    def distinct(self):
        if len({m.id for m in self.macros}) != len(self.macros):
            raise ValueError("Macro identities must be distinct")
        return self


class Instrument(Strict):
    id: str
    name: str | None = Field(default=None, min_length=1, max_length=120, exclude_if=lambda value: value is None)
    engine: Literal['sfizz','faust','surge','graph']
    path: str
    voices: int=Field(default=16,ge=1,le=64)
    parameters: dict[str,float]=Field(default_factory=dict)
    assets: list[str]=Field(default_factory=list)
    sample_pitch: SamplePitch | None = None
    # Additive (0.9): explicit articulation realizations; omitted when empty so existing bytes are unchanged.
    articulations: dict[Literal[ARTICULATIONS], KeyswitchArticulation] = Field(
        default_factory=dict, exclude_if=lambda value: not value)
    # Additive (0.13): the binding of a native Graph Instrument; omitted for every other engine.
    native: NativeBinding | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def validate_sample_pitch(self):
        if (self.engine == "graph") != (self.native is not None):
            raise ValueError("A native Graph Instrument (engine graph) needs its binding, and only it has one")
        if self.native is not None and self.native.policy == "legato" and self.voices != 1:
            raise ValueError("Legato continues one voice: a legato Instrument has exactly 1 voice")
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
    def relationships(self, info):
        from .native_project import trusted
        if trusted(info):     # the native core already checked these rules (tools/native_project.py)
            return self
        self.validate_context()
        for track in self.tracks:
            if not track.notes:
                raise ValueError("Empty musical track")
            if any(note.beat + note.duration > self.beats + 1e-6 for note in track.notes):
                raise ValueError("Note exceeds timeline")
        return self
