# Production architecture (0.10)

A Production is how a written and performed piece becomes delivered audio: channels, groups, aux returns,
processors, master processing, loudness and delivery. It is separate from the Composition (what is written) and
from Performances (how it is played). This document is the contract for the 0.10 work; packages are marked
**done**, **in progress** or **planned**, and the roadmap [STATUS](../roadmap/STATUS.md) records what was verified.

## Decisions

- **Complete Productions.** A named Production in the v2 manifest is self-contained, not a sparse overlay.
  Its channels derive from Track identities. A Production never copies notes, phrases, directives or audio.
- **Independent of Performance.** Composition, Performance, realization selections and Production are paired
  explicitly when rendering and accepting. Editing an inactive Production or Performance keeps a render current.
- **Legacy stays exact.** The 0.9 pipeline is the frozen *Legacy* Production. Its signal-dependent −6 dBFS
  headroom, doubled-dry Pedalboard reverb and two-pass `loudnorm` remain unchanged and sample-identical.
- **Explicit gain and loudness.** New Productions use an explicit master trim and report measured headroom,
  with no silent rescaling. Normalization and delivery modes are explicit; a gain-only request never falls back
  to dynamic processing silently. Legacy keeps `loudnorm` and records the mode it actually applied.
- **Reverb.** New Productions use a unity-dry insert reverb or an explicit wet-only aux return with explicit wet
  gain. Converting Legacy per-track reverb to a shared return is not assumed to be sample-identical.
- **Balance.** The linear stereo balance law (`L *= min(1, 1 − pan)`, `R *= min(1, 1 + pan)`) is kept and
  documented; the browser monitor must reproduce it instead of Web Audio's cross-feeding stereo panner.
  A constant-power mono pan law is a later, optional addition. Existing stereo and duplicated-mono behavior
  does not change silently.
- **Where work runs.** Synthetic development, tests and CPU feasibility run in the cloud; native sfizz and voice
  qualification, private projects and realistic benchmarks run on the workstation; hosted CI covers public
  synthetic regression. Private projects and recordings are never transferred to cloud execution.

## Packages

### M0 · Guardrails (done)

`tools/pcm.py` defines decoded-PCM identity: SHA-256 of 32-bit little-endian float interleaved frames with the
declared channel order, channel count, sample rate and frame count. Container bytes are not identity: float WAVs
carry a timestamped PEAK chunk.

`tests/legacy_equivalence.py` builds one original synthetic v2 project that exercises every Legacy stage: Faust
instrumental realizations, a sung DiffSinger phrase (deterministic test double) inside an ensemble with a bus and
gain override, a recorded Audio Clip, Track effects, balance, Track expression, the Performance level curve and
sung expression, both Legacy group buses, headroom, the master compressor, loudness normalization and delivery.
Goldens in `tests/fixtures/legacy-equivalence/goldens.json` were produced by the 0.9 baseline before any 0.10
change and are bound to an environment fingerprint (DSP wheel versions, the locked FFmpeg executable and the
CPU class). Faust instruments are JIT-compiled by LLVM for the host CPU, so hosted runners on another processor
model produce different (but individually repeatable) instrumental realizations. The test therefore always runs
a second, live comparison: `tests/legacy_reference.py` is the 0.9 production path frozen verbatim, run on the same
machine from the same realizations (whose code is checked to be unchanged since 0.9), and every stage after
realization must be sample-identical to it. On the qualified CPU class the goldens are compared as well. Hosted
CI requires the test to execute and pass; it never skips. The stage runtime identity records the CPU class too.

Every render records `loudness_stage` (requested and actual `loudnorm` mode, target, both passes) and
`output_pcm` (decoded identity of every lossless output) in `render.json`; `analyze` reports the loudness stage.

### M1 · Intent-keyed expressive vocal takes (done, native replay pending)

