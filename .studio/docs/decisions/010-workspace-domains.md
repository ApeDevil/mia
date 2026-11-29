# ADR 010 — Four workspace ownership domains

Status: accepted and published as part of 0.1.0-alpha. Original decision date: 2026-11-28.

The original root mixed orchestration with creative production. Adopt Projects, Shared, Masters and hidden .studio so humans see creative work first while agents retain source and runtime access. Keep root music, agent instructions, LICENSE and a minimal README.

The [workspace architecture](../architecture/workspace.md) is the authoritative directory contract. It specifies stable-ID discovery, owner-scoped paths, optional local registries, project dependencies and deliberate asset promotion. ADRs 001–009 retain engine, source-authority, rights and CPU execution decisions; this ADR supersedes their old filesystem layout.

Accepted master audio is retained canonically in its project's History, with relative symlinks in Masters. Candidate files remain in project Renders. Human acceptance is required and release approval is independent. Empty Masters accurately reflects MP-001's pending acceptance. Rebuild relocated virtual environments, preserve runtime versions, and retain the original bundle unchanged. No broad renderer redesign or portable packaging command is introduced.
