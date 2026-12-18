# SPDX-License-Identifier: GPL-3.0-or-later
"""Typed contracts for operation discovery and Musical Intelligence.

The Observation is Mia's evidence contract. Its `category` is semantic, not a display label:

- authored: asserted by a person in the score (only annotations and track context carry this);
- measured: read from rendered audio by a declared estimator, with the estimator's limits;
- derived: deterministic consequence of authored data (counts, intervals, recurrences);
- estimated: a ranked hypothesis about authored data (keys, chords); stays an estimate even though
  it is computed deterministically;
- interpretation: a reading that requires judgement; Mia never produces one automatically;
- proposal / decision: alternatives offered for change and the explicit human choice about them.

`status` distinguishes a valid result (`ok`, or the valid negative `no_qualifying_result`) from
results that do not answer the question: `not_applicable`, `insufficient_evidence`, `ambiguous`,
`unsupported` and `unavailable` (the method could not run, e.g. a missing render). Scores are never
probabilities; each method documents its score meaning and what scores are comparable with.
"""
from typing import Annotated, Any, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, NonNegativeInt, RootModel, StrictBool, StrictStr, StringConstraints

from .composition_contracts import Arguments, CompositionState, Identifier, Number, Sha256

Category = Literal["authored", "measured", "derived", "estimated", "interpretation", "proposal", "decision"]
Status = Literal["ok", "no_qualifying_result", "not_applicable", "insufficient_evidence", "ambiguous",
                 "unsupported", "unavailable"]


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid")


class NoArguments(Arguments):
    pass


class CatalogArguments(Arguments):
    effect: Literal["read", "derive", "mutate", "create", "render", "cache", "presentation", "attribution"] | None = None
    contract: Literal["complete", "arguments", "untyped"] | None = None


class OperationSummary(Record):
    name: StrictStr
    purpose: StrictStr
    effect: StrictStr
    availability: StrictStr
    contract: Literal["complete", "arguments", "untyped"]


class Catalog(Record):
    count: int
    coverage: dict[str, int]
    operations: list[OperationSummary]


class DescribeArguments(Arguments):
    name: StrictStr


class Failure(Record):
    kind: StrictStr
    meaning: StrictStr


class OperationDescription(OperationSummary):
    arguments_schema: dict[str, Any] | None
    result_schema: dict[str, Any] | None
    resources: dict[str, StrictStr] = Field(description="Where the operation runs and how its work is bounded")
    failures: list[Failure] = Field(description="Documented error kinds")


class SearchArguments(Arguments):
    query: StrictStr = Field(min_length=1, max_length=200)
    limit: int = Field(default=10, ge=1, le=50)


class SearchHit(Record):
    operation: StrictStr
    purpose: StrictStr
    match: Literal["alias", "text"]
    method: StrictStr | None = None
    method_purpose: StrictStr | None = None
    alias: StrictStr | None = None


class SearchResult(Record):
    query: StrictStr
    results: list[SearchHit]


class Scope(Arguments):
    """A musical selection. Without fields the whole project is selected."""
    tracks: list[Identifier] | None = Field(default=None, max_length=64)
    section: Identifier | None = None
    beats: tuple[Number, Number] | None = None
    occurrences: list[dict[str, Any]] | None = Field(default=None, max_length=4096,
                                                     description="Occurrence refs exactly as the musical view returns them")


class ViewArguments(Arguments):
    project_id: StrictStr
    revision: Sha256 | None = Field(default=None, description="Current or retained History revision; omit for current")
    scope: Scope | None = None
    include_occurrences: StrictBool = True
    performance: Annotated[StrictStr, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")] | None = Field(
        default=None, description="Attach a performed layer: a Performance identity, 'neutral' or 'selected'. Omit for the authored view")


class MusicalViewResult(Record):
    view_version: int
    source: dict[str, Any]
    tempo: Number
    meter: StrictStr
    beats: Number
    sections: list[dict[str, Any]]
    authored_context: dict[str, Any]
    tracks: list[dict[str, Any]]
    audio_clips: list[dict[str, Any]]
    selected: int
    facets: dict[str, Sha256]
    occurrences: list[dict[str, Any]] | None = None
    performance: dict[str, Any] | None = Field(default=None, description="The attached Performance, its resolved digest and blocking errors")


