# SPDX-License-Identifier: GPL-3.0-or-later
"""The image recipe is architecture-neutral (#95): every architecture-specific name comes from
container/architecture, every download has a pin per architecture, and what an architecture lacks is recorded
and reported instead of failing. Checked without building an image."""
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path

import pytest

STUDIO = Path(__file__).resolve().parents[1]
CONTAINER = STUDIO / "container"
ARCHITECTURES = {"amd64": ("x86_64", "linux-x64"), "arm64": ("aarch64", "linux-arm64")}


def source(script, **env):
    """Source container/architecture in a POSIX shell (cross mode, so the test machine may be either CPU)."""
    return subprocess.run(["sh", "-c", f". {CONTAINER / 'architecture'}\n{script}"], capture_output=True, text=True,
                          env={"PATH": os.environ["PATH"], "MIA_ARCH_CROSS": "1", **env})


@pytest.mark.parametrize("arch", sorted(ARCHITECTURES))
def test_architecture_names_follow_targetarch(arch):
    gnu, rid = ARCHITECTURES[arch]
    result = source('echo "$MIA_ARCH $MIA_GNU_ARCH $MIA_GNU_TRIPLE $MIA_RUST_TARGET $MIA_DOTNET_RID"; mia_pin UV_SHA256',
                    TARGETARCH=arch, UV_SHA256_AMD64="a" * 64, UV_SHA256_ARM64="b" * 64)
    assert result.returncode == 0, result.stderr
    names, pin = result.stdout.splitlines()
    assert names.split() == [arch, gnu, f"{gnu}-linux-gnu", f"{gnu}-unknown-linux-gnu", rid]
    assert pin == ("a" if arch == "amd64" else "b") * 64


def test_unsupported_or_unpinned_architectures_stop_clearly():
    result = source("echo unreachable", TARGETARCH="riscv64")
    assert result.returncode == 1 and "unsupported image architecture 'riscv64'" in result.stderr
    assert "unreachable" not in result.stdout
    result = source("mia_pin UV_SHA256", TARGETARCH="arm64", UV_SHA256_AMD64="a" * 64)
    assert result.returncode == 1 and "no pin UV_SHA256_ARM64" in result.stderr


def test_a_stage_refuses_to_build_for_another_architecture_than_it_runs_on():
    machine = os.uname().machine
    other = "arm64" if machine == "x86_64" else "amd64"
    result = subprocess.run(["sh", "-c", f". {CONTAINER / 'architecture'}"], capture_output=True, text=True,
                            env={"PATH": os.environ["PATH"], "TARGETARCH": other})
    assert result.returncode == 1 and f"--platform linux/{other}" in result.stderr


def test_containerfile_names_no_architecture_and_pins_every_download_per_architecture():
    text = (CONTAINER / "Containerfile").read_text()
    code = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))
    for literal in ("x86_64", "aarch64", "linux-x64", "linux-arm64", "amd64", "arm64"):
        assert literal not in code.replace("_AMD64", "").replace("_ARM64", ""), literal
    for pin in ("UV_SHA256", "RUSTC_SHA256", "CARGO_SHA256", "RUST_STD_SHA256"):
        for arch in ("AMD64", "ARM64"):
            assert re.search(rf"^ARG {pin}_{arch}=[0-9a-f]{{64}}$", text, re.M), f"{pin}_{arch}"
    # maturin is a platform wheel: one hash per image architecture (x86_64 and aarch64 manylinux).
    maturin = (CONTAINER / "engine-build-requirements.txt").read_text()
    assert len(re.findall(r"--hash=sha256:[0-9a-f]{64}", maturin)) == 2
    installer = (CONTAINER / "install-rust-toolchain").read_text()
    assert "x86_64" not in installer and "$MIA_RUST_TARGET" in installer
    for script in (STUDIO / "environment/build-sfizz.sh", STUDIO / "tools/ardour-env", STUDIO / "tools/open-audacity"):
        assert "x86_64" not in script.read_text(), script.name


def test_architecture_helper_is_part_of_the_environment_digest():
    digest = subprocess.run([str(CONTAINER / "environment-digest")], capture_output=True, text=True, check=True)
    assert re.fullmatch(r"[0-9a-f]{64}\n", digest.stdout)
    assert "find environment/optional-vocals container -type f" in (CONTAINER / "environment-digest").read_text()


