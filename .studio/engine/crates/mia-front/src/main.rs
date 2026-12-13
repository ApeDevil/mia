// SPDX-License-Identifier: GPL-3.0-or-later
//! `mia-front`: Mia's service front (#114, roadmap S4; docs/architecture/service-front.md).
//!
//! The front is the process the browser, the command line and local clients talk to. It owns the loopback HTTP
//! port and a Unix socket (`$XDG_RUNTIME_DIR/mia/mia.sock`, mode 0600, per-client tokens with the scopes `read`,
//! `edit` and `render`), admits connections, serves the static interface and the session itself, and passes every
//! other request unchanged to the Python operation server, which it starts as its worker on a private loopback
//! port and supervises. Operations, locks, the job queue and the event stream stay in that worker until they are
//! ported, so results and refusals are byte for byte the ones the Python server gives.
//!
//! Usage: `mia-front --port PORT [--socket PATH | --no-socket] -- COMMAND [ARGS...]`. The worker command gets
//! `--port WORKER_PORT` appended and `MIA_PUBLIC_PORT`, `MIA_BIND_ADDRESS=127.0.0.1` and `MIA_FRONT=1` in its
//! environment; its standard input is a pipe that closes when the front ends.

mod clients;
mod http;
mod routes;

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use routes::{Front, Ready};

const STARTUP: Duration = Duration::from_secs(60);

static WORKER_PID: AtomicI32 = AtomicI32::new(0);

unsafe extern "C" {
    fn signal(signum: i32, handler: usize) -> usize;
    fn kill(pid: i32, sig: i32) -> i32;
    fn _exit(status: i32) -> !;
}

const SIGINT: i32 = 2;
const SIGTERM: i32 = 15;

extern "C" fn stop(signum: i32) {
    // Async-signal-safe only: pass the signal to the worker and end at once (its pipe closes too).
    let pid = WORKER_PID.load(Ordering::SeqCst);
    unsafe {
        if pid > 0 {
            kill(pid, SIGTERM);
        }
        _exit(128 + signum);
    }
}

struct Options {
    port: u16,
    bind: String,
    socket: Option<PathBuf>,
    command: Vec<String>,
}

fn options() -> Result<Options, String> {
    let mut args = std::env::args().skip(1);
    let (mut port, mut socket, mut no_socket, mut command) = (None, None, false, Vec::new());
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--port" => port = args.next().and_then(|v| v.parse::<u16>().ok()),
            "--socket" => socket = args.next().map(PathBuf::from),
            "--no-socket" => no_socket = true,
            "--" => {
                command = args.by_ref().collect();
            }
            other => return Err(format!("unknown argument {other}")),
        }
    }
    let port = port.filter(|p| *p >= 1024).ok_or("Use --port with a port between 1024 and 65535")?;
    if command.is_empty() {
        return Err("name the worker command after --".into());
    }
    // As the Python server: loopback, or inside the container its own interface, which the launcher publishes
    // only on the host's loopback. No other bind (remote access is decision D4).
    let requested = std::env::var("MIA_BIND_ADDRESS").unwrap_or_else(|_| "127.0.0.1".into());
    let bind = if requested == "127.0.0.1" || (requested == "0.0.0.0" && std::env::var("MIA_CONTAINER").as_deref() == Ok("1")) {
        requested
    } else {
        return Err(format!("MIA_BIND_ADDRESS {requested} is not allowed: the front listens on loopback only"));
    };
    let socket = if no_socket {
        None
    } else {
        socket.or_else(|| std::env::var_os("XDG_RUNTIME_DIR").filter(|v| !v.is_empty()).map(|d| PathBuf::from(d).join("mia/mia.sock")))
    };
    Ok(Options { port, bind, socket, command })
}

