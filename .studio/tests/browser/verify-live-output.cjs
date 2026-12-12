// SPDX-License-Identifier: GPL-3.0-or-later
// Live Keyboard output cost and delay (#80), in headless Chromium on the page modules alone (no Mia server):
//   node verify-live-output.cjs [MIA_UI_DIR]
// It serves MIA_UI_DIR (default: this checkout's mia-ui) and the synthetic programs (live-graph-programs.mjs) on
// loopback and checks, through the Keyboard's own code paths:
//   * graph synthesis cost: 16 voices of `lead` (12 nodes) and `dense` (32 nodes) as live graph voices (one
//     AudioWorklet node per note, live-instrument.js graphSound) rendered offline for 4 s at 48 kHz, in µs per 128-frame
//     render quantum and as a share of the quantum's real-time budget (median of 3);
//   * added delay of the Keyboard output stage: an impulse note through renderPreview (keyboard-audition.js, the same
//     output stage as the live audition) appears at its scheduled frame, not later;
//   * no clipping: 16 voices of `dense` at full velocity and full gain, and an input 40 times beyond full scale, stay
//     within the ceiling of 0.5.
// Pass an older mia-ui directory (for example a `git worktree` of main) to measure its baseline: the cost and delay
// are reported and the thresholds are checked only for this checkout. The compiled live graph DSP (#92) is served as
// /live-graph.wasm from MIA_LIVE_GRAPH_WASM (default: this checkout's cargo build, see live-graph-wasm.mjs), and the
// page is served with the Mia server's Content-Security-Policy, so WebAssembly runs under the same policy.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const here = __dirname;
const uiDir = path.resolve(process.argv[2] || path.join(here, '../../mia-ui'));
const baseline = Boolean(process.argv[2]);
const TARGET = {dense: 0.70, lead: 0.22, delay_frames: 128, ceiling: 0.5};
const types = {'.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.wasm': 'application/wasm'};
const wasm = path.resolve(process.env.MIA_LIVE_GRAPH_WASM || path.join(here, '../../engine/target/wasm32-unknown-unknown/release/mia_core.wasm'));
// The Mia server's policy (tools/mia_http.py CSP).
const CSP = fs.readFileSync(path.join(here, '../../tools/mia_http.py'), 'utf8').match(/^CSP = "([^"]+)"/m)[1];
const results = [], measurements = {ui: uiDir};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok && !baseline) throw new Error(`${name} failed ${detail}`);
};

