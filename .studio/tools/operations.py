# SPDX-License-Identifier: GPL-3.0-or-later
"""The registry of shared Core operations: the single source of truth for dispatch and discovery.

Every name the browser, the CLI or an agent can call is declared here exactly once, with its purpose,
its effect on authoritative state, its availability and the extent of its typed contract. Dispatch looks
operations up in this registry, so the advertised inventory cannot drift from what actually runs.

An argument model is a validation gate: a call that violates it is rejected before the operation runs,
and the original arguments are then passed unchanged, so domain code keeps its own deeper checks. A
contract is "complete" only when both argument and result models exist and are verified by tests.
"""
from dataclasses import dataclass, field
from enum import Enum
from functools import cache
from contextvars import ContextVar
from importlib import import_module
from inspect import signature
from typing import Any

from pydantic import BaseModel, ValidationError

from .lazy import numeric

numeric()   # before Mia's modules import numpy or soundfile (#94)


class Effect(str, Enum):
    READ = "read"            # Returns existing state without changing it.
    DERIVE = "derive"        # Computes derived information; may fill a disposable cache.
    MUTATE = "mutate"        # Changes authoritative project state through a revision-checked transaction.
    CREATE = "create"        # Creates new owned resources or records without editing an existing score.
    RENDER = "render"        # Produces audio through the production or preview engines.
    CACHE = "cache"          # Removes disposable derived files on explicit request; never project state or evidence.
    PRESENT = "presentation"  # Changes project presentation metadata only; never the score, renders or analysis.
    ATTRIBUTE = "attribution"  # Changes credit defaults or confirmed credits only; never the score, assets or their rights.


class Availability(str, Enum):
    CORE = "core"                              # Works in every installation.
    OPTIONAL_VOICES = "optional-voice-runtime"  # Needs an optional, separately installed voice engine.


@dataclass(frozen=True)
class Operation:
    name: str
    target: str                       # "module:function" relative to the tools package.
    purpose: str
    effect: Effect
    availability: Availability = Availability.CORE
    arguments: type[BaseModel] | None = None
    result: type[BaseModel] | None = None
    bind: dict[str, Any] = field(default_factory=dict)  # Fixed keyword arguments, e.g. a composition action.

    @property
    def contract(self):
        if self.arguments and self.result:
            return "complete"
        return "arguments" if self.arguments else "untyped"

    def function(self):
        module, _, attribute = self.target.partition(":")
        return getattr(import_module(f"tools.{module}"), attribute)

    def describe(self, schemas=False):
        value = {"name": self.name, "purpose": self.purpose, "effect": self.effect.value,
                 "availability": self.availability.value, "contract": self.contract}
        if schemas:
            value["arguments_schema"] = self.arguments.model_json_schema() if self.arguments else None
            value["result_schema"] = self.result.model_json_schema() if self.result else None
            value["resources"] = resources(self)
            value["failures"] = failures(self)
        return value

    def invoke(self, args):
        if not isinstance(args, dict):
            raise ValueError(f"Arguments for {self.name} must be a JSON object")
        if self.arguments is not None:
            try:
                self.arguments.model_validate(args)
            except ValidationError as error:
                raise ValueError(f"Invalid arguments for {self.name}: {plain_refusal(error)}") from None
        function = self.function()
        try:
            signature(function).bind(**self.bind, **args)
        except TypeError as error:          # a missing or unknown argument, named for the caller (0.14)
            raise ValueError(f"Invalid arguments for {self.name}: {error}; see operation_describe") from None
        return function(**self.bind, **args)


def plain_refusal(error, limit=4):
    """A pydantic refusal in words: each message with the field it concerns, without pydantic's framing or links
    (0.14: every client shows the same readable reason)."""
    parts = []
    for item in error.errors(include_url=False)[:limit]:
        message = item["msg"].removeprefix("Value error, ")
        where = ".".join(str(part) for part in item.get("loc", ()) if not str(part).startswith("function-"))
        parts.append(message if item["type"] == "value_error" or not where else f"{where}: {message}")
    more = len(error.errors()) - limit
    return "; ".join(parts) + (f" (and {more} more)" if more > 0 else "")


# The client transport that delivered the current call, observed by the adapter rather than claimed by
# the caller: "browser" (loopback UI with its session token), "cli" (./music mia) or "in-process".
TRANSPORT = ContextVar("mia_transport", default="in-process")


def _composition(name, purpose, effect=Effect.MUTATE):
    from . import composition_contracts as contracts
    return Operation(name, "composition_ops:mutate", purpose, effect, bind={"action": name},
                     arguments=contracts.ARGUMENTS.get(name),
                     result=contracts.CompositionState if name in contracts.ARGUMENTS else None)


