#!/usr/bin/env bash
# Local simulation only; not proof of an actual hosted cloud run.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/../.."
export OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=2
unset DISPLAY WAYLAND_DISPLAY JACK_DEFAULT_SERVER PULSE_SERVER
.venv/bin/python -m pytest -q
../music sound render amber-chord --parameters '{"cutoff":900}'
if [[ $# -gt 0 ]]; then ../music reproduce "$1"; fi
