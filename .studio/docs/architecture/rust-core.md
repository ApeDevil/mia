# Rust core

Mia is migrating parts of its engine to Rust in measured steps, with Python kept as the oracle for each step ([roadmap, issue #76](https://github.com/ApeDevil/mia/issues/76#issuecomment-7649583563)). This page describes the build plumbing that every later step uses, and what has moved so far. The first slice (#82) added the crate and its build. The live Keyboard's graph DSP (#92) is the first behaviour in the crate: it runs in the page as WebAssembly (see [Live graph DSP](#live-graph-dsp-webassembly)).

## Location and naming

| What | Where |
|---|---|
| Cargo workspace | `.studio/engine/` (`Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`) |
| The core crate | `.studio/engine/crates/mia-core` (package `mia-core`, library `mia_core`) |
| Python module | `mia_core`, a CPython **abi3** extension (Python ≥ 3.12), built as the wheel `mia_core-<version>-cp312-abi3-*.whl` |
| Wheel metadata | `.studio/engine/crates/mia-core/pyproject.toml` (maturin backend; read only by the image build) |
| Live graph DSP | `.studio/engine/crates/mia-core/src/live_graph` (`mod.rs` voices, `math.rs` transcendentals, `wasm.rs` interface), compiled to `/opt/mia/engine/live-graph.wasm` |
| Build output | `.studio/engine/target/`, ignored by Git, the image build context and the environment digest |

The top-level module `mia_core` is distinct from the Python source module `tools.mia_core` (Core operation dispatch); only the package-qualified name refers to the latter.

The Python binding sits behind the crate feature `python` (PyO3), which maturin enables. Without that feature the crate has no Python dependency and builds for `wasm32-unknown-unknown`, as the live graph DSP does. Later crates join the same workspace under `crates/`.

`mia-core` is not part of Mia's uv environment definition. `pyproject.toml` and `uv.lock` are unchanged, and uv does not resolve or lock the module. The image installs the wheel into the runtime environment's `site-packages` next to the locked packages.

## Pinned toolchain and dependencies

- **Rust 1.100.1** (`rust-toolchain.toml`). The container installs `rustc`, `cargo` and `rust-std` for the image architecture's host triple (`x86_64-unknown-linux-gnu` or `aarch64-unknown-linux-gnu`), and `rust-std` for `wasm32-unknown-unknown`, from the official archives on `static.rust-lang.org`. Each archive is checked against the SHA-256 pinned in the [Containerfile](../../container/Containerfile), per architecture for the host toolchain ([install-rust-toolchain](../../container/install-rust-toolchain), [architecture](../../container/architecture)). rustup is not used in the image. For local development, rustup picks the pinned version from `rust-toolchain.toml`.
- **Crates** come from `Cargo.lock`, which records a checksum for every crate. The build uses `--locked`: the image build fails if a manifest needs a lock change, and cargo verifies each downloaded crate against its checksum. Updating the lock is a deliberate change, like `uv.lock`.
- **maturin 1.16.0**, hash-pinned in [engine-build-requirements.txt](../../container/engine-build-requirements.txt) and installed with `--require-hashes`.
- **PyO3 0.30.1** with `abi3-py312`.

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

The archives and pins are architecture-neutral since X1 ([container](container.md#architectures)), and the WASM module itself is architecture-neutral; hosted CI builds amd64 only. Byte-exact identity primitives (R2) move into the crate next. The offline graph path still renders through Faust; the live DSP shares the crate, not yet the code path.

## Live graph DSP (WebAssembly)

The Keyboard plays native Graph Instruments through an AudioWorklet ([live graph synthesis](keyboard-controller.md#live-graph-synthesis)). Until #92 the per-sample arithmetic of every operation was written a second time in JavaScript. It now exists once, in `crates/mia-core/src/live_graph`, and the page runs it compiled to WebAssembly ([issue #92](https://github.com/ApeDevil/mia/issues/92), roadmap piece L2).

- **Interface.** The module imports nothing and exports plain functions over its own memory (`wasm.rs`): allocate a program buffer, create a voice from an encoded program, render up to 128 frames into the voice's output buffers, free the voice. The page (`live-graph-dsp.js`) keeps what is not DSP: validating programs against its operation table, values and macros, playable keys, the voice life, and `encode`, the flat numeric form the Rust side reads and validates again. At load the page compares the module's version, block size, node limit and operation table with its own and refuses a mismatch.
- **Delivery.** `tools/mia_http.py` serves the image's module at `/live-graph.wasm`. The page fetches and compiles it once (`liveGraphDsp`) and passes the compiled `WebAssembly.Module` with each note; the worklet instantiates it once per audio context, and every voice of that context lives in that one instance. The server's Content-Security-Policy gains `script-src 'self' 'wasm-unsafe-eval'`, which allows compiling WebAssembly and no JavaScript `eval`.
- **Arithmetic.** Each operation is the same per-sample arithmetic as before (the Faust helpers of `tools/native_primitives.py`, 32-bit phase accumulation, the same coefficient caching), in 64-bit floating point. WebAssembly has no hardware `sin`, `tan`, `pow` or `tanh`, and the standard library's software versions differ between targets, so `math.rs` computes them as polynomials over `+ − × ÷`, `floor` and exact power-of-two scaling. Native `cargo test` and the WASM module therefore compute bit-identical samples.
- **Error bound.** Measured by `cargo test` against the host's `libm` over dense sweeps (millions of points): `sin`/`cos` of a phase in turns ≤ 5.6e-16 absolute (bound 1e-15), `tan(πu)` for the filters ≤ 5.4e-15 relative (bound 1e-14), `2^x` ≤ 2.2e-16 relative (bound 5e-16), `10^x` ≤ 8.5e-15 relative (bound 1e-14), `tanh` ≤ 3.3e-16 absolute (bound 5e-16). End to end the module stays within 297 to 311 dB below the signal of the JavaScript interpreter it replaces (`tests/browser/verify-live-graph-cache.mjs`), far inside the −60 dB Faust fidelity gate.

Checks outside the server find the module through `MIA_LIVE_GRAPH_WASM`, by default this checkout's `cargo build --release --target wasm32-unknown-unknown -p mia-core --lib` in `.studio/engine` (`tests/browser/live-graph-wasm.mjs`).
