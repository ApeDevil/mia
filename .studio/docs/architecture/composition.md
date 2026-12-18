# Mia 0.2.0-alpha composition architecture

The [composition contract](../ontology/composition-contract.md) defines Event, Pattern, Clip and Track ownership. The project manifest has exactly one authored representation. Schema v1 continues to read direct track notes. Schema v2 stores project-local Pattern revisions, Clips and Track controls. In v2, displaying or exporting a project never writes derived notes back into its tracks. Inspect the authored manifest with `music project inspect ID` and get the browser/CLI editing contract with `music mia composition_inspect`.

## Resolver and production

`composition.execution` is the adapter at `studio.load`. MIDI compilation, engine selection and note scheduling, analysis, plots, reproducibility, report and Ardour export all receive the validated production projection. Legacy instrumental projects retain the original timed representation. The original manifest remains the hashed source used for revision checking. Stable sorting preserves authored list order at equal onsets. The resolver uses decimal beat arithmetic for windows and offsets, then returns existing numeric beat values. MIDI conversion retains 960-tick rounding. Audio Clips use their own PCM execution input within the shared render and mix pipeline. Audio Clip boundaries and repetition use exact source frames. Time stretching is an explicit offline recipe which can create a derived Sample. Tempo changes, beat warping and implicit loops are unsupported. [Recorded audio architecture](recorded-audio.md)

A declared empty v2 Track may remain editable. It is omitted from the execution view until it has playable events. An arrangement with no active tracks cannot render. The normal engine still writes both bus stems. Analysis expects an unused bus to be silent and still requires active tracks and their mix to contain signal. Neither rule grants artistic acceptance.

## Migration

