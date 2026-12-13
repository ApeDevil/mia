// SPDX-License-Identifier: GPL-3.0-or-later
//! Python's exact arithmetic, as the project model uses it.
//!
//! * [`Dec`] is a `decimal.Decimal` under the default context: every sum, difference, product and quotient is
//!   the exact result rounded half-even to 28 significant digits. Authored beats enter as `Decimal(str(x))`, the
//!   shortest repr of the float. Values that fit 28 digits are computed in `i128`; anything wider takes the
//!   exact big-integer path, so results never depend on which path ran.
//! * [`exact`] is `Fraction(repr(x))`, the exact rational of an authored decimal (musical_time.exact).
//! * [`to_f64`] is `float(Fraction)`: the rational rounded once, half-even, to the nearest double.

use crate::canonical::shortest_nearest_digits;
use num_bigint::{BigInt, Sign};
use num_integer::Integer;
use num_rational::BigRational;
use num_traits::{One, Signed, ToPrimitive, Zero};
use std::cmp::Ordering;

const PRECISION: u32 = 28;
const LIMIT: i128 = 10_000_000_000_000_000_000_000_000_000; // 10^28

fn pow10(n: u32) -> i128 {
    10i128.pow(n)
}

fn big_pow10(n: u32) -> BigInt {
    num_traits::pow(BigInt::from(10), n as usize)
}

/// A decimal value `coefficient × 10^exponent` with at most 28 significant digits.
#[derive(Clone, Copy, Debug)]
pub struct Dec {
    c: i128,
    e: i32,
}

impl Dec {
    pub fn zero() -> Dec {
        Dec { c: 0, e: 0 }
    }

    /// `Decimal(int)`; values of more than 28 digits are not authored, so they take the rounded form only
    /// after an operation, as in Python.
    pub fn int(value: i64) -> Dec {
        Dec { c: value as i128, e: 0 }
    }

    /// `Decimal(str(value))` of a finite float.
    pub fn of(value: f64) -> Dec {
        // Fast path: a multiple of 1/1024 below 100000 in magnitude is exactly a decimal of at most 15 significant
        // digits, and such a decimal is the shortest repr of its double (DBL_DIG = 15), so it is Decimal(str(value)).
        let scaled = value * 1024.0;
        if scaled.fract() == 0.0 && scaled.abs() < 102_400_000.0 {
            return Dec { c: scaled as i128 * 9_765_625, e: -10 };
        }
        if value == 0.0 {
            return Dec::zero();
        }
        // The digits and point of repr(value): value = 0.DIGITS × 10^point.
        let (digits, point) = shortest_nearest_digits(value.abs());
        let mut c: i128 = 0;
        for d in &digits {
            c = c * 10 + (d - b'0') as i128;
        }
        Dec { c: if value < 0.0 { -c } else { c }, e: point - digits.len() as i32 }
    }

    fn from_big(c: &BigInt, e: i32) -> Dec {
        Dec { c: c.to_i128().expect("a rounded coefficient has 28 digits"), e }
    }

    fn big(self) -> BigInt {
        BigInt::from(self.c)
    }

    /// Rounds the exact value `c × 10^e` to 28 significant digits, half-even.
    fn round(c: i128, e: i32) -> Dec {
        if c > -LIMIT && c < LIMIT {
            return Dec { c, e };
        }
        let digits = c.unsigned_abs().ilog10() + 1;
        let drop = digits - PRECISION;
        let unit = pow10(drop);
        let (mut q, r) = (c / unit, c % unit);
        let twice = r.unsigned_abs() * 2;
        let unit = unit as u128;
        if twice > unit || (twice == unit && q % 2 != 0) {
            q += c.signum();
        }
        let mut e = e + drop as i32;
        if q.unsigned_abs() == LIMIT as u128 {
            q /= 10;
            e += 1;
        }
        Dec { c: q, e }
    }

    /// Rounds the exact rational `num / den` (den > 0) to 28 significant digits, half-even.
    fn round_rational(num: &BigInt, den: &BigInt) -> Dec {
        if num.is_zero() {
            return Dec::zero();
        }
        let negative = num.is_negative();
        let n = num.abs();
        // Exponent e with 10^27 <= |n/d| / 10^e < 10^28.
        let mut e = n.to_string().len() as i32 - den.to_string().len() as i32 - (PRECISION as i32 - 1);
        loop {
            let (scaled_num, scaled_den) = if e >= 0 { (n.clone(), den * big_pow10(e as u32)) } else { (&n * big_pow10((-e) as u32), den.clone()) };
            let (q, r) = scaled_num.div_rem(&scaled_den);
            if q >= big_pow10(PRECISION) {
                e += 1;
                continue;
            }
            if q < big_pow10(PRECISION - 1) {
                e -= 1;
                continue;
            }
            let twice = &r * 2u32;
            let mut q = q;
            match twice.cmp(&scaled_den) {
                Ordering::Greater => q += 1u32,
                Ordering::Equal if q.is_odd() => q += 1u32,
                _ => {}
            }
            if q == big_pow10(PRECISION) {
                q /= 10u32;
                e += 1;
            }
            let q = if negative { -q } else { q };
            return Dec::from_big(&q, e);
        }
    }

