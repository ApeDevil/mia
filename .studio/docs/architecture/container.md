# Container execution

Mia runs inside one canonical container. The host manages that container and stores the persistent creative workspace. Nothing Mia-specific is installed on the host besides Podman, a browser and the launcher in this repository.

The executable truth lives in the files this page points to: [Containerfile](../../container/Containerfile), [system-packages.txt](../../container/system-packages.txt), `uv.lock`, [upstream-lock.json](../../environment/upstream-lock.json), [the launcher](../../tools/launcher.py) and [runtime identity](../../tools/runtime_identity.py).

## What is where

| Concern | Location | Survives container removal and rebuild |
|---|---|---|
| Python 3.12.13, the locked packages, sfizz 1.2.3, Surge XT 1.3.4, Ardour 9.0 with `luasession`, FFmpeg 8.0.1, eSpeak NG 1.52.0, Piper 1.8.0, the OpenUtau/DiffSinger runner with .NET 10.0.15, test-only oracles | the image (`/opt/mia`) | rebuilt from the definition |
| Mia source (`.studio/tools`, `mia-ui`, `schemas`, `tests`) | the workspace, mounted | yes |
| Projects, Shared, Masters, History, retained takes, recordings, samples, Sound Graphs, Instruments, evidence | the workspace, mounted | yes |
| Stage, passage, vocal, preview and proposal caches | `.studio/.cache/mia`, mounted | yes |
| Container scratch, Numba and Matplotlib caches | `.studio/.cache/container` | yes, disposable |
| Launcher state, server log, settings, Ardour preferences | `.studio/.cache/mia/launcher`, `.studio/state` | yes |
| Voice models (Chiaki bank, Piper models) | wherever they are kept, mounted read-only at `/opt/mia/models` | yes; never in an image |
| Private Git history, the rest of the home directory, credentials | not mounted | — |

The image contains software only. The source is the mounted workspace, so the running code is always the checkout's code; there is no stale copy of Mia inside an image. The workspace is mounted at its own absolute path, so paths in manifests, evidence and messages are the same inside and outside the container. The private `.git` directory is not mounted; the launcher passes the source's commit, branch and modified state in, so render manifests and the UI still name the source.

## Image identity

The **environment digest** is a SHA-256 over every file the image is built from: `pyproject.toml`, `uv.lock`, the archive lock, the sfizz build script, the voice runtime recipe and `container/` ([environment-digest](../../container/environment-digest), matched by `.containerignore`). The image is tagged `localhost/mia:env-<12 hex>` and labelled with the full digest. A source edit never changes it; a dependency change always does, and `mia start` then asks for `mia build` instead of running an outdated environment. `/opt/mia/identity.json` records what the build actually installed: every system package version, Python packages, the sfizz library and `luasession` checksums, the Surge XT tree checksum, FFmpeg, the runner tree and .NET runtime.

Render manifests gain `runtime_environment` (execution mode, environment digest, OS, engines, CPU class). Stage reuse is unchanged: it keeps measuring its real dependencies (Python package versions, CPU vector class, FFmpeg binary checksum, sfizz library checksum, Faust sources). An image label alone therefore never invalidates a cached stage, and a rebuilt engine library is never reused against a stage computed with another one. A container-built sfizz library differs from a workstation-built one, so their stages are not shared.

**Source identity.** The `.git` directory is never mounted; the launcher passes the running source as `MIA_SOURCE_*`, shown in `mia status`, `mia info`, the browser badge and render manifests. In a Git checkout of the public history that is the checked-out commit. A workstation that keeps its own private history and receives its software by source overlay records the overlaid export instead: after copying a `git archive` of commit SHA into the workspace, run `mia record-source --commit SHA --export DIR` (DIR is that archive). `.studio/state/source.json` then holds the commit, its branch and a content digest of everything under `.studio/` plus `music` (excluding state, caches, reports and runtimes). Mia reports that commit, marks it modified when the running files differ from the export, and leaves the private history untouched. Without a record, Git decides as before.

Reproducibility has four distinct meanings and the container changes none of them: the same environment on the same CPU class renders sample-identically; across CPU classes Faust's LLVM JIT may differ numerically; stochastic synthesis (DiffSinger) is not made deterministic by a container; retained takes and historical renders replay exactly, with or without a synthesis runtime.

## Lifecycle

The `mia` command and the **Start Mia** shortcut run [tools/launcher.py](../../tools/launcher.py) with the system Python standard library. The container is named `mia-<workspace digest>` and is run with `--rm`: stopping removes the container, never data. One container per workspace; a second start reuses the running one. `./music ARGS` runs Core commands in the running server's container, or in a one-off container without network access when Mia is stopped.

The server listens on the container's interface; Podman publishes it only on the host's `127.0.0.1:8765`, and requests must still name `127.0.0.1:8765`. Where the host has no user-mode networking (no `/dev/net/tun`, as in some sandboxes), the launcher uses the host network and the server binds the loopback itself. Containers run rootless with `--userns=keep-id` (files belong to the workstation user), a read-only root, no capabilities and `no-new-privileges`. No device, display or sound card is passed in: playback happens in the browser.

The launcher never prunes. `mia build` reports older Mia images, which you remove yourself (`podman image rm localhost/mia:env-…`).

## Ardour

Ardour 9's headless `luasession` is in the image, so session export needs no host Ardour. The image presents Ardour's Ubuntu installation at the workstation's runtime layout (`root/usr`), so `tools/ardour-env` and `runtime:` references resolve unchanged. Interactive Ardour is a separate, optional use: it needs a display and an audio backend, which the container does not provide by default.

## Cloud and CI

Hosted CI builds the same Containerfile, caches the image by environment digest and runs the suite inside it. Claude cloud sandboxes can run rootless Podman with the host network; their TLS-intercepting proxy CA is mounted for the build only (`MIA_BUILD_CA_BUNDLE`) and never stored in a layer. Where no container runtime exists, [fallback-setup.sh](../../container/fallback-setup.sh) provisions an environment from the same definition; Mia then reports its execution as `fallback`. Voice models and private material never enter cloud or CI.
