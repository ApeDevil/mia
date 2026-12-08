// SPDX-License-Identifier: GPL-3.0-or-later
// Musical keyboard (#37) browser check on original synthetic material. Covers: the Studio Keyboard workspace; musical
// mode off by default and never taking keys from text fields or shortcuts; note on/off, chords, auto-repeat, sustain,
// register and dynamics; the audition's actual signal (analyser peaks at the played fundamentals); bounded voices with
// stealing; release on Escape, focus loss, leaving the workspace and All notes off; held notes across a mapping change;
// the built-in LYNX v4 with LYNXtone and its LYNXgram keymap as the only keyboard; a synthetic changed Vial keymap
// with duplicate, unreadable and reserved codes, calibration and reset; capture with chords, rests and sustain; preview; performed timing through a Tempo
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

    // ---- The workspace: the artist's LYNX v4 is the only keyboard.
    await page.goto(`${appURL}#studio?view=Keyboard&project=${project}`);
    await page.waitForSelector(`${panel} [data-kb-diagram]`);
    check('Studio offers a Keyboard workspace', await page.locator('[data-action=studio-mode][data-value=Keyboard][aria-pressed=true]').count() === 1);
    check('musical keys are off by default', (await page.locator(`${panel} [data-kb-mode]`).getAttribute('data-kb-mode')) === 'off');
    check('the LYNX v4 is the keyboard, with no other profile and no layout import', await probe('profile') === 'lynxtone-lynx-v4'
      && /LYNX v4/.test(await page.locator(`${panel} [data-kb-device]`).textContent())
      && await page.locator(`${panel} [name=profile]`).count() === 0 && await page.locator(`${panel} [data-kb-import=layout]`).count() === 0);
    check('all 64 switches are drawn and the LYNXgram keymap plays without an import', await page.locator(`${panel} [data-kb-key]`).count() === 64
      && (await page.locator('#inspector [data-kb-kind]').getAttribute('data-kb-kind')) === 'device' && await page.locator(`${panel} [data-kb-warning]`).count() === 0);
    check('the scales come from the knowledge collection', /knowledge collection/.test(await page.locator('#inspector').textContent())
      && requests.some(r => r.operation === 'knowledge_scales'));
    check('the audition is named as not the Instrument', /not the assigned Instrument/.test(await page.locator('#inspector [data-kb-sound]').textContent()));
    const actions = await probe('actions');
    check('LYNXtone left home keys (A E I C) map to C3 E3 G3 B3', ['Li2', 'Lm2', 'Lr2', 'Lp2'].map(id => `${actions[id].code}:${actions[id].key}`).join() === 'KeyA:48,KeyE:52,KeyI:55,KeyC:59');
    check('the diagram labels notes and host keys', (await page.locator(`${panel} [data-kb-key=Li2] .kb-note`).textContent()) === 'C3'
      && (await page.locator(`${panel} [data-kb-key=Li2] .kb-code`).textContent()).length > 0);
    check('home keys are marked and thumbs play nothing', await page.locator(`${panel} [data-kb-key].home`).count() === 8
      && !Object.keys(actions).some(id => /^[LR]t/.test(id)));
    await page.keyboard.down('KeyA'); await page.keyboard.up('KeyA');
    check('with musical keys off, keys play nothing', (await probe('stats')).started === 0);
    await shot('off');

    // ---- Notes and chords with the actual signal.
    await enable();
    check('musical mode is visible on the page', await page.evaluate(() => document.body.classList.contains('musical-keys')));
    const opsBefore = requests.filter(r => r.path === '/api/operation').length;
    for (const code of ['KeyA', 'KeyE', 'KeyI']) await page.keyboard.down(code);
    await settle(350);
    check('a chord holds three notes', (await probe('held')).map(n => n.key).join() === '48,52,55');
    check('the chord is named', (await page.locator(`${panel} [data-kb-chord]`).textContent()) === 'C');
    check('three voices sound', await probe('voices') === 3);
    const chordLevels = await levels([hz(48), hz(52), hz(55), hz(45), hz(59)]);
    measurements.chord_levels_db = chordLevels.map(v => Math.round(v));
    check('the audition sounds C3, E3 and G3 (analyser peaks)', chordLevels.slice(0, 3).every(v => v > -70), chordLevels);
    check('and not A2 or B3', chordLevels.slice(3).every(v => v < Math.min(...chordLevels.slice(0, 3)) - 20), chordLevels);
    check('the held keys are highlighted', await page.locator(`${panel} [data-kb-key].held`).count() === 3);
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', {code: 'KeyA', key: 'a', repeat: true, bubbles: true})));
    check('auto-repeat starts no note', (await probe('stats')).started === 3);
    for (const code of ['KeyA', 'KeyE', 'KeyI']) await page.keyboard.up(code);
    await settle(400);
    check('releasing the keys ends every note', (await probe('held')).length === 0 && await probe('sounding') === 0);
    const silence = await levels([hz(48), hz(52), hz(55)]);
    check('the release fades to silence', silence.every(v => v < -90), silence);
    check('playing made no Core request', requests.filter(r => r.path === '/api/operation').length === opsBefore);
    const latency = await probe('latency');
    measurements.event_to_scheduled_ms = latency.handled_ms;
    measurements.audio_buffer_ms = latency.base_ms;
    measurements.output_latency_ms = latency.output_ms;
    check('input to scheduled sound is measured and short', latency.handled_ms !== null && latency.handled_ms < 50, JSON.stringify(latency));
    for (const code of ['KeyA', 'KeyE', 'KeyI', 'KeyC']) await page.keyboard.down(code);
    check('and the four home keys are named Cmaj7', (await page.locator(`${panel} [data-kb-chord]`).textContent()) === 'Cmaj7');
    for (const code of ['KeyA', 'KeyE', 'KeyI', 'KeyC']) await page.keyboard.up(code);
    for (const code of ['KeyU', 'KeyO', 'KeyZ']) await page.keyboard.down(code);
    check('the reach keys (U O Z) give D minor', (await page.locator(`${panel} [data-kb-chord]`).textContent()) === 'Dm');
    for (const code of ['KeyU', 'KeyO', 'KeyZ']) await page.keyboard.up(code);

    // ---- Sustain, register and dynamics (the thumbs have no controls yet: the workspace's own controls).
    await page.click(`${panel} [data-kb=sustain-latch]`);
    await page.keyboard.down('KeyA'); await page.keyboard.up('KeyA');
    await settle();
    check('sustain keeps a released note sounding', (await probe('sustained')).join() === '48' && await probe('voices') === 1);
    await page.click(`${panel} [data-kb=sustain-latch]`);
    await settle();
    check('lifting sustain releases it', (await probe('sustained')).length === 0 && await probe('voices') === 0);
    await page.keyboard.down('KeyA');
    await page.click(`${panel} [data-kb=register][data-value="left:1"]`);
    check('the register control moves the mapping', (await probe('actions')).Li2.key === 60);
    check('the held note keeps its pitch', (await probe('held')).map(n => n.key).join() === '48');
    await page.keyboard.up('KeyA');
    check('releasing after the change ends the held note', (await probe('held')).length === 0);
    await page.click(`${panel} [data-kb=register][data-value="left:-1"]`);
    await page.selectOption(`${panel} [name=dynamics]`, '4');
    await enable();
    await page.keyboard.down('KeyA'); await page.keyboard.up('KeyA');
    check('dynamics are named settings that change velocity', (await probe('stats')).log.at(-1).velocity === 96 && (await probe('settings')).dynamics === 4);
    await page.selectOption(`${panel} [name=dynamics]`, '3');
    await enable();

    // ---- Shortcuts, release paths and voice bounds.
    await page.keyboard.down('KeyA');
    await page.keyboard.press('Control+KeyX');
    check('Ctrl shortcuts are not notes', (await probe('held')).length === 1);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    check('focus loss releases every note', (await probe('held')).length === 0 && await probe('voices') === 0 && /Focus left/.test(await message()));
    await page.keyboard.up('KeyA');
    // Twenty switches with twenty different notes (both hands' home, reach and lower keys).
    const many = ['KeyK', 'KeyA', 'KeyU', 'KeyX', 'KeyE', 'KeyO', 'KeyJ', 'KeyI', 'KeyZ', 'KeyG', 'KeyC', 'KeyL', 'KeyD', 'KeyW', 'KeyV', 'KeyT', 'KeyS', 'KeyN', 'KeyM', 'KeyF'];
    const stolenBefore = (await probe('stats')).stolen;
    for (const code of many) await page.keyboard.down(code);
    await settle();
    check('20 held keys stay within 16 voices', await probe('voices') === 16 && (await probe('held')).length === 20, JSON.stringify(await probe('held')));
    check('the oldest voices are stolen', (await probe('stats')).stolen - stolenBefore === 4);
    check('voice use is shown', /16\/16 voices/.test(await page.locator(`${panel} [data-kb-voices]`).textContent()));
    await page.click(`${panel} [data-kb=panic]`);
    await settle();
    check('All notes off releases everything', (await probe('held')).length === 0 && await probe('sounding') === 0);
    for (const code of many) await page.keyboard.up(code);
    await page.keyboard.down('KeyA');
    await page.keyboard.press('Escape');
    check('Escape leaves musical mode and releases notes', (await page.locator(`${panel} [data-kb-mode]`).getAttribute('data-kb-mode')) === 'off'
      && (await probe('held')).length === 0 && !(await page.evaluate(() => document.body.classList.contains('musical-keys'))));
    await page.keyboard.up('KeyA');

    // ---- Pointer audition.
    const box = await page.locator(`${panel} [data-kb-key=Lm2] rect:not(.kb-finger)`).first().boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    check('pressing a displayed key plays it', (await probe('held')).map(n => n.key).join() === '52');
    await page.mouse.up();
    check('releasing the pointer ends it', (await probe('held')).length === 0);
    check('the inspector shows the clicked switch', /Lm2/.test(await page.locator('#inspector [data-kb-selected]').textContent())
      && /KeyE/.test(await page.locator('#inspector [data-kb-selected]').textContent()));

    // ---- Key and scale.
    await enable();
    await page.selectOption(`${panel} [name=root]`, '7');
    await page.selectOption(`${panel} [name=scale]`, 'natural-minor');
    await enable();
    for (const code of ['KeyH', 'KeyT', 'KeyS']) await page.keyboard.down(code);
    check('in G minor the right hand plays G minor at its own register', (await probe('held')).map(n => n.key).join() === '67,70,74'
      && (await page.locator(`${panel} [data-kb-chord]`).textContent()) === 'Gm');
    for (const code of ['KeyH', 'KeyT', 'KeyS']) await page.keyboard.up(code);
    check('the controller key is not written to the project', (await inspect()).project.key === (await call('project', {project_id: project})).project.key);
    await page.selectOption(`${panel} [name=root]`, '0');
    await page.selectOption(`${panel} [name=scale]`, 'major');
    await page.keyboard.press('Escape');
    await page.click(`${panel} [data-kb=zoom][data-value="1"]`);
    check('the diagram can be enlarged inside its own scroller', (await page.locator(`${panel} [data-kb-diagram]`).getAttribute('data-kb-zoom')) === '1.25'
      && await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await page.click(`${panel} [data-kb=zoom][data-value="0"]`);
    await shot('lynxtone');

    // ---- A different Vial keymap (synthetic): duplicates, unreadable and reserved keys, calibration, reset.
    const qmk = code => code.startsWith('Key') ? `KC_${code.slice(3)}` : code.startsWith('Digit') ? `KC_${code.slice(5)}` : 'KC_NO';
    const lynxKeys = await page.evaluate(() => import('/lynx-v4-layout.js').then(m => m.LYNX_V4.keys.map(k => ({id: k.id, cell: k.cell, code: k.code}))));
    const rows = Math.max(...lynxKeys.map(k => k.cell[0])) + 1, cols = Math.max(...lynxKeys.map(k => k.cell[1])) + 1;
    const layer = Array.from({length: rows}, () => Array(cols).fill('KC_NO'));
    for (const k of lynxKeys) layer[k.cell[0]][k.cell[1]] = k.code ? qmk(k.code) : 'KC_NO';
    const at = id => lynxKeys.find(k => k.id === id).cell;
    const set = (id, keycode) => { const [r, c] = at(id); layer[r][c] = keycode; };
    set('Lm2', 'KC_I'); set('Lp2', 'KC_BTN1'); set('Li2', 'KC_ESC');
    const keymapFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mia-keyboard-')), 'changed.vil');
    fs.writeFileSync(keymapFile, JSON.stringify({version: 1, layout: [layer]}));
    await page.setInputFiles('#inspector [data-kb-import=keymap]', keymapFile);
    await page.waitForFunction(() => /^Bound/.test(document.querySelector('#keyboard-panel [data-kb-message]')?.textContent || ''));
    const diagnosis = await page.locator('#inspector [data-kb-diagnostics]').textContent();
    check('diagnostics name the duplicate, the unreadable and the reserved switch', /KeyI is sent by .*L(m|r)2, L(r|m)2/.test(diagnosis)
      && /Lp2 sends no key the browser can read \(it sends a mouse button\)/.test(diagnosis) && /Li2 sends Escape/.test(diagnosis), diagnosis);
    check('a problem with a used key shows one warning line', await page.locator(`${panel} [data-kb-warning]`).count() === 1);
    check('the imported keymap stays in the browser', !requests.some(r => r.path === '/api/operation' && /keymap|layout/.test(r.operation)));
    await page.reload();
    await page.waitForSelector(`${panel} [data-kb-diagram]`);
    check('after a restart the imported keymap is still bound', (await probe('codes')).KeyU === 'Li1' && /keymap from changed\.vil/.test(await page.locator('#inspector [data-kb-survey]').textContent()));
    await page.click(`${panel} [data-kb=calibrate]`);
    await page.waitForSelector(`${panel} [data-kb-calibrating]`);
    const calibrated = [];
    for (const code of ['Digit1', 'Digit2']) {
      const id = await page.locator(`${panel} [data-kb-calibrating]`).getAttribute('data-kb-calibrating');
      await page.keyboard.press(code);
      calibrated.push([id, code]);
    }
    const codes = await probe('codes');
    check('calibration binds the pressed key to the switch it asked for', calibrated.every(([id, code]) => codes[code] === id), JSON.stringify(calibrated));
    await page.click(`${panel} [data-kb=calibrate-end]`);
    await page.click('#inspector [data-kb=reset-calibration]');
    check('Reset returns to the LYNXgram keymap', (await probe('codes')).KeyA === 'Li2' && (await probe('codes')).KeyE === 'Lm2'
      && await page.locator(`${panel} [data-kb-warning]`).count() === 0);
    check('no horizontal shell overflow', await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    const toolbarNames = await page.locator(`${panel} .kb-toolbar button`).evaluateAll(nodes => nodes.map(n => [n.querySelector('svg.icon') ? 'icon' : '', n.textContent.trim()]));
    check('primary actions carry an icon and a visible label', toolbarNames.length >= 3 && toolbarNames.every(([glyph, text]) => glyph && text), JSON.stringify(toolbarNames));

    // ---- Capture a performed idea: chord with sustain, rests, a melody.
    await enable();
    const scoreBefore = (await inspect()).revision;
    await page.click(`${panel} [data-kb=capture-start]`);
    await page.waitForSelector(`${panel} [data-kb=capture-stop]`);
    const tap = async (codes, holdMs, gapMs) => { for (const c of codes) await page.keyboard.down(c); await settle(holdMs); for (const c of codes) await page.keyboard.up(c); await settle(gapMs); };
    await settle(200);
    await page.click(`${panel} [data-kb=sustain-latch]`);
    await enable();
    await tap(['KeyA', 'KeyE', 'KeyI'], 300, 150);
    await page.click(`${panel} [data-kb=sustain-latch]`);
    await enable();
    await settle(200);
    await tap(['KeyH'], 150, 100);
    await tap(['KeyL'], 150, 100);
    await tap(['KeyT'], 300, 50);
    await page.click(`${panel} [data-kb=capture-stop]`);
    await page.waitForSelector(`${panel} [data-kb-capture]`);
    const captured = await probe('capture');
    check('the capture keeps 6 notes with the chord together', captured.notes.length === 6 && Math.max(...captured.notes.slice(0, 3).map(n => n.onset)) - captured.notes[0].onset < 0.02,
      JSON.stringify(captured.notes));
    check('sustain lengthened the chord and is reported', captured.report.pedal === 1 && captured.report.extended === 3);
    check('rests are kept between the melody notes', captured.notes[4].onset - captured.notes[3].offset > 0.05);
    check('capturing wrote nothing', (await inspect()).revision === scoreBefore);
    await page.click(`${panel} [data-kb=capture-preview]`);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.voices() >= 3, null, {timeout: 3000});
    check('the preview plays the capture with the audition sound', true);
    await page.click(`${panel} [data-kb=panic]`);

    // ---- Typing into the placement form while musical keys are on types text.
    await page.fill(`${panel} [name=anchor]`, '');
    const startedBefore = (await probe('stats')).started;
    await page.locator(`${panel} [name=anchor]`).focus();
    await page.keyboard.type('2');
    check('a text field takes its keys, not the music', (await page.locator(`${panel} [name=anchor]`).inputValue()) === '2' && (await probe('stats')).started === startedBefore);
    await page.locator(`${panel} [name=name]`).fill('Played idea');
    await page.selectOption(`${panel} [name=target]`, `track:${track}`);
    await page.click(`${panel} [data-kb-form=prepare] button`);
    await page.waitForSelector(`${panel} [data-kb-plan]`);
    const planned = await probe('plan');
    const revision = (await inspect()).revision;
    // Expected beats: performed seconds from beat 2 through the Tempo Map (96 BPM to beat 4, then 150 BPM).
    const anchor = (await call('time_convert', {project_id: project, revision, positions: [{beat: 2}]})).positions[0].seconds;
    const expected = (await call('time_convert', {project_id: project, revision, positions: captured.notes.map(n => ({seconds: anchor + n.onset}))})).positions.map(p => p.beat - 2);
    check('performed timing goes through the Tempo Map', planned.events.every((e, i) => Math.abs(e.beat - expected.slice().sort((a, b) => a - b)[i]) < 1e-5),
      JSON.stringify([planned.events.map(e => e.beat), expected]));
    // A stale plan: the project changes after preparing.
    await act('section_append', {name: 'More', duration: 4});
    await page.click(`${panel} [data-kb=commit]`);
    await page.waitForFunction(() => /^Nothing was added/.test(document.querySelector('#keyboard-panel [data-kb-message]')?.textContent || ''));
    check('a stale prepared plan writes nothing', (await inspect()).project.patterns.length === 0);
    await page.click(`${panel} [data-kb-form=prepare] button`);
    await page.waitForSelector(`${panel} [data-kb-plan]`);
    const commitStart = Date.now();
    await page.click(`${panel} [data-kb=commit]`);
    await page.waitForSelector(`${panel} [data-kb-added]`, {timeout: 15000});
    measurements.commit_ms = Date.now() - commitStart;
    const after = await inspect();
    const pattern = after.project.patterns.find(p => p.name === 'Played idea');
    check('one Pattern and one Clip were added', pattern && after.project.clips.filter(c => c.pattern === pattern.id).length === 1);
    check('the chord is three overlapping notes starting together (performed spread under 0.05 beat)', pattern.events.filter(e => e.beat - pattern.events[0].beat < 0.05).length === 3
      && pattern.events.slice(0, 3).every(e => e.beat + e.duration > pattern.events[2].beat));
    check('the added notes are on the Track', after.project.clips.find(c => c.pattern === pattern.id).track === track);
    check('rendering on the Instrument is offered', await page.locator(`${panel} [data-kb-added] [data-action=render-project]`).count() === 1);
    await shot('added');
    await page.click(`${panel} [data-kb=undo]`);
    await page.waitForFunction(() => /^Undone/.test(document.querySelector('#keyboard-panel [data-kb-message]')?.textContent || ''));
    check('undo restores the previous score as a new revision', !(await inspect()).project.patterns.some(p => p.name === 'Played idea'));

    // ---- Leaving the workspace releases everything.
    await enable();
    await page.keyboard.down('KeyA');
    await page.click('[data-action=studio-mode][data-value=Arrangement]');
    await page.waitForSelector('#arrangement-scroll, .arrangement-scroll');
    check('leaving the workspace releases notes and musical mode', await probe('voices') === 0 && !(await page.evaluate(() => document.body.classList.contains('musical-keys'))));
    await page.keyboard.up('KeyA');

    // ---- A project without an Instrument: audition works, adding names the path to an Instrument.
    const empty = (await call('create', {title: `Keyboard empty ${stamp}`, kind: 'composition', schema_version: 2})).project;
    await page.goto(`${appURL}#studio?view=Keyboard&project=${empty}`);
    await page.waitForSelector(`${panel} [data-kb-diagram]`);
    await page.waitForFunction(id => document.querySelector('#keyboard-panel') && globalThis.miaKeyboardProbe.capture() === null, empty);
    await enable();
    await page.click(`${panel} [data-kb=capture-start]`);
    await tap(['KeyA'], 120, 50);
    await page.click(`${panel} [data-kb=capture-stop]`);
    await page.waitForSelector(`${panel} [data-kb-capture]`);
    check('without an Instrument the capture names how to add one', /no Instrument that can play/.test(await page.locator(panel).textContent())
      && await page.locator(`${panel} [data-action=studio-mode][data-value=Editor]`).count() === 1);
    await page.keyboard.press('Escape');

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