def _declarations():
    from . import composition_contracts as contracts
    from . import intelligence_contracts as mi
    from . import attribution, presentation
    R, D, M, C, X, K = Effect.READ, Effect.DERIVE, Effect.MUTATE, Effect.CREATE, Effect.RENDER, Effect.CACHE
    P, A = Effect.PRESENT, Effect.ATTRIBUTE
    o = Operation
    yield from [
        # Catalogue and discovery
        o("operations", "operations:catalog", "List every Core operation with purpose, effect, availability and contract coverage.", R,
          arguments=mi.CatalogArguments, result=mi.Catalog),
        o("operation_describe", "operations:describe", "Describe one operation, including its validated argument and result schemas.", R,
          arguments=mi.DescribeArguments, result=mi.OperationDescription),
        o("operation_search", "operations:search", "Find operations and analysis methods by common names (BPM, detect key, audio to MIDI) or by words of their purpose.", R,
          arguments=mi.SearchArguments, result=mi.SearchResult),
        # Library and sounds
        o("library", "mia_core:library", "Search the shared catalogue of sounds, samples, instruments, voices, recordings or primitives.", R),
        o("library_summary", "mia_core:library_summary", "Summarize the sound library and recently saved variants.", R),
        o("recent_sounds", "mia_core:recent_sounds", "List recently saved sound variants.", R),
        o("coverage", "mia_core:coverage", "Count measured sound coverage by morphology, generator and frequency band.", D),
        o("assets", "mia_core:assets", "List shared and project-local registered assets with provenance.", R),
        o("profiles", "mia_core:profile_catalog", "List workspace profiles that order destinations for different creative practices.", R),
        o("sound", "mia_core:sound_inspect", "Inspect a legacy Sound Object with its measured preview.", D),
        o("preview", "mia_core:sound_preview", "Render a disposable preview of a legacy Sound Object with parameter changes.", X),
        o("variant", "mia_core:sound_variant", "Save an immutable variant of a legacy Sound Object from an exact source revision.", C),
        o("sweep", "mia_core:experiment", "Run and retain a bounded parameter sweep of a legacy Sound Object.", X),
        o("experiments", "mia_core:experiments", "List retained sound sweeps.", R),
        # Projects, rendering and review
        o("projects", "mia_core:projects", "List discovered projects by stable identity.", R),
        o("project", "mia_core:project_info", "Inspect one project with render state, assets, sessions and acceptance.", R),
        o("create", "workspace:create_project", "Create an empty draft project.", C),
        o("add_sound", "mia_core:add_sound", "Add a legacy Sound Object as a sampler track in a legacy draft.", M),
        o("graph_sample_assign", "mia_core:graph_sample_assign", "Materialize a graph Sound Object as a sampler track in a legacy draft.", M),
        o("render", "mia_core:run_job", "Start an isolated production render job for the current project revision, optionally of a named Performance or through a named Production (or legacy) without selecting it.", X),
        o("jobs", "mia_core:jobs", "List recent render jobs.", R),
        o("job", "mia_core:job_status", "Read one render job's state and result.", R),
        o("job_cancel", "mia_core:job_cancel", "Cancel a queued render job before it starts; a running render is not stopped.", X,
          arguments=contracts.JobArguments, result=contracts.JobState),
        o("masters", "workspace:list_masters", "List human-accepted masters with integrity checks.", R),
        o("production_review", "mia_review:production_review", "Read render evidence, analysis and retained performances for Review.", R),
        o("production_charts", "mia_review:production_charts", "Draw a render's Review charts when they are pending after an interruption or failed; reuses equal charts and never changes audio or measurements.", D,
          arguments=contracts.ChartsArguments, result=contracts.ChartsState),
        o("project_catalog", "mia_review:project_catalog", "Summarize every project for Home and Projects.", R),
        o("presentation_inspect", "presentation:presentation_inspect", "Read a project's presentation metadata, such as organizational Track colours and Clip groups.", R,
          arguments=presentation.PresentationArguments, result=presentation.PresentationState),
        o("presentation_edit", "presentation:presentation_edit", "Change organizational Track colours and Clip groups outside the score, without a composition revision.", P,
          arguments=presentation.PresentationEditArguments, result=presentation.PresentationState),
        o("creator_profile_inspect", "attribution:creator_profile_inspect", "Read the optional private creator profile whose values every project may suggest as credits.", R,
          arguments=attribution.EmptyArguments, result=attribution.ProfileState),
        o("creator_profile_edit", "attribution:creator_profile_edit", "Set or clear creator profile values on this machine; confirmed credits never change.", A,
          arguments=attribution.ProfileEditArguments, result=attribution.ProfileState),
        o("credits_inspect", "attribution:credits_inspect", "Resolve a project's suggested, confirmed and unresolved credits with each asset's provenance and permissions.", R,
          arguments=attribution.AttributionArguments, result=attribution.CreditsState),
        o("credit_settings_edit", "attribution:credit_settings_edit", "Set project credit defaults or per-asset exceptions outside the score; explicit asset data still wins.", A,
          arguments=attribution.SettingsEditArguments, result=attribution.CreditsState),
        o("credits_confirm", "attribution:credits_confirm", "Record a person's confirmation of current credit values, appended to the project's credit history.", A,
          arguments=attribution.ConfirmArguments, result=attribution.CreditsState),
        o("output_credits", "attribution:output_credits", "Group the credits of the material one render actually used into unresolved, inherited and confirmed; pending credits never block a private render.", R,
          arguments=attribution.OutputCreditsArguments, result=attribution.OutputCredits),
        o("credit_exceptions_edit", "attribution:credit_exceptions_edit", "Mark selected clips', tracks' or assets' material as external, set their credits or revert them to the applicable defaults in one revision, or preview that.", A,
          arguments=attribution.ExceptionsEditArguments, result=attribution.ExceptionsEditResult),
        o("output_finalize", "attribution:output_finalize", "Summarize a render's original contributions, contributors and exceptions with only what the intended private, master or export output still requires.", R,
          arguments=attribution.FinalizeArguments, result=attribution.FinalCredits),
        o("output_credits_confirm", "attribution:output_credits_confirm", "Record one person's confirmation of every applicable original credit of a render; refused while a permission refuses the intended output.", A,
          arguments=attribution.OutputConfirmArguments, result=attribution.FinalCredits),
        o("playback_timing", "mia_review:playback_timing", "Tell whether audio rendered from one composition source shares the open composition's timing, for the Arrangement playhead.", R,
          arguments=contracts.PlaybackTimingArguments, result=contracts.PlaybackTiming),
        o("stem_monitor_manifest", "stem_monitor:manifest", "Describe verified, frame-aligned track stems of one render for monitoring.", R),
        # Composition: inspection, history and migration
        o("composition_inspect", "composition_ops:inspect", "Read the authored manifest and its exact source digest.", R,
          arguments=contracts.ProjectArguments, result=contracts.CompositionState),
        o("composition_diff", "composition_ops:difference", "Compare two retained composition snapshots semantically.", R,
          arguments=contracts.DiffArguments, result=contracts.SemanticDiff),
        o("composition_migrate", "composition_ops:migration", "Preview, or apply with its token, the explicit migration of a legacy score to v2.", M,
          arguments=contracts.MigrationArguments),
        o("pattern_inspect", "composition_ops:pattern_inspect", "Read one Pattern revision.", R,
          arguments=contracts.PatternInspectArguments, result=contracts.PatternState),
        o("composition_apply", "composition_ops:apply_batch", "Apply a bounded batch of semantic edits as one revision and one undo step.", M,
          arguments=contracts.ApplyArguments, result=contracts.CompositionState),
        _composition("section_append", "Append a named Section at the end of the arrangement without moving existing material."),
        # Musical Time: the Tempo Map and Meter Map of a v2 composition
        o("time_describe", "time_ops:describe", "Read the Tempo Map, Meter Map, their projection and the bar lines.", R,
          arguments=contracts.TimeReadArguments, result=contracts.TimeDescription),
        o("time_convert", "time_ops:convert", "Convert positions between beats, seconds, frames, ticks and bar:beat through the TimeMap.", R,
          arguments=contracts.TimeConvertArguments, result=contracts.TimePositions),
        o("time_grid", "time_ops:grid", "List grid positions with bar:beat labels and accents: bars, beats, accent groups, straight, triplet or dotted note values.", R,
          arguments=contracts.TimeGridArguments, result=contracts.TimeGrid),
        o("time_snap", "time_ops:snap", "Snap positions to a grid of the Meter Map (nearest, floor, ceil) or leave them free.", R,
          arguments=contracts.TimeSnapArguments, result=contracts.TimeSnapResult),
        o("time_preview", "time_ops:preview", "Preview a tempo, meter or pickup edit without writing: the new map and retimed material.", R,
          arguments=contracts.TimePreviewArguments, result=contracts.TimePreview),
        _composition("tempo_point_set", "Create or change a tempo point (value, reference unit, step or linear transition); position-preserving unless preserve is time."),
        _composition("tempo_point_remove", "Remove a tempo point after the first; position-preserving unless preserve is time."),
        _composition("meter_point_set", "Create or change a meter point on a bar line, with optional accent grouping; never moves material."),
        _composition("meter_point_remove", "Remove a meter change after the first; never moves material."),
        _composition("pickup_set", "Set or remove the pickup (bar 0) before bar 1; never moves material."),
        _composition("pattern_create", "Create a Pattern family, optionally with initial Events."),
        _composition("pattern_edit", "Create a new Pattern revision with changed name, length or description."),
        _composition("pattern_duplicate", "Copy a Pattern revision into a new independent family with new Event identities."),
        _composition("pattern_derive", "Write one complete new Pattern revision, or a new family, from an explicit Event list."),
        _composition("event_add", "Add an Event in a new Pattern revision."),
        _composition("event_edit", "Change an Event in a new Pattern revision, preserving its identity."),
        _composition("event_duplicate", "Copy an Event with a new identity in a new Pattern revision."),
        _composition("event_remove", "Remove an Event in a new Pattern revision."),
        _composition("clip_place", "Place a Pattern revision on a Track."),
        _composition("clip_move", "Move a Clip in time or to another Track."),
        _composition("clip_duplicate", "Copy a Clip with a new identity."),
        _composition("clip_remove", "Remove a Clip."),
        _composition("clip_resize", "Change a Clip's start, source window or length."),
        _composition("clip_update", "Pin a Clip to another revision of its Pattern."),
        _composition("clip_update_many", "Pin several Clips of one Pattern to an exact revision."),
        _composition("clip_unique", "Give a Clip an independent copy of its Pattern."),
        _composition("composition_undo", "Restore the previous snapshot as a new validated revision."),
        _composition("composition_redo", "Restore the next snapshot as a new validated revision."),
        _composition("track_mix_edit", "Change a Track's saved gain, balance, routing or effects."),
        _composition("annotation_add", "Assert an authored musical annotation on existing material."),
        _composition("annotation_edit", "Change an authored annotation, keeping its identity."),
        _composition("annotation_remove", "Remove an authored annotation."),
        _composition("track_context_set", "Author a Track's musical roles and pitchedness, or clear them."),
        # Performance: authored interpretations of unchanged composition material
        o("performance_parameters", "performance_ops:parameters", "List the versioned expression parameters with units, ranges, targets, combination and realization.", R,
          arguments=contracts.NoArguments, result=contracts.ParameterCatalog),
        o("performance_list", "performance_ops:performance_list", "List a project's Performances, the neutral interpretation and the layered identity digests.", R,
          arguments=contracts.RevisionReadArguments, result=contracts.PerformanceList),
        o("performance_status", "performance_ops:performance_status", "Report every directive's applicability and realization outcome, lanes and blocking errors for one Performance.", D,
          arguments=contracts.PerformanceReadArguments, result=contracts.PerformanceStatus),
        o("performance_view", "performance_ops:performance_view", "Read the performed occurrences of one Performance beside their authored values.", D,
          arguments=contracts.PerformanceViewArguments, result=contracts.PerformanceView),
        o("instrument_capabilities", "capabilities:capabilities", "Describe the expressive capabilities each Instrument, Voice and Audio Track realizes, separating engine, definition and qualified support.", D,
          arguments=contracts.RevisionReadArguments, result=contracts.CapabilityReport),
        o("project_identity", "performance_ops:project_identity", "Read the manifest, composition, production, instrumentation, context and Performance digests and the render dependency.", D,
          arguments=contracts.RevisionReadArguments, result=contracts.ProjectIdentity),
        _composition("performance_create", "Create an empty named Performance of the arrangement."),
        _composition("performance_edit", "Rename or describe a Performance."),
        _composition("performance_duplicate", "Copy a Performance with new directive identities."),
        _composition("performance_remove", "Remove a Performance; the neutral interpretation is selected if it was selected."),
        _composition("performance_select", "Select the Performance that production renders, or 'neutral'."),
        _composition("production_create", "Create a named Production, blank or derived exactly from the Legacy production."),
        _composition("production_edit", "Rename, describe or replace the channels, buses, default channel or master of a Production."),
        _composition("production_duplicate", "Copy a Production under a new identity."),
        _composition("production_remove", "Remove a Production; Legacy renders if it was selected."),
        _composition("production_select", "Select the Production that renders, or 'legacy'."),
        o("production_processors", "processors:registry", "Describe the qualified Production processors: parameters, units, ranges, defaults, latency, tail and state.", R,
          arguments=contracts.NoArguments, result=contracts.ProcessorRegistry),
        o("production_processor_response", "processors:response", "Measure a processor's frequency response, dynamics transfer curve or decay by running it, for truthful visualization.", R,
          arguments=contracts.ProcessorResponseArguments, result=contracts.ProcessorResponse),
        o("production_storage", "stage_store:storage", "Report disk use by storage class (reusable stages, disposable passages, a project's renders and retained audio) and the budget.", R,
          arguments=contracts.StorageArguments, result=contracts.StorageInventory),
        o("production_storage_prune", "stage_store:storage_prune", "Explicitly remove reusable production stages or disposable passages; reports first, removes only with confirm, never retained or render audio.", K,
          arguments=contracts.StoragePruneArguments, result=contracts.StoragePruneResult),
        o("production_automation_parameters", "automation:describe", "Describe the automatable Production parameters: units, ranges, resolution, interpolation and smoothing.", R,
          arguments=contracts.NoArguments, result=contracts.AutomationParameters),
        o("production_master_report", "mastering:report", "Measured master and delivery: integrated, momentary and short-term loudness, loudness range, true peak, PLR, correlation, signal integrity, gain-only feasibility and target compliance of a render.", R,
          arguments=contracts.MasterReportArguments, result=contracts.MasterReport),
        o("production_master_references", "mastering:references", "Reference loudness configurations (starting points, never artistic requirements).", R,
          arguments=contracts.NoArguments, result=contracts.MasterReferences),
        o("production_audition", "mia_core:production_audition", "Audition a passage of the edited Production: a job that reuses stored realizations and stages, renders up to the master stage and returns an exact excerpt, before whole-program loudness and delivery.", X,
          arguments=contracts.AuditionArguments, result=contracts.AuditionJob),
        o("production_passage", "stage_store:passage", "Extract an exact passage of the current render's master stage at absolute frames, before loudness and delivery, with no fades.", D,
          arguments=contracts.PassageArguments, result=contracts.PassageResult),
        _composition("directive_add", "Add a typed expression directive citing existing material."),
        _composition("directives_add", "Add several typed expression directives to one Performance in one step."),
        _composition("directive_edit", "Change a directive's target, value or note, or re-confirm it, keeping its identity and attribution."),
        _composition("directive_remove", "Remove an expression directive."),
        o("annotation_migrate_legacy", "annotations:migrate_legacy", "Preview, or apply with its token, typed annotations proposed from legacy key and harmony text.", M,
          arguments=mi.LegacyAnnotationArguments, result=mi.LegacyMigrationResult),
        o("annotation_status", "annotations:status", "Report whether each annotation's cited material is current, historical (not placed), changed or unresolved, with its attribution.", R,
          arguments=mi.ProjectRevisionArguments, result=mi.AnnotationStatus),
        _composition("instrument_track_assign", "Assign an Instrument to an instrumental Track."),
        _composition("instrument_track_create", "Create an instrumental Track for an Instrument."),
        o("graph_instrument_create", "graph_instruments:graph_instrument_create", "Create a sampler Instrument from a graph Sound Object in a v2 score.", M),
        o("graph_kit_create", "graph_instruments:graph_kit_create", "Create one native-speed sampler Instrument that plays several graph Sound Objects, each on its own trigger key.", M,
          arguments=contracts.GraphKitArguments, result=contracts.GraphKitState),
        o("graph_instrument_replace", "graph_instruments:graph_instrument_replace", "Replace an Instrument's graph source for all Tracks or make a Track variation.", M),
        o("graph_instrument_revisions", "graph_instruments:graph_instrument_revisions", "List graph revisions usable for an Instrument.", R),
        # Vocal authoring
        _composition("voice_add", "Add a Voice to the score."),
        _composition("vocal_part_create", "Create a vocal performer Track with its first phrase."),
        _composition("vocal_voice_assign", "Assign a compatible Voice to a vocal Track."),
        _composition("vocal_track_add", "Add a vocal Track."),
        _composition("vocal_track_edit", "Change a vocal Track."),
        _composition("vocal_track_remove", "Remove a vocal Track."),
        _composition("vocal_phrase_add", "Add a phrase to a vocal Track."),
        _composition("vocal_phrase_edit", "Change a vocal phrase."),
        _composition("vocal_phrase_duplicate", "Copy a vocal phrase to another position."),
        _composition("vocal_phrase_remove", "Remove a vocal phrase."),
        _composition("vocal_note_add", "Add a sung note aligned to a syllable."),
        _composition("vocal_note_edit", "Change a sung note."),
        _composition("vocal_note_remove", "Remove a sung note."),
        _composition("vocal_lyrics_add", "Add shared lyrics with stable syllables."),
        _composition("vocal_lyrics_edit", "Change shared lyrics."),
        _composition("vocal_lyrics_remove", "Remove shared lyrics."),
        _composition("vocal_ensemble_add", "Group vocal Tracks as an ensemble."),
        _composition("vocal_ensemble_edit", "Change an ensemble."),
        _composition("vocal_ensemble_remove", "Remove an ensemble."),
        o("vocal_capabilities", "vocal:capabilities", "Report which optional voice engines and models are installed.", R),
        o("voice_audition", "voice_library:audition", "Render a fixed engineering phrase with a Voice.", X, Availability.OPTIONAL_VOICES),
        o("vocal_phrase_audition", "vocal_authoring:audition_phrase", "Render a disposable phrase audition and optionally retain it.", X, Availability.OPTIONAL_VOICES),
        o("vocal_take_inspect", "vocal_authoring:inspect_take", "Describe a retained take's provenance without synthesis.", R),
        o("vocal_take_retain", "composition_ops:retain_vocal_take", "Retain an exact rendered take in project History.", C),
        o("vocal_take_select", "composition_ops:select_vocal_take", "Choose a retained take for the phrase's effective intent under the selected (or named) Performance.", M,
          arguments=contracts.VocalTakeSelect, result=contracts.CompositionState),
        o("vocal_take_unselect", "composition_ops:unselect_vocal_take", "Stop using a retained take for the phrase's effective intent; every take file is kept.", M,
          arguments=contracts.VocalTakeUnselect, result=contracts.CompositionState),
        # Recorded audio
        o("audio_list", "audio_assets:list_audio", "List a project's recordings and derived Samples.", R),
        o("audio_waveform", "audio_analysis:audio_waveform", "Read min and max waveform buckets for an exact source interval.", D),
        o("audio_measure", "audio_analysis:audio_measure", "Measure a bounded source window and list transient candidates.", D),
        o("audio_transform", "audio_recipes:materialize_audio", "Audition, or save as a new Sample, an ordered offline recipe.", C),
        o("audio_segments", "audio_segments:audio_segments", "Read markers, slices and confirmed source tempo for one recording.", R),
        o("audio_segments_edit", "audio_segments:audio_segments_edit", "Edit markers, slices or source tempo for one recording.", M),
        o("audio_slice_sample", "audio_segments:audio_slice_sample", "Materialize a retained slice as a derived Sample.", C),
        o("audio_instrument_create", "audio_instruments:audio_instrument_create", "Create a sampler Instrument from a recording or Sample.", M),
        o("audio_instrument_replace", "audio_instruments:audio_instrument_replace", "Replace a recorded Instrument's source for all Tracks or one Track.", M),
        _composition("audio_track_create", "Create an Audio Track."),
        _composition("audio_clip_add", "Place an Audio Clip, optionally on a new Audio Track."),
        _composition("audio_clip_edit", "Change an Audio Clip's placement, trim, gain, repeats or fades."),
        _composition("audio_clip_remove", "Remove an Audio Clip."),
        _composition("audio_clip_duplicate", "Copy an Audio Clip."),
        _composition("audio_clip_split", "Split an Audio Clip at a source frame."),
        # Sound graphs
        o("graph_registry", "sound_graph_compile:registry", "List typed graph node primitives and their ports.", R),
        o("graph_compile", "sound_graph_compile:compile_graph", "Validate and compile a Sound Graph to Faust.", D),
        o("graph_render", "sound_graph_render:render_graph", "Render a bounded offline preview of a Sound Graph.", X),
        o("native_instrument_create", "native_instruments:native_instrument_create", "Create a native Graph Instrument that plays an exact playable graph revision with independent voices.", M,
          arguments=contracts.NativeInstrumentCreateArguments, result=contracts.CompositionState),
        o("native_instrument_edit", "native_instruments:native_instrument_edit", "Change a native Graph Instrument's binding, assignments or graph revision for all Tracks or as one Track's variation.", M,
          arguments=contracts.NativeInstrumentEditArguments, result=contracts.CompositionState),
        o("native_instrument_duplicate", "native_instruments:native_instrument_duplicate", "Copy a native Graph Instrument into a new independent Instrument.", M,
          arguments=contracts.NativeInstrumentDuplicateArguments, result=contracts.CompositionState),
        o("native_instrument_revisions", "native_instruments:native_instrument_revisions", "List the pinned and selectable revisions of a native Graph Instrument's graph.", R,
          arguments=contracts.NativeInstrumentRevisionsArguments, result=contracts.NativeInstrumentRevisions),
        o("melody_instruments", "melody_audition:instruments", "List the pitched Instruments an extracted melody can be auditioned on (the project's and the Shared library's), with exact identity, availability and rights diagnostics.", R,
          arguments=contracts.MelodyInstrumentsArguments, result=contracts.MelodyInstruments),
        o("melody_audition", "melody_audition:audition", "Realize extracted melody notes on an actual Instrument offline, without writing to the project; reuses an identical realization.", X,
          arguments=contracts.MelodyAuditionArguments, result=contracts.MelodyAudition),
        o("live_instruments", "live_instruments:instruments", "List the pitched Instruments the Keyboard can play live (the project's and the Shared library's), with exact identity, rights and live capability or the reason it is unavailable.", R,
          arguments=contracts.MelodyInstrumentsArguments, result=contracts.LiveInstruments),
        o("live_instrument_prepare", "live_instruments:prepare", "Describe the bounded live program of one chosen Instrument at its exact identity: a sampled Instrument's regions, envelope, loops and checksummed samples, or a native Graph Instrument's interpreter nodes. Nothing is written or rendered.", R,
          arguments=contracts.LiveInstrumentPrepareArguments, result=contracts.LiveInstrumentProgram),
        o("native_audition", "native_instruments:native_audition", "Render an offline audition of a native Graph Instrument with voice evidence and per-channel measurements.", X,
          arguments=contracts.NativeAuditionArguments, result=contracts.NativeAudition),
        o("graph_list", "sound_graph_store:graph_list", "List Sound Graphs owned by a project or Shared.", R),
        o("graph_inspect", "sound_graph_store:graph_inspect", "Read one Sound Graph revision.", R),
        o("graph_save", "sound_graph_store:graph_save", "Save a new immutable Sound Graph revision.", C),
        o("graph_fork", "sound_graph_store:graph_fork", "Copy a Sound Graph into a new owned family.", C),
        o("graph_sounds", "mia_core:graph_sound_list", "List graph Sound Objects available to a project.", R),
        o("graph_sound_inspect", "sound_graph_resources:graph_sound_inspect", "Inspect a graph Sound Object with its pinned graph revision.", R),
        o("graph_sound_preview", "sound_graph_resources:graph_sound_preview", "Render a graph Sound Object preview, optionally shaped: longer or shorter, higher or lower, with a softer start or an earlier fade.", X),
        o("graph_sound_save", "sound_graph_resources:graph_sound_save", "Save a graph Sound Object pinned to a graph revision.", C),
        o("graph_preset_list", "sound_graph_resources:graph_preset_list", "List Presets compatible with a graph.", R),
        o("graph_preset_save", "sound_graph_resources:graph_preset_save", "Save a Preset for a graph revision.", C),
        o("graph_sweep", "sound_graph_resources:graph_sweep", "Run and retain a bounded parameter sweep of a graph Sound Object.", X),
        # Musical Intelligence
        o("analysis_methods", "analysis:methods", "List analysis methods with versions, categories, inputs and applicability.", R,
          arguments=mi.NoArguments, result=mi.MethodCatalog),
        o("knowledge_collections", "music_theory.knowledge:collections", "List musical knowledge collections with versions, traditions and sources.", R,
          arguments=mi.NoArguments, result=mi.KnowledgeCatalog),
        o("knowledge_scales", "music_theory.knowledge:scales", "List the scales of the knowledge collection with their semitone steps.", R,
          arguments=mi.NoArguments, result=mi.ScaleCatalog),
        o("musical_view", "musical_view:inspect_view", "Read the identity-preserving musical view of a project with its layered digests.", D,
          arguments=mi.ViewArguments, result=mi.MusicalViewResult),
        o("analysis_run", "analysis:run", "Run one analysis method on an exact musical scope, or an audio method on one exact audio subject, and return a typed Observation.", D,
          arguments=mi.AnalysisArguments, result=mi.ObservationResult),
        o("analysis_inspect", "analysis:inspect", "Read a cached or pinned Observation and whether its inputs are still current.", R,
          arguments=mi.ObservationArguments, result=mi.ObservationResult),
        o("analysis_evidence", "analysis:evidence", "List a project's retained (pinned) Observations with their currency; nothing is recomputed.", R,
          arguments=mi.ProjectOnlyArguments, result=mi.EvidenceList),
        o("analysis_pin", "analysis:pin", "Retain an Observation immutably as project Review evidence.", C,
          arguments=mi.ObservationArguments, result=mi.ObservationResult),
        o("realization", "analysis_acoustic:realization", "Compare authored intent with a render of the same revision where the score makes a method applicable.", D,
          arguments=mi.RealizationArguments, result=mi.ObservationResult),
        o("proposal_generate", "proposals:generate", "Generate bounded, explained motif variations of selected material as an inert Proposal.", C,
          arguments=mi.ProposalGenerateArguments, result=mi.ProposalResult),
        o("performance_proposal_generate", "performance_proposals:generate", "Generate rule-based expression alternatives for a Clip, Section, span or vocal phrase as an inert Proposal that only adds Performance directives.", C,
          arguments=mi.PerformanceProposalArguments, result=mi.ProposalResult),
        o("performance_proposal_styles", "performance_proposals:styles", "List the fixed expression styles of the Performance Proposal generator.", R,
          arguments=mi.EmptyArguments, result=mi.PerformanceProposalStyles),
        o("transcription_proposal_generate", "transcription_proposals:generate", "Offer estimated notes of a recording as an inert Proposal: measured timing, quantized, or quantized with a Performance that restores the measured timing. The project tempo never changes.", C,
          arguments=mi.TranscriptionProposalArguments, result=mi.ProposalResult),
        o("harmonization_proposal_generate", "creative_proposals:harmonize", "Offer up to six distinct harmonizations of a melody Pattern as an inert Proposal, each with its progression, non-chord tones, a voiced accompaniment and optional chord annotations.", C,
          arguments=mi.HarmonizationArguments, result=mi.ProposalResult),
        o("bass_line_proposal_generate", "creative_proposals:bass_line", "Offer bass lines in several styles over chord annotations, a harmonization alternative or chord candidates as an inert Proposal, with register and instrument-range checks.", C,
          arguments=mi.BassLineArguments, result=mi.ProposalResult),
        o("creative_proposal_styles", "creative_proposals:styles", "List bass-line styles, harmonization complexities and the shared creative constraint contract.", R,
          arguments=mi.NoArguments, result=mi.CreativeStyles),
        o("production_proposal_generate", "production_proposals:generate", "Generate bounded, evidence-cited Production alternatives (master trim, gain staging, loudness target, reference balance) from the current render of a named Production as an inert Proposal.", C,
          arguments=mi.ProductionProposalArguments, result=mi.ProposalResult),
        o("production_proposal_kinds", "production_proposals:kinds", "List the kinds of the Production Proposal generator and what each changes.", R,
          arguments=mi.EmptyArguments, result=mi.ProductionProposalKinds),
        o("production_proposal_verify", "production_proposals:verify", "Compare a render with the measured consequences an applied Production alternative promised.", R,
          arguments=mi.ProductionProposalVerifyArguments, result=mi.ProductionProposalVerification),
        o("proposal_list", "proposals:list_proposals", "List a project's Proposals with their decision history.", R,
          arguments=mi.ProjectOnlyArguments, result=mi.ProposalList),
        o("proposal_inspect", "proposals:inspect", "Read a Proposal, its alternatives, decisions and current applicability.", R,
          arguments=mi.ProposalArguments, result=mi.ProposalResult),
        o("proposal_preview", "proposals:preview", "Render an alternative, or the original, in a detached copy of the project without touching it.", X,
          arguments=mi.ProposalPreviewArguments, result=mi.PreviewState),
        o("proposal_preview_storage", "preview_storage:inventory", "Report preview cache consumption, its budget and which previews are still referenced.", R,
          arguments=mi.ProjectOnlyArguments, result=mi.PreviewStorage),
        o("proposal_preview_prune", "preview_storage:prune", "Explicitly remove unreferenced previews or intermediate render files; reports first, removes only with confirm.", K,
          arguments=mi.PreviewPruneArguments, result=mi.PreviewPruneResult),
        o("proposal_apply", "proposals:apply", "Apply one alternative as one revision after an explicit decision, and record that decision.", M,
          arguments=mi.ProposalApplyArguments, result=mi.ProposalApplyResult),
        o("proposal_reject", "proposals:reject", "Record an explicit rejection or withdrawal of a Proposal.", C,
          arguments=mi.ProposalRejectArguments, result=mi.ProposalResult),
    ]


