// SPDX-License-Identifier: GPL-3.0-or-later
//! The live graph DSP (#92): one voice of a native Graph Instrument, for the Keyboard's AudioWorklet.
//!
//! Core turns an Instrument's effective graph into a typed live program (tools/live_graph.py); the page validates it
//! and encodes it with its values (mia-ui/live-graph-dsp.js `encode`) as a flat list of numbers that [`Voice::new`]
//! reads, refusing anything it does not know. Each operation is the per-sample arithmetic of the Faust helper or
//! template that the offline engine compiles for that primitive (tools/native_primitives.py): where state starts,
//! when it resets (at the voice's onset), the one-sample feedback of envelopes and the oscillator phase accumulated in
//! 32-bit floating point as there. Everything else is 64-bit. The transcendentals are the polynomials of [`math`],
//! with measured error bounds; the offline Faust render stays the reference (tests/browser/verify-live-graph-dsp.mjs).
//!
//! A block of up to [`BLOCK`] frames is rendered node by node in topological order. Every input and modulation source
//! is an earlier node of the same sample, so this is exactly the arithmetic of computing sample by sample.
//!
//! The WASM module (see [`wasm`]) exposes this to the page; native `cargo test` exercises the same code.

pub mod math;
#[cfg(any(target_arch = "wasm32", test))]
pub mod wasm;

use math::{cos_turns, exp10, exp2, js_max, js_min, sin_turns, tan_pi, tanh};

/// The program format this DSP reads (LIVE_GRAPH.version in live-graph-dsp.js).
pub const VERSION: f64 = 1.0;
/// Frames rendered at most per call (one Web Audio render quantum).
pub const BLOCK: usize = 128;
/// Nodes a program may have at most.
pub const MAX_NODES: usize = 32;

/// The operation table, in the order of live-graph-dsp.js SPEC: name, parameters, input ports. A program names an
/// operation by its position; the page checks at load that this table equals its own.
pub const OPERATIONS: &[(&str, usize, usize)] = &[
    ("pitch", 0, 0),
    ("gate", 0, 0),
    ("velocity", 0, 0),
    ("expression", 0, 0),
    ("adsr", 4, 1),
    ("trigger-ad", 2, 1),
    ("sine", 2, 1),
    ("saw", 2, 1),
    ("triangle", 2, 1),
    ("pulse", 3, 1),
    ("pm-sine", 3, 2),
    ("noise", 1, 0),
    ("lfo", 1, 0),
    ("multiply", 0, 2),
    ("ring", 0, 2),
    ("amplitude", 1, 1),
    ("gain", 1, 1),
    ("mix", 0, 2),
    ("soft-clip", 1, 1),
    ("one-pole-low", 1, 1),
    ("one-pole-high", 1, 1),
    ("svf-low", 2, 1),
    ("svf-high", 2, 1),
    ("svf-band", 2, 1),
    ("svf-tracked", 3, 2),
    ("pan", 1, 1),
    ("join", 0, 2),
    ("left", 0, 1),
    ("right", 0, 1),
    ("to-mono", 0, 1),
    ("stereo-mix", 0, 2),
    ("stereo-gain", 1, 1),
    ("balance", 1, 1),
    ("width", 1, 1),
    ("stereo-svf-low", 2, 1),
    ("pass", 0, 1),
    ("constant", 1, 0),
];

/// The operation names joined by commas, for the page's check.
pub fn operation_names() -> String {
    OPERATIONS.iter().map(|(name, _, _)| *name).collect::<Vec<_>>().join(",")
}

type Buf = [f64; BLOCK];

/// A parameter over the block: its value plus Σ (offset + depth × source) of its modulation links.
struct Param {
    base: f64,
    links: Vec<(usize, f64, f64)>,
    buf: Buf,
}

impl Param {
    fn fixed(&self) -> bool {
        self.links.is_empty()
    }
    fn fill(&mut self, sources: &[Buf], n: usize) {
        if self.links.is_empty() {
            return;
        }
        for j in 0..n {
            let mut x = self.base;
            for &(source, depth, offset) in &self.links {
                x += offset + depth * sources[source][j];
            }
            self.buf[j] = x;
        }
    }
}

