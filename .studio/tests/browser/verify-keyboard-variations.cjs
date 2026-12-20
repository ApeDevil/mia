// SPDX-License-Identifier: GPL-3.0-or-later
// Captured performance and Instrument variations (#60) browser check on original synthetic material: a melody and a
// chord captured while a recorded sample Instrument plays, edited in the capture editor, then realized again without
// changing its notes by a second sampled Instrument live in this page and by a native Graph Instrument offline through
// Core's production engine; their actual PCM (pitch, octave shift, timing), exact identities, stale and pending states,
// cancellation, the monitor's isolated and combined listening, bounded audio, no request per edit, the chosen
// realization stated and added to Studio as one undoable revision, a render of the chosen Instrument, and the original
// events, Instruments and capture unchanged throughout. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-keyboard-variations.cjs
// It creates a project titled "Variations <time>".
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
// G1 expressive lead (tests/native_fixtures.py g1_lead), a custom Sound Graph made a native Instrument.
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const lead = () => ({schema_version: 2, channels: 1, duration: 2, output: {node: 'out'}, exposed: [],
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('velocity', 'note-velocity'), node('saw', 'pitched-saw'),
    node('env', 'adsr', {attack: .01, decay: .25, sustain: .6, release: .2}), node('filter', 'tracked-low-pass', {ratio: 2, q: 1.5}),
    node('vca', 'vca'), node('dynamics', 'vca'), node('out', 'gain', {decibels: -14})],
  connections: [wire('pitch', 'saw', 'pitch'), wire('saw', 'filter'), wire('pitch', 'filter', 'pitch'), wire('gate', 'env', 'gate'), wire('filter', 'vca'),
    wire('env', 'vca', 'level'), wire('vca', 'dynamics'), wire('velocity', 'dynamics', 'level'), wire('dynamics', 'out')],
  modulation: [{source: {node: 'env'}, node: 'filter', parameter: 'octaves', depth: 2.5, offset: 0}]});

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
  // Offline realizations can be slowed to observe pending, superseded and cancelled states.
  let delay = 0;
  await page.route('**/api/operation', async route => {
    let operation = '';
    try { operation = JSON.parse(route.request().postData() || '{}').operation || ''; } catch {}
    if (operation === 'melody_audition' && delay) await new Promise(r => setTimeout(r, delay));
    await route.continue();
  });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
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
    await page.locator(`${panel} [data-kb-take]`).screenshot({path: path.join(screenshots, `variations-${width}x${height}-${theme}-${name}.png`)});
  };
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
    await page.waitForFunction(v => { const s = globalThis.miaKeyboardProbe.sound(); return `${s.source}:${s.id}` === v; }, value, {timeout: 20000});
  };
  const opsSince = from => requests.slice(from).filter(r => r.path === '/api/operation');
  const variation = async id => (await probe('take')).variations.find(v => v.id === id);
  const waitState = (id, state, timeout = 60000) => page.waitForFunction(([id, state]) =>
    globalThis.miaKeyboardProbe.take()?.variations.find(v => v.id === id)?.state === state, [id, state], {timeout});
  const setSelect = (name, id, value) => page.selectOption(`${panel} select[name="${name}"][data-variation="${id}"]`, String(value));
  const addVariation = async value => {
    if (await page.locator(`${panel} [data-take=variation-list]`).count()) await page.click(`${panel} [data-take=variation-list]`);
    await page.waitForSelector(`${panel} [data-take-form=variation] select[name=instrument]`);
    await page.selectOption(`${panel} [data-take-form=variation] select[name=instrument]`, value);
    const before = (await probe('take')).variations.length;
    await page.click(`${panel} [data-take-form=variation] button`);
    await page.waitForFunction(n => globalThis.miaKeyboardProbe.take().variations.length === n + 1, before);
    return (await probe('take')).variations.at(-1).id;
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Variations ${stamp}`, kind: 'composition', schema_version: 2})).project;
    // A bright whistle (A4 root, even and odd partials) and a hollow reed (A3 root, odd partials only), both recorded
    // sample Instruments, and a custom native Graph Instrument (the G1 lead).
    const whistleTake = await importTone(project, 'Whistle', {hz: 440, seconds: 1.4, decay: 2.2, harmonics: [1, 0.5, 0.25]});
    const reedTake = await importTone(project, 'Reed', {hz: 220, seconds: 4, decay: 0.4, harmonics: [1, 0, 0.45, 0, 0.25]});
    const whistle = (await act('audio_instrument_create', {asset_id: whistleTake.id, expected: whistleTake.sha256, name: 'Whistle',
      sample_pitch: {mode: 'chromatic', root_key: 69, tune_cents: 0}})).changed.id;
    const reed = (await act('audio_instrument_create', {asset_id: reedTake.id, expected: reedTake.sha256, name: 'Reed',
      sample_pitch: {mode: 'chromatic', root_key: 57, tune_cents: 0}})).changed.id;
    const saved = await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead()});
    const leadId = (await act('native_instrument_create', {graph_id: 'lead', graph_revision: saved.revision, owner_id: project, name: 'Lead', voices: 6, binding: {policy: 'steal'}})).changed.id;
    await act('instrument_track_create', {instrument_id: whistle, changes: {name: 'Whistle line'}});
    await act('section_append', {name: 'Room', duration: 16});
    const W = `project:${whistle}`, R = `project:${reed}`, L = `project:${leadId}`;
    const before = await inspect();
    const instrumentsBefore = JSON.stringify(before.project.instruments);

    await page.goto(`${appURL}#studio?view=Keyboard&project=${project}`);
    await page.waitForSelector(`${panel} [data-kb-diagram]`);

    // ---- Capture while the Whistle plays: a chord, then a melody note.
    await choose(W); await closeMenu(); await enable();
    await page.click(`${panel} [data-kb=capture-start]`);
    await settle(200);
    for (const code of ['KeyA', 'KeyE', 'KeyI']) await page.keyboard.down(code);
    await settle(600);
    for (const code of ['KeyA', 'KeyE', 'KeyI']) await page.keyboard.up(code);
    await settle(300);
    await page.keyboard.down('KeyT'); await settle(400); await page.keyboard.up('KeyT'); await settle(400);
    await page.click(`${panel} [data-kb=capture-stop]`);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.take()?.audio.original, null, {timeout: 20000});
    const captured = await probe('take');
    const originalEvents = captured.events, originalNotes = JSON.stringify(captured.original);
    check('the capture is labelled with the Instrument it was played on', captured.sound.id === whistle && /Whistle preview/.test(await page.locator(`${panel} .kb-take-heads`).textContent()));
    check('the realizations list names the captured sound as the default', (await page.locator(`${panel} [data-take-realization=capture]`).textContent()).includes('Whistle')
      && captured.use === 'capture');
    const chord = captured.original.filter(n => n.onset - captured.original[0].onset < 0.05);
    check('four notes with a three-note chord were captured', captured.original.length === 4 && chord.length === 3, JSON.stringify(captured.original.map(n => n.key)));

    // ---- Edit a passage: the melody note goes up a semitone (one local edit, no request).
    const melody = captured.original.find(n => !chord.includes(n));
    const opsBeforeEdit = requests.length;
    await page.click(`${panel} [data-note="${melody.id}"]:not(.ghost) .take-body`);
    await page.focus(`${panel} [data-take-scroll]`);
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.take().edited);
    check('an edit makes no request', opsSince(opsBeforeEdit).length === 0);

    // ---- Variation 1: the Reed, reconstructed live in this page from the same notes.
    const opsBeforeAdd = requests.length;
    const v1 = await addVariation(R);
    check('a variation reads the Instrument list once and prepares its Instrument', opsSince(opsBeforeAdd).filter(r => r.operation === 'live_instruments').length <= 1
      && opsSince(opsBeforeAdd).some(r => r.operation === 'live_instrument_prepare'));
    await waitState(v1, 'current');
    let t = await probe('take'), a = (await variation(v1)).audio;
    measurements.live_variation = {ms: Math.round(a.ms), bytes: a.bytes, frames: a.frames, rate: a.sampleRate};
    check('the live variation is a reconstruction of the edited revision', a.mode === 'live' && a.engine === 'live sampler' && a.rev === t.rev && a.silent === 0, JSON.stringify(a));
    check('adding a variation changed no note', JSON.stringify(t.original) === originalNotes && t.events === originalEvents && t.rev === (await probe('take')).rev);
    const c0 = chord[0];
    const reedTones = await take('tones', v1, c0.onset + 0.05, c0.onset + 0.5, [hz(48), hz(52), hz(55), 2 * hz(48)]);
    measurements.reed_tones = reedTones;
    check('its PCM holds the chord at its pitches, with the Reed\'s odd partials (no octave)', reedTones.slice(0, 3).every(v => v > 0.0005) && reedTones[3] < reedTones[0] / 8, JSON.stringify(reedTones));
    const pre = await take('rms', v1, 0, Math.max(0.001, c0.onset - 0.02)), post = await take('rms', v1, c0.onset + 0.02, c0.onset + 0.3);
    check('its audio starts where the chord was played', post > 0.005 && pre < post / 20, JSON.stringify({pre, post}));
    check('the variation lane shows actual waveform and a state', await page.locator(`${panel} [data-take-lane="${v1}"] path.take-wave`).count() === 1
      && await page.locator(`${panel} [data-take-variation-head="${v1}"] [data-take-variation-state=current]`).count() === 1);

    // Octave +1: a preview setting, rendered again; the notes stay.
    await setSelect('variation-octave', v1, 1);
    await waitState(v1, 'current');
    const up = await take('tones', v1, c0.onset + 0.05, c0.onset + 0.5, [hz(48), 2 * hz(48), 2 * hz(52), 2 * hz(55)]);
    measurements.reed_octave_tones = up;
    check('an octave shift realizes the chord an octave up without changing the notes', up.slice(1).every(v => v > 0.0005) && up[0] < up[1] / 8
      && JSON.stringify((await probe('take')).original) === originalNotes && (await probe('take')).notes.find(n => n.id === chord[0].id).key === chord[0].key, JSON.stringify(up));

    // ---- Variation 2: the Lead graph, realized offline through Core's production engine.
    const v2 = await addVariation(L);
    check('a qualified graph Instrument starts as a live reconstruction', (await variation(v2)).mode === 'live');
    await waitState(v2, 'current');
    check('its live reconstruction uses the graph interpreter', (await variation(v2)).audio.engine === 'live graph interpreter');
    const opsBeforeOffline = requests.length;
    await setSelect('variation-mode', v2, 'offline');
    await waitState(v2, 'current', 120000);
    const off = (await variation(v2)).audio;
    measurements.offline_variation = {engine: off.engine, ms: Math.round(off.ms), bytes: off.bytes, frames: off.frames, rate: off.sampleRate, channels: off.channels, reused: off.reused};
    check('the offline variation is Core\'s realization with an exact identity', off.mode === 'offline' && off.engine === 'graph' && /^[0-9a-f]{64}$/.test(off.key || '') && /^[0-9a-f]{64}$/.test(off.sha256 || '')
      && opsSince(opsBeforeOffline).filter(r => r.operation === 'melody_audition').length === 1, JSON.stringify(off));
    const leadTones = await take('tones', v2, c0.onset + 0.05, c0.onset + 0.5, [hz(48), hz(52), hz(55)]);
    check('its PCM holds the chord, aligned with the performed timing', leadTones.every(v => v > 0.0005)
      && await take('rms', v2, 0, Math.max(0.001, c0.onset - 0.02)) < await take('rms', v2, c0.onset + 0.02, c0.onset + 0.3) / 20, JSON.stringify(leadTones));
    check('the offline lane names its engine', /Offline · graph/.test(await page.locator(`${panel} [data-take-variation-head="${v2}"]`).textContent()));
    // The same request again is reused by identity.
    await setSelect('variation-velocity', v2, 96);
    await waitState(v2, 'current', 120000);
    await setSelect('variation-velocity', v2, '');
    await waitState(v2, 'current', 120000);
    check('an identical offline realization is reused from Core\'s cache', (await variation(v2)).audio.reused === true && (await variation(v2)).audio.sha256 === off.sha256);

    // ---- Another edit: the live variation follows in this page; the offline one is stale until Render (no request).
    const opsBeforeEdit2 = requests.length;
    await page.click(`${panel} [data-note="${chord[2].id}"]:not(.ghost) .take-body`);
    await page.focus(`${panel} [data-take-scroll]`);
    await page.keyboard.press('ArrowDown');
    await waitState(v1, 'current');
    t = await probe('take');
    check('after an edit the live variation is current for the new revision', (await variation(v1)).audio.rev === t.rev);
    check('the offline variation is stale and says so', (await variation(v2)).state === 'stale'
      && await page.locator(`${panel} [data-take-realization="${v2}"] [data-take=variation-render]`).count() === 1);
    check('editing made no request (the offline engine is not asked per edit)', opsSince(opsBeforeEdit2).length === 0, JSON.stringify(opsSince(opsBeforeEdit2)));

    // Render, then a superseding setting and a cancel: no stale result is shown.
    delay = 1500;
    await page.click(`${panel} [data-take-realization="${v2}"] [data-take=variation-render]`);
    await waitState(v2, 'pending');
    await setSelect('variation-octave', v2, -1);
    await waitState(v2, 'superseded');
    check('a setting changed while rendering is labelled superseded', (await variation(v2)).state === 'superseded');
    await waitState(v2, 'pending', 20000);
    await page.click(`${panel} [data-take-realization="${v2}"] [data-take=variation-cancel]`);
    delay = 0;
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.take().stats.variations.discarded >= 2, null, {timeout: 30000});
    await settle(500);
    check('cancelled and superseded results are discarded, never shown as current', ['stale', 'needed'].includes((await variation(v2)).state)
      && (await variation(v2)).audio?.rev !== (await probe('take')).rev, JSON.stringify(await variation(v2)));
    await setSelect('variation-octave', v2, 0);
    await waitState(v2, 'current', 120000);

    // ---- Listening: one variation isolated, then every realization together on one clock (the lane heads switch them).
    const hearOnly = async ids => { for (const head of await page.locator(`${panel} [data-take=hear]`).all()) {
      const lane = await head.getAttribute('data-lane'), on = await head.getAttribute('aria-pressed') === 'true';
      if (ids.includes(lane) !== on) await head.click(); } };
    await page.click(`${panel} [data-take=hear][data-lane="${v1}"]`);
    await hearOnly([v1]);
    await page.click(`${panel} [data-take=play]`);
    await settle(400);
    let context2 = await page.evaluate(() => globalThis.miaTransport?.context?.() || null);
    t = await probe('take');
    check('the variation is heard alone on the shared transport', t.ours && t.hearing.join() === v1);
    await hearOnly(['original', 'edited', ...t.variations.map(v => v.id)]);
    await settle(300);
    t = await probe('take');
    check('all realizations can be heard together within the monitor budget', t.ours && t.hearing.length === 1 + t.variations.length + (t.edited ? 1 : 0) && t.bytes < 256 * 1048576, JSON.stringify([t.hearing, t.bytes]));
    measurements.take_bytes = t.bytes;
    await page.click(`${panel} [data-take=play]`);
    await shot('variations');

    // ---- Switching the keyboard's sound keeps the variations' prepared Instruments.
    await choose(W); await closeMenu();
    const sounds = await probe('sounds');
    check('switching the played sound keeps the variation Instruments prepared', sounds.keys.includes((await variation(v1)).soundKey) && (await variation(v1)).state === 'current');

    // ---- Add to Studio with the Reed variation (octave +1): stated, then one undoable revision.
    await page.check(`${panel} input[name=take-use][value="${v1}"]`);
    await page.waitForSelector(`${panel} [data-kb-use="${v1}"]`);
    check('choosing the variation makes a new Reed Track the target', await page.locator(`${panel} [data-kb-form=prepare] select[name=target]`).inputValue() === `instrument:${reed}`);
    await page.fill(`${panel} [data-kb-form=prepare] input[name=name]`, 'Reed idea');
    await page.click(`${panel} [data-kb-form=prepare] button`);
    await page.waitForSelector(`${panel} [data-kb-plan]`);
    const plan = await probe('plan');
    const heard = await page.locator(`${panel} [data-kb-plan-heard]`).textContent();
    check('the plan states what was auditioned and what will play', /Variation 1: Reed/.test(heard) && /Plays on: Reed/.test(heard) && await page.locator(`${panel} [data-kb-plan-warning]`).count() === 0, heard);
    const edited = (await probe('take')).notes;
    check('the plan writes the edited notes with the variation\'s octave', plan.steps.some(s => s.action === 'instrument_track_create' && s.args.instrument_id === reed)
      && JSON.stringify(plan.events.map(e => e.key).sort()) === JSON.stringify(edited.map(n => n.key + 12).sort()), JSON.stringify(plan.events.map(e => e.key)));
    await page.click(`${panel} [data-kb=commit]`);
    await page.waitForSelector(`${panel} [data-kb-added]`, {timeout: 15000});
    const after = await inspect();
    const pattern = after.project.patterns.find(p => p.name === 'Reed idea');
    const track = after.project.tracks.find(tr => tr.id === after.project.clips.find(c => c.pattern === pattern.id).track);
    check('one revision adds the notes on a new Track playing the Reed', pattern && track.instrument === reed && after.revision !== before.revision);
    check('the Instruments and the capture are unchanged', JSON.stringify(after.project.instruments) === instrumentsBefore
      && JSON.stringify((await probe('take')).original) === originalNotes && (await probe('take')).events === originalEvents);
    check('Add says what was auditioned', /Variation 1: Reed/.test(await page.locator(`${panel} [data-kb-added]`).textContent()));
    const rendered = await call('render', {project_id: project, wait: true});
    check('the project renders with the chosen Instrument', rendered.state === 'passed', JSON.stringify(rendered).slice(0, 300));
    measurements.render = rendered.timings || null;
    await page.click(`${panel} [data-kb=undo]`);
    await page.waitForFunction(() => /^Undone/.test(document.querySelector('#keyboard-panel [data-kb-message]')?.textContent || ''));
    const undone = await inspect();
    check('undo restores the previous score as a new revision', !undone.project.patterns.some(p => p.name === 'Reed idea') && !undone.project.tracks.some(tr => tr.id === track.id));

    // ---- A library-less incompatible handoff is stated before commit: the Lead variation on the Whistle Track.
    await page.check(`${panel} input[name=take-use][value="${v2}"]`);
    await page.selectOption(`${panel} [data-kb-form=prepare] select[name=target]`, {index: 0});
    await page.click(`${panel} [data-kb-form=prepare] button`);
    await page.waitForSelector(`${panel} [data-kb-plan]`);
    check('a target playing another Instrument is stated before Add', /but the notes will play on Whistle/.test(await page.locator(`${panel} [data-kb-plan]`).textContent()));
    await page.click(`${panel} [data-kb=discard-plan]`);

    // ---- Removing a variation releases its audio.
    const bytesBefore = (await probe('take')).bytes;
    await page.click(`${panel} [data-take-realization="${v2}"] [data-take=variation-remove]`);
    t = await probe('take');
    check('removing a variation releases its audio and resets the choice', t.variations.length === 1 && t.bytes < bytesBefore && t.use === 'capture');
    check('the capture still holds the notes as played', JSON.stringify(t.original) === originalNotes && t.events === originalEvents);
    check('nothing left the Mia origin', !foreign.length, foreign.join(' '));
    check('no page errors', !errors.length, errors.join(' | '));
  } catch (error) {
    measurements.at_failure = await probe('take').then(t => t && t.variations.map(v => ({id: v.id, mode: v.mode, state: v.state, error: v.error, octave: v.octave, velocity: v.velocity, rev: v.audio?.rev}))).catch(() => null);
    measurements.message = await page.locator(`${panel} [data-take-message]`).textContent().catch(() => '');
    throw error;
  } finally {
    const failed = results.filter(r => !r.ok);
    console.log(JSON.stringify({viewport: `${width}x${height}`, theme, passed: results.length - failed.length, failed: failed.length, measurements, results: results.filter(r => !r.ok)}, null, 2));
    if (!failed.length) console.log(`${results.length} checks passed`);
    await browser.close();
  }
}
main().catch(error => { console.error(error.message); process.exit(1); });
