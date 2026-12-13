// SPDX-License-Identifier: GPL-3.0-or-later
//! What the front answers itself, what it passes to the operation worker, and what it refuses.

use crate::clients::{self, Client, Registry, field};
use crate::http::{self, Head, Request};
use mia_core::canonical::{Value, canonical};
use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

/// Connections served at once; past it a connection gets the pool's immediate `busy` answer (the worker behind
/// keeps its own pool of 24 threads and queue of 48, #83).
pub const MAX_CONNECTIONS: usize = 96;
/// Longest wait for the next byte of a request head or body from a client.
const CLIENT_TIMEOUT: Duration = Duration::from_secs(60);
/// The Python server's bound for an operation request.
const MAX_OPERATION: u64 = 65536;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Transport {
    /// The loopback port: the browser and the command line, with the per-launch session token.
    Tcp,
    /// The Unix socket: local clients with their own tokens and scopes.
    Socket,
}

pub struct StaticFile {
    pub file: PathBuf,
    pub kind: String,
}

/// Everything the front learns from the worker once it is ready.
pub struct Ready {
    /// The session document as the worker answers it (for the loopback port).
    session: Vec<u8>,
    /// The same document without the token (for socket clients, who never receive the session token).
    session_value: Value,
    token: String,
    csp: String,
    files: HashMap<String, StaticFile>,
    /// Operation name -> scope (`read`, `edit` or `render`), from each operation's declared effect.
    scopes: HashMap<String, String>,
    clients: Registry,
}

pub fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    match field(value, key) {
        Some(Value::Str(s)) => Some(s),
        _ => None,
    }
}

impl Ready {
    pub fn new(session: Vec<u8>, mut session_value: Value, token: String, table: &Value) -> Result<Ready, String> {
        let csp = text(table, "csp").ok_or("route table without csp")?.to_string();
        let mut files = HashMap::new();
        if let Some(Value::Object(entries)) = field(table, "static") {
            for (route, entry) in entries {
                let (Some(file), Some(kind)) = (text(entry, "file"), text(entry, "type")) else { continue };
                files.insert(route.clone(), StaticFile { file: PathBuf::from(file), kind: kind.to_string() });
            }
        }
        let mut scopes = HashMap::new();
        if let Some(Value::Object(entries)) = field(table, "scopes") {
            for (operation, scope) in entries {
                if let Value::Str(scope) = scope {
                    scopes.insert(operation.clone(), scope.clone());
                }
            }
        }
        let clients = Registry::new(PathBuf::from(text(table, "clients").ok_or("route table without clients")?));
        if let Value::Object(entries) = &mut session_value {
            entries.retain(|(key, _)| key != "token");
        }
        Ok(Ready { session, session_value, token, csp, files, scopes, clients })
    }

    /// The scope an operation needs. Unknown names need `edit` (the worker refuses them anyway).
    fn scope(&self, operation: &str) -> &str {
        self.scopes.get(operation).map(String::as_str).unwrap_or("edit")
    }
}

pub struct Front {
    pub public_port: u16,
    pub worker: SocketAddr,
    pub ready: OnceLock<Ready>,
    pub active: Arc<AtomicUsize>,
}

/// A client connection of either kind.
pub trait Stream: Read + Write + Send + 'static {
    fn set_timeout(&self, timeout: Option<Duration>);
    fn finish(&self);
}

impl Stream for TcpStream {
    fn set_timeout(&self, timeout: Option<Duration>) {
        let _ = self.set_read_timeout(timeout);
    }
    fn finish(&self) {
        let _ = self.shutdown(std::net::Shutdown::Both);
    }
}

impl Stream for UnixStream {
    fn set_timeout(&self, timeout: Option<Duration>) {
        let _ = self.set_read_timeout(timeout);
    }
    fn finish(&self) {
        let _ = self.shutdown(std::net::Shutdown::Both);
    }
}

