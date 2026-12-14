// SPDX-License-Identifier: GPL-3.0-or-later
//! Mia's native core (docs/architecture/rust-core.md): the crate, its Python binding and the container plumbing,
//! the live graph DSP that the Keyboard's AudioWorklet runs as WebAssembly ([`live_graph`], #92), and the
//! byte-exact identity primitives (#85): canonical JSON and its SHA-256 digest, decoded PCM identity, and WAV
//! read/write with libsndfile's conversions. Python (tools/identity.py) dispatches to the primitives behind the
//! MIA_NATIVE_IDENTITY switch and keeps its own implementations as the test oracle. [`sfizz`] (#124) renders SFZ
//! Instruments through sfizz's C API (tools/sfizz.py, MIA_NATIVE_SFIZZ).

pub mod canonical;
pub mod live_graph;
pub mod pcm;
pub mod project;
#[cfg(not(target_arch = "wasm32"))]
pub mod sfizz;
pub mod wav;

/// The crate version, as built into the binary.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The version of this native core.
pub fn engine_version() -> &'static str {
    VERSION
}

#[cfg(feature = "python")]
mod python {
    use pyo3::prelude::*;

    pyo3::create_exception!(mia_core, Unsupported, pyo3::exceptions::PyValueError,
        "The native core does not reproduce this input exactly; the caller uses the Python implementation.");

    /// mia_core: Mia's native core (Rust).
    #[pymodule]
    mod mia_core {
        use crate::canonical;
        use crate::{pcm, wav};
        use pyo3::buffer::PyBuffer;
        use pyo3::exceptions::PyValueError;
        use pyo3::prelude::*;
        use pyo3::types::{PyBool, PyByteArray, PyBytes, PyDict, PyFloat, PyInt, PyList, PyString, PyTuple};
        use std::path::PathBuf;

        #[pymodule_export]
        use super::Unsupported;

        #[pymodule_init]
        fn init(module: &Bound<'_, PyModule>) -> PyResult<()> {
            module.add("__version__", crate::VERSION)?;
            module.add("PCM_FORMAT", pcm::FORMAT)?;
            module.add("SFIZZ_HOST", crate::sfizz::HOST)
        }

        /// The version of the native core, for tests and diagnostics.
        #[pyfunction]
        fn engine_version() -> &'static str {
            crate::engine_version()
        }

        /// Python json's container depth is bounded by the interpreter; past this the Python encoder decides
        /// (including its circular-reference error).
        const MAX_DEPTH: usize = 512;

        fn unsupported<T>(reason: &str) -> PyResult<T> {
            Err(Unsupported::new_err(reason.to_string()))
        }

        /// Writes `object` as json.dumps would, testing types in the order of its C encoder. Anything it would
        /// hand to `default`, dict subclasses, non-str keys, str with lone surrogates, integers beyond 128 bits
        /// and (without `allow_nan`) non-finite floats are Unsupported.
        fn encode(object: &Bound<'_, PyAny>, allow_nan: bool, depth: usize, out: &mut String) -> PyResult<()> {
            if depth > MAX_DEPTH {
                return unsupported("nesting too deep");
            }
            if object.is_none() {
                out.push_str("null");
            } else if let Ok(flag) = object.cast::<PyBool>() {
                out.push_str(if flag.is_true() { "true" } else { "false" });
            } else if let Ok(text) = object.cast::<PyString>() {
                canonical::write_str(text_of(text)?, out);
            } else if let Ok(number) = object.cast::<PyInt>() {
                match number.extract::<i128>() {
                    Ok(value) => out.push_str(&value.to_string()),
                    Err(_) => return unsupported("integer beyond 128 bits"),
                }
            } else if let Ok(number) = object.cast::<PyFloat>() {
                if canonical::write_float(number.value(), allow_nan, out).is_err() {
                    return unsupported("non-finite float");
                }
            } else if let Ok(list) = object.cast::<PyList>() {
                out.push('[');
                for (index, item) in list.iter().enumerate() {
                    if index > 0 {
                        out.push(',');
                    }
                    encode(&item, allow_nan, depth + 1, out)?;
                }
                out.push(']');
            } else if let Ok(tuple) = object.cast::<PyTuple>() {
                out.push('[');
                for (index, item) in tuple.iter().enumerate() {
                    if index > 0 {
                        out.push(',');
                    }
                    encode(&item, allow_nan, depth + 1, out)?;
                }
                out.push(']');
            } else if let Ok(dict) = object.cast::<PyDict>() {
                // json reads a dict subclass through its items(), which may be overridden.
                if !object.is_exact_instance_of::<PyDict>() {
                    return unsupported("dict subclass");
                }
                let mut entries = Vec::with_capacity(dict.len());
                for (key, item) in dict.iter() {
                    let Ok(key) = key.cast_into::<PyString>() else {
                        return unsupported("non-str key");
                    };
                    entries.push((key, item));
                }
                let mut keyed = Vec::with_capacity(entries.len());
                for (key, item) in &entries {
                    keyed.push((text_of(key)?, item));
                }
                // UTF-8 byte order is code point order, which is how Python compares str keys.
                keyed.sort_unstable_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
                out.push('{');
                for (index, (key, item)) in keyed.into_iter().enumerate() {
                    if index > 0 {
                        out.push(',');
                    }
                    canonical::write_str(key, out);
                    out.push(':');
                    encode(item, allow_nan, depth + 1, out)?;
                }
                out.push('}');
            } else {
                return unsupported("not a JSON type");
            }
            Ok(())
        }

