// SPDX-License-Identifier: GPL-3.0-or-later
//! Authored musical time (tools/musical_time.py) and the TimeMap conversions (tools/timemap.py).
//!
//! Positions are quarter-note beats. Validation works on exact rationals of the authored decimals, as Python's
//! `Fraction(repr(x))`. The [`TimeMap`] reproduces Python's conversions operation for operation: a constant
//! tempo keeps the historical float expressions; a Tempo Map integrates step segments exactly and linear ramps by
//! their closed form (`log1p`/`expm1`), with segment start times accumulated as exact rationals.

use super::model::entity;
use super::num::{exact, of_float, to_f64, Dec};
use super::read::*;
use crate::canonical::Value;
use num_bigint::BigInt;
use num_rational::BigRational;
use num_traits::{Signed, Zero};

pub const UNITS: [(&str, i64, i64); 7] = [("1/2", 2, 1), ("3/4", 3, 1), ("1/4", 1, 1), ("3/8", 3, 2), ("1/8", 1, 2), ("3/16", 3, 4), ("1/16", 1, 4)];
const MINIMUM_BPM: i64 = 20;
const MAXIMUM_BPM: i64 = 300;

fn ratio(n: i64, d: i64) -> BigRational {
    BigRational::new(BigInt::from(n), BigInt::from(d))
}

#[derive(Clone, Debug)]
pub struct TempoPoint {
    pub id: String,
    pub beat: f64,
    pub bpm: f64,
    pub unit: String,
    pub transition: String,
}

impl TempoPoint {
    fn read(v: &Value) -> R<TempoPoint> {
        model(v, |o| {
            Ok(TempoPoint {
                id: o.field("id", entity)?,
                beat: o.field("beat", |v| ge(strict_float(v)?, 0.0))?,
                bpm: o.field("bpm", |v| gt(float(v)?, 0.0).and_then(|b| le(b, 1200.0)))?,
                unit: o.or("unit", "1/4".into(), |v| choice(v, &["1/2", "3/4", "1/4", "3/8", "1/8", "3/16", "1/16"]))?,
                transition: o.or("transition", "step".into(), |v| choice(v, &["step", "linear"]))?,
            })
        })
    }

    fn dump(&self) -> Value {
        let mut out = Out::new();
        out.str("id", &self.id).float("beat", self.beat).float("bpm", self.bpm);
        if self.unit != "1/4" {
            out.str("unit", &self.unit);
        }
        if self.transition != "step" {
            out.str("transition", &self.transition);
        }
        out.done()
    }

    /// The tempo in quarter notes per minute, exact.
    pub fn quarter_bpm(&self) -> BigRational {
        let (_, n, d) = UNITS.iter().find(|(u, _, _)| *u == self.unit).expect("validated unit");
        exact(self.bpm) * ratio(*n, *d)
    }
}

#[derive(Clone, Debug)]
pub struct MeterPoint {
    pub id: String,
    pub beat: f64,
    pub numerator: i128,
    pub denominator: i128,
    pub grouping: Option<Vec<i128>>,
}

impl MeterPoint {
    fn read(v: &Value) -> R<MeterPoint> {
        let p = model(v, |o| {
            Ok(MeterPoint {
                id: o.field("id", entity)?,
                beat: o.field("beat", |v| ge(strict_float(v)?, 0.0))?,
                numerator: o.field("numerator", |v| int_within(strict_int(v)?, 1, 64))?,
                denominator: o.field("denominator", |v| int_choice(v, &[1, 2, 4, 8, 16, 32]))?,
                grouping: o.or("grouping", None, |v| optional(v, |v| items(list(v, int)?, 1, 64)))?,
            })
        })?;
        if let Some(groups) = &p.grouping
            && (groups.iter().sum::<i128>() != p.numerator || groups.iter().any(|g| *g < 1))
        {
            return refuse(format!("The grouping of {} must add up to {}", p.text(), p.numerator));
        }
        Ok(p)
    }

