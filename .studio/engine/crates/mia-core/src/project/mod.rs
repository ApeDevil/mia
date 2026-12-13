// SPDX-License-Identifier: GPL-3.0-or-later
//! Mia's project model, TimeMap and operation validation (#104, roadmap S3).
//!
//! [`check`] reads a project manifest as `composition.read_project` does and either accepts it, with the
//! normalized document `model_dump()` would give, or refuses it, or reports it Unsupported: a document whose
//! outcome depends on parts that only Python validates (vocal renderers, Production processors, the chord
//! grammar of chord annotations, number strings). The pydantic models in tools/ stay the oracle;
//! tests/test_native_project_model.py checks accept/refuse parity, the normalized document and its canonical
//! digest on every fixture, and the test suite can cross-check every project it validates (MIA_NATIVE_PROJECT=check).
//!
//! Layout: [`json`] reads with Python's json semantics, [`read`] decodes fields with pydantic's coercion rules,
//! [`model`], [`time`], [`audio`], [`annotation`] and [`performance`] hold the typed model and each model's own
//! validator, [`validate`] the rules between entities, and [`num`] Python's Decimal and Fraction arithmetic.

pub mod annotation;
pub mod audio;
pub mod json;
pub mod model;
pub mod num;
pub mod performance;
pub mod read;
pub mod time;
pub mod validate;

use crate::canonical::Value;
pub use model::Project;
pub use read::Fail;
pub use time::TimeMap;

/// The outcome of validating a manifest.
#[derive(Debug)]
pub enum Outcome {
    /// Valid: the typed project and its normalized document.
    Accepted(Box<Project>, Value),
    /// Invalid, as pydantic would refuse it (the message is the native core's own wording).
    Refused(String),
    /// Only Python can decide this document.
    Unsupported(String),
}

/// Validates a decoded manifest. `schema` forces composition schema 2 (`ProjectV2.model_validate`, as a
/// composition operation validates its result); `None` chooses as `read_project` does.
pub fn check_value(value: &Value, schema: Option<u8>) -> Outcome {
    let result = Project::read(value, schema).and_then(|project| {
        validate::relationships(&project)?;
        Ok(project)
    });
    match result {
        Ok(project) => {
            let normalized = project.dump();
            Outcome::Accepted(Box::new(project), normalized)
        }
        Err(Fail::Refuse(message)) => Outcome::Refused(message),
        Err(Fail::Unsupported(reason)) => Outcome::Unsupported(reason),
    }
}

/// Reads and validates the bytes of a manifest (`read_project(bytes)`).
pub fn check(bytes: &[u8], schema: Option<u8>) -> Outcome {
    match json::parse(bytes) {
        Ok(value) => check_value(&value, schema),
        Err(json::Read::Invalid(message)) => Outcome::Refused(message),
        Err(json::Read::Unsupported(reason)) => Outcome::Unsupported(reason),
    }
}