class KnowledgeReference(Record):
    id: StrictStr
    version: StrictStr
    digest: Sha256


class MethodReference(Record):
    id: StrictStr
    version: int


class Source(Record):
    project_id: StrictStr
    revision: Sha256 = Field(description="Exact composition revision the observation was computed from (provenance)")
    project_revision: int
    render: dict[str, Any] | None = None


class Dependencies(Record):
    facets: dict[str, Sha256]
    knowledge: list[KnowledgeReference] = []
    implementation: Sha256 | None = Field(default=None, description=(
        "Digest of the method's declared code and runtime dependencies; absent in records made before it was introduced"))


class Observation(Record):
    schema_version: Literal[1] = 1
    id: Sha256 = Field(description="Digest of method, version, implementation, parameters, scope, knowledge and facet dependencies")
    method: MethodReference
    category: Category
    status: Status
    scope: dict[str, Any]
    parameters: dict[str, Any]
    source: Source
    dependencies: Dependencies
    assumptions: list[StrictStr]
    score: dict[str, Any] | None = Field(default=None, description="What scores mean and what they may be compared with")
    result: Any
    reason: StrictStr | None = Field(default=None, description="Why the status is not ok")
    subject: dict[str, Any] | None = Field(default=None, description=(
        "Audio methods only (0.11): the exact audio analysed: kind, id, file checksum, frame interval, channel policy and "
        "decoded PCM digest. Absent for methods that read the score"))
    cost: dict[str, Any] | None = Field(default=None, description="Audio methods only: measured seconds of computation and of audio")

    def model_dump(self, **kwargs):
        """Records without an audio subject keep their exact earlier shape (no null subject or cost keys)."""
        data = super().model_dump(**kwargs)
        for key in ("subject", "cost"):
            if key in data and data[key] is None:
                del data[key]
        return data


class Currency(Record):
    status: Literal["current", "stale", "unverified", "unresolved"] = Field(description=(
        "current: inputs, knowledge and implementation match; stale: one changed (named in changed); unverified: inputs "
        "match but the record has no implementation digest; unresolved: the selection or method no longer exists"))
    revision: Sha256 = Field(description="Revision the currency check used")
    changed: list[StrictStr] = Field(description="Facets, knowledge collections, 'method' or 'implementation' that changed")
    reason: StrictStr | None = None


class EvidenceItem(Record):
    id: StrictStr
    readable: StrictBool
    subject: dict[str, Any] | None = None
    method: MethodReference | None = None
    category: Category | None = None
    status: Status | None = None
    source: Source | None = None
    scope: dict[str, Any] | None = None
    has_implementation_digest: StrictBool | None = None
    currency: Currency | None = None


class EvidenceList(Record):
    project_id: StrictStr
    evidence: list[EvidenceItem]


class ObservationResult(Record):
    observation: Observation
    cache: Literal["hit", "miss", "pinned"]
    currency: Currency
    pinned: StrictBool = False


class AnalysisArguments(Arguments):
    project_id: StrictStr
    method: StrictStr
    revision: Sha256 | None = None
    scope: Scope | None = None
    parameters: dict[str, Any] = {}
    subject: dict[str, Any] | None = Field(default=None, description=(
        "Audio methods only: {kind: asset|vocal-take|render, id, expected?, run?, frames?: [start, end], channel?: 'mix'|index}"))


class ObservationArguments(Arguments):
    project_id: StrictStr
    observation_id: Sha256


class MethodDescription(Record):
    id: StrictStr
    version: int
    category: Category
    level: Literal["micro", "meso", "macro", "acoustic"]
    purpose: StrictStr
    facets: list[StrictStr]
    knowledge: list[StrictStr]
    applicability: StrictStr
    score: dict[str, Any] | None
    parameters_schema: dict[str, Any]
    subject: Literal["score", "audio"] = Field(default="score", description="What the method reads: the musical view or one audio subject")


class MethodCatalog(Record):
    methods: list[MethodDescription]