struct Slot(Arc<AtomicUsize>);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Front {
    /// Admission: one thread per connection up to MAX_CONNECTIONS, else an immediate `busy`.
    pub fn admit<S: Stream>(self: &Arc<Self>, mut stream: S, transport: Transport) {
        if self.active.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
            self.active.fetch_sub(1, Ordering::SeqCst);
            stream.set_timeout(Some(Duration::from_millis(50)));
            let mut sink = [0u8; 65536];
            let _ = stream.read(&mut sink);
            let _ = http::send_busy(&mut stream, "busy: Mia is answering too many requests at once. Try again in a moment.");
            stream.finish();
            return;
        }
        let slot = Slot(self.active.clone());
        let front = self.clone();
        let spawned = std::thread::Builder::new().name("mia-front-request".into()).spawn(move || {
            let _slot = slot;
            front.serve(stream, transport);
        });
        if spawned.is_err() {
            eprintln!("mia-front: could not start a request thread");
        }
    }

    fn serve<S: Stream>(&self, mut stream: S, transport: Transport) {
        stream.set_timeout(Some(CLIENT_TIMEOUT));
        let request = match http::read_head(&mut stream) {
            Head::Request(request) => request,
            Head::Closed => return,
            Head::Malformed => {
                let _ = http::send_json(&mut stream, 400, &http::error_body("Malformed request", None), "default-src 'none'");
                stream.finish();
                return;
            }
        };
        let Some(ready) = self.ready.get() else {
            let _ = http::send_busy(&mut stream, "busy: Mia is starting. Try again in a moment.");
            stream.finish();
            return;
        };
        let _ = match transport {
            Transport::Tcp => self.loopback(&mut stream, ready, request),
            Transport::Socket => self.socket(&mut stream, ready, request),
        };
        stream.finish();
    }

    /// The loopback port: the same checks as the Python server, the static interface and the session here, and
    /// everything else passed unchanged to the worker (which checks Host, Origin and the token again).
    fn loopback<S: Stream>(&self, stream: &mut S, ready: &Ready, request: Request) -> io::Result<()> {
        if request.header("Host") != Some(&format!("127.0.0.1:{}", self.public_port)) {
            return http::send_json(stream, 403, &http::error_body("Use the printed loopback address", None), &ready.csp);
        }
        if request.method == "GET" {
            if request.path() == "/api/session" {
                return http::send_json(stream, 200, &ready.session, &ready.csp);
            }
            if let Some(file) = ready.files.get(request.path()) {
                if serve_file(stream, ready, file, request.header("Range"))? {
                    return Ok(());
                }
            }
        }
        let head = request.head.clone();
        self.relay(stream, &head, request)
    }

    /// The Unix socket: a client token and scope on every request; operations go to the worker as command-line
    /// requests with the session token, which socket clients never see.
    fn socket<S: Stream>(&self, stream: &mut S, ready: &Ready, request: Request) -> io::Result<()> {
        let token = request.header("Authorization").and_then(|v| v.strip_prefix("Bearer ")).unwrap_or("").trim();
        let Some(client) = ready.clients.find(token) else {
            return http::send_json(stream, 401, &http::error_body("Unknown client token. Add this client with mia client add.", Some("unauthorized")), &ready.csp);
        };
        let path = request.path().to_string();
        match (request.method.as_str(), path.as_str()) {
            ("GET", "/api/session") => {
                let mut value = ready.session_value.clone();
                if let Value::Object(entries) = &mut value {
                    let scopes = client.scopes.iter().map(|s| Value::Str(s.clone())).collect();
                    entries.push(("client".into(), Value::Object(vec![("name".into(), Value::Str(client.name.clone())), ("scopes".into(), Value::List(scopes))])));
                }
                let body = canonical(&value, false).unwrap_or_default();
                http::send_json(stream, 200, &body, &ready.csp)
            }
            ("POST", "/api/operation") => self.operation(stream, ready, &client, request),
            ("GET", _) => {
                if let Some(refusal) = refuse(&client, "read", "read Mia's state") {
                    return http::send_json(stream, 403, &refusal, &ready.csp);
                }
                if let Some(file) = ready.files.get(&path) {
                    if serve_file(stream, ready, file, request.header("Range"))? {
                        return Ok(());
                    }
                }
                let head = self.rewrite_head(&request, &[]);
                self.relay(stream, &head, request)
            }
            _ => http::send_json(stream, 403, &http::error_body("Operation requires the local Mia interface", None), &ready.csp),
        }
    }

    fn operation<S: Stream>(&self, stream: &mut S, ready: &Ready, client: &Client, request: Request) -> io::Result<()> {
        let length = request.content_length().unwrap_or(0);
        if !(1..=MAX_OPERATION).contains(&length) || request.content_type() != "application/json" {
            return http::send_json(stream, 400, &http::error_body("Expected a bounded JSON request", None), &ready.csp);
        }
        let mut body = request.early.clone();
        body.truncate(length as usize);
        if (body.len() as u64) < length {
            let mut rest = vec![0u8; length as usize - body.len()];
            stream.read_exact(&mut rest)?;
            body.extend_from_slice(&rest);
        }
        // The scope follows the operation's declared effect. A body the front cannot read (the worker may still
        // read it) needs every scope, so nothing runs that the client was not granted.
        let parsed = mia_core::project::json::parse(&body).ok();
        let operation = parsed.as_ref().and_then(|v| text(v, "operation"));
        let needed: Vec<&str> = match operation {
            Some(name) => vec![ready.scope(name)],
            None => clients::SCOPES.to_vec(),
        };
        for scope in needed {
            let action = match operation {
                Some(name) => format!("run {name}"),
                None => "send this request".into(),
            };
            if let Some(refusal) = refuse(client, scope, &action) {
                return http::send_json(stream, 403, &refusal, &ready.csp);
            }
        }
        let head = format!(
            "POST /api/operation HTTP/1.0\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {length}\r\nX-Mia-Token: {}\r\nX-Mia-Transport: cli\r\n\r\n",
            self.public_port, ready.token
        );
        let mut worker = self.connect(stream, ready)?;
        let mut whole = head.into_bytes();
        whole.extend_from_slice(&body);
        worker.write_all(&whole)?;
        copy_answer(&mut worker, stream)
    }

    /// A request head for the worker: the loopback Host, without the client's Authorization.
    fn rewrite_head(&self, request: &Request, extra: &[(&str, &str)]) -> Vec<u8> {
        let mut head = format!("{} {} HTTP/1.0\r\nHost: 127.0.0.1:{}\r\n", request.method, request.target, self.public_port);
        for (key, value) in &request.headers {
            if key.eq_ignore_ascii_case("Host") || key.eq_ignore_ascii_case("Authorization") || key.eq_ignore_ascii_case("X-Mia-Token") {
                continue;
            }
            head.push_str(&format!("{key}: {value}\r\n"));
        }
        for (key, value) in extra {
            head.push_str(&format!("{key}: {value}\r\n"));
        }
        head.push_str("\r\n");
        head.into_bytes()
    }

    fn connect<S: Stream>(&self, stream: &mut S, ready: &Ready) -> io::Result<TcpStream> {
        match TcpStream::connect_timeout(&self.worker, Duration::from_secs(2)) {
            Ok(worker) => {
                let _ = worker.set_nodelay(true);
                Ok(worker)
            }
            Err(error) => {
                let _ = http::send_json(stream, 503, &http::error_body("busy: Mia's operation worker is not answering. Try again in a moment.", Some("busy")), &ready.csp);
                Err(error)
            }
        }
    }

    /// Passes the request (head, then exactly Content-Length body bytes) to the worker and its answer back.
    fn relay<S: Stream>(&self, stream: &mut S, head: &[u8], request: Request) -> io::Result<()> {
        let ready = self.ready.get().expect("ready");
        let mut worker = self.connect(stream, ready)?;
        let length = request.content_length().unwrap_or(0);
        let mut sent = worker.write_all(head);
        if sent.is_ok() && length > 0 {
            let early = &request.early[..request.early.len().min(length as usize)];
            sent = worker.write_all(early);
            let remaining = length - early.len() as u64;
            if sent.is_ok() && remaining > 0 {
                sent = io::copy(&mut (&mut *stream).take(remaining), &mut worker).and_then(|n| {
                    if n < remaining { Err(io::Error::new(io::ErrorKind::UnexpectedEof, "request body ended early")) } else { Ok(()) }
                });
            }
        }
        // Even when the body could not be passed on, the worker may already have answered (for example a refusal
        // before it reads an upload): relay whatever it says.
        let _ = sent;
        let _ = worker.shutdown(std::net::Shutdown::Write);
        copy_answer(&mut worker, stream)
    }
}

