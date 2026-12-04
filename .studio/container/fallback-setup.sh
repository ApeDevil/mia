#!/usr/bin/env bash
# FALLBACK ONLY: provision Mia without a container, for an environment that cannot run Podman (for example a
# restricted cloud sandbox). It derives everything from the canonical definition: uv.lock, the pinned archives
# in environment/upstream-lock.json and the sfizz build script used by the image. System packages are not
# installed here; their pinned versions are listed in container/system-packages.txt.
# Run Mia afterwards with MIA_EXECUTION=fallback ./music ... ; it reports itself as `fallback`, never as the
# canonical runtime. Requires uv, a C/C++ toolchain, CMake and Ninja, and network access.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
export UV_CACHE_DIR="$PWD/.cache/uv" UV_PYTHON_INSTALL_DIR="$PWD/.python"
uv python install 3.12.13
uv sync --frozen --python 3.12.13
.venv/bin/python -I tools/fetch_locked.py
bash environment/build-sfizz.sh
echo "Fallback environment ready in $PWD/.venv. System packages (Ardour, FFmpeg, eSpeak NG) are as listed in"
echo "container/system-packages.txt and are not installed by this script."
