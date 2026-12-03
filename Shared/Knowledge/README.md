# Shared musical knowledge

This directory owns reusable musical understanding with attribution and supporting evidence. Project-specific observations belong in project Notes or Review; promote a distilled reusable explanation deliberately. Technical operating instructions stay in `.studio/docs`. See `../../.studio/docs/architecture/workspace.md` for ownership and promotion rules and `../../.studio/docs/architecture/musical-intelligence.md` for how analysis uses these collections.

`collections/` holds versioned, machine-readable knowledge collections that executable analysis and proposal operations actually use. Each states its tradition, assumptions, purpose, sources and licence, and is validated by `.studio/tools/music_theory/knowledge.py`. Changing a collection's content requires a new version; analysis results that depend on it then become stale. This is deliberately not an encyclopaedia: add a collection only together with an operation that uses it.