/// Copies the worker's answer to the client until the worker closes (event streams included).
fn copy_answer<S: Stream>(worker: &mut TcpStream, stream: &mut S) -> io::Result<()> {
    let mut buffer = vec![0u8; 65536];
    loop {
        let n = match worker.read(&mut buffer) {
            Ok(0) => return stream.flush(),
            Ok(n) => n,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        stream.write_all(&buffer[..n])?;
        stream.flush()?;
    }
}

fn refuse(client: &Client, scope: &str, action: &str) -> Option<Vec<u8>> {
    (!client.allows(scope)).then(|| {
        http::error_body(&format!("The client {} may not {action}: it needs the {scope} scope.", client.name), Some("scope"))
    })
}

/// Serves an interface file as tools/mia_http.py's `file` does. Returns false (nothing sent) when the worker
/// should answer instead: an unreadable file or a Range the front does not satisfy.
fn serve_file<S: Stream>(stream: &mut S, ready: &Ready, file: &StaticFile, range: Option<&str>) -> io::Result<bool> {
    let Ok(mut handle) = std::fs::File::open(&file.file) else { return Ok(false) };
    let Ok(size) = handle.metadata().map(|m| m.len()) else { return Ok(false) };
    let (status, start, end) = match range {
        None => (200, 0, size.saturating_sub(1)),
        Some(header) => match http::range(header, size) {
            Some((start, end)) => (206, start, end),
            None => return Ok(false),
        },
    };
    let length = if size == 0 { 0 } else { end - start + 1 };
    let mut head = format!("HTTP/1.0 {status} {}\r\n", http::reason(status));
    if status == 206 {
        head.push_str(&format!("Content-Range: bytes {start}-{end}/{size}\r\n"));
    }
    head.push_str(&format!(
        "Accept-Ranges: bytes\r\nContent-Type: {}\r\nContent-Length: {length}\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: {}\r\n\r\n",
        file.kind, ready.csp
    ));
    stream.write_all(head.as_bytes())?;
    if start > 0 {
        io::Seek::seek(&mut handle, io::SeekFrom::Start(start))?;
    }
    io::copy(&mut handle.take(length), stream)?;
    stream.flush()?;
    Ok(true)
}
