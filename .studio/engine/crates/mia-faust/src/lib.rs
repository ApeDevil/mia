// SPDX-License-Identifier: GPL-3.0-or-later
//! Mia's libfaust host (docs/architecture/faust-host.md, #103): Faust programs compiled by the pinned libfaust's
//! LLVM JIT, kept in a process-wide cache by program digest, and rendered with DawDreamer 0.9.0's FaustProcessor
//! semantics so that realizations moved here keep their PCM bit for bit.
//!
//! * mono programs (native Graph Instrument voice and global programs): fixed blocks over float32 input signals;
//! * polyphonic programs (Faust Instruments): Faust's mydsp_poly driven by note-on/off at exact frames.
//!
//! The C++ shim (src/shim.cpp) sequences libfaust's calls; all DSP arithmetic is libfaust's generated code and
//! Faust's own headers. The Python binding (feature `python`) releases the GIL while compiling and rendering.

use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Version of the host's own contract (shim sequencing and digest form). Part of every program digest.
pub const HOST: &str = "mia-faust/1";
/// Programs kept per process; the oldest is released first.
pub const CACHE_PROGRAMS: usize = 64;

unsafe extern "C" {
    fn mia_faust_version() -> *const c_char;
    fn mia_faust_machine_target(out: *mut c_char, length: usize) -> usize;
    fn mia_faust_compile(code: *const c_char, argc: c_int, argv: *const *const c_char, poly: c_int, opt: c_int,
                         error: *mut c_char, length: usize) -> *mut c_void;
    fn mia_faust_release(handle: *mut c_void);
    fn mia_faust_mono_new(handle: *mut c_void, sample_rate: c_int, names: *const *const c_char, values: *const f32,
                          count: c_int, inputs: *mut c_int, outputs: *mut c_int, error: *mut c_char,
                          length: usize) -> *mut c_void;
    fn mia_faust_mono_compute(handle: *mut c_void, count: c_int, inputs: *mut *mut f32, outputs: *mut *mut f32);
    fn mia_faust_mono_free(handle: *mut c_void);
    fn mia_faust_poly_render(handle: *mut c_void, voices: c_int, sample_rate: c_int, names: *const *const c_char,
                             values: *const f32, count: c_int, frames_of: *const i64, kinds: *const u8,
                             pitches: *const u8, velocities: *const u8, events: i64, frames: i64, out: *mut f32,
                             out_channels: c_int, cancel: *const c_int, error: *mut c_char, length: usize) -> c_int;
}

const ERROR_BYTES: usize = 8192;

#[derive(Debug, Clone, PartialEq)]
pub struct Error(pub String);

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

fn message(buffer: &[c_char]) -> String {
    unsafe { CStr::from_ptr(buffer.as_ptr()) }.to_string_lossy().trim().to_string()
}

fn c_string(text: &str, what: &str) -> Result<CString, Error> {
    CString::new(text).map_err(|_| Error(format!("{what} contains a NUL character")))
}

/// The libfaust version this host was built against (DawDreamer's embedded version, D9).
pub fn libfaust_version() -> String {
    unsafe { CStr::from_ptr(mia_faust_version()) }.to_string_lossy().into_owned()
}

/// The LLVM machine target the JIT compiles for (triple and CPU), part of every program digest.
pub fn machine_target() -> String {
    let mut buffer = vec![0 as c_char; 512];
    unsafe { mia_faust_machine_target(buffer.as_mut_ptr(), buffer.len()) };
    message(&buffer)
}

/// A compiled program: a libfaust factory (mono or polyphonic).
pub struct Program {
    handle: *mut c_void,
    pub poly: bool,
    pub digest: String,
    pub compile_seconds: f64,
}

// The factory is immutable after compilation; instance creation is serialized inside the shim.
unsafe impl Send for Program {}
unsafe impl Sync for Program {}

impl Drop for Program {
    fn drop(&mut self) {
        unsafe { mia_faust_release(self.handle) }
    }
}

