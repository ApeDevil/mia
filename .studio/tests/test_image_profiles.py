# SPDX-License-Identifier: GPL-3.0-or-later
"""Image profiles (#105): core, studio and the vocal add-on report what they contain, never assume it."""
import json
from pathlib import Path

import pytest

from tools import runtime_identity, vocal

CORE = {"profile": "core", "addons": [], "engines": {
    name: {"available": False, "addon": "vocal", "reason": "voice runtimes are the vocal add-on"}
    for name in ("espeak_ng", "diffsinger_runner", "piper")}}


@pytest.fixture
def image(monkeypatch):
    def use(identity, profile):
        monkeypatch.setenv("MIA_CONTAINER", "1")
        monkeypatch.setenv("MIA_IMAGE_PROFILE", profile)
        monkeypatch.setattr(runtime_identity, "image_identity", lambda: identity)
    return use


def test_core_and_studio_report_the_missing_vocal_addon_honestly(image, monkeypatch):
    for variable in ("MIA_DIFFSINGER_HOME", "MIA_PIPER_PYTHON", "MIA_PIPER_MODELS"):
        monkeypatch.delenv(variable, raising=False)
    monkeypatch.setenv("MIA_ESPEAK_LIBRARY", "/no-such-library")
    for profile in ("core", "studio"):
        image(CORE, profile)
        assert runtime_identity.image_profile() == profile and runtime_identity.addon("vocal") is False
        rows = {row["id"]: row for row in vocal.capabilities()}
        for row in rows.values():
            assert row["addon"] == {"name": "vocal", "installed": False, "profile": profile}
            assert not row["available"] and row["error"].startswith(f"The vocal add-on is not installed in this image (profile {profile})")
            assert "MIA_PROFILE=vocal" in row["error"]
        # The engine's own diagnosis is kept after the add-on note.
        assert "Install libespeak-ng1" in rows["espeak-ng"]["error"]
        assert set(runtime_identity.unavailable_engines()) == {"espeak_ng", "diffsinger_runner", "piper"}
        assert runtime_identity.environment()["profile"] == profile


def test_vocal_profile_and_unprofiled_environments_add_no_note(image, monkeypatch):
    image({"profile": "vocal", "addons": ["vocal"], "engines": {}}, "vocal")
    assert runtime_identity.addon("vocal") is True and runtime_identity.missing_addon_note("vocal") is None
    assert all(row["addon"]["installed"] for row in vocal.capabilities())
    # An image built before profiles has no record of add-ons: nothing is claimed either way.
    image({"engines": {}}, "")
    assert runtime_identity.addon("vocal") is None and runtime_identity.image_profile() is None
    assert all("addon" not in row for row in vocal.capabilities())
    monkeypatch.setenv("MIA_CONTAINER", "0")
    assert runtime_identity.addon("vocal") is None


def test_running_image_records_its_profile():
    identity_file = Path("/opt/mia/identity.json")
    if not identity_file.is_file():
        pytest.skip("workstation check outside the Mia container")
    identity = json.loads(identity_file.read_text())
    profile = runtime_identity.image_profile()
    assert identity["profile"] == ("vocal" if profile == "vocal" else "core")
    assert ("vocal" in identity["addons"]) == (profile == "vocal")
    voices = [identity["engines"][name] for name in ("espeak_ng", "diffsinger_runner", "piper")]
    if profile == "vocal":
        assert all(engine.get("available", True) for engine in voices)
    else:
        assert all(engine["available"] is False and engine["addon"] == "vocal" for engine in voices)
        # No voice runtime and no bundled FFmpeg in core and studio.
        assert not Path("/opt/mia/piper").exists() and not Path("/opt/mia/diffsinger").exists()
    assert "imageio-ffmpeg" not in identity["python_packages"]
