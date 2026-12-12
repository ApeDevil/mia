# SPDX-License-Identifier: GPL-3.0-or-later
"""Mia's Rust core (docs/architecture/rust-core.md): the image carries the mia_core abi3 extension built from
this checkout's exact crate sources, a passing `cargo test` record from the engine build stage, the licence
notices of the toolchain and every locked crate, and no Rust toolchain."""
import hashlib
import importlib.metadata
import json
import os
import re
import shutil
from pathlib import Path

import pytest

STUDIO = Path(__file__).resolve().parents[1]
ENGINE = STUDIO / "engine"
BUILD = Path("/opt/mia/engine")

pytestmark = pytest.mark.skipif(os.environ.get("MIA_CONTAINER") != "1",
                                reason="the Rust core is built and installed by the container image only")


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def source_digest(root):
    """The crate source digest, computed as container/build-engine records it."""
    digest = hashlib.sha256()
    for path in sorted(p for p in root.rglob("*") if p.is_file() and "target" not in p.relative_to(root).parts):
        digest.update(path.relative_to(root).as_posix().encode() + b"\0" + bytes.fromhex(sha256(path)))
    return digest.hexdigest()


def workspace_version():
    match = re.search(r'^\[workspace\.package\][^\[]*?^version = "([^"]+)"', (ENGINE / "Cargo.toml").read_text(),
                      re.M | re.S)
    return match.group(1)


@pytest.fixture(scope="module")
def record():
    return json.loads((BUILD / "build.json").read_text())


def test_mia_core_imports_and_reports_the_crate_version():
    import mia_core
    version = workspace_version()
    assert mia_core.engine_version() == mia_core.__version__ == version
    assert importlib.metadata.version("mia-core") == version
    assert Path(mia_core.__file__).is_relative_to("/opt/mia/venv"), "the wheel is installed in the image's venv"
    extensions = list(Path(mia_core.__file__).parent.glob("*.so"))
    assert [path.name for path in extensions] == ["mia_core.abi3.so"], "one CPython abi3 extension"


def test_image_carries_a_passing_cargo_test_for_this_checkouts_sources(record):
    assert record["crate"] == "mia-core" and record["module"] == "mia_core"
    assert record["cargo_test"]["passed"] >= 1 and record["cargo_test"]["failed"] == 0
    assert record["cargo_lock_sha256"] == sha256(ENGINE / "Cargo.lock")
    assert record["source_sha256"] == source_digest(ENGINE), "the image was built from other crate sources"
    toolchain = re.search(r'^channel = "([^"]+)"', (ENGINE / "rust-toolchain.toml").read_text(), re.M).group(1)
    assert record["rustc"].startswith(f"rustc {toolchain} "), "built with the pinned toolchain"
    assert record["maturin"] == "maturin 1.16.0"


def test_runtime_has_no_rust_toolchain():
    for tool in ("cargo", "rustc", "rustup", "maturin"):
        assert shutil.which(tool) is None, f"{tool} must stay in the engine build stage"
    for folder in ("/opt/rust", "/opt/cargo", "/opt/maturin", "/build"):
        assert not Path(folder).exists(), folder


def test_licence_notices_cover_the_toolchain_and_every_locked_crate(record):
    notices = BUILD / "notices"
    assert (notices / "rust-std/COPYRIGHT-library.html").stat().st_size > 0, "Rust standard library notices"
    assert (notices / "rust-std/licenses/MIT.txt").is_file() and (notices / "rust-std/licenses/Apache-2.0.txt").is_file()
    locked = set(re.findall(r'^name = "([^"]+)"\nversion = "([^"]+)"\nsource = ', (ENGINE / "Cargo.lock").read_text(), re.M))
    recorded = {(crate["name"], crate["version"]) for crate in record["third_party_crates"]}
    assert locked and recorded == locked
    for crate in record["third_party_crates"]:
        assert crate["license"] and crate["files"]
        for name in crate["files"]:
            assert (notices / "crates" / f"{crate['name']}-{crate['version']}" / name).stat().st_size > 0


def test_runtime_identity_records_the_rust_core(record):
    identity = json.loads(Path("/opt/mia/identity.json").read_text())
    core = identity["rust_core"]
    assert core["version"] == workspace_version() and core["rustc"] == record["rustc"]
    assert core["source_sha256"] == record["source_sha256"]
    import mia_core
    assert core["extension_sha256"] == sha256(Path(mia_core.__file__).parent / "mia_core.abi3.so")
    assert "mia_core" not in identity["engines"] and "rust_core" not in identity["engines"]
