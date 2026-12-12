# SPDX-License-Identifier: GPL-3.0-or-later
"""Stage dependency integrity: a realization is reused only when every input it reads is identified.

A checksummed Instrument definition alone does not establish what a realization reads: an SFZ reads its
#includes and samples, a Faust DSP its imports, and both run on a native engine and Mia's adapter code. These
tests change one transitive dependency at a time and check that exactly the dependent stages are recomputed,
and that a source whose inputs cannot be established is never reused.
"""
import json
import threading
import time

import numpy as np
import pytest
import soundfile as sf

import legacy_equivalence as harness
from tools import paths, sfizz, stage_store, stages, studio
from tools.mia_core import dispatch
from tools.model import Instrument

PROJECT = harness.PROJECT
HAS_SFIZZ = sfizz.library_path() is not None


@pytest.fixture
def project(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)
    stages._DEPENDENCY_CACHE.clear()


def folder():
    return paths.project_dir(paths.locate(PROJECT))


def render(**options):
    manifest = studio.render_project(studio.load(PROJECT), **options)
    return manifest, manifest["stage_reuse"]


def bank(root, *, include=False, define=False):
    """An original SFZ with an #include, `default_path` and a `#define`d sample name."""
    (root / "samples").mkdir(exist_ok=True)
    t = np.arange(48_000) / 48_000
    sf.write(root / "samples/tone.wav", (.3 * np.sin(2 * np.pi * 261.63 * t)).astype(np.float32), 48_000)
    sf.write(root / "samples/other.wav", (.2 * np.sin(2 * np.pi * 523.25 * t)).astype(np.float32), 48_000)
    region = "<region> sample=$TONE pitch_keycenter=60\n" if define else "<region> sample=tone.wav pitch_keycenter=60\n"
    head = "#define $TONE tone.wav\n" if define else ""
    if include:
        (root / "regions.sfzh").write_text(region)
        region = '#include "regions.sfzh"\n'
    (root / "bank.sfz").write_text(f"{head}<control> default_path=samples/\n{region}<region> sample=*sine key=72\n")
    return root / "bank.sfz"


def test_sfz_identity_covers_includes_defines_samples_and_the_engine(tmp_path):
    files = stages._sfz_files(bank(tmp_path, include=True, define=True))
    names = sorted(str(p.relative_to(tmp_path)) for p in map(__import__("pathlib").Path, files))
    assert names == ["bank.sfz", "regions.sfzh", "samples/tone.wav"]   # *sine is built in; other.wav is unused
    before = dict(files)
    sf.write(tmp_path / "samples/tone.wav", np.zeros(4800, np.float32), 48_000)
    assert stages._sfz_files(tmp_path / "bank.sfz") != before
    (tmp_path / "regions.sfzh").write_text("<region> sample=missing.wav\n")
    with pytest.raises(stages.Unqualified, match="missing"):
        stages._sfz_files(tmp_path / "bank.sfz")
    (tmp_path / "bank.sfz").write_text("<region> sample=$UNDEFINED\n")
    with pytest.raises(stages.Unqualified, match="variable"):
        stages._sfz_files(tmp_path / "bank.sfz")
    (tmp_path / "bank.sfz").write_text('#include "bank.sfz"\n')
    with pytest.raises(stages.Unqualified, match="cycle"):
        stages._sfz_files(tmp_path / "bank.sfz")


def test_faust_identity_covers_the_bundled_libraries_by_content(tmp_path, monkeypatch):
    libraries = tmp_path / "faustlibraries"
    libraries.mkdir()
    for name in ("stdfaust.lib", "oscillators.lib", "maths.lib", "basics.lib"):
        source = stages.faust_library_dir() / name
        (libraries / name).write_text(source.read_text() if source.exists() else "")
    monkeypatch.setattr(stages, "faust_library_dir", lambda: libraries)
    (tmp_path / "voice.dsp").write_text('import("stdfaust.lib");\nprocess = os.osc(440);\n')
    files = stages._faust_files(tmp_path / "voice.dsp")
    assert str((libraries / "stdfaust.lib").resolve()) in files and str((tmp_path / "voice.dsp").resolve()) in files
    before = dict(files)
    (libraries / "maths.lib").write_text((libraries / "maths.lib").read_text() + "\n// changed\n")
    assert stages._faust_files(tmp_path / "voice.dsp") != before
    # DawDreamer never resolves an import beside the DSP, so a local library is not a qualified source.
    (tmp_path / "local.lib").write_text("level = 1;\n")
    (tmp_path / "voice.dsp").write_text('import("local.lib");\nprocess = _;\n')
    with pytest.raises(stages.Unqualified, match="local.lib"):
        stages._faust_files(tmp_path / "voice.dsp")
    (tmp_path / "voice.dsp").write_text('process = soundfile("s[url:{\'a.wav\'}]", 1);\n')
    with pytest.raises(stages.Unqualified, match="soundfile"):
        stages._faust_files(tmp_path / "voice.dsp")


