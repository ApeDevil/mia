# ADR 011 — Mia extends the existing studio

Status: implemented for Alpha and awaiting human review.

Keep the original ownership domains and production schema. Add versioned procedural sound definitions and a file-based operation layer above existing Python tools. Faust/DawDreamer generate reference sound previews. An explicit SFZ registration step gives the existing sfizz path access to selected sounds, with original DSP and checksum evidence retained in the project asset registry. The composer can therefore reproduce the musical timeline without browser state.

Serve the local UI with the Python standard library and native browser components. This keeps the headless dependency lock intact and avoids a separate frontend build for the initial UI. Use the [Mia architecture](../architecture/mia.md) for current operation and storage contracts.
