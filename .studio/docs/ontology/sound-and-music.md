# Mia sound and music ontology

Mia treats sound as a continuous space. Its primitives are composable engineering abstractions and its archetypes are authored ways of navigating that space. Signal → Primitive → Sound Object → Instrument → Musical Material → Composition → Production expresses increasing abstraction. A sample can directly support a sound object and a work can have no traditional notes.

Schaeffer's sound object directs attention to what is heard, independent of its presumed source. Mia's **Sound Object** is a versioned, reusable definition representing a sonic unit available for audition. This is a narrower operational convention. Smalley's spectromorphology informs the joint exploration of spectrum and temporal shape. The Atlas projects measured descriptors and does not model listener similarity. Read [Smalley, Spectromorphology](https://doi.org/10.1017/S1355771897009059), [Schaeffer, Treatise on Musical Objects](https://www.ucpress.edu/books/treatise-on-musical-objects/paper) and [The Visual Representation of Timbre](https://doi.org/10.1017/S1355771822000541).

A stable identifier names an entity. Classification, attributes and roles are separate fields or context. “Bass” can be register or role. “Percussion” may describe an instrument family, a morphology or a role. A cello can provide melody, harmony or bass in different passages. A recording can source multiple sound objects. A digital sample is one numeric signal value, while an asset of type Sample is reusable audio with provenance.

| Entity | Definition and relationships | Identity, authority and lifecycle |
|---|---|---|
| Signal | Time-varying numerical quantity, audio or control | Derived buffers with sample rate, duration and channel order. Linear amplitude referenced to full scale. |
| Primitive | Elementary signal building block | Palette key, type and parameter contract in Shared/Primitives. The implementation invokes Faust library functions. |
| Generator | Process that emits a signal | Palette expression or existing instrument engine. Inputs are parameters, controls or events. |
| Processor | Process that transforms a signal | Named processing step in the palette, instrument or production. Carries units and executable mapping where supported. |
| Sound Object | Reusable perceptually identifiable sonic unit | Shared/Sounds definition has ID, name, generator, morphology, authored parameters, origin and rights. Parent and parent revision identify derivation. Preview PCM and profiles are derived. |
| Sample | Reusable recording or excerpt | Owner registry ID, file checksum, origin, rights and optional parent. A rendered sound becomes a project-local sample when registered for production. |
| Instrument | Playable signal-generating system | Project instrument ID references an SFZ, Faust or Surge definition and optional sample IDs. |
| Preset | Stored parameter assignment | Sound objects store reusable assignments in Alpha. Independent preset entity is planned. |
| Parameter | Adjustable property | Palette key, type, unit, domain, default, scale and engine mapping. Scope is the generator or process. |
| Modulator | Control signal affecting another property | Alpha: sinusoidal AM and frequency sweep. Separate graph entities are planned. |
| Event / Note | Time-local occurrence / pitched event | Notes are embedded in tracks with beat, length, MIDI key 0–127, velocity 1–127. Alpha does not assign IDs to individual notes. |
| Pattern / Motif / Phrase | Reusable event organization / recurring idea / meaningful grouping | Concepts. Currently expressed in explicit notes and prose rather than persisted as separate entities. |
| Clip | Placement of material on a timeline | Alpha displays positioned notes and native DAW regions as appropriate. General clip schema is planned. |
| Track / Layer | Routing and timeline channel / overlapping material | Track ID, instrument, bus and notes in the project. Layer is a relationship, often represented by concurrent tracks. |
| Bus | Signal routing and processing destination | Existing renderer has classical and electronic groups feeding master. |
| Section | Structural subdivision | Stable section ID and contiguous start/end beats in project manifest. |
| Work / Arrangement / Production | Abstract creation / organization / technical realization | Stable IDs in the same project manifest. Each published edit of a production within the workspace increments its revision. |
| Recording / Render | Captured or generated audio / execution artifact | Recording files and render manifests with input/output checksums. A render can also produce MIDI or an analysis artifact. |
| Experiment / Variant | Deliberate comparison / alternative realization | Sweep ID, source snapshot, parameter values, frozen PCM and profiles. Saved variants have an immutable child ID plus parent ID and revision. |
| Master Candidate / Master / Release | Awaiting acceptance / formally accepted / independently approved for distribution | Candidate under project Renders, accepted media under project History with Masters projection, release approval separately governed. |
| Provenance / Rights | Origin and lineage / permissions and restrictions | Versioned definitions, file hashes, generation details and owner registries. Reuse permission and release approval remain separate. |

The machine-readable contracts are `.studio/schemas/project.schema.json`, `.studio/schemas/sound.schema.json` and `Shared/Primitives/palette.json`. The project JSON remains the composition authority. Commands and ownership rules are in the [Mia architecture](../architecture/mia.md).


## Sampler pitch

Authored oscillator frequency is a generator input. Measured or estimated fundamental frequency describes a periodic signal and can be unavailable. Spectral centroid and dominant peaks do not establish an intended pitch. Musical pitch is a role in the arrangement, represented here by a MIDI note number. A sampler root key is the MIDI key that reads source PCM at native speed before fine tuning. The user supplies it when the source tuning is known.

A Mia-owned SFZ instrument can carry `sample_pitch`. The project validates that its generated one-region SFZ agrees with the mapping.

| Mode | Contract | Playback |
|---|---|---|
| Chromatic | Explicit integer `root_key` (0–127), optional signed `tune_cents` (−100 to +100, default 0) | Source rate multiplied by 2 to the power of ((MIDI note − root key) / 12 + cents / 1200). Positive cents raise the pitch. A 110 Hz sample with zero correction and root MIDI 45 sounds at 110 Hz on A2, 220 Hz on A3. |
| Native speed | `{"mode":"native"}` with no root or fine tuning | Key position does not transpose the sample. MIDI events still trigger playback. Use for noise or impacts without known musical pitch. |
| Legacy | Field absent or null | Existing SFZ remains authoritative. Older Mia assignments used root 60 and chromatic tracking. The CLI preserves that behavior when a new request omits the field. |

Playback rate transposition changes duration as well as frequency. Sample mapping metadata does not edit the shared sound or add an estimated fundamental to its profile. For an audible source known to be off its intended root by a few cents, supply the opposite signed correction.

For the composition-layer distinctions among events, patterns, clips, performance and production, see the [composition foundations review and 0.2.0 proposal](composition-foundations.md). Schema v1 continues to store direct track notes. The [current composition contract](composition-contract.md) defines v2 Patterns, Clips and Event identities.

[Vocal architecture](../architecture/vocals.md) defines Voice, Vocal Track, Phrase and Vocal Stem ownership. Syllable-to-event alignment is a future singing extension.

Vocal ensemble roles describe independent musical parts assigned to Voices. Shared Vocal Lyrics own text and stable syllable identities, while part notes own the alignment and pitch. A retained take preserves the exact generated performance and its provenance. See [vocal ensembles](../architecture/vocal-ensembles.md).

A **Voice** identifies a configurable performer. Soprano, alto, tenor and bass describe roles of tracks in an arrangement. A **Vocal Performance** is a placed phrase with a voice, shared or inline words, note timing and expression. A **Vocal Renderer** derives audio through an engine implementation. A **Retained Vocal Take** is an exact generated recording with checksummed provenance. Pinning one preserves playback without changing the authored phrase or authorizing publication.