/// The phase in turns, accumulated in 32-bit floating point as the offline engine's (in 64 bits it would drift from
/// the reference by about 1e-4 cycles per second).
#[derive(Default)]
struct Phasor(f64);

impl Phasor {
    #[inline(always)]
    fn next(&mut self, hz: f64, reset: f64, sr: f64) -> f64 {
        let a = (hz / sr) as f32 as f64;
        let b = (self.0 * (1.0 - reset)) as f32 as f64;
        let s = (a + b) as f32 as f64;
        self.0 = (s - s.floor()) as f32 as f64;
        self.0
    }
}

#[inline(always)]
fn frac(x: f64) -> f64 {
    x - x.floor()
}

#[inline(always)]
fn blep(t: f64, dt: f64) -> f64 {
    if t < dt {
        let u = t / dt;
        return 2.0 * u - u * u - 1.0;
    }
    if t > 1.0 - dt {
        let u = (t - 1.0) / dt;
        return u * u + 2.0 * u + 1.0;
    }
    0.0
}

/// The topology-preserving state-variable filter; coefficients are recomputed only when the cutoff or Q differs from
/// the previous sample's (±0 compare equal but give ±0 coefficients, so zero always recomputes).
struct Svf {
    s1: f64,
    s2: f64,
    last_fc: f64,
    last_q: f64,
    k: f64,
    a1: f64,
    a2: f64,
    a3: f64,
}

impl Svf {
    fn new() -> Self {
        Svf { s1: 0.0, s2: 0.0, last_fc: f64::NAN, last_q: f64::NAN, k: 0.0, a1: 0.0, a2: 0.0, a3: 0.0 }
    }
    /// Low (0), band (1) or high (2) output.
    #[inline(always)]
    fn run(&mut self, mode: u8, x: f64, fc: f64, q: f64, r: f64, sr: f64) -> f64 {
        if fc != self.last_fc || q != self.last_q || fc == 0.0 || q == 0.0 {
            self.last_fc = fc;
            self.last_q = q;
            let g = tan_pi(js_min(fc, 0.49 * sr) / sr);
            self.k = 1.0 / q;
            self.a1 = 1.0 / (1.0 + g * (g + self.k));
            self.a2 = g * self.a1;
            self.a3 = g * self.a2;
        }
        let c1 = self.s1 * (1.0 - r);
        let c2 = self.s2 * (1.0 - r);
        let v3 = x - c2;
        let v1 = self.a1 * c1 + self.a2 * v3;
        let v2 = c2 + self.a2 * c1 + self.a3 * v3;
        self.s1 = 2.0 * v1 - c1;
        self.s2 = 2.0 * v2 - c2;
        match mode {
            0 => v2,
            1 => self.k * v1,
            _ => x - self.k * v1 - v2,
        }
    }
}

struct OnePole {
    s: f64,
    last_fc: f64,
    g: f64,
}

impl OnePole {
    fn new() -> Self {
        OnePole { s: 0.0, last_fc: f64::NAN, g: 0.0 }
    }
    #[inline(always)]
    fn run(&mut self, high: bool, x: f64, fc: f64, r: f64, sr: f64) -> f64 {
        if fc != self.last_fc || fc == 0.0 {
            self.last_fc = fc;
            let g = tan_pi(js_min(fc, 0.49 * sr) / sr);
            self.g = g / (1.0 + g);
        }
        let c = self.s * (1.0 - r);
        let w = (x - c) * self.g;
        let lp = w + c;
        self.s = lp + w;
        if high { x - lp } else { lp }
    }
}

/// Per-node state.
enum State {
    Stateless,
    Adsr { prev: f64, gp: f64, er: f64, ef: f64, start: f64, lvl: f64 },
    TriggerAd { gp: f64, er: f64 },
    Phase(Phasor),
    Noise { seed: i32, state: i32 },
    OnePole(OnePole),
    Svf(Svf),
    Svf2(Svf, Svf),
}

