#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/../.."
bash environment/common.sh
# This needs a C/C++ toolchain and CMake/Ninja supplied by the host or its package manager.
.venv/bin/python -m tools.fetch_locked
bash environment/build-sfizz.sh
.venv/bin/python -m tools.restore_samples
../music environment check
