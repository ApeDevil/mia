// SPDX-License-Identifier: GPL-3.0-or-later
//! A JSON reader with the semantics of Python's `json.loads`, which is how Mia reads a project manifest.
//!
//! Integers stay integers and numbers with a fraction or exponent become floats; a key that occurs twice keeps
//! its last value at its first position. Inputs that Python reads into values the project model cannot hold
//! exactly (`NaN`, `Infinity`, numbers that overflow to infinity, integers beyond 128 bits, lone surrogates,
//! UTF-16/32 or invalid UTF-8 bytes, nesting past 500 levels) are [`Read::Unsupported`]: the caller lets Python
//! decide. Malformed JSON is [`Read::Invalid`], as Python raises `JSONDecodeError`.

use crate::canonical::Value;

/// Why a document could not be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Read {
    /// Python's json module refuses this document as well.
    Invalid(String),
    /// Python reads it, but into values outside what the native model reproduces.
    Unsupported(String),
}

const MAX_DEPTH: usize = 500;

/// Reads the bytes of a JSON document as `json.loads(bytes)` does.
pub fn parse(bytes: &[u8]) -> Result<Value, Read> {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    if bytes.first() == Some(&0) || bytes.get(1) == Some(&0) || bytes.starts_with(b"\xff\xfe") || bytes.starts_with(b"\xfe\xff") {
        return Err(Read::Unsupported("UTF-16 or UTF-32 document".into()));
    }
    let text = std::str::from_utf8(bytes).map_err(|_| Read::Unsupported("not valid UTF-8".into()))?;
    parse_str(text)
}

