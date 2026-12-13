// SPDX-License-Identifier: GPL-3.0-or-later
//! Performances and their expression directives (tools/performance.py): targets, the typed parameter values of
//! the versioned registry, provenance, and the rules a directive obeys on its own.

use super::annotation::tag;
use super::model::{entity, ARTICULATIONS};
use super::read::*;
use crate::canonical::Value;

pub const NEUTRAL: &str = "neutral";
const INSTRUMENTAL: [&str; 5] = ["pattern-event", "section", "span", "clip", "occurrence"];
const VOCAL: [&str; 2] = ["vocal-phrase", "vocal-note"];
const CURVE_TARGETS: [&str; 3] = ["clip", "span", "section"];
const MARKS: [&str; 8] = ["ppp", "pp", "p", "mp", "mf", "f", "ff", "fff"];

/// The registry's parameters, in order, with the target kinds each accepts.
pub fn parameter_targets(parameter: &str) -> Option<Vec<&'static str>> {
    let both = || INSTRUMENTAL.iter().chain(VOCAL.iter()).copied().collect();
    Some(match parameter {
        "timing.onset" | "timing.gate" => both(),
        "dynamics.level" | "pitch.bend" | "expression.curve" | "articulation" => INSTRUMENTAL.to_vec(),
        "dynamics.curve" => CURVE_TARGETS.iter().chain(VOCAL.iter()).copied().collect(),
        "vocal.breathiness" | "vocal.tension" => VOCAL.to_vec(),
        "pitch.vibrato" => VOCAL.iter().chain(INSTRUMENTAL.iter()).copied().collect(),
        _ => return None,
    })
}

const PARAMETERS: [&str; 10] = [
    "timing.onset",
    "timing.gate",
    "dynamics.level",
    "dynamics.curve",
    "vocal.breathiness",
    "vocal.tension",
    "pitch.vibrato",
    "pitch.bend",
    "expression.curve",
    "articulation",
];

fn text(v: &Value) -> R<String> {
    length(string(v)?, 1, 500)
}

fn revision(v: &Value) -> R<i128> {
    int_within(strict_int(v)?, 1, i128::MAX)
}

fn beat(v: &Value) -> R<f64> {
    ge(strict_float(v)?, 0.0)
}

#[derive(Clone, Debug)]
pub enum Target {
    PatternEvent { pattern: String, pattern_revision: i128, event: String },
    Occurrence { clip: String, event: String, pattern_revision: Option<i128> },
    Clip { clip: String },
    Span { tracks: Vec<String>, start: f64, end: f64 },
    Section { section: String, tracks: Vec<String> },
    VocalPhrase { track: String, phrase: String },
    VocalNote { track: String, phrase: String, note: String },
}

impl Target {
    fn read(v: &Value) -> R<Target> {
        let kind = tag(v, "kind")?;
        let tracks = |o: &mut Obj| o.or("tracks", Vec::new(), |v| items(list(v, entity)?, 0, 64));
        match kind {
            Some("pattern-event") => model(v, |o| {
                o.field("kind", string)?;
                Ok(Target::PatternEvent {
                    pattern: o.field("pattern", entity)?,
                    pattern_revision: o.field("pattern_revision", revision)?,
                    event: o.field("event", entity)?,
                })
            }),
            Some("occurrence") => model(v, |o| {
                o.field("kind", string)?;
                Ok(Target::Occurrence {
                    clip: o.field("clip", entity)?,
                    event: o.field("event", entity)?,
                    pattern_revision: o.or("pattern_revision", None, |v| optional(v, revision))?,
                })
            }),
            Some("clip") => model(v, |o| {
                o.field("kind", string)?;
                Ok(Target::Clip { clip: o.field("clip", entity)? })
            }),
            Some("span") => {
                let target = model(v, |o| {
                    o.field("kind", string)?;
                    Ok(Target::Span { tracks: tracks(o)?, start: o.field("start", beat)?, end: o.field("end", beat)? })
                })?;
                if let Target::Span { start, end, .. } = &target
                    && end <= start
                {
                    return refuse("A span must end after it starts");
                }
                Ok(target)
            }
            Some("section") => model(v, |o| {
                o.field("kind", string)?;
                Ok(Target::Section { section: o.field("section", entity)?, tracks: tracks(o)? })
            }),
            Some("vocal-phrase") => model(v, |o| {
                o.field("kind", string)?;
                Ok(Target::VocalPhrase { track: o.field("track", entity)?, phrase: o.field("phrase", entity)? })
            }),
            Some("vocal-note") => model(v, |o| {
                o.field("kind", string)?;
                Ok(Target::VocalNote { track: o.field("track", entity)?, phrase: o.field("phrase", entity)?, note: o.field("note", entity)? })
            }),
            _ => refuse("Input tag does not match any of the expected directive target kinds"),
        }
    }

