# Rust core

Mia is migrating parts of its engine to Rust in measured steps, with Python kept as the oracle for each step ([roadmap, issue #76](https://github.com/ApeDevil/mia/issues/76#issuecomment-7649583563)). This page describes the build plumbing that every later step uses. The first slice added the crate and its build, and changed no behaviour: nothing in Mia calls the crate yet.

## Location and naming

| What | Where |
|---|---|
| Cargo workspace | `.studio/engine/` (`Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`) |
| The core crate | `.studio/engine/crates/mia-core` (package `mia-core`, library `mia_core`) |
| Python module | `mia_core`, a CPython **abi3** extension (Python ≥ 3.12), built as the wheel `mia_core-<version>-cp312-abi3-*.whl` |
| Wheel metadata | `.studio/engine/crates/mia-core/pyproject.toml` (maturin backend; read only by the image build) |
| Build output | `.studio/engine/target/`, ignored by Git, the image build context and the environment digest |

The top-level module `mia_core` is distinct from the Python source module `tools.mia_core` (Core operation dispatch); only the package-qualified name refers to the latter.

The Python binding sits behind the crate feature `python` (PyO3), which maturin enables. Without that feature the crate has no Python dependency, so the same code can later build for other targets, such as WebAssembly for the live worklet. Later crates join the same workspace under `crates/`.

`mia-core` is not part of Mia's uv environment definition. `pyproject.toml` and `uv.lock` are unchanged, and uv does not resolve or lock the module. The image installs the wheel into the runtime environment's `site-packages` next to the locked packages.

## Pinned toolchain and dependencies

- **Rust 1.100.1** (`rust-toolchain.toml`). The container installs `rustc`, `cargo` and `rust-std` for the image architecture's host triple (`x86_64-unknown-linux-gnu` or `aarch64-unknown-linux-gnu`) from the official archives on `static.rust-lang.org`. Each archive is checked against the SHA-256 pinned per architecture in the [Containerfile](../../container/Containerfile) ([install-rust-toolchain](../../container/install-rust-toolchain), [architecture](../../container/architecture)). rustup is not used in the image. For local development, rustup picks the pinned version from `rust-toolchain.toml`.
- **Crates** come from `Cargo.lock`, which records a checksum for every crate. The build uses `--locked`: the image build fails if a manifest needs a lock change, and cargo verifies each downloaded crate against its checksum. Updating the lock is a deliberate change, like `uv.lock`.
- **maturin 1.16.0**, hash-pinned in [engine-build-requirements.txt](../../container/engine-build-requirements.txt) and installed with `--require-hashes`.
- **PyO3 0.30.1** with `abi3-py312`.

To change the toolchain, update `rust-toolchain.toml`, the three archive hashes in the Containerfile (published beside each archive as `<archive>.sha256`), and `rust-version` in `engine/Cargo.toml` together.

## Container build

The `engine` stage of the [Containerfile](../../container/Containerfile) builds from the `interpreter` stage (Python 3.12.13 and uv), so a `uv.lock` change does not rebuild it. It runs in parallel with the Python, native-engine and DiffSinger stages. [build-engine](../../container/build-engine):

1. runs `cargo test --workspace --locked --offline --release`, and any failure fails the image build;
2. builds the wheel with maturin (`--locked --offline`);
3. installs the wheel into a target folder that the runtime stage copies over `/opt/mia/venv/lib/python3.12/site-packages`;
4. collects licence notices (see below);
5. writes `/opt/mia/engine/build.json`: rustc, cargo and maturin versions, the `Cargo.lock` SHA-256, a SHA-256 over the crate sources, the `cargo test` counts and the wheel's checksum.

The runtime image gets only the installed module, the build record and the notices. It has **no** `rustc`, `cargo`, rustup or maturin, and `tests/test_rust_core.py` checks that.

The crate sources are part of the image's dependency definition. `.containerignore` admits `engine/` (except `engine/target/`), and the [environment digest](../../container/environment-digest) covers the same files. A change to the Rust sources therefore changes the digest, and `mia start` asks for `mia build`, exactly as for a `uv.lock` change. Python source edits still never change the digest.

## Tests

- `cargo test` runs in the engine stage of every image build, so it runs whenever `mia build` or hosted CI builds an image for changed crate sources.
- `mia test` and the hosted `cpu` check run `tests/test_rust_core.py` in the container. It checks that `import mia_core` works and reports the crate version, and that the image's build record shows a passing `cargo test` for **this checkout's exact** `Cargo.lock` and crate sources, built with the pinned toolchain. It also checks the licence notices and the runtime identity, and that the runtime carries no toolchain. The CI's native-engines gate requires this file, and the tests do not skip in the container.
- Rust unit tests cover the crate without the `python` feature. The binding itself is checked from Python.

`/opt/mia/identity.json` records the core under `rust_core`: version, extension checksum, rustc, `Cargo.lock` and source digests. It stays outside `engines`, so render manifests and stage identities are unchanged.

## Licences

`mia-core` is GPL-3.0-or-later, like Mia's other software. The extension statically links the Rust standard library (MIT OR Apache-2.0) and PyO3 with its runtime dependencies (MIT OR Apache-2.0 and similar permissive terms, as recorded per crate). At build time `build-engine` copies the licence and copyright files into the image at `/opt/mia/engine/notices`:

- `rust-std/`: the standard library's copyright file (`COPYRIGHT-library.html`) and the licence texts it refers to, from the pinned toolchain;
- `crates/<name>-<version>/`: the `LICENSE*`, `COPYING*`, `NOTICE*` and `COPYRIGHT*` files of every third-party crate in `Cargo.lock`, including build-time-only crates.

The build fails if a locked crate ships no licence file. `build.json` lists each crate with its declared SPDX expression. The wheel also carries maturin's CycloneDX SBOM in its `dist-info`. See [licensing](../governance/licensing.md).

## Fallback

Where no container runtime exists, [fallback-setup.sh](../../container/fallback-setup.sh) builds the same wheel with the pinned maturin. It needs the Rust toolchain from `rust-toolchain.toml` on the host, runs `cargo test` first, and installs the module into the fallback environment. `tests/test_rust_core.py` checks only the canonical container and skips elsewhere.

## Not yet covered

The archives and pins are architecture-neutral since X1 ([container](container.md#architectures)); hosted CI builds amd64 only. Byte-exact identity primitives (R2) are the first behaviour to move into the crate.
