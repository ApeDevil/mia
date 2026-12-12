// SPDX-License-Identifier: GPL-3.0-or-later
// Synthetic live graph programs (#73, #80) in the shape tools/live_graph.py produces. No project material.
//   lead:  12 nodes, two oscillators, an envelope-swept SVF, amp envelope, gain, pan (the #73 benchmark sound).
//   dense: 32 nodes (the live limit), four filtered and enveloped branches, mix, soft clip, low-pass, pan, width.
//   coverage programs: every operation of the interpreter, with every parameter fixed or modulated every sample.
const N = (id, op, params = {}, inputs = {}, extra = {}) => ({id, op, params, inputs, modulation: {}, reset: true, generator: false, channels: 1, trigger: [], release: null, ...extra});
const base = (key, nodes, output, channels) => ({
  version: 1, key, family: 'Synthetic', instrument: {id: key, source: 'synthetic', name: key, digest: key},
  nodes, output, channels, voices: 16,
  binding: {velocity_curve: 1, expression: 0.8, tail_seconds: 0.05},
  exposed: [], macros: [], pitch_rows: [],
});

export function lead() {
  const nodes = [
    N('pitch', 'pitch'), N('gate', 'gate'), N('vel', 'velocity'),
    N('saw', 'saw', {ratio: 1, detune: 0}, {pitch: 0}, {generator: true}),
    N('pulse', 'pulse', {ratio: 0.5, detune: 7, width: 0.4}, {pitch: 0}, {generator: true}),
    N('mix', 'mix', {}, {left: 3, right: 4}),
    N('fenv', 'adsr', {attack: 0.01, decay: 0.3, sustain: 0.3, release: 0.3}, {gate: 1}, {release: 'release'}),
    N('filter', 'svf-low', {cutoff: 800, q: 1.2}, {input: 5}),
    N('aenv', 'adsr', {attack: 0.005, decay: 0.2, sustain: 0.7, release: 0.25}, {gate: 1}, {release: 'release'}),
    N('vca', 'multiply', {}, {input: 7, level: 8}),
    N('gain', 'gain', {decibels: -6}, {input: 9}),
    N('pan', 'pan', {pan: 0.1}, {input: 10}, {channels: 2}),
  ];
  nodes[7].modulation = {cutoff: [[6, 3000, 0]]};
  return base('lead', nodes, 11, 2);
}

export function dense() {
  const nodes = [N('pitch', 'pitch'), N('gate', 'gate'), N('vel', 'velocity'),
    N('aenv', 'adsr', {attack: 0.005, decay: 0.2, sustain: 0.7, release: 0.25}, {gate: 1}, {release: 'release'})];
  const branchOut = [];
  const ops = ['saw', 'pulse', 'sine', 'triangle'];
  for (let b = 0; b < 4; b++) {
    const osc = nodes.length;
    const p = ops[b] === 'pulse' ? {ratio: 1 + b * 0.501, detune: b * 3, width: 0.3} : {ratio: 1 + b * 0.501, detune: b * 3};
    nodes.push(N(`osc${b}`, ops[b], p, {pitch: 0}, {generator: true}));
    nodes.push(N(`env${b}`, 'adsr', {attack: 0.01 * (b + 1), decay: 0.3, sustain: 0.4, release: 0.3}, {gate: 1}, {release: 'release'}));
    const filt = nodes.length;
    nodes.push(N(`flt${b}`, 'svf-low', {cutoff: 600 + 400 * b, q: 1 + b * 0.3}, {input: osc}));
    nodes[filt].modulation = {cutoff: [[filt - 1, 2000, 0]]};
    nodes.push(N(`hp${b}`, 'one-pole-high', {cutoff: 40}, {input: filt}));
    nodes.push(N(`lvl${b}`, 'gain', {decibels: -3 * b}, {input: filt + 1}));
    branchOut.push(nodes.length - 1);
  }
  nodes.push(N('m01', 'mix', {}, {left: branchOut[0], right: branchOut[1]}));
  nodes.push(N('m23', 'mix', {}, {left: branchOut[2], right: branchOut[3]}));
  nodes.push(N('m', 'mix', {}, {left: nodes.length - 2, right: nodes.length - 1}));
  nodes.push(N('vca', 'multiply', {}, {input: nodes.length - 1, level: 3}));
  nodes.push(N('clip', 'soft-clip', {drive: 1.5}, {input: nodes.length - 1}));
  nodes.push(N('lp', 'one-pole-low', {cutoff: 9000}, {input: nodes.length - 1}));
  nodes.push(N('pan', 'pan', {pan: -0.1}, {input: nodes.length - 1}, {channels: 2}));
  nodes.push(N('width', 'width', {width: 1.2}, {input: nodes.length - 1}, {channels: 2}));
  if (nodes.length !== 32) throw new Error('dense must have 32 nodes, has ' + nodes.length);
  return base('dense', nodes, 31, 2);
}

