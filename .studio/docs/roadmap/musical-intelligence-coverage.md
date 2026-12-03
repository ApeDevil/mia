# Musical Intelligence coverage against the approved plan

Status: coverage record for the 0.7.0-alpha release candidate. This compares the packages approved for this milestone (P0 to P8, grouped into checkpoints C1 to C6) with what the branch delivers. It changes no scope; differences are listed, not repaired here.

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

## Regression coverage

Each defect found during qualification has a regression test that fails on the earlier behaviour:

| Defect | Test |
|---|---|
| The Observation cache served results of earlier code | `test_musical_intelligence.py::test_changed_implementation_never_serves_an_older_cached_result`, `test_observation_currency.py` (five cases: cache invalidation, implementation change without a score edit, helper-module change, retained evidence, pre-digest records) |
| Detached previews omitted retained vocal takes | `test_proposals.py::test_detached_preview_includes_retained_vocal_takes` |
| Octave errors in realization looked like large deviations | `test_realization.py::test_octave_errors_are_reported_as_ambiguous_not_as_deviations` |
| Legacy harmony off the bar grid was compared as if aligned | `test_symbolic_analysis.py::test_legacy_harmony_off_the_bar_grid_is_insufficient_evidence` |
| A new Pattern revision was diffed against the wrong revision | `test_transaction_integrity.py::test_diff_of_a_revision_compares_with_the_revision_its_clips_played` |
| An original failing a constraint was unexplained; invalid results were unreadable | `test_proposals.py::test_original_failing_a_constraint_is_explained_and_invalid_results_are_readable` |
| Unavailable realization did not name bound render runs | `test_realization.py::test_stale_default_render_names_bound_runs`, `::test_missing_default_render_names_bound_runs` |
| Onset offsets beyond the tolerance were hidden | `test_realization.py::test_calibration_keeps_raw_values_and_does_not_hide_real_offsets` |

The release pull request review found four further defects, each now covered:

| Defect | Test |
|---|---|
| Identical inputs in two projects shared one cached Observation with the first project's source | `test_observation_currency.py::test_identical_inputs_in_two_projects_are_separate_observations` |
| Chord candidates did not depend on the annotations, sections and length their segmentation reads | `test_observation_currency.py::test_chord_segmentation_inputs_make_chord_results_stale` (method version 2) |
| A family derivation dropped rhythmic displacement | `test_proposals.py::test_family_derivation_keeps_rhythmic_displacement` |
| Studio kept one project's Understanding results after switching projects | Results are cleared when the selected project changes (`mia-ui/understanding.js`) |

Consolidation added `test_transactions.py::test_annotation_attribution_is_explicit_and_never_becomes_human` and `::test_annotation_status_distinguishes_active_historical_changed_and_unresolved`. Track applicability on mixed material is covered by `test_track_applicability.py`; equal-key overlap by `test_equal_key_overlap.py`.

Compatibility with earlier architectures is exercised by the unchanged suites: sound objects and graphs (`test_mia.py`, `test_sound_graph.py`, `test_graph_instruments.py`), composition v1 and v2 with persisted equivalence (`test_composition.py`, `test_studio.py`, `test_public_contract.py`), vocals and ensembles (`test_vocal.py`, `test_singing.py`, `test_vocal_ensembles.py`), sampling and recorded audio (`test_recorded_audio.py`, `test_sampler_pitch.py`), production, review and monitoring (`test_procedural_fixture.py`, `test_mia_review.py`, `test_stem_monitor.py`, `test_workspace.py`). Annotations and track context are excluded from engine input, so 0.6.0-alpha and 0.7.0-alpha render identical stems for the same score.

The browser check `tests/browser/verify-understanding.cjs` covers Understanding with evidence and uncertainty, related material and the overlay, Alternatives with detached preview, explicit confirmation and atomic apply, undo and redo, currency, Keep as evidence and retained evidence, annotations with attribution, Review Realization, and preview storage. Key and chord alternatives are exercised in Core tests (`test_symbolic_analysis.py`).
