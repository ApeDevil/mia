// SPDX-License-Identifier: GPL-3.0-or-later
//! Transcendentals of the live graph DSP as polynomials over IEEE double arithmetic (#92).
//!
//! WebAssembly has no hardware `sin`, `tan`, `pow` or `tanh`; the standard library's software versions are slow and
//! differ between targets. These use only `+ − × ÷`, `floor` and exact power-of-two scaling, so the native build
//! (where `cargo test` runs) and the WASM module compute bit-identical samples. Each has a stated and tested error
//! bound against the platform's correctly rounded or near-correctly rounded `libm` (see the tests below):
//!
//! | function        | domain                        | bound                       |
//! |-----------------|-------------------------------|-----------------------------|
//! | `sin_turns`     | \|x\| ≤ 2¹⁶ turns             | absolute ≤ 1e-15            |
//! | `cos_turns`     | \|x\| ≤ 2¹⁶ turns             | absolute ≤ 1e-15            |
//! | `tan_pi`        | \|u\| ≤ 0.49                  | relative ≤ 1e-14            |
//! | `exp2`          | −1022 ≤ x ≤ 1023              | relative ≤ 5e-16            |
//! | `exp10`         | \|x\| ≤ 30                    | relative ≤ 1e-14            |
//! | `tanh`          | all finite x                  | absolute ≤ 5e-16            |
//!
//! Turns (x · 2π radians) are the natural unit here: the oscillators' phase is already in turns, so the reduction
//! `x − round(x)` is exact.

/// sin(2π·x) for x in turns. Reduced exactly to |r| ≤ ¼ turn, then the Taylor series of sin to θ¹⁹ (the next term is
/// below 3e-16 at θ = π/2).
#[inline(always)]
pub fn sin_turns(x: f64) -> f64 {
    let mut r = x - (x + 0.5).floor(); // in [−½, ½), exact for |x| < 2⁵²
    if r > 0.25 {
        r = 0.5 - r;
    } else if r < -0.25 {
        r = -0.5 - r;
    }
    let t = r * core::f64::consts::TAU;
    let t2 = t * t;
    // Horner in θ²: θ(1 − θ²/(2·3)(1 − θ²/(4·5)(1 − …))), to θ¹⁹/19!
    let p = 1.0 - t2 / 342.0; // 18·19
    let p = 1.0 - t2 / 272.0 * p; // 16·17
    let p = 1.0 - t2 / 210.0 * p; // 14·15
    let p = 1.0 - t2 / 156.0 * p; // 12·13
    let p = 1.0 - t2 / 110.0 * p; // 10·11
    let p = 1.0 - t2 / 72.0 * p; // 8·9
    let p = 1.0 - t2 / 42.0 * p; // 6·7
    let p = 1.0 - t2 / 20.0 * p; // 4·5
    let p = 1.0 - t2 / 6.0 * p; // 2·3
    t * p
}

/// cos(2π·x) for x in turns.
#[inline(always)]
pub fn cos_turns(x: f64) -> f64 {
    sin_turns(x + 0.25)
}

/// tan(π·u), for the filters' prewarped coefficient (|u| ≤ 0.49).
#[inline(always)]
pub fn tan_pi(u: f64) -> f64 {
    let h = 0.5 * u;
    sin_turns(h) / cos_turns(h)
}

/// 2^x. Split into an integer power, applied exactly through the exponent bits, and 2^f for |f| ≤ ½ as the Taylor
/// series of e^(f·ln 2) to the 13th power (the next term is below 1e-17).
#[inline(always)]
pub fn exp2(x: f64) -> f64 {
    if x.is_nan() {
        return x;
    }
    if x >= 1024.0 {
        return f64::INFINITY;
    }
    if x < -1075.0 {
        return 0.0;
    }
    let i = (x + 0.5).floor();
    let y = (x - i) * core::f64::consts::LN_2;
    let mut p = 1.0 + y / 13.0;
    p = 1.0 + y / 12.0 * p;
    p = 1.0 + y / 11.0 * p;
    p = 1.0 + y / 10.0 * p;
    p = 1.0 + y / 9.0 * p;
    p = 1.0 + y / 8.0 * p;
    p = 1.0 + y / 7.0 * p;
    p = 1.0 + y / 6.0 * p;
    p = 1.0 + y / 5.0 * p;
    p = 1.0 + y / 4.0 * p;
    p = 1.0 + y / 3.0 * p;
    p = 1.0 + y / 2.0 * p;
    p = 1.0 + y * p;
    let n = i as i32;
    if n >= -1022 {
        p * f64::from_bits(((n + 1023) as u64) << 52)
    } else {
        // Subnormal results: two exact scalings.
        p * f64::from_bits(1u64 << 52) * f64::from_bits(((n + 1022 + 1023) as u64) << 52)
    }
}

/// 10^x, as 2^(x·log₂10).
#[inline(always)]
pub fn exp10(x: f64) -> f64 {
    exp2(x * core::f64::consts::LOG2_10)
}

