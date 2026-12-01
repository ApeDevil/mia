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