    pub fn add(self, other: Dec) -> Dec {
        let (hi, lo) = if self.e >= other.e { (self, other) } else { (other, self) };
        let shift = (hi.e - lo.e) as u32;
        if shift <= 10 {
            return Dec::round(hi.c * pow10(shift) + lo.c, lo.e);
        }
        let sum = hi.big() * big_pow10(shift) + lo.big();
        if sum.is_zero() {
            return Dec { c: 0, e: lo.e };
        }
        Dec::round_rational_scaled(&sum, lo.e)
    }

    /// Rounds the exact integer `c × 10^e` (any width) to 28 digits.
    fn round_rational_scaled(c: &BigInt, e: i32) -> Dec {
        let d = Dec::round_rational(c, &BigInt::one());
        Dec { c: d.c, e: d.e + e }
    }

    pub fn neg(self) -> Dec {
        Dec { c: -self.c, e: self.e }
    }

    pub fn sub(self, other: Dec) -> Dec {
        self.add(other.neg())
    }

    pub fn mul(self, other: Dec) -> Dec {
        match self.c.checked_mul(other.c) {
            Some(c) => Dec::round(c, self.e + other.e),
            _ => Dec::round_rational_scaled(&(self.big() * other.big()), self.e + other.e),
        }
    }

    pub fn div(self, other: Dec) -> Dec {
        assert!(other.c != 0, "decimal division by zero");
        // (a × 10^ea) / (b × 10^eb) = (a / b) × 10^(ea - eb)
        let (mut num, mut den) = (self.big(), other.big());
        if den.is_negative() {
            num = -num;
            den = -den;
        }
        let d = Dec::round_rational(&num, &den);
        Dec { c: d.c, e: d.e + self.e - other.e }
    }

    /// `Decimal(numerator) / Decimal(denominator)` of an exact rational (timemap._decimal).
    pub fn of_rational(value: &BigRational) -> Dec {
        Dec::round_rational(value.numer(), value.denom())
    }

    /// The exact rational value.
    pub fn rational(self) -> BigRational {
        if self.e >= 0 {
            BigRational::from_integer(self.big() * big_pow10(self.e as u32))
        } else {
            BigRational::new(self.big(), big_pow10((-self.e) as u32))
        }
    }

    pub fn cmp(self, other: Dec) -> Ordering {
        let (a, b, flip) = if self.e >= other.e { (self, other, false) } else { (other, self, true) };
        let shift = (a.e - b.e) as u32;
        let order = if shift <= 10 {
            (a.c * pow10(shift)).cmp(&b.c)
        } else {
            (a.big() * big_pow10(shift)).cmp(&b.big())
        };
        if flip { order.reverse() } else { order }
    }

    pub fn lt(self, other: Dec) -> bool {
        self.cmp(other) == Ordering::Less
    }

    pub fn gt(self, other: Dec) -> bool {
        self.cmp(other) == Ordering::Greater
    }

    pub fn ge(self, other: Dec) -> bool {
        self.cmp(other) != Ordering::Less
    }

    pub fn le(self, other: Dec) -> bool {
        self.cmp(other) != Ordering::Greater
    }

    /// `float(decimal)`: the nearest double of the decimal string.
    pub fn to_f64(self) -> f64 {
        // Exact operands and one correctly rounded operation (Clinger's fast path).
        const POWERS: [f64; 23] = [1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22];
        if self.c.unsigned_abs() < 1 << 53 && self.e.unsigned_abs() <= 22 {
            let c = self.c as f64;
            return if self.e >= 0 { c * POWERS[self.e as usize] } else { c / POWERS[(-self.e) as usize] };
        }
        format!("{}e{}", self.c, self.e).parse().expect("decimal text")
    }

    /// `int(d.to_integral_value(rounding=ROUND_HALF_UP))`: half away from zero.
    pub fn half_up(self) -> BigInt {
        if self.e >= 0 {
            return self.big() * big_pow10(self.e as u32);
        }
        let unit = big_pow10((-self.e) as u32);
        let magnitude = BigInt::from(self.c.unsigned_abs());
        let (q, r) = magnitude.div_rem(&unit);
        let q = if &r * 2u32 >= unit { q + 1u32 } else { q };
        if self.c < 0 { -q } else { q }
    }
}

