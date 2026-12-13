// SPDX-License-Identifier: GPL-3.0-or-later
//! Track context and authored annotations (tools/annotation_model.py). A chord annotation's symbol is checked
//! by Python's chord grammar (tools/music_theory), so a document with one is completed by Python.

use super::model::{entity, sha};
use super::read::*;
use crate::canonical::Value;

pub const ROLES: [&str; 12] =
    ["melody", "bass", "harmony", "percussion", "rhythm", "pad", "texture", "countermelody", "accompaniment", "lead", "effect", "other"];
pub const PITCHEDNESS: [&str; 4] = ["pitched", "unpitched", "mixed", "unknown"];
pub const KINDS: [&str; 7] = ["key", "chord", "motif", "phrase", "cadence", "form", "comment"];
const MODES: [&str; 7] = ["major", "minor", "dorian", "phrygian", "lydian", "mixolydian", "locrian"];

fn text(v: &Value) -> R<String> {
    length(string(v)?, 1, 500)
}

fn opt_put(out: &mut Out, key: &str, value: &Option<String>) {
    if let Some(v) = value {
        out.str(key, v);
    }
}

/// The tag of a discriminated union, as pydantic reads it.
pub fn tag<'a>(v: &'a Value, name: &str) -> R<Option<&'a str>> {
    match v {
        Value::Object(entries) => match entries.iter().find(|(k, _)| k == name).map(|(_, v)| v) {
            Some(Value::Str(s)) => Ok(Some(s.as_str())),
            Some(_) => refuse("Input tag is not a valid string"),
            None => refuse(format!("Unable to extract tag using discriminator '{name}'")),
        },
        _ => refuse("Input should be a valid dictionary"),
    }
}

#[derive(Clone, Debug)]
pub struct TrackContextEntry {
    pub track: String,
    pub roles: Vec<String>,
    pub pitchedness: String,
    pub note: Option<String>,
}

impl TrackContextEntry {
    pub fn read(v: &Value) -> R<TrackContextEntry> {
        let entry = model(v, |o| {
            Ok(TrackContextEntry {
                track: o.field("track", entity)?,
                roles: o.or("roles", Vec::new(), |v| items(list(v, |v| choice(v, &ROLES))?, 0, 6))?,
                pitchedness: o.or("pitchedness", "unknown".into(), |v| choice(v, &PITCHEDNESS))?,
                note: o.or("note", None, |v| optional(v, text))?,
            })
        })?;
        if !super::model::distinct(entry.roles.iter().map(String::as_str)) {
            return refuse("Track roles must be distinct");
        }
        Ok(entry)
    }

    pub fn dump(&self) -> Value {
        let mut out = Out::new();
        out.str("track", &self.track).put("roles", strs(&self.roles)).str("pitchedness", &self.pitchedness);
        opt_put(&mut out, "note", &self.note);
        out.done()
    }
}

/// What an annotation cites.
#[derive(Clone, Debug)]
pub enum Target {
    Occurrences { occurrences: Vec<Occurrence>, fingerprint: Option<String> },
    Pattern { pattern: String, pattern_revision: i128, events: Vec<String> },
    Span { start: f64, end: f64, tracks: Vec<String> },
    Section { section: String },
}

#[derive(Clone, Debug)]
pub enum Occurrence {
    PatternEvent { clip: String, event: String },
    VocalNote { phrase: String, note: String },
    AudioClip { clip: String },
}

impl Occurrence {
    fn read(v: &Value) -> R<Occurrence> {
        match tag(v, "kind")? {
            Some("pattern-event") => model(v, |o| {
                o.field("kind", string)?;
                Ok(Occurrence::PatternEvent { clip: o.field("clip", entity)?, event: o.field("event", entity)? })
            }),
            Some("vocal-note") => model(v, |o| {
                o.field("kind", string)?;
                Ok(Occurrence::VocalNote { phrase: o.field("phrase", entity)?, note: o.field("note", entity)? })
            }),
            Some("audio-clip") => model(v, |o| {
                o.field("kind", string)?;
                Ok(Occurrence::AudioClip { clip: o.field("clip", entity)? })
            }),
            _ => refuse("Input tag does not match any of the expected occurrence kinds"),
        }
    }

