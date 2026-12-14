// SPDX-License-Identifier: GPL-3.0-or-later
// Live graph synthesis (#59) browser check on original synthetic graphs (tests/native_fixtures.py G1 lead, G2
// poly, G3 texture): a custom Sound Graph saved and made a native Instrument through the existing operations, then
// listed, prepared and played live in the Keyboard through the AudioWorklet interpreter. It checks the actual signal
// (chord pitches, release, voice bound), an exposed parameter's audible effect as a transient variant, a capture's
// exact identity and preview, the end-to-end fidelity of the worklet against the offline Faust audition of the same
// Instrument, a refused graph with its reason, a changed Instrument needing a new choice, and no requests per key or
// slider. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-live-graph.cjs
// It creates a project titled "Live graph <time>".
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
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const mod = (source, target, parameter, depth, offset = 0) => ({source: {node: source}, node: target, parameter, depth, offset});
const graph = (nodes, connections, output, {channels = 1, modulation = [], exposed = []} = {}) =>
  ({schema_version: 2, channels, duration: 2, nodes, connections, modulation, exposed, output: {node: output}});
// G1 expressive lead (tests/native_fixtures.py g1_lead).
const lead = () => graph([node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('velocity', 'note-velocity'), node('saw', 'pitched-saw'),
  node('env', 'adsr', {attack: .01, decay: .25, sustain: .6, release: .2}), node('filter', 'tracked-low-pass', {ratio: 2, q: 1.5}),
  node('vca', 'vca'), node('dynamics', 'vca'), node('out', 'gain', {decibels: -14})],
  [wire('pitch', 'saw', 'pitch'), wire('saw', 'filter'), wire('pitch', 'filter', 'pitch'), wire('gate', 'env', 'gate'), wire('filter', 'vca'),
    wire('env', 'vca', 'level'), wire('vca', 'dynamics'), wire('velocity', 'dynamics', 'level'), wire('dynamics', 'out')], 'out',
  {modulation: [mod('env', 'filter', 'octaves', 2.5)], exposed: [{id: 'brightness', label: 'Brightness', node: 'filter', parameter: 'ratio'},
    {id: 'release', label: 'Release', node: 'env', parameter: 'release'}]});
// G2 polyphonic harmonic Instrument with a Voice mix and a gain after it (g2_poly).
const poly = () => graph([node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('velocity', 'note-velocity'), node('a', 'pitched-triangle'),
  node('b', 'pitched-sine', {ratio: 2, detune: 3}), node('sum', 'mix'), node('env', 'adsr', {attack: .005, decay: .3, sustain: .5, release: .4}),
  node('vca', 'vca'), node('dynamics', 'vca'), node('voices', 'voice-mix'), node('out', 'gain', {decibels: -18})],
  [wire('pitch', 'a', 'pitch'), wire('pitch', 'b', 'pitch'), wire('a', 'sum', 'left'), wire('b', 'sum', 'right'), wire('gate', 'env', 'gate'),
    wire('sum', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'dynamics'), wire('velocity', 'dynamics', 'level'), wire('dynamics', 'voices'), wire('voices', 'out')], 'out');
