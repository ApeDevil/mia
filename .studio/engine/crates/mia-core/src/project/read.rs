// SPDX-License-Identifier: GPL-3.0-or-later
//! Field decoding with pydantic's rules, as Mia's models declare them (`extra='forbid'`, `allow_inf_nan=False`).
//!
//! Lax fields coerce as pydantic 2 does for JSON-shaped Python values: an `int` field takes a bool or an
//! integral float in (-2^63, 2^63); a `float` field takes an int or a bool; a `Literal` of ints takes an equal
//! int, float or bool. Strict fields take only their own type, except that a strict float takes an int. A str
//! offered to a numeric field is Unsupported (pydantic parses number strings; Mia never writes them).
//! Defaults are not validated, so a default keeps its declared Python type when the document is dumped.

use crate::canonical::Value;

/// The outcome of a failed check: the model refuses the document, or only Python can decide.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fail {
    Refuse(String),
    Unsupported(String),
}

impl Fail {
    /// Prefixes a refusal with the location it was found at.
    pub fn at(self, place: &str) -> Fail {
        match self {
            Fail::Refuse(message) => Fail::Refuse(format!("{place}.{message}")),
            other => other,
        }
    }
}

pub type R<T> = Result<T, Fail>;

pub fn refuse<T>(message: impl Into<String>) -> R<T> {
    Err(Fail::Refuse(message.into()))
}

pub fn unsupported<T>(message: impl Into<String>) -> R<T> {
    Err(Fail::Unsupported(message.into()))
}

/// An object's fields, read once each; anything left over is an extra field (`extra='forbid'`).
pub struct Obj<'a> {
    entries: &'a [(String, Value)],
    used: u64,
    many: Vec<bool>,
}

impl<'a> Obj<'a> {
    pub fn new(value: &'a Value) -> R<Obj<'a>> {
        match value {
            Value::Object(entries) => Ok(Obj { entries, used: 0, many: if entries.len() > 64 { vec![false; entries.len()] } else { Vec::new() } }),
            _ => refuse("Input should be a valid dictionary or instance of the model"),
        }
    }

    fn mark(&mut self, index: usize) {
        if self.many.is_empty() {
            self.used |= 1 << index;
        } else {
            self.many[index] = true;
        }
    }

    /// The value of `key`, if present.
    pub fn get(&mut self, key: &str) -> Option<&'a Value> {
        let index = self.entries.iter().position(|(name, _)| name == key)?;
        self.mark(index);
        Some(&self.entries[index].1)
    }

