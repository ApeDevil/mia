# SPDX-License-Identifier: GPL-3.0-or-later
"""Install the synthetic MI-SYNTH fixture into the configured workspace's Projects folder for a review session.

Use a disposable workspace (MIA_WORKSPACE). The project is original synthetic material (tests/mi_support.py):
    cd .studio && mia shell /opt/mia/venv/bin/python tests/browser/install_mi_synth.py
    cd .. && ./music render MI-SYNTH && MIA_PORT=8791 mia start
Refuses to overwrite an existing project."""
import json
import shutil
import sys
from pathlib import Path

studio = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(studio), str(studio / "tests")]

import mi_support  # noqa: E402
from tools.composition import ProjectV2  # noqa: E402
from tools.composition_ops import anchor  # noqa: E402
from tools.paths import projects_root  # noqa: E402

folder = projects_root() / mi_support.PROJECT
if folder.exists():
    sys.exit(f"{folder} exists; use a fresh disposable workspace")
(folder / "Composition").mkdir(parents=True)
shutil.copytree(studio / "tests/fixtures/procedural-reference/Assets", folder / "Assets")
project = ProjectV2.model_validate(mi_support.manifest()).model_dump()
project["journal"]["anchor"] = anchor(project)
(folder / "Composition/project.json").write_text(json.dumps(project, indent=2) + "\n")
print(folder)
