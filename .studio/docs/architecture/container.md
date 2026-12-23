# Container execution

Mia runs inside one canonical container. The host manages that container and stores the persistent creative workspace. Nothing Mia-specific is installed on the host besides Podman, a browser and the launcher in this repository.

The executable truth lives in the files this page points to: [Containerfile](../../container/Containerfile), [system-packages.txt](../../container/system-packages.txt), `uv.lock`, [upstream-lock.json](../../environment/upstream-lock.json), [the launcher](../../tools/launcher.py) and [runtime identity](../../tools/runtime_identity.py).

## What is where

| Concern | Location | Survives container removal and rebuild |
|---|---|---|
| Python 3.12.13, the locked packages, Mia's Rust core `mia_core` ([Rust core](rust-core.md)), sfizz 1.2.3, Surge XT 1.3.4, Ardour 9.0 with `luasession`, FFmpeg 8.0.1, test-only oracles; in the vocal add-on also eSpeak NG 1.52.0, Piper 1.8.0 and the OpenUtau/DiffSinger runner with .NET 10.0.15 ([profiles](#profiles)) | the image (`/opt/mia`) | rebuilt from the definition |
| Mia source (`.studio/tools`, `mia-ui`, `schemas`, `tests`), `music`, Factory `Shared` | the application checkout, mounted **read-only** (read-write only for `mia test` and `mia shell`) | yes |
| Projects, the artist's Shared, Masters, History, retained takes, recordings, samples, Sound Graphs, Instruments, evidence | the artist workspace, mounted read-write | yes |
| Settings (`mia.env`), Ardour preferences, doctor reports | the machine state folder (`MIA_STATE_ROOT`), `mia.env` and `state/`, mounted read-write | yes |
| Stage, passage, vocal, preview and proposal caches; server log; container scratch, Numba and Matplotlib caches | the state folder's `cache/` | yes, disposable |
| Voice models (Chiaki bank, Piper models) | wherever they are kept, mounted read-only at `/opt/mia/models` | yes; never in an image |
| Private Git history, the rest of the home directory, credentials | not mounted | — |

The image contains software only. The source is the mounted application, so the running code is always the checkout's code; there is no stale copy of Mia inside an image. The application, the workspace and the state folder are each mounted at their own absolute path, so paths in manifests, evidence and messages are the same inside and outside the container, and nothing depends on them sharing a parent. The launcher passes `MIA_WORKSPACE` and `MIA_STATE_ROOT` in, so the container resolves the same [path contract](workspace.md) as the host. The `.git` directory is not mounted; the launcher passes the source's commit, branch and modified state in, so render manifests and the UI still name the source.

The **legacy-combined** layout (the workspace is the checkout itself) keeps its earlier mounts until it is migrated: `Projects`, `Shared`, `Masters` and `.studio` read-write, with caches in `.studio/.cache` and settings in `.studio/state/container.env`.

## Image identity

The **environment digest** is a SHA-256 over every file the image is built from: `pyproject.toml`, `uv.lock`, the archive lock, the sfizz build script, the voice runtime recipe, the Rust core's sources in `engine/` and `container/` ([environment-digest](../../container/environment-digest), matched by `.containerignore`). The image is tagged `localhost/mia:env-<12 hex>` for the default studio profile and `env-<12 hex>-core` or `env-<12 hex>-vocal` for the others, and labelled with the full digest and its profile (`io.mia.profile`). A Python or UI source edit never changes it; a dependency change, including a change to the Rust crate sources, always does, and `mia start` then asks for `mia build` instead of running an outdated environment. `/opt/mia/identity.json` records what the build actually installed: its `profile` and `addons`, every system package version, Python packages, the sfizz library and `luasession` checksums, the Surge XT tree checksum (or, where the architecture has no Surge XT build, `"available": false` with the reason), FFmpeg, the image `architecture`, the runner tree and .NET runtime (or, without the vocal add-on, each voice runtime as `"available": false` with the reason), and the Rust core (`rust_core`). The Rust toolchain stays in the `engine` build stage; only the installed `mia_core` module, its build record and licence notices reach the image (`/opt/mia/engine`).

