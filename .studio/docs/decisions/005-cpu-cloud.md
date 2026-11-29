# ADR 005 — CPU-only baseline

Date: 2026-11-28
Status: adopted for reference phase

Require no GPU, display, sound card or Docker for rendering. Local headless tests are separate from actual cloud verification. Dependency acquisition requires network or a prepared cache. GPU compute is an optional future profile.

Evidence: original brief, research/register.md, architecture/overview.md, and reports from this repository. Revisit when a documented limitation blocks a real production need.

## Workspace migration clarification (2026-11-28)

The engine/authority decision above remains in force. Current ownership, paths and acceptance terminology are governed by [ADR 010](010-workspace-domains.md) and [workspace architecture](../architecture/workspace.md). Any former root-level technical or production paths describe the historical foundation. A retained reference bundle is not an accepted master or release.