    fn dump(&self) -> Value {
        match self {
            Occurrence::PatternEvent { clip, event } => Out::new().str("kind", "pattern-event").str("clip", clip).str("event", event).done(),
            Occurrence::VocalNote { phrase, note } => Out::new().str("kind", "vocal-note").str("phrase", phrase).str("note", note).done(),
            Occurrence::AudioClip { clip } => Out::new().str("kind", "audio-clip").str("clip", clip).done(),
        }
    }
}

impl Target {
    fn read(v: &Value) -> R<Target> {
        match tag(v, "type")? {
            Some("occurrences") => model(v, |o| {
                o.field("type", string)?;
                Ok(Target::Occurrences {
                    occurrences: o.field("occurrences", |v| items(list(v, Occurrence::read)?, 1, 256))?,
                    fingerprint: o.or("fingerprint", None, |v| optional(v, sha))?,
                })
            }),
            Some("pattern") => model(v, |o| {
                o.field("type", string)?;
                Ok(Target::Pattern {
                    pattern: o.field("pattern", entity)?,
                    pattern_revision: o.field("pattern_revision", |v| int_within(strict_int(v)?, 1, i128::MAX))?,
                    events: o.or("events", Vec::new(), |v| items(list(v, entity)?, 0, 256))?,
                })
            }),
            Some("span") => {
                let (start, end, tracks) = model(v, |o| {
                    o.field("type", string)?;
                    Ok((
                        o.field("start", |v| ge(strict_float(v)?, 0.0))?,
                        o.field("end", |v| ge(strict_float(v)?, 0.0))?,
                        o.or("tracks", Vec::new(), |v| items(list(v, entity)?, 0, 64))?,
                    ))
                })?;
                if end <= start {
                    return refuse("An annotation span must end after it starts");
                }
                Ok(Target::Span { start, end, tracks })
            }
            Some("section") => model(v, |o| {
                o.field("type", string)?;
                Ok(Target::Section { section: o.field("section", entity)? })
            }),
            _ => refuse("Input tag does not match any of the expected target types"),
        }
    }

