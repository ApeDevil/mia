# SPDX-License-Identifier: GPL-3.0-or-later
"""Typed argument and result contracts for composition operations.

These models describe the JSON accepted by the shared Core. They gate calls before the transaction runs;
the composition transaction still performs the semantic validation that only the whole manifest can
decide (identities, revisions, projection rules)."""
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, RootModel, StrictBool, StrictFloat, StrictInt, StrictStr, StringConstraints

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


class ClipTarget(RevisionArguments):
    clip_id: Identifier


class ClipPosition(Arguments):
    start: Number | None = None
    track: Identifier | None = None


class ClipMove(ClipTarget):
    changes: ClipPosition


class ClipDuplicate(ClipTarget):
    changes: ClipPosition | None = None


class ClipUnique(ClipTarget):
    name: StrictStr | None = None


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


class DiffEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: StrictStr
    id: StrictStr
    before: Any = None
    after: Any = None


class SemanticDiff(RootModel[list[DiffEntry]]):
    pass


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
    "clip_update_many", "clip_unique", "track_mix_edit",
    "annotation_add", "annotation_edit", "annotation_remove", "track_context_set",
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


ARGUMENTS = {
    "pattern_create": PatternCreate, "pattern_edit": PatternEdit, "pattern_duplicate": PatternDuplicate,
    "pattern_derive": PatternDerive,
    "event_add": EventAdd, "event_edit": EventEdit, "event_duplicate": EventDuplicate, "event_remove": EventTarget,
    "clip_place": ClipPlace, "clip_move": ClipMove, "clip_duplicate": ClipDuplicate, "clip_remove": ClipTarget,
    "clip_resize": ClipResize, "clip_update": ClipUpdate, "clip_update_many": ClipUpdateMany, "clip_unique": ClipUnique,
    "composition_undo": RevisionArguments, "composition_redo": RevisionArguments, "track_mix_edit": TrackMixEdit,
    "annotation_add": AnnotationAdd, "annotation_edit": AnnotationEdit, "annotation_remove": AnnotationRemove,
    "track_context_set": TrackContextSet,
}
