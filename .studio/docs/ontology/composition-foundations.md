# Composition foundations and a proposal for Mia 0.2.0

Status note (0.7.0 development): harmony, motif and phrase annotations are now stored as typed v2 `annotations`, and analysis is a separate derived layer. See [Musical Intelligence](../architecture/musical-intelligence.md). Since 0.9, performance timing, dynamics and articulation are recorded in named Performances; see [Performances](../architecture/performance.md).

## What Mia stores and renders today

`Composition/project.json` owns the work, arrangement and production IDs. An arrangement has one tempo, 4/4 meter, quarter-note beat positions, contiguous sections and track-local lists of events positioned in arrangement time. Every playable event currently uses `Note` with a beat, positive duration, MIDI key and velocity. Notes have no individual IDs. A MIDI key can be a trigger for an unpitched instrument, as the procedural fixture demonstrates. The `harmony` list is authored context and does not drive the renderer.

Studio draws section ranges and event bars directly from the project. The MIDI compiler rounds each onset and end to 960 ticks per quarter note. The audio renderer converts beats to seconds at the stored tempo, then passes events to the engine for each track. The audio render adds a separate tail beyond the last arrangement beat. A musical event's span describes its trigger and gate. It does not predict the full audible length, including instrument release and effects. MIDI and Studio bars are projections of the score. They are not independent editable clip sources.

## Vocabulary and identity

| Term | Meaning | Persistence decision |
|---|---|---|
| Event | An occurrence or span in musical time. Pitch and gate are attributes of particular event kinds. | Future independently addressable event inside a definition. |
| Note | A pitched musical event. Encoded spelling, MIDI key and sounding pitch can differ. | Kind of event. Preserve the current MIDI fields when adapting v1. An unpitched trigger belongs to a distinct event kind when the new model can express it. |
| Rest | Scored silence for a voice and time span. | A gap normally needs no entity. An explicit rest can preserve notation or phrasing intent without emitting a trigger. |
| Rhythm | Distribution and grouping of onsets, durations and silences. | A property or analysis of material. A reusable rhythm can be a named Pattern. |
| Melody | A heard or intended pitch line unfolding through time. | Contextual reading or authored role over events. A reusable melody can be a Pattern. |
| Harmony | Simultaneous or successive pitch relationships and their interpretation. | Derived analysis or optional authored annotations. Do not impose chord labels on noise or score-less work. |
| Motif | A recognizable recurring idea. | Analytical relationship or authored annotation. A motif is a Pattern only when the author explicitly stores reusable material. |
| Phrase | A meaningful musical grouping, possibly across tracks. | Optional annotation over a beat interval or event set. A phrase need not receive an independent render entity. |
| Pattern | Reusable musical material in local musical time. | Definition with a stable identity, local extent and events. Its definition carries no arrangement start, track or bus. |
| Clip | A placed instance of musical or audio material. | Stable placement identity with source reference, track reference, start and source window. Multiple clips can refer to one definition. |
| Track | Organization, instrument assignment, control and routing context. | Stable arrangement-owned entity. A track owns placements and routing. It is not a reusable pattern. |
| Layer | Material heard or treated together with other material. | A relationship among clips, tracks or voices. Introduce a group only when routing or editing requires one. |
| Section | A named span of structural organization. | Existing arrangement-owned span and ID. Clips may cross section boundaries. |
| Arrangement | The temporal organization of material into a particular realization of a work. | Owns tracks, section spans and the time map. |
| Composition | A conceived musical work that admits different arrangements. | Use the existing Work identity. No additional duplicate Composition entity. |
| Performance | A particular execution or interpretation of an arrangement, including timing, articulation and dynamics. | Authored Event timing and velocity are the neutral baseline. Named v2 Performances add sparse, typed directives with their own identity and digest (0.9). |
| Production | A technical realization with instruments, routing, effects and delivery settings. | Existing production ID and revision. A render is an execution artifact of that revision, not the production itself. |

This proposal borrows the distinction between duration, silence and sounding material from the [MusicXML note contract](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/note/), and uses the practical separation of track routing and timeline clip placement described in [Ableton's reference manual](https://www.ableton.com/en/live-manual/12/live-concepts/). Mia's proposed shared Pattern definition and versioned references are its own storage contract.

## Proposed first slice for 0.2.0

1. **Definitions and instances.** Keep Work, Arrangement and Production identities. Add an arrangement-authoritative set of track placements and a project-local set of reusable definitions. A Note Pattern has an ID, optional title, explicit length in quarter-note beats and local events. A note clip references a pattern revision, a track ID, an arrangement start beat and a source beat window. Preserve intentional leading and trailing silence with explicit extents. An audio clip would reference an owner-scoped asset ID and a source sample-frame window. Define second-anchored audio placement before adding audio execution. Track instrument and routing settings remain in the track context.
2. **One execution projection.** Add a pure resolver that validates references and flattens placed note patterns to the currently supported timed notes. With a source window starting at beat 1, a local event at beat 1.5 placed on arrangement beat 8 starts at beat 8.5. Both renderer and MIDI compiler consume the same flattening result, and Studio reads that same resolved view. Start with explicit extents and no implicit looping, stretching, or transposition. Reject ambiguous trim and overlapping equal-key behavior until a playback rule is tested. Derive analytical groupings from that resolved view.
3. **Compatibility and acceptance.** Continue reading v1 with its direct track notes and unchanged rendering semantics. Initially adapt those notes in memory rather than persist fabricated patterns. Require an explicit, previewable migration to any new authoritative representation. Exclude simultaneous independent v1/v2 authorities for one arrangement. Preserve exact note-on and note-off ordering, values, start times, duration, velocity and engine choices. The 11-second fixture is the first equivalence test for MIDI, resolved times and decoded audio. Protect private project files and test their old schema and artifact references read-only.

A classical view can group the same timed events by voices, phrases and sections, with explicit notation rests where needed. Electronic work can repeat a beat-anchored Pattern using distinct Clip placements. Sample-based work can place an asset window or trigger it on a sampler track. Experimental work can later position unpitched gates, controllers or time-anchored audio without requiring melody or harmony. These are views and use cases over shared semantics.

## Decisions to make before persisting 0.2.0 data

- Define overlap and event ordering for identical keys, and how source trims handle sustained notes crossing the window. Begin with explicit errors in the new flattening path rather than changing legacy playback.
- Specify whether pattern edits advance a revision and keep previous placed revisions frozen by default. Define how a user opts into a linked update or makes a local copy.
- Decide how MIDI tick rounding, fractional beat storage, tempo maps and second-anchored audio interact. Continue to treat v1 quarter-note beat values as authoritative, without silently quantizing them.
- Decide which performance edits live on an event, a placement, or a named take. Retain one execution authority and report unsupported DAW edits rather than discarding them.

### Stable event identities (design only)

Allocate an opaque ID on event creation, unique across authored event definitions in a project. Moving, transposing or editing an event preserves it. Duplicating an event creates a new ID; placing a Pattern twice preserves the definition IDs but gives each occurrence a distinct placement context, addressable as clip ID plus event ID. IDs must not affect ordering or rendering. Legacy events remain readable without IDs. An optional one-time migration can use a project namespace and frozen track ID plus original ordinal to derive deterministic IDs, then persist them independently of future list position. A later edit keeps the stored ID even if its ordinal changes. Validate collisions before saving and record the migration against the source revision. This milestone does not add the field or modify any private score.
