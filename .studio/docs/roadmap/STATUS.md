# Mia development status

## 0.6.0-alpha · Sampling & Remixing review

The local sampling checkpoint adds project-owned recording import, source-frame markers, retained slices, repeat audition, and non-destructive recipes. Local CPU tests qualify pitch shifting and time stretching on stereo engineering fixtures. Native v2 Audio Clips and audio-derived Instruments use the existing production, Mixer and Review pipeline. The sampled Instrument browser gate covers creation and assignment, replacement and exact stem restoration through undo, redo and reload. The application version remains 0.5.0-alpha pending release review. [Recorded audio architecture](../architecture/recorded-audio.md)

Ardour uses the verified stem projection. Manual source tempo and sampler root entry are available. General acoustic pitch and tempo estimation, waveform grid authoring, editable Ardour regions and optional separation remain open. Local reference production evidence awaits human listening. This checkpoint awaits human review and hosted release validation.

## 0.5.0-alpha · Parametric Sound Architecture

This version adds typed Faust sound graphs, project-owned revisions, Construct and Shape workflows, pinned Sound Objects, Presets, retained bounded sweeps and 12 measured procedural references. In an existing v2 score, Studio can create and assign a graph sampler, replace a shared Instrument's source or make an independent Instrument for one track. Asset bundles retain the exact graph, WAV and provenance through undo and redo. Legacy sampler workflows remain available.

Local verification passed 129 native tests and 121 source-only tests with eight dependency skips. Five mandatory CPU fixture tests passed. Chrome verified direct v2 authoring, rendering, replacement, undo and persistence at the three established viewports. Explicit v2 replacement changed only the target stem, and undo restored its original decoded PCM. All 44 legacy and 12 graph reference previews were verified. The private study remains pending human listening. Native polyphony, stereo and feedback graphs, multi-target macros, advanced acoustic descriptors, wider accessibility verification, real-time graph synthesis, and general sampling and remixing remain open. The release pull request records hosted verification and publication evidence. [Sound construction architecture](../architecture/sound-graphs.md)


## 0.4.0-alpha · Interactive Creative Studio

The arrangement-first Studio adds graphical Clip and Pattern Event edits, native spoken and sung phrase authoring, retained performance selection, and synchronized track-stem monitoring. The Core owns identities, exact-revision validation, undo and redo, and persisted production edits. Legacy migration remains explicit. The Mixer uses a 256 MiB decoded-audio budget. Its monitoring controls are temporary. See the [workspace architecture](../architecture/creative-workspace.md).

Local release verification passed all 92 tests with native sfizz and the installed optional voices. A source-only headless run passed 86 with six dependency skips. The required procedural render and persisted v2 equivalence both ran. Chrome workflows covered 1280 × 720, 1920 × 1080 and 2560 × 1440 across the legacy and v2 editing, vocal, retained take and stem-monitor paths. The two-stem impulse check measured zero frames of offset at 48 kHz. Hosted CPU CI passed for the release branch, pull request, merged main and annotated tag. The [published release](https://github.com/ApeDevil/mia/tree/v0.4.0-alpha) introduced the Creative Workspace that 0.5.0-alpha builds on.

Screen-reader and physical audio-device qualification remain open. Multi-event editing, streaming and broader monitoring scale are future work. German pronunciation and ensemble sound still await human listening. An independently licensed contrasting male singer is unqualified. Nishiren Gard remains restricted to private benchmarking, Chiaki attribution still applies, and the full artistic arrangement of *Der einsame Weg* remains unfinished. No recordings have been accepted into Masters.

## Published releases

**0.3.0-alpha** is the current [published baseline](https://github.com/ApeDevil/mia/tree/v0.3.0-alpha). It added optional headless German singing, independent ensembles, German and English speech, shared lyrics and exact retained takes. Optional voices remain independent of Core setup and have separate rights and attribution. Native sfizz loads samples in RAM to avoid offline loader contention. See the [vocal architecture](../architecture/vocals.md), [ensemble architecture](../architecture/vocal-ensembles.md) and [voice qualification](../architecture/vocal-qualification.md).

**0.2.0-alpha release.** Studio and the CLI now share an authoritative Pattern and Clip model with stable Event identities, explicit legacy migration, semantic history and bounded undo/redo. The [composition architecture](../architecture/composition.md) documents the operation contracts and verified runtime paths. The [release tag](https://github.com/ApeDevil/mia/tree/v0.2.0-alpha) identifies the hosted-validated release. CPU CI requires the original fixture and persisted v2 equivalence tests. Native sfizz, browser and Ardour checks are separate. Private production evidence stays in the workstation.

The accepted **0.1.0-alpha** application baseline is public on [ApeDevil/mia](https://github.com/ApeDevil/mia), at `e673830b398671d527b4970e56c999c3efac7a53` and the annotated tag [v0.1.0-alpha](https://github.com/ApeDevil/mia/tree/v0.1.0-alpha). A new GitHub clone passed all 33 baseline tests with a frozen Python environment provisioned from local caches. The clone launched the loopback UI, characterized 44 procedural sounds and generated a Faust preview. It starts with no musical projects and no accepted masters.

The public history contains tooling, original procedural definitions and asset acquisition metadata. The private workspace retains its reference productions, recordings, sessions and migration evidence. The earlier 29-test migration, exact decoded MP-001 comparisons and Ardour session check were private workstation validations. See the [historical foundation record](FOUNDATION-HISTORY.md) and [architecture](../architecture/mia.md). Hosted-cloud execution and hardware audio in a clean checkout remain unverified.

The **0.1.1-alpha** hardening release is published at [v0.1.1-alpha](https://github.com/ApeDevil/mia/tree/v0.1.1-alpha). Studio and the CLI support explicit chromatic root keys and fine tuning or native-speed playback. Existing sampler definitions continue to render through their original SFZ mappings. A CPU-only GitHub Actions workflow is defined. The hosted CPU workflow passed for both the approved branch and the release merge, with three expected sfizz-only skips.

Local evidence: **52 tests passed** with the native sfizz library. A source-only checkout independently passed **49 tests**, with the three sfizz playback tests explicitly skipped. The browser created a temporary draft and saved both sampler modes. Read-only checks validated MP-001 and MP-002 against the updated schema and render sources, confirmed the protected release bundle and original media hashes, and confirmed that Masters is empty.

The **0.1.2-alpha** release adds an 11-second [procedural engineering fixture](../../tests/fixtures/procedural-reference/README.md). Local validation exercised MIDI, Faust/DawDreamer, Pedalboard and FFmpeg across a full render. The original fixture score and DSP files carry a separate CC0-1.0 dedication. Rendered audio lives only in temporary test output. The CPU workflow requires the fixture to execute and pass.

The [Mia 0.2.0 composition proposal](../ontology/composition-foundations.md) was the starting point for the subsequent checkpoint. The current contract and delivered scope are documented above.
