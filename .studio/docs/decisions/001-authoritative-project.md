# ADR 001 — Authoritative declarative project

Date: 2026-11-28
Status: adopted for reference phase

Use strict declarative JSON plus referenced assets and instrument definitions. Derived MIDI, audio, reports and DAW sessions never silently replace source state. This permits diffable human and agent editing. Patterns/clips can be added with schema migrations.

Evidence: original brief, research/register.md, architecture/overview.md, and reports from this repository. Revisit when a documented limitation blocks a real production need.

## Workspace migration clarification (2026-11-28)

The engine/authority decision above remains in force. Current ownership, paths and acceptance terminology are governed by [ADR 010](010-workspace-domains.md) and [workspace architecture](../architecture/workspace.md). Any former root-level technical or production paths describe the historical foundation. A retained reference bundle is not an accepted master or release.
