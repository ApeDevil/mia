# Sound construction architecture

## Assessment

The 0.4.0-alpha baseline has 44 procedural Sound Objects and 13 fixed generator expressions. The legacy palette defines parameter bounds and a fixed Faust processing chain. DawDreamer renders the chain offline. Sound Objects and retained variations own their stable IDs, while profiles and previews are derived. Shared synthesis and instruments also include authored Faust instruments and SFZ registrations. Their production interfaces have distinct event and sampler semantics.

The graph architecture extends Faust and the existing offline analysis rather than changing the legacy chain. Legacy definitions retain their original render semantics. A graph may reproduce a legacy topology deliberately, but equivalence requires decoded PCM evidence for the specific definition. The existing production path remains responsible for musical execution.

## Authored data and identity

`SoundGraph` is the acoustic definition. Its strict JSON Schema describes the node, port, connection, modulation, output and exposure data. A versioned registry supplies executable meaning and validation. Node IDs are graph-local references. Graph owners assign stable graph IDs separately from the acoustic payload. A Sound Object or Instrument can pin a graph revision and retain its original rendering dependencies. A v2 sampler instrument binds a checksummed project sample bundle with explicitly tuned or native-speed playback.

A revision is SHA-256 over canonical UTF-8 JSON with sorted object keys, compact separators and no non-finite numbers. The executable contract also normalizes the order of graph collections and resolves implicit parameter defaults. Node IDs, routes, assignments, exposure destinations, sample rate and duration participate. Workspace owner, node screen coordinates, zoom and inspector state are separate. A variation starts an independent graph identity with provenance to the exact source. A Preset stores compatible parameter assignments and shares its source definition.

The ownership destination for project designs is `project:Assets/SoundGraphs/`. Shared graphs require an explicit reusable-resource workflow and retain their provenance. A rendered preview or stem is a derived artifact. Engine version, DSP checksum and execution settings supplement the source revision in render provenance.

## Execution boundaries

The initial contract represents fixed-duration, mono, 48 kHz feed-forward previews. The compiler resolves only registered primitives. Audio and bounded control have different port domains. A modulated destination must be explicitly supported by the registry. Musical events, voices and stereo belong to the version-2 contract of native Graph Instruments; feedback has none.

## Compiler and modulation

`graph_registry` returns the versioned contracts for the executable nodes. They include generators (sine, triangle, sawtooth, square, variable pulse, seeded white noise and impulse), processors (amplitude, decibel gain, explicit two-input mixing, low-pass, high-pass and soft clip) and normalized control sources (constant, sine LFO, linear ramp and attack-decay). Filtered noise, frequency sweep and filtered transients are combinations of these nodes. The current filters are one-pole filters. All signals evaluate at the audio sample rate, and the control domain prevents connecting audio directly to a parameter. A one-channel audio output is required. Audio fan-out is explicit by reuse of the source port.

A parameter with one modulation link evaluates `base + offset + depth × source`. Depth and offset are in the destination unit. LFO and constant are bipolar, ramp and attack-decay are unipolar. Range validation evaluates the extrema before execution and rejects invalid destinations or out-of-domain modulation. There is no implicit clamping or summation. The registry restricts oscillator frequencies to 20–8,000 Hz and filter cutoff to 20–18,000 Hz at the only supported sample rate of 48 kHz. These limits do not guarantee that intentional high-rate modulation has no sidebands or aliasing. Musical event input, gated ADSR and feedback are outside the current execution contract.

`graph_compile` accepts a `graph` and returns the canonical value, SHA-256 revision, processing order and derived Faust source. The compiler emits internal names and numeric constants from allowlisted definitions. Authored IDs and labels never become Faust code. `graph_render` takes the same argument and returns a verified preview, waveform, spectrum and the existing versioned power descriptors when the PCM is audible. Silence is explicitly classified and has no fabricated acoustic descriptors. The result records peak, RMS, DC, registry/source revision, DSP SHA-256, frame count, versions, WAV hash and decoded PCM hash. Repeatability is established in the supported reference environment. The browser only resolves preview keys through a dedicated cache route.

