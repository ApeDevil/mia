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
    assert core["live_graph_wasm_sha256"] == record["live_graph_wasm"]["sha256"]
    import mia_core
    assert core["extension_sha256"] == sha256(Path(mia_core.__file__).parent / "mia_core.abi3.so")
    assert "mia_core" not in identity["engines"] and "rust_core" not in identity["engines"]
    import mia_faust
    host = core["faust_host"]
    assert host["extension_sha256"] == sha256(Path(mia_faust.__file__).parent / "mia_faust.abi3.so")
    assert host["libfaust"] == record["libfaust"]


def test_libfaust_host_is_installed_with_the_pinned_libfaust_and_llvm(record):
    """#103: mia_faust links libfaust 2.85.9 built from pinned source against LLVM 15.0.7 (DawDreamer 0.9.0's)."""
    import mia_faust
    assert mia_faust.__version__ == importlib.metadata.version("mia-faust") == workspace_version()
    assert Path(mia_faust.__file__).is_relative_to("/opt/mia/venv")
    assert [path.name for path in Path(mia_faust.__file__).parent.glob("*.so")] == ["mia_faust.abi3.so"]
    built = record["libfaust"]
    assert built["faust"] == "2.85.9" and built["llvm"] == "15.0.7"
    assert built["backend"] == "llvm" and built["library"] == "static"
    assert built["faust_source_sha256"] == "0cd00968f81357b78df64c25aad12ec94bd4b75bd489ca0449fe7f7b1ad0efe1"
    assert mia_faust.libfaust_version() == f"{built['faust']} (LLVM {built['llvm']})"
    assert record["faust_wheel"]["file"].startswith(f"mia_faust-{workspace_version()}-cp312-abi3-")
    notices = BUILD / "notices/libfaust"
    assert (notices / "faust/COPYING.txt").stat().st_size > 0 and (notices / "llvm/copyright").stat().st_size > 0
    assert not Path("/opt/mia/faust").exists(), "libfaust and LLVM archives stay in the build stages"


def wasm_sections(data):
    """The section ids of a WebAssembly binary, in order (LEB128 sizes)."""
    assert data[:8] == b"\0asm\x01\0\0\0", "a WebAssembly 1.0 module"
    at, ids = 8, []
    while at < len(data):
        ids.append(data[at])
        at += 1
        size = shift = 0
        while True:
            byte = data[at]
            at += 1
            size |= (byte & 0x7F) << shift
            shift += 7
            if byte < 0x80:
                break
        at += size
    assert at == len(data)
    return ids


def test_image_carries_the_live_graph_dsp_as_webassembly_without_imports(record):
    """The page's live graph DSP (#92) is built from this crate in the engine stage, recorded and served by Mia."""
    from tools import mia_http
    wasm = BUILD / "live-graph.wasm"
    entry = record["live_graph_wasm"]
    assert entry["file"] == "live-graph.wasm" and entry["target"] == "wasm32-unknown-unknown"
    assert entry["sha256"] == sha256(wasm) and entry["bytes"] == wasm.stat().st_size
    sections = wasm_sections(wasm.read_bytes())
    assert 2 not in sections, "the module imports nothing: no host functions, no JavaScript glue"
    assert {3, 7, 10} <= set(sections), "functions, exports and code"
    assert mia_http.LIVE_GRAPH_WASM == wasm
