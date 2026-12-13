// SPDX-License-Identifier: GPL-3.0-or-later
//! The small part of HTTP/1.x the front needs: one request head per connection (every answer closes the
//! connection, as the Python server always has), Content-Length bodies, and plain responses.

use std::io::{self, Read, Write};

/// Longest request head the front reads (Python's server allows 64 KiB lines and 100 headers).
pub const MAX_HEAD: usize = 65536;

pub struct Request {
    /// The request head exactly as received, including the final blank line.
    pub head: Vec<u8>,
    /// Body bytes that arrived with the head.
    pub early: Vec<u8>,
    pub method: String,
    pub target: String,
    pub headers: Vec<(String, String)>,
}

impl Request {
    pub fn path(&self) -> &str {
        self.target.split(['?', '#']).next().unwrap_or("")
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
    }

    pub fn content_length(&self) -> Option<u64> {
        self.header("Content-Length").and_then(|v| v.trim().parse().ok())
    }

    /// The media type without parameters, lowercase (as Python's `get_content_type`).
    pub fn content_type(&self) -> String {
        self.header("Content-Type").unwrap_or("").split(';').next().unwrap_or("").trim().to_ascii_lowercase()
    }
}

pub enum Head {
    Request(Request),
    /// The client closed or sent nothing parseable.
    Closed,
    Malformed,
}

/// Reads one request head (and whatever part of the body came with it).
pub fn read_head(stream: &mut impl Read) -> Head {
    let mut data = Vec::with_capacity(2048);
    let mut chunk = [0u8; 8192];
    let end = loop {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return Head::Closed,
            Ok(n) => data.extend_from_slice(&chunk[..n]),
        }
        let from = data.len().saturating_sub(8192 + 3);
        if let Some(at) = data[from..].windows(4).position(|w| w == b"\r\n\r\n") {
            break from + at + 4;
        }
        if data.len() > MAX_HEAD {
            return Head::Malformed;
        }
    };
    let early = data.split_off(end);
    let Ok(text) = std::str::from_utf8(&data) else { return Head::Malformed };
    let mut lines = text.split("\r\n");
    let mut first = lines.next().unwrap_or("").split(' ');
    let (Some(method), Some(target), Some(version)) = (first.next(), first.next(), first.next()) else { return Head::Malformed };
    if !version.starts_with("HTTP/") || method.is_empty() || !target.starts_with('/') {
        return Head::Malformed;
    }
    let mut headers = Vec::new();
    for line in lines.filter(|l| !l.is_empty()) {
        let Some((key, value)) = line.split_once(':') else { return Head::Malformed };
        headers.push((key.trim().to_string(), value.trim().to_string()));
    }
    Head::Request(Request { method: method.into(), target: target.into(), headers, head: data, early })
}

pub fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        206 => "Partial Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        503 => "Service Unavailable",
        _ => "Error",
    }
}

/// A JSON string literal of `text`, escaped as Python's `json.dumps` escapes it (ASCII only).
pub fn json_string(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for unit in text.encode_utf16() {
        match unit {
            0x22 => out.push_str("\\\""),
            0x5c => out.push_str("\\\\"),
            0x0a => out.push_str("\\n"),
            0x0d => out.push_str("\\r"),
            0x09 => out.push_str("\\t"),
            0x08 => out.push_str("\\b"),
            0x0c => out.push_str("\\f"),
            0x20..=0x7e => out.push(unit as u8 as char),
            _ => out.push_str(&format!("\\u{unit:04x}")),
        }
    }
    out.push('"');
    out
}

/// `{"error": message}` or `{"error": message, "refusal": refusal}`, as the Python server writes them.
pub fn error_body(message: &str, refusal: Option<&str>) -> Vec<u8> {
    match refusal {
        Some(refusal) => format!("{{\"error\": {}, \"refusal\": {}}}", json_string(message), json_string(refusal)),
        None => format!("{{\"error\": {}}}", json_string(message)),
    }
    .into_bytes()
}

