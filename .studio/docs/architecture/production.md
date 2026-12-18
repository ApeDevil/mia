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
the mix controls, so a mix edit changes only that Track's channel and its bus. A bus nothing is routed to has no inputs to carry the song's length, so its request also names its length in frames; otherwise its silence would be reused from a render of another length. Realizations are classed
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

`tools/stage_store.py` keeps a content-addressed store under the machine cache (`studio:.cache/mia/stages`, i.e. `cache/mia/stages` in the state folder): one record per request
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

**Dependency integrity.** A checksummed definition file alone does not establish what a realization reads, so
the request also carries the content of every file the definition reads, resolved as the engine resolves it:
for SFZ the `#include`d files and every region sample after `#define` and `default_path` (built-in `*`
generators read nothing); for Faust every library the DSP imports from the Faust libraries bundled with the
DawDreamer runtime (DawDreamer never resolves an import beside the DSP; lazily loaded libraries that are absent
are recorded as absent). The native sfizz library is identified by checksum, and the implementation digest of a
realization covers the engine adapters, the time map, Audio Clip rendering and take replay as well as the
render functions; the channel digest covers the processor registry. Faust and sfizz realizations are
repeatable within one runtime and CPU class (sfizz is checked natively by test), which is what `deterministic`
means. A plugin (Surge XT) or a definition whose inputs cannot be established (an unresolvable import or
sample, an undefined SFZ variable, a Faust `soundfile`) is `external` and never reused. Retained takes are
content-addressed by their WAV checksum and are part of the phrase material; the effective vocal intent is the
phrase's expression, so a changed expression changes the request. Audio Clips carry their asset checksums.

**Budget and concurrency.** The budget is a pruning target, not a limit: renders never delete anything, and
`production_storage` reports `over_budget`. Budget pruning counts a stage's PCM only when no remaining record
shares it. Writers hold a shared store lock while they write an artifact and its record; pruning holds it
exclusively, so it never removes an artifact whose record is about to be written, and only abandoned temporary
files count as disposable.

`production_passage` extracts a passage of the current render's master stage (after master inserts, before
loudness and delivery) at absolute frames, with no fades, verified against the stage record; it refuses when
no current render exists rather than synthesizing. `production_storage` reports disk use by class
(`reusable` stages, `disposable` passages and interrupted writes, and for a project its `render` outputs and
`retained` History); `production_storage_prune` removes only reusable or disposable entries, lists first and
removes only with `confirm`, optionally oldest-first down to the budget (`MIA_STAGE_BUDGET_MIB`, default
4096). Retained and render audio are never removed by it.

### E · Analysis, delivery and chart reuse (0.14.1, done)

