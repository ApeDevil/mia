use mia_core::project::*;
use std::time::Instant;
fn main() {
    let path = std::env::args().nth(1).unwrap();
    let bytes = std::fs::read(path).unwrap();
    for _ in 0..3 {
        let t = Instant::now();
        let v = json::parse(&bytes).unwrap();
        let a = t.elapsed();
        let p = Project::read(&v, None).unwrap();
        let b = t.elapsed();
        validate::relationships(&p).unwrap();
        let c = t.elapsed();
        let d = p.dump();
        let e = t.elapsed();
        let out = mia_core::canonical::canonical(&d, false).unwrap();
        let f = t.elapsed();
        println!("parse {:?} read {:?} rel {:?} dump {:?} canon {:?} ({} bytes)", a, b - a, c - b, e - c, f - e, out.len());
    }
}