function serve() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const file = url.pathname === '/' ? null : url.pathname === '/live-graph.wasm' ? wasm : url.pathname.startsWith('/test/') ? path.join(here, path.basename(url.pathname)) : path.join(uiDir, path.basename(url.pathname));
    if (!file) { res.writeHead(200, {'content-type': 'text/html', 'content-security-policy': CSP}); res.end('<!doctype html><title>live output</title>'); return; }
    fs.readFile(file, (error, data) => {
      if (error) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, {'content-type': types[path.extname(file)] || 'application/octet-stream', 'content-security-policy': CSP}); res.end(data);
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function main() {
  const server = await serve();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);

    // Graph synthesis cost through the live voices.
    measurements.cost = await page.evaluate(async () => {
      const {graphSound} = await import('/live-instrument.js');
      const {lead, dense} = await import('/test/live-graph-programs.mjs');
      const rate = 48000, seconds = 4, voices = 16, out = {};
      for (const program of [lead(), dense()]) {
        const runs = [];
        for (let r = 0; r < 3; r++) {
          const sound = graphSound(program);
          const ctx = new OfflineAudioContext({numberOfChannels: 2, length: rate * seconds, sampleRate: rate});
          await sound.attach(ctx);
          for (let i = 0; i < voices; i++) sound.voice(ctx, ctx.destination, {key: 45 + i * 2, velocity: 100}, 0);
          const started = performance.now();
          await ctx.startRendering();
          runs.push(performance.now() - started);
        }
        runs.sort((a, b) => a - b);
        const quanta = rate * seconds / 128, us = runs[1] * 1000 / quanta;
        out[program.key] = {nodes: program.nodes.length, voices, us_per_quantum: Math.round(us), quantum_share: Number((us / (128 / rate * 1e6)).toFixed(3)), runs_ms: runs.map(Math.round)};
      }
      return out;
    });
    check(`16 voices of the 32-node graph use at most ${TARGET.dense * 100} % of a quantum`, measurements.cost.dense.quantum_share <= TARGET.dense, JSON.stringify(measurements.cost.dense));
    check(`16 voices of the 12-node graph use at most ${TARGET.lead * 100} % of a quantum`, measurements.cost.lead.quantum_share <= TARGET.lead, JSON.stringify(measurements.cost.lead));

    // The worklet plays exactly what the interpreter computes: each synthetic program's notes, one voice at a time
    // through the live path (gate, release, tail, fade, end), against createVoice stepped with the worklet's voice
    // life in the page, as 32-bit samples. The rate is a power of two so scheduled times fall on exact frames.
    measurements.worklet = await page.evaluate(async () => {
      const {graphSound, liveGraphDsp} = await import('/live-instrument.js');
      const {createVoice, lifeOf, liveEngine} = await import('/live-graph-dsp.js');
      const engine = liveGraphDsp ? liveEngine((await liveGraphDsp()).module) : undefined;
      const {programs} = await import('/test/live-graph-programs.mjs');
      const rate = 32768, notes = [{key: 50, velocity: 100, on: 1000, off: 9000}, {key: 67, velocity: 41, on: 333, off: 340}, {key: 79, velocity: 127, on: 4097, off: 30000}];
      const rows = [];
      for (const program of programs()) {
        const sound = graphSound(program);
        for (const note of notes) {
          const length = note.off + Math.ceil((sound.release + 0.1) * rate);
          const ctx = new OfflineAudioContext({numberOfChannels: 2, length, sampleRate: rate});
          await sound.attach(ctx);
          const voice = sound.voice(ctx, ctx.destination, {key: note.key, velocity: note.velocity}, note.on / rate);
          voice.release(note.off / rate);
          const rendered = await ctx.startRendering();
          const live = [rendered.getChannelData(0), rendered.getChannelData(1)];
          // The worklet's voice life, stepped directly.
          const expected = [new Float32Array(length), new Float32Array(length)];
          const step = createVoice(program, {values: sound.values, hz: 440 * 2 ** ((note.key - 69) / 12), sampleRate: rate, engine});
          const offFrame = note.off - note.on, life = lifeOf(program, sound.values, {offFrame, sampleRate: rate});
          const velocity = (note.velocity / 127) ** program.binding.velocity_curve;
          for (let f = 0; note.on + f < length && f - life.end < life.fade; f++) {
            const past = f - life.end, damp = f >= offFrame && past >= 0 ? 1 - (past + 1) / life.fade : 1;
            const out = step.step(f < offFrame ? velocity : -1);
            expected[0][note.on + f] = out[0] * damp;
            expected[1][note.on + f] = (program.channels === 2 ? out[1] : out[0]) * damp;
          }
          step.free?.();
          let differ = 0, first = -1;
          for (let c = 0; c < 2; c++) for (let i = 0; i < length; i++)
            if (!Object.is(live[c][i], expected[c][i]) && !(live[c][i] === 0 && expected[c][i] === 0)) { differ++; if (first < 0) first = i; }
          rows.push({program: program.key, key: note.key, frames: length, differ, first});
        }
      }
      return rows;
    });
    const unequal = measurements.worklet.filter(row => row.differ);
    check('the worklet outputs exactly the interpreter\'s samples through each voice life', measurements.worklet.length === 21 && !unequal.length, JSON.stringify(unequal));

    // Delay and ceiling of the Keyboard output stage.
    measurements.output = await page.evaluate(async () => {
      const {renderPreview} = await import('/keyboard-audition.js');
      const {graphSound} = await import('/live-instrument.js');
      const {dense} = await import('/test/live-graph-programs.mjs');
      const rate = 48000;
      // A sound whose note is one buffer of samples at the note's onset (an impulse, or a constant overload).
      const bufferSound = (samples, name) => ({
        identity: {kind: 'test', key: name, id: name, name}, capabilities: {voices: 16}, release: 0, ready: true, natural: () => Infinity,
        voice(ctx, destination, note, when) {
          const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
          buffer.copyToChannel(samples, 0);
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(destination);
          source.start(when);
          const voice = {ending: null, ends: when + samples.length / ctx.sampleRate, release() { return voice.ends; }, cut() { return voice.ends; },
            stopAt(at) { voice.ending = at; return at; }, disconnect() { source.disconnect(); }};
          return voice;
        },
      });
      const impulse = new Float32Array(64); impulse[0] = 1;
      const onset = 0.1, at = Math.round(onset * rate);
      const pulse = await renderPreview([{key: 60, velocity: 127, onset, end: onset + 0.01}], {sound: bufferSound(impulse, 'impulse'), sampleRate: rate, gain: 1});
      const data = pulse.channels[0];
      let first = -1, peakAt = -1, peak = 0;
      for (let i = 0; i < data.length; i++) { const a = Math.abs(data[i]); if (first < 0 && a > 1e-6) first = i; if (a > peak) { peak = a; peakAt = i; } }
      const overload = await renderPreview([{key: 60, velocity: 127, onset: 0, end: 0.5}], {sound: bufferSound(new Float32Array(rate / 2).fill(40), 'overload'), sampleRate: rate, gain: 1});
      const chord = Array.from({length: 16}, (_, i) => ({key: 40 + i * 3, velocity: 127, onset: 0, end: 1.5}));
      const loud = await renderPreview(chord, {sound: graphSound(dense()), sampleRate: rate, gain: 1});
      return {impulse: {scheduled_frame: at, first_frame: first, peak_frame: peakAt, delay_frames: peakAt - at, delay_ms: (peakAt - at) / rate * 1000, level: peak},
        overload_peak: overload.peak, sixteen_voice_peak: loud.peak};
    });
    const {impulse} = measurements.output;
    check('the impulse leaves the output stage within one quantum of its onset', impulse.first_frame >= impulse.scheduled_frame && impulse.delay_frames >= 0 && impulse.delay_frames < TARGET.delay_frames, JSON.stringify(impulse));
    check('an impulse below the ceiling passes unchanged in level', Math.abs(impulse.level - 0.35) < 1e-3, impulse.level);
    check('an input 40 times beyond full scale stays within the ceiling', measurements.output.overload_peak > 0.45 && measurements.output.overload_peak <= TARGET.ceiling, measurements.output.overload_peak);
    check('sixteen voices at full velocity and gain stay within the ceiling', measurements.output.sixteen_voice_peak > 0.01 && measurements.output.sixteen_voice_peak <= TARGET.ceiling, measurements.output.sixteen_voice_peak);
    check('no page errors', errors.length === 0, errors.join('; '));
  } finally {
    await browser.close();
    server.close();
  }
}

main().then(() => {
  console.log(JSON.stringify({baseline, results, measurements}, null, 1));
  process.exit(baseline || results.every(r => r.ok) ? 0 : 1);
}, error => {
  console.log(JSON.stringify({baseline, results, measurements, error: error.message}, null, 1));
  process.exit(1);
});
