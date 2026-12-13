// SPDX-License-Identifier: GPL-3.0-or-later
//! The authoritative project model (tools/model.py and tools/composition.py): fields, their constraints and
//! defaults, and each model's own validator. Cross-entity rules live in [`super::validate`].

use super::annotation::{Annotation, TrackContextEntry};
use super::audio::{AudioClip, AudioTrack};
use super::performance::Performance;
use super::read::*;
use super::time::MusicalTime;
use crate::canonical::Value;

pub const ARTICULATIONS: [&str; 7] = ["legato", "tenuto", "portato", "staccato", "staccatissimo", "accent", "marcato"];
pub const BUSES: [&str; 2] = ["classical", "electronic"];
pub const ENGINES: [&str; 4] = ["sfizz", "faust", "surge", "graph"];
pub const RIGHTS: &str = "original-reference-pending-human-approval";

pub fn entity(v: &Value) -> R<String> {
    matching(string(v)?, entity_id, "an entity identity")
}

pub fn sha(v: &Value) -> R<String> {
    matching(string(v)?, sha256, "a SHA-256 digest")
}

fn opt_sha(v: &Value) -> R<Option<String>> {
    optional(v, sha)
}

#[derive(Clone, Debug)]
pub struct Note {
    pub beat: f64,
    pub duration: f64,
    pub pitch: i128,
    pub velocity: i128,
}

impl Note {
    fn read(v: &Value) -> R<Note> {
        model(v, |o| {
            Ok(Note {
                beat: o.field("beat", |v| ge(float(v)?, 0.0))?,
                duration: o.field("duration", |v| gt(float(v)?, 0.0))?,
                pitch: o.field("pitch", |v| int_within(int(v)?, 0, 127))?,
                velocity: o.field("velocity", |v| int_within(int(v)?, 1, 127))?,
            })
        })
    }

    fn dump(&self) -> Value {
        Out::new().float("beat", self.beat).float("duration", self.duration).int("pitch", self.pitch).int("velocity", self.velocity).done()
    }
}

#[derive(Clone, Debug)]
pub struct Section {
    pub id: String,
    pub name: String,
    pub start: f64,
    pub end: f64,
}

impl Section {
    fn read(v: &Value) -> R<Section> {
        model(v, |o| {
            Ok(Section {
                id: o.field("id", string)?,
                name: o.field("name", string)?,
                start: o.field("start", |v| ge(float(v)?, 0.0))?,
                end: o.field("end", |v| gt(float(v)?, 0.0))?,
            })
        })
    }

    fn dump(&self) -> Value {
        Out::new().str("id", &self.id).str("name", &self.name).float("start", self.start).float("end", self.end).done()
    }
}

/// An automation breakpoint (model.Point): a level from 0 to 2 at a beat.
#[derive(Clone, Debug)]
pub struct Point {
    pub beat: f64,
    pub value: f64,
}

impl Point {
    pub fn read(v: &Value) -> R<Point> {
        model(v, |o| Ok(Point { beat: o.field("beat", |v| ge(float(v)?, 0.0))?, value: o.field("value", |v| within(float(v)?, 0.0, 2.0))? }))
    }

    pub fn dump(&self) -> Value {
        Out::new().float("beat", self.beat).float("value", self.value).done()
    }
}

#[derive(Clone, Debug)]
pub struct Effects {
    pub highpass: f64,
    pub lowpass: f64,
    pub reverb: f64,
    pub room: f64,
}

impl Default for Effects {
    fn default() -> Effects {
        Effects { highpass: 30.0, lowpass: 18000.0, reverb: 0.1, room: 0.65 }
    }
}

impl Effects {
    fn read(v: &Value) -> R<Effects> {
        let d = Effects::default();
        model(v, |o| {
            Ok(Effects {
                highpass: o.or("highpass", d.highpass, |v| within(float(v)?, 10.0, 10000.0))?,
                lowpass: o.or("lowpass", d.lowpass, |v| within(float(v)?, 50.0, 20000.0))?,
                reverb: o.or("reverb", d.reverb, |v| within(float(v)?, 0.0, 1.0))?,
                room: o.or("room", d.room, |v| within(float(v)?, 0.0, 1.0))?,
            })
        })
    }