## Execution limits

A graph accepts 32 nodes, 64 combined audio and modulation connections, 24 exposed assignments and an expanded size of at most 256 node occurrences. There is no nesting. A preview renders one channel for 0.125–8 seconds, with a peak below 0.8 full scale. Excessive DC and non-finite values are errors. Audio is never automatically normalized. One worker per workspace can compile and render graph previews at a time. Linux caps the child at 2 GiB virtual address space, 12 CPU seconds and 4 MiB per output file. The caller terminates a worker that exceeds 18 wall-clock seconds.

The cache uses the canonical revision, DSP SHA-256, parameters in the graph and measured execution dependency versions. The DSP source and WAV checksums are verified before the cached artifact is reused. Legacy render caches and measured profiles keep their original format.


## Project storage and Lab

Lab keeps Explore in Library and its Atlas and Matrix views. Shape presents direct parameters exposed by the graph author. Construct provides a node canvas, primitive browser, typed connection forms and contextual node inspector. Drag a node or use its arrow keys to move it. Layout and zoom live in the browser. The preview panel uses Mia's shared transport, waveform and spectrum, and retains the two latest previews for A/B audition.

Graph storage is project-local. `graph_list` takes `project_id`. `graph_inspect` takes the project and graph IDs and optionally an immutable `revision`. `graph_save` takes `project_id`, `graph_id`, `name`, `graph` and an `edit_token` for updates. Concurrent editors receive a conflict if another save has moved the head. Previous digests still resolve to exact immutable definitions. Restoring one saves that definition using the latest edit token. `graph_fork` takes the project ID, source graph ID and revision, `new_id` and `name`. It creates an independent graph with explicit source provenance. The browser supplies local draft undo and redo before saving. Previewing a draft does not publish or edit a project score.

For example, use `./music mia graph_inspect '{"project_id":"DRAFT","graph_id":"pulse"}'` to inspect the saved head. Supply its acoustic `graph` as the argument to `graph_compile` or `graph_render`. Generated audio lives in the existing runtime domain and is never part of a graph revision.

## Reusable resources and analysis

Graph sound and preset schemas live beside the graph schema. The reference catalog under Shared pins each definition by digest. Private Sound Objects and Presets live under `project:Assets/SoundObjects/` and `project:Assets/SoundPresets/`. A Sound Object has a named musical purpose and can carry parameter assignments. A Preset stores only assignments and its compatibility reference. Shape can list and apply Presets for the exact saved revision without replacing the underlying graph. Neither embeds another synthesis definition. Project Sound Objects stay local and appear under the active project in Library.

`graph_sound_save` accepts a project and a record conforming to `graph-sound.schema.json`. It validates the exact revision and renders an audible source before registration. `graph_preset_save` accepts a project and a `graph-preset.schema.json` record. `graph_sound_inspect` returns the exact source provenance, exposed parameter contracts and a verified audition. `graph_sound_preview` accepts optional overrides for exposed assignments and an optional exact `graph_revision`. The default is the Sound Object’s pinned revision. Shape passes the explicit revision when it opens an Instrument source and scopes A/B auditions to that revision.

Library can filter by legacy or graph source, morphology, names, characteristics and measured energy bands. The graph measurement index supports Atlas and Matrix without compiling the collection. Selecting an individual graph Sound Object to audition can render it on demand. Atlas proximity is a geometric projection of measured axes.

Graph previews use the existing `mia-power-v2` method. The method uses a Hann-windowed periodogram for power-weighted centroid, bandwidth, 85% rolloff and band fractions. Flatness is the geometric-to-arithmetic power ratio. Temporal measurements use short RMS windows for attack and persistence. Peak and RMS are linear full-scale ratios, crest is in dB, and DC is the mean signal level. Waveform min/max, logarithmic spectrum and a tiled spectrogram are available from the preview. Fundamental and integrated loudness remain unavailable for this preview method. The measurement record cannot identify the intended key of a Sampler Instrument.

