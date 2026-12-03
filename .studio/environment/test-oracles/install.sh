#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Install pinned test-only oracles beside, not into, the frozen Mia environment.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
studio="$(cd "$here/../.." && pwd)"
# .local may be shared with another installation through a link; then install into this checkout's ignored cache.
target="${MIA_ORACLE_TARGET:-$studio/.local/test-oracles}"
if [ -z "${MIA_ORACLE_TARGET:-}" ] && [ -L "$studio/.local" ]; then
  target="$studio/.cache/test-oracles"
fi
uv pip install --python "$studio/.venv/bin/python" --target "$target" --no-deps --require-hashes -r "$here/requirements.txt"
echo "Run oracle tests with: PYTHONPATH=$target .venv/bin/python -m pytest -q tests/test_oracles.py"