def test_a_changed_faust_runtime_library_recomputes_only_its_realizations(project, monkeypatch):
    render()
    original = stages._faust_files

    def changed(definition):
        files = original(definition)
        if definition.name == "noise.dsp":
            files = {**files, "faust:noises.lib": "0" * 64}
        return files
    monkeypatch.setattr(stages, "_faust_files", changed)
    stages._DEPENDENCY_CACHE.clear()
    _, reuse = render()
    assert "realize:kit" in reuse["computed"] and "realize:lead" in reuse["reused"] and "channel:lead" in reuse["reused"]


def test_unidentifiable_sources_are_external_and_never_reused(project):
    p = studio.load(PROJECT)
    kit = next(t for t in p.tracks if t.id == "kit")
    assert stages.realization_class(kit, None, p) == "deterministic"
    plugin = Instrument(id="synth", engine="surge", path="project:Assets/noise.dsp")
    p.instruments.append(plugin)
    surge = kit.model_copy(update={"instrument": "synth"})
    assert stages.realization_class(surge, None, p) == "external"   # even a single-file plugin carries state
    store = stage_store.Store()
    assert store.lookup("realize:x", "0" * 64, expected_class="external") is None
    (folder() / "Assets/noise.dsp").write_text('import("never-installed.lib");\nprocess = _;\n')
    stages._DEPENDENCY_CACHE.clear()
    assert stages.realization_class(kit, None, p) == "external"
    assert "never-installed.lib" in stages.unqualified_reason(kit, p)


def test_changed_adapter_code_invalidates_realizations(project, monkeypatch):
    render()
    original = stages.code

    def changed(*functions):
        names = {getattr(f, "__name__", "") for f in functions}
        return original(*functions) + ("-changed" if "tools.timemap" in names else "")
    monkeypatch.setattr(stages, "code", changed)
    _, reuse = render()
    assert "realize:lead" in reuse["computed"] and "realize:kit" in reuse["computed"]
    # Channels name their input by artifact: a recomputed but sample-identical realization keeps them reusable.
    assert "channel:lead" in reuse["reused"]


@pytest.mark.skipif(not HAS_SFIZZ, reason="Native sfizz C library not built")
def test_sfizz_sample_and_library_changes_invalidate_and_repeat_exactly(project, monkeypatch):
    p_file = paths.locate(PROJECT)
    assets = folder() / "Assets"
    t = np.arange(48_000) / 48_000

    def sample(level):
        sf.write(assets / "tone.wav", (level * np.sin(2 * np.pi * 261.63 * t)).astype(np.float32), 48_000)
        record = {"id": "tone", "path": "project:Assets/tone.wav", "sha256": studio.sha(assets / "tone.wav"),
                  "license": "CC0-1.0", "source": "Generated sine"}
        (assets / "assets.json").write_text(json.dumps([record]))
    sample(.3)
    (assets / "bank.sfz").write_text("<region> sample=tone.wav pitch_keycenter=60\n")
    value = json.loads(p_file.read_text())
    value["instruments"].append({"id": "bank", "engine": "sfizz", "path": "project:Assets/bank.sfz", "voices": 8,
                                 "assets": ["tone"]})
    for track in value["tracks"]:
        if track["id"] == "keys":
            track["instrument"] = "bank"
    p_file.write_text(json.dumps(value, indent=2) + "\n")
    first, _ = render()
    again, reuse = render(reuse=False)
    # Qualified repeatability: two independent native realizations are sample-identical.
    stage = lambda m, s: next(x for x in m["stages"]["stages"] if x["id"] == s)
    assert stage(first, "realize:keys")["artifact"]["sha256"] == stage(again, "realize:keys")["artifact"]["sha256"]
    assert stage(first, "realize:keys")["realization"] == "deterministic"
    _, reuse = render()
    assert "realize:keys" in reuse["reused"]
    sample(.25)   # the registered sample changes; the SFZ definition and the Instrument do not
    changed, reuse = render()
    assert "realize:keys" in reuse["computed"] and "realize:lead" in reuse["reused"]
    assert stage(changed, "realize:keys")["artifact"]["sha256"] != stage(first, "realize:keys")["artifact"]["sha256"]
    monkeypatch.setattr(stages, "_library_sha", lambda path: "0" * 64)
    _, reuse = render()
    assert "realize:keys" in reuse["computed"] and "realize:lead" in reuse["reused"]


