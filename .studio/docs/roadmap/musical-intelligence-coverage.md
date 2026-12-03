# Musical Intelligence coverage against the approved plan

Status: qualification record for 0.7.0-alpha. Not released. This compares the packages approved for this milestone (P0 to P8, grouped into checkpoints C1 to C6) with what the branch delivers. It changes no scope; differences are listed, not repaired here.

## Package definitions and delivery

| Package | Approved definition (summary) | Delivered | Differences |
|---|---|---|---|
| P0 Ground truth and agent access | Reconcile documentation inconsistencies; typed operation registry with introspection for new and existing composition operations; read-only musical view and content digest; one internal pitch field | `tools/operations.py` registry with `operations` and `operation_describe`; `musical_view` with layered facet digests; documentation corrections in C6 | Existing composition operations are registered and described but mostly untyped (82 untyped, see the incremental typing principle). The view normalizes Pattern `key` and vocal `pitch` to one field, `key`, in the view only; the stored score fields were not renamed, which would have been a schema change. |
| P1 Knowledge core | `music_theory` vocabulary, chord-symbol grammar with round-trip tests, key profiles with citations, a Knowledge collection schema and one built-in collection | Vocabulary, Harte and lead-sheet grammar with round-trip tests, validated collection schema, three collections (scales, chord qualities, key profiles) | Two key profiles instead of three (below). Interval and enharmonic checks are parameterized example tests, not generated property tests. |
| P2 Evidence contract | Scope, Method, Observation, Evidence models with JSON Schema; method registry; content-addressed cache; staleness; pinning to Review | As defined, with layered currency (`current`, `stale`, `unresolved`) | None. |
| P3 Symbolic analysis | Micro, meso and macro methods; recurrence from a selection; authored-harmony conformance; explicit exclusions; planted-truth fixtures | 13 symbolic methods including motif recurrence, bounded motif discovery, harmony comparison, section profile and similarity | Harmonic tension models and pitch spelling were listed as research context only and are not included. |
| P4 Annotations and track roles | Additive v2 fields and operations; confirming an estimate or adopting an interpretation with a link to its source; previewed legacy migration | `annotations` and `track_context`; provenance `human`, `legacy-migration`, `accepted-observation` with the Observation ID, or `agent` with the agent's name (never a human decision; stated explicitly, attribution immutable); token-previewed legacy migration | The link from an adopted estimate is the `accepted-observation` provenance with its Observation ID rather than a field named `derived_from`; `derived_from` is used for derived Patterns. |
| P5 Proposal loop | `pattern_derive`, `composition_apply`, Proposal record, dry-run diff, isolated preview, decisions; motif variation generators constrained by key, register and span and explained | As defined, with chains of up to four transformations, crash recovery, transport-bound decision channels and bounded preview storage | Preview storage tooling was added during qualification. Harmonization and bass-line generators remain optional and are not included. |
| P6 Acoustic realization | Intent against render for monophonic pitched Tracks, trigger onsets, section energy; applicability from the score first; recordings keep `fundamental_hz` and `estimated_bpm` null | As defined; offsets beyond the tolerance stay visible | None. |
| P7 Creative Workspace | Understanding disclosure, Find related, Alternatives, optional overlay, Review Realization panel; browser checks at three viewports on a synthetic project | As defined | Browser checks ran in the cloud; workstation browser runs are part of qualification. |
| P8 Release verification | Full CPU suite, fixtures and v2 equivalence unchanged, new analysis fixtures in CI, private evaluation on available studies, STATUS and CHANGELOG, history audit | CI step that requires the Musical Intelligence tests without oracles; STATUS and CHANGELOG Unreleased sections | Release consolidation is not approved, so no version change, tag or release notes. |

## Two key profiles instead of three

The investigation compared three published profiles (Krumhansl–Kessler, Temperley, Aarden). The `key-profiles` collection ships two: Krumhansl–Kessler (1982) and Temperley–Kostka–Payne (2007). The Aarden (2003) Essen profiles were excluded because the provenance of the commonly circulated minor-key values could not be traced to the thesis with confidence. The collection records this in its `verification` field. Adding a profile later is a new collection version; dependent Observations then become stale.

## Knowledge sources and rights

- **Key profiles.** The numbers are factual research results with full citations. They were transcribed independently and checked digit by digit against an independent transcription in music21 (BSD-3-Clause); no music21 code or data file is distributed. The printed tables of the primary publications were not re-read for this release, which is stated in the collection.
- **Scales and chord qualities.** Common music-theory definitions with a textbook and research citations (Harte et al. 2005 for chord syntax, Pardo and Birmingham 2002 for template scoring). No third-party data is copied.
- All three collections are Mia project data under GPL-3.0-or-later. None depends on a corpus or on material with redistribution limits.

## Incremental typing

Every operation added since 0.6.0-alpha has complete contracts and is checked against its actual results. Legacy operations are typed when they are next changed. The single exception is `composition_migrate` (argument contract only), documented in the architecture.
