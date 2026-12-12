// SPDX-License-Identifier: GPL-3.0-or-later
// The live graph interpreter (#59, #92): one voice of a native Graph Instrument, sample by sample, in this browser.
//
// A live graph program (tools/live_graph.py) lists the nodes of an Instrument's effective graph in topological order.
// Each node names an operation of the fixed table below. The per-sample arithmetic of every operation lives once, in
// Mia's Rust core (engine/crates/mia-core/src/live_graph), compiled to WebAssembly in the image build and served as
// /live-graph.wasm: the same arithmetic as the Faust helper or template that the offline engine compiles for that
// primitive (tools/native_primitives.py), with polynomial transcendentals under a measured error bound. This module
// validates and encodes programs, computes values, playable keys and the voice life, and drives the WASM voices.
// Nothing in a program is code: an unknown operation, port or parameter is refused, here and again by the WASM DSP.
//
// The module has no imports, so the AudioWorklet (live-graph-worklet.js), the page and Node checks share it.
export const LIVE_GRAPH = Object.freeze({version: 1, fade: 240 / 48000, nodes: 32, block: 128});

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

// Where the page fetches the compiled DSP (tools/mia_http.py serves the image's /opt/mia/engine/live-graph.wasm).
export const LIVE_GRAPH_WASM = '/live-graph.wasm';

// The program with its values as the flat list the WASM DSP reads (engine/crates/mia-core/src/live_graph/mod.rs
// Voice::new): [version, block, nodes, output, channels, expression], then per node [operation, flags] (1 reset at the
// onset, 2 generator, 4 two channels), its input ports' source nodes in SPEC order, and per parameter in SPEC order
// [value, links, (source, depth, offset) × links].
export function encode(program, values = valuesOf(program)) {
  validate(program);
  const out = [LIVE_GRAPH.version, LIVE_GRAPH.block, program.nodes.length, program.output, program.channels === 2 ? 2 : 1, program.binding.expression];
  program.nodes.forEach((node, i) => {
    const [params, ports] = SPEC[node.op];
    out.push(OPERATIONS.indexOf(node.op), (node.reset ? 1 : 0) | (node.generator ? 2 : 0) | (node.channels === 2 ? 4 : 0));
    for (const port of ports) out.push(node.inputs[port]);
    for (const name of params) {
      const links = node.modulation?.[name] || [];
      out.push(values[i][name], links.length);
      for (const [source, depth, offset] of links) out.push(source, depth, offset);
    }
  });
  if (!out.every(Number.isFinite)) throw new RangeError('The program holds a value that is not finite');
  return Float64Array.from(out);
}

// An instance of the compiled DSP (a WebAssembly.Module of /live-graph.wasm), checked against this module's table.
// One instance serves every voice of an audio context; its memory holds the voices until each is freed.
export function liveEngine(module) {
  const exports = new WebAssembly.Instance(module, {}).exports;
  const memory = exports.memory;
  const at = exports.live_operations(), length = exports.live_operations_len();
  const names = String.fromCharCode(...new Uint8Array(memory.buffer, at, length));     // ASCII; no TextDecoder in worklets
  if (exports.live_version() !== LIVE_GRAPH.version || exports.live_block() !== LIVE_GRAPH.block || exports.live_max_nodes() !== LIVE_GRAPH.nodes || names !== OPERATIONS.join(','))
    throw new RangeError('The live graph DSP was built for another program format');
  return {exports, memory};
}

// One voice. `render(gv, n)` advances n samples (at most LIVE_GRAPH.block) with the note signal gv[i] (velocity while
// held, -1 while released but alive) and leaves the output in `left` and `right` (the same array for a mono program);
// `step(gv)` advances one sample and returns [left, right] in `out`; `free()` gives the voice's memory back. The note's
// pitch and resting expression are fixed for the voice (the Keyboard sends no bend or expression curves).
export function createVoice(program, {values = valuesOf(program), hz, sampleRate, engine}) {
  if (!engine) throw new RangeError('A live graph voice needs the compiled DSP (liveEngine)');
  const {exports: x, memory} = engine, B = LIVE_GRAPH.block;
  const encoded = encode(program, values);
  const buffer = x.live_program_alloc(encoded.length);
  new Float64Array(memory.buffer, buffer, encoded.length).set(encoded);
  const handle = x.live_voice_new(buffer, encoded.length, hz, sampleRate);
  x.live_program_free(buffer, encoded.length);
  if (!handle) throw new RangeError('The live graph DSP refused the program');
  const gvAt = x.live_voice_gv(handle), leftAt = x.live_voice_left(handle), rightAt = x.live_voice_right(handle);
  // Views into the instance's memory, made again whenever another voice made it grow.
  let views = null;
  const view = () => {
    if (views?.buffer !== memory.buffer) {
      const left = new Float64Array(memory.buffer, leftAt, B);
      views = {buffer: memory.buffer, gv: new Float64Array(memory.buffer, gvAt, B), left, right: rightAt === leftAt ? left : new Float64Array(memory.buffer, rightAt, B)};
    }
    return views;
  };
  const out = new Float64Array(2);
  let freed = false;
  const voice = {
    left: view().left, right: view().right, out,
    render(gv, n) {
      if (!(n <= B)) throw new RangeError(`A voice renders at most ${B} frames at once`);
      if (freed) throw new RangeError('The voice was freed');
      const v = view();
      for (let j = 0; j < n; j++) v.gv[j] = gv[j];
      x.live_voice_render(handle, n);
      const after = view();
      voice.left = after.left; voice.right = after.right;
      return voice;
    },
    step(gv) {
      const v = view();
      v.gv[0] = gv;
      voice.render(v.gv, 1);
      out[0] = voice.left[0]; out[1] = voice.right[0];
      return out;
    },
    free() { if (!freed) { freed = true; x.live_voice_free(handle); } },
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