struct Node {
    op: usize,
    inputs: [usize; 2],
    params: Vec<Param>,
    reset: bool,
    generator: bool,
    stereo: bool,
    state: State,
}

/// Why a program was refused.
#[derive(Debug, PartialEq)]
pub struct Refused(pub &'static str);

struct Reader<'a> {
    data: &'a [f64],
    at: usize,
}

impl Reader<'_> {
    fn next(&mut self) -> Result<f64, Refused> {
        let value = *self.data.get(self.at).ok_or(Refused("the program ends early"))?;
        self.at += 1;
        if !value.is_finite() {
            return Err(Refused("the program holds a value that is not finite"));
        }
        Ok(value)
    }
    fn index(&mut self, below: usize) -> Result<usize, Refused> {
        let value = self.next()?;
        if value < 0.0 || value != value.trunc() || value >= below as f64 {
            return Err(Refused("an input or modulation source is not an earlier node"));
        }
        Ok(value as usize)
    }
    fn count(&mut self, limit: usize) -> Result<usize, Refused> {
        let value = self.next()?;
        if value < 0.0 || value != value.trunc() || value > limit as f64 {
            return Err(Refused("the program holds an invalid count"));
        }
        Ok(value as usize)
    }
}

/// One voice: a program with its values at one pitch and sample rate.
pub struct Voice {
    sr: f64,
    nodes: Vec<Node>,
    l: Vec<Buf>,
    r: Vec<Buf>,
    output: usize,
    stereo_out: bool,
    gate_prev: f64,
    held: f64,
    onset: Buf,
    gate: Buf,
    alive: Buf,
    held_of: Buf,
    /// The note signal of the next block (velocity while held, −1 while released but alive), written by the host.
    pub gv: Buf,
}

impl Voice {
    /// Reads an encoded program (live-graph-dsp.js `encode`):
    /// `[version, block, nodes, output, channels, expression]` then per node `[operation, flags]` (1 reset at onset,
    /// 2 generator, 4 two channels), its input ports' source nodes in table order, and per parameter in table order
    /// `[value, links, (source, depth, offset) × links]`.
    pub fn new(program: &[f64], hz: f64, sample_rate: f64) -> Result<Voice, Refused> {
        if !(hz.is_finite() && hz > 0.0 && sample_rate.is_finite() && sample_rate > 0.0) {
            return Err(Refused("the voice needs a positive frequency and sample rate"));
        }
        let mut read = Reader { data: program, at: 0 };
        if read.next()? != VERSION {
            return Err(Refused("not a live graph program of this version"));
        }
        if read.next()? != BLOCK as f64 {
            return Err(Refused("the program was encoded for another block size"));
        }
        let count = read.count(MAX_NODES)?;
        if count == 0 {
            return Err(Refused("the program has no nodes"));
        }
        let output = read.index(count)?;
        let channels = read.count(2)?;
        let expression = read.next()?;
        let mut nodes = Vec::with_capacity(count);
        for i in 0..count {
            let op = read.count(OPERATIONS.len())?;
            if op >= OPERATIONS.len() {
                return Err(Refused("a node uses an operation the DSP does not implement"));
            }
            let flags = read.count(7)?;
            let (_, n_params, n_ports) = OPERATIONS[op];
            let mut inputs = [0usize; 2];
            for port in inputs.iter_mut().take(n_ports) {
                *port = read.index(i)?;
            }
            let mut params = Vec::with_capacity(n_params);
            for _ in 0..n_params {
                let base = read.next()?;
                let n_links = read.count(MAX_NODES * 4)?;
                let mut links = Vec::with_capacity(n_links);
                for _ in 0..n_links {
                    links.push((read.index(i)?, read.next()?, read.next()?));
                }
                params.push(Param { base, links, buf: [base; BLOCK] });
            }
            let state = match OPERATIONS[op].0 {
                "adsr" => State::Adsr { prev: 0.0, gp: 0.0, er: 0.0, ef: 0.0, start: 0.0, lvl: 0.0 },
                "trigger-ad" => State::TriggerAd { gp: 0.0, er: 0.0 },
                "sine" | "saw" | "triangle" | "pulse" | "pm-sine" | "lfo" => State::Phase(Phasor::default()),
                "noise" => State::Noise { seed: (params[0].base.trunc() as i64) as i32, state: 0 },
                "one-pole-low" | "one-pole-high" => State::OnePole(OnePole::new()),
                "svf-low" | "svf-high" | "svf-band" | "svf-tracked" => State::Svf(Svf::new()),
                "stereo-svf-low" => State::Svf2(Svf::new(), Svf::new()),
                _ => State::Stateless,
            };
            nodes.push(Node { op, inputs, params, reset: flags & 1 != 0, generator: flags & 2 != 0, stereo: flags & 4 != 0, state });
        }
        if read.at != program.len() {
            return Err(Refused("the program has trailing values"));
        }
        let mut l = vec![[0.0; BLOCK]; count];
        let r = vec![[0.0; BLOCK]; count];
        // Sources fixed for the voice are filled once.
        for (i, node) in nodes.iter().enumerate() {
            match OPERATIONS[node.op].0 {
                "pitch" => l[i] = [hz; BLOCK],
                "expression" => l[i] = [expression; BLOCK],
                "constant" => l[i] = [node.params[0].base; BLOCK],
                _ => {}
            }
        }
        Ok(Voice {
            sr: sample_rate,
            nodes,
            l,
            r,
            output,
            stereo_out: channels == 2,
            gate_prev: 0.0,
            held: 0.0,
            onset: [0.0; BLOCK],
            gate: [0.0; BLOCK],
            alive: [0.0; BLOCK],
            held_of: [0.0; BLOCK],
            gv: [0.0; BLOCK],
        })
    }

