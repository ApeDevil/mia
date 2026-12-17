# SPDX-License-Identifier: GPL-3.0-or-later
"""Sample Lab workspace (#39): lanes under one time ruler, one header, one toolbar, the app inspector.

The workspace is browser code over existing Core operations (qualified end to end by tests/browser/verify-sample-lab.cjs
and verify-lab-lanes.mjs). These checks keep its boundaries: the served modules, a pure lane model, lanes and editing
that never reach the Core, no Core operation beyond the two melody audition reads added for #43, and transcription code
that still loads only on request. Monitoring (#43, tests/browser/verify-lab-monitor.mjs and .cjs) stays in the page."""
import re

from tools import mia_http
from tools import paths as studio

UI = studio.STUDIO / "mia-ui"
MODULES = ("sample-lab.js", "lab-timeline.js", "lab-lanes.js", "lab-monitor.js", "audio-edit.js", "take-recorder.js", "melody-notes.js", "acoustic-evidence.js")
# The Core operations Sample Lab used before #39; the workspace added none. #43 adds the Instrument list and the offline
# melody realization, both without writing the project.
EXISTING = {"audio_clip_add", "audio_clip_edit", "audio_instrument_create", "audio_instrument_replace", "audio_list", "audio_measure",
            "audio_segments", "audio_segments_edit", "audio_slice_sample", "audio_transform", "audio_waveform", "composition_apply",
            "composition_inspect", "composition_undo", "time_convert", "time_snap", "analysis_run", "transcription_proposal_generate",
            "proposal_inspect", "proposal_preview", "proposal_reject", "proposal_apply", "melody_instruments", "melody_audition"}


def code(name):
    """The module without its line comments."""
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_workspace_modules_are_served_and_the_old_editor_is_gone():
    for name in MODULES:
        assert mia_http.STATIC[f"/{name}"] == name
        assert (UI / name).is_file()
    assert "/audio-editor.js" not in mia_http.STATIC and not (UI / "audio-editor.js").exists()
    for name in MODULES:
        assert "audio-editor" not in code(name), name


def test_the_lane_model_is_pure():
    source = code("lab-lanes.js")
    assert not re.search(r"^\s*import\b", source, re.M)
    assert not re.search(r"\b(fetch|XMLHttpRequest|WebSocket|document|window|localStorage|op)\s*[.(]", source)
    for limit in ("results: 8", "steps: 12", "melodySeconds: 30"):
        assert limit in source


def test_lanes_and_editing_never_reach_the_core():
    for name in ("lab-timeline.js", "lab-lanes.js", "lab-monitor.js", "audio-edit.js"):
        source = code(name)
        assert not re.search(r"\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource)\b", source), name
        assert not re.search(r"\bop\(|composition_apply|audio_transform", source), name
    # The timeline imports only the shared UI helpers and shortcuts, the WAV encoder, the edit model and the monitor; the
    # monitor imports nothing.
    imports = set(re.findall(r'^import .* from "(.*)";', code("lab-timeline.js"), re.M))
    assert imports <= {"/ui.js", "/shortcuts.js", "/mic-capture.js", "/audio-edit.js", "/lab-lanes.js", "/lab-monitor.js", "/page-audio.js"}, imports
    assert not re.search(r"^\s*import\b", code("lab-monitor.js"), re.M)


def test_sample_lab_adds_no_core_operation():
    used = set()
    for name in ("sample-lab.js", "melody-notes.js", "acoustic-evidence.js"):
        used |= set(re.findall(r"""\bop\(\s*['"]([a-z_]+)['"]""", code(name)))
    assert used and used <= EXISTING, used - EXISTING
    # Registering audio still goes through the existing import endpoint only.
    lab = code("sample-lab.js")
    assert set(re.findall(r"fetch\('([^'?]+)", lab)) <= {"/api/audio-import", "/audio"}


def test_transcription_still_loads_on_request():
    lab = code("sample-lab.js")
    assert 'from "/melody-notes.js"' in lab and "melody-transcriber" not in lab and "/melody-plan.js" not in lab
    assert not re.search(r'^import .*melody-(transcriber|plan)', code("melody-notes.js"), re.M)


def test_the_workspace_uses_the_app_inspector_and_the_shared_transport():
    lab = code("sample-lab.js")
    assert "inspector" in re.search(r"export async function mountSampleLab\(root, \{([^}]*)\}", lab)[1]
    timeline = code("lab-timeline.js")
    assert "transport.load(" in timeline and "new Audio(" not in timeline and "new AudioContext(" not in timeline
    # All lanes and time ranges play as a deck of the shared transport, like the Studio stem monitor.
    assert "transport.loadDeck(" in timeline and "createLabDeck(" in timeline
    app = code("app.js")
    assert "revealInspector" in app and "mountSampleLab(" in app