    fn dump(&self) -> Value {
        let mut out = Out::new();
        out.str("id", &self.id).float("beat", self.beat).int("numerator", self.numerator).int("denominator", self.denominator);
        if let Some(groups) = &self.grouping {
            out.put("grouping", Value::List(groups.iter().map(|g| Value::Int(*g)).collect()));
        }
        out.done()
    }

    pub fn text(&self) -> String {
        format!("{}/{}", self.numerator, self.denominator)
    }

    /// Bar length in quarter notes, exact.
    pub fn bar_beats(&self) -> BigRational {
        BigRational::new(BigInt::from(4 * self.numerator), BigInt::from(self.denominator))
    }
}

#[derive(Clone, Debug)]
pub struct MusicalTime {
    pub tempo: Vec<TempoPoint>,
    pub meter: Vec<MeterPoint>,
    pub pickup: Num,
}

impl MusicalTime {
    pub fn read(v: &Value) -> R<MusicalTime> {
        let t = model(v, |o| {
            Ok(MusicalTime {
                tempo: o.field("tempo", |v| items(list(v, TempoPoint::read)?, 1, 4096))?,
                meter: o.field("meter", |v| items(list(v, MeterPoint::read)?, 1, 1024))?,
                pickup: o.or("pickup", Num::Int(0), |v| ge(strict_float(v)?, 0.0).map(Num::Float))?,
            })
        })?;
        t.coherent()?;
        Ok(t)
    }

    pub fn dump(&self) -> Value {
        let mut out = Out::new();
        out.put("tempo", Value::List(self.tempo.iter().map(TempoPoint::dump).collect()));
        out.put("meter", Value::List(self.meter.iter().map(MeterPoint::dump).collect()));
        if self.pickup.get() != 0.0 {
            out.put("pickup", self.pickup.value());
        }
        out.done()
    }

    pub fn pickup_exact(&self) -> BigRational {
        match self.pickup {
            Num::Int(v) => BigRational::from_integer(BigInt::from(v)),
            Num::Float(v) => exact(v),
        }
    }

    fn coherent(&self) -> R<()> {
        let ids = self.tempo.iter().map(|p| p.id.as_str()).chain(self.meter.iter().map(|p| p.id.as_str()));
        if !super::model::distinct(ids) {
            return refuse("Duplicate tempo or meter point identity");
        }
        if self.tempo[0].beat != 0.0 || self.meter[0].beat != 0.0 {
            return refuse("The first tempo point and the first meter point lie at beat 0");
        }
        if self.tempo.windows(2).any(|w| w[1].beat <= w[0].beat) {
            return refuse("Tempo points must lie at strictly increasing positions");
        }
        if self.meter.windows(2).any(|w| w[1].beat <= w[0].beat) {
            return refuse("Meter points must lie at strictly increasing positions");
        }
        let (lo, hi) = (BigRational::from_integer(MINIMUM_BPM.into()), BigRational::from_integer(MAXIMUM_BPM.into()));
        for point in &self.tempo {
            let q = point.quarter_bpm();
            if !(lo < q && q < hi) {
                return refuse(format!("Tempo point {} is outside 20 to 300 quarter notes per minute", point.id));
            }
        }
        if self.tempo.last().expect("one point").transition != "step" {
            return refuse("The last tempo point cannot start a transition: its tempo holds to the end");
        }
        let pickup = self.pickup_exact();
        if !pickup.is_zero() && pickup >= self.meter[0].bar_beats() {
            return refuse("A pickup must be shorter than a bar of the first meter");
        }
        let mut origin = pickup.clone();
        for (index, pair) in self.meter.windows(2).enumerate() {
            let (previous, point) = (&pair[0], &pair[1]);
            let position = exact(point.beat);
            let offset = &position - &origin;
            let at_pickup_end = offset.is_zero() && index == 0 && !pickup.is_zero();
            let off_bar = !(&offset / previous.bar_beats()).is_integer();
            if (offset <= BigRational::zero() && !at_pickup_end) || off_bar {
                return refuse(format!("Meter change {} does not lie on a bar line of {}", point.id, previous.text()));
            }
            origin = position;
        }
        Ok(())
    }

