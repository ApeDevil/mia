# SPDX-License-Identifier: GPL-3.0-or-later
"""A loopback Mia server in its own process for the daemon-first command line and worker checks (#94). The workspace
and state come from MIA_WORKSPACE and MIA_STATE_ROOT, as for a real server.

usage: python tests/daemon_server.py PORT [--no-workers]"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools import mia_http  # noqa: E402

with mia_http.make_server(int(sys.argv[1]), workers="--no-workers" not in sys.argv) as server:
    print("ready", flush=True)
    server.serve_forever()