// Builds a program from rows [id, op, params, inputs by node id, extra] and a modulation plan
// {node id: {parameter: [[source id, depth, offset], ...]}}.
function build(key, rows, output, channels, modulation = {}) {
  const index = new Map(rows.map((row, i) => [row[0], i]));
  const nodes = rows.map(([id, op, params = {}, inputs = {}, extra = {}]) =>
    N(id, op, params, Object.fromEntries(Object.entries(inputs).map(([port, source]) => [port, index.get(source)])), extra));
  for (const [id, plan] of Object.entries(modulation))
    nodes[index.get(id)].modulation = Object.fromEntries(Object.entries(plan).map(([name, links]) => [name, links.map(([s, d, o]) => [index.get(s), d, o])]));
  return base(key, nodes, index.get(output), channels);
}

// Mono sources and filters: every generator, envelope and mono processor.
const MONO = [
  ['pitch', 'pitch'], ['gate', 'gate'], ['vel', 'velocity'], ['expr', 'expression'], ['one', 'constant', {value: 0.25}],
  ['lfo', 'lfo', {rate: 5.5}], ['env', 'adsr', {attack: 0.02, decay: 0.15, sustain: 0.6, release: 0.2}, {gate: 'gate'}, {release: 'release'}],
  ['hit', 'trigger-ad', {attack: 0.005, decay: 0.25}, {gate: 'gate'}, {trigger: ['attack', 'decay']}],
  ['sine', 'sine', {ratio: 1, detune: -4}, {pitch: 'pitch'}, {generator: true}],
  ['saw', 'saw', {ratio: 2, detune: 5}, {pitch: 'pitch'}, {generator: true}],
  ['tri', 'triangle', {ratio: 0.5, detune: 12}, {pitch: 'pitch'}, {generator: true}],
  ['pulse', 'pulse', {ratio: 1.5, detune: -9, width: 0.35}, {pitch: 'pitch'}, {generator: true}],
  ['pm', 'pm-sine', {ratio: 3, detune: 2, index: 1.4}, {pitch: 'pitch', modulator: 'sine'}, {generator: true}],
  ['noise', 'noise', {seed: 7}, {}, {generator: true}],
  ['ring', 'ring', {}, {left: 'saw', right: 'tri'}],
  ['m1', 'mix', {}, {left: 'pulse', right: 'pm'}],
  ['m2', 'mix', {}, {left: 'm1', right: 'ring'}],
  ['amp', 'amplitude', {level: 0.3}, {input: 'noise'}],
  ['m3', 'mix', {}, {left: 'm2', right: 'amp'}],
  ['lowp', 'one-pole-low', {cutoff: 5000}, {input: 'm3'}],
  ['highp', 'one-pole-high', {cutoff: 90}, {input: 'lowp'}],
  ['svl', 'svf-low', {cutoff: 1800, q: 0.9}, {input: 'highp'}],
  ['svh', 'svf-high', {cutoff: 120, q: 0.7}, {input: 'svl'}],
  ['svb', 'svf-band', {cutoff: 900, q: 2.5}, {input: 'sine'}],
  ['m4', 'mix', {}, {left: 'svh', right: 'svb'}],
  ['trk', 'svf-tracked', {ratio: 1, octaves: 2, q: 1.1}, {input: 'm4', pitch: 'pitch'}],
  ['vca', 'multiply', {}, {input: 'trk', level: 'env'}],
  ['vca2', 'multiply', {}, {input: 'vca', level: 'vel'}],
  ['clip', 'soft-clip', {drive: 1.8}, {input: 'vca2'}],
  ['gain', 'gain', {decibels: -4.5}, {input: 'clip'}],
];
const MONO_MOD = {
  sine: {detune: [['lfo', 20, 0]], ratio: [['hit', 0.01, 0]]}, saw: {detune: [['env', -15, 3]]}, tri: {detune: [['lfo', 8, 0]]},
  pulse: {detune: [['lfo', 10, 0]], width: [['lfo', 0.2, 0]]}, pm: {detune: [['env', 6, 0]], index: [['hit', 2, 0]]},
  amp: {level: [['lfo', 0.1, 0]]}, lowp: {cutoff: [['env', 3000, 0]]}, highp: {cutoff: [['lfo', 40, 0]]},
  svl: {cutoff: [['env', 2500, 0], ['lfo', 300, 0]], q: [['lfo', 0.3, 0]]}, svh: {cutoff: [['hit', 400, 0]]},
  svb: {cutoff: [['lfo', 500, 0]], q: [['env', 1, 0]]}, trk: {octaves: [['env', 1.5, 0]], q: [['lfo', 0.2, 0]], ratio: [['lfo', 0.05, 0]]},
  clip: {drive: [['lfo', 0.5, 0]]}, gain: {decibels: [['lfo', 3, -1]]},
};

