// SPDX-License-Identifier: GPL-3.0-or-later
//! Mia's sfizz host (#124, docs/architecture/sfizz-host.md): SFZ Instruments rendered in process through sfizz's C
//! API, with the call sequence of the ctypes adapter it replaces (tools/sfizz.py), so the PCM is bit-identical.
//!
//! The host opens the very library the ctypes adapter loads (the image's pinned sfizz 1.2.3 build, named by its
//! path), so the realization's library identity (its SHA-256) is unchanged and nothing here links sfizz at build
//! time: an image or a fallback installation without sfizz still builds this crate. Synthesis stays entirely in
//! upstream sfizz; the host only replaces Python's per-event and per-block calls with one native loop.
//!
//! The sequence, as tools/sfizz.py has always made it: create a synth, enable freewheeling, set the sample rate and
//! 512-frame blocks, load the SFZ text under its resolved path, then for each 512-frame block send every event that
//! falls inside it (delay relative to the block start), render the block into two reused channel buffers and copy
//! it out. The events arrive already ordered by the caller.

use std::collections::HashMap;
use std::ffi::{CStr, CString, c_char, c_float, c_int, c_void};
use std::sync::{Mutex, OnceLock};

/// The host's own identity, part of a realization request when the host renders (D2): changed whenever the
/// sequence of sfizz calls changes.
pub const HOST: &str = "mia-core sfizz host 1";
/// The block size of the ctypes adapter, which the host keeps.
pub const BLOCK: usize = 512;

/// What one event sends to sfizz.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Action {
    /// sfizz_send_note_off(delay, key, velocity)
    Off,
    /// sfizz_send_note_on(delay, key, velocity)
    On,
    /// sfizz_send_hd_note_on(delay, key, velocity as a float in 0..1)
    HdOn,
}

/// An event at an absolute frame of the render.
#[derive(Clone, Copy, Debug)]
pub struct Event {
    pub frame: i64,
    pub action: Action,
    pub key: i32,
    pub velocity: i32,
    /// The high-definition velocity (HdOn only), converted to C float as ctypes converts a Python float.
    pub hd: f64,
}

#[derive(Debug)]
pub enum Error {
    Library(String),
    Load(String),
    Text,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Library(message) => write!(f, "{message}"),
            Error::Load(path) => write!(f, "sfizz could not load {path}"),
            Error::Text => write!(f, "Invalid NUL in SFZ"),
        }
    }
}

type Synth = *mut c_void;

/// The sfizz 1.2.3 C API entries the host calls (sfizz.h).
struct Api {
    create_synth: unsafe extern "C" fn() -> Synth,
    free: unsafe extern "C" fn(Synth),
    enable_freewheeling: unsafe extern "C" fn(Synth),
    set_sample_rate: unsafe extern "C" fn(Synth, c_float),
    set_samples_per_block: unsafe extern "C" fn(Synth, c_int),
    load_string: unsafe extern "C" fn(Synth, *const c_char, *const c_char) -> bool,
    send_note_on: unsafe extern "C" fn(Synth, c_int, c_int, c_int),
    send_note_off: unsafe extern "C" fn(Synth, c_int, c_int, c_int),
    send_hd_note_on: unsafe extern "C" fn(Synth, c_int, c_int, c_float),
    render_block: unsafe extern "C" fn(Synth, *mut *mut c_float, c_int, c_int),
}

unsafe extern "C" {
    fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    fn dlerror() -> *mut c_char;
}

const RTLD_NOW: c_int = 2;

fn last_error() -> String {
    // SAFETY: dlerror returns NULL or a NUL-terminated message owned by libc.
    unsafe {
        let message = dlerror();
        if message.is_null() { "unknown error".into() } else { CStr::from_ptr(message).to_string_lossy().into_owned() }
    }
}

/// The API of the library at `library` (a path, or a name the dynamic loader resolves). A library stays loaded for
/// the life of the process, as ctypes keeps it; the same path is opened once.
fn api(library: &str) -> Result<&'static Api, Error> {
    static LOADED: OnceLock<Mutex<HashMap<String, &'static Api>>> = OnceLock::new();
    let mut loaded = LOADED.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    if let Some(api) = loaded.get(library) {
        return Ok(api);
    }
    let name = CString::new(library).map_err(|_| Error::Library("invalid sfizz library path".into()))?;
    // SAFETY: dlopen and dlsym receive NUL-terminated strings; each symbol is cast to its sfizz.h signature.
    let api = unsafe {
        let handle = dlopen(name.as_ptr(), RTLD_NOW);
        if handle.is_null() {
            return Err(Error::Library(format!("cannot open the sfizz library {library}: {}", last_error())));
        }
        macro_rules! symbol {
            ($name:literal) => {{
                let address = dlsym(handle, concat!($name, "\0").as_ptr().cast());
                if address.is_null() {
                    return Err(Error::Library(format!("{library} has no {}", $name)));
                }
                std::mem::transmute::<*mut c_void, _>(address)
            }};
        }
        Api {
            create_synth: symbol!("sfizz_create_synth"),
            free: symbol!("sfizz_free"),
            enable_freewheeling: symbol!("sfizz_enable_freewheeling"),
            set_sample_rate: symbol!("sfizz_set_sample_rate"),
            set_samples_per_block: symbol!("sfizz_set_samples_per_block"),
            load_string: symbol!("sfizz_load_string"),
            send_note_on: symbol!("sfizz_send_note_on"),
            send_note_off: symbol!("sfizz_send_note_off"),
            send_hd_note_on: symbol!("sfizz_send_hd_note_on"),
            render_block: symbol!("sfizz_render_block"),
        }
    };
    let api: &'static Api = Box::leak(Box::new(api));
    loaded.insert(library.to_string(), api);
    Ok(api)
}