def test_budget_pruning_counts_shared_audio_and_keeps_history(project, monkeypatch):
    render()
    used = stage_store._size(stage_store.root())[0]
    history = sorted((p, p.stat().st_size) for p in (folder() / "History").rglob("*") if p.is_file())
    renders = sorted(p for p in (folder() / "Renders").rglob("*") if p.is_file())
    monkeypatch.setenv("MIA_STAGE_BUDGET_MIB", str(max(1, used // (2 * 1024 * 1024))))
    planned = stage_store.prune("reusable", to_budget=True)
    # Planned bytes include the PCM a removed record alone referenced, so the plan stops near the budget
    # instead of removing nearly every record for their few bytes of JSON.
    stage_records = [name for name in planned["would_remove"] if name.startswith("stages/records/")]
    assert 0 < len(stage_records) < len(list((stage_store.root() / "records").glob("*.json")))
    done = stage_store.prune("reusable", confirm=True, to_budget=True)
    assert stage_store._size(stage_store.root())[0] <= stage_store.budget_bytes() + 4096
    assert done["bytes"] >= planned["bytes"] * 0.99
    assert sorted((p, p.stat().st_size) for p in (folder() / "History").rglob("*") if p.is_file()) == history
    assert sorted(p for p in (folder() / "Renders").rglob("*") if p.is_file()) == renders
    # The budget is a pruning target: a render over budget still stores its stages and deletes nothing.
    monkeypatch.setenv("MIA_STAGE_BUDGET_MIB", "0")
    render()
    assert stage_store.inventory()["over_budget"] is True


def test_rendering_and_pruning_concurrently_never_lose_or_corrupt_a_stage(project):
    render()
    errors, stop = [], threading.Event()

    def pruner():
        while not stop.is_set():
            try:
                stage_store.prune("reusable", confirm=True)
                stage_store.prune("disposable", confirm=True)
            except Exception as error:     # noqa: BLE001 - any failure is the finding
                errors.append(error)
    thread = threading.Thread(target=pruner)
    thread.start()
    try:
        results = [render()[0] for _ in range(3)]
    finally:
        stop.set()
        thread.join()
    assert not errors
    reference = studio.render_project(studio.load(PROJECT), reuse=False)
    for manifest in results:
        for name, value in reference["output_pcm"].items():
            if "voice" not in name and name.startswith(("Stems/", "Mixes/")) and "voice-line" not in name:
                assert manifest["output_pcm"][name]["sha256"] == value["sha256"], name
    # Whatever survived is complete: every record's PCM matches its digest.
    store = stage_store.Store()
    for record in (stage_store.root() / "records").glob("*.json"):
        data = json.loads(record.read_text())
        hit = store.lookup(data["stage"], data["request"])
        assert hit is not None or store.corrupt[-1]["reason"] == "missing artifact"


def test_an_abandoned_temporary_file_is_disposable_but_a_held_write_is_not_removed(project):
    render()
    partial = stage_store.root() / "pcm" / ".partial-abandoned"
    partial.write_bytes(b"x" * 64)
    report = stage_store.prune("disposable")
    assert any(".partial-abandoned" in name for name in report["would_remove"]) and partial.exists()
    held = threading.Event()
    released = threading.Event()

    def writer():
        with stage_store._lock(exclusive=False):
            held.set()
            released.wait(5)
    thread = threading.Thread(target=writer)
    thread.start()
    held.wait(5)
    started = time.monotonic()
    pruning = threading.Thread(target=lambda: stage_store.prune("disposable", confirm=True))
    pruning.start()
    time.sleep(.3)
    assert pruning.is_alive() and partial.exists()     # waits for the writer instead of racing it
    released.set()
    pruning.join(5)
    thread.join(5)
    assert not partial.exists() and time.monotonic() - started >= .3


def test_bus_stems_are_replaced_only_in_their_own_output_and_runs_stay_playable(project, monkeypatch):
    from tools import mia_review
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    alt = dispatch("production_create", {"project_id": PROJECT, "revision": revision, "name": "Alternative"})["changed"]["id"]
    monkeypatch.setattr(paths, "RUN", "run-legacy")
    studio.render_project(studio.load(PROJECT))
    monkeypatch.setattr(paths, "RUN", "run-alt")
    studio.render_project(studio.load(PROJECT), production=alt)
    p = studio.load(PROJECT)
    legacy_buses = sorted(f.name for f in (folder() / "Renders/Runs/run-legacy/Stems").glob("bus-*.wav"))
    alt_buses = sorted(f.name for f in (folder() / "Renders/Runs/run-alt/Stems").glob("bus-*.wav"))
    assert legacy_buses and alt_buses and set(legacy_buses) != set(alt_buses)
    record = mia_review.manifest(p, "run-legacy")
    for name in legacy_buses:
        file = mia_review.archived_audio(p, "run-legacy", "Stems", name, record=record)
        data, _ = sf.read(file, dtype="float32")
        assert np.isfinite(data).all() and record["outputs"][f"Stems/{name}"]
    assert mia_review.manifest(p, "run-alt")["production"] != record.get("production")
