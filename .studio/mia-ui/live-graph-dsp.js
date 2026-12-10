// SPDX-License-Identifier: GPL-3.0-or-later
// The live graph interpreter (#59): one voice of a native Graph Instrument, sample by sample, in this browser.
//
// A live graph program (tools/live_graph.py) lists the nodes of an Instrument's effective graph in topological order.
// Each node names an operation of the fixed table below; each operation is the same per-sample arithmetic as the Faust
// helper or template that the offline engine compiles for that primitive (tools/native_primitives.py), including
// where state starts, when it resets (at the voice's onset) and the one-sample feedback of envelopes. Nothing in a
// program is code: an unknown operation, port or parameter is refused. The offline render through Faust stays the
// reference; arithmetic here is 64-bit where Faust computes 32-bit, except the oscillator phase, which accumulates
// in 32-bit as there (tests/browser/verify-live-graph-dsp.mjs measures the difference).
//
// The module has no imports, so the AudioWorklet (live-graph-worklet.js), the page and Node checks share it.
export const LIVE_GRAPH = Object.freeze({version: 1, fade: 240 / 48000, nodes: 32});

const TAU = 2 * Math.PI;
const frac = x => x - Math.floor(x);
function blep(t, dt) {
  if (t < dt) { const u = t / dt; return 2 * u - u * u - 1; }
  if (t > 1 - dt) { const u = (t - 1) / dt; return u * u + 2 * u + 1; }
  return 0;
}

// Parameters each operation reads (with its ports); a program naming anything else is refused.
const SPEC = {
  pitch: [[], []], gate: [[], []], velocity: [[], []], expression: [[], []],
  adsr: [['attack', 'decay', 'sustain', 'release'], ['gate']], 'trigger-ad': [['attack', 'decay'], ['gate']],
  sine: [['ratio', 'detune'], ['pitch']], saw: [['ratio', 'detune'], ['pitch']], triangle: [['ratio', 'detune'], ['pitch']],
  pulse: [['ratio', 'detune', 'width'], ['pitch']], 'pm-sine': [['ratio', 'detune', 'index'], ['pitch', 'modulator']],
  noise: [['seed'], []], lfo: [['rate'], []],
  multiply: [[], ['input', 'level']], ring: [[], ['left', 'right']], amplitude: [['level'], ['input']],
  gain: [['decibels'], ['input']], mix: [[], ['left', 'right']], 'soft-clip': [['drive'], ['input']],
  'one-pole-low': [['cutoff'], ['input']], 'one-pole-high': [['cutoff'], ['input']],
  'svf-low': [['cutoff', 'q'], ['input']], 'svf-high': [['cutoff', 'q'], ['input']], 'svf-band': [['cutoff', 'q'], ['input']],
  'svf-tracked': [['ratio', 'octaves', 'q'], ['input', 'pitch']], pan: [['pan'], ['input']],
  join: [[], ['left', 'right']], left: [[], ['input']], right: [[], ['input']], 'to-mono': [[], ['input']],
  'stereo-mix': [[], ['left', 'right']], 'stereo-gain': [['decibels'], ['input']], balance: [['balance'], ['input']],
  width: [['width'], ['input']], 'stereo-svf-low': [['cutoff', 'q'], ['input']], pass: [[], ['input']], constant: [['value'], []],
};
export const OPERATIONS = Object.freeze(Object.keys(SPEC));

// The release horizon of a program with values: the longest gated release (seconds after note-off) and the longest
// triggered envelope (seconds after note-on), as tools/native_graph.py Resolved.release().
export function releaseOf(program, values = valuesOf(program)) {
  let seconds = 0, trigger = 0;
  program.nodes.forEach((node, i) => {
    if (node.release) seconds = Math.max(seconds, values[i][node.release]);
    if (node.trigger?.length) trigger = Math.max(trigger, node.trigger.reduce((sum, name) => sum + values[i][name], 0));
  });
  return {seconds, trigger, tail: program.binding.tail_seconds};
}