Render manifests gain `runtime_environment` (execution mode, environment digest, OS, engines, CPU class). Stage reuse is unchanged: it keeps measuring its real dependencies (Python package versions, CPU vector class, FFmpeg binary checksum, sfizz library checksum, Faust sources). An image label alone therefore never invalidates a cached stage, and a rebuilt engine library is never reused against a stage computed with another one. A container-built sfizz library differs from a workstation-built one, so their stages are not shared.

**Source identity.** The `.git` directory is never mounted; the launcher passes the running source as `MIA_SOURCE_*`, shown in `mia status`, `mia info`, the browser badge and render manifests. In a Git checkout of the public history that is the checked-out commit. A workstation that keeps its own private history and receives its software by source overlay records the overlaid export instead: after copying a `git archive` of commit SHA into the application folder, run `mia record-source --commit SHA --export DIR` (DIR is that archive). `.studio/state/source.json` then holds the commit, its branch and a content digest of everything under `.studio/` plus `music` (excluding state, caches, reports and runtimes). Mia reports that commit, marks it modified when the running files differ from the export, and leaves the private history untouched. Without a record, Git decides as before.

Reproducibility has four distinct meanings and the container changes none of them: the same environment on the same CPU class renders sample-identically; across CPU classes Faust's LLVM JIT may differ numerically; stochastic synthesis (DiffSinger) is not made deterministic by a container; retained takes and historical renders replay exactly, with or without a synthesis runtime.

## Architectures

The recipe is architecture-neutral for **amd64** and **arm64**. [container/architecture](../../container/architecture) derives every architecture-specific name from `TARGETARCH` (set by `podman build --platform`) or, when the builder sets none, from `uname -m`: the GNU CPU name and multiarch directory, the Rust host triple and the .NET runtime identifier. Every architecture-specific download has its own pinned SHA-256 in the Containerfile (`UV_SHA256_AMD64` / `UV_SHA256_ARM64`, and the same for `rustc`, `cargo` and `rust-std`), and `engine-build-requirements.txt` lists maturin's x86_64 and aarch64 wheel hashes; a missing pin or any other architecture stops the build with a message instead of falling back. The base images are pinned multi-architecture indexes. The Piper requirement file already carries the hashes of every platform's wheel. The DiffSinger runner stage runs the .NET SDK on the build machine and builds for the target's runtime identifier (`MiaRuntimeIdentifier`, `linux-x64` by default), so an arm64 image does not emulate the SDK. `environment/build-sfizz.sh`, `tools/ardour-env` and `tools/open-audacity` take the multiarch directory from `uname -m`.