/// `Fraction(repr(float(value)))`: the exact rational of an authored decimal.
pub fn exact(value: f64) -> BigRational {
    Dec::of(value).rational()
}

/// `Fraction(value)` of a double: its exact binary value.
pub fn of_float(value: f64) -> BigRational {
    BigRational::from_float(value).expect("finite float")
}

/// `float(fraction)`: correctly rounded (half-even), like Python's int true division.
pub fn to_f64(value: &BigRational) -> f64 {
    let (num, den) = (value.numer(), value.denom());
    if num.is_zero() {
        return 0.0;
    }
    let negative = num.sign() == Sign::Minus;
    let (n, d) = (num.abs(), den.abs());
    // Scale so that the integer quotient q has 55 or 56 significant bits; the remainder is sticky.
    let shift = 55i64 - (n.bits() as i64 - d.bits() as i64);
    let (sn, sd) = if shift >= 0 { (&n << shift as usize, d) } else { (n, &d << (-shift) as usize) };
    let (mut q, r) = sn.div_rem(&sd);
    let mut exponent = -shift; // value = (q + r/sd) × 2^exponent
    let mut sticky = !r.is_zero();
    while q.bits() > 55 {
        sticky |= q.is_odd();
        q >>= 1usize;
        exponent += 1;
    }
    let q = q.to_u64().expect("55 bits");
    let mut lead = exponent + 54; // binary exponent of the leading bit
    if !(-1022..=1023).contains(&lead) {
        // Subnormal or overflowing results do not occur for musical quantities.
        return value.to_f64().unwrap_or(f64::NAN);
    }
    let mut mantissa = q >> 2;
    let (half, rest) = (q & 2 != 0, q & 1 != 0 || sticky);
    if half && (rest || mantissa & 1 == 1) {
        mantissa += 1;
        if mantissa == 1 << 53 {
            mantissa >>= 1;
            lead += 1;
        }
    }
    let bits = (((lead + 1023) as u64) << 52) | (mantissa & ((1 << 52) - 1));
    let result = f64::from_bits(bits);
    if negative { -result } else { result }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(text: &str) -> Dec {
        let value: f64 = text.parse().unwrap();
        Dec::of(value)
    }

    #[test]
    fn decimal_of_float_uses_its_repr() {
        assert_eq!(Dec::of(0.1).rational(), BigRational::new(1.into(), 10.into()));
        assert_eq!(Dec::of(1e22).rational(), BigRational::from_integer(big_pow10(22)));
        assert_eq!(Dec::of(-2.5e-7).rational(), BigRational::new((-25).into(), big_pow10(8)));
    }

    #[test]
    fn sums_round_to_28_digits_half_even() {
        // Decimal('1e20') + Decimal('0.5') has 22 digits: exact.
        assert_eq!(d("1e20").add(d("0.5")).rational(), exact(1e20) + BigRational::new(1.into(), 2.into()));
        // Decimal('1e30') + Decimal('0.5') = 1.000000000000000000000000000E+30 (rounded)
        let sum = d("1e30").add(d("0.5"));
        assert_eq!(sum.rational(), exact(1e30));
        // Decimal(1) / Decimal(3) = 0.3333333333333333333333333333
        let third = Dec::int(1).div(Dec::int(3));
        assert_eq!(third.rational(), BigRational::new(3333333333333333333333333333i128.into(), big_pow10(28)));
        // Decimal(2) / Decimal(3) = 0.6666666666666666666666666667
        let two_thirds = Dec::int(2).div(Dec::int(3));
        assert_eq!(two_thirds.rational(), BigRational::new(6666666666666666666666666667i128.into(), big_pow10(28)));
    }

    #[test]
    fn half_up_rounds_away_from_zero() {
        assert_eq!(d("2.5").half_up(), 3.into());
        assert_eq!(d("-2.5").half_up(), (-3).into());
        assert_eq!(d("2.4999").half_up(), 2.into());
    }

    #[test]
    fn rational_to_float_is_correctly_rounded() {
        for (n, den) in [(1i64, 3i64), (2, 3), (1, 10), (22, 7), (123456789, 1000), (-5, 7), (1, 1 << 40)] {
            let value = BigRational::new(n.into(), den.into());
            assert_eq!(to_f64(&value), n as f64 / den as f64, "{n}/{den}");
        }
        // Ties at the 54th bit go to even.
        let tie = BigRational::from_integer(BigInt::from((1u64 << 53) + 1)) ;
        assert_eq!(to_f64(&tie), (1u64 << 53) as f64);
    }
}
