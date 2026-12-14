# Rust core

Mia is migrating parts of its engine to Rust in measured steps, with Python kept as the oracle for each step ([roadmap, issue #76](https://github.com/ApeDevil/mia/issues/76#issuecomment-7649583563)). This page describes the build plumbing that every later step uses, and what has moved so far. The first slice (#82) added the crate and its build. The live Keyboard's graph DSP (#92) is the first behaviour in the crate: it runs in the page as WebAssembly (see [Live graph DSP](#live-graph-dsp-webassembly)). Mia's byte-exact identity primitives (#85) run natively in the server and command line (see [Identity primitives](#identity-primitives)), and so does the validation of project manifests (#104, see [Project model](#project-model-timemap-and-operation-validation)). The second crate, `mia-faust` (#103), hosts libfaust's LLVM JIT for Mia's Faust programs (see [Faust host](faust-host.md)). `mia_core` also makes Mia's calls into sfizz's C API (#124, see [sfizz host](sfizz-host.md)).

## Location and naming

| What | Where |
|---|---|
| Cargo workspace | `.studio/engine/` (`Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`) |
| The core crate | `.studio/engine/crates/mia-core` (package `mia-core`, library `mia_core`) |
| Python module | `mia_core`, a CPython **abi3** extension (Python ≥ 3.12), built as the wheel `mia_core-<version>-cp312-abi3-*.whl` |
| Wheel metadata | `.studio/engine/crates/mia-core/pyproject.toml` (maturin backend; read only by the image build) |
| Live graph DSP | `.studio/engine/crates/mia-core/src/live_graph` (`mod.rs` voices, `math.rs` transcendentals, `wasm.rs` interface), compiled to `/opt/mia/engine/live-graph.wasm` |
| sfizz host | `.studio/engine/crates/mia-core/src/sfizz.rs` (`mia_core.sfizz_render`), opening the image's sfizz library at run time; see [sfizz host](sfizz-host.md) |
| Faust host crate | `.studio/engine/crates/mia-faust` (package `mia-faust`, module `mia_faust`), linked against the `faust` stage's libfaust and LLVM; see [Faust host](faust-host.md) |
| Build output | `.studio/engine/target/`, ignored by Git, the image build context and the environment digest |

The top-level module `mia_core` is distinct from the Python source module `tools.mia_core` (Core operation dispatch); only the package-qualified name refers to the latter.

The Python binding sits behind the crate feature `python` (PyO3), which maturin enables. Without that feature the crate has no Python dependency and builds for `wasm32-unknown-unknown`, as the live graph DSP does. Later crates join the same workspace under `crates/`.

`mia-core` is not part of Mia's uv environment definition. `pyproject.toml` and `uv.lock` are unchanged, and uv does not resolve or lock the module. The image installs the wheel into the runtime environment's `site-packages` next to the locked packages.

## Identity primitives

Every content identity in Mia is built from four primitives. `mia-core` implements them byte for byte as Python does, and `tools/identity.py` dispatches to them:

| Primitive | Python oracle | Native (`mia_core`) | Used by |
|---|---|---|---|
| Canonical JSON: `json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=…)` | `identity.py_canonical` | `canonical_json`, `canonical_digest` (`src/canonical.rs`) | `mia_sound.canonical`/`digest` (project revisions, sound, graph, proposal and resource digests), `vocal_takes.canonical`, `stages.digest`, `melody_audition` keys |
| SHA-256 | `hashlib.sha256` | `sha256` (RustCrypto `sha2`, with the CPU's SHA extensions when present) | `identity.sha256` and every digest above |
| PCM identity: SHA-256 of the decoded samples as float32 little-endian interleaved frames | `identity.py_pcm_identity` | `pcm_identity`, `wav_pcm_identity` (`src/pcm.rs`) | `pcm.identity`: stage artifacts, render outputs, takes, audio analysis |
| WAV read/write with libsndfile's conversions | `soundfile` | `wav_read`, `wav_write` (`src/wav.rs`) | `pcm.identity` of `.wav` files, master passage excerpts (`stage_store.excerpt`) |

**Canonical format (owner decision D3 on #76).** The format is Python's, unchanged, so no existing revision hash changes. Floats are written as Python's `repr(float)`: the shortest decimal that reads back as the same double and, among those of that length, the one nearest to it. Rust's own shortest formatting picks a different 17th digit for about 0.1 % of doubles (#75: 22 of 20 000), so the core takes Rust's exact fixed-precision formatting at the shortest length whenever that reads back, and keeps the shortest candidate otherwise. Strings follow `ensure_ascii` (`\uXXXX`, lowercase, surrogate pairs), keys sort by code point.

**The switch.** `MIA_NATIVE_IDENTITY` selects the implementation: `auto` (the default) uses the native core when the image carries it, `on` requires it, and `off` uses Python only. The launcher passes the variable from the host into `mia test` and `./music` commands. Inputs the core does not reproduce exactly raise `mia_core.Unsupported`, and the Python implementation handles them, including its own error messages: dict subclasses and dict keys that are not `str`, objects that need `default`, `str` with lone surrogates, integers beyond 128 bits, non-finite floats when `allow_nan` is false, circular or very deep values, WAV files other than RIFF PCM (8/16/24/32 bit) or float (32/64 bit), unreadable files, FLAC and other containers, and float64 signals written as integer PCM (libsndfile converts those in double precision). Integer PCM is written as python-soundfile writes it, with libsndfile's clipping conversion (scale by 2³¹, saturate, round half to even, keep the top bits). Written float WAVs carry `fmt `, `fact` and `data` chunks without libsndfile's timestamped `PEAK` chunk, so their bytes are deterministic; the decoded PCM is identical either way.

**Gates.** `tests/test_native_identity.py` runs in the container: 0 canonical-JSON mismatches in 1 000 000 differential fuzz cases (seeded; `MIA_IDENTITY_FUZZ_CASES` raises the count), on every power of two and its neighbours, on every JSON document in the checkout (fixtures, the legacy-equivalence goldens, schemas, shared resources) and on synthetic projects; SHA-256 equal to `hashlib`; read samples and PCM identity equal to libsndfile for every WAV encoding listed above in mono, stereo and six channels; written FLOAT, PCM_24 and PCM_16 files decoding to the same samples as libsndfile's. The rest of the suite, including the legacy-equivalence goldens, runs through the dispatch with the default switch.

## Project model, TimeMap and operation validation

`mia-core` validates a project manifest as `composition.read_project` does, and an edited composition as the composition transaction does (`ProjectV2.model_validate`), with the pydantic models in `tools/` as the oracle ([issue #104](https://github.com/ApeDevil/mia/issues/104), roadmap piece S3). The module is `src/project/`:

| Part | Python oracle | Native |
|---|---|---|
| Reading the bytes | `json.loads`: ints stay ints, a repeated key keeps its last value | `json.rs` |
| Fields: types, constraints, defaults, `extra='forbid'`, `allow_inf_nan=False`, pydantic 2's lax and strict coercion | `model.py`, `composition.py`, `musical_time.py`, `audio_tracks.py`, `annotation_model.py`, `performance.py` | `read.rs`, `model.rs`, `time.rs`, `audio.rs`, `annotation.rs`, `performance.rs` |
| Each model's own validator (Pattern extent, Instrument bindings, Macros, meter grouping, musical time coherence, Audio Clip regions, provenance, directive targets and typed values) | the `model_validator`s | the same files |
| Rules between entities: identities, sections, references, automation timelines, placement projection (`project_events`), header agreement of the Tempo and Meter Maps, Audio Clip placement through the TimeMap, Performances, Track context | `Project.relationships`, `ProjectV2.relationships` | `validate.rs` |
| Decimal and Fraction arithmetic: `Decimal(str(x))` with 28 significant digits rounded half-even, `Fraction(repr(x))`, `float(Fraction)` rounded once | `decimal`, `fractions` | `num.rs` |
| TimeMap: seconds, beats, tempo, `frame_decimal_half_up` (Audio Clips), `frame_float_round` (sfizz and vocal placement), constant and piecewise (steps exact, ramps by `log1p`/`expm1` of the host's libm) | `timemap.TimeMap` | `time.rs` |

An accepted document comes with its normalized form, which is `model_dump()`: defaults filled in with their declared Python type (a default `0` stays an int, a validated value becomes a float), fields with `exclude_if` left out. Its canonical JSON, and so its revision digest, is the one Python gives.

**Unsupported.** Some outcomes depend on code that stays in Python: vocal Voices, Tracks, lyrics, ensembles and take selections (their renderers check voice models on the machine), named Productions (the processor registry and automation lanes), chord annotations (the chord grammar of `tools/music_theory`), numbers written as strings (pydantic's number parsing), and the JSON values the core does not hold exactly (`NaN`, `Infinity`, integers beyond 128 bits, lone surrogates, UTF-16/32). The core reports such a document Unsupported after every native check has passed, and Python decides it. A native refusal of a document with deferred parts stands, because every native rule is also a Python rule.

**The switch.** `tools/native_project.py` dispatches behind `MIA_NATIVE_PROJECT`:

- `auto` (the default) and `on`: the native core decides first. When it accepts, pydantic still builds and field-checks the objects that the rest of Mia uses, but skips the cross-entity validator (`relationships`), which is about half of Python's validation time. When it refuses, Python validates again, so a person sees Python's wording. When it reports Unsupported, Python decides. `on` fails without the native core.
- `off`: Python only.
- `check`: Python decides, and the native verdict and normalized document must equal Python's, or the call raises `NativeMismatch`. The test suite runs in this mode unless the variable is set (`tests/conftest.py`), so every project any test validates is cross-checked.

`composition.read_project` and the composition transaction (`composition_ops._transact`) go through it. The launcher passes `MIA_NATIVE_PROJECT` from the host into container commands and tests.

**Gates.** `tests/test_native_project_model.py`: every fixture and synthetic project accepted with the oracle's normalized document and digest, including the 822 KiB reference-size project of the #75 measurement and a schema 2 document that uses every natively validated part; at least 20 000 seeded mutations of such documents (missing, extra, retyped, out-of-range and duplicated fields, reordered timelines; `MIA_PROJECT_FUZZ_CASES` raises the count) with 0 differences in outcome, normalized document or digest; JSON edge cases; the Unsupported parts; the TimeMap's conversions equal to `tools.timemap` on constant and piecewise maps; and the switch.

**Speed.** Measured in the image on the cloud reference (4 vCPU), 842 561-byte (822 KiB) schema 2 project, medians of 80 runs: `json.loads` 4.5 ms and pydantic validation about 34 ms (`model_validate` including the parse 38.5 ms); the native core parses and validates it in 12.7 ms, 15.9 ms with the normalized document and its canonical JSON. Through the switch, a validation takes 33.1 ms with `auto` against 37.6 ms with `off`, because Python still builds the objects the rest of Mia uses. The native model is the basis for a Rust front (S4) that answers without Python. The [service front](service-front.md) (`crates/mia-front`, #114) is a second member of the workspace: a standalone executable that uses the core's JSON reader and SHA-256, built by the engine stage into `/opt/mia/engine/mia-front` and recorded in `build.json` (`service_front`).

## Pinned toolchain and dependencies

- **Rust 1.100.1** (`rust-toolchain.toml`). The container installs `rustc`, `cargo` and `rust-std` for the image architecture's host triple (`x86_64-unknown-linux-gnu` or `aarch64-unknown-linux-gnu`), and `rust-std` for `wasm32-unknown-unknown`, from the official archives on `static.rust-lang.org`. Each archive is checked against the SHA-256 pinned in the [Containerfile](../../container/Containerfile), per architecture for the host toolchain ([install-rust-toolchain](../../container/install-rust-toolchain), [architecture](../../container/architecture)). rustup is not used in the image. For local development, rustup picks the pinned version from `rust-toolchain.toml`.
- **Crates** come from `Cargo.lock`, which records a checksum for every crate. The build uses `--locked`: the image build fails if a manifest needs a lock change, and cargo verifies each downloaded crate against its checksum. Updating the lock is a deliberate change, like `uv.lock`.
- **maturin 1.16.0**, hash-pinned in [engine-build-requirements.txt](../../container/engine-build-requirements.txt) and installed with `--require-hashes`.
- **PyO3 0.30.1** with `abi3-py312`.
- **sha2 0.11.3** (RustCrypto) without default features: SHA-256 only.
- **num-bigint 0.4.8, num-rational 0.4.2, num-integer 0.1.47, num-traits 0.2.19** (and the build-time `autocfg`), with only their `std` features: exact big integers and rationals for the project model.

To change the toolchain, update `rust-toolchain.toml`, the four archive hashes in the Containerfile (published beside each archive as `<archive>.sha256`), and `rust-version` in `engine/Cargo.toml` together.

## Container build

The `engine` stage of the [Containerfile](../../container/Containerfile) builds from the `interpreter` stage (Python 3.12.13 and uv), so a `uv.lock` change does not rebuild it. It runs in parallel with the Python, native-engine and DiffSinger stages. [build-engine](../../container/build-engine):

1. runs `cargo test --workspace --locked --offline --release`, and any failure fails the image build;
2. builds the wheel with maturin (`--locked --offline`);
3. installs the wheel into a target folder that the runtime stage copies over `/opt/mia/venv/lib/python3.12/site-packages`;
4. compiles the crate without the `python` feature for `wasm32-unknown-unknown` (`cargo build --release --locked --offline`) and keeps it as `/opt/mia/engine/live-graph.wasm`;
5. collects licence notices (see below);
6. writes `/opt/mia/engine/build.json`: rustc, cargo and maturin versions, the `Cargo.lock` SHA-256, a SHA-256 over the crate sources, the `cargo test` counts and the checksums of the wheel and the WASM module.

The runtime image gets only the installed module, the WASM module, the build record and the notices. It has **no** `rustc`, `cargo`, rustup or maturin, and `tests/test_rust_core.py` checks that.

The crate sources are part of the image's dependency definition. `.containerignore` admits `engine/` (except `engine/target/`), and the [environment digest](../../container/environment-digest) covers the same files. A change to the Rust sources therefore changes the digest, and `mia start` asks for `mia build`, exactly as for a `uv.lock` change. Python source edits still never change the digest.

## Tests

- `cargo test` runs in the engine stage of every image build, so it runs whenever `mia build` or hosted CI builds an image for changed crate sources.
- `mia test` and the hosted `cpu` check run `tests/test_rust_core.py` in the container. It checks that `import mia_core` works and reports the crate version, and that the image's build record shows a passing `cargo test` for **this checkout's exact** `Cargo.lock` and crate sources, built with the pinned toolchain. It also checks the licence notices and the runtime identity, and that the runtime carries no toolchain. The CI's native-engines gate requires this file, and the tests do not skip in the container.
- Rust unit tests cover the crate without the `python` feature, including the live graph DSP and the measured bounds of its transcendentals (`cargo test -- --nocapture` prints them). The binding itself is checked from Python. `tests/test_rust_core.py` also checks that the image's `live-graph.wasm` matches its build record and imports nothing.

`/opt/mia/identity.json` records the core under `rust_core`: version, extension checksum, rustc, `Cargo.lock` and source digests, and the WASM module's checksum. It stays outside `engines`, so render manifests and stage identities are unchanged.

## Licences

`mia-core` is GPL-3.0-or-later, like Mia's other software. The extension statically links the Rust standard library (MIT OR Apache-2.0) and PyO3 with its runtime dependencies (MIT OR Apache-2.0 and similar permissive terms, as recorded per crate). At build time `build-engine` copies the licence and copyright files into the image at `/opt/mia/engine/notices`:

- `rust-std/`: the standard library's copyright file (`COPYRIGHT-library.html`) and the licence texts it refers to, from the pinned toolchain;
- `crates/<name>-<version>/`: the `LICENSE*`, `COPYING*`, `NOTICE*` and `COPYRIGHT*` files of every third-party crate in `Cargo.lock`, including build-time-only crates.

The build fails if a locked crate ships no licence file. `build.json` lists each crate with its declared SPDX expression. The wheel also carries maturin's CycloneDX SBOM in its `dist-info`. See [licensing](../governance/licensing.md).

## Fallback

Where no container runtime exists, [fallback-setup.sh](../../container/fallback-setup.sh) builds the same wheel with the pinned maturin. It needs the Rust toolchain from `rust-toolchain.toml` on the host, runs `cargo test` first, and installs the module into the fallback environment. It also builds the WASM module into `.cache/engine/live-graph.wasm`, which the server serves outside the container (`MIA_ENGINE_DIR` overrides the folder). `tests/test_rust_core.py` checks only the canonical container and skips elsewhere.

## Not yet covered

The archives and pins are architecture-neutral since X1 ([container](container.md#architectures)), and the WASM module itself is architecture-neutral; hosted CI builds amd64 only. The offline graph path still renders through Faust, now through Mia's own libfaust host (see [Faust host](faust-host.md)); the live DSP shares the crate, not yet the code path. sfizz renders through the core's sfizz host (R4, [sfizz host](sfizz-host.md)); Surge XT and pedalboard stay behind Python.

## Live graph DSP (WebAssembly)

The Keyboard plays native Graph Instruments through an AudioWorklet ([live graph synthesis](keyboard-controller.md#live-graph-synthesis)). Until #92 the per-sample arithmetic of every operation was written a second time in JavaScript. It now exists once, in `crates/mia-core/src/live_graph`, and the page runs it compiled to WebAssembly ([issue #92](https://github.com/ApeDevil/mia/issues/92), roadmap piece L2).

- **Interface.** The module imports nothing and exports plain functions over its own memory (`wasm.rs`): allocate a program buffer, create a voice from an encoded program, render up to 128 frames into the voice's output buffers, free the voice. The page (`live-graph-dsp.js`) keeps what is not DSP: validating programs against its operation table, values and macros, playable keys, the voice life, and `encode`, the flat numeric form the Rust side reads and validates again. At load the page compares the module's version, block size, node limit and operation table with its own and refuses a mismatch.
- **Delivery.** `tools/mia_http.py` serves the image's module at `/live-graph.wasm`. The page fetches and compiles it once (`liveGraphDsp`) and passes the compiled `WebAssembly.Module` with each note; the worklet instantiates it once per audio context, and every voice of that context lives in that one instance. The server's Content-Security-Policy gains `script-src 'self' 'wasm-unsafe-eval'`, which allows compiling WebAssembly and no JavaScript `eval`.
- **Arithmetic.** Each operation is the same per-sample arithmetic as before (the Faust helpers of `tools/native_primitives.py`, 32-bit phase accumulation, the same coefficient caching), in 64-bit floating point. WebAssembly has no hardware `sin`, `tan`, `pow` or `tanh`, and the standard library's software versions differ between targets, so `math.rs` computes them as polynomials over `+ − × ÷`, `floor` and exact power-of-two scaling. Native `cargo test` and the WASM module therefore compute bit-identical samples.
- **Error bound.** Measured by `cargo test` against the host's `libm` over dense sweeps (millions of points): `sin`/`cos` of a phase in turns ≤ 5.6e-16 absolute (bound 1e-15), `tan(πu)` for the filters ≤ 5.4e-15 relative (bound 1e-14), `2^x` ≤ 2.2e-16 relative (bound 5e-16), `10^x` ≤ 8.5e-15 relative (bound 1e-14), `tanh` ≤ 3.3e-16 absolute (bound 5e-16). End to end the module stays within 297 to 311 dB below the signal of the JavaScript interpreter it replaces (`tests/browser/verify-live-graph-cache.mjs`), far inside the −60 dB Faust fidelity gate.

Checks outside the server find the module through `MIA_LIVE_GRAPH_WASM`, by default this checkout's `cargo build --release --target wasm32-unknown-unknown -p mia-core --lib` in `.studio/engine` (`tests/browser/live-graph-wasm.mjs`).