# Expected cost of an operation (Mia 0.11): where it runs and how its work is bounded. Stated, not measured per call;
# operations that analyse audio report their own elapsed time and audio duration in the result.
RESOURCE_CLASS = {
    Effect.READ: {"execution": "inline", "cost": "small", "bound": "reads stored records only"},
    Effect.DERIVE: {"execution": "inline", "cost": "bounded", "bound": "proportional to the selected material"},
    Effect.MUTATE: {"execution": "inline", "cost": "small", "bound": "one revision-checked transaction"},
    Effect.CREATE: {"execution": "inline", "cost": "bounded", "bound": "writes one new owned record"},
    Effect.RENDER: {"execution": "worker", "cost": "large", "bound": "proportional to rendered duration"},
    Effect.CACHE: {"execution": "inline", "cost": "small", "bound": "removes disposable files only"},
    Effect.PRESENT: {"execution": "inline", "cost": "small", "bound": "presentation metadata only"},
    Effect.ATTRIBUTE: {"execution": "inline", "cost": "small", "bound": "one revision-checked attribution file"},
}
RESOURCES = {
    "analysis_run": {"cost": "bounded", "bound": "score methods: proportional to the scope; audio methods: at most the "
                     "method's maximum_seconds parameter (default 600 or 900 s, never above 3600 s) of decoded audio, "
                     "pitch tracking in 30 s blocks; the Observation records elapsed time and audio seconds"},
    "realization": {"cost": "large", "bound": "reads one existing render; never renders"},
    "job_cancel": {"execution": "inline", "cost": "small", "bound": "one job record; stops at most one worker that has not started"},
    "transcription_proposal_generate": {"cost": "bounded", "bound": "one note-candidates Observation; one dry-run transaction per alternative"},
    "harmonization_proposal_generate": {"cost": "bounded", "bound": "beam search over at most 64 spans and the chosen chord vocabulary"},
    "bass_line_proposal_generate": {"cost": "bounded", "bound": "one alternative per style over at most 256 chord spans"},
    "production_proposal_generate": {"cost": "bounded", "bound": "reads one render's measurements; never renders"},
}
FAILURES = {
    "invalid-arguments": "The arguments do not match the declared contract; nothing ran.",
    "unknown-project": "No project with that id exists in the workspace.",
    "stale-revision": "The exact revision given is no longer current (\"Project changed; reload before saving\"); nothing was written.",
    "read-only-project": "The project is protected (MP-001, MP-002) or not a v2 composition; nothing was written.",
    "validation": "The resulting project would not validate; the transaction was discarded.",
    "not-applicable": "The method or generator does not apply to the selection; analysis reports this as an Observation status instead.",
    "unavailable": "A required render, audio file or optional runtime is missing.",
    "checksum": "Audio or an asset no longer matches its recorded checksum.",
}