    fn dump(&self) -> Value {
        match self {
            Target::Occurrences { occurrences, fingerprint } => Out::new()
                .str("type", "occurrences")
                .put("occurrences", Value::List(occurrences.iter().map(Occurrence::dump).collect()))
                .put("fingerprint", opt_str(fingerprint))
                .done(),
            Target::Pattern { pattern, pattern_revision, events } => {
                Out::new().str("type", "pattern").str("pattern", pattern).int("pattern_revision", *pattern_revision).put("events", strs(events)).done()
            }
            Target::Span { start, end, tracks } => Out::new().str("type", "span").float("start", *start).float("end", *end).put("tracks", strs(tracks)).done(),
            Target::Section { section } => Out::new().str("type", "section").str("section", section).done(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct LegacySource {
    pub field: String,
    pub index: Option<i128>,
    pub text: String,
}

#[derive(Clone, Debug)]
pub struct Provenance {
    pub source: String,
    pub agent: Option<String>,
    pub observation: Option<String>,
    pub proposal: Option<String>,
    pub legacy: Option<LegacySource>,
    pub revision: Option<String>,
    pub note: Option<String>,
}

impl Provenance {
    fn read(v: &Value) -> R<Provenance> {
        let p = model(v, |o| {
            Ok(Provenance {
                source: o.field("source", |v| choice(v, &["human", "legacy-migration", "accepted-observation", "agent", "proposal"]))?,
                agent: o.or("agent", None, |v| optional(v, |v| length(string(v)?, 1, 80)))?,
                observation: o.or("observation", None, |v| optional(v, sha))?,
                proposal: o.or("proposal", None, |v| optional(v, sha))?,
                legacy: o.or("legacy", None, |v| {
                    optional(v, |v| {
                        model(v, |o| {
                            Ok(LegacySource {
                                field: o.field("field", |v| choice(v, &["key", "harmony"]))?,
                                index: o.or("index", None, |v| optional(v, |v| int_within(strict_int(v)?, 0, i128::MAX)))?,
                                text: o.field("text", |v| length(string(v)?, 0, 200))?,
                            })
                        })
                    })
                })?,
                revision: o.or("revision", None, |v| optional(v, sha))?,
                note: o.or("note", None, |v| optional(v, text))?,
            })
        })?;
        if p.source == "accepted-observation" && p.observation.is_none() {
            return refuse("An accepted observation must cite its Observation");
        }
        if p.source == "legacy-migration" && p.legacy.is_none() {
            return refuse("A migrated annotation must cite its legacy text");
        }
        if (p.source == "agent") != p.agent.is_some() {
            return refuse("An agent assertion names its agent, and only an agent assertion does");
        }
        if (p.source == "proposal") != p.proposal.is_some() {
            return refuse("A Proposal annotation cites its Proposal, and only a Proposal annotation does");
        }
        Ok(p)
    }

    fn dump(&self) -> Value {
        let mut out = Out::new();
        out.str("source", &self.source);
        opt_put(&mut out, "agent", &self.agent);
        opt_put(&mut out, "observation", &self.observation);
        opt_put(&mut out, "proposal", &self.proposal);
        if let Some(legacy) = &self.legacy {
            let index = legacy.index.map_or(Value::Null, Value::Int);
            out.put("legacy", Out::new().str("field", &legacy.field).put("index", index).str("text", &legacy.text).done());
        }
        opt_put(&mut out, "revision", &self.revision);
        opt_put(&mut out, "note", &self.note);
        out.done()
    }
}

#[derive(Clone, Debug)]
pub struct Annotation {
    pub id: String,
    pub kind: String,
    pub target: Target,
    /// The value as its kind's model dumps it.
    pub value: Value,
    pub provenance: Provenance,
}

impl Annotation {
    pub fn read(v: &Value) -> R<Annotation> {
        let (id, kind, target, raw, provenance) = model(v, |o| {
            Ok((
                o.field("id", entity)?,
                o.field("kind", |v| choice(v, &KINDS))?,
                o.field("target", Target::read)?,
                o.field("value", |v| match v {
                    Value::Object(_) => Ok(v),
                    _ => refuse("Input should be a valid dictionary"),
                })?,
                o.field("provenance", Provenance::read)?,
            ))
        })?;
        let value = typed_value(&kind, raw).map_err(|e| e.at("value"))?;
        Ok(Annotation { id, kind, target, value, provenance })
    }

    pub fn dump(&self) -> Value {
        Out::new()
            .str("id", &self.id)
            .str("kind", &self.kind)
            .put("target", self.target.dump())
            .put("value", self.value.clone())
            .put("provenance", self.provenance.dump())
            .done()
    }
}

/// The value validated and dumped by its kind's model (annotation_model.KINDS).
fn typed_value(kind: &str, v: &Value) -> R<Value> {
    match kind {
        "key" => model(v, |o| {
            let tonic_name = o.field("tonic", |v| matching(string(v)?, tonic, "a tonic"))?;
            let mode = o.field("mode", |v| choice(v, &MODES))?;
            Ok(Out::new().str("tonic", &tonic_name).str("mode", &mode).done())
        }),
        "chord" => model(v, |o| {
            let symbol = o.field("symbol", |v| length(string(v)?, 1, 40))?;
            Ok(Out::new().str("symbol", &symbol).done())
        }),
        "comment" => model(v, |o| {
            let comment = o.field("text", text)?;
            Ok(Out::new().str("text", &comment).done())
        }),
        _ => model(v, |o| {
            let label = o.field("label", |v| length(string(v)?, 1, 120))?;
            Ok(Out::new().str("label", &label).done())
        }),
    }
}
