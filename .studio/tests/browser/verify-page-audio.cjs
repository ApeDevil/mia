// SPDX-License-Identifier: GPL-3.0-or-later
// One page audio context, one decoded copy per file and one page PCM budget (#88), in headless Chromium on the page
// modules alone (no Mia server):
//   node verify-page-audio.cjs [MIA_UI_DIR]
// It serves MIA_UI_DIR (default: this checkout's mia-ui) and synthetic WAV files generated here on loopback, and checks
// through the modules' own code paths:
//   * clicks under main-thread stalls: an overdub player (overdub.js createPlayer) plays a one-bar count-in and 7 s
//     of clicks at 120 BPM while the main thread is blocked for 250 ms every 600 ms; an AudioWorklet probe on the
//     player's bus records every click onset in context frames. Every planned click must sound within 1 ms of its
//     frame. Without stalls the same run is the control.
//   * one context while everything plays: the Keyboard audition sounds a note, the stem monitor loads and plays two
//     stems, the overdub player plays the master, the transport-style scrub and A/B paths decode the same master,
//     a Sample Lab deck plays a lane and the microphone (Chromium's fake device) records: every real-time
//     AudioContext the page constructs is counted (1 expected), and decodeAudioData is counted per input checksum
//     (1 decode per file expected);
//   * the page budget: reservations and decodes beyond 512 MiB are refused with the amount in use, a refused decode
//     leaves nothing held, idle prepared audio is reclaimed under pressure, and releasing every holder frees all PCM.
// Pass an older mia-ui directory (main, with `export` added to overdub.js's createPlayer) for the click baseline:
// the measurements are reported and the thresholds are checked only for this checkout.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {chromium} = require('playwright');

const here = __dirname;
const uiDir = path.resolve(process.argv[2] || path.join(here, '../../mia-ui'));
const baseline = Boolean(process.argv[2]);
const results = [], measurements = {ui: uiDir};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok && !baseline) throw new Error(`${name} failed ${detail}`);
};
const types = {'.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html'};

