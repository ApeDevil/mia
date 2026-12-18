# Mia sound and music ontology

Mia treats sound as a continuous space. Its primitives are composable engineering abstractions and its archetypes are authored ways of navigating that space. Signal → Primitive → Sound Object → Instrument → Musical Material → Composition → Production expresses increasing abstraction. A sample can directly support a sound object and a work can have no traditional notes.

Schaeffer's sound object directs attention to what is heard, independent of its presumed source. Mia's **Sound Object** is a versioned, reusable definition representing a sonic unit available for audition. This is a narrower operational convention. Smalley's spectromorphology informs the joint exploration of spectrum and temporal shape. The Atlas projects measured descriptors and does not model listener similarity. Read [Smalley, Spectromorphology](https://doi.org/10.1017/S1355771897009059), [Schaeffer, Treatise on Musical Objects](https://www.ucpress.edu/books/treatise-on-musical-objects/paper) and [The Visual Representation of Timbre](https://doi.org/10.1017/S1355771822000541).

A stable identifier names an entity. Classification, attributes and roles are separate fields or context. “Bass” can be register or role. “Percussion” may describe an instrument family, a morphology or a role. A cello can provide melody, harmony or bass in different passages. A recording can source multiple sound objects. A digital sample is one numeric signal value, while an asset of type Sample is reusable audio with provenance.

| Entity | Definition and relationships | Identity, authority and lifecycle |
|---|---|---|
| Signal | Time-varying numerical quantity carrying audio, continuous control or discrete events | Audio buffers have a sample rate, duration and channel order, with linear amplitude referenced to full scale. Control has a declared unit and domain. Events have discrete timing and a typed payload. |
| Primitive | Elementary signal building block | Stable registry key with ports, parameter contracts and an engine implementation. The legacy palette continues to own the fixed generators. |
| Generator | Process that emits a signal | Palette expression or existing instrument engine. Inputs are parameters, controls or events. |
| Processor | Process that transforms a signal | Named processing step in the palette, instrument or production. Carries units and executable mapping where supported. |
| Node / Port / Connection | Instance of a registered primitive / named typed endpoint / compatible explicit routing | IDs are stable within a graph. Two nodes may have the same primitive and independent values. |
| Sound Graph | Authoritative feed-forward sound construction | Owned graph ID and immutable revisions. Graph data describes audio routing, control modulation and output. Canvas geometry belongs to presentation. |
| Sound Object | Reusable perceptually identifiable sonic unit | A Sound Object has stable identity, morphology, authored values, origin and rights. It can reuse a pinned Sound Graph revision or a legacy generator definition. Parent and parent revision identify derivation. Preview PCM and profiles are derived. |
| Sample | Reusable recording or excerpt | Owner registry ID, file checksum, origin, rights and optional parent. A rendered sound becomes a project-local sample when registered for production. |
| Instrument | Playable signal-generating system | A project Instrument ID has an SFZ, Faust or Surge definition and optional sample IDs. Multiple Tracks may refer to the same Instrument. A v2 graph sampler refers to an immutable project sample bundle that pins the originating graph and execution. |
| Preset | Stored parameter assignment | A Preset refers to a compatible graph or instrument revision and stores parameter assignments. Compatible Presets are saved and listed with `graph_preset_save` and `graph_preset_list` (0.5.0-alpha). |
| Parameter | Adjustable property | Palette key, type, unit, domain, default, scale and engine mapping. Scope is the generator or process. |
| Modulator | Control signal affecting another property | A graph modulator emits a control signal with a bounded domain. Fixed legacy AM and sweep retain their existing semantics. |
| Event / Note | Time-local occurrence / pitched event | In v2, Pattern Events and vocal notes carry stable identities. Legacy scores retain direct track notes. Beats and duration are authored separately from performance controls. |
| Pattern / Motif / Phrase | Reusable event organization / recurring idea / meaningful grouping | v2 Patterns own revisions and Events. A motif is a musical role or description. A vocal phrase owns a position and links text, syllables and authored melody under its vocal track. |
| Part / Step / Beat / Bar (Beat Maker) | A rhythm layer with one sound / one equal division of its loop / the counted pulse of the meter / one measure of it | Words of the Beat Maker's draft, not stored entities. The circle draws a Part as a ring (code and the stored description line keep `ring`). A Step is a Hit, Accent, Hold or Rest. Add writes each sounding Part as one Pattern of trigger Events on a percussion Track whose Instrument sounds it, placed by Clips; a Step's position is named by bar, beat, subdivision and spoken count (`mia-ui/musical-time.js`), quarter-note beats staying canonical. |
| Clip | Placement of material on a timeline | An authored v2 Clip pins a Pattern revision and places a bounded source window on an instrumental track. |
| Track / Layer | Routing and timeline channel / overlapping material | A v2 instrumental Track holds an Instrument, bus, gain, pan and effects; its events live in Patterns placed by Clips. Vocal and Audio Tracks are separate types. Only legacy v1 tracks hold notes. Layer is a relationship, often represented by concurrent tracks. |
| Track context | Authored role and pitchedness of a Track | Optional v2 `track_context`: roles and pitchedness (`pitched`, `unpitched`, `mixed`, `unknown`) are separate facts. See [Musical Intelligence](../architecture/musical-intelligence.md). |
| Annotation | Authored musical assertion that cites material | Optional v2 `annotations` (key, chord, motif, phrase, cadence, form, comment) target occurrences, a Pattern revision, a span or a section, with explicit provenance (a person, an agent, an adopted Observation or a legacy migration). They never drive rendering. |
| Observation | Typed analysis result | Derived, estimated or measured evidence from one exact revision, with category, status, score meaning and currency against the score, knowledge and declared implementation. Not part of the score. |
| Performance | Named interpretation of unchanged material | Optional v2 `performances` hold sparse typed directives (timing, dynamics, level curves, articulation, sung breath, tension and vibrato) that cite Events, Clips, spans, Sections or vocal phrases and notes. `selected_performance` decides what production renders; none selected is Neutral, the score exactly as written. See [Performances](../architecture/performance.md). |
| Execution lane | Independent sounding instance for equal-key overlap | Derived per Track only where the Instrument engine realizes lanes (sfizz, Faust); never authored. |
| Proposal | Inert alternatives for selected material | Immutable record of bounded variations, applied only through an explicit, revision-checked decision. |
| Bus | Signal routing and processing destination | Existing renderer has classical and electronic groups feeding master. |
| Section | Structural subdivision | Stable section ID and contiguous start/end beats in project manifest. |
| Work / Arrangement / Production | Abstract creation / organization / technical realization | Stable IDs in the same project manifest. Each published edit of a production within the workspace increments its revision. |
| Recording / Render | Captured or generated audio / execution artifact | Recording files and render manifests with input/output checksums. A render can also produce MIDI or an analysis artifact. |
| Experiment / Variant | Deliberate comparison / alternative realization | Sweep ID, source snapshot, parameter values, frozen PCM and profiles. Saved variants have an immutable child ID plus parent ID and revision. |
| Master Candidate / Master / Release | Awaiting acceptance / formally accepted / independently approved for distribution | Candidate under project Renders, accepted media under project History with Masters projection, release approval separately governed. |
| Provenance / Rights | Origin and lineage / permissions and restrictions | Versioned definitions, file hashes, generation details and owner registries. Reuse permission and release approval remain separate. |
| Credit | Who created, composed, performed or produced material, with its description and language | Resolved when read from explicit asset data, per-item exceptions, project defaults and the optional private Creator Profile. A Credit is suggested, confirmed by a person or unresolved. Confirmed Credits are append-only and never follow a changed profile. See [Attribution](../architecture/attribution.md). |