A retained take is immutable evidence of one effective synthesis intent, which Mia computes from the voice,
words, notes and sung expression. Retaining and selecting are separate. The neutral intent keeps its single
authority, the phrase's `retained_take`; every other intent is a `take_selections` entry `{phrase, intent,
take}` in the manifest, changed only by `vocal_take_select` and `vocal_take_unselect` with the exact revision.
Take metadata records provenance evidence (phrase, Performance and directives). Changing expression makes a take
historical without deleting it; restoring the expression resolves it again; removing a Performance never
deletes audio; undo and redo restore selections. A render's dependency includes only the expressive takes it
actually uses, so unrelated selections do not outdate it. See [Performances](performance.md).

### M2 · Stage identities (done)

`tools/stages.py` records every Legacy stage in `render.json` under `stages`: `realize:<track>`,
`channel:<track>`, `bus:<group>`, `mix`, `master`, `loudness` and `delivery:<codec>`. Each record has a
**request key** (the digest of the stage's parameters, its inputs' exact artifact digests, its implementation and
its runtime) and an **artifact** (the decoded-PCM identity of what it produced). A realization request reads
the performed material and its sound source (Instrument definition and checksum, Voice, clip assets), never
the mix controls, so a mix edit changes only that Track's channel and its bus. Realizations are classed
`deterministic` (instrumental), `recorded` (Audio Clips), `retained` (every phrase replays a retained take) or
`synthesized` (a vocal realization that may differ per run; its cache is not evidence). Implementation identity
is an explicit stage version plus the digest of the implementing code; runtime identity is the DSP package
versions and the FFmpeg executable checksum. Inactive Performances and take selections for other intents
change no request key. The records are evidence only and change no signal.

Acoustic Observation currency now follows the render dependency: a render stays bound to a newer revision while
its recorded render dependency equals that revision's, so edits the audio does not depend on (track context,
inactive Performances, unrelated take selections) keep acoustic Observations current.

### M3 · Productions (done)

`tools/production.py` defines the Production model in the v2 manifest (`productions`, `selected_production`;
none selected renders Legacy). A Production has channels (one per Track identity, listed in summation order),
group and aux buses, a default channel, and a master stage (headroom or trim, inserts, loudness). A Track
without a channel gets the **version 1 default channel**: unity gain, centre, linear balance, no automation, no
inserts, no sends, a 20 ms edge fade, into the Production's default group bus. The defaults version is stored in
the Production, so the meaning of a missing channel never changes under it.

There is one renderer. Legacy is expressed as a Production derived from the Track mix fields, the vocal
ensemble bus and gain overrides and the manifest's mastering (`legacy.track_effects`, legacy peak headroom,
`legacy.compressor`, `legacy-loudnorm`); the 0.9 goldens pass through it. `production_create` with
`derive: legacy` copies that configuration into a named Production, which renders sample-identically at every
intermediate stage (realizations, channels, groups, mix, master, loudness and lossless deliveries, with and
without a Performance). A blank Production has one group bus, default channels, no master processing and no
normalization; its render reports measured headroom and whether it clips, and never rescales.

Operations: `production_create`, `production_edit` (name, description, or a complete replacement of channels,
buses, default channel or master), `production_duplicate`, `production_remove`, `production_select` (`legacy`
for none), and `production_processors`. All run in the exact-revision composition transaction with undo and
redo. Removing a Track removes its channels in the same revision. `render` (job or `music render
--production ID`) renders a named Production, or `legacy`, without changing the selection. The render records
the Production it used (`production` and `identity.production_id`) beside the Performance; the render
dependency contains only the Production used, so editing an inactive Production keeps a render current.

Loudness modes: `none` delivers the master unchanged as 24-bit PCM; `gain` applies one static gain toward the
target and, when the true-peak ceiling would be exceeded, reduces the gain and reports the shortfall
(`limit-gain`) or refuses (`refuse`); `legacy-loudnorm` is the 0.9 two-pass loudnorm with its actual mode
recorded.

### M4 · Processors and routing (done)

`tools/processors.py` is the qualified registry, listed by `production_processors`: `gain`, `highpass` and
`lowpass` (first order, 6 dB per octave), `peak`, `low_shelf`, `high_shelf`, `compressor`, `limiter` (not
true-peak aware), `reverb` (insert, unity dry), `reverb_wet` (aux return, wet only), `delay` (frame-exact time),
and the frozen `legacy.track_effects` and `legacy.compressor`. Each documents parameters with unit, range and
default, channel layout, bypass (bit-exact pass-through that keeps its parameters), latency, tail, state and
runtime. Values outside a range are refused, never clamped. All processors were qualified at zero latency
on an engaging impulse and a sine burst; the unity-dry insert reverb equals the dry signal plus the wet-only
return to within 1e-5, and a 10 ms delay lands on frame 480 at 48 kHz.

Routing: Track channels feed group buses; groups may feed groups up to 8 levels and finally the master; aux
buses are fed only by sends, tapped **pre-fader** (after the inserts, before gain, balance, automation and
fade) or **post-fader** (after the edge fade), with an explicit send level. Validation refuses dangling,
duplicate, cyclic and too-deep routes, sends to non-aux buses, outputs to non-group buses, duplicate insert
identities and more than 512 inserts and sends. Channels sum in the Production's channel order and buses in
routing order with authored order as the tiebreak, so summation follows persistent routing identities;
reordering is an authored change. Legacy keeps the 0.9 Track order. Every send, bus and the master inputs
appear as stage records with their inputs. Converting Legacy per-Track reverb into one shared return is a
different signal and is not claimed to be sample-identical.

The browser stem monitor now uses the renderer's linear balance (left and right scaled, never cross-fed)
instead of Web Audio's `StereoPannerNode`, so temporary balance matches what a render does.

### M5 · Stage reuse, passages and storage (done)

`tools/stage_store.py` keeps a content-addressed store under `.studio/.cache/mia/stages`: one record per request
key pointing at a decoded-PCM artifact stored once per digest, so identical outputs never duplicate PCM.
Realizations classed `deterministic`, `recorded` or `retained`, and the channel stages derived from them, are
reused; `synthesized` and `external` realizations (a plugin whose definition is not one checksummed file) are
always computed. A reused artifact is verified (digest and layout) before use; a corrupt artifact is removed
and recomputed, a missing one is recomputed, and both are reported. Records and audio are written through a
temporary file and an atomic rename, so concurrent writers and interrupted writes leave either nothing or a
complete entry. Each render reports `stage_reuse` (reused and computed stages, problems, bytes reused);
`music render` and the render job reuse by default and `render_project(..., reuse=False)` disables it. Any
change to a request (input artifact, parameters, implementation or runtime) misses, so invalidation is
exactly partial.

`production_passage` extracts a passage of the current render's master stage (after master inserts, before
loudness and delivery) at absolute frames, with no fades, verified against the stage record; it refuses when
no current render exists rather than synthesizing. `production_storage` reports disk use by class
(`reusable` stages, `disposable` passages and interrupted writes, and for a project its `render` outputs and
`retained` History); `production_storage_prune` removes only reusable or disposable entries, lists first and
removes only with `confirm`, optionally oldest-first down to the budget (`MIA_STAGE_BUDGET_MIB`, default
4096). Retained and render audio are never removed by it.

### M6 · Mixer and Review (done)

The Studio toolbar has a Production selector beside the Performance selector. Legacy is always offered and renders
when nothing is selected. Its menu creates a Production (derived from Legacy as an exact copy, or blank), and
duplicates, renames or removes the selected one. Each action is one revision-checked Core transaction
(`production_create`, `production_duplicate`, `production_edit`, `production_remove`, `production_select`), so
undo and the CLI behave the same. Composition and Performances are never changed by these actions.

With a named Production selected, the Mixer shows one channel strip per Track identity: output group, fader,
balance, inserts and sends. It also shows group and aux buses and the master: headroom or trim, master inserts
and the loudness mode with its target, ceiling and peak policy. Detail is progressively disclosed. Every insert
lists its registered parameters with their units and ranges. Its curve is measured by running the processor
(`production_processor_response`), never drawn from a formula. The curve is the magnitude response for filters
and EQ, the static transfer for dynamics, and the energy decay for reverb and delay. Each edit replaces one
complete part of the Production (channels, buses or master) and is validated by Core. Out-of-range values are
refused, never clamped. A new aux return carries a wet-only reverb. Removing a bus reroutes its feeders to the
default output and drops its sends. Saved settings take effect at the next render. The temporary stem monitor
stays separate, and its gain, balance, mute, solo and loops never write the Production. With Legacy selected,
the 0.9 Track mix controls are shown unchanged.

Review cards name each render's Production and show its loudness mode, the measured mix peak (flagged when it
clips), and how many stages were reused or computed. An outdated render lists why it is outdated (composition,
Performance, Production or takes) and notes when it is still current as an alternative render of an unselected
Production. Any two renders can be chosen as A and B. Both decode once and play on one Web Audio clock from the
same start. Switching only ramps two gains. Loudness matching uses each render's measured integrated loudness and
only lowers the louder render, so it cannot clip. It is unavailable when either loudness was not measured. A/B
state is temporary and is never saved.

Browser verification: `tests/browser/verify-production.cjs` runs against the synthetic MI-SYNTH fixture. It
creates a Legacy-derived Production by keyboard, adds a measured insert, edits fader and balance, adds an aux
return and a send, sets static-gain loudness, checks that an out-of-range trim is refused, renders, and compares
the Legacy and Production renders in A/B. It checks for no page overflow and no browser errors.

After M0–M6, in order and only if they do not destabilize the foundation: mastering, automation with shared
graphical curve editing, Ardour exchange, and Production Intelligence.

## Measured facts

- Pedalboard `Reverb` adds the dry signal twice relative to its parameters: Mia reverb 0 → +6.02 dB, 0.1 →
  +5.1 dB dry. This is part of Legacy and preserved there.
- FFmpeg `loudnorm` with `linear=true` silently falls back to dynamic mode when the target is unreachable.
- Pedalboard `Delay` truncates seconds to whole frames.
- Chunked processing with persistent state is bit-exact; region pre-roll is exact for filters after 0.1 s and
  for the compressor after 0.5 s, and reverb and delay only from the start.
- The candidate processors report zero latency on impulse tests.