    fn dump(&self) -> Value {
        Out::new().float("highpass", self.highpass).float("lowpass", self.lowpass).float("reverb", self.reverb).float("room", self.room).done()
    }
}

/// The mix fields every production lane shares (model.MixTrack).
#[derive(Clone, Debug)]
pub struct Mix {
    pub id: String,
    pub name: String,
    pub bus: String,
    pub gain_db: f64,
    pub pan: f64,
    pub effects: Effects,
    pub expression: Vec<Point>,
}

impl Mix {
    /// Reads the mix fields; `id` and `name` are decoded by the caller's rules.
    pub fn read(o: &mut Obj, id: impl FnOnce(&Value) -> R<String>, name: impl FnOnce(&Value) -> R<String>) -> R<Mix> {
        Ok(Mix {
            id: o.field("id", id)?,
            name: o.field("name", name)?,
            bus: o.field("bus", |v| choice(v, &BUSES))?,
            gain_db: o.field("gain_db", |v| within(float(v)?, -80.0, 12.0))?,
            pan: o.field("pan", |v| within(float(v)?, -1.0, 1.0))?,
            effects: o.or("effects", Effects::default(), Effects::read)?,
            expression: o.or("expression", Vec::new(), |v| list(v, Point::read))?,
        })
    }

    pub fn dump(&self, out: &mut Out) {
        out.str("id", &self.id).str("name", &self.name).str("bus", &self.bus).float("gain_db", self.gain_db).float("pan", self.pan);
        out.put("effects", self.effects.dump());
        out.put("expression", Value::List(self.expression.iter().map(Point::dump).collect()));
    }
}

/// A Track: its mix, its Instrument and, in schema 1 only, its notes.
#[derive(Clone, Debug)]
pub struct Track {
    pub mix: Mix,
    pub instrument: String,
    pub notes: Option<Vec<Note>>,
}

impl Track {
    fn read(v: &Value, with_notes: bool) -> R<Track> {
        model(v, |o| {
            let mix = Mix::read(o, string, string)?;
            let instrument = o.field("instrument", string)?;
            let notes = if with_notes { Some(o.field("notes", |v| list(v, Note::read))?) } else { None };
            Ok(Track { mix, instrument, notes })
        })
    }

    fn dump(&self) -> Value {
        let mut out = Out::new();
        self.mix.dump(&mut out);
        out.str("instrument", &self.instrument);
        if let Some(notes) = &self.notes {
            out.put("notes", Value::List(notes.iter().map(Note::dump).collect()));
        }
        out.done()
    }

    pub fn id(&self) -> &str {
        &self.mix.id
    }
}

#[derive(Clone, Debug)]
pub enum SamplePitch {
    Chromatic { root_key: i128, tune_cents: Num },
    Native,
}

impl SamplePitch {
    fn read(v: &Value) -> R<SamplePitch> {
        let mode = match v {
            Value::Object(entries) => entries.iter().find(|(k, _)| k == "mode").map(|(_, v)| v),
            _ => return refuse("Input should be a valid dictionary"),
        };
        match mode {
            Some(Value::Str(m)) if m == "chromatic" => model(v, |o| {
                o.field("mode", string)?;
                Ok(SamplePitch::Chromatic {
                    root_key: o.field("root_key", |v| int_within(strict_int(v)?, 0, 127))?,
                    tune_cents: o.or("tune_cents", Num::Int(0), |v| within(strict_float(v)?, -100.0, 100.0).map(Num::Float))?,
                })
            }),
            Some(Value::Str(m)) if m == "native" => model(v, |o| {
                o.field("mode", string)?;
                Ok(SamplePitch::Native)
            }),
            Some(_) => refuse("Input tag does not match any of the expected tags: 'chromatic', 'native'"),
            None => refuse("Unable to extract tag using discriminator 'mode'"),
        }
    }

