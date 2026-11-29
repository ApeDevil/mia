# ADR 002 — DawDreamer reference renderer

Date: 2026-11-28
Status: adopted for reference phase

Use CPU DawDreamer for instrument graph execution and final summing. Keep DAW GUI state out of automation authority. sfizz C API feeds a playback node because a native plugin package was unavailable. Pedalboard and FFmpeg perform explicit postprocessing stages.

Evidence: original brief, research/register.md, architecture/overview.md, and reports from this repository. Revisit when a documented limitation blocks a real production need.

## Workspace migration clarification (2026-11-28)

The engine/authority decision above remains in force. Current ownership, paths and acceptance terminology are governed by [ADR 010](010-workspace-domains.md) and [workspace architecture](../architecture/workspace.md). Any former root-level technical or production paths describe the historical foundation. A retained reference bundle is not an accepted master or release.