// Stereo routing and processors.
const STEREO = [
  ['pitch', 'pitch'], ['gate', 'gate'], ['vel', 'velocity'],
  ['lfo', 'lfo', {rate: 3.25}], ['env', 'adsr', {attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.15}, {gate: 'gate'}, {release: 'release'}],
  ['a', 'saw', {ratio: 1, detune: 3}, {pitch: 'pitch'}, {generator: true}],
  ['b', 'pulse', {ratio: 1, detune: -3, width: 0.5}, {pitch: 'pitch'}, {generator: true}],
  ['va', 'multiply', {}, {input: 'a', level: 'env'}], ['vb', 'multiply', {}, {input: 'b', level: 'env'}],
  ['pan', 'pan', {pan: -0.4}, {input: 'va'}, {channels: 2}],
  ['join', 'join', {}, {left: 'va', right: 'vb'}, {channels: 2}],
  ['smix', 'stereo-mix', {}, {left: 'pan', right: 'join'}, {channels: 2}],
  ['sgain', 'stereo-gain', {decibels: -2}, {input: 'smix'}, {channels: 2}],
  ['bal', 'balance', {balance: 0.2}, {input: 'sgain'}, {channels: 2}],
  ['wid', 'width', {width: 1.4}, {input: 'bal'}, {channels: 2}],
  ['slp', 'stereo-svf-low', {cutoff: 2200, q: 1.3}, {input: 'wid'}, {channels: 2}],
  ['left', 'left', {}, {input: 'slp'}], ['right', 'right', {}, {input: 'slp'}],
  ['mono', 'to-mono', {}, {input: 'slp'}],
  ['re', 'join', {}, {left: 'left', right: 'mono'}, {channels: 2}],
  ['re2', 'join', {}, {left: 'mono', right: 'right'}, {channels: 2}],
  ['sum', 'stereo-mix', {}, {left: 're', right: 're2'}, {channels: 2}],
  ['out', 'pass', {}, {input: 'sum'}, {channels: 2}],
];
const STEREO_MOD = {
  a: {detune: [['lfo', 5, 0]]}, pan: {pan: [['lfo', 0.5, 0]]}, sgain: {decibels: [['env', 4, -4]]},
  bal: {balance: [['lfo', 0.3, 0]]}, wid: {width: [['lfo', 0.4, 0]]}, slp: {cutoff: [['env', 3000, 0]], q: [['lfo', 0.4, 0]]},
};

// Signed zero: cutoffs that alternate between +0 and -0 (base -0, offset -0, depth 0 times a signed LFO).
const ZERO = [
  ['pitch', 'pitch'], ['gate', 'gate'], ['lfo', 'lfo', {rate: 50}],
  ['saw', 'saw', {ratio: 1, detune: 0}, {pitch: 'pitch'}, {generator: true}],
  ['op', 'one-pole-high', {cutoff: -0}, {input: 'saw'}],
  ['sv', 'svf-high', {cutoff: -0, q: 1}, {input: 'op'}],
];
const ZERO_MOD = {op: {cutoff: [['lfo', 0, -0]]}, sv: {cutoff: [['lfo', 0, -0]]}};

export function coverage() {
  return [
    build('mono-fixed', MONO, 'gain', 1), build('mono-modulated', MONO, 'gain', 1, MONO_MOD),
    build('stereo-fixed', STEREO, 'out', 2), build('stereo-modulated', STEREO, 'out', 2, STEREO_MOD),
    build('signed-zero', ZERO, 'sv', 1, ZERO_MOD),
  ];
}

export const programs = () => [lead(), dense(), ...coverage()];