What an architecture lacks is recorded, not assumed. An entry of `environment/upstream-lock.json` may list the `architectures` it exists for; `tools/fetch_locked.py` skips it elsewhere and says why. Surge XT 1.3.4 publishes no linux-arm64 plugin, so an arm64 image has none: `identity.json` records `surge_xt` as unavailable with the reason, the runtime environment of status, manifests and `doctor` reports it under `unavailable_engines`, and validating a Surge XT Instrument refuses with that reason. Everything else is the same software on both architectures, but renders are not expected to be sample-identical across them (Faust's JIT, sfizz and the Python wheels are compiled per CPU), the same as across x86 CPU classes.

An arm64 image builds natively on an arm64 host with `mia build`, or emulated on amd64 with `podman build --platform linux/arm64 --jobs=1` (qemu-user registered through binfmt). Use qemu 9 or later (Ubuntu 26.04's `qemu-user`): with qemu 8.2, `tar` in the Ubuntu 26.04 stages fails with "Function not implemented" while unpacking the Rust archives. Keep `--jobs=1` there: Podman 4.9 (buildah 1.33) lets the build-platform pull of the runner stage leak into stages built in parallel, which then run as amd64; the check in `container/architecture` stops such a build instead of producing a mixed image. The environment digest does not include the architecture; each host builds and keeps its own image. Hosted CI builds amd64 only (owner decision D6 of the [engine roadmap](https://github.com/ApeDevil/mia/issues/76)); arm64 results are recorded in the [status](../roadmap/STATUS.md) as verified or unverified. The **Start Mia** desktop shortcut is an x86-64 program and is refused on other hosts; `mia` itself works there.

## Profiles

One Containerfile builds three profiles ([issue #105](https://github.com/ApeDevil/mia/issues/105), owner decision D8 of the [engine roadmap](https://github.com/ApeDevil/mia/issues/76)). They are build targets that share every layer up to `core`, including the one Rust core.

| Profile | Contains | Use |
|---|---|---|
| `core` | Python environment, Rust core, sfizz, Surge XT, Ardour `luasession`, FFmpeg, test-only oracles | headless render, analysis, the command line and the API; hosted CI |
| `studio` (default) | exactly core's files | core plus the browser UI, which is served from the mounted source and needs nothing in the image |
| `vocal` | studio plus eSpeak NG and its data, Piper's environment, the DiffSinger runner, .NET and ICU | spoken and sung vocals (models stay mounted, never in an image) |

Choose a profile with `MIA_PROFILE` in the machine settings (`core`, `studio` or `vocal`) and run `mia update`; `mia build --profile NAME` builds one without changing the setting. `mia start`, `./music`, `mia test` and `mia shell` use the configured profile's image, and `mia update` restarts a running Mia that runs another profile. Without the vocal add-on, `vocal_capabilities`, **Library → Voices** and `mia doctor` say that the add-on is missing and how to install it, before each engine's own reason; render manifests list the voice runtimes under `unavailable_engines`. Retained takes replay in every profile, because replay needs no runtime.

No profile installs the `imageio-ffmpeg` wheel's bundled FFmpeg (165 MiB): Mia uses the image's pinned `/usr/bin/ffmpeg`. The wheel stays in `uv.lock` for fallback installations without an FFmpeg, and the image build skips it (`uv sync --no-install-package imageio-ffmpeg`). The 0.9 legacy-equivalence goldens are bound to that same `/usr/bin/ffmpeg`; every golden stage digest is unchanged by the switch (see the [status](../roadmap/STATUS.md)).

## Lifecycle

The `mia` command and the **Start Mia** shortcut run [tools/launcher.py](../../tools/launcher.py) with the system Python standard library. The container is named `mia-<instance digest>`, a digest of the application and the workspace (the legacy layout keeps its earlier digest of the checkout), and is run with `--rm`: stopping removes the container, never data. One container per application/workspace pair; a second start reuses the running one, and a server of another workspace on the same port is reported as a conflict, never attached to. `mia test` always runs in its own container without the artist workspace, with disposable state under `.studio/.cache/container/test-state`. `./music ARGS` runs Core commands in the running server's container, or in a one-off container without network access when Mia is stopped.

The server listens on the container's interface; Podman publishes it only on the host's `127.0.0.1:8765`, and requests must still name `127.0.0.1:8765`. Where the host has no user-mode networking (no `/dev/net/tun`, as in some sandboxes), the launcher uses the host network and the server binds the loopback itself. Containers run rootless with `--userns=keep-id` (files belong to the workstation user), a read-only root, no capabilities and `no-new-privileges`. No device, display or sound card is passed in: playback happens in the browser.

On macOS, Podman runs the containers in its own virtual machine, which the launcher starts when it is stopped. `auto` networking always publishes the port. A rootful machine shares folders under their macOS owner, so the container runs as that user and group instead of with `--userns=keep-id`. The temporary folder is an anonymous volume inside the machine, because virtiofs folder sharing cannot stat a file that was unlinked while open. `install-launcher` registers only the `mia` command.

The launcher never prunes. `mia build` reports older Mia images, which you remove yourself (`podman image rm localhost/mia:env-…`).

## Laptop resource budgets

Mia is meant to run beside a browser on an ordinary laptop. These budgets ([issue #122](https://github.com/ApeDevil/mia/issues/122), piece X3 of the [engine roadmap](https://github.com/ApeDevil/mia/issues/76)) are checked by the clean-install acceptance below on every profile; the [status](../roadmap/STATUS.md) records each run's measurements.

| Budget | Limit | How it is held | How it is measured |
|---|---|---|---|
| Server idle memory | ≤ 80 MiB | the service front and lazy imports: an idle server has not loaded numpy, audio engines or a project ([daemon CLI](mia.md), [service front](service-front.md)) | resident memory summed over the started container's processes, 10 s after `mia start`, over 30 s |
| Server idle CPU | ≤ 0.1 % of one core | no polling: work starts only on requests and job events | CPU time of the same processes over the same 30 s |
| Render peak | ≤ 1.0 GiB at 130 s × 10 Tracks | streaming summation and bounded track workers ([production architecture](production.md#p3--parallel-tracks-and-streaming-summation-mia-engine-done)) | PB-8X5 (130 s, 10 Faust Tracks, synthetic) rendered and analysed as one cold job; resident memory summed over the job's processes, sampled every 50 ms |
| Concurrent render jobs | `MIA_RENDER_JOBS=1` by default at ≤ 4 usable cores (2 above) | `default_render_jobs()` in `tools/mia_core.py`, so no second job's stems sit beside the first; a render still uses at most half the cores for track workers (`tools/track_workers.py`), because more workers held more memory without rendering faster | the workload reports the effective limit and worker count |
| Core image | < 1.8 GB | profiles ([above](#profiles)): no voice runtimes, no bundled FFmpeg wheel | `podman image inspect` size |
| Network after the build | none | every one-off command, `mia shell` and `mia test` already run with `--network=none` | the workload proves the namespace reaches nothing, then starts the server and renders in it |

## Clean-install acceptance

[tools/clean_install.py](../../tools/clean_install.py) runs the whole path a new machine takes, in one scratch folder that it removes afterwards: a clone of one commit (committed material only), `mia workspace init`, `mia build`, `mia start` with the idle measurement, `mia stop`, then offline (`--network=none`) the offline proof, a server start answering on its loopback, the PB-8X5 render and analysis ([tests/acceptance_workload.py](../../tests/acceptance_workload.py)), and `mia test`. It does this for each profile, with a fresh state folder (so no cache carries a render from one profile to the next) and a fresh workspace per profile, its own runtime folder and a free port, so the artist's settings, workspace and running Mia are never read or touched. It writes a JSON report with the host, the time of each step, image sizes, the checkout and workspace footprint, the budget checks and whether the synthetic master is identical across profiles.

```
python3 .studio/tools/clean_install.py --out /var/tmp/mia-acceptance.json            # core, studio and vocal
python3 .studio/tools/clean_install.py --out /var/tmp/core.json --profiles core --skip-tests
```

Build settings the host needs (`MIA_BUILD_CA_BUNDLE`, `MIA_CONTAINER_NETWORK`, `MIA_BUILD_JOBS`, `MIA_PODMAN`) are taken from the environment. Images stay: they are this source's images, shared with an ordinary installation of the same commit. A build time measures a fresh build only when the report says the image did not exist before (`image_existed_before`) and no earlier build left its layers in Podman's cache.

## Ardour

Ardour 9's headless `luasession` is in the image, so session export needs no host Ardour. The image presents Ardour's Ubuntu installation at the workstation's runtime layout (`root/usr`), so `tools/ardour-env` and `runtime:` references resolve unchanged. Interactive Ardour is a separate, optional use: it needs a display and an audio backend, which the container does not provide by default.

## Cloud and CI

The merge check for `main` runs in the Claude cloud session, not on GitHub: `mia test -ra --junitxml=.cache/ci/all.xml` runs the complete suite once in the container and `python3 .studio/tests/suite_gates.py .studio/.cache/ci/all.xml` holds each group to its contract. GitHub only hosts the repository, because every push and pull request running the suite there spent about ten runner minutes per commit, often twice (owner decision, 2026-12-19). `.github/workflows/validate.yml` still builds the `core` profile of the same Containerfile, caches the image by environment digest and runs the same suite and gates, but only when started by hand. The suite runs once (the vocal add-on's tests skip with the reason `Vocal add-on`, which the suite gate allows by name); each required group (procedural fixture, Musical Intelligence, production equivalence, native engines and so on) is then held to its own count and no-skip contract against that one JUnit report (`tests/suite_gates.py`, through `tests/junit_gate.py --select`), so no test runs twice. `mia build` builds the independent stages (Python environment, native engines, Rust core and, for the vocal add-on, Piper and the DiffSinger runner) side by side (`MIA_BUILD_JOBS`); the layers and the environment digest are unchanged by it. Claude cloud sandboxes can run rootless Podman with the host network; their TLS-intercepting proxy CA is mounted for the build only (`MIA_BUILD_CA_BUNDLE`) and never stored in a layer. Where no container runtime exists, [fallback-setup.sh](../../container/fallback-setup.sh) provisions an environment from the same definition; Mia then reports its execution as `fallback`. Voice models and private material never enter cloud or CI.