        fn text_of<'a>(text: &'a Bound<'_, PyString>) -> PyResult<&'a str> {
            match text.to_str() {
                Ok(text) => Ok(text),
                Err(_) => unsupported("str with lone surrogates"),
            }
        }

        fn canonical_bytes(value: &Bound<'_, PyAny>, allow_nan: bool) -> PyResult<Vec<u8>> {
            let mut out = String::with_capacity(1024);
            encode(value, allow_nan, 0, &mut out)?;
            Ok(out.into_bytes())
        }

        /// json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=allow_nan).encode()
        #[pyfunction]
        #[pyo3(signature = (value, allow_nan=false))]
        fn canonical_json<'py>(py: Python<'py>, value: &Bound<'py, PyAny>, allow_nan: bool) -> PyResult<Bound<'py, PyBytes>> {
            Ok(PyBytes::new(py, &canonical_bytes(value, allow_nan)?))
        }

        /// SHA-256 (hex) of canonical_json(value).
        #[pyfunction]
        #[pyo3(signature = (value, allow_nan=false))]
        fn canonical_digest(value: &Bound<'_, PyAny>, allow_nan: bool) -> PyResult<String> {
            Ok(canonical::sha256_hex(&canonical_bytes(value, allow_nan)?))
        }

        /// Runs `work` on the bytes of a C-contiguous buffer, without the GIL when nobody can write to it.
        fn with_bytes<T: Send>(py: Python<'_>, data: &Bound<'_, PyAny>, work: impl FnOnce(&[u8]) -> T + Send) -> PyResult<T> {
            let buffer = PyBuffer::<u8>::get(data)?;
            if !buffer.is_c_contiguous() {
                return Err(PyValueError::new_err("expected a C-contiguous buffer"));
            }
            // SAFETY: the buffer stays acquired for the whole call; read-only buffers cannot change.
            let bytes = unsafe { std::slice::from_raw_parts(buffer.buf_ptr() as *const u8, buffer.len_bytes()) };
            if buffer.readonly() {
                Ok(py.detach(|| work(bytes)))
            } else {
                Ok(work(bytes))
            }
        }