class KnowledgeCollection(Record):
    id: StrictStr
    version: StrictStr
    kind: StrictStr
    title: StrictStr
    tradition: StrictStr
    assumptions: list[StrictStr]
    purpose: StrictStr
    license: StrictStr
    sources: list[dict[str, Any]]
    verification: StrictStr | None
    claims: list[StrictStr] | None = Field(default=None, description="Claim kinds of the entries (Mia 0.11)")
    depends_on: list[StrictStr] | None = None
    digest: Sha256
    entries: list[StrictStr]


class KnowledgeCatalog(Record):
    collections: list[KnowledgeCollection]


class ScaleDefinition(Record):
    id: StrictStr
    name: StrictStr
    steps: list[Annotated[int, Field(ge=0, le=11)]]


class ScaleCatalog(Record):
    """The scale collection's entries with their semitone steps, for clients that map degrees to keys (#37)."""
    collection: StrictStr
    version: StrictStr
    digest: Sha256
    scales: list[ScaleDefinition]


class LegacyAnnotationArguments(Arguments):
    project_id: StrictStr
    revision: Sha256
    preview_token: Sha256 | None = None
    apply: StrictBool = False


class LegacyMigrationPreview(Record):
    revision: Sha256
    preview_token: Sha256
    proposed: list[dict[str, Any]] = Field(description="Annotations that applying the token would add")
    kept_as_text: list[dict[str, Any]] = Field(description="Legacy labels that stay text, with the reason")
    already_migrated: int
    legacy_text_unchanged: Literal[True]
    assumptions: list[StrictStr]


class LegacyMigrationResult(RootModel):
    """The preview without `apply`; the applied composition state with `apply` and the token."""
    root: Union[LegacyMigrationPreview, CompositionState]


class ProjectRevisionArguments(Arguments):
    project_id: StrictStr
    revision: Sha256 | None = None


class AnnotationState(Record):
    id: StrictStr
    kind: StrictStr
    status: Literal["current", "historical", "changed", "unresolved"] = Field(description=(
        "current: the cited material exists and is placed as cited; historical: a cited Pattern revision exists but no "
        "current Clip places it; changed: cited material's pitch or timing changed since it was asserted; unresolved: "
        "cited material no longer exists"))
    reason: StrictStr | None
    value: dict[str, Any] | None = None
    target: StrictStr | None = Field(default=None, description="Target type: occurrences, pattern, span or section")
    source: StrictStr | None = Field(default=None, description="Provenance source; agent assertions are never human decisions")
    agent: StrictStr | None = None
    occurrences: list[dict[str, Any]]


class AnnotationStatus(Record):
    revision: Sha256
    annotations: list[AnnotationState]


# ---- Proposals ----------------------------------------------------------------------------------

class ChromaticTransposition(Arguments):
    kind: Literal["chromatic-transposition"]
    semitones: int = Field(ge=-48, le=48, strict=True)


class DiatonicTransposition(Arguments):
    kind: Literal["diatonic-transposition"]
    steps: int = Field(ge=-28, le=28, strict=True)


class Inversion(Arguments):
    kind: Literal["inversion"]
    mode: Literal["chromatic", "diatonic"] = "chromatic"
    axis: int | None = Field(default=None, ge=0, le=127, strict=True, description="MIDI key; the first selected note when omitted")


class Retrograde(Arguments):
    kind: Literal["retrograde"]


class Augmentation(Arguments):
    kind: Literal["augmentation"]
    factor: Literal[1.5, 2, 3, 4] = 2


class Diminution(Arguments):
    kind: Literal["diminution"]
    factor: Literal[0.25, 0.5, 0.75] = 0.5


class RhythmicDisplacement(Arguments):
    kind: Literal["rhythmic-displacement"]
    beats: Number = Field(ge=-16, le=16)


Simple = Annotated[Union[ChromaticTransposition, DiatonicTransposition, Inversion, Retrograde, Augmentation,
                         Diminution, RhythmicDisplacement], Field(discriminator="kind")]


class Chain(Arguments):
    kind: Literal["chain"]
    steps: list[Simple] = Field(min_length=2, max_length=4)


Transformation = Annotated[Union[ChromaticTransposition, DiatonicTransposition, Inversion, Retrograde, Augmentation,
                                 Diminution, RhythmicDisplacement, Chain], Field(discriminator="kind")]