    fn dump(&self) -> Value {
        match self {
            SamplePitch::Chromatic { root_key, tune_cents } => {
                Out::new().str("mode", "chromatic").int("root_key", *root_key).put("tune_cents", tune_cents.value()).done()
            }
            SamplePitch::Native => Out::new().str("mode", "native").done(),
        }
    }

    pub fn native(&self) -> bool {
        matches!(self, SamplePitch::Native)
    }
}

#[derive(Clone, Debug)]
pub struct GraphPin {
    pub owner: Option<String>,
    pub id: String,
    pub revision: String,
}

impl GraphPin {
    fn read(v: &Value) -> R<GraphPin> {
        model(v, |o| {
            Ok(GraphPin {
                owner: o.or("owner", None, |v| optional(v, |v| matching(string(v)?, owner, "an owner")))?,
                id: o.field("id", |v| matching(string(v)?, slug, "a graph identity"))?,
                revision: o.field("revision", sha)?,
            })
        })
    }

    fn dump(&self) -> Value {
        Out::new().put("owner", opt_str(&self.owner)).str("id", &self.id).str("revision", &self.revision).done()
    }
}

#[derive(Clone, Debug)]
pub struct MacroDestination {
    pub parameter: String,
    pub at_minimum: f64,
    pub at_maximum: f64,
}

#[derive(Clone, Debug)]
pub struct Macro {
    pub id: String,
    pub label: String,
    pub minimum: f64,
    pub maximum: f64,
    pub value: f64,
    pub destinations: Vec<MacroDestination>,
}

impl Macro {
    fn read(v: &Value) -> R<Macro> {
        let m = model(v, |o| {
            Ok(Macro {
                id: o.field("id", |v| matching(string(v)?, slug, "a macro identity"))?,
                label: o.field("label", |v| length(string(v)?, 1, 48))?,
                minimum: o.or("minimum", 0.0, float)?,
                maximum: o.or("maximum", 1.0, float)?,
                value: o.field("value", float)?,
                destinations: o.field("destinations", |v| {
                    items(
                        list(v, |v| {
                            model(v, |o| {
                                Ok(MacroDestination {
                                    parameter: o.field("parameter", |v| matching(string(v)?, slug, "a parameter"))?,
                                    at_minimum: o.field("at_minimum", float)?,
                                    at_maximum: o.field("at_maximum", float)?,
                                })
                            })
                        })?,
                        1,
                        8,
                    )
                })?,
            })
        })?;
        if !(m.minimum < m.maximum) || !(m.minimum <= m.value && m.value <= m.maximum) {
            return refuse(format!("Macro {} needs minimum < maximum and a value between them", m.id));
        }
        if !distinct(m.destinations.iter().map(|d| d.parameter.as_str())) {
            return refuse(format!("Macro {} names a destination twice", m.id));
        }
        Ok(m)
    }

    fn dump(&self) -> Value {
        let destinations = self
            .destinations
            .iter()
            .map(|d| Out::new().str("parameter", &d.parameter).float("at_minimum", d.at_minimum).float("at_maximum", d.at_maximum).done())
            .collect();
        Out::new()
            .str("id", &self.id)
            .str("label", &self.label)
            .float("minimum", self.minimum)
            .float("maximum", self.maximum)
            .float("value", self.value)
            .put("destinations", Value::List(destinations))
            .done()
    }
}

#[derive(Clone, Debug)]
pub struct NativeBinding {
    pub graph: GraphPin,
    pub policy: String,
    pub pitch: String,
    pub fixed_key: i128,
    pub velocity_curve: f64,
    pub expression: f64,
    pub tail_seconds: f64,
    pub macros: Vec<Macro>,
}