    /// Header agreement and arrangement bounds (musical_time.validate_against_project).
    pub fn against(&self, tempo: f64, meter: &str, beats: f64) -> R<()> {
        if to_f64(&self.tempo[0].quarter_bpm()) != tempo {
            return refuse("The first tempo point must equal the header tempo (quarter notes per minute)");
        }
        if self.meter[0].text() != meter {
            return refuse("The first meter point must equal the header meter");
        }
        let end = exact(beats);
        for (id, beat) in self.tempo[1..].iter().map(|p| (&p.id, p.beat)).chain(self.meter[1..].iter().map(|p| (&p.id, p.beat))) {
            if exact(beat) >= end {
                return refuse(format!("Point {id} lies at or after the end of the arrangement"));
            }
        }
        if self.pickup_exact() >= end {
            return refuse("The pickup is longer than the arrangement");
        }
        Ok(())
    }
}

// ---- TimeMap ------------------------------------------------------------------------------------------------------

/// One tempo segment: a step, or a ramp linear in musical position.
#[derive(Clone, Debug)]
pub struct Segment {
    pub start: BigRational,
    pub end: Option<BigRational>,
    pub tempo: BigRational,
    pub end_tempo: Option<BigRational>,
    /// Elapsed seconds at the start (the exact sum of earlier segments).
    pub seconds: BigRational,
}

impl Segment {
    fn slope(&self) -> BigRational {
        match (&self.end_tempo, &self.end) {
            (Some(end_tempo), Some(end)) => (end_tempo - &self.tempo) / (end - &self.start),
            _ => BigRational::zero(),
        }
    }

    fn ramp(&self) -> Option<f64> {
        let slope = self.slope();
        if self.end_tempo.is_none() || slope.is_zero() { None } else { Some(to_f64(&slope)) }
    }

    /// Seconds from the segment start to `beats` into it.
    fn elapsed(&self, beats: &BigRational) -> BigRational {
        match self.ramp() {
            None => beats * BigRational::from_integer(60.into()) / &self.tempo,
            Some(k) => of_float(60.0 / k * (k * to_f64(beats) / to_f64(&self.tempo)).ln_1p()),
        }
    }

    /// Beats into the segment reached after `seconds` of elapsed time.
    fn covered(&self, seconds: &BigRational) -> BigRational {
        match self.ramp() {
            None => seconds * &self.tempo / BigRational::from_integer(60.into()),
            Some(k) => of_float(to_f64(&self.tempo) / k * (k * to_f64(seconds) / 60.0).exp_m1()),
        }
    }

    fn tempo_at(&self, beats: &BigRational) -> BigRational {
        &self.tempo + self.slope() * beats
    }
}

/// The composition's conversion between musical position, seconds and sample frames.
#[derive(Clone, Debug)]
pub enum TimeMap {
    /// Constant tempo: the historical float expressions, bit for bit.
    Constant { tempo: f64, rate: i64 },
    /// A Tempo Map of steps and ramps; `tempo` is the initial quarter-note tempo.
    Piecewise { tempo: f64, rate: i64, parts: Vec<Segment> },
}

fn last_at_or_before<'a>(parts: &'a [Segment], key: impl Fn(&Segment) -> &BigRational, at: &BigRational) -> &'a Segment {
    // bisect_right(starts, at) - 1, at least 0
    let count = parts.partition_point(|p| key(p) <= at);
    &parts[count.saturating_sub(1)]
}

