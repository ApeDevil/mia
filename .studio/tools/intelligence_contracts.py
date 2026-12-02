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
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr

from .composition_contracts import Arguments, Identifier, Number, Sha256

Category = Literal["authored", "measured", "derived", "estimated", "interpretation", "proposal", "decision"]
Status = Literal["ok", "no_qualifying_result", "not_applicable", "insufficient_evidence", "ambiguous",
                 "unsupported", "unavailable"]


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid")


class NoArguments(Arguments):
    pass


class CatalogArguments(Arguments):
    effect: Literal["read", "derive", "mutate", "create", "render"] | None = None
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


class OperationDescription(OperationSummary):
    arguments_schema: dict[str, Any] | None
    result_schema: dict[str, Any] | None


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


class Observation(Record):
    schema_version: Literal[1] = 1
    id: Sha256 = Field(description="Digest of method, parameters, scope, knowledge and facet dependencies")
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


class Currency(Record):
    status: Literal["current", "stale", "unresolved"]
    revision: Sha256 = Field(description="Revision the currency check used")
    changed: list[StrictStr] = Field(description="Facets or knowledge collections whose inputs changed")
    reason: StrictStr | None = None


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
    digest: Sha256
    entries: list[StrictStr]


class KnowledgeCatalog(Record):
    collections: list[KnowledgeCollection]
