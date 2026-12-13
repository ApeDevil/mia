// SPDX-License-Identifier: GPL-3.0-or-later
//! The rules between entities: `Project.relationships` (schema 1), `ProjectV2.relationships` (schema 2) and the
//! placement projection they share (composition.project_events). Decimal arithmetic follows Python's
//! `Decimal(str(x))` with 28 significant digits, so a boundary case refuses exactly where Python refuses.

use super::model::{distinct, Pattern, Project};
use super::num::Dec;
use super::read::*;
use super::time::TimeMap;
use std::collections::{HashMap, HashSet};

/// Engines whose execution lanes realize overlapping equal-key events (capabilities.OVERLAP_ENGINES).
const OVERLAP_ENGINES: [&str; 3] = ["sfizz", "faust", "graph"];
const EXTEND: &str = "append a Section (section_append) to extend the arrangement, or place it earlier";

/// Pattern.event_extent: distinct Event identities, each Event inside the Pattern.
pub fn pattern_extent(p: &Pattern) -> R<()> {
    if !distinct(p.events.iter().map(|e| e.id.as_str())) {
        return refuse("Duplicate event identity");
    }
    let duration = Dec::of(p.duration);
    if p.events.iter().any(|e| Dec::of(e.beat).add(Dec::of(e.duration)).gt(duration)) {
        return refuse("Event exceeds pattern duration");
    }
    Ok(())
}

/// Project.validate_context, shared by both schemas.
fn context(p: &Project) -> R<()> {
    let ids = [&p.work_id, &p.arrangement_id, &p.production_id]
        .into_iter()
        .map(String::as_str)
        .chain(p.sections.iter().map(|s| s.id.as_str()))
        .chain(p.tracks.iter().map(|t| t.id()))
        .chain(p.instruments.iter().map(|i| i.id.as_str()));
    if !distinct(ids) {
        return refuse("Duplicate stable identifier");
    }
    let mut end = 0.0;
    for s in &p.sections {
        if s.start != end || s.end <= s.start {
            return refuse("Sections must cover timeline contiguously");
        }
        end = s.end;
    }
    if end != p.beats {
        return refuse("Sections do not cover project duration");
    }
    let instruments: HashSet<&str> = p.instruments.iter().map(|i| i.id.as_str()).collect();
    for t in &p.tracks {
        if !instruments.contains(t.instrument.as_str()) {
            return refuse(format!("Unresolved instrument {}", t.instrument));
        }
        timeline(t.mix.expression.iter().map(|point| point.beat), p.beats, "Invalid automation timeline")?;
    }
    Ok(())
}

/// Breakpoint beats strictly increase and stay inside the arrangement.
fn timeline(beats: impl Iterator<Item = f64>, end: f64, message: &str) -> R<()> {
    let mut previous: Option<f64> = None;
    for b in beats {
        if previous.is_some_and(|p| b <= p) || b > end {
            return refuse(message);
        }
        previous = Some(b);
    }
    Ok(())
}

/// Schema 1: context, and every Track plays at least one note inside the arrangement.
fn v1(p: &Project) -> R<()> {
    context(p)?;
    for t in &p.tracks {
        let notes = t.notes.as_ref().expect("schema 1 notes");
        if notes.is_empty() {
            return refuse("Empty musical track");
        }
        if notes.iter().any(|n| n.beat + n.duration > p.beats + 1e-6) {
            return refuse("Note exceeds timeline");
        }
    }
    Ok(())
}

/// One placed occurrence (composition.project_events): its exact decimal onset and gate, key and velocity.
#[derive(Clone, Copy, Debug)]
pub struct Placed<'a> {
    pub clip: &'a str,
    pub event: &'a str,
    pub beat: f64,
    pub duration: f64,
    pub key: i128,
}