    /// The left output of the last block.
    pub fn left(&self) -> &Buf {
        &self.l[self.output]
    }

    /// The right output of the last block (the left one for a mono program).
    pub fn right(&self) -> &Buf {
        if self.stereo_out { &self.r[self.output] } else { &self.l[self.output] }
    }

    /// Advances `n` frames (at most [`BLOCK`]) with the note signal in `gv`.
    pub fn render(&mut self, n: usize) {
        let n = n.min(BLOCK);
        for j in 0..n {
            let g = self.gv[j];
            let gate = if g > 0.0 { 1.0 } else { 0.0 };
            let onset = if gate > 0.5 && self.gate_prev <= 0.5 { 1.0 } else { 0.0 };
            if onset != 0.0 {
                self.held = g;
            }
            self.gate_prev = gate;
            self.onset[j] = onset;
            self.gate[j] = gate;
            self.alive[j] = if g != 0.0 { 1.0 } else { 0.0 };
            self.held_of[j] = self.held;
        }
        let sr = self.sr;
        for i in 0..self.nodes.len() {
            let node = &mut self.nodes[i];
            let (before_l, rest_l) = self.l.split_at_mut(i);
            let (before_r, rest_r) = self.r.split_at_mut(i);
            let (o, o2) = (&mut rest_l[0], &mut rest_r[0]);
            for p in node.params.iter_mut() {
                p.fill(before_l, n);
            }
            let reset = |j: usize| if node.reset { self.onset[j] } else { 0.0 };
            let level = |j: usize| if node.generator { self.alive[j] } else { 1.0 };
            let a = node.inputs[0];
            let b = node.inputs[1];
            let p = &node.params;
            let name = OPERATIONS[node.op].0;
            match (name, &mut node.state) {
                ("pitch" | "expression" | "constant", _) => {}
                ("gate", _) => o[..n].copy_from_slice(&self.gate[..n]),
                ("velocity", _) => o[..n].copy_from_slice(&self.held_of[..n]),
                ("adsr", State::Adsr { prev, gp, er, ef, start, lvl }) => {
                    let g = &before_l[a];
                    let (at, de, su, re) = (p[0].base, p[1].base, p[2].base, p[3].base);
                    for j in 0..n {
                        let x = g[j];
                        let rise = if x > 0.5 && *gp <= 0.5 { 1.0 } else { 0.0 };
                        let fall = if x <= 0.5 && *gp > 0.5 { 1.0 } else { 0.0 };
                        *er = (*er + 1.0) * (1.0 - rise);
                        *ef = (*ef + 1.0) * (1.0 - fall);
                        if rise != 0.0 {
                            *start = *prev;
                        }
                        if fall != 0.0 {
                            *lvl = *prev;
                        }
                        let t = *er / sr;
                        let tr = *ef / sr;
                        let y = if x > 0.5 {
                            if t < at { *start + (1.0 - *start) * t / at } else { js_max(su, 1.0 - (1.0 - su) * (t - at) / de) }
                        } else {
                            js_max(0.0, *lvl * (1.0 - tr / re))
                        };
                        *gp = x;
                        *prev = y;
                        o[j] = y;
                    }
                }
                ("trigger-ad", State::TriggerAd { gp, er }) => {
                    let g = &before_l[a];
                    let (at, de) = (p[0].base, p[1].base);
                    for j in 0..n {
                        let x = g[j];
                        let rise = if x > 0.5 && *gp <= 0.5 { 1.0 } else { 0.0 };
                        *er = (*er + 1.0) * (1.0 - rise);
                        *gp = x;
                        let t = *er / sr;
                        o[j] = js_max(0.0, js_min(t / at, 1.0 - (t - at) / de));
                    }
                }
                ("sine" | "saw" | "triangle" | "pulse" | "pm-sine", State::Phase(ph)) => {
                    // The frequency: pitch × ratio × 2^(detune / 1200), the power computed once when the detune is
                    // not modulated.
                    let pitch = &before_l[a];
                    let mut f = [0.0; BLOCK];
                    if p[1].fixed() {
                        let shift = exp2(p[1].base / 1200.0);
                        for j in 0..n {
                            f[j] = pitch[j] * p[0].buf[j] * shift;
                        }
                    } else {
                        for j in 0..n {
                            f[j] = pitch[j] * p[0].buf[j] * exp2(p[1].buf[j] / 1200.0);
                        }
                    }
                    match name {
                        "sine" => {
                            for j in 0..n {
                                o[j] = sin_turns(ph.next(f[j], self.onset[j], sr)) * level(j);
                            }
                        }
                        "triangle" => {
                            for j in 0..n {
                                o[j] = (1.0 - 4.0 * (ph.next(f[j], self.onset[j], sr) - 0.5).abs()) * level(j);
                            }
                        }
                        "saw" => {
                            for j in 0..n {
                                let t = ph.next(f[j], self.onset[j], sr);
                                o[j] = (2.0 * t - 1.0 - blep(t, f[j] / sr)) * level(j);
                            }
                        }
                        "pulse" => {
                            for j in 0..n {
                                let (hz, width) = (f[j], p[2].buf[j]);
                                let t = ph.next(hz, self.onset[j], sr);
                                let dt = hz / sr;
                                let square = if t < width { 1.0 } else { -1.0 };
                                o[j] = (square + blep(t, dt) - blep(frac(t + 1.0 - width), dt)) * level(j);
                            }
                        }
                        _ => {
                            // pm-sine: sin(2π·phase + index × modulator), in turns.
                            let m = &before_l[b];
                            for j in 0..n {
                                let t = ph.next(f[j], self.onset[j], sr);
                                o[j] = sin_turns(t + p[2].buf[j] * m[j] / core::f64::consts::TAU) * level(j);
                            }
                        }
                    }
                }
                ("noise", State::Noise { seed, state }) => {
                    for j in 0..n {
                        let from = if self.onset[j] != 0.0 { *seed } else { *state };
                        *state = from.wrapping_mul(1103515245).wrapping_add(12345);
                        o[j] = *state as f64 / 2147483647.0 * level(j);
                    }
                }
                ("lfo", State::Phase(ph)) => {
                    let rate = p[0].base;
                    for j in 0..n {
                        o[j] = sin_turns(ph.next(rate, self.onset[j], sr));
                    }
                }
                ("multiply" | "ring", _) => {
                    let (x, y) = (&before_l[a], &before_l[b]);
                    for j in 0..n {
                        o[j] = x[j] * y[j];
                    }
                }
                ("amplitude", _) => {
                    let x = &before_l[a];
                    for j in 0..n {
                        o[j] = x[j] * p[0].buf[j];
                    }
                }
                ("gain", _) => {
                    let x = &before_l[a];
                    if p[0].fixed() {
                        let k = exp10(p[0].base / 20.0);
                        for j in 0..n {
                            o[j] = x[j] * k;
                        }
                    } else {
                        for j in 0..n {
                            o[j] = x[j] * exp10(p[0].buf[j] / 20.0);
                        }
                    }
                }
                ("mix", _) => {
                    let (x, y) = (&before_l[a], &before_l[b]);
                    for j in 0..n {
                        o[j] = x[j] + y[j];
                    }
                }
                ("soft-clip", _) => {
                    let x = &before_l[a];
                    for j in 0..n {
                        o[j] = tanh(x[j] * p[0].buf[j]) * 0.5;
                    }
                }
                ("one-pole-low" | "one-pole-high", State::OnePole(f)) => {
                    let x = &before_l[a];
                    let high = name == "one-pole-high";
                    for j in 0..n {
                        o[j] = f.run(high, x[j], p[0].buf[j], reset(j), sr);
                    }
                }
                ("svf-low" | "svf-band" | "svf-high", State::Svf(f)) => {
                    let x = &before_l[a];
                    let mode = match name {
                        "svf-low" => 0,
                        "svf-band" => 1,
                        _ => 2,
                    };
                    for j in 0..n {
                        o[j] = f.run(mode, x[j], p[0].buf[j], p[1].buf[j], reset(j), sr);
                    }
                }
                ("svf-tracked", State::Svf(f)) => {
                    let (x, pitch) = (&before_l[a], &before_l[b]);
                    if p[1].fixed() {
                        let shift = exp2(p[1].base);
                        for j in 0..n {
                            o[j] = f.run(0, x[j], pitch[j] * p[0].buf[j] * shift, p[2].buf[j], reset(j), sr);
                        }
                    } else {
                        for j in 0..n {
                            o[j] = f.run(0, x[j], pitch[j] * p[0].buf[j] * exp2(p[1].buf[j]), p[2].buf[j], reset(j), sr);
                        }
                    }
                }
                ("pan", _) => {
                    // angle = (pan + 1)·π/4 radians = (pan + 1)/8 turns
                    let x = &before_l[a];
                    if p[0].fixed() {
                        let turns = (p[0].base + 1.0) / 8.0;
                        let (gl, gr) = (cos_turns(turns), sin_turns(turns));
                        for j in 0..n {
                            o[j] = x[j] * gl;
                            o2[j] = x[j] * gr;
                        }
                    } else {
                        for j in 0..n {
                            let turns = (p[0].buf[j] + 1.0) / 8.0;
                            o[j] = x[j] * cos_turns(turns);
                            o2[j] = x[j] * sin_turns(turns);
                        }
                    }
                }
                ("join", _) => {
                    o[..n].copy_from_slice(&before_l[a][..n]);
                    o2[..n].copy_from_slice(&before_l[b][..n]);
                }
                ("left", _) => o[..n].copy_from_slice(&before_l[a][..n]),
                ("right", _) => o[..n].copy_from_slice(&before_r[a][..n]),
                ("to-mono", _) => {
                    let (x, y) = (&before_l[a], &before_r[a]);
                    for j in 0..n {
                        o[j] = (x[j] + y[j]) * 0.5;
                    }
                }
                ("stereo-mix", _) => {
                    let (l1, l2, r1, r2) = (&before_l[a], &before_r[a], &before_l[b], &before_r[b]);
                    for j in 0..n {
                        o[j] = l1[j] + r1[j];
                        o2[j] = l2[j] + r2[j];
                    }
                }
                ("stereo-gain", _) => {
                    let (x, y) = (&before_l[a], &before_r[a]);
                    if p[0].fixed() {
                        let k = exp10(p[0].base / 20.0);
                        for j in 0..n {
                            o[j] = x[j] * k;
                            o2[j] = y[j] * k;
                        }
                    } else {
                        for j in 0..n {
                            let k = exp10(p[0].buf[j] / 20.0);
                            o[j] = x[j] * k;
                            o2[j] = y[j] * k;
                        }
                    }
                }
                ("balance", _) => {
                    let (x, y) = (&before_l[a], &before_r[a]);
                    for j in 0..n {
                        let k = p[0].buf[j];
                        o[j] = x[j] * js_min(1.0, 1.0 - k);
                        o2[j] = y[j] * js_min(1.0, 1.0 + k);
                    }
                }
                ("width", _) => {
                    let (x, y) = (&before_l[a], &before_r[a]);
                    for j in 0..n {
                        let mid = (x[j] + y[j]) * 0.5;
                        let side = (x[j] - y[j]) * 0.5 * p[0].buf[j];
                        o[j] = mid + side;
                        o2[j] = mid - side;
                    }
                }
                ("stereo-svf-low", State::Svf2(fl, fr)) => {
                    let (x, y) = (&before_l[a], &before_r[a]);
                    for j in 0..n {
                        let (c, q, z) = (p[0].buf[j], p[1].buf[j], reset(j));
                        o[j] = fl.run(0, x[j], c, q, z, sr);
                        o2[j] = fr.run(0, y[j], c, q, z, sr);
                    }
                }
                ("pass", _) => {
                    o[..n].copy_from_slice(&before_l[a][..n]);
                    if node.stereo {
                        o2[..n].copy_from_slice(&before_r[a][..n]);
                    }
                }
                _ => unreachable!("every operation has its state"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SR: f64 = 48000.0;

    /// Encodes a program: nodes as (operation, flags, inputs, [(value, links)]).
    fn encode(output: usize, channels: usize, nodes: &[(&str, usize, Vec<usize>, Vec<(f64, Vec<(usize, f64, f64)>)>)]) -> Vec<f64> {
        let mut out = vec![VERSION, BLOCK as f64, nodes.len() as f64, output as f64, channels as f64, 0.0];
        for (name, flags, inputs, params) in nodes {
            out.push(OPERATIONS.iter().position(|(n, _, _)| n == name).unwrap() as f64);
            out.push(*flags as f64);
            out.extend(inputs.iter().map(|&i| i as f64));
            for (value, links) in params {
                out.push(*value);
                out.push(links.len() as f64);
                for &(s, d, o) in links {
                    out.extend([s as f64, d, o]);
                }
            }
        }
        out
    }

    fn sine_program() -> Vec<f64> {
        encode(4, 1, &[
            ("pitch", 0, vec![], vec![]),
            ("gate", 0, vec![], vec![]),
            ("adsr", 0, vec![1], vec![(0.01, vec![]), (0.1, vec![]), (0.5, vec![]), (0.2, vec![])]),
            ("sine", 3, vec![0], vec![(1.0, vec![]), (0.0, vec![])]),
            ("multiply", 0, vec![3, 2], vec![]),
        ])
    }

    fn run(voice: &mut Voice, frames: usize, gv: f64) -> Vec<f64> {
        let mut out = Vec::new();
        let mut left = frames;
        while left > 0 {
            let n = left.min(BLOCK);
            voice.gv[..n].fill(gv);
            voice.render(n);
            out.extend_from_slice(&voice.left()[..n]);
            left -= n;
        }
        out
    }

    #[test]
    fn the_table_matches_the_page_spec() {
        // live-graph-dsp.js checks the same string against its SPEC at load.
        assert_eq!(OPERATIONS.len(), 37);
        assert!(operation_names().starts_with("pitch,gate,velocity,expression,adsr,"));
        assert!(operation_names().ends_with(",pass,constant"));
    }

    #[test]
    fn a_sine_voice_follows_its_envelope_and_frequency() {
        let mut voice = Voice::new(&sine_program(), 440.0, SR).unwrap();
        let held = run(&mut voice, 24000, 1.0);
        assert_eq!(held[0], 0.0, "the phase starts at the onset");
        let peak = held[12000..].iter().fold(0f64, |m, x| m.max(x.abs()));
        assert!((peak - 0.5).abs() < 1e-3, "sustain 0.5, got {peak}");
        let crossings = held[12000..].windows(2).filter(|w| w[0] <= 0.0 && w[1] > 0.0).count();
        assert!((crossings as i64 - 110).abs() <= 1, "440 Hz over 0.25 s, got {crossings}");
        let released = run(&mut voice, 12000, -1.0);
        assert!(released[..9600].iter().any(|x| x.abs() > 1e-3) && released[9700..].iter().all(|x| x.abs() < 1e-9));
    }

    #[test]
    fn rendering_in_uneven_blocks_equals_rendering_sample_by_sample() {
        let program = sine_program();
        let mut whole = Voice::new(&program, 220.0, SR).unwrap();
        let mut single = Voice::new(&program, 220.0, SR).unwrap();
        let a = run(&mut whole, 5000, 0.8);
        let mut b = Vec::new();
        for _ in 0..5000 {
            single.gv[0] = 0.8;
            single.render(1);
            b.push(single.left()[0]);
        }
        assert!(a.iter().zip(&b).all(|(x, y)| x.to_bits() == y.to_bits()));
    }

    #[test]
    fn programs_outside_the_format_are_refused() {
        let good = sine_program();
        assert!(Voice::new(&good, 440.0, SR).is_ok());
        let mut forward = good.clone();
        forward[6 + 2 + 2] = 3.0; // adsr's gate from a later node
        assert!(Voice::new(&forward, 440.0, SR).is_err());
        let mut unknown = good.clone();
        unknown[6] = OPERATIONS.len() as f64;
        assert!(Voice::new(&unknown, 440.0, SR).is_err());
        assert!(Voice::new(&good[..good.len() - 1], 440.0, SR).is_err());
        let mut longer = good.clone();
        longer.push(0.0);
        assert!(Voice::new(&longer, 440.0, SR).is_err());
        let mut version = good.clone();
        version[0] = 2.0;
        assert!(Voice::new(&version, 440.0, SR).is_err());
        let mut nan = good;
        nan[6 + 2 + 1 + 1] = f64::NAN;
        assert!(Voice::new(&nan, 440.0, SR).is_err());
        assert!(Voice::new(&sine_program(), 0.0, SR).is_err());
    }

    #[test]
    fn noise_restarts_from_its_seed_at_each_onset() {
        let program = encode(1, 1, &[("gate", 0, vec![], vec![]), ("noise", 3, vec![], vec![(7.0, vec![])])]);
        let mut voice = Voice::new(&program, 440.0, SR).unwrap();
        let first = run(&mut voice, 64, 1.0);
        run(&mut voice, 10, 0.0);
        let again = run(&mut voice, 64, 1.0);
        assert_eq!(first, again);
        let expected = (7i32.wrapping_mul(1103515245).wrapping_add(12345)) as f64 / 2147483647.0;
        assert_eq!(first[0], expected);
    }

    #[test]
    fn a_stereo_program_writes_both_outputs() {
        let program = encode(3, 2, &[
            ("pitch", 0, vec![], vec![]),
            ("sine", 3, vec![0], vec![(1.0, vec![]), (0.0, vec![])]),
            ("gain", 0, vec![1], vec![(-6.0, vec![])]),
            ("pan", 0, vec![2], vec![(-1.0, vec![])]),
        ]);
        let mut voice = Voice::new(&program, 1000.0, SR).unwrap();
        voice.gv.fill(1.0);
        voice.render(BLOCK);
        assert!(voice.left().iter().any(|x| x.abs() > 0.1));
        assert!(voice.right().iter().all(|x| x.abs() < 1e-14), "hard left");
    }
}
