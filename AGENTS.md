# Mia studio agent instructions

Read .studio/README.md, .studio/docs/architecture/workspace.md, .studio/docs/roadmap/STATUS.md and the active project's Notes.md. These instructions are canonical for Codex and Claude Code. Original briefs in .studio/docs/research are historical context; current architecture supersedes their paths.

## Ownership and operation

Projects owns creative work and history; Shared owns intentionally reusable resources; Masters is only the managed view of explicitly human-accepted audio; .studio owns technical source and runtime. Discover stable IDs from Projects/*/Composition/project.json using tools/paths.py. Use its owner-scoped references and merged registries, never duplicate path logic or provenance. Composition/project.json and original assets are authoritative; MIDI/audio/reports are derived. Preserve human DAW edits. Session export must refuse overwrite; unsupported edits must be preserved and reported. No unrestricted two-way synchronization.

Mia runs inside its container. The host manages the container and stores persistent creative material. The canonical environment is .studio/container/Containerfile (see .studio/docs/architecture/container.md); never install Mia-specific dependencies (Python environments, engines, voice runtimes, Ardour, FFmpeg) on a workstation without an explicitly justified and approved exception. Build with `mia build` (or `python3 .studio/tools/launcher.py build`), which tags the image by the environment digest; rebuild whenever uv.lock, pyproject.toml, environment/ pins or .studio/container change. Use root ./music for Core operations; on the host it runs them in the container, inside the container it runs Mia directly. Run tests with `mia test` (pytest arguments pass through) after substantive engine/schema changes. Never silently update locks; uv.lock stays the Python dependency truth. Create empty projects with project create --id --title --kind; do not invent music merely to fill a draft. Validate, compile, render --run NAME, analyze, audit, report and session export as documented. Generated schema follows tools/model.py. Never prune Podman images, containers or volumes globally; remove only Mia images you have identified.

## Development model

Main is the evolving baseline for personal use. Develop on a branch, validate, audit outgoing changes for private material, and squash-merge completed work into main once hosted CPU CI passes. Do not create tags, numbered releases or release ceremonies, and never rewrite main's history. Review consequential architectural or usability decisions with the owner. The public source history stays free of private projects, recordings, takes, screenshots and analysis of private material.

For colour, themes, states and Track presentation use .studio/docs/architecture/visual-language.md. Colour values live only in mia-ui/tokens.css. Track colours belong in the project presentation file and never in the score.

## Creative and approval boundaries

Before musical changes, preserve a revision snapshot in project Experiments or History, increment revision and explain the change in Notes. Do not rerun historical composition generators over edited work. Preserve retained artifacts. Do not claim to hear audio without perception. New project assets remain local unless deliberately reusable; follow the architecture's asset-promotion procedure, keeping stable IDs, provenance and references.

Master promotion requires an explicit human acceptance record bound to exact revision and render checksum, passing technical analysis and cleared sources. Never manufacture acceptance or equate tests with artistic approval. Release/distribution is a separate decision. MP-001 remains pending human listening. No upload, publication or distribution of creative work, recordings or private data, and no external issue submission, without separate authorization. Retain the original private history separately from the public checkout. Verify scope and creative distribution rights before publication.

## Rights, validation and runtime

GPL-3.0-or-later applies to our software, not music or recordings. Preserve separate third-party notices and sample licenses. Every external asset needs source, hash, license evidence, clearance and lineage in its owner registry. Unknown rights block release; transformations do not erase rights. No commercial-recording sampling, voice cloning or artist imitation for MP-001.

Validate IDs, schema, references, hashes, SFZ mappings and routes. Verify finite samples, clipping, silence, alignment, rate, tails, LUFS and true peak. Report controlled synthesis variation honestly. Keep exact dependency and input/output hashes. Ignored audio is not backed up by Git; retain canonical accepted audio and reference bundles according to .studio/docs/governance/artifact-retention.md.

CPU production must work without DISPLAY, audio hardware or GPU, inside the rootless container. Preserve tested versions and avoid broad system changes or neural model installs. Voice models and sound libraries stay in persistent storage mounted read-only, never in an image. Where no container runtime exists, .studio/container/fallback-setup.sh provisions a fallback from the same definition, and it must be reported as fallback. A local headless simulation is not hosted-cloud verification. Record actual checks, limitations and next work in STATUS; never claim unexecuted checks passed.

## Branch naming

Every created branch is codex/local/<short-kebab-feature> on this machine (codex/cloud/<feature> in cloud). Rename auto-named branches before first push. Repository rules determine whether a branch may be created. Audited public software development branches may be pushed to GitHub for hosted CI and squash-merging into main; every outgoing commit and blob is audited for private material first. Pushing never authorizes publishing creative work, recordings, private projects, takes, screenshots or private measurements.

## Mia Alpha

Use .studio/docs/ontology/sound-and-music.md for canonical terms and .studio/docs/architecture/mia.md for operation contracts. Shared/Primitives owns generator and parameter definitions. Shared/Sounds owns sound objects, immutable variants and retained sweep evidence. Use music library search, music sound inspect/render/variant, music experiment run and music mia OP JSON. The loopback UI uses the same operations. For project edits use an exact project revision hash and validate the resulting project. The original reference MP-001 is protected from the Alpha sampler mutation. Source assets and procedural rights belong to their owner registry. Keep acceptance and release decisions separate and use the existing CPU production CLI independently of the browser. Public software approval does not convey permission to publish a composition or recording.

Base public development on the published source history. Tests use synthetic fixtures so a public checkout never needs private projects. Keep historical workstation results distinct from checks run on the current branch. See the roadmap for current validation and release status.

For v2 composition edits, use the [operation contracts](.studio/docs/architecture/composition.md) and shared Core commands, always carrying the exact source hash returned by the previous operation. Read the [composition contract](.studio/docs/ontology/composition-contract.md). Preserve pinned Pattern revisions and treat undo as a new validated project revision. Preview legacy migrations without writing. MP-001 and MP-002 must remain read-only.

The published 0.3.0-alpha baseline uses the v2 contract documented above. Keep all workstation reference projects and generated artifacts out of public commits. The CPU workflow requires both the CC0 reference render and persisted v2 equivalence checks. Report hosted CI separately from native and browser verification.

For vocals, use .studio/docs/architecture/vocals.md and .studio/docs/architecture/vocal-ensembles.md. Check `vocal_capabilities` and the voice licensing matrix. Keep Voice identity separate from musical role. Preserve exact take checksums under project History, including renderer and attribution evidence. The voice runtimes (eSpeak NG, Piper, the OpenUtau/DiffSinger runner) are the image's vocal add-on (`MIA_PROFILE=vocal`; the default studio and the headless core profile, which CI runs, leave them out); their models are mounted from persistent storage (.studio/state/container.env, see .studio/environment/optional-vocals/README.md). Core and CI must run without the optional models. Keep MP-001 through MP-004, voice models, render artifacts and retained takes private. Technical approval and software publication authorize neither artistic acceptance nor recording distribution.

## Creative workspace UI

Use .studio/docs/architecture/creative-workspace.md for navigation, panels, selection, editing and playback. Show the arrangement first in Studio. Keep the inspector contextual, the transport persistent and presentation preferences local to the browser. Preserve Core and CLI parity and require the exact project digest for edits. Show a synchronized arrangement playhead only when the audio is bound to the current source digest. Keep private browser captures under ignored reports and use synthetic projects for writable UI tests.

Interactive musical gestures stage only a preview before an exact-revision shared Core transaction. Reuse the musical coordinate and gesture layer for pitched notes, triggers and vocal notes. Preserve every retained take file when intent changes and require explicit selection of a compatible performance. Synchronized monitoring must use one render and one clock, with bounded decoding and immediate release when switching audio sources. Temporary monitor controls never write the score, and applying a production change must be explicit.

Use the [Creative Workspace architecture](.studio/docs/architecture/creative-workspace.md) and shared Core operations for Studio edits. Keep monitor gain, balance, mute, solo and loops temporary. Persist production changes only through an explicit revision-checked operation. Require an outgoing-history audit and hosted CPU CI before squash-merging into main.

For Mia 0.5.0-alpha, use the [sound construction contract](.studio/docs/architecture/sound-graphs.md) for parametric work. Keep node layout out of acoustic revisions and preserve exact graph references in derived resources. Existing Sound Objects keep their legacy renderer and identities. Private graphs remain project-owned unless explicitly promoted.
Use the v2 composition transaction for graph sampler Instrument creation, assignment and replacement. Treat each project sample bundle as immutable and resolve it through the exact score or snapshot's Instrument asset IDs. Retain historical bundles for reproduction and undo. Make shared replacement versus a single-track Instrument variation explicit. Legacy sampler registries remain readable.

For sampling and remixing, use .studio/docs/architecture/recorded-audio.md. Import only authorized local audio and retain exact original bytes, rights and immutable lineage. Keep project audio registries, recordings, derivatives and sampler bundles private. Place Audio Clips in authoritative v2 and render them as PCM through the existing production pipeline. Keep MIDI separate from audio placements. Require the exact composition revision for all arrangement and Instrument edits. CPU checks must exercise the synthetic recorded-audio pipeline without optional models.

Keep authored recording markers and immutable slices in the owner-scoped audio segment registry with its exact source checksum and independent revision. Source tempo and transient candidates do not drive score timing. Use the shared recipe pipeline for retained audio and sample Instrument materialization. Keep preview cancellation and zoom local to the interaction.

## Musical Intelligence

Use .studio/docs/architecture/musical-intelligence.md. Discover operations with `operations` and `operation_describe` instead of guessing names. Read music through `musical_view` and `analysis_run`, and keep each Observation's category, status, score meaning and source revision when you report it. Do not present estimates as facts, scores as probabilities, or `unavailable` as a negative result. Check currency before relying on an earlier Observation.

Annotations cite material and never copy or retarget it. Record your own annotations with provenance source `agent` and your agent name; never use `human` or `accepted-observation` for an agent's assertion, and never change an annotation's attribution. Report `historical` annotation status as a valid reference to unplaced material, not an error. Treat an Observation whose currency is `stale` because of `implementation` as historical evidence, and `unverified` as unknown rather than current. Convert legacy key and harmony text only through the previewed migration. Proposals are inert: generate, preview and describe them, but apply one only after an explicit human decision, with the exact current revision and an honest attestation. An agent never marks a decision as human-confirmed. Keep Observations, Proposals, decisions and previews of private projects out of public commits and external services. `mir_eval` is test-only; `music21` and `partitura` belong only in a separate research environment.

## Performances

For musical expression, use .studio/docs/architecture/performance.md. Keep directives in named Performances and never change Patterns, Clips or Events to express an interpretation. Neutral is the written score. Report each directive's realization outcome honestly and never clamp silently. Copy or migrate directives only explicitly. Bind each retained vocal take to the effective synthesis intent Mia computes; retain and select separately, and never delete takes when expression or Performances change. Performance Proposals only add Proposal-cited directives through an explicit decision. Run workstation reference checks only with `--workstation` on disposable copies.

## Musical Time

For tempo, meter, bars and time conversion use .studio/docs/architecture/musical-time.md. Quarter-note beats stay canonical; every conversion goes through `TimeMap.of(project)`. Edit the Tempo and Meter Map only through the exact-revision time operations, position-preserving unless a ripple is explicitly requested. Never write `time` into a composition that does not author it, never adopt an estimated tempo, and keep meter out of audio identities.