class ScaleConstraint(Arguments):
    tonic_pitch_class: int = Field(ge=0, le=11, strict=True)
    scale: StrictStr


class Constraints(Arguments):
    scale: ScaleConstraint | None = None
    key_range: tuple[int, int] | None = None
    register_shift: int | None = Field(default=None, ge=0, le=48, description="Largest change of the median key")
    span: int | None = Field(default=None, ge=0, le=127, description="Largest pitch span in semitones")
    event_count: tuple[int, int] | None = None
    duration: Number | None = Field(default=None, gt=0, description="Largest extent in beats")


# The shared creative constraint contract (Mia 0.11); its checks live in tools/creative_constraints.py.
Preserve = Literal["tracks", "melody", "rhythm"]
Preference = Literal["stepwise", "common_tones", "contrary_motion", "smooth_bass", "root_position", "contrast",
                     "simplicity", "convention"]

class Hard(Arguments):
    scale: ScaleConstraint | None = None
    key_range: tuple[int, int] | None = Field(default=None, description="Lowest and highest MIDI key of generated notes")
    register_shift: int | None = Field(default=None, ge=0, le=48, description="Largest change of the median key")
    span: int | None = Field(default=None, ge=0, le=127, description="Largest pitch span in semitones")
    event_count: tuple[int, int] | None = None
    duration: Number | None = Field(default=None, gt=0, description="Largest extent in beats")
    density: Number | None = Field(default=None, gt=0, le=32, description="Most generated note onsets per beat")
    preserve: list[Preserve] = Field(default_factory=lambda: ["tracks"], max_length=3,
                                     description="What the applied alternative must leave untouched: existing Tracks "
                                                 "and their Clips, the given melody's pitches, or its rhythm")


class CreativeConstraints(Arguments):
    hard: Hard = Field(default_factory=Hard)
    prefer: dict[Preference, Number] = Field(default_factory=dict, description="Weights from 0 to 10; omitted terms use "
                                                                                "the generator's documented defaults")
    tradition: StrictStr | None = Field(default=None, description="Convention collection set, e.g. common-practice")



class Placement(Arguments):
    track: Identifier
    start: Number = Field(ge=0)


class Application(Arguments):
    mode: Literal["family", "revision"] = "family"
    update_clips: list[Identifier] | None = Field(default=None, max_length=128)
    placement: Placement | None = None
    name: StrictStr | None = None


class ProposalGenerateArguments(Arguments):
    project_id: StrictStr
    revision: Sha256
    pattern_id: Identifier
    pattern_revision: int | None = Field(default=None, ge=1)
    event_ids: list[Identifier] | None = Field(default=None, min_length=2, max_length=256)
    transformations: list[Transformation] = Field(min_length=1, max_length=12)
    constraints: Constraints | None = None
    application: Application | None = None


class PerformanceProposalArguments(Arguments):
    project_id: StrictStr
    revision: Sha256
    target: dict[str, Any] = Field(description="A Clip, Section, span or vocal-phrase directive target")
    performance_id: Identifier | None = Field(default=None, description="An existing named Performance; omitted creates a new one")
    name: Annotated[str, StringConstraints(min_length=1, max_length=100)] | None = None
    styles: list[Identifier] | None = Field(default=None, min_length=1, max_length=12,
                                            description="Styles of performance_proposal_styles; omitted offers every style for the target")


class PerformanceProposalStyles(Record):
    generator: dict[str, Any]
    instrumental: dict[str, str]
    vocal: dict[str, str]


class ProductionProposalArguments(Arguments):
    project_id: StrictStr
    revision: Sha256
    production_id: Identifier = Field(description="A named Production with a current render at this revision")
    kinds: list[Identifier] | None = Field(default=None, min_length=1, max_length=4,
                                           description="Kinds of production_proposal_kinds; omitted offers every kind")
    peak_dbfs: Number = Field(default=-6, description="Requested sample peak for master-trim and gain-staging")
    target_lufs: Number = Field(default=-16, description="Integrated loudness target for loudness-target")
    max_true_peak: Number = Field(default=-1, description="True-peak ceiling for loudness-target")
    run: Identifier | None = Field(default=None, description="Render job of the Production to measure; the project's current render when omitted")