/// composition.project_events: the placed occurrences of every Track, or the refusal.
pub fn project_events<'a>(p: &'a Project) -> R<HashMap<&'a str, Vec<Placed<'a>>>> {
    let c = p.v2.as_ref().expect("schema 2");
    let mut by_revision = HashMap::with_capacity(c.patterns.len());
    for pattern in &c.patterns {
        if by_revision.insert((pattern.id.as_str(), pattern.revision), pattern).is_some() {
            return refuse("Duplicate pattern revision identity");
        }
    }
    if !distinct(c.clips.iter().map(|clip| clip.id.as_str())) {
        return refuse("Duplicate clip identity");
    }
    let mut owners: HashMap<&str, &str> = HashMap::new();
    for pattern in &c.patterns {
        for event in &pattern.events {
            if *owners.entry(event.id.as_str()).or_insert(pattern.id.as_str()) != pattern.id {
                return refuse("Duplicate event identity across patterns");
            }
        }
    }
    let tracks: HashMap<&str, &str> = p.tracks.iter().map(|t| (t.id(), t.instrument.as_str())).collect();
    let instruments: HashMap<&str, &super::model::Instrument> = p.instruments.iter().map(|i| (i.id.as_str(), i)).collect();
    let mut placed: HashMap<&str, Vec<Placed>> = p.tracks.iter().map(|t| (t.id(), Vec::new())).collect();
    let end = Dec::of(p.beats);
    for clip in &c.clips {
        let Some(instrument_id) = tracks.get(clip.track.as_str()) else {
            return refuse(format!("Clip {} references unknown track", clip.id));
        };
        let Some(pattern) = by_revision.get(&(clip.pattern.as_str(), clip.pattern_revision)) else {
            return refuse(format!("Clip {} references unknown pattern revision", clip.id));
        };
        let (offset, length, start) = (Dec::of(clip.source_start.get()), Dec::of(clip.duration), Dec::of(clip.start));
        let window_end = offset.add(length);
        if window_end.gt(Dec::of(pattern.duration)) {
            return refuse(format!("Clip {} exceeds pattern source window", clip.id));
        }
        if start.add(length).gt(end) {
            return refuse(format!("Clip {} would end after the end of the arrangement: {EXTEND}", clip.id));
        }
        let mapping = instruments.get(instrument_id).and_then(|i| i.sample_pitch.as_ref());
        let notes = placed.get_mut(clip.track.as_str()).expect("known track");
        for event in &pattern.events {
            let (onset, gate) = (Dec::of(event.beat), Dec::of(event.duration));
            let release = onset.add(gate);
            if onset.ge(window_end) || release.le(offset) {
                continue;
            }
            if onset.lt(offset) || release.gt(window_end) {
                return refuse(format!("Clip {} trims sustained event {}", clip.id, event.id));
            }
            if let Some(mapping) = mapping
                && mapping.native() != (event.kind == "trigger")
            {
                return refuse(format!("Clip {} has an incompatible sampler pitch mode", clip.id));
            }
            let beat = start.add(onset).sub(offset).to_f64();
            notes.push(Placed { clip: &clip.id, event: &event.id, beat, duration: event.duration, key: event.key });
        }
    }
    for track in &p.tracks {
        let notes = placed.get_mut(track.id()).expect("known track");
        notes.sort_by(|a, b| a.beat.partial_cmp(&b.beat).expect("finite beats"));  // stable; -0.0 equals 0.0 as in Python
        let overlapping = instruments.get(track.instrument.as_str()).is_some_and(|i| OVERLAP_ENGINES.contains(&i.engine.as_str()));
        if overlapping {
            continue;
        }
        let mut ends: HashMap<i128, Dec> = HashMap::new();
        for note in notes.iter() {
            let onset = Dec::of(note.beat);
            if ends.get(&note.key).is_some_and(|e| onset.lt(*e)) {
                return refuse(format!("Overlapping equal-key events on track {}, key {}", track.id(), note.key));
            }
            ends.insert(note.key, onset.add(Dec::of(note.duration)));
        }
    }
    Ok(placed)
}