/// Program digest: host contract, libfaust version, machine target, mode, optimization level, arguments, code.
pub fn program_digest(code: &str, arguments: &[String], poly: bool, opt_level: i32) -> String {
    let mut hash = Sha256::new();
    for part in [HOST, &libfaust_version(), &machine_target(), if poly { "poly" } else { "mono" },
                 &opt_level.to_string()] {
        hash.update(part.as_bytes());
        hash.update([0u8]);
    }
    hash.update(arguments.len().to_string().as_bytes());
    for argument in arguments {
        hash.update([0u8]);
        hash.update(argument.as_bytes());
    }
    hash.update([0u8]);
    hash.update(code.as_bytes());
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

struct Cache {
    programs: HashMap<String, Arc<Program>>,
    order: Vec<String>,
    hits: u64,
    compiles: u64,
}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

fn with_cache<T>(work: impl FnOnce(&mut Cache) -> T) -> T {
    let mut guard = CACHE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let cache = guard.get_or_insert_with(|| Cache { programs: HashMap::new(), order: Vec::new(), hits: 0, compiles: 0 });
    work(cache)
}

/// (programs held, cache hits, compilations) of this process.
pub fn cache_state() -> (usize, u64, u64) {
    with_cache(|cache| (cache.programs.len(), cache.hits, cache.compiles))
}

/// Releases every cached program (tests, memory pressure).
pub fn clear_cache() {
    with_cache(|cache| {
        cache.programs.clear();
        cache.order.clear();
    })
}

/// Compiles `code` (cached by program digest). Returns the program and whether it came from the cache.
pub fn compile(code: &str, arguments: &[String], poly: bool, opt_level: i32) -> Result<(Arc<Program>, bool), Error> {
    let digest = program_digest(code, arguments, poly, opt_level);
    if let Some(program) = with_cache(|cache| {
        let found = cache.programs.get(&digest).cloned();
        if found.is_some() {
            cache.hits += 1;
        }
        found
    }) {
        return Ok((program, true));
    }
    let source = c_string(code, "The Faust program")?;
    let owned: Vec<CString> = arguments.iter().map(|a| c_string(a, "A Faust argument")).collect::<Result<_, _>>()?;
    let argv: Vec<*const c_char> = owned.iter().map(|a| a.as_ptr()).collect();
    let mut error = vec![0 as c_char; ERROR_BYTES];
    let started = Instant::now();
    let handle = unsafe {
        mia_faust_compile(source.as_ptr(), argv.len() as c_int, argv.as_ptr(), poly as c_int, opt_level,
                          error.as_mut_ptr(), error.len())
    };
    if handle.is_null() {
        return Err(Error(message(&error)));
    }
    let program = Arc::new(Program { handle, poly, digest: digest.clone(), compile_seconds: started.elapsed().as_secs_f64() });
    with_cache(|cache| {
        cache.compiles += 1;
        if !cache.programs.contains_key(&digest) {
            cache.order.push(digest.clone());
            cache.programs.insert(digest, program.clone());
            while cache.order.len() > CACHE_PROGRAMS {
                let oldest = cache.order.remove(0);
                cache.programs.remove(&oldest);
            }
        }
    });
    Ok((program, false))
}

fn parameter_arrays(parameters: &[(String, f32)]) -> Result<(Vec<CString>, Vec<f32>), Error> {
    let names = parameters.iter().map(|(n, _)| c_string(n, "A parameter name")).collect::<Result<Vec<_>, _>>()?;
    Ok((names, parameters.iter().map(|(_, v)| *v).collect()))
}

/// Renders a mono program over `inputs` (channel-major float32, `input_channels` x `frames`) in blocks of `block`
/// frames, as DawDreamer's RenderEngine and FaustProcessor do: whole blocks, inputs past their end read as silence,
/// output cut to `frames`. Returns (outputs channel-major, output channels).
pub fn render_mono(program: &Program, sample_rate: i32, block: usize, inputs: &[f32], input_channels: usize,
                   frames: usize, parameters: &[(String, f32)], cancel: Option<&std::sync::atomic::AtomicBool>)
                   -> Result<(Vec<f32>, usize), Error> {
    if program.poly {
        return Err(Error("A polyphonic program cannot render as mono".into()));
    }
    if block == 0 || inputs.len() != input_channels * frames {
        return Err(Error(format!("Expected {input_channels} x {frames} input samples")));
    }
    let (names, values) = parameter_arrays(parameters)?;
    let pointers: Vec<*const c_char> = names.iter().map(|n| n.as_ptr()).collect();
    let mut error = vec![0 as c_char; ERROR_BYTES];
    let (mut ins, mut outs): (c_int, c_int) = (0, 0);
    let instance = unsafe {
        mia_faust_mono_new(program.handle, sample_rate, pointers.as_ptr(), values.as_ptr(), values.len() as c_int,
                           &mut ins, &mut outs, error.as_mut_ptr(), error.len())
    };
    if instance.is_null() {
        return Err(Error(message(&error)));
    }
    struct Instance(*mut c_void);
    impl Drop for Instance {
        fn drop(&mut self) {
            unsafe { mia_faust_mono_free(self.0) }
        }
    }
    let instance = Instance(instance);
    let (ins, outs) = (ins as usize, outs as usize);
    if ins != input_channels {
        return Err(Error(format!("The program has {ins} inputs, {input_channels} input signals were given")));
    }
    let mut input_blocks = vec![vec![0f32; block]; ins];
    let mut output_blocks = vec![vec![0f32; block]; outs];
    let mut out = vec![0f32; outs * frames];
    let mut position = 0;
    while position < frames {
        if cancel.is_some_and(|flag| flag.load(std::sync::atomic::Ordering::Relaxed)) {
            return Err(Error("cancelled".into()));
        }
        let available = block.min(frames - position);
        for (channel, buffer) in input_blocks.iter_mut().enumerate() {
            let row = &inputs[channel * frames + position..channel * frames + position + available];
            buffer[..available].copy_from_slice(row);
            buffer[available..].fill(0.0);
        }
        let mut in_pointers: Vec<*mut f32> = input_blocks.iter_mut().map(|b| b.as_mut_ptr()).collect();
        let mut out_pointers: Vec<*mut f32> = output_blocks.iter_mut().map(|b| b.as_mut_ptr()).collect();
        unsafe {
            mia_faust_mono_compute(instance.0, block as c_int, in_pointers.as_mut_ptr(), out_pointers.as_mut_ptr())
        };
        for (channel, buffer) in output_blocks.iter().enumerate() {
            out[channel * frames + position..channel * frames + position + available].copy_from_slice(&buffer[..available]);
        }
        position += available;
    }
    Ok((out, outs))
}

/// A note event for a polyphonic render: frame, note-on (true) or note-off, MIDI pitch and velocity.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NoteEvent {
    pub frame: i64,
    pub on: bool,
    pub pitch: u8,
    pub velocity: u8,
}