class TranscriptionProposalArguments(Arguments):
    project_id: StrictStr
    revision: Sha256
    observation_id: Sha256 = Field(description="A current note-candidates Observation of an audio subject")
    instrument_id: Identifier | None = Field(default=None, description="Create a new instrumental Track for this Instrument")
    track_id: Identifier | None = Field(default=None, description="Or place the Clip on this existing instrumental Track")
    track_name: Annotated[str, StringConstraints(min_length=1, max_length=80)] | None = None
    tempo: Number | None = Field(default=None, ge=20, le=400, description="Interpretation tempo converting seconds to beats; "
                                 "the project tempo when omitted. The project tempo never changes.")
    anchor_beat: Number = Field(default=0, ge=0, description="Arrangement beat where the interval's start is placed")
    grids: list[Literal["1/4", "1/8", "1/16", "1/8T", "1/16T"]] | None = Field(default=None, min_length=1, max_length=5)
    velocity: int = Field(default=96, ge=1, le=127, description="Velocity of every Event; not measured")
    measured: StrictBool = True
    performed: StrictBool = True
    constraints: CreativeConstraints | None = None


class HarmonizationArguments(Arguments):
    project_id: StrictStr
    revision: Sha256
    pattern_id: Identifier = Field(description="The melody Pattern; the accompaniment is placed wherever its revision is placed")
    pattern_revision: int | None = Field(default=None, ge=1)
    key: StrictStr | None = Field(default=None, description="Major or minor key; estimated from the melody when omitted")
    harmonic_rhythm: Literal["bar", "half-bar"] = "bar"
    complexity: Literal["triads", "sevenths", "chromatic"] = "sevenths"
    alternatives: int = Field(default=4, ge=1, le=6)
    instrument_id: Identifier | None = None
    track_id: Identifier | None = None
    track_name: Annotated[str, StringConstraints(min_length=1, max_length=80)] | None = None
    annotations: StrictBool = Field(default=False, description="Also add chord annotations with provenance 'proposal'")
    velocity: int = Field(default=70, ge=1, le=127)
    constraints: CreativeConstraints | None = None


class ChordSource(Arguments):
    kind: Literal["annotations", "proposal", "observation"]
    start: Number | None = Field(default=None, ge=0)
    end: Number | None = Field(default=None, gt=0)
    proposal_id: Sha256 | None = None
    alternative_id: Identifier | None = None
    observation_id: Sha256 | None = None


class BassLineArguments(Arguments):
    project_id: StrictStr
    revision: Sha256
    chords: ChordSource
    styles: list[Literal["sustained-root", "root-fifth", "inversion-led", "approach", "arpeggio", "pedal", "rhythm"]] | None = Field(
        default=None, min_length=1, max_length=7)
    bass_range: tuple[int, int] | None = Field(default=None, description="Lowest and highest MIDI key of the line; the instrument's practical range when omitted")
    range_entry: Identifier = Field(default="electric-bass", description="An instrument-ranges entry for range checks")
    instrument_id: Identifier | None = None
    track_id: Identifier | None = None
    track_name: Annotated[str, StringConstraints(min_length=1, max_length=80)] | None = None
    rhythm_track: Identifier | None = Field(default=None, description="A Track whose onsets give the rhythm style its rhythm")
    velocity: int = Field(default=96, ge=1, le=127)
    key: StrictStr | None = Field(default=None, description="Key for the pedal style; the project key when omitted")
    constraints: CreativeConstraints | None = None


class CreativeStyles(Record):
    generator: dict[str, Any]
    styles: dict[str, str]
    harmonization: dict[str, Any]
    constraints: dict[str, Any]


class ProductionProposalKinds(Record):
    generator: dict[str, Any]
    kinds: dict[str, str]
    rationale: str


class ProductionProposalVerifyArguments(Arguments):
    project_id: StrictStr
    proposal_id: Sha256
    alternative_id: Identifier
    run: Identifier | None = Field(default=None, description="Render job; the current render when omitted")