The machine-readable contracts are `.studio/schemas/project.schema.json`, `.studio/schemas/sound.schema.json` and `Shared/Primitives/palette.json`. The construction envelope is `.studio/schemas/sound-graph.schema.json`. The project JSON remains the composition authority. Commands and ownership rules are in the [Mia architecture](../architecture/mia.md).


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

## Recorded material

An Audio Signal is a sequence of numeric sample values at a rate, with explicit frame count, channel order and representation. A frame groups one value from each channel at a time. A reusable Sample is an owned audio asset with retained identity and a declared source. A Recording retains the exact encoded source bytes and an identified PCM working copy. A Recording may be used as an Audio Source, which is a role in a dependency and uses the existing asset registry.

A region is a half-open source-frame interval. A Recipe selects a region and defines ordered, reproducible transformations. A named extraction or transformation creates a new Sample with lineage. An Audio Clip places a pinned source interval in the arrangement, while a sampled Instrument applies a playback mapping that can be triggered by musical material. An estimated source-separation component is a derived signal with an algorithm and configuration, and carries the original source lineage. [Recorded audio architecture](../architecture/recorded-audio.md)

A Marker identifies an authored position in the frame coordinates of one exact source. A retained Slice names a selected source interval and can identify the Slice it varies. Detected transients remain candidates until accepted. Source tempo describes the recording for display and musical-length calculation. Project tempo maps authored arrangement beats to render time. Sampler root key describes the Instrument mapping independently of a fundamental-frequency measurement.