impl NativeBinding {
    fn read(v: &Value) -> R<NativeBinding> {
        let b = model(v, |o| {
            Ok(NativeBinding {
                graph: o.field("graph", GraphPin::read)?,
                policy: o.or("policy", "refuse".into(), |v| choice(v, &["refuse", "steal", "legato"]))?,
                pitch: o.or("pitch", "key".into(), |v| choice(v, &["key", "fixed"]))?,
                fixed_key: o.or("fixed_key", 60, |v| int_within(strict_int(v)?, 0, 127))?,
                velocity_curve: o.or("velocity_curve", 1.0, |v| within(float(v)?, 0.25, 4.0))?,
                expression: o.or("expression", 0.5, |v| within(float(v)?, 0.0, 1.0))?,
                tail_seconds: o.or("tail_seconds", 0.05, |v| within(float(v)?, 0.0, 10.0))?,
                macros: o.or("macros", Vec::new(), |v| items(list(v, Macro::read)?, 0, 8))?,
            })
        })?;
        if !distinct(b.macros.iter().map(|m| m.id.as_str())) {
            return refuse("Macro identities must be distinct");
        }
        Ok(b)
    }

    fn dump(&self) -> Value {
        let mut out = Out::new();
        out.put("graph", self.graph.dump())
            .str("policy", &self.policy)
            .str("pitch", &self.pitch)
            .int("fixed_key", self.fixed_key)
            .float("velocity_curve", self.velocity_curve)
            .float("expression", self.expression)
            .float("tail_seconds", self.tail_seconds);
        if !self.macros.is_empty() {
            out.put("macros", Value::List(self.macros.iter().map(Macro::dump).collect()));
        }
        out.done()
    }
}

#[derive(Clone, Debug)]
pub struct Instrument {
    pub id: String,
    pub name: Option<String>,
    pub engine: String,
    pub path: String,
    pub voices: i128,
    pub parameters: Vec<(String, f64)>,
    pub assets: Vec<String>,
    pub sample_pitch: Option<SamplePitch>,
    pub articulations: Vec<(String, i128)>,
    pub native: Option<NativeBinding>,
}

impl Instrument {
    fn read(v: &Value) -> R<Instrument> {
        let i = model(v, |o| {
            Ok(Instrument {
                id: o.field("id", string)?,
                name: o.or("name", None, |v| optional(v, |v| length(string(v)?, 1, 120)))?,
                engine: o.field("engine", |v| choice(v, &ENGINES))?,
                path: o.field("path", string)?,
                voices: o.or("voices", 16, |v| int_within(int(v)?, 1, 64))?,
                parameters: o.or("parameters", Vec::new(), |v| dict(v, float))?,
                assets: o.or("assets", Vec::new(), |v| list(v, string))?,
                sample_pitch: o.or("sample_pitch", None, |v| optional(v, SamplePitch::read))?,
                articulations: o.or("articulations", Vec::new(), |v| {
                    let entries = dict(v, |v| model(v, |o| o.field("keyswitch", |v| int_within(strict_int(v)?, 0, 127))))?;
                    for (name, _) in &entries {
                        if !ARTICULATIONS.contains(&name.as_str()) {
                            return refuse(format!("{name}: Input should be an articulation"));
                        }
                    }
                    Ok(entries)
                })?,
                native: o.or("native", None, |v| optional(v, NativeBinding::read))?,
            })
        })?;
        if (i.engine == "graph") != i.native.is_some() {
            return refuse("A native Graph Instrument (engine graph) needs its binding, and only it has one");
        }
        if i.native.as_ref().is_some_and(|n| n.policy == "legato") && i.voices != 1 {
            return refuse("Legato continues one voice: a legato Instrument has exactly 1 voice");
        }
        if i.sample_pitch.is_some() && i.engine != "sfizz" {
            return refuse("Sample pitch mapping requires an SFZ instrument");
        }
        if !i.articulations.is_empty() && i.engine != "sfizz" {
            return refuse("Keyswitch articulations require an SFZ instrument");
        }
        Ok(i)
    }

    fn dump(&self) -> Value {
        let mut out = Out::new();
        out.str("id", &self.id);
        if let Some(name) = &self.name {
            out.str("name", name);
        }
        out.str("engine", &self.engine).str("path", &self.path).int("voices", self.voices);
        out.put("parameters", Value::Object(self.parameters.iter().map(|(k, v)| (k.clone(), Value::Float(*v))).collect()));
        out.put("assets", strs(&self.assets));
        out.put("sample_pitch", self.sample_pitch.as_ref().map_or(Value::Null, SamplePitch::dump));
        if !self.articulations.is_empty() {
            let entries = self.articulations.iter().map(|(k, v)| (k.clone(), Out::new().int("keyswitch", *v).done())).collect();
            out.put("articulations", Value::Object(entries));
        }
        if let Some(native) = &self.native {
            out.put("native", native.dump());
        }
        out.done()
    }
}

