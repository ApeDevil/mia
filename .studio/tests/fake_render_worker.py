# SPDX-License-Identifier: GPL-3.0-or-later
"""A stand-in render worker for the job queue checks (#83): it takes the render lock and marks itself started
exactly as tools.mia_core.worker does, then holds the lock until DIR/JOB/release exists, writes a result and exits.

usage: python tests/fake_render_worker.py JOB_ROOT JOB"""
import fcntl
import json
import sys
import time
from pathlib import Path

root, job = Path(sys.argv[1]), sys.argv[2]
folder = root / job
with (root / ".render.lock").open("a") as render:
    fcntl.flock(render, fcntl.LOCK_EX)
    with open(root / ".admission", "a+b") as admission:
        fcntl.flock(admission, fcntl.LOCK_EX)
        if (folder / "result.json").exists():
            sys.exit(0)
        (folder / "started.json").write_text(json.dumps({"started": time.time()}))
    deadline = time.monotonic() + 60
    while not (folder / "release").exists() and time.monotonic() < deadline:
        time.sleep(0.02)
    # Atomically, as the real worker does: a status read must never see a half-written result.
    (folder / "result.json.part").write_text(json.dumps({"state": "passed"}))
    (folder / "result.json.part").replace(folder / "result.json")