// Node parameter values: the program's, with exposed parameters and macros replaced by `live` ({exposed id: value},
// {macro id: value}); a value outside its allowed range is refused, never clamped.
export function valuesOf(program, live = {}) {
  const values = program.nodes.map(node => ({...node.params}));
  const index = new Map(program.nodes.map((node, i) => [node.id, i]));
  const exposed = new Map(program.exposed.map(row => [row.id, row]));
  const set = (row, value, origin) => {
    if (!Number.isFinite(value) || value < row.allowed[0] - 1e-9 || value > row.allowed[1] + 1e-9)
      throw new RangeError(`${row.label} ${origin}reaches ${value}; it may be ${row.allowed[0]}–${row.allowed[1]} ${row.unit} here`);
    if (row.integer && value !== Math.round(value)) throw new RangeError(`${row.label} takes whole numbers`);
    values[index.get(row.node)][row.parameter] = value;
  };
  for (const macro of program.macros) {
    const value = live.macros?.[macro.id] ?? macro.value;
    if (!Number.isFinite(value) || value < macro.range[0] || value > macro.range[1]) throw new RangeError(`${macro.label} takes ${macro.range[0]}–${macro.range[1]}`);
    const share = (value - macro.range[0]) / (macro.range[1] - macro.range[0]);
    for (const d of macro.destinations) set(exposed.get(d.parameter), d.at_minimum + share * (d.at_maximum - d.at_minimum), `through ${macro.label} `);
  }
  for (const [id, value] of Object.entries(live.parameters || {})) {
    const row = exposed.get(id);
    if (!row) throw new RangeError(`${id} is not an exposed parameter of this Instrument`);
    if (row.macro) throw new RangeError(`${row.label} is driven by a macro`);
    set(row, value, '');
  }
  return values;
}

// The keys every pitched node accepts with these values (tools/native_instruments.py playable_range), as MIDI keys.
export function keysOf(program, values) {
  let low = 0, high = Infinity;
  const index = new Map(program.nodes.map((node, i) => [node.id, i]));
  for (const row of program.pitch_rows) {
    const v = values[index.get(row.node)];
    const factor = shift => row.kind === 'oscillator' ? v.ratio * 2 ** (shift / 1200) : v.ratio * 2 ** shift;
    low = Math.max(low, row.limits_hz[0] / factor(v[row.shift] - row.below));
    high = Math.min(high, row.limits_hz[1] / factor(v[row.shift] + row.above));
  }
  if (!program.pitch_rows.length) return [0, 127];
  return [Math.max(0, Math.ceil(69 + 12 * Math.log2(low / 440) - 1e-9)), Math.min(127, Math.floor(69 + 12 * Math.log2(high / 440) + 1e-9))];
}

export function validate(program) {
  if (program?.version !== LIVE_GRAPH.version || !Array.isArray(program.nodes) || !program.nodes.length || program.nodes.length > LIVE_GRAPH.nodes)
    throw new RangeError('Not a live graph program of this version');
  program.nodes.forEach((node, i) => {
    const spec = SPEC[node.op];
    if (!spec) throw new RangeError(`${node.id} uses ${node.op}, which the interpreter does not implement`);
    for (const name of Object.keys(node.params)) if (!spec[0].includes(name)) throw new RangeError(`${node.id} has an unknown parameter ${name}`);
    for (const name of spec[0]) if (!Number.isFinite(node.params[name])) throw new RangeError(`${node.id} lacks ${name}`);
    for (const port of spec[1]) if (!Number.isInteger(node.inputs[port]) || node.inputs[port] >= i || node.inputs[port] < 0) throw new RangeError(`${node.id}.${port} has no earlier source`);
    for (const [name, links] of Object.entries(node.modulation || {})) {
      if (!spec[0].includes(name)) throw new RangeError(`${node.id} modulates an unknown parameter ${name}`);
      for (const [source] of links) if (!(source >= 0 && source < i)) throw new RangeError(`${node.id}.${name} is modulated by a later node`);
    }
  });
  if (!(program.output >= 0 && program.output < program.nodes.length)) throw new RangeError('The program has no output');
  return program;
}