/// Frees the synth however the render ends.
struct Instance<'a> {
    api: &'a Api,
    synth: Synth,
}

impl Drop for Instance<'_> {
    fn drop(&mut self) {
        // SAFETY: the synth was created by this API and is freed once.
        unsafe { (self.api.free)(self.synth) }
    }
}

/// Renders `frames` stereo frames of the SFZ `text`, loaded as if read from `path`, with `events` (ordered by the
/// caller): the two channels one after the other (channel-major), as the ctypes adapter's (2, frames) array.
pub fn render(library: &str, path: &[u8], text: &[u8], sample_rate: f64, frames: usize, events: &[Event])
              -> Result<Vec<f32>, Error> {
    let path_c = CString::new(path).map_err(|_| Error::Load(String::from_utf8_lossy(path).into_owned()))?;
    let text_c = CString::new(text).map_err(|_| Error::Text)?;
    let api = api(library)?;
    // SAFETY: every call receives the synth created here (freed by Instance's Drop) and buffers that outlive it.
    unsafe {
        let synth = (api.create_synth)();
        if synth.is_null() {
            return Err(Error::Library("sfizz could not create a synth".into()));
        }
        let instance = Instance { api, synth };
        (api.enable_freewheeling)(synth);
        (api.set_sample_rate)(synth, sample_rate as c_float);
        (api.set_samples_per_block)(synth, BLOCK as c_int);
        if !(api.load_string)(synth, path_c.as_ptr(), text_c.as_ptr()) {
            return Err(Error::Load(String::from_utf8_lossy(path).into_owned()));
        }
        let mut out = vec![0f32; 2 * frames];
        let mut left = vec![0f32; BLOCK];
        let mut right = vec![0f32; BLOCK];
        let mut next = 0;
        let mut start = 0;
        while start < frames {
            let size = BLOCK.min(frames - start);
            let end = (start + size) as i64;
            while next < events.len() && events[next].frame < end {
                let event = events[next];
                let delay = (event.frame - start as i64) as c_int;
                match event.action {
                    Action::HdOn => (api.send_hd_note_on)(synth, delay, event.key, event.hd as c_float),
                    Action::On => (api.send_note_on)(synth, delay, event.key, event.velocity),
                    Action::Off => (api.send_note_off)(synth, delay, event.key, event.velocity),
                }
                next += 1;
            }
            let mut channels = [left.as_mut_ptr(), right.as_mut_ptr()];
            (api.render_block)(synth, channels.as_mut_ptr(), 2, size as c_int);
            out[start..start + size].copy_from_slice(&left[..size]);
            out[frames + start..frames + start + size].copy_from_slice(&right[..size]);
            start += size;
        }
        drop(instance);
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_library_is_an_error_not_a_crash() {
        let error = render("/nonexistent/libsfizz.so", b"/x.sfz", b"<region> sample=*sine", 48000.0, 10, &[])
            .unwrap_err();
        assert!(matches!(error, Error::Library(_)), "{error}");
    }

    #[test]
    fn nul_in_the_text_is_refused_before_loading() {
        let error = render("/nonexistent/libsfizz.so", b"/x.sfz", b"<region>\0", 48000.0, 10, &[]).unwrap_err();
        assert!(matches!(error, Error::Text));
    }

    /// With MIA_SFIZZ_LIBRARY naming a sfizz build: a generated sine renders, is silent before its note and
    /// sounds after it, across block boundaries and a partial last block.
    #[test]
    fn renders_a_generated_sine_when_a_library_is_named() {
        let Ok(library) = std::env::var("MIA_SFIZZ_LIBRARY") else { return };
        let events = [Event { frame: 700, action: Action::On, key: 69, velocity: 100, hd: -1.0 },
                      Event { frame: 1500, action: Action::Off, key: 69, velocity: 0, hd: -1.0 }];
        let out = render(&library, b"/virtual/sine.sfz", b"<region> sample=*sine\n<control> hint_ram_based=1\n",
                         48000.0, 2000, &events).unwrap();
        assert_eq!(out.len(), 4000);
        assert!(out[..700].iter().all(|&s| s == 0.0));
        assert!(out[700..1500].iter().any(|&s| s != 0.0));
    }
}