/// Reads a JSON document held as text, as `json.loads(str)` does (a leading U+FEFF is left to Python).
pub fn parse_str(text: &str) -> Result<Value, Read> {
    if text.starts_with('\u{feff}') {
        return Err(Read::Unsupported("text starts with a byte order mark".into()));
    }
    let mut reader = Reader { bytes: text.as_bytes(), at: 0 };
    reader.space();
    let value = reader.value(0)?;
    reader.space();
    if reader.at != reader.bytes.len() {
        return Err(reader.invalid("Extra data"));
    }
    Ok(value)
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn invalid(&self, what: &str) -> Read {
        Read::Invalid(format!("{what}: char {}", self.at))
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.at).copied()
    }

    fn space(&mut self) {
        while let Some(b' ' | b'\t' | b'\n' | b'\r') = self.peek() {
            self.at += 1;
        }
    }

    fn literal(&mut self, word: &[u8]) -> bool {
        if self.bytes[self.at..].starts_with(word) {
            self.at += word.len();
            true
        } else {
            false
        }
    }

    fn value(&mut self, depth: usize) -> Result<Value, Read> {
        if depth > MAX_DEPTH {
            return Err(Read::Unsupported("nesting too deep".into()));
        }
        match self.peek() {
            Some(b'{') => self.object(depth),
            Some(b'[') => self.array(depth),
            Some(b'"') => Ok(Value::Str(self.string()?)),
            Some(b'n') if self.literal(b"null") => Ok(Value::Null),
            Some(b't') if self.literal(b"true") => Ok(Value::Bool(true)),
            Some(b'f') if self.literal(b"false") => Ok(Value::Bool(false)),
            Some(b'N') if self.literal(b"NaN") => Err(Read::Unsupported("NaN".into())),
            Some(b'I') if self.literal(b"Infinity") => Err(Read::Unsupported("Infinity".into())),
            Some(b'-') if self.bytes[self.at..].starts_with(b"-Infinity") => Err(Read::Unsupported("-Infinity".into())),
            Some(b'-' | b'0'..=b'9') => self.number(),
            _ => Err(self.invalid("Expecting value")),
        }
    }

    fn object(&mut self, depth: usize) -> Result<Value, Read> {
        self.at += 1;
        let mut entries: Vec<(String, Value)> = Vec::new();
        self.space();
        if self.peek() == Some(b'}') {
            self.at += 1;
            return Ok(Value::Object(entries));
        }
        loop {
            if self.peek() != Some(b'"') {
                return Err(self.invalid("Expecting property name enclosed in double quotes"));
            }
            let key = self.string()?;
            self.space();
            if self.peek() != Some(b':') {
                return Err(self.invalid("Expecting ':' delimiter"));
            }
            self.at += 1;
            self.space();
            let value = self.value(depth + 1)?;
            match entries.iter_mut().find(|(name, _)| *name == key) {
                Some(entry) => entry.1 = value,
                None => entries.push((key, value)),
            }
            self.space();
            match self.peek() {
                Some(b',') => {
                    self.at += 1;
                    self.space();
                }
                Some(b'}') => {
                    self.at += 1;
                    return Ok(Value::Object(entries));
                }
                _ => return Err(self.invalid("Expecting ',' delimiter")),
            }
        }
    }

    fn array(&mut self, depth: usize) -> Result<Value, Read> {
        self.at += 1;
        let mut items = Vec::new();
        self.space();
        if self.peek() == Some(b']') {
            self.at += 1;
            return Ok(Value::List(items));
        }
        loop {
            items.push(self.value(depth + 1)?);
            self.space();
            match self.peek() {
                Some(b',') => {
                    self.at += 1;
                    self.space();
                }
                Some(b']') => {
                    self.at += 1;
                    return Ok(Value::List(items));
                }
                _ => return Err(self.invalid("Expecting ',' delimiter")),
            }
        }
    }

    fn digits(&mut self) -> usize {
        let start = self.at;
        while let Some(b'0'..=b'9') = self.peek() {
            self.at += 1;
        }
        self.at - start
    }

    /// `(-?(?:0|[1-9]\d*))(\.\d+)?([eE][-+]?\d+)?`, as Python's scanner matches it.
    fn number(&mut self) -> Result<Value, Read> {
        let start = self.at;
        if self.peek() == Some(b'-') {
            self.at += 1;
        }
        match self.peek() {
            Some(b'0') => self.at += 1,
            Some(b'1'..=b'9') => {
                self.digits();
            }
            _ => {
                self.at = start;
                return Err(self.invalid("Expecting value"));
            }
        }
        let mut float = false;
        if self.peek() == Some(b'.') && matches!(self.bytes.get(self.at + 1), Some(b'0'..=b'9')) {
            self.at += 1;
            self.digits();
            float = true;
        }
        if let Some(b'e' | b'E') = self.peek() {
            let mark = self.at;
            self.at += 1;
            if let Some(b'+' | b'-') = self.peek() {
                self.at += 1;
            }
            if self.digits() == 0 {
                self.at = mark;
            } else {
                float = true;
            }
        }
        let text = std::str::from_utf8(&self.bytes[start..self.at]).expect("ASCII number");
        if float {
            let value: f64 = text.parse().expect("a JSON number parses as f64");
            if !value.is_finite() {
                return Err(Read::Unsupported("number overflows to infinity".into()));
            }
            Ok(Value::Float(value))
        } else {
            text.parse::<i128>().map(Value::Int).map_err(|_| Read::Unsupported("integer beyond 128 bits".into()))
        }
    }

    fn hex4(&mut self) -> Result<u32, Read> {
        let digits = self.bytes.get(self.at..self.at + 4).ok_or_else(|| self.invalid("Invalid \\uXXXX escape"))?;
        let text = std::str::from_utf8(digits).map_err(|_| self.invalid("Invalid \\uXXXX escape"))?;
        if !text.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(self.invalid("Invalid \\uXXXX escape"));
        }
        self.at += 4;
        Ok(u32::from_str_radix(text, 16).expect("hex digits"))
    }

    fn string(&mut self) -> Result<String, Read> {
        self.at += 1;
        let mut out = String::new();
        loop {
            let start = self.at;
            while let Some(byte) = self.peek() {
                if byte == b'"' || byte == b'\\' || byte < 0x20 {
                    break;
                }
                self.at += 1;
            }
            out.push_str(std::str::from_utf8(&self.bytes[start..self.at]).expect("UTF-8 text"));
            match self.peek() {
                None => return Err(self.invalid("Unterminated string starting at")),
                Some(b'"') => {
                    self.at += 1;
                    return Ok(out);
                }
                Some(b'\\') => {
                    self.at += 1;
                    let Some(escape) = self.peek() else {
                        return Err(self.invalid("Unterminated string starting at"));
                    };
                    self.at += 1;
                    match escape {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let first = self.hex4()?;
                            let code = if (0xd800..0xdc00).contains(&first) && self.bytes[self.at..].starts_with(b"\\u") {
                                let mark = self.at;
                                self.at += 2;
                                let second = self.hex4()?;
                                if (0xdc00..0xe000).contains(&second) {
                                    0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00)
                                } else {
                                    self.at = mark;
                                    first
                                }
                            } else {
                                first
                            };
                            match char::from_u32(code) {
                                Some(c) => out.push(c),
                                None => return Err(Read::Unsupported("lone surrogate in a string".into())),
                            }
                        }
                        _ => {
                            self.at -= 2;
                            return Err(self.invalid("Invalid \\escape"));
                        }
                    }
                }
                Some(_) => return Err(self.invalid("Invalid control character at")),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_keep_python_types() {
        assert_eq!(parse(b"1").unwrap(), Value::Int(1));
        assert_eq!(parse(b"-0").unwrap(), Value::Int(0));
        assert_eq!(parse(b"1.0").unwrap(), Value::Float(1.0));
        assert_eq!(parse(b"1e2").unwrap(), Value::Float(100.0));
        assert!(matches!(parse(b"01"), Err(Read::Invalid(_))));
        assert!(matches!(parse(b"1."), Err(Read::Invalid(_))));
        assert!(matches!(parse(b"1e400"), Err(Read::Unsupported(_))));
        assert!(matches!(parse(b"NaN"), Err(Read::Unsupported(_))));
    }

    #[test]
    fn duplicate_keys_keep_the_last_value_at_the_first_position() {
        let value = parse(br#"{"a": 1, "b": 2, "a": 3}"#).unwrap();
        assert_eq!(value, Value::Object(vec![("a".into(), Value::Int(3)), ("b".into(), Value::Int(2))]));
    }

    #[test]
    fn strings_follow_python_escapes() {
        assert_eq!(parse(br#""\ud83c\udfb5 \u00fc""#).unwrap(), Value::Str("\u{1f3b5} \u{fc}".into()));
        assert!(matches!(parse(br#""\ud800""#), Err(Read::Unsupported(_))));
        assert!(matches!(parse(b"\"a\nb\""), Err(Read::Invalid(_))));
        assert!(matches!(parse(br#""\x""#), Err(Read::Invalid(_))));
        assert!(matches!(parse(b"\xef\xbb\xbf{}"), Ok(_)));
    }
}