        fn outcome<'py>(py: Python<'py>, result: crate::project::Outcome, normalized: bool) -> PyResult<(&'static str, Bound<'py, PyAny>)> {
            use crate::project::Outcome;
            Ok(match result {
                Outcome::Accepted(..) if !normalized => ("accepted", py.None().into_bound(py)),
                Outcome::Accepted(_, normalized) => {
                    let bytes = crate::canonical::canonical(&normalized, false).map_err(|e| PyValueError::new_err(e.to_string()))?;
                    ("accepted", PyBytes::new(py, &bytes).into_any())
                }
                Outcome::Refused(message) => ("refused", PyString::new(py, &message).into_any()),
                Outcome::Unsupported(reason) => ("unsupported", PyString::new(py, &reason).into_any()),
            })
        }

        fn schema_of(schema: Option<u8>) -> PyResult<Option<u8>> {
            match schema {
                None | Some(1) | Some(2) => Ok(schema),
                Some(other) => Err(PyValueError::new_err(format!("unknown composition schema {other}"))),
            }
        }

        /// Validates a project manifest as composition.read_project does (schema 2 forced with `schema=2`).
        /// Returns ("accepted", canonical JSON of the normalized document, or None without `normalized`),
        /// ("refused", message) or ("unsupported", reason). `data` is the manifest's bytes or text.
        #[pyfunction]
        #[pyo3(signature = (data, schema=None, normalized=true))]
        fn project_check<'py>(py: Python<'py>, data: &Bound<'py, PyAny>, schema: Option<u8>, normalized: bool) -> PyResult<(&'static str, Bound<'py, PyAny>)> {
            let schema = schema_of(schema)?;
            let result = if let Ok(text) = data.cast::<PyString>() {
                let text = text_of(text)?;
                py.detach(|| match crate::project::json::parse_str(text) {
                    Ok(value) => crate::project::check_value(&value, schema),
                    Err(crate::project::json::Read::Invalid(m)) => crate::project::Outcome::Refused(m),
                    Err(crate::project::json::Read::Unsupported(r)) => crate::project::Outcome::Unsupported(r),
                })
            } else {
                with_bytes(py, data, |bytes| crate::project::check(bytes, schema))?
            };
            outcome(py, result, normalized)
        }

        /// project_check of an already decoded manifest (a dict), as ProjectV2.model_validate(value) sees it.
        #[pyfunction]
        #[pyo3(signature = (value, schema=None, normalized=true))]
        fn project_check_value<'py>(py: Python<'py>, value: &Bound<'py, PyAny>, schema: Option<u8>, normalized: bool) -> PyResult<(&'static str, Bound<'py, PyAny>)> {
            let schema = schema_of(schema)?;
            if !value.is_instance_of::<PyDict>() {
                return outcome(py, crate::project::Outcome::Refused("Project manifest must be an object".into()), normalized);
            }
            let bytes = canonical_bytes(value, false)?;
            outcome(py, py.detach(|| crate::project::check(&bytes, schema)), normalized)
        }

        /// TimeMap conversions of a valid schema 2 manifest, for parity tests: seconds, frames and tempo of
        /// each beat, and the beat position of each time in seconds.
        #[pyfunction]
        fn timemap_probe<'py>(py: Python<'py>, data: &Bound<'py, PyAny>, beats: Vec<f64>, seconds: Vec<f64>) -> PyResult<Bound<'py, PyDict>> {
            use crate::project::Outcome;
            let result = with_bytes(py, data, |bytes| crate::project::check(bytes, None))?;
            let project = match result {
                Outcome::Accepted(project, _) => project,
                Outcome::Refused(m) => return Err(PyValueError::new_err(m)),
                Outcome::Unsupported(r) => return unsupported(&r),
            };
            let map = crate::project::TimeMap::of(project.tempo, project.v2.as_ref().and_then(|c| c.time.as_ref()), project.sample_rate as i64);
            let out = PyDict::new(py);
            out.set_item("constant", matches!(map, crate::project::TimeMap::Constant { .. }))?;
            out.set_item("seconds", beats.iter().map(|b| map.seconds(*b)).collect::<Vec<_>>())?;
            out.set_item("tempo_at", beats.iter().map(|b| map.tempo_at(*b)).collect::<Vec<_>>())?;
            out.set_item("frame_float_round", beats.iter().map(|b| map.frame_float_round(*b) as i64).collect::<Vec<_>>())?;
            let frames = PyList::empty(py);
            for b in &beats {
                frames.append(map.frame_decimal_half_up(*b).to_string().parse::<i128>().map_err(|e| PyValueError::new_err(e.to_string()))?)?;
            }
            out.set_item("frame_decimal_half_up", frames)?;
            out.set_item("beats", seconds.iter().map(|s| map.beats(*s)).collect::<Vec<_>>())?;
            Ok(out)
        }

        /// SHA-256 (hex) of a bytes-like object.
        #[pyfunction]
        fn sha256(py: Python<'_>, data: &Bound<'_, PyAny>) -> PyResult<String> {
            with_bytes(py, data, canonical::sha256_hex)
        }

        fn identity_error(error: pcm::Error) -> PyErr {
            PyValueError::new_err(error.to_string())
        }

        /// (frames, sha256) of interleaved float32 little-endian samples.
        #[pyfunction]
        fn pcm_identity(py: Python<'_>, data: &Bound<'_, PyAny>, channels: usize, sample_rate: u32) -> PyResult<(usize, String)> {
            let result = with_bytes(py, data, |bytes| pcm::identity_le_bytes(bytes, channels, sample_rate))?;
            let identity = result.map_err(identity_error)?;
            Ok((identity.frames, identity.sha256))
        }

        fn wav_error(error: wav::Error) -> PyErr {
            match error {
                wav::Error::Io(error) => error.into(),
                unsupported @ wav::Error::Unsupported(_) => Unsupported::new_err(unsupported.to_string()),
            }
        }

        /// (float32 little-endian interleaved samples as a writable bytearray, channels, sample rate) of a WAV
        /// file, decoded straight into the bytearray.
        #[pyfunction]
        fn wav_read<'py>(py: Python<'py>, path: PathBuf) -> PyResult<(Bound<'py, PyByteArray>, usize, u32)> {
            let bytes = py.detach(|| std::fs::read(&path))?;
            let (format, data) = wav::parse(&bytes).map_err(wav_error)?;
            let samples = PyByteArray::new_with(py, wav::sample_count(format, data) * 4, |out| {
                wav::decode_le(format, data, out);
                Ok(())
            })?;
            Ok((samples, format.channels, format.sample_rate))
        }

        /// (channels, sample rate, frames, sha256) of a WAV file's decoded PCM, hashed while decoding.
        #[pyfunction]
        fn wav_pcm_identity(py: Python<'_>, path: PathBuf) -> PyResult<(usize, u32, usize, String)> {
            let identity = py
                .detach(|| std::fs::read(&path).map_err(wav::Error::Io).and_then(|bytes| wav::pcm_identity(&bytes)))
                .map_err(wav_error)?;
            Ok((identity.channels, identity.sample_rate, identity.frames, identity.sha256))
        }

        /// The (2 x frames) float32 PCM, channel-major in native byte order, of an SFZ Instrument rendered through
        /// sfizz's C API (crate::sfizz, #124): `library` is the sfizz library to open, `path` the SFZ's resolved path
        /// and `text` the bytes to load under it; `events` are (frame, action, key, velocity, hd velocity) in
        /// render order, with action 0 note-off, 1 note-on, 2 high-definition note-on.
        #[pyfunction]
        fn sfizz_render<'py>(py: Python<'py>, library: String, path: Vec<u8>, text: Vec<u8>, sample_rate: f64,
                             frames: usize, events: Vec<(i64, u8, i32, i32, f64)>) -> PyResult<Bound<'py, PyBytes>> {
            use crate::sfizz::{Action, Error, Event};
            let events = events
                .into_iter()
                .map(|(frame, action, key, velocity, hd)| {
                    let action = match action {
                        0 => Action::Off,
                        1 => Action::On,
                        2 => Action::HdOn,
                        other => return Err(PyValueError::new_err(format!("unknown sfizz event action {other}"))),
                    };
                    Ok(Event { frame, action, key, velocity, hd })
                })
                .collect::<PyResult<Vec<_>>>()?;
            let samples = py
                .detach(|| crate::sfizz::render(&library, &path, &text, sample_rate, frames, &events))
                .map_err(|error| match error {
                    Error::Text => PyValueError::new_err(error.to_string()),
                    _ => pyo3::exceptions::PyRuntimeError::new_err(error.to_string()),
                })?;
            // SAFETY: f32 has no padding; the bytes are the samples in native order, as numpy's float32 reads them.
            let bytes = unsafe { std::slice::from_raw_parts(samples.as_ptr().cast::<u8>(), samples.len() * 4) };
            Ok(PyBytes::new(py, bytes))
        }

        /// Writes interleaved float32 little-endian samples as a WAV file of `subtype` (FLOAT, PCM_24, PCM_16).
        #[pyfunction]
        fn wav_write(py: Python<'_>, path: PathBuf, data: &Bound<'_, PyAny>, channels: usize, sample_rate: u32, subtype: &str) -> PyResult<()> {
            let Some(subtype) = wav::Subtype::parse(subtype) else {
                return unsupported("subtype");
            };
            with_bytes(py, data, |bytes| wav::write(&path, bytes, channels, sample_rate, subtype))?.map_err(wav_error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_version_is_the_crate_version() {
        assert_eq!(engine_version(), env!("CARGO_PKG_VERSION"));
        assert!(engine_version().split('.').count() == 3);
    }
}
