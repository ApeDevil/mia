# Faust host

Mia renders its Faust programs (native Graph Instrument voices and polyphonic Faust Instruments) through its own libfaust host, `mia_faust`, a Rust crate that drives libfaust's LLVM JIT in Mia's process ([issue #103](https://github.com/ApeDevil/mia/issues/103), roadmap piece R3 of program #71). DawDreamer stays installed: it is the reference the host is compared with, and the engine for sfizz, Surge XT and the fallback.

## What it replaces

Before #103, a native Graph render started a DawDreamer worker process per render and every Faust program was compiled anew by DawDreamer's FaustProcessor, in that worker or in the server. Now:

- native Graph voices and Faust Instrument lanes render **in process**, without a worker;
- each program is compiled **once per process** and kept in a cache keyed by its program digest (up to 64 programs);
- the PCM is **bit-identical** to DawDreamer's.

| | Before | With the host |
|---|---|---|
| Worker start per native Graph render | about 80 ms (measured in the image, 4 vCPU cloud) | none |
| First compile of a program | DawDreamer 0.03–0.14 s for the native fixtures | 0.03–0.12 s; Faust Instruments 0.06 s |
| A program already compiled in the process | compiled again | 0.1–0.2 ms (cache lookup) |

The 0.77–0.96 s per program in #103's brief came from #75's measurement, which this image does not reproduce for the same fixtures; the time saved is the worker start and every repeated compile.

## Identity: same libfaust, same LLVM

Faust's LLVM backend marks its arithmetic `fast`, so LLVM may reassociate and contract it. The PCM therefore depends on the LLVM version, not only on libfaust: libfaust 2.85.9 linked against LLVM 17 differed from DawDreamer by 1 ulp on Faust Instruments using `en.adsr`. DawDreamer 0.9.0 embeds libfaust **2.85.9** built against **LLVM 15.0.7**, so the host links exactly that (owner decision D9, a pinned compatible libfaust built from source):

- The `faust` stage of the [Containerfile](../../container/Containerfile) starts from Ubuntu 24.04 (pinned by digest), whose archive carries `llvm-15-dev` 1:15.0.7, and builds the release tarball of Faust 2.85.9 (pinned SHA-256) with [build-libfaust](../../container/build-libfaust): the LLVM backend only, static library ([libfaust-backends.cmake](../../container/libfaust-backends.cmake), [libfaust-targets.cmake](../../container/libfaust-targets.cmake)). Only `libfaust.a`, the headers, LLVM's static archives, a link list and the notices leave the stage; the runtime image stays Ubuntu 26.04.
- The `engine` stage links `mia_faust` statically against them. At run time the extension needs only libc, libstdc++, zlib, zstd and tinfo.
- The host reproduces DawDreamer's FaustProcessor: the same auto-import line before the code, the same compiler arguments (DawDreamer's bundled Faust libraries and their `dx7` folder), optimisation level −1, the same reset (clear, then set every exposed parameter), blocks of 512 frames with zero-padded inputs, and for Instruments the same polyphonic DSP (dynamic voices, grouped), per-sample `compute` with note-on and note-off at the sample positions DawDreamer's MIDI buffer uses, in the same order.

Machine code is generated for the host CPU, as DawDreamer does; the legacy golden digests keep qualifying one CPU class.

## Switch and check mode

`MIA_NATIVE_FAUST` selects the engine ([tools/faust_host.py](../../tools/faust_host.py)); the launcher passes it into container commands:

- `auto` (default): the host when the image carries `mia_faust`, otherwise DawDreamer;
- `on`: the host, or an error if it is missing;
- `off`: DawDreamer only;
- `check`: render with both and refuse any difference, naming the first differing channel and frame.

The test suite runs in `check` mode whenever `mia_faust` is installed (`tests/conftest.py`), so every Faust render in `mia test` and hosted CI is a differential gate against DawDreamer.

## Stage identities

The Faust engine is part of the realization identity (owner decision D2: a ported stage gets a new identity, PCM equality is the gate). `faust_host.identity()` names the host, the module version, the libfaust version and the machine target, or DawDreamer and its version; native Graph realizations carry it in their implementation identity and Faust Instrument realizations in their request. Switching engines therefore renders those stages once more.

## Tests

- `cargo test` in the engine stage: version pin, block rendering, cache, errors, polyphonic notes.
- [tests/test_faust_host.py](../../tests/test_faust_host.py): every native fixture (1 and 3 voice slots) and every Faust Instrument fixture (4 and 1 voices, overlapping notes, voice stealing, simultaneous starts) bit-identical to DawDreamer; program digests; compile once per process and the 0.5 s first-compile target; errors; switch; check-mode refusal.
- [tests/test_rust_core.py](../../tests/test_rust_core.py): the installed extension, its build record (libfaust and LLVM versions, source checksum), notices and runtime identity.
- The legacy-equivalence goldens and native fixture suites run in check mode.

## Licences

The Faust compiler (libfaust) is LGPL-2.1-or-later, the Faust architecture headers the shim includes carry their own permissive or exception terms, and LLVM is Apache-2.0 with the LLVM exception; all are compatible with Mia's GPL-3.0-or-later, and the pinned sources are public. Their notices are in `/opt/mia/engine/notices/libfaust`.

## Not covered

- Faust Instrument `parameters`: DawDreamer refuses them in Mia's lane (they are set before its lazy compile, which the voice count resets), so the host refuses them the same way (`Failed to set parameter: <name>`). The host can set them by DawDreamer's addresses, and a test checks that path against DawDreamer; enabling them is a separate, audible change.

- The fallback setup (`container/fallback-setup.sh`) does not build `mia_faust`; there, `auto` renders through DawDreamer.
- arm64: the `faust` stage uses the same pins on arm64, but it has not been built or run there (X2, #105, covers arm64 checks).
- sfizz still runs through DawDreamer; R4 moves it to the Rust host.
