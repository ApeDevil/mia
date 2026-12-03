# Minimal musical ontology

Historical foundation reference from phase 1; do not use it for current work. Pattern and Clip are persisted since the v2 contract (see the [composition contract](composition-contract.md)), and the current canonical definitions are in [Mia sound and music ontology](sound-and-music.md). Paths and operating rules follow the [workspace contract](../architecture/workspace.md).

Stable IDs are explicit, local to this repository, and unique within each production. Quarter-note beats are authoritative timeline units; MIDI ticks, audio samples and Ardour superclocks are derived.

| Entity | Meaning / relationship | Authority in phase 1 |
|---|---|---|
| Work | Abstract composition, independent of recording | project.work_id |
| Arrangement | Interpretation of work; sections and harmony | project.arrangement_id, sections, harmony |
| Production | Technical realization of arrangement | project.production_id, revision, mastering |
| Section | Named contiguous timeline span | project.sections |
| Track | Independent musical/audio channel routed to a bus | project.tracks |
| Pattern | Reusable event sequence | Future library/patterns; not persisted by this score |
| Clip | Placed instance of events or audio | Current tracks contain explicit placed notes; DAW regions derived |
| Instrument | Sound generator and its configuration | project.instruments referencing SFZ/DSP/plugin |
| Sample | Reusable audio material | Shared/assets.json and checksum-addressed referenced files |
| Recording | Captured or rendered performance | Source recordings would be assets; current stems are derived |
| Processor | Audio/control transform | track.effects, expression, production.mastering |
| Bus | Routing and mixing destination | fixed classical/electronic → master graph |
| Automation | Parameter change over time | track.expression points; note velocity articulation |
| Render | Execution associated with source revision | reports/PROJECT/render.json + hashed files |
| Release | Approved distribution artifact | No approved release yet; retained reference bundle only |
| Rights/provenance | License evidence and derivation lineage | Shared/assets.json, governance, rights report |

Entity classes not needed by the first pipeline are concepts, not fictitious working features. Future schema changes can introduce patterns and clips with stable references and explicit migration. There is no database and no raw Ardour XML as musical authority.