A one-dimensional `graph_sweep` takes the project and graph IDs, exact revision, exposed parameter ID, endpoints, point count and linear or logarithmic spacing. It validates all points before rendering. At most six points and 18 total seconds of PCM are allowed. Each immutable experiment retains its exact graph, assignments, DSP, measurements and checksummed WAV files under project Experiments. Lab can audition those files and apply a result to the draft. A saved revision or Preset can retain the assignment.

## Sample Instrument handoff

In Library, inspect a graph-based Sound Object and use **Use in Studio**. Lab also offers this action after saving a project Sound Object. In a v2 score, open **Sample instruments** under Instruments in Studio's detail editor, create the Instrument with native-speed playback or a known root MIDI key and optional cents correction, then assign it to an existing track or create an empty instrumental track. The existing v2 projection checks note or trigger compatibility. The operation carries the current score digest and never changes Pattern revisions, Clip placement, Event identities or mix settings.

The contextual Instrument source panel shows the Sound Object, exact graph revision, sample hash, Instrument ID and every track that uses it. Select a replacement Sound Object, or explicitly choose another compatible revision of the current source. Shared scope updates the existing Instrument ID for every assigned track. Track scope makes an independent Instrument ID and changes only the selected track assignment. Source graphs may continue to evolve independently. A production dependency stays pinned until its own explicit score edit.

| Core and CLI operation | Arguments in addition to the project ID |
| --- | --- |
| `graph_instrument_create` | `revision`, `sound_id`, `sample_pitch`, optional `owner_id` and exact `graph_revision` |
| `instrument_track_assign` | `revision`, `instrument_id`, `track_id` |
| `instrument_track_create` | `revision`, `instrument_id`, `changes` containing a name and optional bus |
| `graph_instrument_revisions` | `instrument_id` |
| `graph_instrument_replace` | `revision`, `instrument_id`, `scope` set to `shared` or `track`, plus `track_id` for track scope. Supply a replacement `sound_id` and optional `owner_id`, or supply an exact `graph_revision` of the current source. The existing mapping is retained unless an explicit `sample_pitch` is supplied. |

Call these via `./music mia OP JSON`. A project-local Sound Object is available only in its owner project. Leave `owner_id` absent for Shared. The resource default is its pinned graph and parameter assignments. Applying a different revision rejects incompatible exposed assignments and keeps the original Sound Object intact. Legacy drafts retain the existing `graph_sample_assign` workflow. Samples previously registered through that workflow stay readable, including after migration. For migrated instruments from before owner provenance was recorded, choose the source Sound Object explicitly before using revision selection.

### Sample bundles and transaction boundary

Materialization resolves and validates the source, renders or reads its verified preview, and stages the WAV, SFZ, canonical graph and provenance record together under the project. The immutable bundle is installed by directory rename at `project:Assets/GraphSamples/<asset-id>/`. A **kit** (`graph_kit_create`) plays several such samples from one native-speed sampler Instrument: each member is materialized as above, and the bundle `project:Assets/GraphKits/<kit-id>/` holds `kit.sfz`, one `<region> key=K pitch_keytrack=0` per member that plays the member's `sound.wav` in its own bundle, and `asset.json` naming each key, member asset and sample checksum. The kit ID addresses that record; the Instrument's assets are exactly its members, so credits and rights resolve through the members, and validation regenerates the SFZ from the record. Identical members give the same bundle and reuse the same Instrument. The ID addresses the recorded source, mapping and execution provenance. The v2 score selects it by Instrument asset ID. The owner resolver reads that record only when referenced by the exact production being inspected, including historical score snapshots. It merges these records with the existing asset registries. A bundle directory alone grants no registration.