def resources(operation):
    value = dict(RESOURCE_CLASS[operation.effect])
    value.update(RESOURCES.get(operation.name, {}))
    if operation.availability is not Availability.CORE:
        value["requires"] = operation.availability.value
    return value


def failures(operation):
    kinds = ["invalid-arguments"] if operation.arguments else []
    if operation.effect in {Effect.MUTATE, Effect.CREATE, Effect.PRESENT, Effect.RENDER, Effect.DERIVE} or (
            operation.effect is Effect.ATTRIBUTE and "project_id" in operation.arguments.model_fields):
        kinds.append("unknown-project")
    if operation.effect in {Effect.MUTATE, Effect.PRESENT, Effect.ATTRIBUTE}:
        kinds += ["stale-revision", "read-only-project", "validation"]
    if operation.name.endswith("proposal_generate") or operation.name.endswith("proposal_apply"):
        kinds += ["stale-revision", "not-applicable"]
    if operation.effect is Effect.RENDER or operation.name in {"analysis_run", "realization", "production_proposal_generate",
                                                               "transcription_proposal_generate"}:
        kinds += ["unavailable", "checksum"]
    return [{"kind": kind, "meaning": FAILURES[kind]} for kind in dict.fromkeys(kinds)]


# Synonyms people and agents use for what Mia calls by other names. An alias only points to canonical operations or
# analysis methods; it is never an entity and never appears in a record.
ALIASES = {
    "bpm": [("analysis_run", "tempo-candidates")], "tempo": [("analysis_run", "tempo-candidates")],
    "beat tracking": [("analysis_run", "tempo-candidates")], "detect tempo": [("analysis_run", "tempo-candidates")],
    "detect key": [("analysis_run", "key-candidates"), ("analysis_run", "tonal-candidates")],
    "key detection": [("analysis_run", "key-candidates"), ("analysis_run", "tonal-candidates")],
    "audio to midi": [("transcription_proposal_generate", None), ("analysis_run", "note-candidates")],
    "transcribe": [("transcription_proposal_generate", None), ("analysis_run", "note-candidates")],
    "melody extraction": [("analysis_run", "note-candidates")],
    "pitch tracking": [("analysis_run", "pitch-contour")], "pitch detection": [("analysis_run", "pitch-contour")],
    "f0": [("analysis_run", "pitch-contour")], "tuning": [("analysis_run", "pitch-contour")],
    "onset detection": [("analysis_run", "onsets")], "transients": [("analysis_run", "onsets")],
    "chord recognition": [("analysis_run", "chord-candidates"), ("analysis_run", "tonal-candidates")],
    "roman numerals": [("analysis_run", "harmonic-function")], "harmonic analysis": [("analysis_run", "harmonic-function")],
    "cadence": [("analysis_run", "cadence-candidates")], "voice leading": [("analysis_run", "voice-leading")],
    "parallel fifths": [("analysis_run", "voice-leading")],
    "loudness": [("analysis_run", "production-mix")], "lufs": [("analysis_run", "production-mix")],
    "mix suggestions": [("production_proposal_generate", None)], "mixing advice": [("production_proposal_generate", None)],
    "harmonize": [("harmonization_proposal_generate", None)], "reharmonize": [("harmonization_proposal_generate", None)],
    "chords for melody": [("harmonization_proposal_generate", None)],
    "bass line": [("bass_line_proposal_generate", None)], "bassline": [("bass_line_proposal_generate", None)],
    "variations": [("proposal_generate", None)], "humanize": [("performance_proposal_generate", None)],
    "undo": [("composition_undo", None)],
}


