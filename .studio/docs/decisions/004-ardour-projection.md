# ADR 004 — Ardour human-editable projection

Date: 2026-11-28
Status: adopted for reference phase

Export a portable stem session, verify it with Ardour, and include MIDI separately. Version-specific XML source insertion is bounded and verified on 9.0. Do not build unrestricted bidirectional synchronization. Preserve unsupported human edits.

Evidence: original brief, research/register.md, architecture/overview.md, and reports from this repository. Revisit when a documented limitation blocks a real production need.

## Workspace migration clarification (2026-11-28)

The engine/authority decision above remains in force. Current ownership, paths and acceptance terminology are governed by [ADR 010](010-workspace-domains.md) and [workspace architecture](../architecture/workspace.md). Any former root-level technical or production paths describe the historical foundation. A retained reference bundle is not an accepted master or release.
