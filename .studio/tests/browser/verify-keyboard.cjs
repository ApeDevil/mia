// SPDX-License-Identifier: GPL-3.0-or-later
// Musical keyboard (#37) browser check on original synthetic material. Covers: the Studio Keyboard workspace; musical
// mode off by default and never taking keys from text fields or shortcuts; note on/off, chords, auto-repeat, sustain,
// register and dynamics; the audition's actual signal (analyser peaks at the played fundamentals); bounded voices with
// stealing; release on Escape, focus loss, leaving the workspace and All notes off; held notes across a mapping change;
// the LYNXtone profile on the synthetic split layout; a locally imported layout with duplicate, unreadable and
// reserved codes, and calibration; capture with chords, rests and sustain; preview; performed timing through a Tempo
// Map; one exact-revision commit and undo; a stale prepared plan that writes nothing; and a project without an
// Instrument. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-keyboard.cjs
// It creates projects titled "Keyboard <time>" and "Keyboard empty <time>".
const fs = require('node:fs');
const os = require('node:os');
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
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .01, decay: .05, sustain: .8, release: .2}), node('vca', 'vca'), node('out', 'amplitude', {level: .25})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  // Main-thread long tasks, for the responsiveness of capture editing and playback (#52).
  await context.addInitScript(() => { globalThis.__longTasks = []; try { new PerformanceObserver(list => { for (const e of list.getEntries()) globalThis.__longTasks.push(e.duration); }).observe({type: 'longtask', buffered: false}); } catch {} });
  const page = await context.newPage();
  const errors = [], requests = [], foreign = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409)/.test(message.text())) errors.push(message.text()); });
  context.on('request', request => {
    const url = new URL(request.url());
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== origin) foreign.push(request.url());
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    requests.push({path: url.pathname, operation});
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
  const message = () => page.locator(`${panel} [data-kb-message]`).textContent();
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator(panel).screenshot({path: path.join(screenshots, `keyboard-${width}x${height}-${theme}-${name}.png`)});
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
  const selectProfile = async id => { await page.selectOption(`${panel} [name=profile]`, id); await page.waitForFunction(id => globalThis.miaKeyboardProbe.profile() === id, id); };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Keyboard ${stamp}`, kind: 'composition', schema_version: 2})).project;
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4, binding: {policy: 'steal'}})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Keys'}})).changed.id;
    await act('section_append', {name: 'Room', duration: 28});
    await act('tempo_point_set', {beat: 4, bpm: 150});

    // ---- The workspace.
    await page.goto(`${appURL}#studio?view=Keyboard&project=${project}`);
    await page.waitForSelector(`${panel} [data-kb-diagram]`);
    check('Studio offers a Keyboard workspace', await page.locator('[data-action=studio-mode][data-value=Keyboard][aria-pressed=true]').count() === 1);
    check('musical keys are off by default', (await page.locator(`${panel} [data-kb-mode]`).getAttribute('data-kb-mode')) === 'off');
    check('the scales come from the knowledge collection', /knowledge collection/.test(await page.locator('#inspector').textContent())
      && requests.some(r => r.operation === 'knowledge_scales'));
    check('the audition is named as not the Instrument', /not the assigned Instrument/.test(await page.locator('#inspector [data-kb-sound]').textContent()));
    const actions = await probe('actions');
    check('piano rows map Z, C and B to C4, E4 and G4', [actions.KeyZ.key, actions.KeyC.key, actions.KeyB.key].join() === '60,64,67');
    check('the diagram labels notes and host keys', (await page.locator(`${panel} [data-kb-key=KeyZ] .kb-note`).textContent()) === 'C4'
      && (await page.locator(`${panel} [data-kb-key=KeyZ] .kb-code`).textContent()).length > 0);
    await page.keyboard.down('KeyZ'); await page.keyboard.up('KeyZ');
    check('with musical keys off, keys play nothing', (await probe('stats')).started === 0);
    await shot('off');

    // ---- Notes and chords with the actual signal.
    await enable();
    check('musical mode is visible on the page', await page.evaluate(() => document.body.classList.contains('musical-keys')));
    const opsBefore = requests.filter(r => r.path === '/api/operation').length;
    for (const code of ['KeyZ', 'KeyC', 'KeyB']) await page.keyboard.down(code);
    await settle(350);
    check('a chord holds three notes', (await probe('held')).map(n => n.key).join() === '60,64,67');
    check('the chord is named', (await page.locator(`${panel} [data-kb-chord]`).textContent()) === 'C');
    check('three voices sound', await probe('voices') === 3);
    const chordLevels = await levels([hz(60), hz(64), hz(67), hz(57), hz(66)]);
    measurements.chord_levels_db = chordLevels.map(v => Math.round(v));
    check('the audition sounds C4, E4 and G4 (analyser peaks)', chordLevels.slice(0, 3).every(v => v > -70), chordLevels);
    check('and not A3 or F♯4', chordLevels.slice(3).every(v => v < Math.min(...chordLevels.slice(0, 3)) - 20), chordLevels);
    check('the held keys are highlighted', await page.locator(`${panel} [data-kb-key].held`).count() === 3);
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', {code: 'KeyZ', key: 'z', repeat: true, bubbles: true})));
    check('auto-repeat starts no note', (await probe('stats')).started === 3);
    for (const code of ['KeyZ', 'KeyC', 'KeyB']) await page.keyboard.up(code);
    await settle(400);
    check('releasing the keys ends every note', (await probe('held')).length === 0 && await probe('sounding') === 0);
    const silence = await levels([hz(60), hz(64), hz(67)]);
    check('the release fades to silence', silence.every(v => v < -90), silence);
    check('playing made no Core request', requests.filter(r => r.path === '/api/operation').length === opsBefore);
    const latency = await probe('latency');
    measurements.event_to_scheduled_ms = latency.handled_ms;
    measurements.audio_buffer_ms = latency.base_ms;
    measurements.output_latency_ms = latency.output_ms;
    check('input to scheduled sound is measured and short', latency.handled_ms !== null && latency.handled_ms < 50, JSON.stringify(latency));

    // ---- Sustain, register and dynamics.
    await page.keyboard.down('Space');
    await page.keyboard.down('KeyZ'); await page.keyboard.up('KeyZ');
    await settle();
    check('sustain keeps a released note sounding', (await probe('sustained')).join() === '60' && await probe('voices') === 1);
    check('Space is sustain, not the transport', (await page.locator(`${panel} [data-kb-sustain]`).textContent()) === 'Sustain on');
    await page.keyboard.up('Space');
    await settle();
    check('lifting sustain releases it', (await probe('sustained')).length === 0 && await probe('voices') === 0);
    await page.keyboard.down('KeyZ');
    await page.keyboard.down('ArrowRight'); await page.keyboard.up('ArrowRight');
    check('the octave control moves the mapping', (await probe('actions')).KeyZ.key === 72);
    check('the held note keeps its pitch', (await probe('held')).map(n => n.key).join() === '60');
    await page.keyboard.up('KeyZ');
    check('releasing after the change ends the held note', (await probe('held')).length === 0);
    await page.keyboard.down('ArrowLeft'); await page.keyboard.up('ArrowLeft');
    await page.keyboard.down('ArrowUp'); await page.keyboard.up('ArrowUp');
    await page.keyboard.down('KeyZ'); await page.keyboard.up('KeyZ');
    check('dynamics are named settings that change velocity', (await probe('stats')).log.at(-1).velocity === 96 && (await probe('settings')).dynamics === 4);
    await page.keyboard.down('ArrowDown'); await page.keyboard.up('ArrowDown');

    // ---- Shortcuts, release paths and voice bounds.
    await page.keyboard.down('KeyZ');
    await page.keyboard.press('Control+KeyX');
    check('Ctrl shortcuts are not notes', (await probe('held')).length === 1);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    check('focus loss releases every note', (await probe('held')).length === 0 && await probe('voices') === 0 && /Focus left/.test(await message()));
    await page.keyboard.up('KeyZ');
    const many = ['KeyZ', 'KeyS', 'KeyX', 'KeyD', 'KeyC', 'KeyV', 'KeyG', 'KeyB', 'KeyH', 'KeyN', 'KeyJ', 'KeyM', 'KeyQ', 'Digit2', 'KeyW', 'Digit3', 'KeyE', 'KeyR', 'Digit5', 'KeyT'];
    const stolenBefore = (await probe('stats')).stolen;
    for (const code of many) await page.keyboard.down(code);
    await settle();
    check('20 held keys stay within 16 voices', await probe('voices') === 16 && (await probe('held')).length === 20);
    check('the oldest voices are stolen', (await probe('stats')).stolen - stolenBefore === 4);
    check('voice use is shown', /16\/16 voices/.test(await page.locator(`${panel} [data-kb-voices]`).textContent()));
    await page.click(`${panel} [data-kb=panic]`);
    await settle();
    check('All notes off releases everything', (await probe('held')).length === 0 && await probe('sounding') === 0);
    for (const code of many) await page.keyboard.up(code);
    await page.keyboard.down('KeyZ');
    await page.keyboard.press('Escape');
    check('Escape leaves musical mode and releases notes', (await page.locator(`${panel} [data-kb-mode]`).getAttribute('data-kb-mode')) === 'off'
      && (await probe('held')).length === 0 && !(await page.evaluate(() => document.body.classList.contains('musical-keys'))));
    await page.keyboard.up('KeyZ');

    // ---- Pointer audition.
    const box = await page.locator(`${panel} [data-kb-key=KeyC] rect`).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    check('pressing a displayed key plays it', (await probe('held')).map(n => n.key).join() === '64');
    await page.mouse.up();
    check('releasing the pointer ends it', (await probe('held')).length === 0);

    // ---- LYNXtone on the synthetic split layout.
    await selectProfile('lynxtone-split-demo');
    await enable();
    for (const code of ['KeyF', 'KeyD', 'KeyS', 'KeyA']) await page.keyboard.down(code);
    await settle();
    check('LYNXtone home keys play C3 E3 G3 B3', (await probe('held')).map(n => n.key).join() === '48,52,55,59');
    check('and are named Cmaj7', (await page.locator(`${panel} [data-kb-chord]`).textContent()) === 'Cmaj7');
    for (const code of ['KeyF', 'KeyD', 'KeyS', 'KeyA']) await page.keyboard.up(code);
    for (const code of ['KeyR', 'KeyE', 'KeyW']) await page.keyboard.down(code);
    check('the reach keys give D minor', (await page.locator(`${panel} [data-kb-chord]`).textContent()) === 'Dm');
    for (const code of ['KeyR', 'KeyE', 'KeyW']) await page.keyboard.up(code);
    check('home keys are marked', await page.locator(`${panel} [data-kb-key].home`).count() === 8);
    await page.selectOption(`${panel} [name=root]`, '7');
    await page.selectOption(`${panel} [name=scale]`, 'natural-minor');
    for (const code of ['KeyJ', 'KeyK', 'KeyL']) await page.keyboard.down(code);
    check('in G minor the right hand plays G minor at its own register', (await probe('held')).map(n => n.key).join() === '67,70,74'
      && (await page.locator(`${panel} [data-kb-chord]`).textContent()) === 'Gm');
    for (const code of ['KeyJ', 'KeyK', 'KeyL']) await page.keyboard.up(code);
    check('the controller key is not written to the project', (await inspect()).project.key === (await call('project', {project_id: project})).project.key);
    await page.selectOption(`${panel} [name=root]`, '0');
    await page.selectOption(`${panel} [name=scale]`, 'major');
    await shot('lynxtone');

    // ---- An imported layout: duplicates, unreadable switches, reserved codes, calibration.
    const layoutFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mia-keyboard-')), 'board.json');
    fs.writeFileSync(layoutFile, JSON.stringify({format: 'mia-keyboard-layout/1', id: 'synthetic-board', name: 'Synthetic board', origin: 'test fixture', keys: [
      {id: 'Li', x: 3, y: 1, hand: 'left', finger: 'index', role: 'home', code: 'KeyU'},
      {id: 'Lm', x: 2, y: 1, hand: 'left', finger: 'middle', role: 'home', code: 'Digit0'},
      {id: 'Lr', x: 1, y: 1, hand: 'left', finger: 'ring', role: 'home', code: 'Digit0'},
      {id: 'Lp', x: 0, y: 1.5, hand: 'left', finger: 'pinky', role: 'home', emits: 'mouse'},
      {id: 'Lt', x: 3.5, y: 3, hand: 'left', finger: 'thumb', comfort: 1, code: 'Escape'}]}));
    await page.setInputFiles(`${panel} [data-kb-import=layout]`, layoutFile);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.profile() === 'lynxtone-synthetic-board');
    const diagnosis = await page.locator(`#inspector [data-kb-diagnostics]`).textContent();
    check('diagnostics name the duplicate, the unreadable and the reserved switch', /Digit0 is sent by Lm, Lr/.test(diagnosis) && /Lp sends no key the browser can read \(it sends a mouse button\)/.test(diagnosis)
      && /Lt sends Escape/.test(diagnosis), diagnosis);
    check('the imported layout stays in the browser', !requests.some(r => r.path === '/api/operation' && /layout/.test(r.operation)));
    await page.click(`${panel} [data-kb=calibrate]`);
    await page.waitForSelector(`${panel} [data-kb-calibrating]`);
    const calibrationOrder = [];
    for (const code of ['KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Space']) {
      calibrationOrder.push(await page.locator(`${panel} [data-kb-calibrating]`).getAttribute('data-kb-calibrating').catch(() => null));
      await page.keyboard.press(code);
    }
    check('calibration walks every used switch', calibrationOrder.length === 5 && !(await page.locator(`${panel} [data-kb-calibrating]`).count()), calibrationOrder.join());
    check('after calibration the layout is usable', /Usable/.test(await page.locator(`#inspector [data-kb-diagnostics] summary`).textContent()));
    await enable();
    for (const code of ['KeyJ', 'KeyK', 'KeyL', 'Semicolon']) await page.keyboard.down(code);
    check('the calibrated switches play the LYNXtone home chord', (await probe('held')).map(n => n.key).join() === '48,52,55,59');
    for (const code of ['KeyJ', 'KeyK', 'KeyL', 'Semicolon']) await page.keyboard.up(code);
    await page.click(`#inspector [data-kb=remove-layout]`);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.profile() === 'piano');

    // ---- An irregular device layout (#50): Vial keymap import, survey, one event per switch, persistence.
    const fixtures = await import(path.join(__dirname, 'keyboard-fixtures.mjs'));
    const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-keyboard-device-'));
    const deviceFile = path.join(fixtureDir, 'irregular.json'), keymapFile = path.join(fixtureDir, 'irregular.vil');
    fs.writeFileSync(deviceFile, JSON.stringify(fixtures.irregularLayout()));
    fs.writeFileSync(keymapFile, JSON.stringify(fixtures.irregularKeymap()));
    // The LYNX v4 layout is built in (published by the owner): it is offered without an import and waits for a keymap.
    check('the LYNX v4 layout is built in under LYNX devices', (await page.locator(`${panel} [name=profile] optgroup[label="LYNX devices"] option[value=lynxtone-lynx-v4]`).count()) === 1);
    await selectProfile('lynxtone-lynx-v4');
    check('the built-in LYNX v4 draws its 64 switches and needs no import', await page.locator(`${panel} [data-kb-key]`).count() === 64
      && (await page.locator('#inspector [data-kb-kind]').getAttribute('data-kb-kind')) === 'device'
      && await page.locator(`${panel} [data-kb-warning]`).count() === 0 && await page.locator('#inspector [data-kb=remove-layout]').count() === 0);
    await enable();
    for (const code of ['KeyA', 'KeyE', 'KeyI', 'KeyC']) await page.keyboard.down(code);
    check('the LYNXgram left home keys play the LYNXtone home chord', (await probe('held')).map(n => n.key).join() === '48,52,55,59');
    for (const code of ['KeyA', 'KeyE', 'KeyI', 'KeyC']) await page.keyboard.up(code);
    // A capture on the LYNX v4 opens the same editor (#52): the left home chord, then the right index home key.
    await page.click(`${panel} [data-kb=capture-start]`);
    for (const code of ['KeyA', 'KeyE', 'KeyI', 'KeyC']) await page.keyboard.down(code);
    await settle(200);
    for (const code of ['KeyA', 'KeyE', 'KeyI', 'KeyC']) await page.keyboard.up(code);
    await settle(100);
    await page.keyboard.down('KeyH'); await settle(150); await page.keyboard.up('KeyH');
    await page.click(`${panel} [data-kb=capture-stop]`);
    await page.waitForSelector(`${panel} [data-kb-take] [data-take-lane=notes]`);
    const lynxTake = await probe('take');
    check('a LYNX v4 capture opens the capture editor with its notes', lynxTake.original.map(n => n.key).sort((a, b) => a - b).join() === '48,52,55,59,60'
      && await page.locator(`${panel} [data-kb-take] [data-note]:not(.ghost)`).count() === 5, JSON.stringify(lynxTake.original.map(n => n.key)));
    await page.click(`${panel} [data-kb-take] [data-take=discard]`);
    check('an unedited capture is discarded without asking', (await probe('take')) === null);
    await page.keyboard.press('Escape');
    await selectProfile('piano');
    await page.setInputFiles(`${panel} [data-kb-import=layout]`, deviceFile);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.profile() === 'lynxtone-irregular-split');
    check('every switch of the device is drawn, mapped or not', await page.locator(`${panel} [data-kb-key]`).count() === 57
      && await page.locator(`${panel} [data-kb-key].idle`).count() === 33 && await page.locator(`${panel} .kb-module`).count() === 4);
    check('the device is named as a device and the demo as a demo', (await page.locator('#inspector [data-kb-kind]').getAttribute('data-kb-kind')) === 'device'
      && /not a real device/.test(await page.locator(`${panel} [name=profile] option[value=lynxtone-split-demo]`).evaluate(o => o.parentElement.label))
      && (await page.locator(`${panel} [name=profile] optgroup[label="Devices in this browser"] option`).count()) === 1);
    check('before binding, the device asks for a keymap or calibration', await page.locator(`${panel} [data-kb-warning]`).count() === 1);
    await page.setInputFiles('#inspector [data-kb-import=keymap]', keymapFile);
    await page.waitForFunction(() => /^Bound 39 switches/.test(document.querySelector('#keyboard-panel [data-kb-message]')?.textContent || ''));
    const surveyText = await page.locator('#inspector [data-kb-survey]').textContent();
    check('the inspector counts every switch by what it sends', /57 switches · 37 send a readable key/.test(surveyText) && /2 layer/.test(surveyText) && /1 mouse/.test(surveyText)
      && /2 modified/.test(surveyText) && /2 reserved/.test(surveyText), surveyText);
    check('the shared code of two used switches is named', /Digit0 is sent by .*R(p|r)3, R(r|p)3/.test(await page.locator('#inspector [data-kb-diagnostics]').textContent()));
    check('unreadable switches show what they send', (await page.locator(`${panel} [data-kb-key="L-thumb-c"] .kb-code`).textContent()) === 'layer'
      && (await page.locator(`${panel} [data-kb-key="R-wheel"] .kb-code`).textContent()) === 'custom');
    await enable();
    await page.keyboard.down('KeyF');
    check('one host event plays only its switch: the used switch wins a shared code', JSON.stringify(await probe('held')) === JSON.stringify([{key: 48, velocity: 80}])
      && await page.locator(`${panel} [data-kb-key].held`).count() === 1 && await page.locator(`${panel} [data-kb-key="L-index-home"].held`).count() === 1
      && await probe('selected') === 'L-index-home');
    check('the inspector shows the pressed switch', /Li2/.test(await page.locator('#inspector [data-kb-selected]').textContent())
      && /KeyF/.test(await page.locator('#inspector [data-kb-selected]').textContent()));
    for (const code of ['KeyD', 'KeyS', 'KeyU', 'KeyI', 'KeyO']) await page.keyboard.down(code);
    await settle();
    check('a two-hand chord holds six notes on six switches', (await probe('held')).map(n => n.key).join() === '48,52,55,62,65,69'
      && await page.locator(`${panel} [data-kb-key].held`).count() === 6);
    for (const code of ['KeyD', 'KeyS']) await page.keyboard.up(code);
    check('releasing two keys keeps the other four', (await probe('held')).length === 4 && await page.locator(`${panel} [data-kb-key].held`).count() === 4);
    await page.keyboard.down('Space');
    check('an unranked thumb (Space) is not a control on this device', !(await probe('sustained')).length && !(await page.locator(`${panel} [data-kb-sustain]`).textContent()).includes('on'));
    await page.keyboard.up('Space');
    for (const code of ['KeyF', 'KeyU', 'KeyI', 'KeyO']) await page.keyboard.up(code);
    await settle();
    check('every note ends with its key', (await probe('held')).length === 0 && await probe('voices') === 0);
    await page.keyboard.press('Escape');
    await page.click(`${panel} [data-kb=zoom][data-value="1"]`);
    check('the diagram can be enlarged inside its own scroller', (await page.locator(`${panel} [data-kb-diagram]`).getAttribute('data-kb-zoom')) === '1.25'
      && await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await page.click(`${panel} [data-kb=zoom][data-value="0"]`);
    await shot('device');
    // Persistence: after a reload the device, its keymap binding and the profile are still selected.
    await page.reload();
    await page.waitForSelector(`${panel} [data-kb-diagram]`);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe?.profile() === 'lynxtone-irregular-split');
    check('after a restart the device stays selected with its keymap', (await probe('codes')).KeyF === 'L-index-home' && /keymap from irregular\.vil/.test(await page.locator('#inspector [data-kb-survey]').textContent()));
    check('no horizontal shell overflow', await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    const toolbarNames = await page.locator(`${panel} .kb-toolbar button, ${panel} .kb-toolbar label.kb-file`).evaluateAll(nodes => nodes.map(n => [n.querySelector('svg.icon') ? 'icon' : '', n.textContent.trim()]));
    check('primary actions carry an icon and a visible label', toolbarNames.length >= 4 && toolbarNames.every(([glyph, text]) => glyph && text), JSON.stringify(toolbarNames));
    await page.click('#inspector [data-kb=remove-layout]');
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.profile() === 'piano');
    check('removing the device forgets its calibration', !(await page.evaluate(() => localStorage.getItem('mia:keyboard-binding-notes'))).includes('irregular-split'));

    // ---- Capture a performed idea: chord with sustain, rests, a melody, varied dynamics.
    await enable();
    const scoreBefore = (await inspect()).revision;
    await page.click(`${panel} [data-kb=capture-start]`);
    await page.waitForSelector(`${panel} [data-kb=capture-stop]`);
    const badge = await page.locator(`${panel} [data-kb-recording]`).evaluate(n => ({cls: n.className, before: getComputedStyle(n, '::before').content, text: n.textContent}));
    check('capturing shows a running recording indicator, not an error', /\blive\b/.test(badge.cls) && !/\berror\b/.test(badge.cls) && !/Error/.test(badge.before + badge.text), JSON.stringify(badge));
    const tap = async (codes, holdMs, gapMs) => { for (const c of codes) await page.keyboard.down(c); await settle(holdMs); for (const c of codes) await page.keyboard.up(c); await settle(gapMs); };
    await settle(200);
    await page.keyboard.down('Space');
    await tap(['KeyZ', 'KeyC', 'KeyB'], 300, 150);
    await page.keyboard.up('Space');
    await settle(200);
    await page.keyboard.press('ArrowUp');                 // louder for the melody
    await tap(['KeyQ'], 150, 400);
    await tap(['KeyW'], 150, 100);
    await tap(['KeyE'], 300, 50);
    await page.click(`${panel} [data-kb=capture-stop]`);
    await page.waitForSelector(`${panel} [data-kb-capture]`);
    const captured = await probe('capture');
    check('the capture keeps 6 notes with the chord together', captured.notes.length === 6 && Math.max(...captured.notes.slice(0, 3).map(n => n.onset)) - captured.notes[0].onset < 0.02,
      JSON.stringify(captured.notes));
    check('sustain lengthened the chord and is reported', captured.report.pedal === 1 && captured.report.extended === 3);
    check('rests are kept between the melody notes', captured.notes[4].onset - captured.notes[3].offset > 0.05);
    check('varied dynamics are kept', captured.notes[3].velocity > captured.notes[0].velocity);
    check('capturing wrote nothing', (await inspect()).revision === scoreBefore);
    const opsBeforeEditing = requests.filter(r => r.path === '/api/operation').length;   // after this check's own request
    await page.evaluate(() => { globalThis.__longTasks.length = 0; });

    // ---- The capture editor appears below the keyboard at once (#52).
    const takeBox = `${panel} [data-kb-take]`;
    const take = () => probe('take');
    check('Stop reveals the capture editor below the keyboard', await page.locator(takeBox).isVisible()
      && (await page.locator(takeBox).boundingBox()).y > (await page.locator(`${panel} [data-kb-diagram]`).boundingBox()).y);
    check('the notes are shown at once as a piano roll', await page.locator(`${takeBox} [data-take-lane=notes] [data-note]:not(.ghost)`).count() === 6);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.take()?.audio.original, null, {timeout: 10000});
    let state = await take();
    const original = state.original, eventCount = state.events;
    measurements.preview_render_ms = state.audio.original.ms;
    check('the original waveform is drawn from rendered audio', await page.locator(`${takeBox} .take-wave.original`).count() === 1 && state.audio.original.peak > 0.05
      && state.audio.original.duration >= state.length);
    const [chord, q, w] = [original[0], original[3], original[4]];
    const sounding = await page.evaluate(([a, b]) => globalThis.miaKeyboardProbe.take().rms('original', a, b), [chord.onset + 0.05, chord.onset + 0.25]);
    const rest = await page.evaluate(([a, b]) => globalThis.miaKeyboardProbe.take().rms('original', a, b), [q.end + 0.2, w.onset - 0.01]);
    check('the audio sounds with the notes and rests between them', sounding > 0.01 && rest < sounding / 20, JSON.stringify({sounding, rest}));

    // Geometry helpers: seconds to page x on the take timeline, keys to page y in the note lane.
    const scroller = `${takeBox} [data-take-scroll]`;
    const xAt = async seconds => { const box = await page.locator(scroller).boundingBox(); const s = await take(); const left = await page.locator(scroller).evaluate(n => n.scrollLeft); return box.x + seconds * s.scale - left; };
    const noteBox = id => page.locator(`${takeBox} [data-note="${id}"]:not(.ghost) .take-body`).boundingBox();
    const ops = () => requests.filter(r => r.path === '/api/operation').length;

    // Play, seek on the ruler, select a passage, loop it.
    await page.click(`${takeBox} [data-take=play]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active() && globalThis.miaPlaybackProbe.context()?.kind === 'Keyboard capture');
    await settle(400);
    const moved = await page.locator(`${takeBox} [data-take-playhead]`).evaluate(n => n.style.transform);
    check('Play runs the shared transport with a moving playhead', /translateX\((?!0px)/.test(moved) && (await probe('take')).ours, moved);
    await page.click(`${takeBox} [data-take=play]`);
    const ruler = await page.locator(`${takeBox} [data-take-ruler]`).boundingBox();
    await page.mouse.click(await xAt(q.onset), ruler.y + ruler.height / 2);
    await page.waitForFunction(at => Math.abs(globalThis.miaPlaybackProbe.time() - at) < 0.03, q.onset);
    check('clicking the ruler seeks the transport', true);
    const lane = await page.locator(`${takeBox} [data-take-lane=notes]`).boundingBox();
    // Drag across empty space of the note lane, below the lowest note, to select the passage of Q and W.
    await page.mouse.move(await xAt(q.onset - 0.05), lane.y + lane.height - 3);
    await page.mouse.down(); await page.mouse.move(await xAt(w.end + 0.02), lane.y + lane.height - 3, {steps: 6}); await page.mouse.up();
    state = await take();
    check('dragging across the notes selects a passage and the notes in it', state.range && state.selection.join() === [q.id, w.id].join(), JSON.stringify([state.range, state.selection]));
    await page.click(`${takeBox} [data-take=loop]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.context()?.loop && globalThis.miaPlaybackProbe.active());
    await settle(Math.ceil((state.range.end - state.range.start) * 1000 * 1.6) + 200);
    const looped = await page.evaluate(() => ({time: globalThis.miaPlaybackProbe.time(), deck: globalThis.miaPlaybackProbe.deck()}));
    check('the passage loops on the transport', looped.deck.stats.iterations >= 2 && looped.time >= state.range.start - 0.01 && looped.time <= state.range.end + 0.01, JSON.stringify(looped));
    await page.click(`${takeBox} [data-take=stop]`);
    check('playback and selection made no request', ops() === opsBeforeEditing, JSON.stringify(requests.filter(r => r.path === '/api/operation').slice(opsBeforeEditing)));

    // Edits: cut the passage (closing the gap), undo/redo, move and resize a note, duplicate, set a velocity.
    await page.click(`${takeBox} [data-take=cut]`);
    state = await take();
    const passage = looped && (await page.evaluate(() => globalThis.miaPlaybackProbe.context().range)) || null;
    check('cutting the passage removes its notes and closes the gap', state.notes.length === 4 && state.edited && passage
      && Math.abs(state.notes.find(n => n.id === original[5].id).onset - (original[5].onset - (passage.end - passage.start))) < 1e-4, JSON.stringify([passage, state.notes.map(n => [n.id, n.onset])]));
    await page.click(`${takeBox} [data-take=undo]`);
    check('undo restores the cut notes', (await take()).notes.length === 6);
    await page.click(`${takeBox} [data-take=redo]`);
    check('redo cuts again', (await take()).notes.length === 4);
    const last = original[5].id;
    let nb = await noteBox(last);
    const before = (await take()).notes.find(n => n.id === last);
    const row = nb.height + 1;
    await page.mouse.move(nb.x + nb.width / 2, nb.y + nb.height / 2);
    await page.mouse.down(); await page.mouse.move(nb.x + nb.width / 2 + 0.2 * (await take()).scale, nb.y + nb.height / 2 - row, {steps: 8}); await page.mouse.up();
    let after = (await take()).notes.find(n => n.id === last);
    check('dragging a note moves it in time and pitch as one edit', Math.abs(after.onset - before.onset - 0.2) < 0.02 && after.key === before.key + 1 && Math.abs((after.end - after.onset) - (before.end - before.onset)) < 1e-6,
      JSON.stringify([before, after]));
    nb = await noteBox(last);
    await page.mouse.move(nb.x + nb.width - 1, nb.y + nb.height / 2);
    await page.mouse.down(); await page.mouse.move(nb.x + nb.width - 1 + 0.1 * (await take()).scale, nb.y + nb.height / 2, {steps: 6}); await page.mouse.up();
    const resized = (await take()).notes.find(n => n.id === last);
    check('dragging its end changes the key length', Math.abs((resized.release - resized.onset) - (after.release - after.onset) - 0.1) < 0.02, JSON.stringify([after, resized]));
    await page.click(`${takeBox} [data-take=duplicate]`);
    state = await take();
    const copy = state.notes.find(n => n.id === state.selection[0]);
    check('duplicating copies the selection after it', state.notes.length === 5 && copy && copy.id !== last && copy.key === resized.key && Math.abs(copy.onset - resized.end) < 1e-6);
    await page.fill(`${takeBox} [data-take-form=note] [name=velocity]`, '40');
    await page.click(`${takeBox} [data-take-form=note] button`);
    check('a precise velocity applies to the selected note', (await take()).notes.find(n => n.id === copy.id).velocity === 40);
    check('the recorded events are unchanged by editing', (await take()).events === eventCount && JSON.stringify((await take()).original) === JSON.stringify(original));
    check('editing made no request', ops() === opsBeforeEditing);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.take().preview === 'current', null, {timeout: 10000});
    state = await take();
    check('the edited audio is rendered from the current edit', state.audio.edited.rev === state.rev && await page.locator(`${takeBox} .take-wave.edited`).count() === 1);
    const copyRms = await page.evaluate(([a, b]) => globalThis.miaKeyboardProbe.take().rms('edited', a, b), [copy.onset + 0.02, copy.onset + 0.1]);
    check('the edited audio sounds where the copied note now is', copyRms > 0.003, String(copyRms));
    measurements.edited_preview_ms = state.audio.edited.ms;
    measurements.longest_task_while_editing_ms = Math.max(0, ...await page.evaluate(() => globalThis.__longTasks));
    measurements.heap_mb = await page.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null);
    check('editing and playback keep the page responsive (no task over 200 ms)', measurements.longest_task_while_editing_ms < 200, String(measurements.longest_task_while_editing_ms));

    // Compare: original and edited on one deck; switching only changes the monitor gains.
    await page.click(`${takeBox} [data-take=play]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active());
    const decksBefore = (await take()).stats.decks;
    await page.check(`${takeBox} input[name=take-hear][value=original]`);
    await settle(150);
    const gains = (await page.evaluate(() => globalThis.miaPlaybackProbe.deck())).gains;
    check('comparing switches lanes without restarting playback', gains.original > 0.5 && gains.edited < 0.05 && (await take()).stats.decks === decksBefore && await page.evaluate(() => globalThis.miaPlaybackProbe.active()), JSON.stringify(gains));
    await page.check(`${takeBox} input[name=take-hear][value=edited]`);
    await page.click(`${takeBox} [data-take=stop]`);

    // Capturing again keeps edited notes unless the artist confirms.
    await page.click(`${panel} [data-kb=capture-start]`);
    await page.waitForSelector(`${takeBox} [data-take-confirm=replace]`);
    await page.click(`${takeBox} [data-take=confirm-no]`);
    check('capture again asks before replacing edited notes', !(await probe('recording')) && (await take()).edited);
    await shot('take');

    // ---- Typing into the placement form while musical keys are on types text.
    await page.fill(`${panel} [name=anchor]`, '');
    const startedBefore = (await probe('stats')).started;
    await page.locator(`${panel} [name=anchor]`).focus();
    await page.keyboard.type('2');
    check('a text field takes its keys, not the music', (await page.locator(`${panel} [name=anchor]`).inputValue()) === '2' && (await probe('stats')).started === startedBefore);
    await page.locator(`${panel} [name=name]`).fill('Played idea');
    await page.selectOption(`${panel} [name=target]`, `track:${track}`);
    check('the edited notes are the default material', (await page.locator(`${panel} [name=source]`).inputValue()) === 'edited');
    await page.click(`${panel} [data-kb-form=prepare] button`);
    await page.waitForSelector(`${panel} [data-kb-plan]`);
    let planned = await probe('plan');
    const editedNotes = (await probe('capture')).notes;
    const revision = (await inspect()).revision;
    // Expected beats: performed seconds from beat 2 through the Tempo Map (96 BPM to beat 4, then 150 BPM).
    const anchor = (await call('time_convert', {project_id: project, revision, positions: [{beat: 2}]})).positions[0].seconds;
    const expected = (await call('time_convert', {project_id: project, revision, positions: editedNotes.map(n => ({seconds: anchor + n.onset}))})).positions.map(p => p.beat - 2);
    check('the prepared notes are the edited ones, through the Tempo Map', planned.events.length === 5 && planned.events.every((e, i) => Math.abs(e.beat - expected.slice().sort((a, b) => a - b)[i]) < 1e-5),
      JSON.stringify([planned.events.map(e => e.beat), expected]));
    // An edit after preparing invalidates the plan.
    await page.click(`${takeBox} [data-take=undo]`);
    check('an edit after preparing discards the prepared notes', (await probe('plan')) === null && await page.locator(`${panel} [data-kb-plan]`).count() === 0);
    await page.click(`${takeBox} [data-take=redo]`);
    await page.click(`${panel} [data-kb-form=prepare] button`);
    await page.waitForSelector(`${panel} [data-kb-plan]`);
    // A stale plan: the project changes after preparing.
    await act('section_append', {name: 'More', duration: 4});
    await page.click(`${panel} [data-kb=commit]`);
    await page.waitForFunction(() => /^Nothing was added/.test(document.querySelector('#keyboard-panel [data-kb-message]')?.textContent || ''));
    check('a stale prepared plan writes nothing', (await inspect()).project.patterns.length === 0);
    await page.click(`${panel} [data-kb-form=prepare] button`);
    await page.waitForSelector(`${panel} [data-kb-plan]`);
    planned = await probe('plan');
    const commitStart = Date.now();
    await page.click(`${panel} [data-kb=commit]`);
    await page.waitForSelector(`${panel} [data-kb-added]`, {timeout: 15000});
    measurements.commit_ms = Date.now() - commitStart;
    const after2 = await inspect();
    const pattern = after2.project.patterns.find(p => p.name === 'Played idea');
    check('one Pattern and one Clip were added', pattern && after2.project.clips.filter(c => c.pattern === pattern.id).length === 1);
    check('the added notes are the edited notes', pattern.events.length === 5 && JSON.stringify(pattern.events.map(e => [e.key, e.velocity]).sort()) === JSON.stringify(editedNotes.map(n => [n.key, n.velocity]).sort()),
      JSON.stringify([pattern.events.map(e => [e.key, e.velocity]), editedNotes.map(n => [n.key, n.velocity])]));
    check('the chord is three overlapping notes starting together (performed spread under 0.05 beat)', pattern.events.filter(e => e.beat - pattern.events[0].beat < 0.05).length === 3
      && pattern.events.slice(0, 3).every(e => e.beat + e.duration > pattern.events[2].beat));
    check('the added notes are on the Track', after2.project.clips.find(c => c.pattern === pattern.id).track === track);
    check('rendering on the Instrument is offered', await page.locator(`${panel} [data-kb-added] [data-action=render-project]`).count() === 1);
    const rendered = await call('render', {project_id: project, wait: true});
    check('the project with the edited notes renders on its Instrument', rendered.state === 'passed', JSON.stringify(rendered).slice(0, 200));
    await shot('added');
    await page.click(`${panel} [data-kb=undo]`);
    await page.waitForFunction(() => /^Undone/.test(document.querySelector('#keyboard-panel [data-kb-message]')?.textContent || ''));
    check('undo restores the previous score as a new revision', !(await inspect()).project.patterns.some(p => p.name === 'Played idea'));

    // ---- Leaving the workspace releases everything.
    await enable();
    await page.keyboard.down('KeyZ');
    await page.click('[data-action=studio-mode][data-value=Arrangement]');
    await page.waitForSelector('#arrangement-scroll, .arrangement-scroll');
    check('leaving the workspace releases notes and musical mode', await probe('voices') === 0 && !(await page.evaluate(() => document.body.classList.contains('musical-keys'))));
    await page.keyboard.up('KeyZ');

    // ---- A project without an Instrument: audition works, adding names the path to an Instrument.
    const empty = (await call('create', {title: `Keyboard empty ${stamp}`, kind: 'composition', schema_version: 2})).project;
    await page.goto(`${appURL}#studio?view=Keyboard&project=${empty}`);
    await page.waitForSelector(`${panel} [data-kb-diagram]`);
    await page.waitForFunction(id => document.querySelector('#keyboard-panel') && globalThis.miaKeyboardProbe.capture() === null, empty);
    await enable();
    await page.click(`${panel} [data-kb=capture-start]`);
    await tap(['KeyZ'], 120, 50);
    await page.click(`${panel} [data-kb=capture-stop]`);
    await page.waitForSelector(`${panel} [data-kb-capture]`);
    check('without an Instrument the capture names how to add one', /no Instrument that can play/.test(await page.locator(panel).textContent())
      && await page.locator(`${panel} [data-action=studio-mode][data-value=Editor]`).count() === 1);
    check('each project keeps its own capture', (await probe('take')).original.length === 1);
    // An empty capture shows an empty state.
    await page.click(`${panel} [data-kb=capture-start]`);
    await settle(150);
    await page.click(`${panel} [data-kb=capture-stop]`);
    await page.waitForSelector(`${panel} [data-kb-take-empty]`);
    check('a capture without notes explains itself', /No notes were played/.test(await page.locator(`${panel} [data-kb-take-empty]`).textContent()));
    await page.keyboard.press('Escape');

    // ---- Bounds of the preview: the largest capture (400 notes over ten minutes) renders in bounded time and memory.
    const bound = await page.evaluate(async () => {
      const {renderPreview} = await import('/keyboard-audition.js');
      const notes = Array.from({length: 400}, (_, i) => ({key: 48 + (i * 7) % 36, velocity: 40 + (i % 5) * 20, onset: i * 1.49, end: i * 1.49 + 0.6 + (i % 3) * 0.4}));
      const started = performance.now();
      const audio = await renderPreview(notes, {length: 600});
      return {ms: performance.now() - started, bytes: audio.channels[0].length * 4, duration: audio.duration, peak: audio.peak};
    });
    measurements.max_preview = bound;
    check('the largest capture renders its preview within bounds', bound.ms < 20000 && bound.bytes < 80 * 1024 * 1024 && bound.peak > 0.05 && bound.peak <= 1, JSON.stringify(bound));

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
