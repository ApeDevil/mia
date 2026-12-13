# SPDX-License-Identifier: GPL-3.0-or-later
"""Which source and which execution environment are running: for diagnostics, the UI and render manifests.

Mia runs inside its canonical container (container/Containerfile). The image holds software only and records
what it contains in /opt/mia/identity.json; the source is the mounted workspace. The host launcher passes the
source's Git identity (MIA_SOURCE_*) because the container does not mount the private Git history.

These identities are evidence. Stage and render reuse decisions keep measuring their actual dependencies
(tools.stages.runtime, the sfizz library and Faust files by content), so an image label alone never
invalidates or validates a cached artifact."""
import json
import os
import subprocess
from functools import lru_cache
from pathlib import Path

from . import paths, source_record

IMAGE_IDENTITY = Path("/opt/mia/identity.json")


def execution():
    """`container` (canonical), `fallback` (a host environment derived from the container definition, where
    containers cannot run) or `host` (an unmanaged native installation, retired by the container migration)."""
    if os.environ.get("MIA_CONTAINER") == "1":
        return "container"
    if os.environ.get("MIA_EXECUTION") == "fallback":
        return "fallback"
    return "host"


def source_revision():
    """Full commit and whether tracked files differ, for render manifests: ('uncommitted', False) when unknown."""
    if os.environ.get("MIA_SOURCE_COMMIT"):
        return os.environ["MIA_SOURCE_COMMIT"], os.environ.get("MIA_SOURCE_MODIFIED") == "1"
    recorded = source_record.identity(paths.APP)
    if recorded:
        return recorded["commit"], recorded["modified"]
    try:
        revision = subprocess.run(["git", "rev-parse", "HEAD"], cwd=paths.APP, capture_output=True, text=True).stdout.strip()
        dirty = bool(subprocess.run(["git", "status", "--porcelain", "--untracked-files=no", "--", ".studio", "music"], cwd=paths.APP, capture_output=True, text=True).stdout)
    except OSError:
        return "uncommitted", False
    return revision or "uncommitted", dirty


def source_identity():
    """The running source as a developer sees it (branch and commit, modified tracked files), not a release
    number; None when neither the launcher nor Git can tell."""
    if os.environ.get("MIA_SOURCE_COMMIT"):
        return {"commit": os.environ["MIA_SOURCE_COMMIT"][:10], "branch": os.environ.get("MIA_SOURCE_BRANCH") or None,
                "modified": os.environ.get("MIA_SOURCE_MODIFIED") == "1",
                "installed": os.environ.get("MIA_SOURCE_KIND") or "git"}
    recorded = source_record.identity(paths.APP)
    if recorded:
        return {**recorded, "commit": recorded["commit"][:10], "installed": "overlay"}

    def git(*args):
        result = subprocess.run(["git", "-C", str(paths.APP), *args], capture_output=True, text=True, timeout=5)
        return result.stdout.strip() if result.returncode == 0 else ""
    try:
        commit, branch = git("rev-parse", "--short=10", "HEAD"), git("branch", "--show-current")
        dirty = bool(git("status", "--porcelain", "--untracked-files=no", "--", ".studio"))
    except (OSError, subprocess.SubprocessError):
        return None
    if not commit:
        return None
    return {"commit": commit, "branch": branch or None, "modified": dirty, "installed": "git"}


@lru_cache(maxsize=1)
def image_identity():
    """The build-time record of the running image, or None outside the container."""
    try:
        return json.loads(IMAGE_IDENTITY.read_text())
    except (OSError, ValueError):
        return None


def unavailable_engines():
    """Engines this image's architecture does not provide, with the recorded reason (for example Surge XT on
    arm64, which has no upstream build). Empty outside the container and on a complete image."""
    engines = (image_identity() or {}).get("engines") or {}
    return {name: engine.get("reason", "not built for this architecture") for name, engine in sorted(engines.items())
            if isinstance(engine, dict) and engine.get("available") is False}


PROFILES = ("core", "studio", "vocal")
ADDON_PROFILES = {"vocal": "vocal"}   # add-on -> the image profile that installs it


def image_profile():
    """The image profile Mia runs in (core, studio or vocal, #105), or None outside the container. The image sets
    MIA_IMAGE_PROFILE; the identity record names the profile whose files it describes (studio shares core's)."""
    if execution() != "container":
        return None
    value = os.environ.get("MIA_IMAGE_PROFILE") or (image_identity() or {}).get("profile")
    return value if value in PROFILES else None


def addon(name):
    """Whether this image installs an add-on: True or False inside a profiled image, None when it cannot tell
    (outside the container, where optional runtimes are found or not by their own discovery, or an older image
    without a profile record)."""
    identity = image_identity()
    if execution() != "container" or identity is None or "addons" not in identity:
        return None
    return name in identity["addons"]


def missing_addon_note(name):
    """One sentence for a report when this image lacks the add-on, else None."""
    if addon(name) is not False:
        return None
    return (f"The {name} add-on is not installed in this image (profile {image_profile() or 'core'}). "
            f"Build and run the {ADDON_PROFILES[name]} profile: set MIA_PROFILE={ADDON_PROFILES[name]} in the machine "
            "settings, then mia update.")


def environment():
    """A compact runtime identity: execution mode, image and environment digest, engines and CPU class."""
    from .stages import dsp_target
    image = image_identity()
    result = {"execution": execution(), "cpu": dsp_target()}
    if os.environ.get("MIA_ENVIRONMENT_DIGEST"):
        result["environment_digest"] = os.environ["MIA_ENVIRONMENT_DIGEST"]
    if os.environ.get("MIA_IMAGE_ID"):
        result["image_id"] = os.environ["MIA_IMAGE_ID"]
    if image_profile():
        result["profile"] = image_profile()
    if image is not None:
        result.update(os=image.get("os"), python=image.get("python"), uv_lock_sha256=image.get("uv_lock_sha256"),
                      engines=image.get("engines"))
        if unavailable_engines():
            result["unavailable_engines"] = unavailable_engines()
    return result