/// tanh(x) = (e^{2x} − 1)/(e^{2x} + 1); ±1 beyond |x| = 22, where it is 1 to double precision.
#[inline(always)]
pub fn tanh(x: f64) -> f64 {
    if x > 22.0 {
        return 1.0;
    }
    if x < -22.0 {
        return -1.0;
    }
    let e = exp2(2.0 * core::f64::consts::LOG2_E * x);
    (e - 1.0) / (e + 1.0)
}

/// Math.max as JavaScript defines it (NaN wins; +0 is larger than −0), so edge cases match the interpreter it replaces.
#[inline(always)]
pub fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else if b > a {
        b
    } else if a.is_sign_positive() {
        a
    } else {
        b
    }
}

/// Math.min as JavaScript defines it.
#[inline(always)]
pub fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else if b < a {
        b
    } else if a.is_sign_negative() {
        a
    } else {
        b
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::f64::consts::{PI, TAU};

    // A deterministic sweep: a dense uniform grid plus points from a 64-bit LCG.
    fn sweep(lo: f64, hi: f64, n: usize) -> impl Iterator<Item = f64> {
        let mut state = 0x9e37_79b9_7f4a_7c15u64;
        (0..n).map(move |k| {
            if k % 2 == 0 {
                lo + (hi - lo) * (k as f64 / n as f64)
            } else {
                state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                lo + (hi - lo) * ((state >> 11) as f64 / (1u64 << 53) as f64)
            }
        })
    }

    /// Prints each measured bound (`cargo test -- --nocapture`), which docs/architecture/rust-core.md reports.
    fn report(name: &str, measured: f64, bound: f64) {
        println!("live_graph::math {name}: measured {measured:.3e}, bound {bound:.0e}");
        assert!(measured <= bound, "{name}: {measured:e} exceeds {bound:e}");
    }

    #[test]
    fn sin_and_cos_turns_stay_within_their_absolute_bound() {
        let mut worst = 0f64;
        for x in sweep(-4.0, 4.0, 2_000_000).chain(sweep(-65536.0, 65536.0, 200_000)) {
            // The reference reduces in turns too: TAU · x itself would round by up to |x|·4e-16 radians.
            let reduced = x - x.round();
            worst = worst.max((sin_turns(x) - (TAU * reduced).sin()).abs());
            worst = worst.max((cos_turns(x) - (TAU * reduced).cos()).abs());
        }
        report("sin_turns/cos_turns absolute", worst, 1e-15);
        for k in -8..=8 {
            assert_eq!(sin_turns(k as f64 * 0.5), 0.0);
            assert!((sin_turns(0.25 + k as f64) - 1.0).abs() <= f64::EPSILON);
        }
    }

    #[test]
    fn tan_pi_stays_within_its_relative_bound() {
        let mut worst = 0f64;
        for u in sweep(-0.49, 0.49, 2_000_000) {
            let exact = (PI * u).tan();
            if exact != 0.0 {
                worst = worst.max(((tan_pi(u) - exact) / exact).abs());
            }
        }
        report("tan_pi relative", worst, 1e-14);
        assert_eq!(tan_pi(0.0), 0.0);
    }

    #[test]
    fn exp2_exp10_and_tanh_stay_within_their_bounds() {
        let mut worst = 0f64;
        for x in sweep(-1022.0, 1023.0, 1_000_000).chain(sweep(-2.0, 2.0, 1_000_000)) {
            worst = worst.max(((exp2(x) - x.exp2()) / x.exp2()).abs());
        }
        report("exp2 relative", worst, 5e-16);
        for k in -1022..=1023 {
            assert_eq!(exp2(k as f64), (k as f64).exp2(), "2^{k} is exact");
        }
        let mut worst = 0f64;
        for x in sweep(-30.0, 30.0, 1_000_000) {
            let exact = 10f64.powf(x);
            worst = worst.max(((exp10(x) - exact) / exact).abs());
        }
        report("exp10 relative", worst, 1e-14);
        let mut worst = 0f64;
        for x in sweep(-30.0, 30.0, 2_000_000).chain(sweep(-1e-6, 1e-6, 100_000)) {
            worst = worst.max((tanh(x) - x.tanh()).abs());
        }
        report("tanh absolute", worst, 5e-16);
        assert_eq!(tanh(0.0), 0.0);
        assert!(exp2(f64::NAN).is_nan() && tanh(f64::NAN).is_nan());
    }

    #[test]
    fn js_min_and_max_follow_javascript() {
        assert!(js_max(1.0, f64::NAN).is_nan() && js_min(f64::NAN, 1.0).is_nan());
        assert!(js_max(-0.0, 0.0).is_sign_positive() && js_max(0.0, -0.0).is_sign_positive());
        assert!(js_min(-0.0, 0.0).is_sign_negative() && js_min(0.0, -0.0).is_sign_negative());
        assert_eq!(js_max(2.0, 3.0), 3.0);
        assert_eq!(js_min(2.0, 3.0), 2.0);
    }
}
