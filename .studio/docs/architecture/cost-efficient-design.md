# Cost-Efficient Design in Mia

Mia adopts Cost-Efficient Design (CED) as an engineering discipline, not a phase or a report. The method is
owned by the canonical doctrine ([Cost-Efficient Design](https://github.com/ApeDevil/v10r/blob/main/docs/foundation/cost-efficient-design.md))
and its [adoption guide](https://github.com/ApeDevil/v10r/blob/main/docs/foundation/cost-efficient-design-adoption.md).
This page says only what is Mia's own: which resources count here, which limits are declared, what holds them
true, and what is left.

> Eliminate unnecessary work. Minimize necessary work. Bound resource consumption. Verify cost efficiency.

CED never trades artistic fidelity for cost. Sample rate, precision, synthesis and voice quality, timing,
deterministic output and published equivalence stay as they are. A cheaper result is never a silent substitute
for the exact one: work is reused only under an exact identity, refused before it starts, or not done at all.
"Performance" in this repository is the musical concept ([performance.md](performance.md)), not a speed metric.

## What cost means here

Mia is a local application in a rootless container, plus one hosted CPU check per push. It calls no metered
service, holds no paid key and has no per-use host, so no application limit is standing in for a provider's
spending cap. The resources that count are those of the workstation and the CI runner:

| Resource | Unit | Where it is spent |
|---|---|---|
| CPU | core-seconds | render workers, analysis, previews, tests |
| Memory | resident MiB per process | a render worker holds a project's stems; the server answers from a bounded request pool |
| Disk | bytes under `studio:.cache/mia`, a project's `Renders`, `Review` and `History` | caches, renders, retained evidence |
| CI time | runner minutes per push | `.github/workflows/validate.yml` |

The container's own ceilings are the machine's outside limit: `MIA_MEMORY` and `MIA_CPUS` in the machine
settings ([container.md](container.md)). Free GitHub runner minutes are the only provider quota; past it a run
is refused, not billed.

## Declared limits and what holds them

A limit is a declaration next to the code and a test that fails when the code stops honouring it. Rows marked
"none yet" are declarations without their own test: documentation until one is written.

| Declared | Where | Held by |
|---|---|---|
| Concurrent render workers (1 at ≤ 4 usable cores, else 2); an equal request joins the unfinished job | `default_render_jobs`, `MIA_RENDER_JOBS` in `tools/mia_core.py` | `tests/test_resource_contracts.py` |
| Track worker processes of one render: workers × max(`MIA_RENDER_JOBS`, 2) ≤ usable cores; at most workers + 1 Tracks in flight | `worker_count`, `MIA_RENDER_WORKERS` in `tools/track_workers.py` | `tests/test_track_workers.py` |
| Render job queue (queued and running) and cancel before start | `JOB_QUEUE_LIMIT` (8) in `tools/mia_core.py` | `tests/test_job_queue.py` |
| Request pool, listen backlog and `busy` refusal; per-project lock wait | `POOL_THREADS`, `POOL_QUEUE`, `BACKLOG`, `LOCK_WAIT` in `tools/mia_http.py` | `tests/test_server_concurrency.py` |
| Open job event streams | `EVENT_CLIENTS` (8) in `tools/mia_http.py` | `tests/test_server_concurrency.py` |
| Every cache area, its owner and what may remove it | `CACHE_AREAS` in `tools/stage_store.py`; reported by `production_storage` | `tests/test_resource_contracts.py` |
| Stage store size target (explicit prune only) | `MIA_STAGE_BUDGET_MIB` in `tools/stage_store.py` | `tests/test_stage_reuse.py`, `tests/test_stage_dependencies.py` |
| Proposal preview cache: new previews refused past the budget | `MIA_PREVIEW_BUDGET_MIB` in `tools/preview_storage.py` | `tests/test_preview_storage.py` |
| Stage and analysis reuse only under exact identities | `tools/stages.py`, `tools/evidence_store.py` | `tests/test_stage_reuse.py`, `tests/test_stage_identities.py` |
| Proposal previews rendered at most once per alternative | `preview` in `tools/proposals.py` (`result.json`, `started`) | none yet |
| Browser request size; one audio import at a time | `tools/mia_http.py` (JSON ≤ 64 KiB, metadata ≤ 8 KiB, 409 while importing) | none yet |
| Imported audio size and length | `MAX_FILE_BYTES`, `MAX_SECONDS`, `MAX_VALUES` in `tools/audio_assets.py` | none yet |
| Sound Graph size, length and compile time | `MAX_NODES`, `MAX_CONNECTIONS`, `MAX_SECONDS` in `tools/sound_graph.py`; `TIMEOUT` in `tools/sound_graph_render.py` | the graph schema; the timeout has no test yet |
| Production graph size | `MAX_DEPTH`, `MAX_INSERTS` in `tools/production.py` | the Production schema and routing validation |
| Voice subprocess time | `timeout` in `tools/vocal.py`, `tools/piper_renderer.py`, `tools/singing.py` | none yet |
| Test scratch removed after every run | `test` in `tools/launcher.py` | none yet |
| Laptop budgets: server idle ≤ 80 MiB and ≤ 0.1 % CPU, render peak ≤ 1.0 GiB (PB-8X5), core image < 1.8 GB, offline after the build ([budgets](container.md#laptop-resource-budgets)) | `BUDGETS` in `tools/clean_install.py` | the clean-install acceptance run (not part of `mia test`) |
| Hosted image built once per environment digest | `Restore the Mia image` in `validate.yml` | the workflow itself |

## Inventory

One row per workload a person or a client can start. Growth is per request unless stated. "Unbounded" rows are
the ones a later change should close; they are kept here rather than hidden.

| Workload | Trigger | Amplification | Bound | Verdict |
|---|---|---|---|---|
| Render job | Studio Render, `render` op, CLI | one worker process per started job; a queued job is a record; a render with two or more Tracks to compute starts up to cores ÷ max(`MIA_RENDER_JOBS`, 2) track worker processes for that render | queue of 8 (`JOB_QUEUE_LIMIT`), `MIA_RENDER_JOBS` (1 at ≤ 4 cores, else 2) workers; equal unfinished request joins; track workers bounded per render and stopped with it | bounded (#46, #83, #101) |
| Production audition | Mixer passage | one worker, up to the master stage | same as render jobs | bounded (#46) |
| Full render, CLI `render --run` | person at the terminal | one in-process render | none beyond the container | accepted: explicit and foreground |
| Stage and analysis reuse | every render | O(stages) verified reads | exact request keys; corrupt entries recomputed | bounded |
| Proposal preview | Understanding panel | one worker per alternative, once | budget refusal, `started` marker | bounded |
| Sound and graph previews | Library, Lab | one render per exact request | content key; graph compile timeout | reused; cache grows, reported |
| Vocal phrases | Studio vocal render | one synthesis per request | subprocess timeouts | reused; cache grows, reported, never pruned here (may hold unretained takes) |
| Melody Instrument audition | Sample Lab | one in-process realization per exact request | content key; engine owner thread, project lock | reused; cache grows, reported |
| Analysis Observations | `analysis_run` | one per input and method | content key | reused; cache grows, reported |
| Browser operations | UI | one Core dispatch | 64 KiB body; 24 handler threads and a queue of 48, then 503 `busy`; changes locked per project | bounded (#83) |
| Job events | UI page open | one event stream per page; the server checks the job folder every 0.5 s while a stream is open | 8 streams; finished jobs not read again; polling only without the stream | bounded (#83) |
| Audio import | Lab | one upload | size, length, one at a time | bounded |
| Hosted CPU check | every push and pull request | image restore, then tests | 90 min timeout; image cached by digest | see Deferred |

## Measured (December 2026, issue #46)

Method: `tests/ced_measure.py` in a disposable worktree inside the canonical container (cloud, CPU only), the
render-efficiency composition of #20, each scenario from an empty stage store; the same script on `main` before
the change and on the branch after. Local measurements, not workstation qualification.

Three equal render requests in quick succession (repeated Render clicks, or a CLI call during a Studio render),
from an empty stage store, three runs each:

| | Workers started | Wall time to all finished | Worker CPU | Peak memory per worker | Master PCM |
|---|---:|---:|---:|---:|---|
| `main` before | 3 | 11.6, 11.6, 12.7 s | 14.7, 14.7, 16.0 s | 448 MiB, three at once | `3e2932803538a5d4…` (all three) |
| branch after | 1 (two joined) | 9.0, 9.2, 10.3 s | 9.5, 9.6, 10.8 s | 448 MiB, one | `3e2932803538a5d4…` |

Storage: before, `production_storage` reported 2 of the 11 cache areas (stages and passages); the job records of
the same run (2,352 bytes) were not reported, nor would previews, vocals or Observations have been. After, every
non-empty area is reported and a folder no module declares is reported as `undeclared:<name>`; the run's
unreported bytes went from 2,352 to 0. No audio, identity or equivalence changed.

## Deferred, with evidence

- **The hosted check runs the gated test groups twice.** On `main` at 8cf711d the `cpu` job took about 17 minutes: the seven gated groups took 394 s and the complete suite, which runs them again, 547 s. A change to `validate.yml` is a
  protected path and a CI redesign is its own goal; proposed as a separate goal: run the suite once and gate each
  group's minimum count from the one JUnit report (`tests/junit_gate.py` reads that report and would gain a filter by test file). Estimated saving about 390 s
  of runner time per push, to be measured when it is made.
- **Cache areas without a prune.** Previews, graph and audio previews, voice previews, Observations and job
  records are content-addressed and reproducible, but nothing removes them. They are now reported by
  `production_storage`; an explicit, reporting prune for them (never for `vocals`, which may hold an unretained
  take) is a separate decision.

## Applying it to a change

A change that adds work at run time answers the seven questions of the doctrine as part of its design. In Mia
that usually means: reuse an exact identity (`tools/stages.py`) instead of recomputing; start a worker only
through an admission that bounds it; declare a new cache area in `CACHE_AREAS`; refuse past a budget instead of
evicting; and add the limit's test next to the existing ones. No separate cost report is written.