    pub fn kind(&self) -> &'static str {
        match self {
            Target::PatternEvent { .. } => "pattern-event",
            Target::Occurrence { .. } => "occurrence",
            Target::Clip { .. } => "clip",
            Target::Span { .. } => "span",
            Target::Section { .. } => "section",
            Target::VocalPhrase { .. } => "vocal-phrase",
            Target::VocalNote { .. } => "vocal-note",
        }
    }

    fn dump(&self) -> Value {
        let mut out = Out::new();
        out.str("kind", self.kind());
        match self {
            Target::PatternEvent { pattern, pattern_revision, event } => {
                out.str("pattern", pattern).int("pattern_revision", *pattern_revision).str("event", event);
            }
            Target::Occurrence { clip, event, pattern_revision } => {
                out.str("clip", clip).str("event", event).put("pattern_revision", pattern_revision.map_or(Value::Null, Value::Int));
            }
            Target::Clip { clip } => {
                out.str("clip", clip);
            }
            Target::Span { tracks, start, end } => {
                out.put("tracks", strs(tracks)).float("start", *start).float("end", *end);
            }
            Target::Section { section, tracks } => {
                out.str("section", section).put("tracks", strs(tracks));
            }
            Target::VocalPhrase { track, phrase } => {
                out.str("track", track).str("phrase", phrase);
            }
            Target::VocalNote { track, phrase, note } => {
                out.str("track", track).str("phrase", phrase).str("note", note);
            }
        }
        out.done()
    }
}

/// Points of a curve value: (beat, value) with the value's own range; beats strictly increase.
fn curve(v: &Value, key: &str, lo: f64, hi: f64) -> R<Value> {
    model(v, |o| {
        let points = o.field("points", |v| {
            items(
                list(v, |v| {
                    model(v, |o| {
                        let b = o.field("beat", |v| within(float(v)?, 0.0, 100_000.0))?;
                        let value = o.field(key, |v| within(float(v)?, lo, hi))?;
                        Ok((b, value))
                    })
                })?,
                1,
                64,
            )
        })?;
        if points.windows(2).any(|w| w[1].0 <= w[0].0) {
            return refuse("Curve points need strictly increasing beats");
        }
        let dumped = points.iter().map(|(b, value)| Out::new().float("beat", *b).float(key, *value).done()).collect();
        Ok(Out::new().put("points", Value::List(dumped)).done())
    })
}

/// The directive's value validated and dumped by its parameter's model.
fn typed_value(parameter: &str, v: &Value) -> R<Value> {
    match parameter {
        "timing.onset" => model(v, |o| {
            let beats = o.or("beats", None, |v| optional(v, |v| within(float(v)?, -1.0, 1.0)))?;
            let ms = o.or("ms", None, |v| optional(v, |v| within(float(v)?, -500.0, 500.0)))?;
            if beats.is_none() && ms.is_none() {
                return refuse("State an onset offset in beats, milliseconds or both");
            }
            let mut out = Out::new();
            if let Some(b) = beats {
                out.float("beats", b);
            }
            if let Some(m) = ms {
                out.float("ms", m);
            }
            Ok(out.done())
        }),
        "timing.gate" => model(v, |o| Ok(Out::new().float("factor", o.field("factor", |v| within(float(v)?, 0.05, 4.0))?).done())),
        "dynamics.level" => model(v, |o| {
            let mark = o.or("mark", None, |v| optional(v, |v| choice(v, &MARKS)))?;
            let db = o.or("db", None, |v| optional(v, |v| within(float(v)?, -24.0, 12.0)))?;
            let steps = o.or("steps", None, |v| optional(v, |v| int_within(strict_int(v)?, -64, 64)))?;
            if mark.is_some() as u8 + db.is_some() as u8 + steps.is_some() as u8 != 1 {
                return refuse("State exactly one of mark, db or steps");
            }
            let mut out = Out::new();
            if let Some(m) = &mark {
                out.str("mark", m);
            }
            if let Some(d) = db {
                out.float("db", d);
            }
            if let Some(s) = steps {
                out.int("steps", s);
            }
            Ok(out.done())
        }),
        "articulation" => model(v, |o| Ok(Out::new().str("name", &o.field("name", |v| choice(v, &ARTICULATIONS))?).done())),
        "dynamics.curve" => curve(v, "db", -36.0, 12.0),
        "vocal.breathiness" | "vocal.tension" => curve(v, "value", -100.0, 100.0),
        "pitch.bend" => curve(v, "cents", -2400.0, 2400.0),
        "expression.curve" => curve(v, "value", 0.0, 1.0),
        "pitch.vibrato" => model(v, |o| {
            let percent = |v: &Value| within(float(v)?, 0.0, 100.0).map(Num::Float);
            let length_percent = o.field("length_percent", |v| within(float(v)?, 0.0, 100.0))?;
            let period = o.or("period_ms", Num::Int(175), |v| within(float(v)?, 5.0, 500.0).map(Num::Float))?;
            let depth = o.or("depth_cents", Num::Int(25), |v| within(float(v)?, 0.0, 200.0).map(Num::Float))?;
            let fade_in = o.or("fade_in_percent", Num::Int(20), percent)?;
            let fade_out = o.or("fade_out_percent", Num::Int(20), percent)?;
            Ok(Out::new()
                .float("length_percent", length_percent)
                .put("period_ms", period.value())
                .put("depth_cents", depth.value())
                .put("fade_in_percent", fade_in.value())
                .put("fade_out_percent", fade_out.value())
                .done())
        }),
        _ => unreachable!("validated parameter"),
    }
}

