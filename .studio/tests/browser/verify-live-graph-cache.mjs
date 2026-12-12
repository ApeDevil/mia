// SPDX-License-Identifier: GPL-3.0-or-later
// The compiled live graph DSP (#92) against the JavaScript interpreter it replaces (#80), and its own determinism.
//   node verify-live-graph-cache.mjs [REFERENCE_INTERPRETER]
// Renders the synthetic programs (live-graph-programs.mjs: lead, dense and every operation with its parameters fixed
// and modulated) note by note at 48 and 44.1 kHz through each voice's life (held, released, tail, fade), sample by
// sample (step) and in blocks of uneven sizes (render), through the WASM module (live-graph-wasm.mjs), and checks
//   * that both paths give the same samples, bit for bit, and that the SHA-256 of every case's 64-bit output equals the
//     pinned digest (recorded with this module; the native `cargo test` build computes the same arithmetic);
//   * with REFERENCE_INTERPRETER (the JavaScript interpreter before #92, for example
//     `git show b19d256:.studio/mia-ui/live-graph-dsp.js > /tmp/ref.js`), that every case stays within DEVIATION of it
//     (the polynomial transcendentals against the platform's libm), and reports both implementations' cost in ns per
//     voice-sample on lead and dense (16 voices, 128-frame blocks, median of 5).
// `--record` prints the digests instead.
import crypto from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import * as current from '../../mia-ui/live-graph-dsp.js';
import {programs, lead, dense} from './live-graph-programs.mjs';
import {nodeEngine, wasmPath} from './live-graph-wasm.mjs';

const args = process.argv.slice(2);
const record = args.includes('--record');
const referencePath = args.find(a => !a.startsWith('--'));
const reference = referencePath ? await import(pathToFileURL(path.resolve(referencePath)).href) : null;
const engine = nodeEngine();
// The largest error allowed against the reference interpreter, in dB relative to the signal (measured: about −297).
const DEVIATION = -200;

// Recorded with this module (`node verify-live-graph-cache.mjs --record`).
const PINNED = {
  'lead@48000': '04b34d86d7f60bdffbf667219f6cb564b4027c83bfd47762e2911d5416f0a51a',
  'lead@44100': '3e1f5684b571b47dda1f0fb7e15e669df6e8fb959df3be1e0b2c14d5b04646a5',
  'dense@48000': '122577b561302d92169049686c956aafb14876347b9f56a0ceb9075e5d822da8',
  'dense@44100': '9302925bddb76c9a304ed0b332dc6c212a5bd13df3af2dae15972371582123be',
  'mono-fixed@48000': '6dd089a76472c2c0b57180d79271e6de8d4384065c591b154092c2a2783853b3',
  'mono-fixed@44100': '4f07d93648724fff695d8ce1c4df39b30aaf82411eea2b4e3085d398d5f29e2d',
  'mono-modulated@48000': '7168332b8ca9235b2e70f7f3bd942361cf99faa6cf458efa31daf9e5555f1c6f',
  'mono-modulated@44100': 'adace98a7f1384f9aed2362ca01d800fba98ba131112e28c0ae8a56bc74c5287',
  'stereo-fixed@48000': '536b170f313c42bdc540653e94d664317142925dac69920c8c47c76195e07980',
  'stereo-fixed@44100': 'a0e4400c5374859161cb1504609de50863f89e9571f434d6bcdb365d39ce7568',
  'stereo-modulated@48000': 'd394287feb001141885fa4bb169a172fbf1f1f1b59c669e4792164b98b584861',
  'stereo-modulated@44100': '7afff7a33083e42a623889a637a8f108ae02bc5b8fe0fb8521bd2b013884bb3e',
  'signed-zero@48000': 'f0a5a9c69c387f6d76ecab7c3c9b0a58773735e9bece4f9c0424fd3c97eda805',
  'signed-zero@44100': '30c947105490862fffedd11658ebdb6181c75a557276a401dc2201964f39d10f',
};

const NOTES = [{key: 48, velocity: 100, onset: 0, off: 0.9}, {key: 61, velocity: 64, onset: 0.13, off: 0.35},
  {key: 72, velocity: 127, onset: 0.4, off: 1.4}, {key: 93, velocity: 30, onset: 0.71, off: 0.72}];
const SECONDS = 2;

// Blocks of uneven sizes, so onsets and releases fall anywhere in a block.
const BLOCKS = [128, 37, 1, 90, 128, 5, 64];

