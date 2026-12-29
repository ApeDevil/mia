# SPDX-License-Identifier: GPL-3.0-or-later
"""Typed argument and result contracts for composition operations.

These models describe the JSON accepted by the shared Core. They gate calls before the transaction runs;
the composition transaction still performs the semantic validation that only the whole manifest can
decide (identities, revisions, projection rules)."""
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, RootModel, StrictBool, StrictFloat, StrictInt, StrictStr, StringConstraints, model_validator

Sha256 = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
Identifier = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")]
Number = StrictFloat | StrictInt
Revision = Annotated[StrictInt, Field(ge=1)]


class Arguments(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ProjectArguments(Arguments):
    project_id: StrictStr


class RevisionArguments(ProjectArguments):
    revision: Sha256 = Field(description="Exact SHA-256 of the manifest returned by the previous operation")


class DiffArguments(ProjectArguments):
    before: Sha256 | None = None
    after: Sha256 | None = None


class MigrationArguments(RevisionArguments):
    preview_token: StrictStr | None = None
    apply: StrictBool = False


class PatternInspectArguments(ProjectArguments):
    pattern_id: Identifier
    pattern_revision: Revision | None = None


class PatternTarget(RevisionArguments):
    pattern_id: Identifier
    pattern_revision: Revision | None = None


class EventFields(Arguments):
    kind: Literal["note", "trigger"]
    beat: Number
    duration: Number
    key: StrictInt
    velocity: StrictInt


class EventChanges(Arguments):
    kind: Literal["note", "trigger"] | None = None
    beat: Number | None = None
    duration: Number | None = None
    key: StrictInt | None = None
    velocity: StrictInt | None = None


class PatternCreate(RevisionArguments):
    name: StrictStr
    duration: Number
    description: StrictStr | None = None
    events: list[EventFields] | None = None


class SectionAppend(RevisionArguments):
    """Append a named Section at the end of the arrangement."""
    name: Annotated[StrictStr, StringConstraints(min_length=1, max_length=100)]
    duration: Number = Field(description="Section length in quarter-note beats; must be positive")


class PatternChanges(Arguments):
    name: StrictStr | None = None
    duration: Number | None = None
    description: StrictStr | None = None


class PatternEdit(PatternTarget):
    changes: PatternChanges


class PatternDuplicate(PatternTarget):
    name: StrictStr | None = None


class DerivedEvent(EventFields):
    id: Identifier | None = Field(default=None, description="An existing Event identity of the source revision to preserve; omit for a new Event")


class PatternDerive(RevisionArguments):
    pattern_id: Identifier = Field(description="Source Pattern family")
    pattern_revision: Revision | None = Field(default=None, description="Source revision; defaults to the latest")
    mode: Literal["revision", "family"] = Field(description="'revision' appends a revision to the source family; 'family' creates an independent Pattern")
    events: list[DerivedEvent] = Field(max_length=4096)
    duration: Number | None = None
    name: StrictStr | None = None
    description: StrictStr | None = None


class EventAdd(PatternTarget):
    event: EventFields


class EventTarget(PatternTarget):
    event_id: Identifier


class EventEdit(EventTarget):
    changes: EventChanges


class EventDuplicate(EventTarget):
    changes: EventChanges | None = None


class ClipPlace(RevisionArguments):
    pattern: Identifier
    pattern_revision: Revision | None = None
    track: Identifier
    start: Number
    source_start: Number | None = None
    duration: Number | None = None


class InstrumentTrackSettings(Arguments):
    name: Annotated[StrictStr, StringConstraints(min_length=1, max_length=80)]
    bus: Literal["classical", "electronic"] | None = None


class InstrumentTrackCreate(RevisionArguments):
    """Create an instrumental Track for an existing Instrument (batchable since 0.11, e.g. for a transcription)."""
    instrument_id: Identifier
    changes: InstrumentTrackSettings


class ClipTarget(RevisionArguments):
    clip_id: Identifier


class ClipPosition(Arguments):
    start: Number | None = None
    track: Identifier | None = None


class ClipMove(ClipTarget):
    changes: ClipPosition


class ClipDuplicate(ClipTarget):
    changes: ClipPosition | None = None
    copy_performance: StrictBool = Field(default=False, description="Also copy this Clip's clip- and occurrence-level Performance directives")


class ClipUnique(ClipTarget):
    name: StrictStr | None = None
    copy_performance: StrictBool = Field(default=False, description="Copy occurrence directives to the new independent Events")


class ClipUpdate(ClipTarget):
    pattern_revision: Revision


class ClipWindow(Arguments):
    start: Number | None = None
    source_start: Number | None = None
    duration: Number | None = None


class ClipResize(ClipTarget):
    changes: ClipWindow


class ClipUpdateMany(RevisionArguments):
    clip_ids: list[Identifier] = Field(min_length=1, max_length=128)
    pattern_revision: Revision


class EffectChanges(Arguments):
    highpass: Number | None = None
    lowpass: Number | None = None
    reverb: Number | None = None
    room: Number | None = None


class MixChanges(Arguments):
    gain_db: Number | None = None
    pan: Number | None = None
    bus: Literal["classical", "electronic"] | None = None
    effects: EffectChanges | None = None


class TrackMixEdit(RevisionArguments):
    track_id: StrictStr
    changes: MixChanges


class PerformanceCreate(RevisionArguments):
    name: Annotated[StrictStr, StringConstraints(min_length=1, max_length=100)]
    description: StrictStr | None = None


class PerformanceTarget(RevisionArguments):
    performance_id: Identifier


class PerformanceChanges(Arguments):
    name: Annotated[StrictStr, StringConstraints(min_length=1, max_length=100)] | None = None
    description: StrictStr | None = None


class PerformanceEdit(PerformanceTarget):
    changes: PerformanceChanges


class PerformanceDuplicate(PerformanceTarget):
    name: StrictStr | None = None


class PerformanceSelect(RevisionArguments):
    performance_id: Identifier = Field(description="A Performance identity, or 'neutral' for the authored interpretation")


class DirectiveFields(Arguments):
    target: dict[str, Any] = Field(description="A directive target; see schemas/performance.schema.json")
    parameter: StrictStr = Field(description="A parameter of performance_parameters")
    value: dict[str, Any]
    provenance: dict[str, Any] = Field(description="{source: human} or {source: agent, agent: NAME}")
    note: StrictStr | None = None


class DirectiveAdd(PerformanceTarget):
    directive: DirectiveFields


class DirectivesAdd(PerformanceTarget):
    """Several directives in one step (0.11): a Proposal can restore the timing of a long phrase in one batch."""
    directives: list[DirectiveFields] = Field(min_length=1, max_length=4096)


class DirectiveTarget(PerformanceTarget):
    directive_id: Identifier


class DirectiveChanges(Arguments):
    target: dict[str, Any] | None = None
    value: dict[str, Any] | None = None
    note: StrictStr | None = None
    reconfirm: StrictBool | None = Field(default=None, description="Re-bind an occurrence directive to the Clip's current Pattern revision")


class DirectiveEdit(DirectiveTarget):
    changes: DirectiveChanges


class DiffEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: StrictStr
    id: StrictStr
    before: Any = None
    after: Any = None


class SemanticDiff(RootModel[list[DiffEntry]]):
    pass


class ProductionCreate(RevisionArguments):
    name: Annotated[StrictStr, StringConstraints(min_length=1, max_length=100)]
    description: StrictStr | None = None
    derive: Literal["blank", "legacy"] = Field(default="blank", description="blank: one group bus, unity, no processing; legacy: copy the current Legacy production exactly")


class ProductionTarget(RevisionArguments):
    production_id: Identifier


class ProductionChanges(Arguments):
    name: Annotated[StrictStr, StringConstraints(min_length=1, max_length=100)] | None = None
    description: StrictStr | None = None
    channels: list[dict[str, Any]] | None = Field(default=None, description="Complete channel list in summation order; see schemas/project-v2.schema.json Production")
    buses: list[dict[str, Any]] | None = None
    default_channel: dict[str, Any] | None = None
    master: dict[str, Any] | None = None
    automation: list[dict[str, Any]] | None = Field(default=None, description="Complete list of Production automation lanes (T1); see production_automation_parameters")


class ProductionEdit(ProductionTarget):
    changes: ProductionChanges


class ProductionDuplicate(ProductionTarget):
    name: StrictStr | None = None


class ProductionSelect(RevisionArguments):
    production_id: Identifier = Field(description="A Production identity, or 'legacy' for the 0.9 production")


class VocalTakeUnselect(RevisionArguments):
    phrase_id: Identifier
    performance_id: Identifier | None = Field(default=None, description="Performance whose effective intent is meant; default: the selected one, 'neutral' for the written score")


class VocalTakeSelect(VocalTakeUnselect):
    take: Sha256 = Field(description="A take retained in project History whose recorded intent equals the phrase's effective intent")


class ProcessorRegistry(RootModel[dict[str, dict[str, Any]]]):
    """Processor name to its documented contract."""


class CompositionState(BaseModel):
    """The authored manifest with its exact digest; mutations add the change and its semantic diff."""
    model_config = ConfigDict(extra="forbid")
    project: dict[str, Any] = Field(description="Authoritative manifest; see schemas/project-v2.schema.json")
    revision: Sha256
    renderable: StrictBool
    can_undo: StrictBool
    can_redo: StrictBool
    protected: StrictBool
    changed: Any = None
    diff: list[DiffEntry] | None = None
    invalidated_takes: list[Any] | None = None


class SoundShape(Arguments):
    length: StrictInt = Field(default=100, ge=25, le=400, description="How long the sound lasts, in percent, at the same pitch")
    pitch: StrictInt = Field(default=0, ge=-12, le=12, description="Semitones higher or lower, at the same length")
    attack: StrictInt = Field(default=0, ge=0, le=200, description="Milliseconds the sound takes to reach its full level")
    fade: StrictInt = Field(default=0, ge=0, le=100, description="How much of the sound's end fades out, in percent")


class KitMember(Arguments):
    sound_id: StrictStr = Field(description="A graph Sound Object of the project or Shared")
    owner_id: StrictStr | None = Field(default=None, description="The owning project of a private Sound Object")
    graph_revision: Sha256 | None = None
    key: StrictInt = Field(ge=0, le=127, description="The trigger key that plays this sound; one sound per key")
    shape: SoundShape | None = Field(default=None, description="The sound shaped for this key; the Sound Object stays as it is")


class GraphKitArguments(RevisionArguments):
    members: list[KitMember] = Field(min_length=1, max_length=16)
    name: StrictStr | None = Field(default=None, min_length=1, max_length=120)
    track_id: StrictStr | None = Field(default=None, description="An existing Track that changes to the kit")


class GraphKitState(CompositionState):
    reused: StrictBool | None = Field(default=None, description="An identical kit Instrument existed; nothing was written")


class PatternState(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: Sha256
    pattern: dict[str, Any]


# Steps a batch may contain: semantic score edits only. History navigation, migration and nested
# batches are excluded so that one batch is always one forward edit.
BATCH_ACTIONS = (
    "pattern_create", "pattern_edit", "pattern_duplicate", "pattern_derive",
    "event_add", "event_edit", "event_duplicate", "event_remove",
    "clip_place", "clip_move", "clip_duplicate", "clip_remove", "clip_resize", "clip_update",
    "clip_update_many", "clip_unique", "track_mix_edit", "instrument_track_create", "instrument_track_assign",
    "annotation_add", "annotation_edit", "annotation_remove", "track_context_set",
    "performance_create", "performance_edit", "performance_duplicate", "performance_remove", "performance_select",
    "directive_add", "directives_add", "directive_edit", "directive_remove",
    "production_create", "production_edit", "production_duplicate", "production_remove", "production_select",
    "tempo_point_set", "tempo_point_remove", "meter_point_set", "meter_point_remove", "pickup_set",
    # Material that passes the end and the Section that makes room for it are one undo step, and so are a paste,
    # a cut or a removal of several placements of different kinds.
    "section_append", "audio_clip_add", "audio_clip_edit", "audio_clip_duplicate", "audio_clip_remove",
    "vocal_phrase_add", "vocal_phrase_edit", "vocal_phrase_duplicate", "vocal_phrase_remove",
)
MAX_BATCH_STEPS = 64


class BatchStep(Arguments):
    action: Literal[BATCH_ACTIONS]
    args: dict[str, Any] = Field(description='Action arguments without project_id and revision. {"$ref": [step, "field"]} reads a string field returned by an earlier step')


class ApplyArguments(RevisionArguments):
    steps: list[BatchStep] = Field(min_length=1, max_length=MAX_BATCH_STEPS)
    identity_seed: Sha256 | None = Field(default=None, description="Makes new identities deterministic; used by Proposals")


class TrackContextSet(RevisionArguments):
    track_id: Identifier
    roles: list[Literal["melody", "bass", "harmony", "percussion", "rhythm", "pad", "texture", "countermelody", "accompaniment", "lead", "effect", "other"]] | None = None
    pitchedness: Literal["pitched", "unpitched", "mixed", "unknown"] | None = None
    note: StrictStr | None = None


class AnnotationAdd(RevisionArguments):
    annotation: dict[str, Any] = Field(description="An Annotation without id; validated by the score schema")


class AnnotationEdit(RevisionArguments):
    annotation_id: Identifier
    changes: dict[str, Any]


class AnnotationRemove(RevisionArguments):
    annotation_id: Identifier


Preserve = Literal["position", "time"]
PRESERVE = Field(default="position", description='"position" keeps every beat position (default); "time" is an explicit '
                 "ripple that keeps the elapsed start time of material at or after the edit")


class TempoPointSet(RevisionArguments):
    """Create or change a tempo point. Without point_id, a point at the same beat is changed, else one is created."""
    point_id: Identifier | None = None
    beat: Number | None = Field(default=None, ge=0, description="Position in quarter-note beats")
    bpm: Number | None = Field(default=None, gt=0, description="Tempo in units per minute")
    unit: Literal["1/2", "3/4", "1/4", "3/8", "1/8", "3/16", "1/16"] | None = Field(
        default=None, description="Reference unit; 3/8 is the dotted quarter. Quarter-note tempo must lie in (20, 300)")
    transition: Literal["step", "linear"] | None = Field(
        default=None, description="linear ramps in musical position to the next point's tempo; the last point is a step")
    preserve: Preserve = PRESERVE


class TempoPointRemove(RevisionArguments):
    point_id: Identifier | None = None
    beat: Number | None = None
    preserve: Preserve = PRESERVE


class MeterPointSet(RevisionArguments):
    """Create or change a meter point on a bar line of the meter before it (position by beat or bar)."""
    point_id: Identifier | None = None
    beat: Number | None = Field(default=None, ge=0)
    bar: StrictInt | None = Field(default=None, ge=1)
    numerator: StrictInt | None = Field(default=None, ge=1, le=64)
    denominator: Literal[1, 2, 4, 8, 16, 32] | None = None
    grouping: list[StrictInt] | None = Field(default=None, description="Accent groups in denominator units, e.g. [2, 2, 3]")


class MeterPointRemove(RevisionArguments):
    point_id: Identifier | None = None
    beat: Number | None = None


class PickupSet(RevisionArguments):
    pickup: Number = Field(ge=0, description="Quarter notes before bar 1 (bar 0); 0 removes the pickup")


class TimeReadArguments(ProjectArguments):
    revision: Sha256 | None = None


class TimeConvertArguments(TimeReadArguments):
    positions: list[dict[str, Any]] = Field(min_length=1, max_length=1000, description=(
        "Each names exactly one of beat, seconds, frame or bar (with optional offset in quarter notes)"))


GridDivision = Annotated[StrictStr, StringConstraints(pattern=r"^(bar|beat|group|1/(1|2|4|8|16|32|64)[T.]?)$")]


class TimeGridArguments(TimeReadArguments):
    start: Number = Field(ge=0)
    end: Number = Field(gt=0)
    division: GridDivision = Field(default="beat", description="bar, beat, group, a note value (1/8), a triplet (1/8T) or dotted (1/8.)")


class TimeSnapArguments(TimeReadArguments):
    positions: list[Number] = Field(min_length=1, max_length=1000)
    division: GridDivision = "beat"
    mode: Literal["nearest", "floor", "ceil", "free"] = "nearest"


class TimeDescription(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: StrictStr
    revision: Sha256
    tempo: Number
    meter: StrictStr
    beats: Number
    time: dict[str, Any] | None = Field(description="The authored Tempo and Meter Map, or null for constant tempo and meter")
    seconds: Number = Field(description="Elapsed seconds of the arrangement (without the tail)")
    map: dict[str, Any] = Field(description="TimeMap.describe(): kind, version, segments, meters and execution boundaries")
    bars: list[dict[str, Any]]


class TimePositions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: Sha256
    positions: list[dict[str, Any]]


class TimeGrid(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: Sha256
    division: StrictStr
    positions: list[dict[str, Any]]


class TimeSnapResult(TimeGrid):
    mode: StrictStr
    positions: list[Number]


class TimePreview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    diff: list[dict[str, Any]]
    changed: Any = None
    time: dict[str, Any] | None
    tempo: Number
    meter: StrictStr
    seconds_before: Number
    seconds_after: Number
    clip_starts_retimed: list[dict[str, Any]]
    invalidated_takes: list[StrictStr] = Field(description="Phrases whose selected take the edit would unselect (files are kept)")
    predicted_revision: Sha256


class TimePreviewArguments(RevisionArguments):
    action: Literal["tempo_point_set", "tempo_point_remove", "meter_point_set", "meter_point_remove", "pickup_set"]
    args: dict[str, Any] = Field(default_factory=dict, description="The edit's arguments without project_id and revision")


ARGUMENTS = {
    "section_append": SectionAppend,
    "tempo_point_set": TempoPointSet, "tempo_point_remove": TempoPointRemove, "meter_point_set": MeterPointSet,
    "meter_point_remove": MeterPointRemove, "pickup_set": PickupSet,
    "pattern_create": PatternCreate, "pattern_edit": PatternEdit, "pattern_duplicate": PatternDuplicate,
    "pattern_derive": PatternDerive,
    "event_add": EventAdd, "event_edit": EventEdit, "event_duplicate": EventDuplicate, "event_remove": EventTarget,
    "instrument_track_create": InstrumentTrackCreate,
    "clip_place": ClipPlace, "clip_move": ClipMove, "clip_duplicate": ClipDuplicate, "clip_remove": ClipTarget,
    "clip_resize": ClipResize, "clip_update": ClipUpdate, "clip_update_many": ClipUpdateMany, "clip_unique": ClipUnique,
    "composition_undo": RevisionArguments, "composition_redo": RevisionArguments, "track_mix_edit": TrackMixEdit,
    "annotation_add": AnnotationAdd, "annotation_edit": AnnotationEdit, "annotation_remove": AnnotationRemove,
    "track_context_set": TrackContextSet,
    "performance_create": PerformanceCreate, "performance_edit": PerformanceEdit,
    "performance_duplicate": PerformanceDuplicate, "performance_remove": PerformanceTarget,
    "performance_select": PerformanceSelect, "directive_add": DirectiveAdd, "directives_add": DirectivesAdd, "directive_edit": DirectiveEdit,
    "directive_remove": DirectiveTarget,
    "production_create": ProductionCreate, "production_edit": ProductionEdit, "production_duplicate": ProductionDuplicate,
    "production_remove": ProductionTarget, "production_select": ProductionSelect,
}


class PerformanceReadArguments(ProjectArguments):
    revision: Sha256 | None = None
    performance_id: Identifier | None = Field(default=None, description="Defaults to the selected Performance; 'neutral' for the authored interpretation")


class PerformanceViewArguments(PerformanceReadArguments):
    tracks: list[Identifier] | None = None


class RevisionReadArguments(ProjectArguments):
    revision: Sha256 | None = None


class NoArguments(Arguments):
    pass


# Performance read results ------------------------------------------------------------------------
class ResultModel(BaseModel):
    model_config = ConfigDict(extra="forbid")
class ProcessorResponseArguments(Arguments):
    processor: StrictStr
    parameters: dict[str, Number] = Field(default_factory=dict)


class ProcessorResponse(ResultModel):
    processor: StrictStr
    kind: Literal["frequency", "transfer", "decay"]
    unit: StrictStr
    frequency_hz: list[float] | None = None
    magnitude_db: list[float] | None = None
    input_db: list[float] | None = None
    output_db: list[float] | None = None
    signal: StrictStr | None = None
    window_ms: int | None = None
    energy_db: list[float] | None = None


class StorageArguments(Arguments):
    project_id: StrictStr | None = Field(default=None, description="Also report this project's render and retained audio")


class StorageClass(ResultModel):
    bytes: int
    files: int | None = None
    removable: StrictBool
    meaning: StrictStr


class StorageInventory(ResultModel):
    classes: dict[str, StorageClass]
    budget_bytes: int
    over_budget: StrictBool
    project_id: StrictStr | None = None


class StoragePruneArguments(Arguments):
    scope: Literal["reusable", "disposable"] = Field(description="reusable: production stage store; disposable: passages and interrupted writes")
    confirm: StrictBool = Field(False, description="Without confirm the result only lists what would be removed")
    to_budget: StrictBool = Field(False, description="Remove the oldest reusable stages only until the store fits its budget")


class StoragePruneResult(ResultModel):
    scope: StrictStr
    confirmed: StrictBool
    removed: list[StrictStr] | None = None
    would_remove: list[StrictStr] | None = None
    bytes: int
    budget_bytes: int | None = None


class PassageArguments(ProjectArguments):
    start: Number = Field(ge=0, description="Beat")
    end: Number = Field(gt=0, description="Beat")
    run: Identifier | None = None


class AuditionArguments(ProjectArguments):
    start: Number = Field(ge=0, description="Beat")
    end: Number = Field(gt=0, description="Beat")
    production_id: Identifier | None = Field(default=None, description="A named Production or legacy; default: the selected one")
    performance_id: Identifier | None = None


class AuditionJob(ResultModel):
    model_config = ConfigDict(extra="allow")
    id: StrictStr
    project: StrictStr
    revision: int
    source: StrictStr
    audition: dict[str, Any]
    state: StrictStr


class PassageResult(ResultModel):
    file: StrictStr
    stage: StrictStr
    start_frame: int
    end_frame: int
    sample_rate: int
    fades: StrictStr
    source_artifact: dict[str, Any]
    pcm: dict[str, Any]


class MasterReportArguments(ProjectArguments):
    run: Identifier | None = Field(default=None, description="A render job; default: the project's latest render")


class ChartsArguments(ProjectArguments):
    run: Identifier | None = Field(default=None, description="A render job; default: the render a request without run means")


class PlaybackTimingArguments(ProjectArguments):
    source: Sha256 = Field(description="Exact SHA-256 of the composition source the audio was rendered from")


class PlaybackTiming(ResultModel):
    project_id: StrictStr
    source: Sha256
    current_source: Sha256
    status: Literal["exact", "compatible", "differs", "unverified"]
    revision: StrictInt | None = None
    current_revision: StrictInt
    differences: list[StrictStr]
    reason: StrictStr


class JobArguments(Arguments):
    job: Identifier = Field(description="A render job id, as `render`, `production_audition` or `jobs` returned it")


class JobState(BaseModel):
    """A render job record with its state; other fields (timings, analysis, the passage) depend on the kind."""
    model_config = ConfigDict(extra="allow")
    id: StrictStr
    project: StrictStr
    state: Literal["queued", "running", "passed", "review", "failed", "cancelled", "unknown"]
    position: StrictInt | None = Field(default=None, description="1-based place in the queue while queued")
    error: StrictStr | None = None


class ChartsState(ResultModel):
    project_id: StrictStr
    run: StrictStr | None = None
    state: Literal["pending", "available", "error", "unavailable"]
    error: StrictStr | None = None
    evidence_reuse: dict[str, Any] | None = None
    seconds: StrictFloat | StrictInt | None = None


class MasterReport(ResultModel):
    project_id: StrictStr
    run: StrictStr | None = None
    production: StrictStr | None = None
    current: StrictBool
    declared: dict[str, Any] | None = None
    premaster: dict[str, Any] | None = None
    delivery: dict[str, Any] | None = None
    feasibility: dict[str, Any] | None = None
    compliance: dict[str, Any] | None = None
    available: StrictBool
    reason: StrictStr | None = None


class AutomationParameters(ResultModel):
    parameters: list[dict[str, Any]]
    interpolation: list[StrictStr]
    smoothing_ms: list[Number]
    block_frames: int
    semantics: StrictStr


class MasterReferences(ResultModel):
    references: list[dict[str, Any]]
    note: StrictStr


class ParameterCatalog(ResultModel):
    version: int
    parameters: list[dict[str, Any]]
class Identities(ResultModel):
    manifest: Sha256 | None
    composition: StrictStr
    production: StrictStr
    instrumentation: StrictStr
    context: StrictStr
    performances: dict[str, StrictStr]
    selected_performance: StrictStr
    productions: dict[str, StrictStr] | None = None
    selected_production: StrictStr = "legacy"
class PerformanceRow(ResultModel):
    id: StrictStr
    name: StrictStr
    description: StrictStr | None
    directives: int
    selected: StrictBool
    digest: StrictStr | None
class PerformanceList(ResultModel):
    revision: Sha256
    performances: list[PerformanceRow]
    selected: StrictStr
    identity: Identities
class PerformanceStatus(ResultModel):
    revision: Sha256
    performance: StrictStr
    directives: list[dict[str, Any]]
    errors: list[StrictStr]
    renderable: StrictBool
    lanes: dict[str, dict[str, Any]]
    resolved_digest: StrictStr
    render_dependency: StrictStr
    capabilities: dict[str, StrictStr]
class PerformanceView(ResultModel):
    revision: Sha256
    performance: StrictStr
    occurrences: list[dict[str, Any]]
    lanes: dict[str, dict[str, Any]]
    errors: list[StrictStr]
    vocal: Any
    gain: dict[str, list[list[float]]] = Field(default_factory=dict, description="Level-curve breakpoints per Track: [beat, dB]")


class CapabilityReport(ResultModel):
    revision: Sha256
    version: int
    instruments: list[dict[str, Any]]
    voices: list[dict[str, Any]]
    audio_tracks: list[dict[str, Any]]
class ProjectIdentity(Identities):
    revision: Sha256
    render_dependency: StrictStr


# ---- Native Graph Instruments (0.13) -----------------------------------------------------------------------------

GraphIdentifier = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9-]{0,47}$")]


class NativeBindingOptions(BaseModel):
    """Binding fields a caller may set; the graph pin is chosen by the operation itself."""
    model_config = ConfigDict(extra="forbid")
    policy: Literal["refuse", "steal", "legato"] | None = None
    pitch: Literal["key", "fixed"] | None = None
    fixed_key: StrictInt | None = Field(default=None, ge=0, le=127)
    velocity_curve: Number | None = Field(default=None, ge=.25, le=4)
    expression: Number | None = Field(default=None, ge=0, le=1)
    tail_seconds: Number | None = Field(default=None, ge=0, le=10)
    macros: list[dict[str, Any]] | None = Field(default=None, max_length=8)


class NativeInstrumentCreateArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: Identifier
    revision: Sha256
    graph_id: GraphIdentifier
    graph_revision: Sha256 | None = None
    owner_id: Identifier | None = None
    name: StrictStr | None = Field(default=None, min_length=1, max_length=120)
    voices: StrictInt = Field(default=8, ge=1, le=64)
    parameters: dict[str, Number] | None = None
    binding: NativeBindingOptions | None = None
    assign_track: StrictStr | None = None


class NativeInstrumentEditArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: Identifier
    revision: Sha256
    instrument_id: StrictStr
    scope: Literal["shared", "track"] = "shared"
    track_id: StrictStr | None = None
    graph_revision: Sha256 | None = None
    voices: StrictInt | None = Field(default=None, ge=1, le=64)
    parameters: dict[str, Number] | None = None
    binding: NativeBindingOptions | None = None
    name: StrictStr | None = Field(default=None, min_length=1, max_length=120)


class NativeInstrumentDuplicateArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: Identifier
    revision: Sha256
    instrument_id: StrictStr
    name: StrictStr | None = Field(default=None, min_length=1, max_length=120)


class NativeInstrumentRevisionsArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: Identifier
    instrument_id: StrictStr


class NativeRevision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: Sha256
    playable: StrictBool


class NativeInstrumentRevisions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current: Sha256
    head: Sha256 | None
    revisions: list[NativeRevision]


class NativeAuditionArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: Identifier
    instrument_id: StrictStr
    kind: Literal["note", "chord", "repeat", "velocity", "register", "polyphony"] = "note"
    key: StrictInt = Field(default=60, ge=0, le=127)
    velocity: StrictInt = Field(default=100, ge=1, le=127)
    seconds: Number = Field(default=1.0, ge=.05, le=8)
    overrides: dict[str, Any] | None = None


class MelodyInstrumentsArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: Identifier


class MelodyInstruments(BaseModel):
    """Instruments a Sample Lab melody can be auditioned on, with exact identities and diagnostics."""
    model_config = ConfigDict(extra="allow")
    project_id: Identifier
    revision: Sha256
    instruments: list[dict[str, Any]]
    limits: dict[str, Number]


class MelodyInstrumentReference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source: Literal["project", "library"]
    id: StrictStr = Field(min_length=1, max_length=120)


class MelodyNote(BaseModel):
    model_config = ConfigDict(extra="allow")
    key: StrictInt = Field(ge=0, le=127)
    onset: Number = Field(ge=0)
    offset: Number = Field(gt=0)
    velocity: StrictInt | None = Field(default=None, ge=1, le=127)


class MelodyAuditionArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: Identifier
    instrument: MelodyInstrumentReference
    notes: list[MelodyNote] = Field(min_length=1, max_length=400)
    transpose: StrictInt = Field(default=0, ge=-2, le=2)
    velocity: StrictInt | None = Field(default=None, ge=1, le=127)
    expected: Sha256 | None = None


class MelodyAudition(BaseModel):
    """An offline realization of melody notes on an actual Instrument. Never real-time; nothing is written."""
    model_config = ConfigDict(extra="allow")
    key: Sha256
    sha256: Sha256
    audio: dict[str, StrictStr]
    frames: StrictInt
    channels: StrictInt
    sample_rate: StrictInt
    duration: Number
    notes_end: Number
    realization: StrictStr
    reused: StrictBool
    realtime: Literal[False]
    instrument: dict[str, Any]


class LiveInstruments(MelodyInstruments):
    """Pitched Instruments with their live capability (#58, #59): `live.mode` is sampled, graph or unavailable, with
    the reason."""
    live_limits: dict[str, Number]
    reference: dict[str, Any]


class LiveInstrumentPrepareArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: Identifier
    instrument: MelodyInstrumentReference
    expected: Sha256 | None = None
    material: Literal["melody", "song"] = Field("melody", description="What the program plays: a melody needs a pitched "
        "Instrument; the song plays every Event as written, triggers on a native-pitch sampler included")


class LiveInstrumentProgram(BaseModel):
    """The bounded live program of a sampled Instrument (regions and checksummed samples) or of a native Graph
    Instrument (#59: typed interpreter nodes of its effective graph) at its exact identity. Read only; the offline
    engine stays the reference."""
    model_config = ConfigDict(extra="allow")
    key: Sha256
    instrument: dict[str, Any]
    mode: Literal["sampled", "graph"]
    realtime: Literal[True]
    regions: list[dict[str, Any]] | None = None
    samples: list[dict[str, Any]] | None = None
    decoded_bytes: StrictInt | None = None
    nodes: list[dict[str, Any]] | None = None
    limitations: list[StrictStr]

    @model_validator(mode="after")
    def complete(self):
        if self.mode == "sampled" and not (self.regions and self.samples and self.decoded_bytes is not None):
            raise ValueError("A sampled live program needs regions, samples and its decoded size")
        if self.mode == "graph" and not self.nodes:
            raise ValueError("A graph live program needs its nodes")
        return self


class NativeAudition(BaseModel):
    """An offline audition: preview key, per-channel measurements and voice evidence. Never real-time."""
    model_config = ConfigDict(extra="allow")
    key: Sha256
    sha256: Sha256
    duration: Number
    audio: dict[str, StrictStr]
    layout: Literal["mono", "stereo"]
    channels: StrictInt
    peak: Number
    evidence: dict[str, Any]
    realtime: Literal[False]
    notes: list[dict[str, Any]]
    tempo: Number
