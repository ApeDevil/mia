# Overlapping equal-key notes

Status: realized in 0.9 as capability-gated execution lanes (option C below) for sfizz and Faust Instruments; see [Performances](performance.md#execution-lanes). Engines without lanes still refuse equal-key overlap, and v1 migration still refuses it because v1 execution cut those notes. The investigation below is kept as the record of the decision.

## Observed limitation

`migrate_projection` refuses a legacy (v1) project when one Track holds two notes on the same key whose gates overlap. Overlap means a later note starts before an earlier note on that key ends. The refusal comes from the shared projection in `tools/composition.py` (`project_events`), which every v2 project passes through on validation, render, MIDI compilation and Studio display. It does not come from a migration-only check. Abutting gates are accepted: a note-off and a note-on at the same tick sort off-before-on. Polyphony on different keys is also accepted.

## Root cause

The restriction is not arbitrary validation. It protects the authored model from an execution ambiguity:

1. **Execution identifies a note only by key.** Both the MIDI compiler (`compile_project`, one channel per Track) and the native sfizz adapter (`tools/sfizz.py`) emit `(time, on/off, key, velocity)` events. No note or voice identity reaches the instrument.
2. **The instrument resolves the ambiguity itself.** sfizz 1.2.3 releases *every* sounding voice on a key at the first note-off for that key. The original synthetic fixtures in `tests/test_equal_key_overlap.py` show this with a looped sine region and no private material:
   - staggered A[0,4) + B[2,6): B goes silent at beat 4, not 6.
   - contained A[0,6) + B[2,3): A is cut at beat 3.
   - same onset A[0,2) + B[0,5): both end at beat 2, whatever the list order.
   An unpublished qualification run reproduced this with the shared CC0 VSCO piano. In the A+B case the window where B should sustain alone measured about 10 dB quieter than B alone, which is consistent with B being released at A's note-off.
3. **DAW projections inherit the same ambiguity.** A Standard MIDI File with two note-ons and two note-offs for one key on one channel has no portable pairing rule. Receivers differ (FIFO, LIFO, or release all).

In v1, the authored durations of such notes were therefore never what the renderer realized. A v2 Event is a musical identity with an explicit duration. Projecting those notes 1:1 would make v2 assert sustains that the retained historical render does not contain. The refusal keeps the authoritative model honest.

Summary of cause, in the categories requested:

| Candidate cause | Finding |
| --- | --- |
| Authoritative composition model | v2 forbids the overlap to keep Event identity and duration meaningful. It enforces the rule; it is not the origin of the problem. |
| Migration validation | Inherits the projection rule. There is no separate migration-only restriction. |
| Event scheduling | Key-only `(time, on, key)` tuples. This is the origin. |
| MIDI note-on/off semantics | No note identity per channel and key. Pairing is receiver-defined. |
| Instrument execution | sfizz releases all voices on the key, which is deterministic but loses the authored gates. |
| Voice allocation | There is no explicit voice or lane concept, so "two independent voices on one key" cannot be expressed. |

## Independent voices versus repeated articulation

- *Repeated articulation within one voice* means the same key is struck again after the previous gate ended. This is already expressible and migrates, provided gates abut or are separated.
- *Independent voices on one key* means two lines meet in unison or one sustains while another re-strikes. This needs either separate execution lanes or a per-note identity that the instrument honors. Neither exists today.

## Future options and consequences

| Option | Musical identity | Scheduling / rendering | Historical reproducibility |
| --- | --- | --- | --- |
| A. Keep v1 read-only (current) | Preserved as authored | Unchanged | Exact. Legacy analysis keeps working read-only. |
| B. Explicit "as realized" migration: durations set to the realized gate, recorded as a reviewed, provenance-bearing transformation | Changes authored durations, but explicitly and reversibly with evidence | Unchanged | Reproduces the historical render. Needs a human decision; never silent. |
| C. Voice lanes: Events carry a lane, and each lane executes on its own channel or instrument instance | Preserves authored durations | One synth instance per concurrently used lane, with more CPU and memory. The MIDI export needs one channel per lane. | Does **not** reproduce historical renders (sustains become longer), so it needs a new revision and a new render. |
| D. Per-note identity (MIDI 2.0 / MPE-style note IDs) | Preserves authored durations | Needs instrument support. The current sfizz C API offers none. | Same as C. |

Recommendation: keep A for 0.7.0-alpha. Plan C as the composition architecture task, because it builds on the existing per-Track execution. Offer B only as an explicit, human-confirmed migration choice that keeps both the original and the derived revision. Never shorten, merge, delete or quantize notes silently. Do not weaken the projection rule.
