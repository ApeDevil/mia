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
// Coefficients are computed once where their inputs cannot change (#80): an unmodulated detune, octave shift, gain or
// pan, and a filter's `tan` whenever its cutoff and Q equal the previous sample's. Each cached value is the same
// expression on the same operands, evaluated in the same order, so the output stays bit-identical to computing it
// every sample (tests/browser/verify-live-graph-cache.mjs compares sample by sample).
//
// The module has no imports, so the AudioWorklet (live-graph-worklet.js), the page and Node checks share it.
export const LIVE_GRAPH = Object.freeze({version: 1, fade: 240 / 48000, nodes: 32, block: 128});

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

// One voice. `render(gv, n)` advances n samples (at most LIVE_GRAPH.block) with the note signal gv[i] (velocity while
// held, -1 while released but alive) and leaves the output in `left` and `right` (the same array for a mono
// program); `step(gv)` advances one sample and returns [left, right] in `out`. The note's pitch and resting
// expression are fixed for the voice (the Keyboard sends no bend or expression curves).
//
// A block is computed node by node (#80): every node runs its whole block before the next, in topological order. As
// every input and modulation source is an earlier node of the same sample, this is exactly the arithmetic of
// computing sample by sample, but the interpreter dispatches once per node and block instead of once per sample.
export function createVoice(program, {values = valuesOf(program), hz, sampleRate}) {
  validate(program);
  const B = LIVE_GRAPH.block, sr = sampleRate;
  const L = program.nodes.map(() => new Float64Array(B)), R = program.nodes.map(() => new Float64Array(B));
  const onsetOf = new Float64Array(B), gateOf = new Float64Array(B), aliveOf = new Float64Array(B), heldOf = new Float64Array(B);
  const expression = program.binding.expression;
  let gatePrev = 0, held = 0;                        // voice note signals (velocityIn = sAndH(onset, gv))
  const kernels = program.nodes.map((node, i) => {
    const P = values[i], mod = node.modulation || {}, inp = node.inputs, resets = node.reset;
    const gen = node.generator ? 1 : 0, o = L[i], o2 = R[i];
    const fills = [];
    const fixed = name => !mod[name]?.length;       // the parameter is the same every sample
    // A parameter's values over the block: base + Σ (offset + depth × source) for every sample, filled before the
    // node runs; a parameter without modulation is its value, filled once.
    const param = name => {
      const buffer = new Float64Array(B), links = mod[name];
      if (fixed(name)) { buffer.fill(P[name]); return buffer; }
      const base = P[name], src = links.map(l => L[l[0]]), depth = links.map(l => l[1]), offset = links.map(l => l[2]);
      if (links.length === 1) {
        const s = src[0], d = depth[0], f = offset[0];
        fills.push(n => { for (let j = 0; j < n; j++) buffer[j] = base + (f + d * s[j]); });
      } else fills.push(n => {
        for (let j = 0; j < n; j++) { let x = base; for (let k = 0; k < src.length; k++) x += offset[k] + depth[k] * src[k][j]; buffer[j] = x; }
      });
      return buffer;
    };
    const left = port => L[inp[port]], right = port => R[inp[port]];
    const reset = j => resets ? onsetOf[j] : 0;
    const level = j => gen ? aliveOf[j] : 1;
    // An oscillator's frequency over the block: pitch × ratio × 2^(detune / 1200), the power computed once when the
    // detune is not modulated.
    const pitched = () => {
      const p = left('pitch'), ratio = param('ratio'), detune = param('detune'), f = new Float64Array(B);
      if (fixed('detune')) { const shift = 2 ** (P.detune / 1200); fills.push(n => { for (let j = 0; j < n; j++) f[j] = p[j] * ratio[j] * shift; }); }
      else fills.push(n => { for (let j = 0; j < n; j++) f[j] = p[j] * ratio[j] * 2 ** (detune[j] / 1200); });
      return f;
    };
    // The phase accumulates in 32-bit floating point, as the offline engine's: in 64 bits it would drift from the
    // reference by about 1e-4 cycles per second.
    const phasor = () => { let y = 0; return (f, r) => (y = Math.fround(frac(Math.fround(Math.fround(f / sr) + Math.fround(y * (1 - r)))))); };
    // Filters recompute their coefficients only when the cutoff or Q differs from the previous sample's.
    const svf = mode => {
      let s1 = 0, s2 = 0, lastFc = NaN, lastQ = NaN, k = 0, a1 = 0, a2 = 0, a3 = 0;
      return (x, fc, q, r) => {
        if (fc !== lastFc || q !== lastQ || fc === 0 || q === 0) {     // ±0 compare equal but give ±0 coefficients
          lastFc = fc; lastQ = q;
          const g = Math.tan(Math.PI * Math.min(fc, 0.49 * sr) / sr);
          k = 1 / q; a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2;
        }
        const c1 = s1 * (1 - r), c2 = s2 * (1 - r), v3 = x - c2;
        const v1 = a1 * c1 + a2 * v3, v2 = c2 + a2 * c1 + a3 * v3;
        s1 = 2 * v1 - c1; s2 = 2 * v2 - c2;
        return mode === 0 ? v2 : mode === 1 ? k * v1 : x - k * v1 - v2;
      };
    };
    const onePole = mode => {
      let s = 0, lastFc = NaN, G = 0;
      return (x, fc, r) => {
        if (fc !== lastFc || fc === 0) { lastFc = fc; const g = Math.tan(Math.PI * Math.min(fc, 0.49 * sr) / sr); G = g / (1 + g); }
        const c = s * (1 - r), w = (x - c) * G, lp = w + c;
        s = lp + w;
        return mode === 0 ? lp : x - lp;
      };
    };
    const kernel = (() => { switch (node.op) {
      case 'pitch': o.fill(hz); return null;
      case 'expression': o.fill(expression); return null;
      case 'constant': o.fill(P.value); return null;
      case 'gate': return n => { for (let j = 0; j < n; j++) o[j] = gateOf[j]; };
      case 'velocity': return n => { for (let j = 0; j < n; j++) o[j] = heldOf[j]; };
      case 'adsr': {
        const g = left('gate'), A = P.attack, D = P.decay, S = P.sustain, Rl = P.release;
        let prev = 0, gp = 0, er = 0, ef = 0, start = 0, lvl = 0;
        return n => {
          for (let j = 0; j < n; j++) {
            const x = g[j], rise = x > 0.5 && gp <= 0.5 ? 1 : 0, fall = x <= 0.5 && gp > 0.5 ? 1 : 0;
            er = (er + 1) * (1 - rise); ef = (ef + 1) * (1 - fall);
            if (rise) start = prev;
            if (fall) lvl = prev;
            const t = er / sr, tr = ef / sr;
            const y = x > 0.5 ? (t < A ? start + (1 - start) * t / A : Math.max(S, 1 - (1 - S) * (t - A) / D)) : Math.max(0, lvl * (1 - tr / Rl));
            gp = x; prev = y; o[j] = y;
          }
        };
      }
      case 'trigger-ad': {
        const g = left('gate'), A = P.attack, D = P.decay;
        let gp = 0, er = 0;
        return n => {
          for (let j = 0; j < n; j++) {
            const x = g[j], rise = x > 0.5 && gp <= 0.5 ? 1 : 0;
            er = (er + 1) * (1 - rise); gp = x;
            const t = er / sr;
            o[j] = Math.max(0, Math.min(t / A, 1 - (t - A) / D));
          }
        };
      }
      case 'sine': { const f = pitched(), ph = phasor(); return n => { for (let j = 0; j < n; j++) o[j] = Math.sin(TAU * ph(f[j], onsetOf[j])) * level(j); }; }
      case 'triangle': { const f = pitched(), ph = phasor(); return n => { for (let j = 0; j < n; j++) o[j] = (1 - 4 * Math.abs(ph(f[j], onsetOf[j]) - 0.5)) * level(j); }; }
      case 'saw': { const f = pitched(), ph = phasor(); return n => { for (let j = 0; j < n; j++) { const p = ph(f[j], onsetOf[j]); o[j] = (2 * p - 1 - blep(p, f[j] / sr)) * level(j); } }; }
      case 'pulse': {
        const f = pitched(), w = param('width'), ph = phasor();
        return n => {
          for (let j = 0; j < n; j++) {
            const hzNow = f[j], width = w[j], p = ph(hzNow, onsetOf[j]), dt = hzNow / sr;
            o[j] = ((p < width ? 1 : -1) + blep(p, dt) - blep(frac(p + 1 - width), dt)) * level(j);
          }
        };
      }
      case 'pm-sine': {
        const f = pitched(), index = param('index'), m = left('modulator'), ph = phasor();
        return n => { for (let j = 0; j < n; j++) o[j] = Math.sin(TAU * ph(f[j], onsetOf[j]) + index[j] * m[j]) * level(j); };
      }
      case 'noise': {
        const seed = Math.trunc(P.seed);
        let state = 0;
        return n => {
          for (let j = 0; j < n; j++) {
            state = onsetOf[j] ? (Math.imul(seed, 1103515245) + 12345) | 0 : (Math.imul(state, 1103515245) + 12345) | 0;
            o[j] = state / 2147483647 * level(j);
          }
        };
      }
      case 'lfo': { const rate = P.rate, ph = phasor(); return n => { for (let j = 0; j < n; j++) o[j] = Math.sin(TAU * ph(rate, onsetOf[j])); }; }
      case 'multiply': { const x = left('input'), l = left('level'); return n => { for (let j = 0; j < n; j++) o[j] = x[j] * l[j]; }; }
      case 'ring': { const l = left('left'), r = left('right'); return n => { for (let j = 0; j < n; j++) o[j] = l[j] * r[j]; }; }
      case 'amplitude': { const x = left('input'), lv = param('level'); return n => { for (let j = 0; j < n; j++) o[j] = x[j] * lv[j]; }; }
      case 'gain': {
        const x = left('input'), db = param('decibels');
        if (fixed('decibels')) { const k = 10 ** (P.decibels / 20); return n => { for (let j = 0; j < n; j++) o[j] = x[j] * k; }; }
        return n => { for (let j = 0; j < n; j++) o[j] = x[j] * 10 ** (db[j] / 20); };
      }
      case 'mix': { const l = left('left'), r = left('right'); return n => { for (let j = 0; j < n; j++) o[j] = l[j] + r[j]; }; }
      case 'soft-clip': { const x = left('input'), drive = param('drive'); return n => { for (let j = 0; j < n; j++) o[j] = Math.tanh(x[j] * drive[j]) * 0.5; }; }
      case 'one-pole-low': case 'one-pole-high': {
        const x = left('input'), fc = param('cutoff'), f = onePole(node.op === 'one-pole-low' ? 0 : 1);
        return n => { for (let j = 0; j < n; j++) o[j] = f(x[j], fc[j], reset(j)); };
      }
      case 'svf-low': case 'svf-high': case 'svf-band': {
        const x = left('input'), fc = param('cutoff'), q = param('q'), f = svf({'svf-low': 0, 'svf-band': 1, 'svf-high': 2}[node.op]);
        return n => { for (let j = 0; j < n; j++) o[j] = f(x[j], fc[j], q[j], reset(j)); };
      }
      case 'svf-tracked': {
        const x = left('input'), p = left('pitch'), ratio = param('ratio'), oct = param('octaves'), q = param('q'), f = svf(0);
        if (fixed('octaves')) { const shift = 2 ** P.octaves; return n => { for (let j = 0; j < n; j++) o[j] = f(x[j], p[j] * ratio[j] * shift, q[j], reset(j)); }; }
        return n => { for (let j = 0; j < n; j++) o[j] = f(x[j], p[j] * ratio[j] * 2 ** oct[j], q[j], reset(j)); };
      }
      case 'pan': {
        const x = left('input'), pan = param('pan');
        if (fixed('pan')) {
          const angle = (P.pan + 1) * Math.PI / 4, l = Math.cos(angle), r = Math.sin(angle);
          return n => { for (let j = 0; j < n; j++) { o[j] = x[j] * l; o2[j] = x[j] * r; } };
        }
        return n => { for (let j = 0; j < n; j++) { const angle = (pan[j] + 1) * Math.PI / 4; o[j] = x[j] * Math.cos(angle); o2[j] = x[j] * Math.sin(angle); } };
      }
      case 'join': { const l = left('left'), r = left('right'); return n => { for (let j = 0; j < n; j++) { o[j] = l[j]; o2[j] = r[j]; } }; }
      case 'left': { const x = left('input'); return n => { for (let j = 0; j < n; j++) o[j] = x[j]; }; }
      case 'right': { const x = right('input'); return n => { for (let j = 0; j < n; j++) o[j] = x[j]; }; }
      case 'to-mono': { const x = left('input'), y = right('input'); return n => { for (let j = 0; j < n; j++) o[j] = (x[j] + y[j]) * 0.5; }; }
      case 'stereo-mix': {
        const l = left('left'), l2 = right('left'), r = left('right'), r2 = right('right');
        return n => { for (let j = 0; j < n; j++) { o[j] = l[j] + r[j]; o2[j] = l2[j] + r2[j]; } };
      }
      case 'stereo-gain': {
        const x = left('input'), y = right('input'), db = param('decibels');
        if (fixed('decibels')) { const k = 10 ** (P.decibels / 20); return n => { for (let j = 0; j < n; j++) { o[j] = x[j] * k; o2[j] = y[j] * k; } }; }
        return n => { for (let j = 0; j < n; j++) { const k = 10 ** (db[j] / 20); o[j] = x[j] * k; o2[j] = y[j] * k; } };
      }
      case 'balance': {
        const x = left('input'), y = right('input'), b = param('balance');
        return n => { for (let j = 0; j < n; j++) { const k = b[j]; o[j] = x[j] * Math.min(1, 1 - k); o2[j] = y[j] * Math.min(1, 1 + k); } };
      }
      case 'width': {
        const x = left('input'), y = right('input'), w = param('width');
        return n => { for (let j = 0; j < n; j++) { const mid = (x[j] + y[j]) * 0.5, side = (x[j] - y[j]) * 0.5 * w[j]; o[j] = mid + side; o2[j] = mid - side; } };
      }
      case 'stereo-svf-low': {
        const x = left('input'), y = right('input'), fc = param('cutoff'), q = param('q'), fl = svf(0), fr = svf(0);
        return n => { for (let j = 0; j < n; j++) { const c = fc[j], r = q[j], z = reset(j); o[j] = fl(x[j], c, r, z); o2[j] = fr(y[j], c, r, z); } };
      }
      case 'pass': {
        const x = left('input'), y = right('input'), stereo = node.channels === 2;
        return n => { for (let j = 0; j < n; j++) { o[j] = x[j]; if (stereo) o2[j] = y[j]; } };
      }
      default: throw new RangeError(`${node.id} uses ${node.op}, which the interpreter does not implement`);
    } })();
    if (!kernel) return null;
    return fills.length ? n => { for (const fill of fills) fill(n); kernel(n); } : kernel;
  }).filter(Boolean);
  const outLeft = L[program.output], outRight = program.channels === 2 ? R[program.output] : outLeft;
  const out = new Float64Array(2), one = new Float64Array(1);
  const voice = {
    left: outLeft, right: outRight, out,
    render(gv, n) {
      if (!(n <= B)) throw new RangeError(`A voice renders at most ${B} frames at once`);
      for (let j = 0; j < n; j++) {
        const g = gv[j], gate = g > 0 ? 1 : 0;
        const onset = gate > 0.5 && gatePrev <= 0.5 ? 1 : 0;
        if (onset) held = g;
        gatePrev = gate;
        onsetOf[j] = onset; gateOf[j] = gate; aliveOf[j] = g !== 0 ? 1 : 0; heldOf[j] = held;
      }
      for (let k = 0; k < kernels.length; k++) kernels[k](n);
      return voice;
    },
    step(gv) {
      one[0] = gv;
      voice.render(one, 1);
      out[0] = outLeft[0]; out[1] = outRight[0];
      return out;
    },
  };
  return voice;
}

// The note signal of a voice through its life, as tools/native_voices.py slot_signals: velocity while the key is
// held, -1 until its release horizon and tail end (then a 5 ms fade), 0 after. Frames count from the onset.
export function lifeOf(program, values, {offFrame, sampleRate}) {
  const {seconds, trigger, tail} = releaseOf(program, values);
  const end = Math.max(offFrame, Math.round((Math.max(offFrame / sampleRate + seconds, trigger) + tail) * sampleRate));
  return {end, fade: Math.round(LIVE_GRAPH.fade * sampleRate)};
}