impl TimeMap {
    /// `TimeMap.of(project)`: constant unless the composition authors more than one tempo point.
    pub fn of(tempo: f64, time: Option<&MusicalTime>, rate: i64) -> TimeMap {
        match time {
            Some(time) if time.tempo.len() > 1 => {
                let mut parts = Vec::with_capacity(time.tempo.len());
                let mut elapsed = BigRational::zero();
                for (index, point) in time.tempo.iter().enumerate() {
                    let following = time.tempo.get(index + 1);
                    let start = exact(point.beat);
                    let end = following.map(|f| exact(f.beat));
                    let end_tempo = following.filter(|_| point.transition == "linear").map(TempoPoint::quarter_bpm);
                    let segment = Segment { start: start.clone(), end: end.clone(), tempo: point.quarter_bpm(), end_tempo, seconds: elapsed.clone() };
                    if let Some(end) = &end {
                        elapsed += segment.elapsed(&(end - &start));
                    }
                    parts.push(segment);
                }
                TimeMap::Piecewise { tempo: to_f64(&time.tempo[0].quarter_bpm()), rate, parts }
            }
            _ => TimeMap::Constant { tempo, rate },
        }
    }

    pub fn rate(&self) -> i64 {
        match self {
            TimeMap::Constant { rate, .. } | TimeMap::Piecewise { rate, .. } => *rate,
        }
    }

    /// Exact elapsed seconds of a beat position (Tempo Map only).
    fn seconds_exact(parts: &[Segment], beat: &BigRational) -> BigRational {
        if beat.is_negative() {
            return beat * BigRational::from_integer(60.into()) / &parts[0].tempo;
        }
        let segment = last_at_or_before(parts, |p| &p.start, beat);
        &segment.seconds + segment.elapsed(&(beat - &segment.start))
    }

    fn beats_exact(parts: &[Segment], seconds: &BigRational) -> BigRational {
        if seconds.is_negative() {
            return seconds * &parts[0].tempo / BigRational::from_integer(60.into());
        }
        let segment = last_at_or_before(parts, |p| &p.seconds, seconds);
        &segment.start + segment.covered(&(seconds - &segment.seconds))
    }

    /// Seconds of a beat position.
    pub fn seconds(&self, beat: f64) -> f64 {
        match self {
            TimeMap::Constant { tempo, .. } => beat * 60.0 / tempo,
            TimeMap::Piecewise { parts, .. } => to_f64(&TimeMap::seconds_exact(parts, &exact(beat))),
        }
    }

    /// Beat position after `seconds` of elapsed time.
    pub fn beats(&self, seconds: f64) -> f64 {
        match self {
            TimeMap::Constant { tempo, .. } => seconds * tempo / 60.0,
            TimeMap::Piecewise { parts, .. } => to_f64(&TimeMap::beats_exact(parts, &exact(seconds))),
        }
    }

    /// The quarter-note tempo at a position.
    pub fn tempo_at(&self, beat: f64) -> f64 {
        match self {
            TimeMap::Constant { tempo, .. } => *tempo,
            TimeMap::Piecewise { parts, .. } => {
                let b = exact(beat).max(BigRational::zero());
                let segment = last_at_or_before(parts, |p| &p.start, &b);
                to_f64(&segment.tempo_at(&(&b - &segment.start)))
            }
        }
    }

    /// Audio Clip placement: the exact decimal frame of a beat, rounded half away from zero.
    pub fn frame_decimal_half_up(&self, beat: f64) -> BigInt {
        match self {
            TimeMap::Constant { tempo, rate } => Dec::of(beat).mul(Dec::int(60)).mul(Dec::int(*rate)).div(Dec::of(*tempo)).half_up(),
            TimeMap::Piecewise { parts, rate, .. } => {
                Dec::of_rational(&TimeMap::seconds_exact(parts, &exact(beat))).mul(Dec::int(*rate)).half_up()
            }
        }
    }

    /// sfizz and vocal placement: Python's `round` (half to even) of seconds times the rate.
    pub fn frame_float_round(&self, beat: f64) -> f64 {
        match self {
            TimeMap::Constant { tempo, rate } => (beat * 60.0 / tempo * *rate as f64).round_ties_even(),
            TimeMap::Piecewise { rate, .. } => (self.seconds(beat) * *rate as f64).round_ties_even(),
        }
    }
}