#[derive(Clone, Debug)]
pub struct DirectiveProvenance {
    pub source: String,
    pub agent: Option<String>,
    pub proposal: Option<String>,
    pub note: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Directive {
    pub id: String,
    pub target: Target,
    pub parameter: String,
    pub value: Value,
    pub provenance: DirectiveProvenance,
    pub note: Option<String>,
}

impl Directive {
    fn read(v: &Value) -> R<Directive> {
        let (id, target, parameter, raw, provenance, note) = model(v, |o| {
            Ok((
                o.field("id", entity)?,
                o.field("target", Target::read)?,
                o.field("parameter", |v| choice(v, &PARAMETERS))?,
                o.field("value", |v| match v {
                    Value::Object(_) => Ok(v),
                    _ => refuse("Input should be a valid dictionary"),
                })?,
                o.field("provenance", |v| {
                    let p = model(v, |o| {
                        Ok(DirectiveProvenance {
                            source: o.field("source", |v| choice(v, &["human", "agent", "proposal"]))?,
                            agent: o.or("agent", None, |v| optional(v, |v| length(string(v)?, 1, 80)))?,
                            proposal: o.or("proposal", None, |v| optional(v, entity))?,
                            note: o.or("note", None, |v| optional(v, text))?,
                        })
                    })?;
                    if p.source == "agent" && p.agent.is_none() {
                        return refuse("An agent directive names its agent");
                    }
                    if p.source == "human" && p.agent.is_some() {
                        return refuse("A human directive does not name an agent");
                    }
                    if (p.source == "proposal") != p.proposal.is_some() {
                        return refuse("A directive applied from a Proposal cites that Proposal");
                    }
                    Ok(p)
                })?,
                o.or("note", None, |v| optional(v, text))?,
            ))
        })?;
        let targets = parameter_targets(&parameter).expect("validated parameter");
        if !targets.contains(&target.kind()) {
            return refuse(format!("{parameter} cannot target {}", target.kind()));
        }
        let value = typed_value(&parameter, raw).map_err(|e| e.at("value"))?;
        Ok(Directive { id, target, parameter, value, provenance, note })
    }

    fn dump(&self) -> Value {
        let mut provenance = Out::new();
        provenance.str("source", &self.provenance.source);
        for (key, value) in [("agent", &self.provenance.agent), ("proposal", &self.provenance.proposal), ("note", &self.provenance.note)] {
            if let Some(v) = value {
                provenance.str(key, v);
            }
        }
        let mut out = Out::new();
        out.str("id", &self.id)
            .put("target", self.target.dump())
            .str("parameter", &self.parameter)
            .put("value", self.value.clone())
            .put("provenance", provenance.done());
        if let Some(note) = &self.note {
            out.str("note", note);
        }
        out.done()
    }
}

#[derive(Clone, Debug)]
pub struct Performance {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub directives: Vec<Directive>,
}

impl Performance {
    pub fn read(v: &Value) -> R<Performance> {
        let p = model(v, |o| {
            Ok(Performance {
                id: o.field("id", entity)?,
                name: o.field("name", |v| length(string(v)?, 1, 100))?,
                description: o.or("description", None, |v| optional(v, |v| length(string(v)?, 0, 1000)))?,
                directives: o.or("directives", Vec::new(), |v| items(list(v, Directive::read)?, 0, 4096))?,
            })
        })?;
        if p.id == NEUTRAL {
            return refuse("'neutral' names the authored interpretation and cannot be a Performance identity");
        }
        Ok(p)
    }

    pub fn dump(&self) -> Value {
        let mut out = Out::new();
        out.str("id", &self.id).str("name", &self.name);
        if let Some(d) = &self.description {
            out.str("description", d);
        }
        out.put("directives", Value::List(self.directives.iter().map(Directive::dump).collect()));
        out.done()
    }
}