/// Schema 2: ProjectV2.relationships without the parts only Python validates.
fn v2(p: &Project) -> R<()> {
    let c = p.v2.as_ref().expect("schema 2");
    context(p)?;
    if let Some(time) = &c.time {
        time.against(p.tempo, &p.meter, p.beats)?;
    }
    if !distinct(c.performances.iter().map(|x| x.id.as_str())) {
        return refuse("Duplicate Performance identity");
    }
    if !distinct(c.performances.iter().flat_map(|x| x.directives.iter().map(|d| d.id.as_str()))) {
        return refuse("Duplicate expression directive identity");
    }
    if let Some(selected) = &c.selected_performance
        && !c.performances.iter().any(|x| &x.id == selected)
    {
        return refuse("The selected Performance does not exist");
    }
    if c.patterns.iter().any(|x| x.revision > p.revision) {
        return refuse("Pattern revision exceeds project revision");
    }
    project_events(p)?;
    let mut ids: HashSet<&str> = [&p.id, &p.work_id, &p.arrangement_id, &p.production_id].into_iter().map(String::as_str).collect();
    ids.extend(p.tracks.iter().map(|t| t.id()));
    ids.extend(p.instruments.iter().map(|i| i.id.as_str()));
    ids.extend(p.sections.iter().map(|s| s.id.as_str()));
    let reserved = ["master", "preview", "unmastered", "premaster"];
    if c.audio_tracks.iter().map(|t| t.mix.id.as_str()).any(|id| ids.contains(id) || id.starts_with("bus-") || reserved.contains(&id)) {
        return refuse("Production track identity collides with another entity or render output");
    }
    if !distinct(c.audio_tracks.iter().map(|t| t.mix.id.as_str())) {
        return refuse("Duplicate audio or vocal track identity");
    }
    if !distinct(c.audio_clips.iter().map(|x| x.id.as_str())) {
        return refuse("Duplicate audio clip identity");
    }
    let clip_ids: HashSet<&str> = c.clips.iter().map(|x| x.id.as_str()).collect();
    if c.audio_clips.iter().any(|x| clip_ids.contains(x.id.as_str())) {
        return refuse("Audio clip identity collides with a Pattern clip");
    }
    for track in &c.audio_tracks {
        timeline(track.mix.expression.iter().map(|point| point.beat), p.beats, "Invalid audio track automation timeline")?;
    }
    let audio_ids: HashSet<&str> = c.audio_tracks.iter().map(|t| t.mix.id.as_str()).collect();
    let map = TimeMap::of(p.tempo, c.time.as_ref(), p.sample_rate as i64);
    let end = map.frame_decimal_half_up(p.beats);
    for clip in &c.audio_clips {
        let (start, frames) = (clip.start_frame(&map), clip.frames(map.rate()));
        if !audio_ids.contains(clip.track.as_str()) {
            return refuse(format!("Audio clip {} refers to an unknown track", clip.id));
        }
        if start + frames > end {
            return refuse(format!("Audio clip {} would end after the end of the arrangement: {EXTEND}", clip.id));
        }
        if clip.fade_in + clip.fade_out > frames {
            return refuse("Audio clip fades overlap or exceed the rendered clip");
        }
    }
    if !distinct(c.annotations.iter().map(|x| x.id.as_str())) {
        return refuse("Duplicate annotation identity");
    }
    if !distinct(c.track_context.iter().map(|x| x.track.as_str())) {
        return refuse("Duplicate track context identity");
    }
    // Vocal Tracks are deferred to Python; Track context naming one makes the document Python's to decide.
    let tracks: HashSet<&str> = p.tracks.iter().map(|t| t.id()).chain(audio_ids.iter().copied()).collect();
    let vocal = c.deferred.iter().any(|(field, _)| *field == "vocal_tracks");
    if !vocal && c.track_context.iter().any(|x| !tracks.contains(x.track.as_str())) {
        return refuse("Track context refers to an unknown track");
    }
    let productions = c.deferred.iter().any(|(field, _)| *field == "productions");
    if c.selected_production.is_some() && !productions {
        return refuse("The selected Production does not exist");
    }
    Ok(())
}

/// Every cross-entity rule of the document's schema; then Unsupported if a part only Python validates is present.
pub fn relationships(p: &Project) -> R<()> {
    match &p.v2 {
        None => v1(p),
        Some(c) => {
            v2(p)?;
            if let Some((field, _)) = c.deferred.first() {
                return unsupported(format!("{field} are validated by Python"));
            }
            if c.annotations.iter().any(|a| a.kind == "chord") {
                return unsupported("chord annotations are validated by Python's chord grammar");
            }
            Ok(())
        }
    }
}
