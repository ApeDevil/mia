# SPDX-License-Identifier: GPL-3.0-or-later
"""Tracked-material audit: the application repository holds software, fixtures and Factory resources only.

Creative work (projects, accepted masters, the artist's own Shared resources, recordings, renders, sessions,
machine state) belongs in the artist workspace, never in the software repository. This audit reads the Git
index (`git ls-files`, so it covers tracked additions whatever the ignore rules say) and refuses anything
outside the allowlist below. Its report names categories and counts only, never file names or content, so it is
safe in hosted CI logs; `--show-paths` lists the offending paths for a local operator.

Standard library only: the host launcher runs it before `mia test`, outside the container, where Git is.
"""
import argparse
import re
from collections import Counter
import subprocess
import sys
from pathlib import Path

APP = Path(__file__).resolve().parents[2]

# Factory (bundled) shared resources that ship with the application. Everything else under Shared/ is the
# artist's own and stays in the workspace.
FACTORY = ("Shared/assets.json", "Shared/Instruments/", "Shared/Knowledge/", "Shared/Primitives/palette.json",
           "Shared/Synthesis/", "Shared/Sounds/reference.json", "Shared/Sounds/graph-reference.json",
           "Shared/Sounds/graph-measurements.json")
PLACEHOLDERS = ("Projects/.gitkeep", "Masters/.gitkeep")
ROOT_FILES = (".gitattributes", ".gitignore", "AGENTS.md", "CHANGELOG.md", "CLAUDE.md", "LICENSE", "README.md",
              "music")
ROOT_FOLDERS = (".claude/", ".github/", ".studio/")
# Machine state, caches and private reports never belong in the source, even inside .studio.
STUDIO_PRIVATE = (".studio/state/", ".studio/.cache/", ".studio/.local/", ".studio/.venv/", ".studio/.python/",
                  ".studio/reports/")
# Recorded or rendered audio and native sessions: only synthetic test fixtures may carry them.
MEDIA = (".wav", ".flac", ".mp3", ".ogg", ".oga", ".opus", ".aif", ".aiff", ".m4a", ".mid", ".midi", ".ardour")
FIXTURES = ".studio/tests/fixtures/"
# A keyboard's own saved configuration (Vial keymaps) and keyboard layout descriptors marked private (#50) describe
# the artist's hardware and personal key assignments; they stay in the browser or the workspace.
KEYBOARD_PRIVATE = (".vil",)


def category(path):
    """None for allowed software material, else the category of creative or machine material."""
    if path in PLACEHOLDERS or path in ROOT_FILES:
        return None
    if path.startswith("Projects/"):
        return "project material"
    if path.startswith("Masters/"):
        return "accepted masters"
    if path.startswith("Shared/"):
        return None if path.startswith(FACTORY) else "workspace Shared resources"
    if path.startswith(STUDIO_PRIVATE):
        return "machine state or private reports"
    if not path.startswith(ROOT_FOLDERS):
        return "unexpected top-level material"
    if path.lower().endswith(MEDIA) and not path.startswith(FIXTURES):
        return "audio, MIDI or session files outside test fixtures"
    if path.lower().endswith(KEYBOARD_PRIVATE):
        return "private keyboard configuration"
    return None


def private_layout(path, root=APP):
    """True for a tracked JSON keyboard layout descriptor that marks itself private (derived from private sources)."""
    if not path.lower().endswith(".json"):
        return False
    try:
        text = (root / path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    return "mia-keyboard-layout/1" in text and re.search(r'"private"\s*:\s*true', text) is not None


def tracked(root=APP):
    result = subprocess.run(["git", "-C", str(root), "ls-files", "-z"], capture_output=True, check=True)
    return [name for name in result.stdout.decode("utf-8", "surrogateescape").split("\0") if name]


def audit(files, root=APP):
    """{category: [paths]} of disallowed tracked files."""
    found = {}
    for name in files:
        kind = category(name) or ("private keyboard configuration" if private_layout(name, root) else None)
        if kind:
            found.setdefault(kind, []).append(name)
    return found


def summary(found):
    lines = []
    for kind, names in sorted(found.items()):
        folders = Counter(name.split("/")[1] for name in names if kind == "project material" and "/" in name)
        extra = f" in {len(folders)} project folder(s)" if folders else ""
        lines.append(f"{kind}: {len(names)} tracked file(s){extra}")
    return lines


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--root", type=Path, default=APP)
    parser.add_argument("--show-paths", action="store_true", help="list offending paths (local use only)")
    options = parser.parse_args(argv)
    if not (options.root / ".git").exists():
        print("Source audit skipped: not a Git checkout.")
        return 0
    found = audit(tracked(options.root), options.root)
    if not found:
        print("Source audit: only software, fixtures and Factory resources are tracked.")
        return 0
    print("Source audit FAILED: creative or machine material is tracked in the application repository.",
          file=sys.stderr)
    for line in summary(found):
        print("  " + line, file=sys.stderr)
    if options.show_paths:
        for names in found.values():
            for name in names:
                print("  " + name, file=sys.stderr)
    else:
        print("  Paths are not printed here; run python3 .studio/tools/source_audit.py --show-paths locally.",
              file=sys.stderr)
    print("  Move the material into the artist workspace and remove it from the index (git rm --cached), "
          "after keeping a verified copy. See .studio/docs/architecture/workspace.md.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
