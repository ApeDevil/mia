# Sound construction architecture

## Assessment

The 0.4.0-alpha baseline has 44 procedural Sound Objects and 13 fixed generator expressions. The legacy palette defines parameter bounds and a fixed Faust processing chain. DawDreamer renders the chain offline. Sound Objects and retained variations own their stable IDs, while profiles and previews are derived. Shared synthesis and instruments also include authored Faust instruments and SFZ registrations. Their production interfaces have distinct event and sampler semantics.

The graph architecture extends Faust and the existing offline analysis rather than changing the legacy chain. Legacy definitions retain their original render semantics. A graph may reproduce a legacy topology deliberately, but equivalence requires decoded PCM evidence for the specific definition. The existing production path remains responsible for musical execution.

## Authored data and identity

`SoundGraph` is the acoustic definition. Its strict JSON Schema describes the node, port, connection, modulation, output and exposure data. A versioned registry supplies executable meaning and validation. Node IDs are graph-local references. Graph owners assign stable graph IDs separately from the acoustic payload. A Sound Object or Instrument can pin a graph revision and retain its original rendering dependencies. Proposed sample-based integration registers an explicitly tuned or native-speed sample with the existing asset registry.

A revision is SHA-256 over canonical UTF-8 JSON with sorted object keys, compact separators and no non-finite numbers. The executable contract also normalizes the order of graph collections and resolves implicit parameter defaults. Node IDs, routes, assignments, exposure destinations, sample rate and duration participate. Workspace owner, node screen coordinates, zoom and inspector state are separate. A variation starts an independent graph identity with provenance to the exact source. A Preset stores compatible parameter assignments and shares its source definition.

The ownership destination for project designs is `project:Assets/SoundGraphs/`. Shared graphs require an explicit reusable-resource workflow and retain their provenance. A rendered preview or stem is a derived artifact. Engine version, DSP checksum and execution settings supplement the source revision in render provenance.

## Execution boundaries

The initial contract represents fixed-duration, mono, 48 kHz feed-forward previews. The compiler resolves only registered primitives. Audio and bounded control have different port domains. A modulated destination must be explicitly supported by the registry. Musical events, feedback and native polyphonic instrument execution require separate contracts.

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

`graph_sound_save` accepts a project and a record conforming to `graph-sound.schema.json`. It validates the exact revision and renders an audible source before registration. `graph_preset_save` accepts a project and a `graph-preset.schema.json` record. `graph_sound_inspect` returns the exact source provenance, exposed parameter contracts and a verified audition. `graph_sound_preview` accepts optional overrides for exposed assignments. Each request resolves the pinned graph rather than using the current graph head.

Library can filter by legacy or graph source, morphology, names, characteristics and measured energy bands. The graph measurement index supports Atlas and Matrix without compiling the collection. Selecting an individual graph Sound Object to audition can render it on demand. Atlas proximity is a geometric projection of measured axes.

Graph previews use the existing `mia-power-v2` method. The method uses a Hann-windowed periodogram for power-weighted centroid, bandwidth, 85% rolloff and band fractions. Flatness is the geometric-to-arithmetic power ratio. Temporal measurements use short RMS windows for attack and persistence. Peak and RMS are linear full-scale ratios, crest is in dB, and DC is the mean signal level. Waveform min/max, logarithmic spectrum and a tiled spectrogram are available from the preview. Fundamental and integrated loudness remain unavailable for this preview method. The measurement record cannot identify the intended key of a Sampler Instrument.

A one-dimensional `graph_sweep` takes the project and graph IDs, exact revision, exposed parameter ID, endpoints, point count and linear or logarithmic spacing. It validates all points before rendering. At most six points and 18 total seconds of PCM are allowed. Each immutable experiment retains its exact graph, assignments, DSP, measurements and checksummed WAV files under project Experiments. Lab can audition those files and apply a result to the draft. A saved revision or Preset can retain the assignment.

## Sample Instrument handoff

In Library, inspect a graph-based Sound Object and use **Use in Studio** with an editable legacy draft. Choose native speed for unpitched material or supply a known root MIDI key and optional cents correction for chromatic playback. The operation reads the Sound Object's pinned graph revision and freezes its verified WAV as a project sample. It uses the existing SFZ and sampler path, retains the exact configured acoustic graph alongside the asset, and records the graph, execution, DSP, PCM and WAV digests. The production validator requires those retained files to match their provenance. A subsequently edited Sound Graph has no effect on existing production audio.

`graph_sample_assign` takes the target `project_id`, current composition `revision`, `sound_id`, a `sample_pitch` mapping and either new `notes` or `replace_track` for an existing graph sampler. Supply `owner_id` for a project-local object in the same project and omit it for Shared. Replacing a track preserves its notes, mix and identity and installs a new immutable asset. Old source snapshots and samples remain available. Register or replace sampler assets before explicit legacy-to-v2 migration. Migrated tracks use the established Pattern, Clip and Event semantics. Direct asset insertion or replacement in an already migrated v2 score remains open.

The source-only CI fixture renders the graph, checks measured sidebands and repeatability, registers its actual WAV with an explicit sampler mapping, and verifies migration. Native workstation coverage renders both graph sampler versions through sfizz and the production pipeline. It checks repeatability while changing the source graph independently before an explicit replacement.

Native parametric Instruments would use the existing Faust production engine with an explicit pitch, velocity, gate and release contract. They require a separate voice allocator and tests for overlapping equal notes, voice exhaustion, release tails, event timing and pinned runtime provenance. Preview control sources are evaluated against a fixed render window, which supplies neither note-off behavior nor polyphony.
