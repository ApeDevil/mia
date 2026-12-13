// SPDX-License-Identifier: GPL-3.0-or-later
//! Audio Tracks and Audio Clips (tools/audio_tracks.py) and their placement through the TimeMap.

use super::model::{entity, sha, Mix};
use super::num::Dec;
use super::read::*;
use super::time::TimeMap;
use crate::canonical::Value;
use num_bigint::BigInt;

#[derive(Clone, Debug)]
pub struct AudioTrack {
    pub mix: Mix,
}

impl AudioTrack {
    pub fn read(v: &Value) -> R<AudioTrack> {
        model(v, |o| Ok(AudioTrack { mix: Mix::read(o, entity, |v| length(string(v)?, 1, 120))? }))
    }

    pub fn dump(&self) -> Value {
        let mut out = Out::new();
        self.mix.dump(&mut out);
        out.done()
    }
}

#[derive(Clone, Debug)]
pub struct AudioClip {
    pub id: String,
    pub track: String,
    pub asset: String,
    pub sha256: String,
    pub source_rate: i128,
    pub source_start: i128,
    pub source_end: i128,
    pub anchor: String,
    pub start: Option<f64>,
    pub start_seconds: Option<f64>,
    pub repeats: i128,
    pub gain_db: Num,
    pub fade_in: i128,
    pub fade_out: i128,
}

impl AudioClip {
    pub fn read(v: &Value) -> R<AudioClip> {
        let c = model(v, |o| {
            Ok(AudioClip {
                id: o.field("id", entity)?,
                track: o.field("track", string)?,
                asset: o.field("asset", |v| matching(string(v)?, audio_asset, "an audio asset"))?,
                sha256: o.field("sha256", sha)?,
                source_rate: o.field("source_rate", |v| int_within(strict_int(v)?, 8_000, 96_000))?,
                source_start: o.field("source_start", |v| int_within(strict_int(v)?, 0, i128::MAX))?,
                source_end: o.field("source_end", |v| int_within(strict_int(v)?, 1, i128::MAX))?,
                anchor: o.or("anchor", "beat".into(), |v| choice(v, &["beat", "time"]))?,
                start: o.or("start", None, |v| optional(v, |v| ge(strict_float(v)?, 0.0)))?,
                start_seconds: o.or("start_seconds", None, |v| optional(v, |v| within(float(v)?, 0.0, 86400.0)))?,
                repeats: o.or("repeats", 1, |v| int_within(strict_int(v)?, 1, 16))?,
                gain_db: o.or("gain_db", Num::Int(0), |v| within(float(v)?, -72.0, 12.0).map(Num::Float))?,
                fade_in: o.or("fade_in", 0, |v| int_within(strict_int(v)?, 0, i128::MAX))?,
                fade_out: o.or("fade_out", 0, |v| int_within(strict_int(v)?, 0, i128::MAX))?,
            })
        })?;
        let frames = c.source_end - c.source_start;
        if frames <= 0 || frames.checked_mul(c.repeats).is_none_or(|n| n > c.source_rate * 120) {
            return refuse("Audio clip must select a nonempty region of at most 120 seconds after repetition");
        }
        if c.anchor == "beat" && (c.start.is_none() || c.start_seconds.is_some()) {
            return refuse("A beat-anchored audio clip has a musical start and no start_seconds");
        }
        if c.anchor == "time" && (c.start_seconds.is_none() || c.start.is_some()) {
            return refuse("A time-anchored audio clip has start_seconds and no musical start");
        }
        Ok(c)
    }

    pub fn dump(&self) -> Value {
        let mut out = Out::new();
        out.str("id", &self.id)
            .str("track", &self.track)
            .str("asset", &self.asset)
            .str("sha256", &self.sha256)
            .int("source_rate", self.source_rate)
            .int("source_start", self.source_start)
            .int("source_end", self.source_end);
        if self.anchor != "beat" {
            out.str("anchor", &self.anchor);
        }
        if let Some(start) = self.start {
            out.float("start", start);
        }
        if let Some(seconds) = self.start_seconds {
            out.float("start_seconds", seconds);
        }
        out.int("repeats", self.repeats).put("gain_db", self.gain_db.value()).int("fade_in", self.fade_in).int("fade_out", self.fade_out);
        out.done()
    }

    /// Rendered length in frames at `rate`: the source region, repeated, resampled and rounded up.
    pub fn frames(&self, rate: i64) -> i128 {
        let numerator = (self.source_end - self.source_start) * self.repeats * rate as i128;
        (numerator + self.source_rate - 1).div_euclid(self.source_rate)
    }

    /// First frame in the render.
    pub fn start_frame(&self, map: &TimeMap) -> BigInt {
        match (self.anchor.as_str(), self.start, self.start_seconds) {
            ("time", _, Some(seconds)) => Dec::of(seconds).mul(Dec::int(map.rate())).half_up(),
            (_, Some(start), _) => map.frame_decimal_half_up(start),
            _ => unreachable!("validated anchor"),
        }
    }
}