#[derive(Clone, Debug)]
pub struct Master {
    pub target_lufs: Num,
    pub max_true_peak: Num,
    pub compressor_threshold: Num,
    pub compressor_ratio: f64,
}

impl Default for Master {
    fn default() -> Master {
        Master { target_lufs: Num::Int(-16), max_true_peak: Num::Int(-1), compressor_threshold: Num::Int(-18), compressor_ratio: 1.3 }
    }
}

impl Master {
    fn read(v: &Value) -> R<Master> {
        let d = Master::default();
        model(v, |o| {
            Ok(Master {
                target_lufs: o.or("target_lufs", d.target_lufs, |v| within(float(v)?, -30.0, -8.0).map(Num::Float))?,
                max_true_peak: o.or("max_true_peak", d.max_true_peak, |v| within(float(v)?, -6.0, -0.1).map(Num::Float))?,
                compressor_threshold: o.or("compressor_threshold", d.compressor_threshold, |v| float(v).map(Num::Float))?,
                compressor_ratio: o.or("compressor_ratio", d.compressor_ratio, |v| within(float(v)?, 1.0, 4.0))?,
            })
        })
    }

    fn dump(&self) -> Value {
        Out::new()
            .put("target_lufs", self.target_lufs.value())
            .put("max_true_peak", self.max_true_peak.value())
            .put("compressor_threshold", self.compressor_threshold.value())
            .float("compressor_ratio", self.compressor_ratio)
            .done()
    }
}

// ---- schema 2: musical definitions and placements ---------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct Event {
    pub id: String,
    pub kind: String,
    pub beat: f64,
    pub duration: f64,
    pub key: i128,
    pub velocity: i128,
}

impl Event {
    fn read(v: &Value) -> R<Event> {
        model(v, |o| {
            Ok(Event {
                id: o.field("id", entity)?,
                kind: o.field("kind", |v| choice(v, &["note", "trigger"]))?,
                beat: o.field("beat", |v| ge(strict_float(v)?, 0.0))?,
                duration: o.field("duration", |v| gt(strict_float(v)?, 0.0))?,
                key: o.field("key", |v| int_within(strict_int(v)?, 0, 127))?,
                velocity: o.field("velocity", |v| int_within(strict_int(v)?, 1, 127))?,
            })
        })
    }

    fn dump(&self) -> Value {
        Out::new()
            .str("id", &self.id)
            .str("kind", &self.kind)
            .float("beat", self.beat)
            .float("duration", self.duration)
            .int("key", self.key)
            .int("velocity", self.velocity)
            .done()
    }
}

#[derive(Clone, Debug)]
pub struct Pattern {
    pub id: String,
    pub revision: i128,
    pub name: Option<String>,
    pub duration: f64,
    pub events: Vec<Event>,
    pub description: Option<String>,
}

impl Pattern {
    fn read(v: &Value) -> R<Pattern> {
        let p = model(v, |o| {
            Ok(Pattern {
                id: o.field("id", entity)?,
                revision: o.or("revision", 1, |v| int_within(strict_int(v)?, 1, i128::MAX))?,
                name: o.or("name", None, |v| optional(v, |v| length(string(v)?, 1, 100)))?,
                duration: o.field("duration", |v| gt(strict_float(v)?, 0.0))?,
                events: o.or("events", Vec::new(), |v| list(v, Event::read))?,
                description: o.or("description", None, |v| optional(v, |v| length(string(v)?, 0, 1000)))?,
            })
        })?;
        super::validate::pattern_extent(&p)?;
        Ok(p)
    }