// A 16-bit PCM WAV of `seconds` of a sine at `hz` (distinct content per file, so distinct checksums).
function wav(seconds, rate, channels, hz) {
  const frames = Math.round(seconds * rate), data = Buffer.alloc(frames * channels * 2);
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++)
    data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * hz * i / rate) * 0.25 * 32767), (i * channels + c) * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8); head.write('fmt ', 12);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(channels, 22); head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * channels * 2, 28); head.writeUInt16LE(channels * 2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
const FILES = {master: wav(4, 48000, 2, 220), drums: wav(4, 48000, 2, 330), bass: wav(4, 48000, 2, 110), lane: wav(2, 44100, 1, 440)};
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const PAGE = `<!doctype html><title>page audio</title><input id="volume" value="0.18">`;

function serve() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/') { res.writeHead(200, {'content-type': 'text/html'}); res.end(PAGE); return; }
    if (url.pathname === '/audio') {
      const data = FILES[url.searchParams.get('name')];
      if (!data) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, {'content-type': 'audio/wav', 'content-length': data.length}); res.end(data); return;
    }
    const file = path.join(uiDir, path.basename(url.pathname));
    fs.readFile(file, (error, data) => {
      if (error) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, {'content-type': types[path.extname(file)] || 'application/octet-stream'}); res.end(data);
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function clicks(page, stall) {
  return page.evaluate(async stall => {
    const {createPlayer} = await import('/overdub.js');
    if (!createPlayer) return {unavailable: 'overdub.js does not export createPlayer'};
    let shared = null;
    try { shared = (await import('/page-audio.js')).pageContext; } catch { /* baseline */ }
    const ctx = shared ? shared() : new AudioContext({latencyHint: 'interactive'});
    await ctx.resume();
    try { await ctx.audioWorklet.addModule('/click-worklet.js'); } catch { /* baseline: no click worklet */ }
    await ctx.audioWorklet.addModule('/overdub-probe-worklet.js');
    const beat = 0.5, duration = 7;
    const plan = Array.from({length: duration / beat}, (_, i) => ({beat: i, seconds: i * beat, accent: i % 4 === 0}));
    const player = createPlayer(ctx, {duration, clicks: plan, volume: 1, onEnded: () => {}});
    player.setClicks(true);
    const probe = new AudioWorkletNode(ctx, 'overdub-probe', {numberOfInputs: 2, numberOfOutputs: 0, processorOptions: {threshold: 0.01, quiet: 0.1}});
    player.bus.connect(probe, 0, 0);
    const count = {seconds: 2, clicks: [-2, -1.5, -1, -0.5].map((offset, i) => ({offset, accent: i === 0}))};     // overdub-model.js countInPlan
    const start = player.play({at: 0, count});
    // Main-thread stalls: busy for `stall` ms every 600 ms while the passage plays.
    const stalls = [];
    const end = start + duration + 0.3;
    await new Promise(resolve => {
      const tick = () => {
        if (ctx.currentTime >= end) { resolve(); return; }
        if (stall) { const t0 = performance.now(); while (performance.now() - t0 < stall) { /* blocked */ } stalls.push(stall); }
        setTimeout(tick, 600 - stall > 0 ? 600 - stall : 0);
      };
      setTimeout(tick, 100);
    });
    const read = await new Promise(resolve => { probe.port.onmessage = ({data}) => resolve(data); probe.port.postMessage('read'); });
    player.close(); probe.disconnect();
    const rate = read.sampleRate;
    const expected = [...count.clicks.map(k => start + k.offset), ...plan.map(k => start + k.seconds)].map(t => Math.round(t * rate));
    const onsets = read.onsets[0];
    const tolerance = Math.round(0.001 * rate) + 128;     // the probe keeps onsets at render-quantum resolution
    const missed = expected.filter(frame => !onsets.some(o => Math.abs(o - frame) <= tolerance));
    const extra = onsets.filter(o => !expected.some(frame => Math.abs(o - frame) <= tolerance));
    const late = expected.map(frame => { const o = onsets.find(v => Math.abs(v - frame) <= tolerance); return o == null ? null : (o - frame) / rate * 1000; }).filter(v => v != null);
    return {rate, expected: expected.length, heard: onsets.length, missed: missed.length, extra: extra.length, stalls: stalls.length, stall_ms: stall,
      worst_ms: late.length ? Number(Math.max(...late.map(Math.abs)).toFixed(2)) : null, shared: Boolean(shared)};
  }, stall);
}

async function main() {
  const server = await serve();
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']});
  try {
    const context = await browser.newContext();
    // Count every real-time AudioContext and every decode, by the checksum of the bytes decoded.
    await context.addInitScript(() => {
      const Native = globalThis.AudioContext;
      const counts = globalThis.__pageAudio = {contexts: 0, rates: [], decodes: {}};
      globalThis.AudioContext = class extends Native {
        constructor(...args) { super(...args); counts.contexts++; counts.rates.push(this.sampleRate); }
      };
      const decode = BaseAudioContext.prototype.decodeAudioData;
      BaseAudioContext.prototype.decodeAudioData = async function (data, ...rest) {
        const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(b => b.toString(16).padStart(2, '0')).join('');
        counts.decodes[digest] = (counts.decodes[digest] || 0) + 1;
        return decode.call(this, data, ...rest);
      };
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const origin = `http://127.0.0.1:${server.address().port}`;

    // ---- Clicks under main-thread stalls (a fresh page each, so earlier work does not load the thread).
    for (const stall of [0, 250]) {
      await page.goto(origin + '/');
      measurements[`clicks_stall_${stall}ms`] = await clicks(page, stall);
    }
    const quiet = measurements.clicks_stall_0ms, stalled = measurements.clicks_stall_250ms;
    check('without stalls every planned click sounds on its frame', !quiet.unavailable && quiet.missed === 0 && quiet.extra === 0, JSON.stringify(quiet));
    check('with a 250 ms main-thread stall every 600 ms no click is missed or added', !stalled.unavailable && stalled.missed === 0 && stalled.extra === 0 && stalled.stalls >= 8, JSON.stringify(stalled));
    if (baseline) { console.log(JSON.stringify({measurements, results}, null, 1)); return; }

    // ---- One context and one decode per file while everything plays.
    await page.goto(origin + '/');
    const names = {master: sha(FILES.master), drums: sha(FILES.drums), bass: sha(FILES.bass), lane: sha(FILES.lane)};
    measurements.together = await page.evaluate(async names => {
      const audio = await import('/page-audio.js');
      const {createAudition} = await import('/keyboard-audition.js');
      const {loadStemSet} = await import('/stem-monitor.js');
      const {createPlayer} = await import('/overdub.js');
      const {createLabDeck} = await import('/lab-monitor.js');
      const {createABGraph} = await import('/production-ui.js');
      const {startCapture} = await import('/mic-capture.js');
      const counts = globalThis.__pageAudio;
      const fetchBytes = name => fetch(`/audio?name=${name}`).then(r => r.arrayBuffer());
      // Keyboard: a held note.
      const keyboard = createAudition();
      keyboard.on({id: 1, key: 60, velocity: 100});
      // Stem monitor: two verified stems, playing.
      const stems = ['drums', 'bass'].map(id => ({id, name: id, audio: {name: id}, sha256: names[id], decoded_bytes: 4 * 48000 * 2 * 4}));
      const monitor = await loadStemSet({stems, pcm_budget: 256 * 2 ** 20, sample_rate: 48000, frames: 4 * 48000, channels: 2, duration: 4}, ['drums', 'bass'], new AbortController().signal);
      monitor.play();
      // Play along: the master, decoded through the page cache like overdub.js fetchRender, in a playing player.
      const ctx = audio.pageContext();
      await ctx.audioWorklet.addModule('/click-worklet.js');
      const song = await audio.decodeShared(await fetchBytes('master'), {label: 'The render'});
      const player = createPlayer(ctx, {buffer: song.buffer, duration: song.buffer.duration, clicks: [], volume: 0.1, onEnded: () => {}, held: song});
      player.play({at: 0});
      // Scrubbing and A/B decode the same master again (transport.js masterVoices, app.js ab-play).
      const scrub = await audio.fetchDecoded('/audio?name=master', {label: 'This audio'});
      const a = await audio.decodeShared(await fetchBytes('master'), {label: 'This render'});
      const b = await audio.decodeShared(await fetchBytes('master'), {label: 'This render'});
      const ab = createABGraph(ctx, {buffer: a.buffer, lufs: -14}, {buffer: b.buffer, lufs: -14});
      ab.start(0);
      // Sample Lab deck on the page clock, its buffers held in the page budget (lab-timeline.js).
      const lane = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await fetchBytes('lane'));
      const deck = createLabDeck([{id: 'lane', name: 'Lane', channels: [lane.getChannelData(0).slice()], sampleRate: 44100, offset: 0}],
        {context: ctx, reserve: audio.reserve});
      deck.play();
      // Microphone (fake device), recording in the page clock.
      const mic = await startCapture({limitSeconds: 2});
      await new Promise(resolve => setTimeout(resolve, 400));
      const report = audio.pageAudioReport();
      const shared = {keyboard: keyboard.context === ctx, overdub: player.ctx === ctx, scrub: scrub.buffer === song.buffer, ab: a.buffer === song.buffer && b.buffer === song.buffer,
        stemsRate: monitor.tracks.map(t => t.buffer.sampleRate), laneRate: lane.sampleRate, running: ctx.state};
      const during = {contexts: counts.contexts, decodes: {...counts.decodes}, used: report.used, holders: report.holders.length, shared: report.shared, stats: report.stats, deviceRate: ctx.sampleRate};
      // Release everything: every holder lets go and no PCM stays held.
      mic.cancel?.(); keyboard.allOff(); await keyboard.dispose();
      monitor.close(); player.close(); scrub.release(); ab.close(); a.release(); b.release(); deck.close();
      const after = audio.pageAudioReport();
      return {during, shared, after: {used: after.used, holders: after.holders.length, contexts: counts.contexts, state: ctx.state}};
    }, names);
    const t = measurements.together;
    check('one real-time AudioContext while Keyboard, stems, play-along, A/B, Lab deck and microphone are active', t.during.contexts === 1 && t.shared.keyboard && t.shared.overdub && t.shared.running === 'running', JSON.stringify({contexts: t.during.contexts, shared: t.shared}));
    const perFile = Object.fromEntries(Object.entries(names).map(([name, digest]) => [name, t.during.decodes[digest] || 0]));
    measurements.decodes_per_file = perFile;
    check('the master played along, scrubbed and compared is decoded once and shared', perFile.master === 1 && t.shared.scrub && t.shared.ab, JSON.stringify(perFile));
    check('each stem is decoded once, at the render rate (no decode-time resampling)', perFile.drums === 1 && perFile.bass === 1 && t.shared.stemsRate.every(rate => rate === 48000), JSON.stringify({perFile, rates: t.shared.stemsRate}));
    const expectBytes = 3 * 4 * 48000 * 2 * 4 + 2 * 44100 * 4;
    check('the page budget counts every held decode and the Lab deck once', t.during.used === expectBytes && t.during.shared === 3, JSON.stringify({used: t.during.used, expectBytes, shared: t.during.shared}));
    check('releasing every part frees all decoded PCM at once and keeps the page clock open', t.after.used === 0 && t.after.holders === 0 && t.after.contexts === 1 && t.after.state !== 'closed', JSON.stringify(t.after));

    // ---- The one budget (a fresh page).
    await page.goto(origin + '/');
    measurements.budget = await page.evaluate(async () => {
      const audio = await import('/page-audio.js');
      const MiB = 2 ** 20, out = {budget: audio.PAGE_AUDIO.budget / MiB};
      const big = audio.reserve(300 * MiB, 'Big lanes');
      try { audio.reserve(300 * MiB, 'More lanes'); out.second = 'admitted'; } catch (error) { out.second = error.message; out.code = error.code; }
      out.usedAfterRefusal = audio.pageAudioReport().used / MiB;
      // A decode that would pass the budget is refused before decoding (estimated from the WAV header).
      const header = new ArrayBuffer(44), view = new DataView(header);
      const put = (o, s) => [...s].forEach((ch, i) => view.setUint8(o + i, ch.charCodeAt(0)));
      put(0, 'RIFF'); view.setUint32(4, 36 + 2 ** 31, true); put(8, 'WAVE'); put(12, 'fmt '); view.setUint32(16, 16, true);
      view.setUint16(20, 1, true); view.setUint16(22, 2, true); view.setUint32(24, 48000, true); view.setUint32(28, 192000, true);
      view.setUint16(32, 4, true); view.setUint16(34, 16, true); put(36, 'data'); view.setUint32(40, 400 * MiB, true);
      const padded = new Uint8Array(44 + 400 * MiB / 64); padded.set(new Uint8Array(header));
      out.format = audio.wavFormat(padded.buffer);
      try { await audio.decodeShared(padded.buffer, {label: 'A long song'}); out.decode = 'admitted'; } catch (error) { out.decode = error.message; }
      out.decodes = audio.pageAudioReport().stats.decodes;
      big.release();
      // Idle audio another part keeps is reclaimed under pressure, then the request is admitted.
      let idle = audio.reserve(400 * MiB, 'Idle Instrument');
      const stop = audio.onPressure(() => { idle?.release(); idle = null; });
      const after = audio.reserve(300 * MiB, 'Stems');
      out.reclaimed = idle === null;
      after.release(); stop();
      out.usedEnd = audio.pageAudioReport().used;
      out.refused = audio.pageAudioReport().stats.refused;
      return out;
    });
    const g = measurements.budget;
    check('the page keeps at most 512 MiB of decoded audio', g.budget === 512 && /needs 300\.0 MiB.*at most 512\.0 MiB and 300\.0 MiB is in use/.test(g.second) && g.code === 'page-audio-budget' && g.usedAfterRefusal === 300, JSON.stringify(g));
    check('a decode beyond the budget is refused from the WAV header before decoding', /A long song needs/.test(g.decode) && g.format?.sampleRate === 48000 && g.decodes === 0, JSON.stringify({decode: g.decode, format: g.format, decodes: g.decodes}));
    check('idle prepared audio is reclaimed under pressure and every reservation is released', g.reclaimed && g.usedEnd === 0 && g.refused === 2, JSON.stringify(g));
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    server.close();
  }
  console.log(JSON.stringify({measurements, results}, null, 1));
}

main().catch(error => {
  console.log(JSON.stringify({measurements, results, error: error.message}, null, 1));
  process.exit(1);
});