/// Renders a polyphonic program for `frames` frames. `events` must be in DawDreamer's MIDI buffer order (by frame,
/// then insertion order). Returns (outputs channel-major, output channels).
pub fn render_poly(program: &Program, voices: i32, sample_rate: i32, frames: usize, parameters: &[(String, f32)],
                   events: &[NoteEvent], cancel: Option<&std::sync::atomic::AtomicBool>)
                   -> Result<(Vec<f32>, usize), Error> {
    if !program.poly {
        return Err(Error("A mono program cannot render polyphonically".into()));
    }
    if voices < 1 {
        return Err(Error("A polyphonic program needs at least one voice".into()));
    }
    if events.windows(2).any(|pair| pair[1].frame < pair[0].frame) {
        return Err(Error("Note events must be in frame order".into()));
    }
    let (names, values) = parameter_arrays(parameters)?;
    let pointers: Vec<*const c_char> = names.iter().map(|n| n.as_ptr()).collect();
    let frames_of: Vec<i64> = events.iter().map(|e| e.frame).collect();
    let kinds: Vec<u8> = events.iter().map(|e| e.on as u8).collect();
    let pitches: Vec<u8> = events.iter().map(|e| e.pitch).collect();
    let velocities: Vec<u8> = events.iter().map(|e| e.velocity).collect();
    let flag: *const c_int = cancel.map_or(std::ptr::null(), |f| f.as_ptr() as *const c_int);
    let mut channels: c_int = 2;
    for _ in 0..2 {
        let mut out = vec![0f32; channels.max(0) as usize * frames];
        let mut error = vec![0 as c_char; ERROR_BYTES];
        let result = unsafe {
            mia_faust_poly_render(program.handle, voices, sample_rate, pointers.as_ptr(), values.as_ptr(),
                                  values.len() as c_int, frames_of.as_ptr(), kinds.as_ptr(), pitches.as_ptr(),
                                  velocities.as_ptr(), events.len() as i64, frames as i64, out.as_mut_ptr(), channels,
                                  flag, error.as_mut_ptr(), error.len())
        };
        if result < 0 {
            return Err(Error(message(&error)));
        }
        if result == channels {
            return Ok((out, channels as usize));
        }
        channels = result;
    }
    Err(Error("The polyphonic program changed its output count".into()))
}

