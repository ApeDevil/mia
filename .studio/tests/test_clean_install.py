# SPDX-License-Identifier: GPL-3.0-or-later
"""The clean-install acceptance (#122): its budgets and its synthetic workload, checked without Podman."""

from tools import clean_install
from tools.composition import ProjectV2

import acceptance_workload


def row(profile, **changes):
    value = {"profile": profile, "image_bytes": 1_739_000_000, "server_idle": {"idle_rss_mib": 45.0,
             "idle_cpu_percent_of_one_core": 0.02}, "offline": {"offline": True, "attempts": {}},
             "offline_server": {"ready": True},
             "render": {"ok": True, "peak_sum_mib": 900.0, "cores": 4, "render_jobs": 1, "master_pcm": {"m": "a"}},
             "tests": {"status": 0, "summary": "700 passed"}}
    value.update(changes)
    return value


def budgets(rows):
    acceptance = clean_install.Acceptance.__new__(clean_install.Acceptance)
    return {(c["budget"], c["profile"]): c["pass"] for c in acceptance.budgets(rows)}


def test_budgets_pass_and_fail_on_their_own_measurements():
    result = budgets([row("core"), row("studio")])
    assert all(result.values()) and ("core image < 1.8 GB", "core") in result
    heavy = row("studio", render={**row("studio")["render"], "peak_sum_mib": 1100.0, "render_jobs": 2,
                                  "master_pcm": {"m": "b"}})
    result = budgets([row("core"), heavy])
    assert not result[("render peak ≤ 1.0 GiB (PB-8X5, summed over the job's processes)", "studio")]
    assert not result[("MIA_RENDER_JOBS = 1 by default at ≤ 4 cores", "studio")]
    assert not result[("synthetic render identical across profiles", "core,studio")]
    online = row("vocal", offline={"offline": False, "attempts": {"tcp": "reachable"}})
    assert not budgets([online])[("offline after the build", "vocal")]


def test_the_workload_is_pb_8x5():
    project = ProjectV2.model_validate(acceptance_workload.workload_manifest())
    assert len(project.tracks) == 10 and project.beats == 256   # 128 s at 120 bpm, plus release tails


def test_a_report_is_never_overwritten(tmp_path, capsys):
    (tmp_path / "report.json").write_text("{}")
    try:
        clean_install.main(["--out", str(tmp_path / "report.json")])
    except SystemExit as exit:
        assert exit.code == 2
    assert "never overwritten" in capsys.readouterr().err
    assert (tmp_path / "report.json").read_text() == "{}"