class ProductionProposalVerification(Record):
    state: Literal["compared", "unavailable"]
    reason: str | None = None
    applied: bool | None = None
    render_current: bool | None = None
    render_production: str | None = None
    production_matches: bool | None = None
    rows: list[dict[str, Any]] = Field(default_factory=list)
    met: bool | None = None
    not_predicted: list[str] = Field(default_factory=list)
    meaning: str | None = None


class EmptyArguments(Arguments):
    pass


class ProposalResult(Record):
    proposal: dict[str, Any]
    decisions: list[dict[str, Any]]
    applicability: dict[str, Any]
    previews: dict[str, Any]


class ProjectOnlyArguments(Arguments):
    project_id: StrictStr


class ProposalList(Record):
    proposals: list[dict[str, Any]]


class ProposalArguments(Arguments):
    project_id: StrictStr
    proposal_id: Sha256


class ProposalPreviewArguments(ProposalArguments):
    alternative_id: Identifier
    wait: StrictBool = False


class PreviewState(Record):
    model_config = ConfigDict(extra="allow")
    state: Literal["running", "rendered", "failed"]
    alternative: StrictStr


class PreviewUsage(Record):
    proposal_id: StrictStr
    alternative: StrictStr
    state: Literal["running", "rendered", "failed"]
    reason: Literal["running", "failed", "orphaned", "decision-evidence", "unchosen", "open", "stale", "rejected", "withdrawn"]
    referenced: StrictBool
    compacted: StrictBool
    bytes: NonNegativeInt
    unique_bytes: NonNegativeInt
    linked_bytes: NonNegativeInt
    intermediate_bytes: NonNegativeInt


class PreviewStorage(Record):
    project_id: StrictStr
    previews: list[PreviewUsage]
    unique_bytes: NonNegativeInt
    reclaimable_unreferenced_bytes: NonNegativeInt
    reclaimable_intermediate_bytes: NonNegativeInt
    cache_bytes: NonNegativeInt
    budget_bytes: NonNegativeInt
    over_budget: StrictBool
    policy: StrictStr


class PreviewPruneArguments(ProjectOnlyArguments):
    scope: Literal["unreferenced", "intermediates"] = Field(
        description="unreferenced removes whole previews nobody relies on; intermediates keeps listening audio and Review reports")
    confirm: StrictBool = Field(False, description="Without confirm the result only lists what would be removed")


class PlannedRemoval(Record):
    proposal_id: StrictStr
    alternative: StrictStr
    reason: StrictStr
    removes: StrictStr
    bytes: NonNegativeInt


class PreviewPruneResult(Record):
    scope: Literal["unreferenced", "intermediates"]
    confirmed: StrictBool
    removed: Optional[list[PlannedRemoval]] = None
    would_remove: Optional[list[PlannedRemoval]] = None
    bytes: NonNegativeInt
    kept_referenced: NonNegativeInt
    cache_bytes: NonNegativeInt
    budget_bytes: NonNegativeInt


class Decision(Arguments):
    decided_by: StrictStr = Field(min_length=1, max_length=120)
    channel: Literal["browser", "cli", "agent"]
    human_confirmed: StrictBool = False
    statement: StrictStr | None = Field(default=None, max_length=500)


class ProposalApplyArguments(ProposalArguments):
    alternative_id: Identifier
    revision: Sha256
    decision: Decision = Field(description="Required explicit decision: who decided (a claim, not verified), the channel, "
                               "whether a person confirmed it, and an optional statement. The channel must match the "
                               "transport: browser decisions come only from the loopback UI; an agent decision can "
                               "never be human-confirmed.")


class ProposalApplyResult(Record):
    model_config = ConfigDict(extra="allow")
    revision: Sha256
    project: dict[str, Any]
    already_applied: StrictBool
    decision: dict[str, Any]
    proposal: dict[str, Any]


class ProposalRejectArguments(ProposalArguments):
    decision: Decision
    kind: Literal["rejected", "withdrawn"] = "rejected"
    reason: StrictStr | None = Field(default=None, max_length=500)


class RealizationArguments(Arguments):
    project_id: StrictStr
    revision: Sha256 | None = None
    scope: Scope | None = None
    parameters: dict[str, Any] = {}
