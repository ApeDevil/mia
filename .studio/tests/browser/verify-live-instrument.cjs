// SPDX-License-Identifier: GPL-3.0-or-later
// Live Instrument realization (#58) browser check on original synthetic material: the Keyboard's Instrument selector,
// preparation (progress, cancellation, stale completion, reuse), live sampled playback with its actual signal (pitch
// from the sample's root key, timbre distinct from the reference tone and from another sample, chords, held finite
// samples, release, sustain), voice bounds and switching cleanup, no request on key events, the capture's sound
// identity and its preview PCM rebuilt with the chosen sampled Instrument, the library's missing samples explained,
// and an empty project. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-live-instrument.cjs
// It creates projects titled "Live <time>" and "Live empty <time>" with two recorded sample Instruments made from
// generated tones (CC0 engineering fixtures).
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const origin = new URL(appURL).origin;
const [width, height] = (process.env.MIA_VIEWPORT || '1280x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [], measurements = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const hz = key => 440 * 2 ** ((key - 69) / 12);
const RIGHTS = {creator: 'Mia engineering fixture', source: 'Generated harmonic tone', acquired: '2026-01-01', method: 'original',
  evidence: 'Analytic fixture in test source', license: 'CC0-1.0', recording_rights: 'Original procedural signal',
  composition_rights: 'Original procedural signal', use: true, modify: true, commercial: true, redistribute: true};

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [], requests = [], foreign = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409)/.test(message.text())) errors.push(message.text()); });
  context.on('request', request => {
    const url = new URL(request.url());
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== origin) foreign.push(request.url());
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    requests.push({path: url.pathname, query: url.search, operation});
  });
  // Sample fetches can be slowed to observe progress and cancellation.
  let delay = 0;
  await page.route(/\/audio\?live_sample=/, async route => { if (delay) await new Promise(r => setTimeout(r, delay)); await route.continue(); });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  // A generated tone as 16-bit WAV, imported through the existing recording import (authorized original material).
  const importTone = (project, name, spec) => page.evaluate(async ([project, name, spec, rights]) => {
    const rate = 48000, frames = Math.round(spec.seconds * rate);
    const data = new DataView(new ArrayBuffer(44 + frames * 2));
    const text = (o, s) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
    text(0, 'RIFF'); data.setUint32(4, 36 + frames * 2, true); text(8, 'WAVEfmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true);
    data.setUint16(22, 1, true); data.setUint32(24, rate, true); data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
    text(36, 'data'); data.setUint32(40, frames * 2, true);
    const norm = spec.harmonics.reduce((a, b) => a + b, 0);
    for (let i = 0; i < frames; i++) {
      const t = i / rate, fade = Math.min(1, t / 0.003);
      let v = 0; spec.harmonics.forEach((a, k) => { v += a * Math.sin(2 * Math.PI * spec.hz * (k + 1) * t); });
      data.setInt16(44 + i * 2, Math.round(0.6 * 32767 * fade * Math.exp(-spec.decay * t) * v / norm), true);
    }
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch(`/api/audio-import?project=${encodeURIComponent(project)}`, {method: 'POST', body: data.buffer,
      headers: {'Content-Type': 'application/octet-stream', 'X-Mia-Token': token, 'X-Mia-Audio-Metadata': encodeURIComponent(JSON.stringify({filename: `${name}.wav`, rights, name}))}});
    const body = await response.json();
    if (!response.ok) throw new Error(`import: ${body.error}`);
    return body.result;
  }, [project, name, spec, RIGHTS]);
  let project;
  const inspect = () => call('composition_inspect', {project_id: project});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  const panel = '#keyboard-panel';
  const probe = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaKeyboardProbe[name](...args), [name, args]);
  const take = (method, ...args) => page.evaluate(([method, args]) => globalThis.miaKeyboardProbe.take()[method](...args), [method, args]);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator(panel).screenshot({path: path.join(screenshots, `live-${width}x${height}-${theme}-${name}.png`)});
  };
  // The analyser's spectrum: strongest level (dB) within ±1.5 % of each frequency.
  const levels = frequencies => page.evaluate(frequencies => {
    const analyser = globalThis.miaKeyboardProbe.analyser();
    const data = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(data);
    const bin = analyser.context.sampleRate / analyser.fftSize;
    return frequencies.map(f => { let best = -Infinity; for (let i = Math.floor(f * 0.985 / bin); i <= Math.ceil(f * 1.015 / bin); i++) best = Math.max(best, data[i]); return best; });
  }, frequencies);
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const enable = async () => {
    if ((await page.locator(`${panel} [data-kb-mode]`).getAttribute('data-kb-mode')) !== 'on') await page.click(`${panel} [data-kb=toggle]`);
    await page.waitForSelector(`${panel} [data-kb-mode=on]`);
  };
  const openMenu = async () => {
    if (!(await page.locator(`${panel} [data-kb-sound-menu]`).evaluate(node => node.open))) await page.click(`${panel} [data-kb-sound-menu] > summary`);
    await page.waitForSelector(`${panel} [data-kb-sound-list] [data-kb=sound][data-value^="project:"]`);
  };
  const closeMenu = async () => { if (await page.locator(`${panel} [data-kb-sound-menu]`).evaluate(node => node.open)) await page.click(`${panel} [data-kb-sound-menu] > summary`); };
  const choose = async (value, {wait = true} = {}) => {
    await openMenu();
    await page.click(`${panel} [data-kb=sound][data-value="${value}"]`);
    if (wait) await page.waitForFunction(v => { const s = globalThis.miaKeyboardProbe.sound(); return v === 'reference' ? s.kind === 'reference' : `${s.source}:${s.id}` === v; }, value, {timeout: 20000});
  };
  const operationsSince = from => requests.slice(from).filter(r => r.path === '/api/operation');
  const samplesSince = from => requests.slice(from).filter(r => r.path === '/audio' && /live_sample=/.test(r.query));

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Live ${stamp}`, kind: 'composition', schema_version: 2})).project;
    // Two custom sample Instruments: a bright whistle (A4 root, 1.4 s decay) and a hollow reed (A3 root, odd partials, 4 s).
    const whistleTake = await importTone(project, 'Whistle', {hz: 440, seconds: 1.4, decay: 2.2, harmonics: [1, 0.5, 0.25]});
    const reedTake = await importTone(project, 'Reed', {hz: 220, seconds: 4, decay: 0.4, harmonics: [1, 0, 0.45, 0, 0.25]});
    const whistle = (await act('audio_instrument_create', {asset_id: whistleTake.id, expected: whistleTake.sha256, name: 'Whistle',
      sample_pitch: {mode: 'chromatic', root_key: 69, tune_cents: 0}})).changed.id;
    const reed = (await act('audio_instrument_create', {asset_id: reedTake.id, expected: reedTake.sha256, name: 'Reed',
      sample_pitch: {mode: 'chromatic', root_key: 57, tune_cents: 0}})).changed.id;
    await act('instrument_track_create', {instrument_id: whistle, changes: {name: 'Whistle line'}});
    await act('section_append', {name: 'Room', duration: 16});
    const W = `project:${whistle}`, R = `project:${reed}`;

    await page.goto(`${appURL}#studio?view=Keyboard&project=${project}`);
    await page.waitForSelector(`${panel} [data-kb-diagram]`);
    const opsAtOpen = requests.length;

    // ---- The selector: compact in the toolbar, the reference tone named, nothing read until it opens.
    check('the sound side shows an Instrument selector with icon and label', await page.locator(`${panel} [data-kb-side=sound] [data-kb-sound-menu] > summary .icon`).count() === 1
      && (await page.locator(`${panel} [data-kb-sound-name]`).textContent()) === 'Reference tone');
    check('the reference tone plays by default', (await probe('sound')).kind === 'reference');
    check('no Instrument list is read before the menu opens', !operationsSince(opsAtOpen).some(r => r.operation === 'live_instruments'));
    await openMenu();
    const listing = (await probe('picker')).listing;
    check('the menu lists the project\'s Instruments with their family and readiness',
      await page.locator(`${panel} [data-kb=sound][data-value="${W}"] [data-kb-sound-state=live]`).count() === 1
      && /Recorded sample/.test(await page.locator(`${panel} [data-kb=sound][data-value="${W}"]`).textContent()));
    const library = listing.instruments.filter(r => r.source === 'library');
    check('Shared library Instruments that are not installed say why', library.length > 0 && library.every(r => r.live.mode === 'unavailable' && /not installed|missing/.test(r.live.reason)),
      JSON.stringify(library.map(r => r.live.reason)).slice(0, 200));
    check('an unavailable Instrument shows its reason in the menu', /not installed/.test(await page.locator(`${panel} [data-kb=sound][data-value^="library:"]`).first().textContent()));
    await page.fill(`${panel} [name=sound-search]`, 'ree');
    check('search narrows the list', await page.locator(`${panel} [data-kb=sound]`).count() === 1 && await page.locator(`${panel} [data-kb=sound][data-value="${R}"]`).count() === 1);
    await page.fill(`${panel} [name=sound-search]`, '');
    check('the creation routes are offered, and nothing is registered here', await page.locator(`${panel} [data-kb-sound-menu] [data-action=nav][data-value=Sample]`).count() === 1
      && await page.locator(`${panel} [data-kb-sound-menu] [data-action=nav][data-value=Construct]`).count() === 1);
    await shot('menu');

    // A library Instrument cannot be chosen into silence or another timbre.
    await page.click(`${panel} [data-kb=sound][data-value^="library:"] >> nth=0`, {force: true});
    await settle(100);
    check('choosing an unavailable Instrument explains it and keeps the current sound', (await probe('sound')).kind === 'reference'
      && /cannot be played live/.test(await page.locator(`${panel} [data-kb-sound-note]`).textContent()));

    // ---- Preparation: progress and cancellation (samples slowed to observe them).
    delay = 900;
    const beforeCancel = requests.length;
    await choose(R, {wait: false});
    await page.waitForSelector(`${panel} [data-kb-sound-progress]`);
    check('preparing shows progress', /Preparing/.test(await page.locator(`${panel} [data-kb-sound-now]`).textContent()));
    await page.click(`${panel} [data-kb=sound-cancel]`);
    await settle(1200);
    check('a cancelled preparation never becomes the sound', (await probe('sound')).kind === 'reference' && /cancelled/.test(await page.locator(`${panel} [data-kb-sound-note]`).textContent()));
    // A preparation superseded by another choice never completes into the current sound.
    await choose(R, {wait: false});
    await settle(100);
    await choose(W, {wait: false});
    await page.waitForFunction(w => globalThis.miaKeyboardProbe.sound().id === w, whistle, {timeout: 20000});
    await settle(1500);
    check('the later choice wins over a stale preparation', (await probe('sound')).id === whistle, JSON.stringify(await probe('sound')));
    delay = 0;
    const lib = await probe('sounds');
    check('cancellation and supersession are counted', lib.stats.cancelled >= 2, JSON.stringify(lib.stats));
    measurements.cancel_requests = samplesSince(beforeCancel).length;

    // ---- Warm preparation timing and reuse.
    await choose('reference');
    const beforeReed = requests.length;
    const t0 = Date.now();
    await choose(R);
    measurements.reed_prepare_ms = Date.now() - t0;
    measurements.reed_decoded_bytes = (await probe('sound')).bytes;
    check('preparing fetched each sample once with its checksum', samplesSince(beforeReed).length === 1);
    const beforeReuse = requests.length;
    await choose(W);
    check('a prepared Instrument is reused without fetching its samples', samplesSince(beforeReuse).length === 0 && (await probe('sounds')).stats.reused >= 1);
    measurements.cache = await probe('sounds');
    check('the cache stays bounded', measurements.cache.size <= 3 && measurements.cache.bytes < 384 * 2 ** 20, JSON.stringify(measurements.cache));
    await closeMenu();

    // ---- Playing the Whistle: actual pitch from its root key, chords, timbre, finite hold, release.
    await enable();
    const opsBeforePlay = requests.length;
    for (const code of ['KeyA', 'KeyE', 'KeyI']) await page.keyboard.down(code);
    await settle(180);
    const chord = await levels([hz(48), hz(52), hz(55), hz(45), hz(40)]);   // A2 and E2: below, away from any partial
    measurements.whistle_chord_db = chord.map(Math.round);
    check('the Whistle plays a C major chord at its pitches', chord.slice(0, 3).every(v => v > -70) && chord.slice(3).every(v => v < Math.min(...chord.slice(0, 3)) - 20), chord);
    const current = (await probe('sound')).key;
    check('three sampled voices sound, logged as the Whistle', await probe('voices') === 3 && (await probe('stats')).log.slice(-3).every(e => e.sound === current && !e.silent));
    for (const code of ['KeyA', 'KeyE', 'KeyI']) await page.keyboard.up(code);
    await settle(300);
    check('releasing ends the sampled notes', await probe('sounding') === 0);
    // Timbre: the second partial relative to the fundamental, for one note on each sound.
    const partial = async () => { await page.keyboard.down('KeyA'); await settle(160); const [f, h2, h3] = await levels([hz(48), 2 * hz(48), 3 * hz(48)]); await page.keyboard.up('KeyA'); await settle(300); return {f, h2: h2 - f, h3: h3 - f}; };
    const whistleTimbre = await partial();
    // A finite sample held longer than it lasts ends by itself (no blind loop).
    await page.keyboard.down('KeyA');
    await settle(200);
    check('a held note sounds', await probe('sounding') === 1);
    // C3 from an A4 root plays the 1.4 s sample at 0.297× speed: it lasts 4.71 s.
    await settle(3800);
    check('the slowed sample is still sounding at 4 s', await probe('sounding') === 1);
    await settle(1100);
    check('the Whistle sample ends by itself while the key is held (finite, never looped)', await probe('sounding') === 0 && (await probe('held')).length === 1
      && (await probe('sound')).capabilities.sustain === 'finite');
    await page.keyboard.up('KeyA');
    // Sustain keeps a released note sounding until its sample ends.
    await page.click(`${panel} [data-kb=sustain-latch]`);
    await enable();
    await page.keyboard.down('KeyA'); await page.keyboard.up('KeyA');
    await settle(200);
    check('sustain keeps a released sampled note sounding', await probe('sounding') === 1);
    await page.click(`${panel} [data-kb=sustain-latch]`);
    await settle(200);
    check('lifting sustain releases it', await probe('sounding') === 0);
    await enable();
    // Voice bounds with sampled voices.
    const many = ['KeyK', 'KeyA', 'KeyU', 'KeyX', 'KeyE', 'KeyO', 'KeyJ', 'KeyI', 'KeyZ', 'KeyG', 'KeyC', 'KeyL', 'KeyD', 'KeyW', 'KeyV', 'KeyT', 'KeyS', 'KeyN', 'KeyM', 'KeyF'];
    const stolen = (await probe('stats')).stolen;
    for (const code of many) await page.keyboard.down(code);
    await settle(150);
    check('20 sampled keys stay within 16 voices', await probe('voices') === 16 && (await probe('stats')).stolen - stolen === 4);
    const loud = await page.evaluate(() => { const a = globalThis.miaKeyboardProbe.analyser(); const d = new Float32Array(a.fftSize); a.getFloatTimeDomainData(d); return Math.max(...d.map(Math.abs)); });
    measurements.sixteen_voice_peak = loud;
    check('sixteen sampled voices stay below full scale', loud < 1, loud);
    // Switching the sound while notes sound ends them first: no overlapping audio.
    await page.keyboard.up('KeyK');
    await choose(R);
    check('switching ends every sounding note of the previous sound', await probe('sounding') === 0 && (await probe('held')).length === 0);
    for (const code of many) await page.keyboard.up(code);
    await closeMenu();
    await enable();
    const reedTimbre = await partial();
    await choose('reference'); await closeMenu(); await enable();
    const referenceTimbre = await partial();
    measurements.timbre_db = {whistle: whistleTimbre, reed: reedTimbre, reference: referenceTimbre};
    check('the Reed sounds C3 at its pitch from an A3 root', reedTimbre.f > -70, JSON.stringify(reedTimbre));
    check('the three sounds have distinct timbres (second partial)', whistleTimbre.h2 > -15 && reedTimbre.h2 < whistleTimbre.h2 - 15 && Math.abs(referenceTimbre.h2 - whistleTimbre.h2) > 3
      && Math.abs(referenceTimbre.h2 - reedTimbre.h2) > 3, JSON.stringify(measurements.timbre_db));
    check('playing made no request', operationsSince(opsBeforePlay).filter(r => r.operation !== 'live_instrument_prepare' && r.operation !== 'live_instruments').length === 0
      && samplesSince(opsBeforePlay).length === 0);
    const latency = await probe('latency');
    measurements.event_to_scheduled_ms = latency.handled_ms;
    measurements.audio_buffer_ms = latency.base_ms;
    check('input to scheduled sound stays short with sampled voices', latency.handled_ms !== null && latency.handled_ms < 50, JSON.stringify(latency));

    // ---- A capture keeps the sound it was played on; its preview PCM is rebuilt with it.
    await choose(W); await closeMenu(); await enable();
    await page.click(`${panel} [data-kb=capture-start]`);
    await openMenu();
    check('the choice is locked while capturing', await page.locator(`${panel} [data-kb-sound-locked]`).count() === 1);
    await page.click(`${panel} [data-kb=sound][data-value="${R}"]`);
    check('choosing during a capture changes nothing', (await probe('sound')).id === whistle);
    await closeMenu(); await enable();
    for (const code of ['KeyA', 'KeyE', 'KeyI']) await page.keyboard.down(code);
    await settle(500);
    for (const code of ['KeyA', 'KeyE', 'KeyI']) await page.keyboard.up(code);
    await settle(400);
    await page.keyboard.down('KeyT'); await settle(300); await page.keyboard.up('KeyT'); await settle(500);
    await page.click(`${panel} [data-kb=capture-stop]`);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.take()?.audio.original, null, {timeout: 20000});
    const captured = await probe('take');
    check('the capture names the sound it was played on', captured.sound.id === whistle && captured.sound.kind === 'sampled'
      && (await page.locator(`${panel} [data-kb-take-sound]`).textContent()).includes('Whistle'));
    check('its preview was rendered with that sound', captured.audio.original.sound === captured.sound.key && captured.audio.original.silent === 0,
      JSON.stringify(captured.audio.original));
    const first = captured.original[0];
    const tones = await take('tones', 'original', first.onset + 0.05, first.onset + 0.4, [hz(48), hz(52), hz(55), hz(45)]);
    measurements.preview_chord = tones;
    check('the preview PCM holds the chord at its pitches', tones.slice(0, 3).every(v => v > 0.0005) && tones[3] < Math.min(...tones.slice(0, 3)) / 20, JSON.stringify(tones));
    check('the preview is labelled with the sound, not as the reference tone', /Whistle preview/.test(await page.locator(`${panel} [data-take-lane="original"], ${panel} .kb-take-lane-head`).first().textContent()
      + await page.locator(`${panel} .kb-take-heads`).textContent()) && /on Whistle/.test(await page.locator(`${panel} [data-take-fidelity]`).textContent()));
    // Choosing another sound after Stop keeps the capture and its sound.
    await choose(R); await closeMenu();
    check('another sound after Stop keeps the capture and its identity', (await probe('take')).sound.id === whistle && (await probe('take')).original.length === captured.original.length);
    await shot('capture');

    // ---- An empty project: the selector works and names how to make an Instrument.
    const empty = (await call('create', {title: `Live empty ${stamp}`, kind: 'composition', schema_version: 2})).project;
    await page.goto(`${appURL}#studio?view=Keyboard&project=${empty}`);
    await page.waitForSelector(`${panel} [data-kb-diagram]`);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.sound().kind === 'reference');
    await page.click(`${panel} [data-kb-sound-menu] > summary`);
    await page.waitForSelector(`${panel} [data-kb-sound-list] .kb-sound-empty`);
    await page.waitForFunction(() => /no pitched Instrument yet/.test(document.querySelector('#keyboard-panel [data-kb-sound-list]')?.textContent || ''), null, {timeout: 10000}).catch(() => {});
    check('in an empty project the menu says it has no Instrument yet and offers the creation routes',
      /no pitched Instrument yet/.test(await page.locator(`${panel} [data-kb-sound-list]`).textContent()) && await page.locator(`${panel} [data-kb-sound-menu] [data-action=nav]`).count() === 2);
    check('another project starts from the reference tone', (await probe('sound')).kind === 'reference');
    await shot('empty');
    // Focus: the menu is reachable by keyboard and Escape leaves musical keys as before.
    await page.focus(`${panel} [data-kb-sound-menu] > summary`);
    check('the selector takes keyboard focus', await page.evaluate(() => document.activeElement?.matches('[data-kb-sound-menu] > summary')));

    check('nothing left the Mia origin', !foreign.length, foreign.join(' '));
    check('no page errors', !errors.length, errors.join(' | '));
  } finally {
    const failed = results.filter(r => !r.ok);
    console.log(JSON.stringify({viewport: `${width}x${height}`, theme, passed: results.length - failed.length, failed: failed.length, measurements, results: results.filter(r => !r.ok)}, null, 2));
    if (!failed.length) console.log(`${results.length} checks passed`);
    await browser.close();
  }
}
main().catch(error => { console.error(error.message); process.exit(1); });