#[cfg(feature = "python")]
mod python {
    #[pyo3::pymodule]
    mod mia_faust {
        use pyo3::buffer::PyBuffer;
        use pyo3::exceptions::PyValueError;
        use pyo3::prelude::*;
        use pyo3::types::PyBytes;

        #[pymodule_init]
        fn init(module: &Bound<'_, PyModule>) -> PyResult<()> {
            module.add("__version__", crate::VERSION)?;
            module.add("HOST", crate::HOST)?;
            module.add("CACHE_PROGRAMS", crate::CACHE_PROGRAMS)
        }

        fn error(error: crate::Error) -> PyErr {
            PyValueError::new_err(error.0)
        }

        /// The pinned libfaust version this host links.
        #[pyfunction]
        fn libfaust_version() -> String {
            crate::libfaust_version()
        }

        /// The LLVM machine target (triple:cpu) programs are compiled for.
        #[pyfunction]
        fn machine_target() -> String {
            crate::machine_target()
        }

        /// The digest a program would be cached under.
        #[pyfunction]
        #[pyo3(signature = (code, arguments, poly, opt_level=-1))]
        fn program_digest(code: &str, arguments: Vec<String>, poly: bool, opt_level: i32) -> String {
            crate::program_digest(code, &arguments, poly, opt_level)
        }

        /// Compiles (or finds in the cache) a program: (digest, compile seconds of the program, cached).
        #[pyfunction]
        #[pyo3(signature = (code, arguments, poly, opt_level=-1))]
        fn compile(py: Python<'_>, code: String, arguments: Vec<String>, poly: bool, opt_level: i32) -> PyResult<(String, f64, bool)> {
            let (program, cached) = py.detach(|| crate::compile(&code, &arguments, poly, opt_level)).map_err(error)?;
            Ok((program.digest.clone(), program.compile_seconds, cached))
        }

        /// (programs held, cache hits, compilations) of this process.
        #[pyfunction]
        fn cache_state() -> (usize, u64, u64) {
            crate::cache_state()
        }

        /// Releases every cached program.
        #[pyfunction]
        fn clear_cache() {
            crate::clear_cache()
        }

        fn float_samples(data: &Bound<'_, PyAny>) -> PyResult<Vec<f32>> {
            let buffer = PyBuffer::<f32>::get(data)?;
            if !buffer.is_c_contiguous() {
                return Err(PyValueError::new_err("expected a C-contiguous float32 buffer"));
            }
            buffer.to_vec(data.py())
        }

        /// Renders a mono program: (float32 channel-major bytes, output channels).
        #[pyfunction]
        #[pyo3(signature = (code, arguments, sample_rate, block, inputs, input_channels, frames, parameters=Vec::new(), opt_level=-1))]
        #[allow(clippy::too_many_arguments)]
        fn render_mono<'py>(py: Python<'py>, code: String, arguments: Vec<String>, sample_rate: i32, block: usize,
                            inputs: Option<&Bound<'py, PyAny>>, input_channels: usize, frames: usize,
                            parameters: Vec<(String, f32)>, opt_level: i32) -> PyResult<(Bound<'py, PyBytes>, usize)> {
            let samples = match inputs {
                Some(data) => float_samples(data)?,
                None => Vec::new(),
            };
            let (out, channels) = py
                .detach(|| {
                    let (program, _) = crate::compile(&code, &arguments, false, opt_level)?;
                    crate::render_mono(&program, sample_rate, block, &samples, input_channels, frames, &parameters, None)
                })
                .map_err(error)?;
            Ok((PyBytes::new(py, bytes_of(&out)), channels))
        }

