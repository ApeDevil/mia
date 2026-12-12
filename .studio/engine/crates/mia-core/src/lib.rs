// SPDX-License-Identifier: GPL-3.0-or-later
//! Mia's native core (docs/architecture/rust-core.md): the crate, its Python binding and the container plumbing,
//! and the live graph DSP that the Keyboard's AudioWorklet runs as WebAssembly ([`live_graph`], #92).

pub mod live_graph;

/// The crate version, as built into the binary.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The version of this native core. Exercised by tests only; nothing in Mia calls it.
pub fn engine_version() -> &'static str {
    VERSION
}

#[cfg(feature = "python")]
mod python {
    use pyo3::prelude::*;

    /// mia_core: Mia's native core (Rust).
    #[pymodule]
    mod mia_core {
        use pyo3::prelude::*;

        #[pymodule_init]
        fn init(module: &Bound<'_, PyModule>) -> PyResult<()> {
            module.add("__version__", crate::VERSION)
        }

        /// The version of the native core, for tests and diagnostics.
        #[pyfunction]
        fn engine_version() -> &'static str {
            crate::engine_version()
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
