#!/usr/bin/env bash
# FALLBACK ONLY: provision Mia without a container, for an environment that cannot run Podman (for example a
# restricted cloud sandbox). It derives everything from the canonical definition: uv.lock, the pinned archives
# in environment/upstream-lock.json and the sfizz build script used by the image. System packages are not
# installed here; their pinned versions are listed in container/system-packages.txt.
# Run Mia afterwards with MIA_EXECUTION=fallback ./music ... ; it reports itself as `fallback`, never as the
# canonical runtime. Requires uv, a C/C++ toolchain, CMake and Ninja, the Rust toolchain pinned in
# engine/rust-toolchain.toml (rustup honours it) with its wasm32-unknown-unknown target, and network access.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
export UV_CACHE_DIR="$PWD/.cache/uv" UV_PYTHON_INSTALL_DIR="$PWD/.python"
uv python install 3.12.13
uv sync --frozen --python 3.12.13
.venv/bin/python -I tools/fetch_locked.py
bash environment/build-sfizz.sh
# Mia's Rust core, as the engine stage builds it (hash-pinned maturin, locked crates, cargo test first).
uv venv -q --python 3.12.13 .cache/maturin
uv pip install -q --python .cache/maturin/bin/python --require-hashes --no-deps -r container/engine-build-requirements.txt
# mia-faust (#103) links the faust stage's libfaust and LLVM 15, so the fallback tests mia-core and mia-front only and renders
# Faust through DawDreamer (MIA_NATIVE_FAUST=auto).
(cd engine && cargo test -p mia-core -p mia-front --locked --release)
.cache/maturin/bin/maturin build --release --locked --manifest-path engine/crates/mia-core/Cargo.toml --out .cache/engine-wheels
uv pip install --python .venv/bin/python --no-deps --reinstall .cache/engine-wheels/mia_core-*.whl
# The live graph DSP for the page (tools/mia_http.py serves .cache/engine/live-graph.wasm in a fallback).
(cd engine && rustup target add wasm32-unknown-unknown && cargo build --release --locked --target wasm32-unknown-unknown -p mia-core --lib)
mkdir -p .cache/engine && cp engine/target/wasm32-unknown-unknown/release/mia_core.wasm .cache/engine/live-graph.wasm
echo "Fallback environment ready in $PWD/.venv. System packages (Ardour, FFmpeg, eSpeak NG) are as listed in"
echo "container/system-packages.txt and are not installed by this script."