The usual locked v2 transaction rechecks the expected score revision, validates the edit and inputs, stores a history snapshot and atomically publishes the score. Rendering, validation or save failure leaves the score and active asset registry unchanged. A failure after bundle preparation can leave a complete unreferenced bundle in addition to disposable preview-cache data. Bundles remain available because the current score, undo/redo history or another archived revision may depend on them. Do not remove them based on the current score alone. Undo and redo restore the exact Instrument record and prior bundle identity, without rendering a new sample. Production validates the retained WAV, SFZ mapping, graph snapshot, DSP provenance and bundle record before rendering.

The source-only CI fixture renders the graph, checks measured sidebands and repeatability, exercises both the legacy migration and direct v2 registration paths, and checks Event, Clip and Pattern preservation. Native tests compare decoded stems before and after independent graph edits, explicit replacement and undo. WAV file hashes verify archived files. Container metadata can differ across otherwise identical decoded renders.

Sampled Graph Instruments remain the right choice for a fixed sound played at different keys. A sound that must follow a gate, release, per-note pitch or modulation uses a native Graph Instrument (below).

## Native Graph Instruments

A native Graph Instrument (Mia 0.13, [ADR 014](../decisions/014-native-graph-instruments.md)) plays a version-2 Sound Graph per note. The graph declares `schema_version: 2`, `registry_version: 2` and `channels` (1 or 2); version-1 graphs, their registry, previews and every sampled Instrument are unchanged.