def search(query, limit=10):
    """Find operations and analysis methods by alias or by words of their name and purpose."""
    if not isinstance(query, str) or not query.strip():
        raise ValueError("Give a search text")
    text = " ".join(query.lower().replace("-", " ").replace("_", " ").split())
    table = registry()
    from .analysis import registry as method_registry
    methods = method_registry()
    results, seen = [], set()

    def add(name, method, match, alias=None):
        if name not in table or (method is not None and method not in methods) or (name, method) in seen:
            return
        seen.add((name, method))
        item = {"operation": name, "purpose": table[name].purpose, "match": match}
        if method is not None:
            item["method"] = method
            item["method_purpose"] = methods[method].purpose
        if alias:
            item["alias"] = alias
        results.append(item)

    for alias, targets in ALIASES.items():
        if alias == text or (len(alias) > 3 and alias in text):
            for name, method in targets:
                add(name, method, "alias", alias)
    words = [w for w in text.split() if len(w) > 2]
    scored = []
    for method in methods.values():
        haystack = f"{method.id} {method.purpose}".lower().replace("-", " ")
        hits = sum(w in haystack for w in words)
        if hits:
            scored.append((-hits, 0, "analysis_run", method.id))
    for operation in table.values():
        if operation.name == "operation_search":
            continue
        haystack = f"{operation.name.replace('_', ' ')} {operation.purpose}".lower()
        hits = sum(w in haystack for w in words)
        if hits:
            scored.append((-hits, 1, operation.name, None))
    for _, _, name, method in sorted(scored, key=lambda s: (s[0], s[1], s[2], s[3] or "")):
        add(name, method, "text")
    return {"query": query, "results": results[:max(1, min(int(limit), 50))]}