// One voice: `step(gv)` advances one sample with the note signal gv (velocity while held, -1 while released but
// alive) and returns the output in out[0] (and out[1] for a stereo program). The note's pitch and resting expression
// are fixed for the voice (the Keyboard sends no bend or expression curves).
export function createVoice(program, {values = valuesOf(program), hz, sampleRate}) {
  validate(program);
  const n = program.nodes.length, sr = sampleRate;
  const v = new Float64Array(2 * n);                 // node outputs: [left or mono, right]
  const out = new Float64Array(2);
  const expression = program.binding.expression;
  let gatePrev = 0, held = 0;                        // voice note signals (velocityIn = sAndH(onset, gv))
  const ops = program.nodes.map((node, i) => {
    const P = values[i], mod = node.modulation || {}, inp = node.inputs, a = 2 * i, resets = node.reset;
    const gen = node.generator ? 1 : 0;
    // A parameter with its modulation: base + Σ (offset + depth × source), every sample.
    const param = name => {
      const links = mod[name];
      if (!links?.length) { const c = P[name]; return () => c; }
      const base = P[name], src = links.map(l => 2 * l[0]), depth = links.map(l => l[1]), offset = links.map(l => l[2]);
      return () => { let x = base; for (let k = 0; k < src.length; k++) x += offset[k] + depth[k] * v[src[k]]; return x; };
    };
    const at = port => 2 * inp[port];
    const pitched = () => { const p = at('pitch'), ratio = param('ratio'), detune = param('detune'); return () => v[p] * ratio() * 2 ** (detune() / 1200); };
    // The phase accumulates in 32-bit floating point, as the offline engine's: in 64 bits it would drift from the
    // reference by about 1e-4 cycles per second.
    const phasor = () => { let y = 0; return (f, reset) => (y = Math.fround(frac(Math.fround(Math.fround(f / sr) + Math.fround(y * (1 - reset)))))); };
    const svf = mode => {
      let s1 = 0, s2 = 0;
      return (x, fc, q, reset) => {
        const g = Math.tan(Math.PI * Math.min(fc, 0.49 * sr) / sr), k = 1 / q;
        const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
        const c1 = s1 * (1 - reset), c2 = s2 * (1 - reset), v3 = x - c2;
        const v1 = a1 * c1 + a2 * v3, v2 = c2 + a2 * c1 + a3 * v3;
        s1 = 2 * v1 - c1; s2 = 2 * v2 - c2;
        return mode === 0 ? v2 : mode === 1 ? k * v1 : x - k * v1 - v2;
      };
    };
    const onePole = mode => {
      let s = 0;
      return (x, fc, reset) => {
        const g = Math.tan(Math.PI * Math.min(fc, 0.49 * sr) / sr), G = g / (1 + g);
        const c = s * (1 - reset), w = (x - c) * G, lp = w + c;
        s = lp + w;
        return mode === 0 ? lp : x - lp;
      };
    };
    switch (node.op) {
      case 'pitch': return () => { v[a] = hz; };
      case 'gate': return (onset, gate) => { v[a] = gate; };
      case 'velocity': return () => { v[a] = held; };
      case 'expression': return () => { v[a] = expression; };
      case 'constant': { const c = P.value; return () => { v[a] = c; }; }
      case 'adsr': {
        const g = at('gate'), A = P.attack, D = P.decay, S = P.sustain, R = P.release;
        let prev = 0, gp = 0, er = 0, ef = 0, start = 0, level = 0;
        return () => {
          const x = v[g], rise = x > 0.5 && gp <= 0.5 ? 1 : 0, fall = x <= 0.5 && gp > 0.5 ? 1 : 0;
          er = (er + 1) * (1 - rise); ef = (ef + 1) * (1 - fall);
          if (rise) start = prev;
          if (fall) level = prev;
          const t = er / sr, tr = ef / sr;
          const y = x > 0.5 ? (t < A ? start + (1 - start) * t / A : Math.max(S, 1 - (1 - S) * (t - A) / D)) : Math.max(0, level * (1 - tr / R));
          gp = x; prev = y; v[a] = y;
        };
      }
      case 'trigger-ad': {
        const g = at('gate'), A = P.attack, D = P.decay;
        let gp = 0, er = 0;
        return () => {
          const x = v[g], rise = x > 0.5 && gp <= 0.5 ? 1 : 0;
          er = (er + 1) * (1 - rise); gp = x;
          const t = er / sr;
          v[a] = Math.max(0, Math.min(t / A, 1 - (t - A) / D));
        };
      }
      case 'sine': { const f = pitched(), ph = phasor(); return (onset, gate, alive) => { v[a] = Math.sin(TAU * ph(f(), onset)) * (gen ? alive : 1); }; }
      case 'triangle': { const f = pitched(), ph = phasor(); return (onset, gate, alive) => { v[a] = (1 - 4 * Math.abs(ph(f(), onset) - 0.5)) * (gen ? alive : 1); }; }
      case 'saw': { const f = pitched(), ph = phasor(); return (onset, gate, alive) => { const hzNow = f(), p = ph(hzNow, onset); v[a] = (2 * p - 1 - blep(p, hzNow / sr)) * (gen ? alive : 1); }; }
      case 'pulse': {
        const f = pitched(), w = param('width'), ph = phasor();
        return (onset, gate, alive) => {
          const hzNow = f(), width = w(), p = ph(hzNow, onset), dt = hzNow / sr;
          v[a] = ((p < width ? 1 : -1) + blep(p, dt) - blep(frac(p + 1 - width), dt)) * (gen ? alive : 1);
        };
      }
      case 'pm-sine': { const f = pitched(), index = param('index'), m = at('modulator'), ph = phasor(); return (onset, gate, alive) => { v[a] = Math.sin(TAU * ph(f(), onset) + index() * v[m]) * (gen ? alive : 1); }; }
      case 'noise': {
        const seed = Math.trunc(P.seed);
        let state = 0;
        return (onset, gate, alive) => {
          state = onset ? (Math.imul(seed, 1103515245) + 12345) | 0 : (Math.imul(state, 1103515245) + 12345) | 0;
          v[a] = state / 2147483647 * (gen ? alive : 1);
        };
      }
      case 'lfo': { const rate = P.rate, ph = phasor(); return onset => { v[a] = Math.sin(TAU * ph(rate, onset)); }; }
      case 'multiply': { const x = at('input'), l = at('level'); return () => { v[a] = v[x] * v[l]; }; }
      case 'ring': { const l = at('left'), r = at('right'); return () => { v[a] = v[l] * v[r]; }; }
      case 'amplitude': { const x = at('input'), level = param('level'); return () => { v[a] = v[x] * level(); }; }
      case 'gain': { const x = at('input'), db = param('decibels'); return () => { v[a] = v[x] * 10 ** (db() / 20); }; }
      case 'mix': { const l = at('left'), r = at('right'); return () => { v[a] = v[l] + v[r]; }; }
      case 'soft-clip': { const x = at('input'), drive = param('drive'); return () => { v[a] = Math.tanh(v[x] * drive()) * 0.5; }; }
      case 'one-pole-low': case 'one-pole-high': {
        const x = at('input'), fc = param('cutoff'), f = onePole(node.op === 'one-pole-low' ? 0 : 1);
        return onset => { v[a] = f(v[x], fc(), resets ? onset : 0); };
      }
      case 'svf-low': case 'svf-high': case 'svf-band': {
        const x = at('input'), fc = param('cutoff'), q = param('q'), f = svf({'svf-low': 0, 'svf-band': 1, 'svf-high': 2}[node.op]);
        return onset => { v[a] = f(v[x], fc(), q(), resets ? onset : 0); };
      }
      case 'svf-tracked': {
        const x = at('input'), p = at('pitch'), ratio = param('ratio'), oct = param('octaves'), q = param('q'), f = svf(0);
        return onset => { v[a] = f(v[x], v[p] * ratio() * 2 ** oct(), q(), resets ? onset : 0); };
      }
      case 'pan': { const x = at('input'), pan = param('pan'); return () => { const angle = (pan() + 1) * Math.PI / 4; v[a] = v[x] * Math.cos(angle); v[a + 1] = v[x] * Math.sin(angle); }; }
      case 'join': { const l = at('left'), r = at('right'); return () => { v[a] = v[l]; v[a + 1] = v[r]; }; }
      case 'left': { const x = at('input'); return () => { v[a] = v[x]; }; }
      case 'right': { const x = at('input'); return () => { v[a] = v[x + 1]; }; }
      case 'to-mono': { const x = at('input'); return () => { v[a] = (v[x] + v[x + 1]) * 0.5; }; }
      case 'stereo-mix': { const l = at('left'), r = at('right'); return () => { v[a] = v[l] + v[r]; v[a + 1] = v[l + 1] + v[r + 1]; }; }
      case 'stereo-gain': { const x = at('input'), db = param('decibels'); return () => { const k = 10 ** (db() / 20); v[a] = v[x] * k; v[a + 1] = v[x + 1] * k; }; }
      case 'balance': { const x = at('input'), b = param('balance'); return () => { const k = b(); v[a] = v[x] * Math.min(1, 1 - k); v[a + 1] = v[x + 1] * Math.min(1, 1 + k); }; }
      case 'width': { const x = at('input'), w = param('width'); return () => { const mid = (v[x] + v[x + 1]) * 0.5, side = (v[x] - v[x + 1]) * 0.5 * w(); v[a] = mid + side; v[a + 1] = mid - side; }; }
      case 'stereo-svf-low': {
        const x = at('input'), fc = param('cutoff'), q = param('q'), fl = svf(0), fr = svf(0);
        return onset => { const c = fc(), r = q(), reset = resets ? onset : 0; v[a] = fl(v[x], c, r, reset); v[a + 1] = fr(v[x + 1], c, r, reset); };
      }
      case 'pass': { const x = at('input'), stereo = node.channels === 2; return () => { v[a] = v[x]; if (stereo) v[a + 1] = v[x + 1]; }; }
      default: throw new RangeError(`${node.id} uses ${node.op}, which the interpreter does not implement`);
    }
  });
  const o = 2 * program.output, stereo = program.channels === 2;
  return {
    out,
    step(gv) {
      const gate = gv > 0 ? 1 : 0, alive = gv !== 0 ? 1 : 0;
      const onset = gate > 0.5 && gatePrev <= 0.5 ? 1 : 0;
      if (onset) held = gv;
      gatePrev = gate;
      for (let k = 0; k < n; k++) ops[k](onset, gate, alive);
      out[0] = v[o]; out[1] = stereo ? v[o + 1] : v[o];
      return out;
    },
  };
}

// The note signal of a voice through its life, as tools/native_voices.py slot_signals: velocity while the key is
// held, -1 until its release horizon and tail end (then a 5 ms fade), 0 after. Frames count from the onset.
export function lifeOf(program, values, {offFrame, sampleRate}) {
  const {seconds, trigger, tail} = releaseOf(program, values);
  const end = Math.max(offFrame, Math.round((Math.max(offFrame / sampleRate + seconds, trigger) + tail) * sampleRate));
  return {end, fade: Math.round(LIVE_GRAPH.fade * sampleRate)};
}
