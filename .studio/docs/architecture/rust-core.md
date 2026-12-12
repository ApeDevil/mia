# Rust core

Mia is migrating parts of its engine to Rust in measured steps, with Python kept as the oracle for each step ([roadmap, issue #76](https://github.com/ApeDevil/mia/issues/76#issuecomment-7649583563)). This page describes the build plumbing that every later step uses and the identity primitives that Mia now runs natively. The first slice (#82) added the crate and its build. The second (#85) moved Mia's byte-exact identity primitives into it.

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

## Pinned toolchain and dependencies

- **Rust 1.100.1** (`rust-toolchain.toml`). The container installs `rustc`, `cargo` and `rust-std` for `x86_64-unknown-linux-gnu` from the official archives on `static.rust-lang.org`. Each archive is checked against the SHA-256 pinned in the [Containerfile](../../container/Containerfile) ([install-rust-toolchain](../../container/install-rust-toolchain)). rustup is not used in the image. For local development, rustup picks the pinned version from `rust-toolchain.toml`.
- **Crates** come from `Cargo.lock`, which records a checksum for every crate. The build uses `--locked`: the image build fails if a manifest needs a lock change, and cargo verifies each downloaded crate against its checksum. Updating the lock is a deliberate change, like `uv.lock`.
- **maturin 1.16.0**, hash-pinned in [engine-build-requirements.txt](../../container/engine-build-requirements.txt) and installed with `--require-hashes`.
- **PyO3 0.30.1** with `abi3-py312`.
- **sha2 0.11.3** (RustCrypto) without default features: SHA-256 only.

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

x86_64 only. Architecture-neutral archives and pins come in a later piece (X1). Byte-exact identity primitives (R2) are the first behaviour to move into the crate.