fn main() {
    let options = match options() {
        Ok(options) => options,
        Err(message) => {
            eprintln!("mia-front: {message}");
            std::process::exit(2);
        }
    };
    let started = Instant::now();
    let listener = match TcpListener::bind((options.bind.as_str(), options.port)) {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("mia-front: cannot listen on {}:{}: {error}", options.bind, options.port);
            std::process::exit(1);
        }
    };
    let socket = options.socket.as_deref().and_then(|path| match bind_socket(path) {
        Ok(listener) => Some(listener),
        Err(error) => {
            eprintln!("mia-front: no client socket at {}: {error}", path.display());
            None
        }
    });
    let worker_port = match TcpListener::bind("127.0.0.1:0").and_then(|l| l.local_addr()) {
        Ok(address) => address.port(),
        Err(error) => {
            eprintln!("mia-front: no free loopback port for the worker: {error}");
            std::process::exit(1);
        }
    };
    let mut child = match Command::new(&options.command[0])
        .args(&options.command[1..])
        .args(["--port", &worker_port.to_string()])
        .env("MIA_PUBLIC_PORT", options.port.to_string())
        .env("MIA_BIND_ADDRESS", "127.0.0.1")
        .env("MIA_FRONT", "1")
        .stdin(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            eprintln!("mia-front: cannot start the worker {}: {error}", options.command[0]);
            std::process::exit(1);
        }
    };
    WORKER_PID.store(child.id() as i32, Ordering::SeqCst);
    unsafe {
        signal(SIGTERM, stop as *const () as usize);
        signal(SIGINT, stop as *const () as usize);
    }
    // Kept open for the worker's lifetime: the worker ends when this pipe closes (the front died).
    let pipe = child.stdin.take();
    std::thread::Builder::new()
        .name("mia-front-supervisor".into())
        .spawn(move || {
            let status = child.wait();
            drop(pipe);
            let code = status.ok().and_then(|s| s.code()).unwrap_or(1);
            eprintln!("mia-front: the operation worker ended (status {code}); stopping");
            std::process::exit(if code == 0 { 1 } else { code });
        })
        .expect("supervisor thread");

    let front = Arc::new(Front { public_port: options.port, worker: SocketAddr::from(([127, 0, 0, 1], worker_port)), ready: OnceLock::new(), active: Default::default() });
    {
        let front = front.clone();
        std::thread::Builder::new().name("mia-front-tcp".into()).spawn(move || accept_tcp(listener, front)).expect("tcp thread");
    }
    if let Some(socket) = socket {
        let front = front.clone();
        std::thread::Builder::new().name("mia-front-socket".into()).spawn(move || accept_unix(socket, front)).expect("socket thread");
    }
    match wait_ready(&front) {
        Ok(ready) => {
            let _ = front.ready.set(ready);
            println!("Mia front: ready in {:.3} s (worker on 127.0.0.1:{worker_port}{})", started.elapsed().as_secs_f64(),
                     options.socket.as_deref().map(|p| format!(", clients at {}", p.display())).unwrap_or_default());
            let _ = std::io::stdout().flush();
        }
        Err(message) => {
            eprintln!("mia-front: {message}");
            stop_worker_and_exit(1);
        }
    }
    loop {
        std::thread::park();
    }
}

fn stop_worker_and_exit(code: i32) -> ! {
    let pid = WORKER_PID.load(Ordering::SeqCst);
    if pid > 0 {
        unsafe {
            kill(pid, SIGTERM);
        }
    }
    std::process::exit(code);
}

/// The client socket in a folder only this user can enter, the socket itself 0600. A socket left by an ended
/// front is replaced; one that still answers is not.
fn bind_socket(path: &Path) -> std::io::Result<UnixListener> {
    if let Some(folder) = path.parent() {
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(folder)?;
        std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700))?;
    }
    if path.exists() {
        if UnixStream::connect(path).is_ok() {
            return Err(std::io::Error::new(std::io::ErrorKind::AddrInUse, "another Mia front answers there"));
        }
        std::fs::remove_file(path)?;
    }
    let listener = UnixListener::bind(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

fn accept_tcp(listener: TcpListener, front: Arc<Front>) {
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        let _ = stream.set_nodelay(true);
        front.admit(stream, routes::Transport::Tcp);
    }
}

fn accept_unix(listener: UnixListener, front: Arc<Front>) {
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        front.admit(stream, routes::Transport::Socket);
    }
}

/// Waits for the worker's session and its route table (`/api/front`), then the front is ready.
fn wait_ready(front: &Front) -> Result<Ready, String> {
    let deadline = Instant::now() + STARTUP;
    let host = format!("127.0.0.1:{}", front.public_port);
    loop {
        if Instant::now() > deadline {
            return Err(format!("the operation worker did not become ready within {} s", STARTUP.as_secs()));
        }
        if let Ok((200, session)) = worker_get(front.worker, &host, "/api/session", None) {
            let value = mia_core::project::json::parse(&session).map_err(|e| format!("unreadable session: {e:?}"))?;
            let token = routes::text(&value, "token").ok_or("the worker's session has no token")?.to_string();
            let (status, table) = worker_get(front.worker, &host, "/api/front", Some(&token)).map_err(|e| format!("route table: {e}"))?;
            if status != 200 {
                return Err(format!("the worker refused its route table (HTTP {status})"));
            }
            let table = mia_core::project::json::parse(&table).map_err(|e| format!("unreadable route table: {e:?}"))?;
            return Ready::new(session, value, token, &table);
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

/// (status, body) of one GET to the worker.
fn worker_get(worker: SocketAddr, host: &str, path: &str, token: Option<&str>) -> std::io::Result<(u16, Vec<u8>)> {
    let mut stream = TcpStream::connect_timeout(&worker, Duration::from_millis(350))?;
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    let auth = token.map(|t| format!("X-Mia-Token: {t}\r\n")).unwrap_or_default();
    stream.write_all(format!("GET {path} HTTP/1.0\r\nHost: {host}\r\n{auth}\r\n").as_bytes())?;
    let mut data = Vec::new();
    stream.read_to_end(&mut data)?;
    let end = data.windows(4).position(|w| w == b"\r\n\r\n").ok_or_else(|| std::io::Error::other("incomplete answer"))?;
    let status = std::str::from_utf8(&data[..end]).ok().and_then(|h| h.split_whitespace().nth(1)).and_then(|s| s.parse().ok())
        .ok_or_else(|| std::io::Error::other("no status"))?;
    Ok((status, data[end + 4..].to_vec()))
}
