// SPDX-License-Identifier: GPL-3.0-or-later
//! Mia's canonical JSON, byte for byte as Python writes it with
//! `json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)`.
//!
//! Every content identity in Mia (project revisions, sound and graph digests, stage keys) is the SHA-256 of
//! these bytes, so the format is frozen (owner decision D3 on #76): floats are written exactly as Python's
//! `repr(float)`, not as Rust's shortest formatting, which picks a different 17th digit for about 0.1 % of
//! values. Python's implementation stays the oracle; `tests/test_native_identity.py` fuzzes the two against
//! each other.

use sha2::{Digest, Sha256};
use std::fmt::Write as _;

/// A JSON value as Mia's identities see it. Objects keep their entries in any order: encoding sorts them by
/// key (code point order, as Python sorts `str`).
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Int(i128),
    Float(f64),
    Str(String),
    List(Vec<Value>),
    Object(Vec<(String, Value)>),
}

/// A value that canonical JSON cannot represent under the chosen options.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    /// NaN or an infinity while `allow_nan` is false (Python raises `ValueError`).
    NonFinite,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::NonFinite => f.write_str("Out of range float values are not JSON compliant"),
        }
    }
}

impl std::error::Error for Error {}

/// The canonical JSON bytes of `value`. With `allow_nan`, non-finite floats are written as Python writes
/// them (`NaN`, `Infinity`, `-Infinity`); without it they are an error.
pub fn canonical(value: &Value, allow_nan: bool) -> Result<Vec<u8>, Error> {
    let mut out = String::with_capacity(256);
    encode(value, allow_nan, &mut out)?;
    Ok(out.into_bytes())
}

/// Lowercase hexadecimal SHA-256 of the canonical JSON of `value`.
pub fn digest(value: &Value, allow_nan: bool) -> Result<String, Error> {
    Ok(sha256_hex(&canonical(value, allow_nan)?))
}

/// Lowercase hexadecimal SHA-256 of `data`.
pub fn sha256_hex(data: &[u8]) -> String {
    hex(&Sha256::digest(data))
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(text, "{byte:02x}");
    }
    text
}