    fn dump(&self) -> Value {
        Out::new()
            .str("id", &self.id)
            .int("revision", self.revision)
            .put("name", opt_str(&self.name))
            .float("duration", self.duration)
            .put("events", Value::List(self.events.iter().map(Event::dump).collect()))
            .put("description", opt_str(&self.description))
            .done()
    }
}

#[derive(Clone, Debug)]
pub struct Clip {
    pub id: String,
    pub pattern: String,
    pub pattern_revision: i128,
    pub track: String,
    pub start: f64,
    pub source_start: Num,
    pub duration: f64,
}

impl Clip {
    fn read(v: &Value) -> R<Clip> {
        model(v, |o| {
            Ok(Clip {
                id: o.field("id", entity)?,
                pattern: o.field("pattern", entity)?,
                pattern_revision: o.field("pattern_revision", |v| int_within(strict_int(v)?, 1, i128::MAX))?,
                track: o.field("track", entity)?,
                start: o.field("start", |v| ge(strict_float(v)?, 0.0))?,
                source_start: o.or("source_start", Num::Int(0), |v| ge(strict_float(v)?, 0.0).map(Num::Float))?,
                duration: o.field("duration", |v| gt(strict_float(v)?, 0.0))?,
            })
        })
    }

    fn dump(&self) -> Value {
        Out::new()
            .str("id", &self.id)
            .str("pattern", &self.pattern)
            .int("pattern_revision", self.pattern_revision)
            .str("track", &self.track)
            .float("start", self.start)
            .put("source_start", self.source_start.value())
            .float("duration", self.duration)
            .done()
    }
}

#[derive(Clone, Debug, Default)]
pub struct Journal {
    pub undo: Vec<String>,
    pub redo: Vec<String>,
    pub recent: Vec<String>,
    pub anchor: Option<String>,
}

impl Journal {
    fn read(v: &Value) -> R<Journal> {
        model(v, |o| {
            Ok(Journal {
                undo: o.or("undo", Vec::new(), |v| items(list(v, sha)?, 0, 32))?,
                redo: o.or("redo", Vec::new(), |v| items(list(v, sha)?, 0, 32))?,
                recent: o.or("recent", Vec::new(), |v| items(list(v, string)?, 0, 32))?,
                anchor: o.or("anchor", None, opt_sha)?,
            })
        })
    }

    fn dump(&self) -> Value {
        Out::new().put("undo", strs(&self.undo)).put("redo", strs(&self.redo)).put("recent", strs(&self.recent)).put("anchor", opt_str(&self.anchor)).done()
    }
}

/// The parts of schema 2 that only Python validates (vocal renderers, Production processors): their presence
/// makes the document Unsupported once every native check has passed.
#[derive(Clone, Debug, Default)]
pub struct Deferred {
    pub reasons: Vec<&'static str>,
}

/// A project manifest of composition schema 1 or 2.
#[derive(Clone, Debug)]
pub struct Project {
    pub schema_version: i128,
    pub id: String,
    pub title: String,
    pub project_type: String,
    pub work_id: String,
    pub arrangement_id: String,
    pub production_id: String,
    pub revision: i128,
    pub tempo: f64,
    pub meter: String,
    pub key: String,
    pub beats: f64,
    pub tail_seconds: Num,
    pub sample_rate: i128,
    pub seed: i128,
    pub sections: Vec<Section>,
    pub harmony: Vec<String>,
    pub instruments: Vec<Instrument>,
    pub tracks: Vec<Track>,
    pub mastering: Master,
    pub rights: String,
    /// Schema 2 only.
    pub v2: Option<Composition>,
}

