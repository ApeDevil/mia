// SPDX-License-Identifier: GPL-3.0-or-later
//! Links the pinned libfaust (static, LLVM backend) and the LLVM libraries it was built against, and compiles the
//! C++ shim against Faust's own architecture headers. MIA_LIBFAUST_PREFIX names the link set that
//! container/build-libfaust installs (default /opt/mia/faust, the container's faust stage): lib/libfaust.a, the
//! LLVM static libraries, lib/mia-faust-link.txt (link order) and include/faust.
use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-env-changed=MIA_LIBFAUST_PREFIX");
    println!("cargo:rerun-if-changed=src/shim.cpp");
    let prefix = PathBuf::from(std::env::var("MIA_LIBFAUST_PREFIX").unwrap_or_else(|_| "/opt/mia/faust".into()));
    let links = prefix.join("lib/mia-faust-link.txt");
    let list = std::fs::read_to_string(&links)
        .unwrap_or_else(|error| panic!("{}: {error} (build libfaust with container/build-libfaust, set MIA_LIBFAUST_PREFIX)", links.display()));
    println!("cargo:rerun-if-changed={}", links.display());
    println!("cargo:rerun-if-changed={}", prefix.join("lib/libfaust.a").display());

    // The shim: no FMA contraction, so the mixing in Faust's poly-dsp.h stays plain float adds and multiplies.
    cc::Build::new()
        .cpp(true)
        .std("c++17")
        .file("src/shim.cpp")
        .include(prefix.join("include"))
        .flag("-ffp-contract=off")
        .warnings(false) // Faust's headers define many unused static helpers
        .compile("mia_faust_shim");

    println!("cargo:rustc-link-search=native={}", prefix.join("lib").display());
    for line in list.lines().map(str::trim).filter(|l| !l.is_empty()) {
        match line.split_once(' ') {
            Some(("static", name)) => println!("cargo:rustc-link-lib=static={name}"),
            Some(("dylib", name)) => println!("cargo:rustc-link-lib=dylib={name}"),
            Some(("soname", name)) => println!("cargo:rustc-link-arg=-l:{name}"),
            _ => panic!("{}: unexpected line {line:?}", links.display()),
        }
    }
    println!("cargo:rustc-link-lib=stdc++");
}