# Operations the loopback server runs in a recycled worker process instead of its own (#94, tools.op_worker):
# they render previews or auditions, or analyze audio, and so load DawDreamer, librosa, scipy, numba or matplotlib,
# which would otherwise stay in the long-lived server for good. The command line and tests without a server run
# every operation in process, as before. Render jobs, job control and proposal previews stay in the server: they
# only start or manage their own worker processes.
IN_WORKER = frozenset({
    # Previews, auditions and sweeps (native engines)
    "preview", "sweep", "sound", "coverage", "variant", "add_sound", "graph_sample_assign",
    "graph_render", "graph_sound_preview", "graph_sound_save", "graph_sweep",
    "melody_audition", "native_audition", "voice_audition", "vocal_phrase_audition",
    "graph_instrument_create", "graph_instrument_replace", "graph_kit_create",
    # Audio analysis, transformation and charts
    "audio_measure", "audio_waveform", "audio_transform", "audio_slice_sample",
    "audio_instrument_create", "audio_instrument_replace",
    "realization", "production_charts", "transcription_proposal_generate",
})
_IN_WORKER_WHEN = {
    "library": lambda arguments: arguments.get("kind", "sound-object") == "sound-object",  # measured previews
    "analysis_run": lambda arguments: arguments.get("subject") is not None,                # audio methods
}


def in_worker(operation, arguments):
    """Whether the server sends this call to its worker process (tools.op_worker)."""
    if operation in IN_WORKER:
        return True
    condition = _IN_WORKER_WHEN.get(operation)
    return bool(condition and isinstance(arguments, dict) and condition(arguments))


@cache
def registry():
    table = {}
    for operation in _declarations():
        if operation.name in table:
            raise RuntimeError(f"Duplicate operation declaration: {operation.name}")
        table[operation.name] = operation
    return table


def get(name):
    if not isinstance(name, str) or name not in registry():
        raise ValueError(f"Unknown Mia operation {name}")
    return registry()[name]


def catalog(effect=None, contract=None):
    items = [operation.describe() for operation in registry().values()]
    if effect is not None:
        items = [item for item in items if item["effect"] == effect]
    if contract is not None:
        items = [item for item in items if item["contract"] == contract]
    coverage = {kind: sum(item["contract"] == kind for item in items) for kind in ("complete", "arguments", "untyped")}
    return {"count": len(items), "coverage": coverage, "operations": sorted(items, key=lambda item: item["name"])}


def describe(name):
    return get(name).describe(schemas=True)