/// The fields schema 2 adds.
#[derive(Clone, Debug, Default)]
pub struct Composition {
    pub time: Option<MusicalTime>,
    pub patterns: Vec<Pattern>,
    pub clips: Vec<Clip>,
    pub journal: Journal,
    pub audio_tracks: Vec<AudioTrack>,
    pub audio_clips: Vec<AudioClip>,
    pub track_context: Vec<TrackContextEntry>,
    pub annotations: Vec<Annotation>,
    pub performances: Vec<Performance>,
    pub selected_performance: Option<String>,
    pub selected_production: Option<String>,
    /// Schema 2 lists that are only validated by Python, when present (their raw values).
    pub deferred: Vec<(&'static str, Value)>,
}

/// Lists whose entries only Python validates: (field, maximum length, omitted from the dump when empty).
const DEFERRED: [(&str, usize, bool); 6] = [
    ("voices", 32, false),
    ("vocal_tracks", 32, false),
    ("vocal_lyrics", 128, true),
    ("vocal_ensembles", 32, true),
    ("take_selections", 4096, true),
    ("productions", 32, true),
];

impl Project {
    /// Validates a decoded manifest as `read_project` does: schema 2 when `schema_version == 2`, else schema 1.
    pub fn read(v: &Value, schema: Option<u8>) -> R<Project> {
        let version = match schema {
            Some(s) => s,
            None => match v {
                Value::Object(entries) => match entries.iter().find(|(k, _)| k == "schema_version").map(|(_, v)| v) {
                    Some(Value::Int(2)) => 2,
                    Some(Value::Float(f)) if *f == 2.0 => 2,
                    _ => 1,
                },
                _ => return refuse("Project manifest must be an object"),
            },
        };
        let v2 = version == 2;
        model(v, |o| {
            let schema_version = if v2 { o.field("schema_version", |v| int_choice(v, &[2]))? } else { o.or("schema_version", 1, |v| int_choice(v, &[1]))? };
            let id = o.field("id", string)?;
            let title = o.field("title", string)?;
            let project_type = o.or("project_type", "composition".to_string(), string)?;
            let work_id = o.field("work_id", string)?;
            let arrangement_id = o.field("arrangement_id", string)?;
            let production_id = o.field("production_id", string)?;
            let revision = o.field("revision", |v| int_within(int(v)?, 1, i128::MAX))?;
            let tempo = o.field("tempo", |v| gt(float(v)?, 20.0).and_then(|t| lt(t, 300.0)))?;
            let meter = if v2 {
                o.or("meter", "4/4".to_string(), |v| matching(string(v)?, meter_text, "a meter"))?
            } else {
                o.or("meter", "4/4".to_string(), |v| choice(v, &["4/4"]))?
            };
            let key = o.field("key", string)?;
            let beats = o.field("beats", |v| gt(float(v)?, 0.0))?;
            let tail_seconds = o.or("tail_seconds", Num::Int(8), |v| within(float(v)?, 2.0, 30.0).map(Num::Float))?;
            let sample_rate = o.or("sample_rate", 48000, |v| int_choice(v, &[48000]))?;
            let seed = o.field("seed", int)?;
            let sections = o.field("sections", |v| list(v, Section::read))?;
            let harmony = o.field("harmony", |v| list(v, string))?;
            let instruments = o.field("instruments", |v| list(v, Instrument::read))?;
            let tracks = o.field("tracks", |v| list(v, |v| Track::read(v, !v2)))?;
            let mastering = o.or("mastering", Master::default(), Master::read)?;
            let rights = o.field("rights", |v| choice(v, &[RIGHTS]))?;
            let composition = if v2 { Some(Composition::read(o)?) } else { None };
            Ok(Project {
                schema_version,
                id,
                title,
                project_type,
                work_id,
                arrangement_id,
                production_id,
                revision,
                tempo,
                meter,
                key,
                beats,
                tail_seconds,
                sample_rate,
                seed,
                sections,
                harmony,
                instruments,
                tracks,
                mastering,
                rights,
                v2: composition,
            })
        })
    }

