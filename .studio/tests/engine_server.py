# SPDX-License-Identifier: GPL-3.0-or-later
"""A loopback Mia server in its own process for the engine owner checks (#79): previews are cached in DIR.

usage: python tests/engine_server.py PORT DIR [--in-place]
--in-place runs engine calls on each request thread, as before #79 (to measure the old hang; never in tests)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools import engine_executor, mia_http, mia_sound as sound  # noqa: E402

port, cache = int(sys.argv[1]), Path(sys.argv[2])
sound.cache_location = lambda key: cache / key
if "--in-place" in sys.argv:
    engine_executor.EXECUTOR.inline = lambda: True
with mia_http.make_server(port) as server:
    print("ready", flush=True)
    server.serve_forever()
