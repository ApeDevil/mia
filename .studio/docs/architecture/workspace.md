# Workspace architecture — authoritative directory contract

The workspace has four domains. Projects owns individual creative work and history; Shared owns intentionally reusable creative resources; Masters is a managed listening view of human-accepted recordings; .studio owns technical source, runtime, governance and documentation. Root LICENSE covers software only. Root AGENTS.md is canonical agent guidance; CLAUDE.md imports it. Root music enters .studio regardless of caller directory. No compatibility directories are needed.

## Project identity and ownership

Discover `Projects/*/Composition/project.json` by stable `id`, rejecting duplicate IDs. Directory names combine ID and readable title; the title is not identity. `project_type` can describe a composition, soundtrack, remix, sound design, soundscape, experiment or album. The current render schema still represents one timeline; a multi-work album model is not implemented. New projects are empty drafts, not fabricated music.

Composition/project.json and original creative sources are authoritative. Composition/MIDI is compiled. Assets/ is optional and contains only local material. Assets/assets.json registers traditional local assets. Assets/Audio owns the private recording registry, originals, working PCM, derived Samples and source-bound segment definitions. The existing resolver merges the owner registry. Graph and recorded samplers use immutable bundles pinned by the authoritative v2 Instrument asset reference. Sessions/Ardour contains native sessions; preserve human edits and never overwrite an existing session. Experiments contains alternatives. Renders/Stems, Mixes and Masters contain derived stems, combined mixes and unapproved master candidates. Review owns analysis, listening pages and project verification. Notes.md owns creative intent. History owns retained snapshots, accepted audio and immutable historical deliveries. `--run NAME` isolates verification under Renders/Runs and Review/Runs and gives exported sessions a unique name.

## Asset references and portability

`tools/paths.py` is the resolver. References use `shared:Samples/...`, `project:Assets/...`, `studio:docs/...` or `runtime:...`. Absolute paths and owner traversal are rejected. Shared/assets.json is the sole current shared registry; an optional local registry is merged in memory, never copied. IDs must be unique across the merged registry. For v2 graph samplers, the resolver also loads the exact production’s referenced immutable records from Assets/GraphSamples. An unreferenced bundle stays available for historical scores and is absent from the current registry. Each adopted external sample records source, checksum, license evidence, lineage and clearance. SFZ sample paths are relative to the instrument. Shared/Instruments/registry.json catalogs instruments, not duplicate sample provenance.

MP-001 Composition/dependencies.json records used asset and instrument checksums, runtime versions and the Python lock checksum. A project directory is coherent but still requires those Shared assets and the studio runtime to render. Moving the whole workspace preserves owner references. A future packaging command may gather dependencies; no packaging feature is claimed here. Native sessions contain their own audio and MIDI references. Historical manifests preserve their original absolute paths as evidence; they are not current resolvers.

## Shared resources and promotion

Create Samples, Instruments, Synthesis, Presets, Effects, Patterns, Templates or Knowledge only as needed. Existing MP-001 Faust definitions remain Shared because they are reusable instruments. New project-specific sound definitions remain local by default.

To intentionally promote a local resource: preserve a project history snapshot; choose its Shared location; move its files and sole registry record while preserving the asset ID, source, license, checksum and derivative relationships; update dependent project references and relative SFZ paths; refresh dependency manifests; validate and audit every affected project; document the move in project history. Never retain two active registry entries for the same ID. If sound content changes, create a derivative ID with parent lineage instead of pretending the unchanged asset moved. No automatic asset promotion is performed.

Knowledge contains reusable musical understanding with evidence and attribution. Project-specific lessons begin in Notes or Review; promote a distilled reusable explanation deliberately. Technical operating instructions remain in .studio/docs. This migration does not create a comprehensive knowledge database.

## Master acceptance and release

A render is generated audio; a mix combines tracks; a master candidate awaits acceptance; a master has explicit human final acceptance; a release has separate distribution approval. Technical analysis never grants artistic acceptance. MP-001 remains pending human listening and acceptance.

`music master promote ID --acceptance /path/to/acceptance.json` verifies the current revision, exact render manifest hash, current output hashes, passing analysis bound to those outputs, source validation and rights clearance. The human record must contain `accepted: true`, `authority: "human"`, `accepted_by`, timezone-qualified `accepted_at`, `project`, `revision`, and `render_manifest_sha256`. This is an explicit recorded attestation, not cryptographic authentication of a human. Agents must not manufacture it.

Canonical audio copies and acceptance metadata live in project History/AcceptedMasters/rREV-HASH/. Masters/TITLE — ID rREV-HASH/ contains only relative symlinks to the canonical WAV, FLAC and MP3. This avoids independent duplicate truth and isolates accepted audio from candidate regeneration. Hard links were rejected because in-place edits could mutate both views. Managed copies were rejected because they can diverge. Title plus stable ID, revision and hash prevents collisions; existing accepted identities refuse overwrite. `master list` checks canonical hashes and projection integrity. Retention is checksum-protected by policy, not filesystem write protection. Archive tools must preserve symlinks and include the project History; a Masters directory alone is not a portable archive. Promotion never authorizes release.

## Runtime, history and governance

.studio tools, tests, schemas, environment, docs, pyproject.toml and uv.lock are versioned source. .python, .venv, .local, .cache and .pytest_cache are ignored machine state. Rebuild the venv after relocation; never reuse old absolute shebangs. Setup scripts resolve their own location. Audio production works without DISPLAY, sound hardware or GPU. Hosted cloud verification remains unperformed.

The former releases/MP-001-reference-r3 is preserved byte-for-byte at project History/MP-001-reference-r3. Its old directory layout and paths are frozen historical evidence, not a parallel live workspace. Foundation/Scripts contains archived MP-001 creation and retention scripts; do not run them against the live workspace. Migration-Baseline preserves pre-migration specification and Review evidence. Active render evidence records relocation transparently without asserting that the old audio was created by new code. Ignored assets and audio still need independent backups; Git alone is not an audio backup.
