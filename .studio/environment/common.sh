#!/usr/bin/env bash
# CPU dependencies; requires uv and network on first run, no GUI/audio/GPU/Docker.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
export UV_CACHE_DIR="$PWD/.cache/uv" UV_PYTHON_INSTALL_DIR="$PWD/.python"
uv python install 3.12.13
uv sync --frozen
mkdir -p ../Projects ../Shared ../Masters
