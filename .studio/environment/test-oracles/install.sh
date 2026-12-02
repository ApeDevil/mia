#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Install pinned test-only oracles beside, not into, the frozen Mia environment.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
studio="$(cd "$here/../.." && pwd)"
target="$studio/.local/test-oracles"
uv pip install --python "$studio/.venv/bin/python" --target "$target" --no-deps --require-hashes -r "$here/requirements.txt"
echo "Run oracle tests with: PYTHONPATH=$target .venv/bin/python -m pytest -q tests/test_oracles.py"