/// A JSON answer with the Python server's headers (`response` in tools/mia_http.py).
pub fn send_json(stream: &mut impl Write, status: u16, body: &[u8], csp: &str) -> io::Result<()> {
    let head = format!(
        "HTTP/1.0 {status} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nContent-Security-Policy: {csp}\r\n\r\n",
        reason(status),
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

/// The admission refusal, byte for byte the Python pool's (`BUSY` in tools/mia_http.py).
pub fn send_busy(stream: &mut impl Write, message: &str) -> io::Result<()> {
    let body = format!("{{\"error\": {}, \"refusal\": \"busy\"}}", json_string(message));
    let head = format!(
        "HTTP/1.0 503 Service Unavailable\r\nContent-Type: application/json\r\nRetry-After: 1\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}

/// A satisfiable byte range of a file of `size` bytes, as tools/mia_http.py reads `Range: bytes=a-b`. `None` when
/// the header is malformed or unsatisfiable (the worker then answers, with its own 416).
pub fn range(header: &str, size: u64) -> Option<(u64, u64)> {
    let spec = header.strip_prefix("bytes=")?;
    let (lower, upper) = spec.split_once('-')?;
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if !digits(lower) || !digits(upper) || (lower.is_empty() && upper.is_empty()) {
        return None;
    }
    let last = size.checked_sub(1)?;
    let (start, end) = if !lower.is_empty() {
        let start: u64 = lower.parse().ok()?;
        let end = if upper.is_empty() { last } else { last.min(upper.parse().ok()?) };
        (start, end)
    } else {
        (size.saturating_sub(upper.parse().ok()?), last)
    };
    (start <= end).then_some((start, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_head_and_keeps_early_body() {
        let raw = b"POST /api/operation?x=1 HTTP/1.1\r\nHost: 127.0.0.1:8765\r\ncontent-length: 4\r\nContent-Type: application/json; charset=utf-8\r\n\r\n{}{}";
        let Head::Request(request) = read_head(&mut &raw[..]) else { panic!("not parsed") };
        assert_eq!(request.method, "POST");
        assert_eq!(request.path(), "/api/operation");
        assert_eq!(request.header("Host"), Some("127.0.0.1:8765"));
        assert_eq!(request.content_length(), Some(4));
        assert_eq!(request.content_type(), "application/json");
        assert_eq!(request.early, b"{}{}");
        assert!(request.head.ends_with(b"\r\n\r\n"));
    }

    #[test]
    fn refuses_garbage() {
        assert!(matches!(read_head(&mut &b"hello\r\n\r\n"[..]), Head::Malformed));
        assert!(matches!(read_head(&mut &b""[..]), Head::Closed));
    }

    #[test]
    fn ranges_as_the_python_server() {
        assert_eq!(range("bytes=0-", 10), Some((0, 9)));
        assert_eq!(range("bytes=2-4", 10), Some((2, 4)));
        assert_eq!(range("bytes=2-40", 10), Some((2, 9)));
        assert_eq!(range("bytes=-3", 10), Some((7, 9)));
        assert_eq!(range("bytes=-30", 10), Some((0, 9)));
        assert_eq!(range("bytes=5-2", 10), None);
        assert_eq!(range("bytes=-", 10), None);
        assert_eq!(range("items=0-1", 10), None);
        assert_eq!(range("bytes=0-1", 0), None);
    }

    #[test]
    fn json_strings_as_python_writes_them() {
        assert_eq!(json_string("a\"b\\c\n"), "\"a\\\"b\\\\c\\n\"");
        assert_eq!(json_string("café ♪"), "\"caf\\u00e9 \\u266a\"");
        assert_eq!(json_string("𝄞"), "\"\\ud834\\udd1e\"");
        assert_eq!(error_body("x", Some("busy")), b"{\"error\": \"x\", \"refusal\": \"busy\"}");
    }
}