// G3 stereo texture: a global LFO on a filter after the Voice mix, outside the live subset (g3_texture).
const texture = () => graph([node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('left', 'pitched-saw', {detune: -7}), node('right', 'pitched-saw', {detune: 7}),
  node('env', 'adsr', {attack: .4, decay: .5, sustain: .8, release: 1}), node('lv', 'vca'), node('rv', 'vca'), node('join', 'stereo-join'),
  node('voices', 'voice-mix-stereo'), node('lfo', 'lfo', {rate: .25}), node('filter', 'stereo-low-pass', {cutoff: 1500, q: .9}),
  node('width', 'stereo-width', {width: 1.2}), node('out', 'stereo-gain', {decibels: -20})],
  [wire('pitch', 'left', 'pitch'), wire('pitch', 'right', 'pitch'), wire('gate', 'env', 'gate'), wire('left', 'lv'), wire('env', 'lv', 'level'),
    wire('right', 'rv'), wire('env', 'rv', 'level'), wire('lv', 'join', 'left'), wire('rv', 'join', 'right'), wire('join', 'voices'),
    wire('voices', 'filter'), wire('filter', 'width'), wire('width', 'out')], 'out', {channels: 2, modulation: [mod('lfo', 'filter', 'cutoff', 700)]});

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
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  let project;
  const inspect = () => call('composition_inspect', {project_id: project});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  const panel = '#keyboard-panel';
  const probe = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaKeyboardProbe[name](...args), [name, args]);
  const take = (method, ...args) => page.evaluate(([method, args]) => globalThis.miaKeyboardProbe.take()[method](...args), [method, args]);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `live-graph-${width}x${height}-${theme}-${name}.png`)});
  };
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
    if (!(await page.locator(`${panel} [data-kb-sound-menu]`).evaluate(n => n.open))) await page.click(`${panel} [data-kb-sound-menu] > summary`);
    await page.waitForSelector(`${panel} [data-kb-sound-list] [data-kb=sound][data-value^="project:"]`);
  };
  const closeMenu = async () => { if (await page.locator(`${panel} [data-kb-sound-menu]`).evaluate(n => n.open)) await page.click(`${panel} [data-kb-sound-menu] > summary`); };
  const choose = async value => {
    await openMenu();
    await page.click(`${panel} [data-kb=sound][data-value="${value}"]`);
    await page.waitForFunction(v => { const s = globalThis.miaKeyboardProbe.sound(); return v === 'reference' ? s.kind === 'reference' : `${s.source}:${s.id}` === v; }, value, {timeout: 20000});
  };
  const opsSince = from => requests.slice(from).filter(r => r.path === '/api/operation');
  const slider = id => `[data-kb-sound-controls] input[name="parameter:${id}"]`;
  const setSlider = async (id, value) => page.evaluate(([selector, value]) => {
    const input = document.querySelector(selector);
    input.value = String(value);
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.dispatchEvent(new Event('change', {bubbles: true}));
  }, [slider(id), value]);
  // Harmonic levels of one held note (dB relative to the fundamental).
  const harmonics = async (code, key) => {
    await page.keyboard.down(code); await settle(220);
    const [f, ...rest] = await levels([1, 2, 3, 4, 5, 6].map(k => k * hz(key)));
    await page.keyboard.up(code); await settle(450);
    return {f, relative: rest.map(v => Math.round(v - f))};
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Live graph ${stamp}`, kind: 'composition', schema_version: 2})).project;
    // Sound Lab's route: save graph revisions, then create native Instruments from the exact revisions.
    const saved = {};
    for (const [id, name, make] of [['lead', 'Lead', lead], ['poly', 'Poly', poly], ['texture', 'Texture', texture]])
      saved[id] = await call('graph_save', {project_id: project, graph_id: id, name, graph: make()});
    const ids = {};
    for (const [id, name, voices, policy] of [['lead', 'Lead', 6, 'steal'], ['poly', 'Poly', 8, 'refuse'], ['texture', 'Texture', 4, 'steal']])
      ids[id] = (await act('native_instrument_create', {graph_id: id, graph_revision: saved[id].revision, owner_id: project, name, voices, binding: {policy}})).changed.id;
    const L = `project:${ids.lead}`, P = `project:${ids.poly}`, T = `project:${ids.texture}`;
    const scoreBefore = (await inspect()).revision;

    await page.goto(`${appURL}#studio?view=Keyboard&project=${project}`);
    await page.waitForSelector(`${panel} [data-kb-diagram]`);
    await openMenu();
    const row = value => page.locator(`${panel} [data-kb=sound][data-value="${value}"]`);
    check('qualified graph Instruments are listed as synthesized live', await row(L).locator('[data-kb-sound-state=live]').count() === 1
      && /Live · synthesized/.test(await row(L).textContent()) && /Live · synthesized/.test(await row(P).textContent()) && /Graph Instrument/.test(await row(L).textContent()));
    check('a graph outside the subset is offline only, with the reason', /Offline only/.test(await row(T).textContent()) && /render clock/.test(await row(T).textContent()),
      await row(T).textContent());
    await page.click(`${panel} [data-kb=sound][data-value="${T}"]`, {force: true});
    await settle(100);
    check('choosing it explains why and keeps the reference tone', (await probe('sound')).kind === 'reference' && /cannot be played live/.test(await page.locator(`${panel} [data-kb-sound-note]`).textContent()));
    check('the menu documents the Sound Lab route to a native Instrument', await page.locator(`${panel} .kb-sound-make`).getAttribute('data-doc') === 'keyboard.make-instrument'
      && /create a native Instrument/.test(await page.evaluate(async () => (await import('/docs-catalog.js')).docEntry('keyboard.make-instrument').text.join(' '))));
    await shot('menu');

    const beforePrepare = requests.length;
    const t0 = Date.now();
    await choose(L);
    measurements.lead_prepare_ms = Date.now() - t0;
    const sound = await probe('sound');
    check('the Lead plays as a graph sound with its exact identity', sound.kind === 'graph' && sound.capabilities.voices === 6 && sound.capabilities.nodes === 9
      && sound.digest === (await probe('picker')).listing.instruments.find(r => r.id === ids.lead).digest, JSON.stringify(sound));
    check('preparing read one program and fetched no audio', opsSince(beforePrepare).filter(r => r.operation === 'live_instrument_prepare').length === 1
      && !requests.slice(beforePrepare).some(r => r.path === '/audio'));
    await closeMenu();
    const facts = await page.locator('[data-kb-sound]').textContent();
    check('the inspector states graph, revision, keys, voices and the reference engine', /synthesized live from graph lead at revision/.test(facts)
      && facts.includes(saved.lead.revision.slice(0, 12)) && /6 voices/.test(facts) && /Faust stays the reference/.test(facts), facts);
    check('the exposed parameters can be varied transiently', await page.locator(slider('brightness')).count() === 1 && await page.locator(slider('release')).count() === 1
      && await page.evaluate(async () => {
        const {TARGETS, docEntry} = await import('/docs-catalog.js');
        return TARGETS.some(([selector, id]) => id === 'keyboard.transient-values' && document.querySelector('[data-kb-sound-controls] .kb-params')?.matches(selector))
          && /saved nowhere/.test(docEntry('keyboard.transient-values').text.join(' '));
      }));

    // ---- Playing: a C major chord at its pitches, release, voice bound.
    await enable();
    const opsBeforePlay = requests.length;
    for (const code of ['KeyA', 'KeyE', 'KeyI']) await page.keyboard.down(code);
    await settle(200);
    const chord = await levels([hz(48), hz(52), hz(55), hz(43), hz(40)]);   // G2 and E2: below every partial
    measurements.lead_chord_db = chord.map(Math.round);
    check('the Lead plays C3, E3 and G3', chord.slice(0, 3).every(v => v > -70) && chord.slice(3).every(v => v < Math.min(...chord.slice(0, 3)) - 15), chord);
    check('three synthesized voices sound, logged as the Lead', await probe('voices') === 3 && (await probe('stats')).log.slice(-3).every(e => e.sound === sound.key && !e.silent));
    for (const code of ['KeyA', 'KeyE', 'KeyI']) await page.keyboard.up(code);
    await settle(120);
    check('released voices keep sounding through their release', await probe('sounding') === 3);
    await settle(500);
    check('then they end by themselves (release 0.2 s + tail 0.05 s + fade)', await probe('sounding') === 0);
    const many = ['KeyK', 'KeyA', 'KeyU', 'KeyX', 'KeyE', 'KeyO', 'KeyJ', 'KeyI'];
    const stolen = (await probe('stats')).stolen;
    for (const code of many) await page.keyboard.down(code);
    await settle(200);
    check('eight keys stay within the Instrument\'s six voices', await probe('voices') === 6 && (await probe('stats')).stolen - stolen === 2);
    const peak = await page.evaluate(() => { const a = globalThis.miaKeyboardProbe.analyser(); const d = new Float32Array(a.fftSize); a.getFloatTimeDomainData(d); return Math.max(...d.map(Math.abs)); });
    measurements.six_voice_peak = peak;
    check('six voices stay below full scale', peak > 0.001 && peak < 1, peak);
    for (const code of many) await page.keyboard.up(code);
    await settle(600);

    // ---- An exposed parameter: Brightness (the tracked filter's ratio to the note) changes the timbre of new notes.
    const normal = await harmonics('KeyA', 48);
    const opsBeforeSlider = requests.length;
    await setSlider('brightness', 0.5);
    await settle(100);
    const bright = await probe('sound');
    check('a transient value makes a distinct identity of the same Instrument', bright.kind === 'graph' && bright.key.startsWith(sound.key + '~')
      && bright.parameters?.parameters?.brightness === 0.5 && bright.digest === sound.digest, JSON.stringify(bright));
    await enable();
    const dark = await harmonics('KeyA', 48);
    measurements.brightness = {ratio_2: normal.relative, ratio_0_5: dark.relative};
    check('lowering Brightness lowers the upper harmonics', dark.relative[3] < normal.relative[3] - 10 && dark.relative[4] < normal.relative[4] - 10, JSON.stringify(measurements.brightness));
    check('changing the value made no request and wrote nothing', opsSince(opsBeforeSlider).length === 0 && (await inspect()).revision === scoreBefore);
    await shot('parameters');

    // ---- A capture with the variant names it and previews with it.
    await page.click(`${panel} [data-kb=capture-start]`);
    check('values are locked while capturing', await page.locator(`${slider('brightness')}[disabled]`).count() === 1);
    await enable();
    for (const code of ['KeyA', 'KeyE', 'KeyI']) await page.keyboard.down(code);
    await settle(500);
    for (const code of ['KeyA', 'KeyE', 'KeyI']) await page.keyboard.up(code);
    await settle(400);
    await page.click(`${panel} [data-kb=capture-stop]`);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.take()?.audio.original, null, {timeout: 30000});
    const captured = await probe('take');
    check('the capture names the graph sound and its transient values', captured.sound.kind === 'graph' && captured.sound.key === bright.key
      && captured.sound.parameters?.parameters?.brightness === 0.5);
    check('its preview was rendered with that sound', captured.audio.original.sound === bright.key && captured.audio.original.silent === 0, JSON.stringify(captured.audio.original));
    const first = captured.original[0];
    const tones = await take('tones', 'original', first.onset + 0.05, first.onset + 0.4, [hz(48), hz(52), hz(55), hz(43)]);
    measurements.preview_chord = tones;
    check('the preview PCM holds the chord at its pitches', tones.slice(0, 3).every(v => v > 0.0005) && tones[3] < Math.min(...tones.slice(0, 3)) / 10, JSON.stringify(tones));
    await page.click('[data-kb=sound-params-reset]');
    check('the Instrument\'s own values come back explicitly', (await probe('sound')).key === sound.key);
    check('the capture keeps its variant after the reset', (await probe('take')).sound.key === bright.key);

    // ---- End-to-end fidelity: the worklet in an OfflineAudioContext at 48 kHz against the offline Faust audition.
    const fidelity = await page.evaluate(async ([projectId, instrumentId]) => {
      const op = async (operation, args) => { const {token} = await fetch('/api/session').then(r => r.json());
        const r = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token}, body: JSON.stringify({operation, arguments: args})});
        const body = await r.json(); if (!r.ok) throw new Error(body.error); return body.result; };
      const {graphSound} = await import('/live-instrument.js');
      const listing = await op('live_instruments', {project_id: projectId});
      const row = listing.instruments.find(r => r.id === instrumentId);
      const program = await op('live_instrument_prepare', {project_id: projectId, instrument: {source: 'project', id: instrumentId}, expected: row.digest});
      const offline = await op('native_audition', {project_id: projectId, instrument_id: instrumentId, kind: 'chord', key: 57, velocity: 90, seconds: 0.6});
      const bytes = await fetch('/audio?' + new URLSearchParams(offline.audio)).then(r => r.arrayBuffer());
      const rate = 48000, frames = Math.round(offline.duration * rate);
      const reference = (await new OfflineAudioContext(2, frames, rate).decodeAudioData(bytes)).getChannelData(0);
      const sound = graphSound(program);
      const ctx = new OfflineAudioContext({numberOfChannels: 1, length: frames, sampleRate: rate});
      await sound.attach(ctx);
      for (const key of [57, 61, 64]) {
        const voice = sound.voice(ctx, ctx.destination, {key, velocity: 90, onset: 0}, 0);
        voice.release(0.6);
      }
      const started = performance.now();
      const live = (await ctx.startRendering()).getChannelData(0);
      const ms = performance.now() - started;
      let err = 0, sig = 0, xy = 0, xx = 0, peak = 0;
      for (let i = 0; i < frames; i++) { const d = live[i] - reference[i]; err += d * d; sig += reference[i] ** 2; xy += live[i] * reference[i]; xx += live[i] ** 2; peak = Math.max(peak, Math.abs(d)); }
      // Throughput: sixteen held voices for four seconds, rendered as fast as the interpreter can.
      const heavy = new OfflineAudioContext({numberOfChannels: 1, length: 4 * rate, sampleRate: rate});
      await sound.attach(heavy);
      for (let k = 0; k < 16; k++) sound.voice(heavy, heavy.destination, {key: 45 + k, velocity: 100, onset: 0}, 0).release(3.5);
      const t1 = performance.now(); await heavy.startRendering(); const heavyMs = performance.now() - t1;
      return {db: 10 * Math.log10(err / sig), correlation: xy / Math.sqrt(xx * sig), peak_error: peak, reference_peak: offline.peak, frames,
        chord_ms: Math.round(ms), sixteen_voice_realtime_factor: Number((4000 / heavyMs).toFixed(2))};
    }, [project, ids.poly]);
    measurements.fidelity_poly_chord = fidelity;
    check('the worklet matches the offline Faust audition within -60 dB', fidelity.db < -60 && fidelity.correlation > 0.9999, JSON.stringify(fidelity));
    check('sixteen synthesized voices render faster than real time', fidelity.sixteen_voice_realtime_factor > 1.5, JSON.stringify(fidelity));

    // ---- A changed Instrument: the current sound keeps its exact identity; the new one needs a new choice.
    await act('native_instrument_edit', {instrument_id: ids.lead, binding: {tail_seconds: 0.3}});
    const current = await probe('sound');
    await page.evaluate(() => { const m = document.querySelector('#keyboard-panel [data-kb-sound-menu]'); if (m.open) m.open = false; });
    await settle(100);
    await page.click(`${panel} [data-kb-sound-menu] > summary`);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.picker?.()?.listing, null, {timeout: 10000}).catch(() => {});
    await settle(500);
    const fresh = (await probe('picker')).listing.instruments.find(r => r.id === ids.lead);
    check('an edited Instrument has a new identity, and the sound played stays the one chosen', fresh.digest !== current.digest && (await probe('sound')).digest === current.digest
      && await row(L).getAttribute('aria-pressed') === 'false');
    await page.click(`${panel} [data-kb=sound][data-value="${L}"]`);
    await page.waitForFunction(d => globalThis.miaKeyboardProbe.sound().digest === d, fresh.digest, {timeout: 20000});
    check('choosing it again prepares the edited Instrument', (await probe('sound')).digest === fresh.digest);
    await closeMenu();

    check('playing and varying made no request beyond preparing', opsSince(opsBeforePlay).every(r => ['live_instrument_prepare', 'live_instruments', 'composition_inspect',
      'native_instrument_edit', 'native_audition'].includes(r.operation)), JSON.stringify(opsSince(opsBeforePlay).map(r => r.operation)));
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