        /// Renders a polyphonic program: events are (frame, on, pitch, velocity) in buffer order.
        /// Returns (float32 channel-major bytes, output channels).
        #[pyfunction]
        #[pyo3(signature = (code, arguments, voices, sample_rate, frames, events, parameters=Vec::new(), opt_level=-1))]
        #[allow(clippy::too_many_arguments)]
        fn render_poly<'py>(py: Python<'py>, code: String, arguments: Vec<String>, voices: i32, sample_rate: i32,
                            frames: usize, events: Vec<(i64, bool, u8, u8)>, parameters: Vec<(String, f32)>,
                            opt_level: i32) -> PyResult<(Bound<'py, PyBytes>, usize)> {
            let events: Vec<crate::NoteEvent> = events
                .into_iter()
                .map(|(frame, on, pitch, velocity)| crate::NoteEvent { frame, on, pitch, velocity })
                .collect();
            let (out, channels) = py
                .detach(|| {
                    let (program, _) = crate::compile(&code, &arguments, true, opt_level)?;
                    crate::render_poly(&program, voices, sample_rate, frames, &parameters, &events, None)
                })
                .map_err(error)?;
            Ok((PyBytes::new(py, bytes_of(&out)), channels))
        }

        fn bytes_of(samples: &[f32]) -> &[u8] {
            // SAFETY: f32 has no padding; the output is read as little-endian float32 (the platforms Mia builds for).
            unsafe { std::slice::from_raw_parts(samples.as_ptr() as *const u8, std::mem::size_of_val(samples)) }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RAMP: &str = "process = _ , 0.5 : * ;";

    #[test]
    fn version_is_pinned() {
        assert!(libfaust_version().starts_with("2.85.9 "), "{}", libfaust_version());
        assert!(!machine_target().is_empty());
    }

    #[test]
    fn mono_renders_blocks_and_caches_by_digest() {
        let frames = 1000;
        let inputs: Vec<f32> = (0..frames).map(|i| i as f32).collect();
        let (program, cached) = compile(RAMP, &[], false, -1).unwrap();
        assert!(!cached);
        let (_, again) = compile(RAMP, &[], false, -1).unwrap();
        assert!(again);
        let (out, channels) = render_mono(&program, 48000, 512, &inputs, 1, frames, &[], None).unwrap();
        assert_eq!(channels, 1);
        assert!(out.iter().enumerate().all(|(i, v)| *v == i as f32 * 0.5));
    }

    #[test]
    fn errors_are_reported() {
        let failure = compile("process = undefined_name ;", &[], false, -1).err().unwrap();
        assert!(failure.0.contains("undefined_name"), "{}", failure.0);
        let (program, _) = compile(RAMP, &[], false, -1).unwrap();
        assert!(render_mono(&program, 48000, 512, &[], 0, 0, &[], None).is_err());
        let (program, _) = compile("process = hslider(\"x\", 1, 0, 2, 0.1) ;", &[], false, -1).unwrap();
        let unknown = render_mono(&program, 48000, 64, &[], 0, 64, &[("/nope".into(), 1.0)], None).err().unwrap();
        assert!(unknown.0.contains("/nope"));
        let (out, _) = render_mono(&program, 48000, 64, &[], 0, 64, &[("/dawdreamer/x".into(), 1.5)], None).unwrap();
        assert!(out.iter().all(|v| *v == 1.5));
    }

    #[test]
    fn poly_notes_sound_and_stop() {
        let code = "freq = hslider(\"freq\", 440, 20, 20000, 1); gain = hslider(\"gain\", 0.5, 0, 1, 0.01);\
                    gate = button(\"gate\"); process = gain * gate ;";
        let (program, _) = compile(code, &[], true, -1).unwrap();
        let events = [NoteEvent { frame: 10, on: true, pitch: 60, velocity: 127 },
                      NoteEvent { frame: 20, on: false, pitch: 60, velocity: 127 }];
        let (out, channels) = render_poly(&program, 2, 48000, 40, &[], &events, None).unwrap();
        assert_eq!(channels, 1);
        assert!(out[..10].iter().all(|v| *v == 0.0));
        assert!(out[10..20].iter().all(|v| *v == 1.0));
        assert!(out[20..].iter().all(|v| *v == 0.0));
    }
}
