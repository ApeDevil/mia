"""An original, synthetic validation fixture with no private music dependencies."""
import os

import pytest

from tools import paths, studio


# Tests monkeypatch modules a track worker process would not see: renders run every Track in process unless a test
# asks for workers (tests/test_track_workers.py). Set for the whole session, so module fixtures render in process too.
os.environ["MIA_RENDER_WORKERS"] = "1"

# Where the image carries Mia's libfaust host, every Faust realization in the suite renders through it and through
# DawDreamer and must be bit-identical (tools/faust_host.py, #103). An explicit setting on the host wins.
try:
    import mia_faust  # noqa: F401
    os.environ.setdefault("MIA_NATIVE_FAUST", "check")
except ImportError:
    pass

# Likewise every sfizz render renders through Mia's Rust sfizz host and the ctypes adapter, bit-identically
# (tools/sfizz.py, #124).
try:
    import mia_core
    if hasattr(mia_core, "sfizz_render"):
        os.environ.setdefault("MIA_NATIVE_SFIZZ", "check")
except ImportError:
    pass

# Every project the suite validates is cross-checked against the native project model (#104,
# tools/native_project.py) unless the switch is set: MIA_NATIVE_PROJECT=on runs the suite on the native verdicts,
# off on Python alone. Without the native core the suite runs on Python.
if "MIA_NATIVE_PROJECT" not in os.environ:
    try:
        import mia_core
        if hasattr(mia_core, "project_check"):
            os.environ["MIA_NATIVE_PROJECT"] = "check"
    except ImportError:
        pass


@pytest.fixture
def synthetic_project(tmp_path, monkeypatch):
    root = tmp_path
    monkeypatch.setattr(paths, "WORKSPACE", root)
    project = {
        "id": "MP-001", "title": "Synthetic Test", "work_id": "fixture-work",
        "arrangement_id": "fixture-arrangement", "production_id": "fixture-production",
        "revision": 1, "tempo": 120, "key": "test", "beats": 4, "tail_seconds": 2,
        "seed": 1, "sections": [{"id": "fixture-section", "name": "Fixture", "start": 0, "end": 4}],
        "harmony": [], "rights": "original-reference-pending-human-approval",
        "instruments": [{"id": "fixture-faust", "engine": "faust", "path": "project:Assets/test.dsp",
                         "assets": ["fixture-source"], "voices": 4}],
        "tracks": [{"id": name, "name": name, "instrument": "fixture-faust", "bus": bus,
                    "gain_db": -6, "pan": 0, "notes": [{"beat": 0, "duration": .5, "pitch": pitch, "velocity": 64}],
                    "expression": [{"beat": 0, "value": 1}, {"beat": 1, "value": .75}]}
                   for name, bus, pitch in [("arp", "electronic", 60), ("support", "classical", 48)]],
    }
    project_dir = root / "Projects/MP-001-Test"
    source = project_dir / "Assets/test.dsp"
    source.parent.mkdir(parents=True)
    source.write_text('''import("stdfaust.lib");
freq = hslider("freq", 440, 20, 20000, 1);
gate = button("gate");
gain = hslider("gain", .5, 0, 1, .01);
voice = .2*gain*os.osc(freq)*en.adsr(.008,.1,.6,.18,gate);
process = voice,voice;
''')
    asset = project_dir / "Assets/test-source.dat"
    asset.write_bytes(b"synthetic checksum fixture")
    studio.dump(project_dir/"Assets/assets.json", [{"id":"fixture-source",
        "path":"project:Assets/test-source.dat", "sha256":studio.sha(asset),
        "license":"CC0-1.0", "clearance":"verified-license"}])
    studio.dump(project_dir/"Composition/project.json", project)
    return studio.load("MP-001")


def pytest_terminal_summary(terminalreporter):
    """Which side decided the projects this session validated (tools/native_project.py)."""
    from tools import native_project
    if native_project.counts:
        terminalreporter.write_line(f"native project model ({native_project.mode()}): "
                                    + ", ".join(f"{key} {value}" for key, value in sorted(native_project.counts.items())))