Measured on the 0.14 workflow composition ([issue #20](https://github.com/ApeDevil/mia/issues/20)): a render
job whose stages were all reused still spent most of its time on work whose inputs had not changed: FFmpeg
loudness normalization and delivery encoding of an identical master stage, the master measurement, a 4x
oversampled true peak of every unchanged file, an FFmpeg loudness pass and about 3 s of matplotlib charts.

`tools/evidence_store.py` keeps these results in the reusable storage class of the stage store
(`stages/evidence`), each under a key that digests its kind, method (version and code digest), runtime
(numeric packages, CPU class, FFmpeg binary) and inputs:

- **Per-file measurements** (`analyze`): the decoded PCM identity of the file. When the file's bytes are the
  ones `render.json` records, it is the identity the render recorded and the file is decoded only if the
  measurement has to be computed; any other file is decoded and identified here. Alignment and expected silence
  are judged outside the entry, so they always follow the current render.
- **Analysis loudness**: since analysis method 2 (P2), the master measurement's `delivery` record of the same
  decoded master, reused; method 1 ran a separate FFmpeg `loudnorm` print keyed by the master's PCM and the filter.
- **Master measurement** (`render.json` `master_measurement`): the decoded master stage and delivery, the
  declared loudness and the code of `tools/mastering.py`.
- **Loudness and delivery** (`master.wav`, `master.flac`, `preview.mp3` and the loudness record): the loudness
  stage request (master-stage artifact, parameters, implementation, runtime) and the code of `normalize`.
  Reused deliveries are the same files placed from the project's output pool (see P1), verified first;
  `stage_reuse` lists `loudness` and `delivery:*` as reused or computed. `render_project(..., reuse=False)` disables this reuse too.
- **Charts**: the overview chart keys on the master PCM and the plain presentation data it draws (title, Track
  names, active sections); the piano roll keys on the Track material, sections and length only, so a mix
  change redraws the overview and reuses the piano roll. Both key on the chart code and matplotlib version.

Acoustic evidence and charts are separate entries: a chart never decides a measurement. A stored entry is
verified (key, version and SHA-256 of its value or payload) before use; a corrupt or missing one is removed,
recomputed and reported. A per-key lock makes a concurrent request for the same entry wait and reuse instead
of computing twice. `analysis.json` reports `analyzed_pcm` and `evidence_reuse`, `render.json` reports the
master measurement's `evidence_reuse`, and `charts.json` its own. Pruning reusable stages removes evidence
entries too (record and payload together); nothing removes render or retained audio.

**Render readiness before charts.** A render job writes its result when the audio, analysis and report page are
verified, with `charts: pending`; it then releases the render and edit locks and draws or reuses the charts from
the chart request recorded in `charts.json` (inputs, the analyzed master PCM and each chart's key). Drawing
verifies the master audio against the analyzed PCM first. Review shows *being drawn*, *available* or *could not
be drawn*; a pending record whose worker is gone is reported as an error, and `production_charts` (Review:
**Draw charts**) draws them again. A historical render without `charts.json` keeps its images. A Proposal
preview, which is heard and never reviewed, draws no charts.

### P1 · Mix-stage reuse and pooled outputs (Mia Engine, done)

Measured in [issue #72](https://github.com/ApeDevil/mia/issues/72): a render whose realizations and channels were
all reused still ran every bus, the mix and the master inserts again, decoded and hashed every file it had just
written, and wrote the complete output set again (710 MiB for a 130 s, 10-track song).
[Issue #81](https://github.com/ApeDevil/mia/issues/81) removes that work:

- **Bus, mix and master stages** are stored and reused by request key like realizations and channels. A stage
  is stored only when every realization under it is reusable (a synthesized vocal on a bus makes that bus, the
  mix and the master computed every time). The mix record keeps the mix gain and measured headroom it applied,
  so a reused legacy-peak headroom is the one computed from the same inputs. Their implementation identity now
  covers the processor registry and the automation module as well.
- **Audio is read only when needed.** A stored stage's record names the artifact its consumers' request keys
  need, so its audio is read (and verified) only when a consumer has to be computed: a stored channel stage
  never reads its realization, and a fully stored render reads no stage audio at all. When stored audio turns
  out to be missing or corrupt at that point, the stage is computed from its inputs and must equal its record.
  Strip meters are evidence keyed by the stage artifact. A bus releases its inputs' audio once summed.
- **Identities are carried forward.** A float stem or premaster is the stage's samples, so its decoded identity
  is the stage artifact; a fixed-point file's identity and every file's byte digest are recorded once, when it is
  written. `render.json` `outputs` and `output_pcm`, the master measurement and analysis use them instead of
  reading the files again.
- **Pooled outputs.** Each distinct output file (stems, bus stems, unmastered, premaster and the deliveries) is
  kept once in the project's pool `Renders/.objects`, named by the SHA-256 of its bytes, and placed into each
  output folder as a hard link (a reflink, or a copy where neither is possible). The pool sits beside the
  outputs because a hard link cannot cross the mount boundary between the workspace and the machine cache; the
  record that maps an output request (stage artifact, encoding, writer version) to its bytes digest is an entry
  in `stages/evidence`. A pooled file is verified against its digest before it is placed; an altered one is
  removed and the output written again from its stage. Outputs are always placed or written as new files (an
  atomic rename, or the old name removed before an encoder writes), never written into, so one render folder
  never changes another that shares its files. `render.json` `output_placement` reports placed and written
  files, the link method and the bytes written. A Proposal preview, rendered once in a detached workspace and
  compacted later, writes its outputs without pooling. Storage counts a shared file once; files no render folder links
  any more are named in the `render` class.

Synthetic PB-8X5 (130 s, 10 Faust tracks, 4 vCPU, measured on the issue): see the issue report for the method
and numbers.

### P2 · Measure once (Mia Engine, done)

Measured in [issue #72](https://github.com/ApeDevil/mia/issues/72): the master was measured up to four times
(FFmpeg passes in `normalize`, `mastering.measure` in the master measurement, a separate FFmpeg `loudnorm` in
`analyze`, and a chunked 4x true peak in each file measurement), and the 4x true peak of every stem dominated the
analysis phase. [Issue #84](https://github.com/ApeDevil/mia/issues/84) applies owner decision D1 as **analysis
method 2** (`ANALYSIS_METHOD = '2'`):

- **Stems report sample peak only.** Every file measurement (stems, bus stems, unmastered, premaster, master)
  keeps sample peak, RMS, clipped samples, alignment, finiteness and tail level, and no longer computes a true
  peak. A stem's true peak decided nothing about a delivery.
- **True peak and loudness once per deliverable.** The deliverables are `premaster.wav` and `master.wav`. Their
  loudness and 4x true peak come from one `tools/mastering.py` measurement each (the master measurement, BS.1770-4),
  keyed by the decoded PCM identity, the declared loudness and the method. The render computes it once and records
  it in `render.json` `master_measurement`; `analyze` reuses that evidence entry (`master-measurement` in its
  `evidence_reuse`), adds `true_peak_dbtp` to the two deliverables' file results and reports the master's
  `loudness` from its `delivery` record (`integrated_lufs`, `true_peak_dbtp`, `loudness_range_lu`, with the
  method-1 names `input_i`, `input_tp`, `input_lra` kept for their readers). Gain normalization reports its
  output from the same record instead of a second FFmpeg pass.
- **What still runs FFmpeg.** The first loudnorm pass of `normalize` decides the signal (gain or loudnorm
  parameters), so it is unchanged and masters stay sample-identical. `studio.loudness` stays as an independent
  test oracle: the BS.1770 measurement agrees with it within 0.1 LU and 0.2 dB.
- **In parallel and bounded.** File measurements run on a bounded thread pool (at most 4 and the machine's cores)
  and are reported in file order; the master measurement measures premaster and delivery side by side, and runs
  while FFmpeg encodes the FLAC and MP3 deliveries. The true peak is oversampled in blocks of 64k frames with 64
  frames of context on each side, so each oversampled value equals the whole-signal computation
  (`mastering.true_peak_whole`, the test oracle) without four float64 copies of the program in memory.
- **Measured** on PB-8X5 (130 s, 10 Faust tracks, 4 vCPU): analysis 20.8–23.7 s → 1.6–2.5 s cold; a one-gain
  partial job 37–42 s → 28–30 s, where the rest is the master inserts, stage reloads, FFmpeg loudnorm and
  encodes, and charts drawn after the result.
- **Earlier evidence stays readable.** Method-1 `analysis.json` files keep `true_peak_4x_dbtp` for every file and
  an FFmpeg `loudness` print; nothing rewrites them. Method-1 evidence entries are simply not reused by method 2.

### P3 · Parallel tracks and streaming summation (Mia Engine, done)

[Issue #101](https://github.com/ApeDevil/mia/issues/101) (#72 items 1 and 6). Measured in #72: one core did all the
work, and every channel output stayed in memory until the master was summed.

- **Bounded track workers.** A render hands the realization and channel stages of every Track it has to compute
  to `tools/track_workers.py`: at most cores ÷ max(`MIA_RENDER_JOBS`, 2) worker processes (`MIA_RENDER_WORKERS`
  overrides; 1 renders in process), so the admitted render jobs together never ask for more cores than the
  machine has, and one render never takes more than half of them (#122: four workers on 4 vCPU were no faster
  than two and held 0.3 GiB more). A worker runs the same `processed_track` with the rendering process's stage requests,
  implementation identities, locations and store, and measures its channel's strip meter. Tracks whose two stages
  are stored, Tracks with a pre-fader send and Ardour captures stay in process, and a pool starts only when two or
  more Tracks need computing. Workers are spawned, never forked from a process that already ran a native engine,
  and never import the starting script.
- **Fixed order.** Results are taken in the Production's summation order, with at most workers + 1 Tracks in
  flight. Stage records, store accounting, evidence, sends, stems and bus sums happen in the rendering process in
  that order, so samples, requests and records equal a serial render's.
- **Streaming summation.** Each bus keeps the running sum of its leading feeds whose audio is already in hand,
  added in feed order exactly as the serial sum adds them; the summed channel or send audio is then released. A
  stored channel read for a bus sum is released once added.
- **A shorter tail.** The unmastered mix and the bus stems are written, and the premaster is measured, while
  FFmpeg measures and normalizes the premaster; the delivery measurement and the FLAC and MP3 encodes then run side
  by side. The bus, mix and master audio is released before the delivery measurement, so the two halves of the
  master measurement never hold their working memory at the same time. Values are those of the earlier sequence.
- **Measured** on PB-8X5 (130 s, 10 Faust tracks, 4 vCPU, default `MIA_RENDER_JOBS` 2, so 2 workers) against
  `main` in the same session: cold job 33.2 → 22.5–23.2 s (19.9 s with 4 workers), peak memory 1.34 GiB → 0.95 GiB
  (largest process) and 0.95 GiB summed over every process; a one-gain partial job 15.3–16.7 → 12.7–16.1 s (median 14.3 s over five runs).
  Masters are sample-identical. Average busy cores in the render phase rose from 1.25 to 1.85–2.0 (2.4 with 4
  workers): the rest of the render is serial, above all FFmpeg's two loudness passes.
- **Not reached here.** The partial edit is not reliably under 15 s: about 3.7 s of stages (one channel, ten stored
  channels read for the bus sum, bus, mix and master stages, stems), about 4.5 s of FFmpeg's loudness passes,
  about 1.5 s of the delivery measurement and encodes, about 1 s of analysis and about 3 s of charts drawn after
  the result. The FFmpeg pass decides the signal, so replacing it is an owner decision, not a reordering.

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

### T2 · Mastering and delivery (done)

Master processing is explicit: master inserts are authored processors (compressor and limiter included), and the
loudness stage is one of `none` (no normalization), `gain` (static gain only, with `limit-gain` or `refuse`
at the true-peak ceiling), `loudnorm-dynamic` (explicitly selected dynamic normalization, recorded with
`dynamic_processing: true`) or `legacy-loudnorm` (0.9 behavior, Legacy only by default). Mia never adds dynamics
processing to reach a target.

`tools/mastering.py` measures the float master stage and the fixed-point delivery of every render
(`master_measurement` in `render.json`, `production_master_report`): integrated loudness (ITU-R BS.1770-4,
gated), maximum momentary and short-term loudness and loudness range (EBU Tech 3341/3342), 4x oversampled true
peak, sample peak, peak-to-loudness and peak-to-short-term ratios, left/right correlation (overall, worst 400 ms
window and the fraction of negative windows) and DC offset. The measurement agrees with FFmpeg's independent
`ebur128` filter to 0.1 LU (integrated), 0.2 LU (range) and 0.2 dB (true peak) on test signals.

Signal integrity keeps five conditions apart: a float signal above 0 dBFS (intact, not clipped),
insufficient headroom (true peak above the ceiling), clipped samples (runs of samples held at the extreme
value: clipping that already happened), delivery clipping (samples a fixed-point delivery would clip) and a
true-peak ceiling violation of the delivery. Feasibility states whether the declared target and ceiling can
both be reached by gain alone (the peak-to-loudness ratio must not exceed ceiling − target); an infeasible
combination is reported with its shortfall and the options, never silently fixed. Compliance compares the
delivery with the declared targets. `production_master_references` lists reference configurations (preserve,
−14 and −16 LUFS gain-only, EBU R 128) as starting points; none is an artistic requirement.

### T1 · Production automation (backend done)

A Production carries `automation`: lanes of beat-positioned breakpoints, each targeting one qualified parameter
(`production_automation_parameters` lists them with unit, range and resolution): channel fader `gain_db` and
balance `pan`, send `level_db`, group and aux bus `gain_db`, master `trim_db` (explicit trim only), and the
processor parameters `gain.gain_db` (per sample) and `highpass`/`lowpass` `cutoff_hz` (128-frame control blocks
with persistent filter state). Peak and shelf gains switch biquad coefficients discontinuously in the runtime
and are not offered. A lane replaces its target's static value; the first and last values hold outside the
points; `linear` interpolates in the parameter's unit (log-frequency for cutoffs), `step` holds; `smoothing_ms`
(0 to 100) is a centred moving average that never leaves the range of the control. Out-of-range values,
unsorted points, unknown or unqualified targets and two lanes on one target are refused, never clamped.

Lanes live in the Production, never in the score: a Performance curve shapes how the music is played, a
Production lane how it is mixed; both share one breakpoint representation and one editor. Lanes enter the
request key of exactly the stage they affect (channel, send, bus, mix), so a lane recomputes only its own stage
and what lies downstream; Legacy and lane-free Productions keep their request keys. Removing a channel, send,
bus or insert removes its lanes in the same revision; undo restores both. Tests: `tests/test_automation.py`.

### T1 · Curve editing, Mixer strips and Review comparison (done)

One graphical breakpoint editor (`mia-ui/curve-editor.js`) serves Performance curves (level, breath, tension)
and Production lanes. Clicking adds a point, dragging or the arrow keys move the selected point (Shift for
coarse steps, snap off, 1/16, 1/8, beat or bar), Delete removes it, and numeric fields edit it exactly. Gestures
change only a local staging area: the committed curve stays visible as a dashed line, Escape or Cancel discards,
Ctrl+Z and Ctrl+Shift+Z step through staged gestures, and Apply sends one exact-revision Core transaction. After
that, Core undo and redo (new validated revisions) apply. A gesture stops at the boundary of the declared range;
a typed value outside it is refused, not clamped.

The Mixer shows compact vertical strips: channels in their entity family, then groups (solid side rule), aux
returns (dashed frame) and the master (double top rule), each also named in words. A strip has its output
routing, insert chips (bypassed inserts struck through) opening a contextual processor inspector with the
measured response, sends with levels, balance, a graphical fader with its exact dB value, temporary mute and
solo of the loaded stem set, and its automation lanes. Meters show measurements recorded by the render
(`meters` in `render.json`: per-channel sample peak, loudest 300 ms RMS and float overs of each channel and bus
output before master trim, of the mix after trim and of the master stage). They are marked as measured in the
current render, from an earlier render of this Production (dashed, with the reason), silent, or unavailable when
no render of this Production exists; they are never simulated. Every strip gesture, including structural ones
(inserts, sends, buses, lanes), is staged in one working copy of the Production; the Mixer shows how many parts
are unapplied, and Apply validates them together as one revision. A fader with a lane is disabled and marked
automated because the lane replaces it. Removing a channel, send, bus or insert drops its lanes in the staging
copy, as the Core does.

Review lists render candidates in one comparison table: a readable name (Production, Performance, revision),
status (current, current alternative with the reason it is not selected, or outdated with its dependency
reasons), aligned delivery measurements (integrated loudness, true peak, loudness range, PLR, correlation),
target compliance and clipped samples, and listening actions. Run identities, files, stage reuse and the
normalization log are in each row's details. A/B listening draws both decoded masters as peak envelopes on one
time axis. The Studio header and the inspector name the newest render of the current source wherever it was
written (the project folder or a job run); earlier the header read only the project folder and showed an
outdated render while Review held a current one. The sidebar shows the running source's commit (with `*` when
modified, and the branch in its tooltip) instead of the package's release number, and the ribbon logo sits on a
dark tile in both themes.

### L · Passage audition (done)

`production_passage` stays the exact excerpt of a current render's master stage. `production_audition` is the
separate path for hearing an edited Production before a full render: a job renders the current source with the
same stages, code and reuse up to the master stage (after master inserts) into a disposable folder, then returns
the verified excerpt. Stored realizations and unchanged stages are reused, so only the stages the edit touched
are reprocessed over the whole timeline: windowed processing of filters, compressors, delays and reverbs would
need history before the passage, and Mia does not approximate that state. The audition's master-stage request
key and passage PCM equal those of the full render of the same revision (tested bit for bit). Loudness
normalization and delivery are not applied: they depend on the whole program, so no passage-local equivalence is
claimed for them. Auditions write nothing to Renders or Review and are `disposable` storage. On the synthetic
fixture an audition after a fader change took 1.7 s with 10 stages reused and none computed.

### T4 · Ardour projection (done in the cloud, native check pending)

`music session export PROJECT [--production ID]` projects one Production (the selected one, a named one or
`legacy`) as an Ardour 9 session. It is one-way: nothing is read back, and an existing session folder is never
overwritten (a named Production exports to `Sessions/Ardour/<project>-<production>`). The session is rendered
from the current source through the shared renderer up to the master stage, with stage reuse, into a disposable
folder, so the project's current render and Review are untouched (`render_project(..., capture=...)`).

- **Channels** become audio tracks named after their Tracks, carrying the post-fader stem: inserts, fader,
  balance, Legacy expression, lanes and the edge fade are in the audio. The Ardour fader stays at unity and the
  panner is bypassed, so nothing is applied twice; the route comment records the Mia fader and balance.
- **Editable group buses** (no inserts, no lane, gain within Ardour's +6 dB fader range, every parent editable)
  become Ardour audio buses with the Mia gain on their fader and their members routed into them.
- **Baked buses** (inserts, a lane, out-of-range gain, and every aux return) become one track carrying the bus
  output after inserts and gain. Everything that feeds a baked group is exported as inactive reference tracks
  with no output, so it is not heard twice. Sends are recorded in the projection, not recreated.
- **Master**: the fader carries the static trim or the Legacy headroom gain. A trim lane, or a trim beyond the
  fader range, is baked into every stem and the master stays at unity. Master inserts, loudness and delivery are
  listed as not included. Every Production lane is recorded as baked audio; Ardour automation is not written,
  because its gain interpolation cannot reproduce Mia's dB-linear lanes exactly.
- Section markers, the session range and the tempo are written as before; compiled MIDI is copied as a reference.

`tools/session.py` computes the projection (`plan`) and, before writing anything, sums it as Ardour would
(`simulate`: active routes, faders and routing) against the captured Mia mix stage; the deviation is recorded in
`mia-projection.json` and `Review/session.json`. On the synthetic fixture it stays below 1e-5 for Legacy, nested
editable and baked groups, an aux return and a static trim, and for baked bus and master lanes. Ardour then opens
the generated session, checks every route's kind, activity, fader and single aligned region, and re-saves it;
the re-saved XML must keep the projected connections. Without Ardour's `luasession` the export refuses before
creating anything. Tests: `tests/test_ardour_projection.py`; the native load test is skipped where Ardour 9 is
not installed and runs on the workstation.

### T3 · Production Intelligence (done, Core and CLI)

Production evidence reuses the Observation architecture. The `production-mix` method (category `measured`, run
through `analysis_run`) reads one render of exactly the analysed revision: the strip meters the render recorded
and its premaster. It reports gain staging per strip (sample peak, loudest 300 ms RMS, headroom, crest, float
overs, inserts and whether they are nonlinear), headroom of the mix and master and the level change across the
master inserts, signal balance (each channel relative to the mix and its share of summed channel power),
loudness and dynamics (integrated, momentary and short-term maxima, loudness range, PLR, PSR) of premaster and
delivery, the premaster's power in seven fixed bands with its spectral centroid, stereo correlation and the
side-to-mid ratio, and the five signal-integrity conditions with gain-only feasibility and target compliance.
Without such a render the Observation is `unavailable`, never a negative result. Its score is documented as
measurements, never a quality score.

Production Proposals reuse the Proposal architecture (`production_proposal_generate`, `production_proposal_kinds`,
`production_proposal_verify`; inspect, preview, apply and reject are the shared `proposal_*` operations). A
Proposal needs a current render of the named Production at the exact revision and cites the `production-mix`
Observation it was computed from. Legacy is frozen and refused. Each alternative is one `production_edit` of that
Production, predicted with diff and digest, and states what a new render is expected to measure, with tolerances,
and what it does not predict:

- `master-trim`: the trim that puts the mix (after trim) at a requested sample peak (exact: trim is a scalar).
- `gain-staging`: every channel fader and pre-fader send down by the same amount so no channel peaks above the
  requested level, and the master trim up by that amount. Where every stage in between is linear the mix is
  expected unchanged; nonlinear bus inserts are listed as not predicted.
- `loudness-target`: static-gain normalization to a target with `refuse` at the ceiling, offered only when gain
  alone reaches both (otherwise excluded with the shortfall and options; Mia never adds dynamics). Expected
  within the 0.5 LU compliance tolerance, because the loudness stage measures with FFmpeg and blocks that cross
  the absolute gate change the gated integral.
- `balance-reference`: every audible channel's loudest 300 ms at the median level. A reference for listening;
  the record says it is not a recommendation.

Values outside their ranges are refused. Alternatives that cannot be realized (an automated target, a range
limit, Legacy headroom) are excluded with the reason. Applying needs an explicit attested decision, happens at
most once, and undo is a new revision. Previews render the detached copy through the proposed Production even
when another is selected, and an "original" preview is reused only from a render of the same Production.
`production_proposal_verify` compares a later render with the expectations and reports whether that render is
current for its Production; it states technical consequences, not approval. Tests:
`tests/test_production_intelligence.py`. The browser does not yet show Production Proposals; they run through
`./music mia` and the Core.

## Measured facts

- Pedalboard `Reverb` adds the dry signal twice relative to its parameters: Mia reverb 0 → +6.02 dB, 0.1 →
  +5.1 dB dry. This is part of Legacy and preserved there.
- FFmpeg `loudnorm` with `linear=true` silently falls back to dynamic mode when the target is unreachable.
- Pedalboard `Delay` truncates seconds to whole frames.
- Chunked processing with persistent state is bit-exact; region pre-roll is exact for filters after 0.1 s and
  for the compressor after 0.5 s, and reverb and delay only from the start.
- The candidate processors report zero latency on impulse tests.
