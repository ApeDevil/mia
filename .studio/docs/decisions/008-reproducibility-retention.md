# ADR 008 — Reproducibility and retention

Date: 2026-11-28
Status: adopted for reference phase

Lock Python, pin plugins/samples, record source and output hashes, compare repeated sample arrays and retain an immutable reference delivery. Distinguish byte identity, decoded sample identity, declared numerical tolerance and intentional stochastic variation. Local retention is not redundant backup.

Evidence: original brief, research/register.md, architecture/overview.md, and reports from this repository. Revisit when a documented limitation blocks a real production need.

## Workspace migration clarification (2026-11-28)

The engine/authority decision above remains in force. Current ownership, paths and acceptance terminology are governed by [ADR 010](010-workspace-domains.md) and [workspace architecture](../architecture/workspace.md). Any former root-level technical or production paths describe the historical foundation. A retained reference bundle is not an accepted master or release.