// Each note's voice through its life, voice after voice; returns the samples as [left, right] pairs in order.
// `blocks` renders through render(gv, n) in BLOCKS, otherwise sample by sample through step(gv).
function render(dsp, program, rate, blocks = false) {
  const values = dsp.valuesOf(program), samples = [];
  for (const note of NOTES) {
    const off = Math.round((note.off - note.onset) * rate);
    const voice = dsp.createVoice(program, {values, hz: 440 * 2 ** ((note.key - 69) / 12), sampleRate: rate, engine});
    const life = dsp.lifeOf(program, values, {offFrame: off, sampleRate: rate});
    const velocity = (note.velocity / 127) ** program.binding.velocity_curve;
    const frames = Math.min(life.end + life.fade, Math.round((SECONDS - note.onset) * rate));
    if (!blocks) { for (let f = 0; f < frames; f++) { const out = voice.step(f < off ? velocity : -1); samples.push(out[0], out[1]); } voice.free?.(); continue; }
    const gv = new Float64Array(128);
    for (let f = 0, b = 0; f < frames; b++) {
      const n = Math.min(BLOCKS[b % BLOCKS.length], frames - f);
      for (let j = 0; j < n; j++) gv[j] = f + j < off ? velocity : -1;
      voice.render(gv, n);
      for (let j = 0; j < n; j++) samples.push(voice.left[j], voice.right[j]);
      f += n;
    }
    voice.free?.();
  }
  return Float64Array.from(samples);
}

const digest = data => crypto.createHash('sha256').update(new Uint8Array(data.buffer)).digest('hex');
function firstDifference(a, b) {
  if (a.length !== b.length) return {index: Math.min(a.length, b.length), reason: `length ${a.length} vs ${b.length}`};
  const x = new BigUint64Array(a.buffer), y = new BigUint64Array(b.buffer);
  let count = 0, first = null;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) { count++; first ??= {index: i, current: a[i], reference: b[i]}; }
  return count ? {count, ...first} : null;
}

function deviation(a, b) {
  if (a.length !== b.length) return {db: Infinity, reason: `length ${a.length} vs ${b.length}`};
  let err = 0, sig = 0, peak = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; err += d * d; sig += b[i] * b[i]; peak = Math.max(peak, Math.abs(d)); }
  return {db: err ? Number((10 * Math.log10(err / sig)).toFixed(1)) : -Infinity, peak: Number(peak.toExponential(2))};
}

const results = [], digests = {};
let failed = 0;
for (const program of programs()) for (const rate of [48000, 44100]) {
  const name = `${program.key}@${rate}`;
  const stepped = render(current, program, rate), blocks = render(current, program, rate, true);
  const row = {name, nodes: program.nodes.length, samples: stepped.length / 2, digest: digest(stepped)};
  digests[name] = row.digest;
  if (record) continue;
  row.blocks_identical = !firstDifference(blocks, stepped);
  row.pinned = PINNED[name] === row.digest;
  if (reference) {
    row.reference = deviation(stepped, render(reference, program, rate));
    row.within = row.reference.db <= DEVIATION;
  }
  if (!row.pinned || !row.blocks_identical || row.within === false) failed++;
  results.push(row);
}
if (record) { console.log(JSON.stringify(digests, null, 1)); process.exit(0); }

// Cost: 16 voices of a held chord for 4 s, rendered in 128-frame blocks as the AudioWorklet does.
function cost(dsp, program, rate = 48000, voices = 16, seconds = 4) {
  const values = dsp.valuesOf(program);
  const runs = [];
  for (let r = 0; r < 5; r++) {
    const all = Array.from({length: voices}, (_, i) => dsp.createVoice(program, {values, hz: 110 * 2 ** (i / 7), sampleRate: rate, engine}));
    const frames = seconds * rate, block = new Float32Array(256);
    const started = process.hrtime.bigint();
    const gv = new Float64Array(128).fill(0.8);
    // A block interpreter (#80) renders 128 frames per call; an earlier one is stepped sample by sample.
    if (all[0].render) for (let at = 0; at < frames; at += 128) for (const voice of all) { voice.render(gv, 128); for (let i = 0; i < 128; i++) { block[i] += voice.left[i]; block[128 + i] += voice.right[i]; } }
    else for (let at = 0; at < frames; at += 128) for (const voice of all) for (let i = 0; i < 128; i++) { const out = voice.step(0.8); block[i] += out[0]; block[128 + i] += out[1]; }
    runs.push(Number(process.hrtime.bigint() - started) / (frames * voices));
    for (const voice of all) voice.free?.();
  }
  runs.sort((a, b) => a - b);
  const ns = runs[2];
  return {ns_per_voice_sample: Number(ns.toFixed(1)), quantum_share_16_voices: Number((ns * voices * 128 / (128 / rate * 1e9)).toFixed(3))};
}
const timing = Object.fromEntries([lead(), dense()].map(p => [p.key, {current: cost(current, p), ...(reference ? {reference: cost(reference, p)} : {})}]));

console.log(JSON.stringify({checked: results.length, failed, wasm: wasmPath, reference: referencePath ?? null, deviation_limit_db: DEVIATION, results, timing}, null, 1));
process.exit(failed ? 1 : 0);