    /// `model_dump()`: the normalized document.
    pub fn dump(&self) -> Value {
        let mut out = Out(Vec::with_capacity(40));
        out.int("schema_version", self.schema_version)
            .str("id", &self.id)
            .str("title", &self.title)
            .str("project_type", &self.project_type)
            .str("work_id", &self.work_id)
            .str("arrangement_id", &self.arrangement_id)
            .str("production_id", &self.production_id)
            .int("revision", self.revision)
            .float("tempo", self.tempo)
            .str("meter", &self.meter)
            .str("key", &self.key)
            .float("beats", self.beats)
            .put("tail_seconds", self.tail_seconds.value())
            .int("sample_rate", self.sample_rate)
            .int("seed", self.seed)
            .put("sections", Value::List(self.sections.iter().map(Section::dump).collect()))
            .put("harmony", strs(&self.harmony))
            .put("instruments", Value::List(self.instruments.iter().map(Instrument::dump).collect()))
            .put("tracks", Value::List(self.tracks.iter().map(Track::dump).collect()))
            .put("mastering", self.mastering.dump())
            .str("rights", &self.rights);
        if let Some(c) = &self.v2 {
            c.dump(&mut out);
        }
        out.done()
    }
}

impl Composition {
    fn read(o: &mut Obj) -> R<Composition> {
        let mut c = Composition {
            time: o.or("time", None, |v| optional(v, MusicalTime::read))?,
            patterns: o.or("patterns", Vec::new(), |v| list(v, Pattern::read))?,
            clips: o.or("clips", Vec::new(), |v| list(v, Clip::read))?,
            journal: o.or("journal", Journal::default(), Journal::read)?,
            audio_tracks: o.or("audio_tracks", Vec::new(), |v| items(list(v, AudioTrack::read)?, 0, 32))?,
            audio_clips: o.or("audio_clips", Vec::new(), |v| items(list(v, AudioClip::read)?, 0, 512))?,
            track_context: o.or("track_context", Vec::new(), |v| items(list(v, TrackContextEntry::read)?, 0, 128))?,
            annotations: o.or("annotations", Vec::new(), |v| items(list(v, Annotation::read)?, 0, 2048))?,
            performances: o.or("performances", Vec::new(), |v| items(list(v, Performance::read)?, 0, 64))?,
            selected_performance: o.or("selected_performance", None, |v| optional(v, entity))?,
            selected_production: o.or("selected_production", None, |v| optional(v, entity))?,
            deferred: Vec::new(),
        };
        for (field, maximum, _) in DEFERRED {
            if let Some(value) = o.get(field) {
                match value {
                    Value::List(entries) if entries.len() > maximum => return refuse(format!("{field}: List should have at most {maximum} items")),
                    Value::List(entries) if entries.is_empty() => {}
                    Value::List(_) => c.deferred.push((field, value.clone())),
                    _ => return refuse(format!("{field}: Input should be a valid list")),
                }
            }
        }
        Ok(c)
    }

    fn dump(&self, out: &mut Out) {
        if let Some(time) = &self.time {
            out.put("time", time.dump());
        }
        out.put("patterns", Value::List(self.patterns.iter().map(Pattern::dump).collect()));
        out.put("clips", Value::List(self.clips.iter().map(Clip::dump).collect()));
        out.put("journal", self.journal.dump());
        for (field, _, omit_empty) in DEFERRED {
            if !omit_empty {
                out.put(field, Value::List(Vec::new()));
            }
        }
        if !self.audio_tracks.is_empty() {
            out.put("audio_tracks", Value::List(self.audio_tracks.iter().map(AudioTrack::dump).collect()));
        }
        if !self.audio_clips.is_empty() {
            out.put("audio_clips", Value::List(self.audio_clips.iter().map(AudioClip::dump).collect()));
        }
        if !self.track_context.is_empty() {
            out.put("track_context", Value::List(self.track_context.iter().map(TrackContextEntry::dump).collect()));
        }
        if !self.annotations.is_empty() {
            out.put("annotations", Value::List(self.annotations.iter().map(Annotation::dump).collect()));
        }
        if !self.performances.is_empty() {
            out.put("performances", Value::List(self.performances.iter().map(Performance::dump).collect()));
        }
        if let Some(selected) = &self.selected_performance {
            out.str("selected_performance", selected);
        }
        if let Some(selected) = &self.selected_production {
            out.str("selected_production", selected);
        }
    }
}

/// Whether every item is distinct.
pub fn distinct<'a>(items: impl Iterator<Item = &'a str>) -> bool {
    let mut seen = std::collections::HashSet::new();
    items.into_iter().all(|item| seen.insert(item))
}
