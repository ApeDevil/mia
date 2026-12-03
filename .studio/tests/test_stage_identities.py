# SPDX-License-Identifier: GPL-3.0-or-later
"""Production stage identities (Mia 0.10, M2) on the Legacy-equivalence fixture."""
import json

import legacy_equivalence as harness
from tools import paths, stages, studio
from tools.mia_core import dispatch
from tools.pcm import same


def render(performance=None):
    p = studio.load(harness.PROJECT, performance)
    return {stage["id"]: stage for stage in studio.render_project(p, performance=performance)["stages"]["stages"]}


def act(operation, **args):
    revision = dispatch("composition_inspect", {"project_id": harness.PROJECT})["revision"]
    return dispatch(operation, {"project_id": harness.PROJECT, "revision": revision, **args})


def requests(rendered):
    return {name: stage["request"] for name, stage in rendered.items()}


def test_stage_requests_follow_exact_inputs_and_artifacts_match_legacy(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)
    neutral = render()
    tracks = [t.id for t in studio.load(harness.PROJECT).tracks]
    assert {f"realize:{t}" for t in tracks} | {f"channel:{t}" for t in tracks} <= set(neutral)
    assert {"bus:classical", "bus:electronic", "mix", "master", "loudness", "delivery:flac", "delivery:mp3"} <= set(neutral)
    # Downstream stages name their inputs by artifact; requests and artifacts are different identities.
    assert neutral["channel:lead"]["inputs"] == ["realize:lead"] and neutral["realize:lead"]["request"] != neutral["realize:lead"]["artifact"]["sha256"]
    assert neutral["realize:voice-line"]["realization"] == "synthesized"   # a stochastic cache is not a retained take
    assert neutral["realize:lead"]["realization"] == "deterministic"
    assert any(stage["realization"] == "recorded" for name, stage in neutral.items() if name.startswith("realize:"))

    # Artifacts are the Legacy stages themselves when the environment is the qualified one.
    golden = json.loads(harness.GOLDENS.read_text())
    if harness.fingerprint() == golden["environment"]:
        expected = golden["cases"]["neutral"]
        from tools.audio_tracks import AudioExecutionTrack
        for t in studio.load(harness.PROJECT).tracks:
            track, key = t.id, "recorded-lane" if isinstance(t, AudioExecutionTrack) else t.id
            assert same(neutral[f"realize:{track}"]["artifact"], expected[f"raw/{key}"])
            assert same(neutral[f"channel:{track}"]["artifact"], expected[f"Stems/{key}.wav"])
        assert same(neutral["master"]["artifact"], expected["Mixes/premaster.wav"])
        master = next(name for name in expected if name.startswith("Masters/") and name.endswith(".wav"))
        assert same(neutral["loudness"]["artifact"], expected[master])

    # Repeating the render repeats every request and artifact.
    again = render()
    assert requests(again) == requests(neutral)
    assert all(same(again[name]["artifact"], neutral[name]["artifact"]) for name in neutral)

    # A Performance level curve changes the channel but not the realization; sung expression changes the voice.
    shaped = render("shaped")
    assert shaped["realize:lead"]["request"] == neutral["realize:lead"]["request"]
    assert shaped["channel:lead"]["request"] != neutral["channel:lead"]["request"]
    assert shaped["realize:voice-line"]["request"] != neutral["realize:voice-line"]["request"]
    for track in ("alt", "kit", "keys", "low"):
        assert shaped[f"channel:{track}"]["request"] == neutral[f"channel:{track}"]["request"], track

    # An edit to an inactive Performance changes no stage request.
    act("performance_create", name="Unused")
    assert requests(render()) == requests(neutral)

    # A mix edit on one Track changes its channel and its bus, never its realization or other channels.
    act("track_mix_edit", track_id="kit", changes={"gain_db": -3})
    edited = render()
    assert edited["realize:kit"]["request"] == neutral["realize:kit"]["request"]
    assert edited["channel:kit"]["request"] != neutral["channel:kit"]["request"]
    assert edited["bus:electronic"]["request"] != neutral["bus:electronic"]["request"]
    assert edited["bus:classical"]["request"] == neutral["bus:classical"]["request"]
    assert edited["channel:lead"]["request"] == neutral["channel:lead"]["request"]

    # The render record carries the stage manifest.
    record = json.loads((paths.repdir(studio.load(harness.PROJECT)) / "render.json").read_text())
    assert record["stages"]["version"] == stages.VERSION and record["stages"]["runtime"]["ffmpeg_sha256"]


def test_a_retained_take_makes_the_realization_retained_and_implementation_changes_the_request(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)
    from tools import vocal_takes
    before = render()
    record = json.loads((paths.repdir(studio.load(harness.PROJECT)) / "render.json").read_text())
    row = record["vocals"]["voice-line"][0]
    revision = dispatch("composition_inspect", {"project_id": harness.PROJECT})["revision"]
    take = dispatch("vocal_take_retain", {"project_id": harness.PROJECT, "revision": revision, "phrase_id": row["phrase"],
                                          "wav_sha256": row["wav_sha256"]})["id"]
    act("vocal_take_select", phrase_id=row["phrase"], take=take)
    retained = render()
    assert retained["realize:voice-line"]["realization"] == "retained"
    assert retained["realize:voice-line"]["request"] != before["realize:voice-line"]["request"]
    assert same(retained["realize:voice-line"]["artifact"], before["realize:voice-line"]["artifact"])
    assert vocal_takes.metadata(studio.load(harness.PROJECT), take)["wav_sha256"] == row["wav_sha256"]

    monkeypatch.setitem(stages.IMPLEMENTATION, "channel", "legacy-test")
    changed = render()
    assert changed["realize:lead"]["request"] == retained["realize:lead"]["request"]
    assert changed["channel:lead"]["request"] != retained["channel:lead"]["request"]