    pub fn req(&mut self, key: &str) -> R<&'a Value> {
        self.get(key).ok_or_else(|| Fail::Refuse(format!("{key}: Field required")))
    }

    /// A required field decoded by `decode`.
    pub fn field<T>(&mut self, key: &str, decode: impl FnOnce(&'a Value) -> R<T>) -> R<T> {
        let value = self.req(key)?;
        decode(value).map_err(|e| e.at(key))
    }

    /// An optional field decoded by `decode`, or `default`.
    pub fn or<T>(&mut self, key: &str, default: T, decode: impl FnOnce(&'a Value) -> R<T>) -> R<T> {
        match self.get(key) {
            Some(value) => decode(value).map_err(|e| e.at(key)),
            None => Ok(default),
        }
    }

    /// Refuses fields the model does not declare.
    pub fn finish(self) -> R<()> {
        for (index, (name, _)) in self.entries.iter().enumerate() {
            let used = if self.many.is_empty() { self.used & (1 << index) != 0 } else { self.many[index] };
            if !used {
                return refuse(format!("{name}: Extra inputs are not permitted"));
            }
        }
        Ok(())
    }
}

/// Starts a model: the object, with its decoding closure applied, then the extra-field check.
pub fn model<'a, T>(value: &'a Value, decode: impl FnOnce(&mut Obj<'a>) -> R<T>) -> R<T> {
    let mut object = Obj::new(value)?;
    let result = decode(&mut object)?;
    object.finish()?;
    Ok(result)
}

// ---- scalars -----------------------------------------------------------------------------------------------------

pub fn float(value: &Value) -> R<f64> {
    match value {
        Value::Float(v) => Ok(*v),
        Value::Int(v) => int_to_float(*v),
        Value::Bool(b) => Ok(if *b { 1.0 } else { 0.0 }),
        Value::Str(s) => number_text(s),
        _ => refuse("Input should be a valid number"),
    }
}

pub fn strict_float(value: &Value) -> R<f64> {
    match value {
        Value::Float(v) => Ok(*v),
        Value::Int(v) => int_to_float(*v),
        _ => refuse("Input should be a valid number"),
    }
}

fn int_to_float(v: i128) -> R<f64> {
    // Python's float(int) rounds half-even, as Rust's conversion does.
    let f = v as f64;
    if f.is_finite() { Ok(f) } else { refuse("Input should be a finite number") }
}

const TWO_63: f64 = 9_223_372_036_854_775_808.0;

pub fn int(value: &Value) -> R<i128> {
    match value {
        Value::Int(v) => Ok(*v),
        Value::Bool(b) => Ok(*b as i128),
        Value::Float(v) => {
            if v.fract() != 0.0 {
                refuse("Input should be a valid integer, got a number with a fractional part")
            } else if *v > -TWO_63 && *v < TWO_63 {
                Ok(*v as i128)
            } else {
                refuse("Input should be a valid integer")
            }
        }
        Value::Str(s) => number_text(s),
        _ => refuse("Input should be a valid integer"),
    }
}

/// A number given as a string: pydantic parses it in lax mode, which Mia leaves to Python; text without a digit
/// is no number (`inf` and `nan` are refused as non-finite).
fn number_text<T>(text: &str) -> R<T> {
    if text.bytes().any(|b| b.is_ascii_digit()) {
        unsupported("a number given as a string")
    } else {
        refuse("Input should be a valid number, unable to parse string as a number")
    }
}

pub fn strict_int(value: &Value) -> R<i128> {
    match value {
        Value::Int(v) => Ok(*v),
        _ => refuse("Input should be a valid integer"),
    }
}

pub fn string(value: &Value) -> R<String> {
    match value {
        Value::Str(s) => Ok(s.clone()),
        _ => refuse("Input should be a valid string"),
    }
}

pub fn boolean(value: &Value) -> R<bool> {
    match value {
        Value::Bool(b) => Ok(*b),
        Value::Int(0) => Ok(false),
        Value::Int(1) => Ok(true),
        Value::Float(v) if *v == 0.0 => Ok(false),
        Value::Float(v) if *v == 1.0 => Ok(true),
        Value::Str(_) => unsupported("a boolean given as a string"),
        _ => refuse("Input should be a valid boolean"),
    }
}

/// `Literal[...]` of strings: the value itself.
pub fn choice(value: &Value, options: &[&str]) -> R<String> {
    match value {
        Value::Str(s) if options.contains(&s.as_str()) => Ok(s.clone()),
        _ => refuse(format!("Input should be {}", options.join(", "))),
    }
}

/// `Literal[...]` of ints: an equal int, float or bool, dumped as the int.
pub fn int_choice(value: &Value, options: &[i128]) -> R<i128> {
    let candidate = match value {
        Value::Int(v) => Some(*v),
        Value::Bool(b) => Some(*b as i128),
        Value::Float(v) if v.fract() == 0.0 && v.abs() < 1e30 => Some(*v as i128),
        _ => None,
    };
    match candidate {
        Some(v) if options.contains(&v) => Ok(v),
        _ => refuse(format!("Input should be one of {options:?}")),
    }
}

pub fn list<'a, T>(value: &'a Value, mut item: impl FnMut(&'a Value) -> R<T>) -> R<Vec<T>> {
    match value {
        Value::List(items) => items.iter().enumerate().map(|(i, v)| item(v).map_err(|e| e.at(&i.to_string()))).collect(),
        _ => refuse("Input should be a valid list"),
    }
}

/// `dict[str, T]` in entry order.
pub fn dict<'a, T>(value: &'a Value, mut item: impl FnMut(&'a Value) -> R<T>) -> R<Vec<(String, T)>> {
    match value {
        Value::Object(entries) => entries.iter().map(|(k, v)| Ok((k.clone(), item(v).map_err(|e| e.at(k))?))).collect(),
        _ => refuse("Input should be a valid dictionary"),
    }
}

pub fn optional<'a, T>(value: &'a Value, decode: impl FnOnce(&'a Value) -> R<T>) -> R<Option<T>> {
    match value {
        Value::Null => Ok(None),
        other => decode(other).map(Some),
    }
}

// ---- constraints --------------------------------------------------------------------------------------------------

pub fn ge(v: f64, limit: f64) -> R<f64> {
    if v >= limit { Ok(v) } else { refuse(format!("Input should be greater than or equal to {limit}")) }
}

pub fn gt(v: f64, limit: f64) -> R<f64> {
    if v > limit { Ok(v) } else { refuse(format!("Input should be greater than {limit}")) }
}

pub fn le(v: f64, limit: f64) -> R<f64> {
    if v <= limit { Ok(v) } else { refuse(format!("Input should be less than or equal to {limit}")) }
}

pub fn lt(v: f64, limit: f64) -> R<f64> {
    if v < limit { Ok(v) } else { refuse(format!("Input should be less than {limit}")) }
}

/// A float in [lo, hi].
pub fn within(v: f64, lo: f64, hi: f64) -> R<f64> {
    ge(v, lo).and_then(|v| le(v, hi))
}

/// An int in [lo, hi].
pub fn int_within(v: i128, lo: i128, hi: i128) -> R<i128> {
    if v < lo {
        refuse(format!("Input should be greater than or equal to {lo}"))
    } else if v > hi {
        refuse(format!("Input should be less than or equal to {hi}"))
    } else {
        Ok(v)
    }
}

/// A str of `min..=max` code points.
pub fn length(s: String, min: usize, max: usize) -> R<String> {
    let n = s.chars().count();
    if n < min {
        refuse(format!("String should have at least {min} character"))
    } else if n > max {
        refuse(format!("String should have at most {max} characters"))
    } else {
        Ok(s)
    }
}

pub fn items<T>(v: Vec<T>, min: usize, max: usize) -> R<Vec<T>> {
    if v.len() < min {
        refuse(format!("List should have at least {min} item"))
    } else if v.len() > max {
        refuse(format!("List should have at most {max} items"))
    } else {
        Ok(v)
    }
}

/// A str that fully matches `pattern` (one of Mia's identity patterns).
pub fn matching(s: String, pattern: fn(&str) -> bool, name: &str) -> R<String> {
    if pattern(&s) { Ok(s) } else { refuse(format!("String should match pattern of {name}")) }
}

// ---- Mia's patterns (pydantic uses the regex crate: `$` is the end of the text) ---------------------------------

fn alnum(c: u8) -> bool {
    c.is_ascii_alphanumeric()
}

/// `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$`
pub fn entity_id(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 96 && alnum(b[0]) && b[1..].iter().all(|&c| alnum(c) || c == b'_' || c == b'-')
}

/// `^[0-9a-f]{64}$`
pub fn sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

/// `^[a-z][a-z0-9-]{0,47}$`
pub fn slug(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 48 && b[0].is_ascii_lowercase() && b[1..].iter().all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

/// `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`
pub fn owner(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 64 && alnum(b[0]) && b[1..].iter().all(|&c| alnum(c) || c == b'_' || c == b'-')
}

/// `^[1-9][0-9]?/(1|2|4|8|16|32)$`
pub fn meter_text(s: &str) -> bool {
    let Some((n, d)) = s.split_once('/') else { return false };
    let nb = n.as_bytes();
    let numerator = matches!(nb.len(), 1 | 2) && (b'1'..=b'9').contains(&nb[0]) && nb[1..].iter().all(u8::is_ascii_digit);
    numerator && matches!(d, "1" | "2" | "4" | "8" | "16" | "32")
}

/// `^(recording|sample)-[0-9a-f]{64}$`
pub fn audio_asset(s: &str) -> bool {
    s.strip_prefix("recording-").or_else(|| s.strip_prefix("sample-")).is_some_and(sha256)
}

/// `^[A-G](bb|b|##|#)?$`
pub fn tonic(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && (b'A'..=b'G').contains(&b[0]) && matches!(&s[1..], "" | "bb" | "b" | "##" | "#")
}

// ---- dumping -----------------------------------------------------------------------------------------------------

/// An object being dumped, in field order (canonical JSON sorts it later).
#[derive(Default)]
pub struct Out(pub Vec<(String, Value)>);

impl Out {
    pub fn new() -> Out {
        Out(Vec::with_capacity(8))
    }

    pub fn put(&mut self, key: &str, value: Value) -> &mut Out {
        self.0.push((key.to_string(), value));
        self
    }

    pub fn float(&mut self, key: &str, v: f64) -> &mut Out {
        self.put(key, Value::Float(v))
    }

    pub fn int(&mut self, key: &str, v: i128) -> &mut Out {
        self.put(key, Value::Int(v))
    }

    pub fn str(&mut self, key: &str, v: &str) -> &mut Out {
        self.put(key, Value::Str(v.to_string()))
    }

    pub fn done(&mut self) -> Value {
        Value::Object(std::mem::take(&mut self.0))
    }
}

/// A number as Python holds it: a declared default keeps its int form, a validated value is a float.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Num {
    Int(i128),
    Float(f64),
}

impl Num {
    pub fn get(self) -> f64 {
        match self {
            Num::Int(v) => v as f64,
            Num::Float(v) => v,
        }
    }

    pub fn value(self) -> Value {
        match self {
            Num::Int(v) => Value::Int(v),
            Num::Float(v) => Value::Float(v),
        }
    }
}

pub fn strs(items: &[String]) -> Value {
    Value::List(items.iter().map(|s| Value::Str(s.clone())).collect())
}

pub fn opt_str(v: &Option<String>) -> Value {
    v.as_ref().map_or(Value::Null, |s| Value::Str(s.clone()))
}