def test_runner_patch_builds_for_the_requested_runtime_identifier():
    patch = (STUDIO / "environment/optional-vocals/ou-render.patch").read_text()
    assert "+    <RuntimeIdentifier>$(MiaRuntimeIdentifier)</RuntimeIdentifier>" in patch
    assert "runtimes\\$(MiaRuntimeIdentifier)\\native" in patch
    assert "linux-x64</MiaRuntimeIdentifier>" in patch  # the default keeps the amd64 build unchanged


def _fetch(tmp_path, arch):
    """Run fetch_locked.py from a throwaway .studio tree whose lock lists one amd64-only file:// archive."""
    studio = tmp_path / arch / ".studio"
    (studio / "tools").mkdir(parents=True)
    (studio / "environment").mkdir()
    shutil.copy(STUDIO / "tools/fetch_locked.py", studio / "tools")
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:gz") as archive:
        info = tarfile.TarInfo("Plugin.vst3/marker")
        info.size = 2
        archive.addfile(info, io.BytesIO(b"ok"))
    source_archive = tmp_path / f"{arch}-plugin.tar.gz"
    source_archive.write_bytes(data.getvalue())
    lock = [{"archive": ".local/plugin.tar.gz", "url": source_archive.as_uri(), "extract_to": ".local/plugins",
             "sentinel": ".local/plugins/Plugin.vst3", "architectures": ["amd64"],
             "unavailable_reason": "synthetic: no arm64 build", "sha256": hashlib.sha256(data.getvalue()).hexdigest()}]
    (studio / "environment/upstream-lock.json").write_text(json.dumps(lock))
    result = subprocess.run([sys.executable, "-I", str(studio / "tools/fetch_locked.py")], capture_output=True,
                            text=True, env={"PATH": os.environ["PATH"], "TARGETARCH": arch}, check=True)
    return studio, result.stdout


def test_archives_are_fetched_only_for_the_architectures_they_exist_for(tmp_path):
    studio, output = _fetch(tmp_path, "amd64")
    assert (studio / ".local/plugins/Plugin.vst3/marker").read_text() == "ok"
    studio, output = _fetch(tmp_path, "arm64")
    assert not (studio / ".local").exists()
    assert "Unavailable on arm64" in output and "synthetic: no arm64 build" in output


def test_the_real_lock_marks_surge_xt_amd64_only_and_sfizz_for_every_architecture():
    lock = {Path(item["url"]).name: item for item in json.loads((STUDIO / "environment/upstream-lock.json").read_text())}
    assert lock["surge-xt-linux-1.3.4-pluginsonly.tar.gz"]["architectures"] == ["amd64"]
    assert "architectures" not in lock["sfizz-1.2.3.tar.gz"]


def test_unavailable_engines_are_reported_and_explain_a_surge_refusal(monkeypatch, synthetic_project):
    from tools import runtime_identity, studio

    reason = "no upstream Surge XT 1.3.4 plugin build for linux-aarch64"
    image = {"architecture": "aarch64", "engines": {"sfizz": {"version": "1.2.3", "sha256": "0" * 64},
                                                    "surge_xt": {"version": "1.3.4", "available": False, "reason": reason}}}
    monkeypatch.setattr(runtime_identity, "image_identity", lambda: image)
    assert runtime_identity.unavailable_engines() == {"surge_xt": reason}
    assert runtime_identity.environment()["unavailable_engines"] == {"surge_xt": reason}
    project = synthetic_project
    surge = project.instruments[0].model_copy(update={"id": "fixture-surge", "engine": "surge",
                                                      "path": "runtime:plugins/Missing Surge XT.vst3", "assets": []})
    project.instruments.append(surge)
    with pytest.raises(ValueError, match="Surge XT is unavailable in this runtime .*linux-aarch64"):
        studio.validate(project)
    monkeypatch.setattr(runtime_identity, "image_identity", lambda: {"engines": {"surge_xt": {"version": "1.3.4", "sha256": "1" * 64}}})
    assert runtime_identity.unavailable_engines() == {}
    assert "unavailable_engines" not in runtime_identity.environment()
