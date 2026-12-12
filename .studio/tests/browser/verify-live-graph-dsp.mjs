// SPDX-License-Identifier: GPL-3.0-or-later
// Live graph interpreter fidelity (#59, #92): the compiled DSP that the page runs (live-graph.wasm through
// mia-ui/live-graph-dsp.js; MIA_LIVE_GRAPH_WASM names the module, see live-graph-wasm.mjs) against the offline
// realization through Faust of the same programs and notes (live_graph_references.py writes them).
//   node verify-live-graph-dsp.mjs REFERENCE_DIR
// For every case each note is one voice with the offline voice life (gate, release horizon, tail, 5 ms fade) and
// the voices are summed, as the offline engine sums its slots. Reported per case and channel: the error's peak and
// its level relative to the signal (dB), and the correlation. The declared tolerance is the 32-bit arithmetic of
// the offline engine: error at least 60 dB below the signal, correlation above 0.9999.
import fs from 'node:fs';
import path from 'node:path';
import {createVoice, lifeOf, valuesOf, keysOf, releaseOf} from '../../mia-ui/live-graph-dsp.js';
import {nodeEngine, wasmPath} from './live-graph-wasm.mjs';

const dir = process.argv[2];
if (!dir) { console.error('usage: node verify-live-graph-dsp.mjs REFERENCE_DIR'); process.exit(2); }
const TOLERANCE = {db: -60, correlation: 0.9999};
const cases = JSON.parse(fs.readFileSync(path.join(dir, 'cases.json'), 'utf8'));
const results = [];
const engine = nodeEngine();
let failed = 0;

function render({program, rate, frames, notes}) {
  const left = new Float64Array(frames), right = new Float64Array(frames);
  const values = valuesOf(program);
  for (const note of notes) {
    const on = Math.round(note.onset * rate), off = Math.round(note.off * rate) - on;
    const velocity = (note.velocity / 127) ** program.binding.velocity_curve;
    const voice = createVoice(program, {values, hz: 440 * 2 ** ((note.key - 69) / 12), sampleRate: rate, engine});
    const life = lifeOf(program, values, {offFrame: off, sampleRate: rate});
    for (let f = 0; on + f < frames && f < life.end + life.fade; f++) {
      const gv = f < off ? velocity : -1;
      const damp = f < life.end ? 1 : 1 - (f - life.end + 1) / life.fade;
      const out = voice.step(gv);
      left[on + f] += out[0] * damp; right[on + f] += out[1] * damp;
    }
    voice.free();
  }
  return [left, right];
}

function compare(live, offline) {
  let err = 0, sig = 0, peak = 0, xy = 0, xx = 0, yy = 0;
  for (let i = 0; i < live.length; i++) {
    const d = live[i] - offline[i];
    err += d * d; sig += offline[i] * offline[i]; peak = Math.max(peak, Math.abs(d));
    xy += live[i] * offline[i]; xx += live[i] * live[i]; yy += offline[i] * offline[i];
  }
  return {db: 10 * Math.log10(err / sig), peak_error: peak, correlation: xy / Math.sqrt(xx * yy), rms: Math.sqrt(sig / live.length)};
}

for (const name of cases) {
  const spec = JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8'));
  const offline = ['left', 'right'].map(side => new Float32Array(fs.readFileSync(path.join(dir, `${name}.${side}.f32`)).buffer.slice(0)));
  const started = performance.now();
  const live = render(spec);
  const ms = performance.now() - started;
  const channels = [0, 1].map(c => compare(live[c], offline[c]));
  const ok = channels.every(c => c.db <= TOLERANCE.db && c.correlation >= TOLERANCE.correlation);
  if (!ok) failed++;
  const values = valuesOf(spec.program);
  results.push({name, ok, nodes: spec.program.nodes.length, keys: keysOf(spec.program, values), release: releaseOf(spec.program, values),
    render_ms: Math.round(ms), realtime_factor: Number(((spec.frames / spec.rate) * 1000 / ms * spec.notes.length).toFixed(1)),
    channels: channels.map(c => ({db: Number(c.db.toFixed(1)), peak_error: Number(c.peak_error.toExponential(2)), correlation: Number(c.correlation.toFixed(7)), rms: Number(c.rms.toFixed(4))}))});
}
console.log(JSON.stringify({tolerance: TOLERANCE, wasm: wasmPath, results}, null, 1));
process.exit(failed ? 1 : 0);