fn encode(value: &Value, allow_nan: bool, out: &mut String) -> Result<(), Error> {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(true) => out.push_str("true"),
        Value::Bool(false) => out.push_str("false"),
        Value::Int(number) => {
            let _ = write!(out, "{number}");
        }
        Value::Float(number) => write_float(*number, allow_nan, out)?,
        Value::Str(text) => write_str(text, out),
        Value::List(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                encode(item, allow_nan, out)?;
            }
            out.push(']');
        }
        Value::Object(entries) => {
            let mut sorted: Vec<&(String, Value)> = entries.iter().collect();
            // UTF-8 byte order is code point order, which is how Python compares str keys.
            sorted.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
            out.push('{');
            for (index, (key, item)) in sorted.into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_str(key, out);
                out.push(':');
                encode(item, allow_nan, out)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

/// A JSON string as Python's `ensure_ascii` encoder writes it: printable ASCII as is, the short escapes for
/// `"` `\` and \b \f \n \r \t, every other character as lowercase `\uXXXX` (UTF-16 surrogate pairs above the
/// Basic Multilingual Plane).
pub fn write_str(text: &str, out: &mut String) {
    out.push('"');
    for character in text.chars() {
        match character {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            ' '..='~' => out.push(character),
            _ => {
                let mut units = [0u16; 2];
                for unit in character.encode_utf16(&mut units) {
                    let _ = write!(out, "\\u{unit:04x}");
                }
            }
        }
    }
    out.push('"');
}

/// A float as JSON: Python's `float.__repr__` for finite values.
pub fn write_float(number: f64, allow_nan: bool, out: &mut String) -> Result<(), Error> {
    if number.is_finite() {
        out.push_str(&python_repr(number));
        Ok(())
    } else if !allow_nan {
        Err(Error::NonFinite)
    } else if number.is_nan() {
        out.push_str("NaN");
        Ok(())
    } else {
        out.push_str(if number > 0.0 { "Infinity" } else { "-Infinity" });
        Ok(())
    }
}

/// Python's `repr(float)` of a finite double: the shortest decimal that reads back as the same double and,
/// among the decimals of that length, the one nearest to it (David Gay's `dtoa` mode 0), laid out as Python
/// lays it out: positional with at least one fractional digit when the decimal exponent is in [-4, 16),
/// otherwise `d.ddde±XX` with at least two exponent digits.
pub fn python_repr(number: f64) -> String {
    debug_assert!(number.is_finite());
    if number == 0.0 {
        return if number.is_sign_negative() { "-0.0" } else { "0.0" }.to_string();
    }
    let (digits, point) = shortest_nearest_digits(number.abs());
    let mut text = String::with_capacity(digits.len() + 8);
    if number.is_sign_negative() {
        text.push('-');
    }
    layout(&digits, point, &mut text);
    text
}

/// Lays out significant `digits` (no leading or trailing zeros) whose value is 0.DIGITS × 10^point.
fn layout(digits: &[u8], point: i32, text: &mut String) {
    let count = digits.len() as i32;
    let digit = |index: usize| digits[index] as char;
    if (-3..=16).contains(&point) {
        if point <= 0 {
            text.push_str("0.");
            for _ in 0..-point {
                text.push('0');
            }
            digits.iter().for_each(|d| text.push(*d as char));
        } else if point >= count {
            digits.iter().for_each(|d| text.push(*d as char));
            for _ in 0..point - count {
                text.push('0');
            }
            text.push_str(".0");
        } else {
            for index in 0..count as usize {
                if index == point as usize {
                    text.push('.');
                }
                text.push(digit(index));
            }
        }
    } else {
        text.push(digit(0));
        if count > 1 {
            text.push('.');
            digits[1..].iter().for_each(|d| text.push(*d as char));
        }
        let exponent = point - 1;
        let _ = write!(text, "e{}{:02}", if exponent < 0 { '-' } else { '+' }, exponent.abs());
    }
}

/// Significant digits and decimal point position (value = 0.DIGITS × 10^point) of a positive finite double:
/// the shortest that round-trips, nearest to the double among those of that length.
///
/// Rust's shortest formatting gives the minimal length but not always the nearest candidate of that length.
/// Rust's fixed-precision formatting is exact and correctly rounded, so at that length it yields the nearest
/// decimal; that one is taken when it reads back as the same double. Otherwise (the nearest decimal falls just
/// outside the rounding interval, possible at a power of two where the interval is asymmetric) the shortest
/// candidate is kept: it is the only one of that length on the inside.
pub(crate) fn shortest_nearest_digits(number: f64) -> (Vec<u8>, i32) {
    let shortest = format!("{number:e}");
    let (digits, point) = split_scientific(&shortest);
    if digits.len() >= 2 {
        let nearest = format!("{:.*e}", digits.len() - 1, number);
        if nearest != shortest && nearest.parse::<f64>() == Ok(number) {
            return trim(split_scientific(&nearest));
        }
    }
    (digits, point)
}

fn trim((mut digits, point): (Vec<u8>, i32)) -> (Vec<u8>, i32) {
    while digits.len() > 1 && digits.last() == Some(&b'0') {
        digits.pop();
    }
    (digits, point)
}

/// Splits Rust's `d.ddde[-]x` into its digits and the point position of 0.DIGITS × 10^point.
fn split_scientific(text: &str) -> (Vec<u8>, i32) {
    let (mantissa, exponent) = text.split_once('e').expect("scientific notation");
    let digits: Vec<u8> = mantissa.bytes().filter(u8::is_ascii_digit).collect();
    (digits, exponent.parse::<i32>().expect("exponent") + 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repr(number: f64) -> String {
        python_repr(number)
    }

    #[test]
    fn floats_follow_python_repr_layout() {
        let cases: &[(f64, &str)] = &[
            (0.0, "0.0"),
            (-0.0, "-0.0"),
            (1.0, "1.0"),
            (-2.5, "-2.5"),
            (0.1, "0.1"),
            (0.1 + 0.2, "0.30000000000000004"),
            (1e-4, "0.0001"),
            (1e-5, "1e-05"),
            (1.5e-7, "1.5e-07"),
            (1e15, "1000000000000000.0"),
            (1e16, "1e+16"),
            (123456789012345678.0, "1.2345678901234568e+17"),
            (1e100, "1e+100"),
            (5e-324, "5e-324"),
            (f64::MAX, "1.7976931348623157e+308"),
            (f64::MIN_POSITIVE, "2.2250738585072014e-308"),
            (9007199254740993.0, "9007199254740992.0"),
            (1234.5, "1234.5"),
            (0.001234, "0.001234"),
        ];
        for (number, expected) in cases {
            assert_eq!(repr(*number), *expected, "{number:e}");
        }
    }

    #[test]
    fn seventeen_digit_floats_take_the_nearest_candidate() {
        // #75 found Rust's shortest formatting writes ...048.13 here; Python's repr writes ...048.12.
        let number: f64 = "264987171545048.12".parse().unwrap();
        assert_eq!(repr(number), "264987171545048.12");
    }

    #[test]
    fn strings_escape_like_ensure_ascii() {
        let mut out = String::new();
        write_str("aé—\u{1F3B5}\n\"x\\\u{7f}\u{1}\u{8}\u{c}\r\t", &mut out);
        assert_eq!(out, "\"a\\u00e9\\u2014\\ud83c\\udfb5\\n\\\"x\\\\\\u007f\\u0001\\b\\f\\r\\t\"");
    }

    #[test]
    fn objects_sort_by_code_point_and_are_compact() {
        let value = Value::Object(vec![
            ("b".into(), Value::List(vec![Value::Int(1), Value::Float(2.0), Value::Null])),
            ("é".into(), Value::Bool(true)),
            ("Z".into(), Value::Str("x".into())),
            ("a".into(), Value::Object(vec![])),
            ("\u{1F3B5}".into(), Value::Bool(false)),
            ("\u{FFFF}".into(), Value::Int(-3)),
        ]);
        assert_eq!(
            String::from_utf8(canonical(&value, false).unwrap()).unwrap(),
            "{\"Z\":\"x\",\"a\":{},\"b\":[1,2.0,null],\"\\u00e9\":true,\"\\uffff\":-3,\"\\ud83c\\udfb5\":false}"
        );
    }

    #[test]
    fn non_finite_floats_follow_allow_nan() {
        let value = Value::List(vec![Value::Float(f64::NAN), Value::Float(f64::INFINITY), Value::Float(f64::NEG_INFINITY)]);
        assert_eq!(canonical(&value, false), Err(Error::NonFinite));
        assert_eq!(canonical(&value, true).unwrap(), b"[NaN,Infinity,-Infinity]");
    }

    #[test]
    fn digest_is_sha256_of_the_canonical_bytes() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(sha256_hex(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(digest(&Value::Object(vec![]), false).unwrap(), sha256_hex(b"{}"));
    }

    #[test]
    fn every_repr_reads_back_as_the_same_double() {
        let mut state = 0x9E37_79B9_7F4A_7C15u64;
        for _ in 0..200_000 {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            let number = f64::from_bits(state);
            if number.is_finite() {
                assert_eq!(repr(number).parse::<f64>().unwrap().to_bits(), number.to_bits());
            }
        }
    }
}