Use this procedure for an existing v1 score or the legacy draft sampler workflow. Direct v2 graph sample Instrument creation, assignment and replacement use the normal composition history boundary. Get the current source hash through `composition_inspect` before using the migration commands below. [Sampler operation contracts](sound-graphs.md#sample-instrument-handoff)

```bash
./music mia composition_inspect '{"project_id":"MY-DRAFT"}'
./music mia composition_migrate '{"project_id":"MY-DRAFT","revision":"SOURCE_SHA"}'
./music mia composition_migrate '{"project_id":"MY-DRAFT","revision":"SOURCE_SHA","preview_token":"RETURNED_TOKEN","apply":true}'
```

Preview validates the proposed representation and proves equality of the currently timed event inputs. It does not run a separate audio render for each private project. The CC0 fixture validates that an equivalent projection also produces identical MIDI bytes, stems and decoded mastered PCM. Migration derives initial UUIDs from the exact source hash, track identity and original ordinal. Once saved, musical edits use the stored identities. Legacy instruments with explicit native-speed sampler mappings become trigger definitions. Other legacy notes retain their stored note interpretation without acoustic pitch estimation. Migration rejects differing event order and overlapping equal-key events rather than changing legacy behavior. Both existing private reference productions are protected from migration writes.

## Shared Core operations

Each editing call takes `project_id` and the exact `revision` source hash returned by the previous call. Call through `./music mia OP '{...}'`. The browser uses the same dispatcher. Return data contains the new source hash, authored project, changed entity and semantic diff. `composition_diff` accepts optional `before` and `after` snapshot hashes. Without them it compares the most recent undo snapshot to the current revision.

| Operation | Additional arguments |
|---|---|
| `section_append` | `name`, positive `duration` in quarter-note beats. Extends the arrangement without moving existing material. |
| `pattern_create` | `name`, `duration`, optional `description` and an array of authored `events` using the `event_add` fields |
| `pattern_inspect` | `pattern_id`, optional `pattern_revision`. Read only and needs no source hash. |
| `pattern_edit`, `pattern_duplicate` | `pattern_id`, optional `pattern_revision`, and `changes` for edit or optional `name` for duplicate |
| `event_add` | `pattern_id`, optional `pattern_revision`, `event` containing `kind`, `beat`, `duration`, `key`, `velocity` |
| `event_edit`, `event_duplicate`, `event_remove` | `pattern_id`, optional `pattern_revision`, `event_id`, and `changes` for edit or optional changes for duplicate |
| `clip_place` | `pattern`, optional `pattern_revision`, `track`, `start`, optional `source_start` and `duration` |
| `clip_move`, `clip_duplicate` | `clip_id`, `changes` with `start` or `track` |
| `clip_remove`, `clip_unique` | `clip_id`; unique optionally accepts a `name` |
| `clip_update` | `clip_id`, `pattern_revision` |
| `clip_resize` | `clip_id`, `changes` containing any of `start`, `source_start`, `duration` |
| `clip_update_many` | `clip_ids` of 1–128 distinct placements of one Pattern, and exact `pattern_revision` |
| `composition_undo`, `composition_redo` | No additional arguments |
| `pattern_derive` | `pattern_id`, optional `pattern_revision`, `mode` (`revision` or `family`), complete `events` (an `id` preserves an existing Event), optional `duration`, `name`, `description` |
| `composition_apply` | `steps` of 1–64 `{action, args}` editing calls, applied as one revision and one undo entry; `{"$ref": [step, "field"]}` reads an earlier step's result; optional `identity_seed`. `section_append`, `audio_clip_add`, `audio_clip_edit`, `audio_clip_duplicate`, `audio_clip_remove` and `vocal_phrase_add`, `_edit`, `_duplicate`, `_remove` may be steps, so material and the Section that makes room for it, or a paste, cut or removal across Clips, Audio Clips and phrases, are one undo step |
| `track_context_set` | `track_id`, optional `roles`, `pitchedness`, `note` |
| `annotation_add`, `annotation_edit`, `annotation_remove` | `annotation` with an explicit `provenance.source`, or `annotation_id` with `changes` (`reconfirm` records a new fingerprint; attribution cannot change) |
| `annotation_migrate_legacy` | Preview without `apply`; apply with the returned `preview_token` and `apply: true` |

### Vocal operations

All mutations also take the exact project digest. Phrase fields follow the v2 vocal contract, using either inline text and melody syllables, or a shared lyric and notes that reference its syllables. A track voice may be reassigned only when every phrase remains valid.

| Operation | Additional arguments |
|---|---|
| `vocal_part_create` | `voice_profile` from Voice Library, performer `name`, first `phrase`, optional `bus`, `gain_db`, `pan` |
| `vocal_voice_assign` | `track_id` and `voice_profile` |
| `vocal_phrase_add` | `track_id` and `phrase` |
| `vocal_phrase_edit`, `vocal_phrase_duplicate`, `vocal_phrase_remove` | `track_id`, `phrase_id`, plus `changes` for edit or `start` for duplicate |
| `vocal_note_add` | `track_id`, `phrase_id`, `note` with `beat`, `duration`, `pitch` and `syllable`. Optional inline `new_syllable` supplies text and optional IPA in the same mutation. |
| `vocal_note_edit`, `vocal_note_remove` | `track_id`, `phrase_id`, `note_id`, plus `changes` for edit. Removal may explicitly set `drop_syllable` for an unused inline syllable. |
| `vocal_phrase_audition` | `phrase_id`, optional `new_take` and `retain`. This operation does not edit the score. It returns an audio reference, the measured duration, the window and an optional retained identity. |
| `vocal_take_select` | `phrase_id` and exact retained `take` identity. |


To repeat a four-beat bass Pattern, create it, build its notes with event operations, then place the final definition at beats 0, 4 and 8 on a bass Track with sufficient arrangement extent. Make the last Clip unique, edit its copied Pattern and explicitly update that Clip to the new revision. Run `music mia render` with the project ID, then inspect `music mia job` or audition it in Studio.

Pattern edits append a revision. Old Clips stay pinned until explicitly updated. Unreferenced revisions remain in the manifest, or in an immutable snapshot if removed by undo. Production revision numbers monotonically allocate edited Pattern revisions, even after an undo branch. Pattern duplication and make-unique issue new Pattern and Event identities. A unique operation changes the pattern identity and Clip reference together in one project revision.

### Musical Time operations

`tempo_point_set`, `tempo_point_remove`, `meter_point_set`, `meter_point_remove` and `pickup_set` edit the optional Tempo Map and Meter Map in `time` as ordinary exact-revision transactions; `time_describe`, `time_convert`, `time_grid`, `time_snap` and `time_preview` read it. See [Musical Time](musical-time.md).

## Transaction and history boundary

A participating writer takes the existing project lock, verifies the source hash, validates the proposed manifest and inputs, takes an immutable byte-for-byte SHA-256 snapshot under `History/Composition/`, checks again for external edits, then atomically replaces the manifest. Conflicting writers must reload. External tools do not participate in this lock. An external edit invalidates the prior journal anchor and a subsequent fresh validated edit starts a new undo boundary.

The manifest journal holds up to 32 undo and redo references and 32 recent summaries. Restoring a snapshot creates a new production revision and preserves historical snapshots. A new edit clears redo. Asset edits, DAW operations, accepting Masters and migration itself cannot be undone here. Migration archives exact v1 bytes and requires a separate explicit restore decision if needed. The history files are immutable evidence, not a second mutable arrangement.

## Studio and verification

Studio has exact Clip position and destination controls with optional visual snapping, a Pattern Library and revision selector, an event grid, Track/Clip/Pattern/Event inspection, undo and redo, and revision-aware render jobs. Select a Clip to place or edit its pinned material. An edited Pattern revision is previewed independently until you explicitly apply it to the Clip. Rendered audio in the monitor carries its existing revision and jobs are labeled stale after creative edits. Studio supports revision-checked graphical Clip and Event edits and playback of rendered audio. Live synthesis during transport remains future work.

Run `mia test -q`. To repeat the automated browser check, create a disposable source checkout, copy `.studio/tests/fixtures/procedural-reference` to its `Projects/MIA-FIXTURE`, build the image and launch `MIA_PORT=8790 mia start`. With an isolated Chrome DevTools page on loopback port 9290, use `node .studio/tests/browser/verify-composition.cjs`. `MIA_UI_URL` and `MIA_CDP_URL` override the endpoints, and `MIA_SCREENSHOTS` enables optional screenshots. The script mutates the disposable fixture and verifies a rendered audio job after browser reload. Do not point it at a private workspace.

`vocal_take_inspect` takes `project_id`, `phrase_id` and the retained `take` identity. It reads recorded renderer and input settings, source revision when present, WAV duration and compatibility. Historical metadata without a source revision stays readable. Audition still checks the exact stored audio checksum and never uses an inspection request to synthesize.

## Studio editing in 0.4.0-alpha

Graphical operations and CLI calls use the same validated Core edit contracts. Moving or resizing a Clip preserves its identity and pinned Pattern revision. Editing Pattern Events creates a new revision. Shared editing surfaces carry stable Event IDs and the exact source hash. The current edit is rejected if the score changed between read and write. Undo and redo create validated revisions through the existing history machinery. Legacy scores remain readable and require explicit migration before v2 editing.

Graph sampler Instrument creation, Track assignment, and explicit shared or independent replacement are semantic composition changes. The journal stores instrument differences by stable ID. A restored score refers to the same immutable sample bundle as its earlier snapshot. The resolver validates referenced assets without depending on the current graph head.