**Signal domains and nodes.** Ports are typed `audio`, `stereo`, `control`, `frequency` or `gate`; a connection between domains needs an explicit node. `graph_registry {"version": 2}` lists every node with its ports, parameters and scope. Musical inputs: Note pitch (Hz), Note gate, Note velocity (0–1 after the binding's curve) and Note expression (0–1). Envelopes: linear ADSR in seconds or in beats, and a triggered attack-decay; envelopes retrigger from their current level. Pitched sources reset phase at note onset: sine, polyBLEP sawtooth and pulse, triangle, phase-modulated sine and seeded note noise. Modulators include a note LFO (phase from onset) and a beat LFO (cycles per quarter-note beat). Processors add a VCA, ring modulation, resonant state-variable low-, high- and band-pass filters and a key-tracked low-pass. Stereo nodes: constant-power pan for mono sources, join, split, stereo mix, gain, linear balance (the Production law), mid/side width and a stereo low-pass. Several modulation sources may target one parameter; the sum is range-checked statically from each source's declared range and refused, never clamped, when it can leave the parameter's range.

**Scope.** Every node is *voice* (one copy per sounding note), *global* (shared, independent of notes) or *post* (after the Voice mix). Scope is inferred from what a node reads. Per-voice signals reach shared processing only through one explicit Voice mix (mono or stereo); without one, voices sum at the output. Voice sources are silent outside their voice's life and per-voice filters reset at each voice onset, so every note starts from rest even in a slot reused at once. Filters are topology-preserving (one-pole filters keep the version-1 bilinear response).

**Binding.** An Instrument with `engine: graph` carries `native`: the exact graph pin (owner, ID, revision), `policy` (`refuse` by default, `steal` or `legato`), `pitch` (`key` or one `fixed_key`), `velocity_curve`, resting `expression`, `tail_seconds` and up to eight linear macros onto exposed parameters. `voices` is the voice limit (legato needs exactly one). The pinned graph is copied into an immutable bundle at `project:Assets/GraphInstruments/graph-instrument-<digest>/` with its provenance record; later graph revisions never change the Instrument until one is selected explicitly.

**Voices.** Mia allocates one voice per note and reports every steal and legato transition. A voice sounds from its onset to its release horizon plus the declared tail, then fades over 240 frames; a slot is reused only after that. Notes sounding together beyond `voices` are refused with the position, unless the Instrument steals (released voices first, then the oldest onset, 5 ms fade) or is legato. A legato Instrument continues its voice without a new attack when the next note starts while the previous one is held; when the next note starts after the previous note-off, during its release, it ends that release tail with the same fade and the transition is reported as a steal of a released voice (0.14). Only two held notes are refused. Equal-key notes are independent voices; no execution lanes are needed. Voices are summed without normalization. A mono Instrument fills both channels identically; stereo Instruments keep their channels separate and are measured per channel, with correlation, level difference and the mono-sum change reported separately.

**Time.** Onsets and note-offs come from the TimeMap at sample resolution. Envelopes in seconds and all Hz values are physical; beat envelopes and the beat LFO follow tempo changes through the TimeMap. A meter-only edit changes nothing in the realization. Per-note pitch bend and vibrato (cents) and expression curves are evaluated through the TimeMap every 32 frames and interpolated linearly.

**Execution and identity.** One generated Faust voice program holds a copy of the voice nodes per slot; DawDreamer plays per-slot gate × velocity, pitch and expression signals into it, and an optional global program processes the Voice mix. Slots render in groups bounded by input memory, inside a worker with CPU, address-space and wall-clock limits. The realization request's identity covers the effective graph, the generated program text, the binding, the voice limit and the execution contract; unchanged Tracks reuse their stages. Repeated renders, different block sizes and different group sizes are sample-identical on one machine.

**Operations.**

| Core and CLI operation | Arguments in addition to the project ID |
| --- | --- |
| `native_instrument_create` | `revision`, `graph_id`, optional `graph_revision` (default head), `owner_id` (absent for Shared), `name`, `voices`, `parameters`, `binding`, `assign_track` |
| `native_instrument_edit` | `revision`, `instrument_id`, `scope` (`shared`, or `track` with `track_id` for an independent variation), optional exact `graph_revision`, `voices`, `parameters`, `binding`, `name` |
| `native_instrument_duplicate` | `revision`, `instrument_id`, optional `name` |
| `native_instrument_revisions` | `instrument_id` |
| `native_audition` | `instrument_id`, `kind` (note, chord, repeat, velocity, register, polyphony), `key`, `velocity`, `seconds`, optional temporary `overrides` |

`capabilities` reports the playable key range, voices, policy, channels, envelopes, termination, tempo dependence, macros, node scopes and which continuous expression the graph reads. Construct in Lab offers the version-2 contract with typed line patterns and scope outlines and creates an Instrument from a saved revision; the detail editor's Instruments show the binding, edits it with shared or track scope, duplicates it, selects revisions and auditions it from an on-screen keyboard. Previews and auditions are rendered offline before playback; they are not real-time synthesis. A qualified subset of native Graph Instruments is also synthesized live in Studio → Keyboard by a page interpreter of the same primitives ([Live graph synthesis](keyboard-controller.md#live-graph-synthesis)); offline realization stays the reference.

**Cost.** On the synthetic fixtures in a 4-core cloud container, a 12-second realization took about 0.3 s with one voice, 0.6 s with 8 held voices and 3.5 s with 64 held voices (about 0.9 GB worker peak). Run `python -m tools.native_benchmark` to measure a machine.


## Release limits

Version-1 graph execution is mono and offline; native Graph Instruments add voices and stereo, also offline. Feedback, user DSP, plugin hosting, MPE or MIDI 2.0 input, advanced descriptors and real-time synthesis of graphs outside the live subset (render-clock and beat-relative nodes, non-linear processing after the Voice mix, legato) remain future work. Broader accessibility and physical-device verification remain open.

The existing Mixer limit is 256 MiB of decoded stem audio. Select fewer stems or play the master in Review when a selection exceeds the limit. Optional voice engines and models remain separate from Core. German pronunciation and ensemble sound still await human listening. An independently licensed contrasting male singer remains unqualified. Nishiren Gard remains restricted to permitted private benchmarking, and Chiaki attribution still applies. The full artistic arrangement of *Der einsame Weg* remains unfinished. Technical validation does not establish artistic acceptance. [Monitoring architecture](creative-workspace.md#synchronized-stem-monitoring) · [Voice licensing](../governance/voice-licensing.md)
