// SPDX-License-Identifier: GPL-3.0-or-later
// Musical keyboard (#37) browser check on original synthetic material. Covers: the Studio Keyboard workspace; musical
// mode off by default and never taking keys from text fields or shortcuts; note on/off, chords, auto-repeat, sustain,
// register and dynamics; the tonal controls on the instrument (#54: register ladders, roots, modes, More scales); the audition's actual signal (analyser peaks at the played fundamentals); bounded voices with
// stealing; release on Escape, focus loss, leaving the workspace and All notes off; held notes across a mapping change;
// the built-in LYNX v4 with LYNXtone and its LYNXgram keymap as the only keyboard; a synthetic changed Vial keymap
// with duplicate, unreadable and reserved codes, calibration and reset; capture with chords, rests and sustain; the capture editor (#52: waveform, notes, playback, editing, comparison, transfer of
// the edited notes, an empty capture); performed timing through a Tempo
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
  page.on('pageerror', error => { errors.push(error.message); if (process.env.MIA_DEBUG) console.error('PAGEERROR', error.stack); });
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
    if (await page.locator(`${panel} [data-kb=side][data-value=sound]`).isVisible() && await page.getAttribute(`${panel} [data-kb=side][data-value=sound]`, 'aria-expanded') !== 'true') await page.click(`${panel} [data-kb=side][data-value=sound]`);
    check('the old Keyboard address opens LYNXtone with its profile in the inspector', await page.locator('[data-action=creative-dock][data-value=keyboard][aria-expanded=true]').count() === 1
      && await page.locator('#inspector [data-kb-inspector]').count() === 1);
    check('musical keys are off by default', (await page.locator(`${panel} [data-kb-mode]`).getAttribute('data-kb-mode')) === 'off');
    check('the LYNX v4 is the keyboard, with no other profile and no layout import', await probe('profile') === 'lynxtone-lynx-v4'
      && /LYNX v4/.test(await page.locator(`${panel} [data-kb-device]`).textContent())
      && await page.locator(`${panel} [name=profile]`).count() === 0 && await page.locator(`${panel} [data-kb-import=layout]`).count() === 0);
    check('all 64 switches are drawn and the LYNXgram keymap plays without an import', await page.locator(`${panel} [data-kb-key]`).count() === 64
      && (await page.locator('#inspector [data-kb-kind]').getAttribute('data-kb-kind')) === 'device' && await page.locator(`${panel} [data-kb-warning]`).count() === 0);
    check('the scales come from the knowledge collection', /knowledge collection/.test(await page.locator('#inspector').textContent())
      && requests.some(r => r.operation === 'knowledge_scales'));
    check('the reference tone is named as not an Instrument of the project', /not an Instrument of the project/.test(await page.locator('#inspector [data-kb-sound]').textContent()));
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
    await page.check(`${panel} input[name=root][value="7"]`);
    await page.check(`${panel} input[name=scale][value=natural-minor]`);
    await enable();
    for (const code of ['KeyH', 'KeyT', 'KeyS']) await page.keyboard.down(code);
    check('in G minor the right hand plays G minor at its own register', (await probe('held')).map(n => n.key).join() === '67,70,74'
      && (await page.locator(`${panel} [data-kb-chord]`).textContent()) === 'Gm');
    for (const code of ['KeyH', 'KeyT', 'KeyS']) await page.keyboard.up(code);
    check('the controller key is not written to the project', (await inspect()).project.key === (await call('project', {project_id: project})).project.key);
    await page.check(`${panel} input[name=root][value="0"]`);
    await page.check(`${panel} input[name=scale][value=major]`);

    // ---- Tonal controls on the sound side.
    const narrow = await page.locator(`${panel} [data-kb=side][data-value=sound]`).isVisible();
    if (narrow && await page.getAttribute(`${panel} [data-kb=side][data-value=sound]`, 'aria-expanded') !== 'true') await page.click(`${panel} [data-kb=side][data-value=sound]`);
    const geometry = await page.evaluate(() => {
      const box = s => document.querySelector(`#keyboard-panel ${s}`)?.getBoundingClientRect();
      const diagram = box('[data-kb-diagram]'), left = box('[data-kb-register-control=left]'), right = box('[data-kb-register-control=right]'), tonal = box('.kb-tonal');
      return {diagram: diagram && {x: diagram.x, r: diagram.right, y: diagram.y, b: diagram.bottom, w: diagram.width}, left: left && {x: left.x, r: left.right, y: left.y, b: left.bottom},
        right: right && {x: right.x, r: right.right, y: right.y, b: right.bottom}, tonal: tonal && {x: tonal.x, y: tonal.y, b: tonal.bottom}, panel: box('.kb-play').width};
    });
    measurements.keyboard_geometry = geometry;
    check('each hand has its own register control', geometry.left && geometry.right);
    const beside = b => narrow ? b.b <= geometry.diagram.y + 2 : b.x >= geometry.diagram.r - 2;
    check(`the registers, left hand first, sit ${narrow ? 'above' : 'right of'} the keys`, beside(geometry.left) && beside(geometry.right) && (geometry.left.b <= geometry.right.y + 2 || geometry.left.r <= geometry.right.x + 2), JSON.stringify(geometry));
    check(`root and scale sit ${narrow ? 'above' : 'right of'} the keys, after the registers`, beside(geometry.tonal) && (narrow || geometry.tonal.y >= geometry.right.b - 2), JSON.stringify(geometry));
    check('the register range 0–8 is offered as direct steps', await page.locator(`${panel} input[name=register-left]`).count() === 9
      && (await page.locator(`${panel} input[name=register-left]:checked`).getAttribute('value')) === '3' && (await page.locator(`${panel} input[name=register-right]:checked`).getAttribute('value')) === '4');
    check('twelve roots and the seven common modes are one click away', await page.locator(`${panel} input[name=root]`).count() === 12
      && (await page.locator(`${panel} input[name=scale]`).evaluateAll(n => n.map(x => x.value).join())) === 'major,dorian,phrygian,lydian,mixolydian,natural-minor,locrian');
    const moreScales = await page.locator(`${panel} [name=scale-more] option`).evaluateAll(n => n.map(x => x.value).filter(Boolean).join());
    check('More scales offers every other catalog scale and Chromatic', moreScales === 'harmonic-minor,melodic-minor-ascending,chromatic', moreScales);
    const sound = `${panel} [data-kb-side=sound]`;
    check('the old settings row is gone; performance settings live on the sound side', await page.locator(`${panel} .kb-settings`).count() === 0
      && await page.locator(`${sound} [name=dynamics]`).count() === 1 && await page.locator(`${sound} [data-kb=sustain-latch]`).count() === 1
      && await page.locator(`${sound} [name=gain]`).count() === 1 && await page.locator(`${sound} [name=lowerRow]`).count() === 1
      && await page.locator(`${panel} select[name=root], ${panel} select[name=scale]`).count() === 0);
    const opsBeforeTonal = requests.filter(r => r.path === '/api/operation').length;
    const label = id => page.locator(`${panel} [data-kb-key=${id}] .kb-note`).textContent();
    // Every root: labels and the played pitch agree on both hands; the spelling follows the key.
    const spelled = [];
    for (let root = 0; root < 12; root++) {
      if (narrow && root % 3) continue;
      await page.check(`${panel} input[name=root][value="${root}"]`);
      const a = await probe('actions');
      const li = a.Li2.key, ri = a.Ri2.key;
      spelled.push(await label('Li2'));
      check(`root ${root}: both tonics move and the labels name the played pitch`, li === 48 + root && ri === 60 + root && (await label('Ri2')).endsWith(String(Math.floor(ri / 12) - 1)), `${li} ${ri}`);
    }
    measurements.root_labels = spelled;
    if (!narrow) check('roots are spelled as the key names them', spelled.join(' ') === 'C3 D♭3 D3 E♭3 E3 F3 G♭3 G3 A♭3 A3 B♭3 B3', spelled.join(' '));
    await page.check(`${panel} input[name=root][value="2"]`);
    for (const [mode, third] of [['dorian', 3], ['phrygian', 3], ['lydian', 4], ['mixolydian', 4], ['natural-minor', 3], ['locrian', 3], ['major', 4]]) {
      await page.check(`${panel} input[name=scale][value=${mode}]`);
      const a = await probe('actions');
      check(`D ${mode}: the middle home key plays the mode's third`, a.Lm2.key - a.Li2.key === third && (await probe('settings')).scale === mode);
    }
    await page.selectOption(`${panel} [name=scale-more]`, 'harmonic-minor');
    check('a scale from More scales is active and named', (await probe('settings')).scale === 'harmonic-minor' && await page.locator(`${panel} input[name=scale]:checked`).count() === 0
      && (await page.locator(`${panel} [name=scale-more]`).inputValue()) === 'harmonic-minor' && /D Harmonic minor/.test(await page.locator(`${panel} [data-kb-scale-now]`).textContent())
      && (await probe('actions')).Lp2.key - (await probe('actions')).Li2.key === 11);
    await page.selectOption(`${panel} [name=scale-more]`, 'chromatic');
    check('Chromatic is available and every home key is a semitone step', (await probe('actions')).Lm2.key - (await probe('actions')).Li2.key === 2 && /every semitone/.test(await page.locator(`${panel} [data-kb-scale-now]`).textContent()));
    await page.check(`${panel} input[name=scale][value=major]`);
    check('choosing a mode again clears More scales', (await page.locator(`${panel} [name=scale-more]`).inputValue()) === '');
    // Registers: direct choice, steps, bounds and independence; the arrows move a focused ladder.
    await page.click(`${panel} [data-kb-register-control=left] .kb-step-up`);
    check('a register step moves only its own hand', (await probe('settings')).left === 4 && (await probe('settings')).right === 4 && (await probe('actions')).Li2.key === 62);
    if (!narrow) {
      await page.check(`${panel} input[name=register-right][value="7"]`);
      check('a register is chosen directly', (await probe('settings')).right === 7 && (await probe('actions')).Ri2.key === 98 && (await probe('settings')).left === 4);
      await page.locator(`${panel} input[name=register-right]:checked`).focus();
      await page.keyboard.press('ArrowUp');
      check('arrow up raises the focused register', (await probe('settings')).right === 8 && await page.evaluate(() => document.activeElement?.name === 'register-right' && document.activeElement.value === '8'));
      check('the top step disables octave up', await page.locator(`${panel} [data-kb-register-control=right] .kb-step-up`).isDisabled());
      await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
      check('arrow down lowers it step by step', (await probe('settings')).right === 4);
    }
    for (let i = 0; i < 6; i++) await page.click(`${panel} [data-kb-register-control=left] .kb-step-down`).catch(() => {});
    check('the bottom register is 0 and octave down stops there', (await probe('settings')).left === 0 && await page.locator(`${panel} [data-kb-register-control=left] .kb-step-down`).isDisabled()
      && (await probe('actions')).Li2.key === 14);
    await page.check(`${panel} input[name=root][value="0"]`);
    if (!narrow) await page.check(`${panel} input[name=register-left][value="3"]`);
    else for (let i = 0; i < 3; i++) await page.click(`${panel} [data-kb-register-control=left] .kb-step-up`);
    check('the tonal controls made no request', requests.filter(r => r.path === '/api/operation').length === opsBeforeTonal);
    // A held note through every kind of tonal change; focused choices never sound a note; mapped keys still play.
    await enable();
    await page.keyboard.down('KeyA');
    await page.check(`${panel} input[name=root][value="5"]`);
    await page.check(`${panel} input[name=scale][value=dorian]`);
    await page.click(`${panel} [data-kb-register-control=left] .kb-step-up`);
    check('the held note keeps its pitch through root, mode and register changes', (await probe('held')).map(n => n.key).join() === '48' && (await probe('actions')).Li2.key === 65);
    await page.keyboard.up('KeyA');
    await settle(400);
    check('and its release ends it', (await probe('held')).length === 0 && await probe('sounding') === 0);
    const startedTonal = (await probe('stats')).started;
    await page.locator(`${panel} input[name=root]:checked`).focus();
    await page.keyboard.press('ArrowRight');
    check('arrows move a focused root without playing', (await probe('settings')).root === 6 && (await probe('stats')).started === startedTonal);
    await page.keyboard.down('KeyA');
    check('with a root focused, a mapped key plays at once in the new root', (await probe('held')).map(n => n.key).join() === String(60 + 6));
    await page.keyboard.up('KeyA');
    await page.reload();
    await page.waitForSelector(`${panel} [data-kb-diagram]`);
    check('root, scale and registers persist after a restart', JSON.stringify(await probe('settings')).includes('"root":6') && (await probe('settings')).scale === 'dorian'
      && (await probe('settings')).left === 4 && (await page.locator(`${panel} input[name=root][value="6"]`).isChecked()));
    await page.check(`${panel} input[name=root][value="0"]`);
    await page.check(`${panel} input[name=scale][value=major]`);
    await page.click(`${panel} [data-kb-register-control=left] .kb-step-down`);
    check('settings are back to C major, left C3, right C4', (await probe('actions')).Li2.key === 48 && (await probe('actions')).Ri2.key === 60);
    check('no horizontal page overflow with the tonal controls', await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await shot('tonal');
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
    const toolbarNames = await page.locator(`${panel} .kb-toolbar button`).evaluateAll(nodes => nodes.filter(n => !n.closest('.toolbar-popover, .kb-chords')).map(n => [n.querySelector('svg.icon') ? 'icon' : '', n.textContent.trim()]));   // the Instrument menu's rows and the chord switches are choices, not actions
    check('primary actions carry an icon and a visible label', toolbarNames.length >= 3 && toolbarNames.every(([glyph, text]) => glyph && text), JSON.stringify(toolbarNames));

    // ---- Capture a performed idea: chord with sustain, rests, a melody, varied dynamics.
    await enable();
    const scoreBefore = (await inspect()).revision;
    await page.click(`${panel} [data-kb=capture-start]`);
    await page.waitForSelector(`${panel} [data-kb=capture-stop]`);
    const badge = await page.locator(`${panel} [data-kb-recording]`).evaluate(n => ({cls: n.className, before: getComputedStyle(n, '::before').content, text: n.textContent}));
    check('capturing shows a running recording indicator, not an error', /\blive\b/.test(badge.cls) && !/\berror\b/.test(badge.cls) && !/Error/.test(badge.before + badge.text), JSON.stringify(badge));
    const tap = async (codes, holdMs, gapMs) => { for (const c of codes) await page.keyboard.down(c); await settle(holdMs); for (const c of codes) await page.keyboard.up(c); await settle(gapMs); };
    await settle(200);
    await page.click(`${panel} [data-kb=sustain-latch]`);
    await enable();
    await tap(['KeyA', 'KeyE', 'KeyI'], 300, 150);
    await page.click(`${panel} [data-kb=sustain-latch]`);
    await enable();
    await settle(200);
    await page.selectOption(`${panel} [name=dynamics]`, '4');   // louder for the melody
    await enable();
    await tap(['KeyH'], 150, 400);
    await tap(['KeyL'], 150, 100);
    await tap(['KeyT'], 300, 50);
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
    await page.click(`${takeBox} [data-take=remove]`);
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
    await page.click(`${takeBox} [data-take=hear][data-lane=original]`);
    await page.click(`${takeBox} [data-take=hear][data-lane=edited]`);
    await settle(150);
    const gains = (await page.evaluate(() => globalThis.miaPlaybackProbe.deck())).gains;
    check('comparing switches lanes without restarting playback', gains.original > 0.5 && gains.edited < 0.05 && (await take()).stats.decks === decksBefore && await page.evaluate(() => globalThis.miaPlaybackProbe.active()), JSON.stringify(gains));
    check('the lane heads show what is heard', await page.locator(`${takeBox} [data-take=hear][data-lane=original]`).getAttribute('aria-pressed') === 'true'
      && await page.locator(`${takeBox} [data-take=hear][data-lane=edited]`).getAttribute('aria-pressed') === 'false');
    await page.click(`${takeBox} [data-take=hear][data-lane=edited]`);
    await page.click(`${takeBox} [data-take=hear][data-lane=original]`);
    await page.click(`${takeBox} [data-take=stop]`);

    // One Cut tool: cut the capture into pieces where you click, select, delete and move pieces, draw notes; all undoable.
    const beforePieces = await take(), strip = `${takeBox} [data-take-lane=edited]`;
    const onsets = beforePieces.notes.map(n => n.onset).sort((a, b) => a - b);
    const gapAt = onsets.slice(1).map((o, i) => [o - onsets[i], (o + onsets[i]) / 2]).sort((a, b) => b[0] - a[0])[0][1];
    const leadCut = onsets[0] / 2;
    await page.click(`${takeBox} [data-take=tool-cut]`);
    let sb = await page.locator(strip).boundingBox();
    await page.mouse.click(await xAt(leadCut), sb.y + sb.height / 2);
    await page.mouse.click(await xAt(gapAt), sb.y + sb.height / 2);
    state = await take();
    check('the Cut tool cuts the capture where you click, changing no note', state.tool === 'cut' && state.pieces.length === beforePieces.pieces.length + 2
      && JSON.stringify(state.notes.map(n => [n.onset, n.key])) === JSON.stringify(beforePieces.notes.map(n => [n.onset, n.key]))
      && await page.locator(`${strip} [data-piece]`).count() === state.pieces.length, JSON.stringify(state.pieces));
    await page.click(`${takeBox} [data-take=tool-select]`);
    sb = await page.locator(strip).boundingBox();
    await page.mouse.click(await xAt(leadCut / 2), sb.y + sb.height / 2);
    state = await take();
    check('clicking a piece selects it', state.chosenPieces.length === 1 && state.chosenPieces[0] === state.pieces[0].id && await page.locator(`${takeBox} [data-take-selection=pieces]`).count() === 1);
    await page.keyboard.press('Delete');
    state = await take();
    check('deleting the first piece trims the start', state.pieces.length === beforePieces.pieces.length + 1 && Math.abs(Math.min(...state.notes.map(n => n.onset)) - (onsets[0] - leadCut)) < 1e-4,
      JSON.stringify([state.pieces, onsets[0], leadCut]));
    const lastPiece = state.pieces[state.pieces.length - 1], lastNotes = state.notes.filter(n => n.piece === lastPiece.id);
    sb = await page.locator(strip).boundingBox();
    const grab = await xAt(lastPiece.start + 0.03);
    await page.mouse.move(grab, sb.y + sb.height / 2);
    await page.mouse.down(); await page.mouse.move(grab + 0.3 * state.scale, sb.y + sb.height / 2, {steps: 8}); await page.mouse.up();
    let afterPiece = await take();
    check('dragging a piece moves it with its notes', lastNotes.every(n => Math.abs(afterPiece.notes.find(m => m.id === n.id).onset - n.onset - 0.3) < 0.02)
      && Math.abs(afterPiece.pieces.find(p => p.id === lastPiece.id).start - lastPiece.start - 0.3) < 0.02, JSON.stringify([lastPiece, afterPiece.pieces]));
    await shot('pieces');
    await page.click(`${takeBox} [data-take=tool-draw]`);
    const notesLane = await page.locator(`${takeBox} [data-take-lane=notes]`).boundingBox();
    await page.mouse.click(await xAt(0.05), notesLane.y + 3);
    afterPiece = await take();
    const drawn = afterPiece.notes.find(n => !beforePieces.notes.some(b => b.id === n.id));
    check('the Draw tool adds a note where you click', afterPiece.notes.length === beforePieces.notes.length + 1 && drawn && Math.abs(drawn.onset - 0.05) < 0.02
      && afterPiece.selection.join() === drawn.id, JSON.stringify([drawn, afterPiece.notes.length, beforePieces.notes.length, afterPiece.selection, afterPiece.tool]));
    await page.click(`${takeBox} [data-take=tool-select]`);
    await page.mouse.dblclick(await xAt(0.6), notesLane.y + 3);
    check('double-clicking empty space in the notes adds a note too', (await take()).notes.length === beforePieces.notes.length + 2);
    check('cutting, moving and drawing made no request', ops() === opsBeforeEditing);
    for (let i = 0; i < 6; i++) await page.click(`${takeBox} [data-take=undo]`);
    state = await take();
    check('undo takes back every cut, delete, move and drawn note', JSON.stringify(state.notes) === JSON.stringify(beforePieces.notes) && JSON.stringify(state.pieces) === JSON.stringify(beforePieces.pieces),
      JSON.stringify([state.notes.length, state.pieces]));
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.take().preview === 'current', null, {timeout: 10000});

    // Capturing again keeps edited notes unless the artist confirms.
    await page.click(`${panel} [data-kb=capture-start]`);
    await page.waitForSelector(`${takeBox} [data-take-confirm=replace]`);
    await page.click(`${takeBox} [data-take=confirm-no]`);
    check('capture again asks before replacing edited notes', !(await probe('recording')) && (await take()).edited);
    // Tonal changes (#54) affect only future input: the capture, its edited draft and its rendered previews stay.
    const kept = await take(), editorNode = await page.locator(takeBox).elementHandle();
    await page.check(`${panel} input[name=root][value="9"]`);
    await page.check(`${panel} input[name=scale][value=natural-minor]`);
    await page.click(`${panel} [data-kb-register-control=right] .kb-step-up`);
    await settle(200);
    const tonalAfter = await take();
    check('root, scale and register changes leave the capture, its draft and previews untouched', tonalAfter.rev === kept.rev && tonalAfter.edited && JSON.stringify(tonalAfter.notes) === JSON.stringify(kept.notes)
      && JSON.stringify(tonalAfter.original) === JSON.stringify(kept.original) && tonalAfter.preview === 'current' && tonalAfter.stats.renders === kept.stats.renders
      && await editorNode.evaluate(n => n.isConnected), JSON.stringify({rev: [kept.rev, tonalAfter.rev], renders: [kept.stats.renders, tonalAfter.stats.renders], preview: tonalAfter.preview}));
    await page.check(`${panel} input[name=root][value="0"]`);
    await page.check(`${panel} input[name=scale][value=major]`);
    await page.click(`${panel} [data-kb-register-control=right] .kb-step-down`);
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
    // Add to Studio in the capture's head: one click prepares and adds the edited notes when nothing needs a decision.
    await page.click(`${takeBox} [data-take-add]`);
    await page.waitForFunction(() => document.querySelector('#keyboard-panel [data-kb-added], #keyboard-panel [data-kb-plan]'), null, {timeout: 15000});
    const oneClick = (await inspect()).project.patterns.find(p => p.name === 'Played idea');
    check('Add to Studio adds the edited notes in one click', oneClick && oneClick.events.length === 5 && await page.locator(`${takeBox} [data-take-add]`).isDisabled()
      && /Added/.test(await page.locator(`${takeBox} [data-take-add]`).textContent()) && await page.locator(`${takeBox} [data-kb-take-status=added]`).count() === 1);
    await page.click(`${panel} [data-kb=undo]`);
    await page.waitForFunction(() => /^Undone/.test(document.querySelector('#keyboard-panel [data-kb-message]')?.textContent || ''));
    check('Add to Studio is offered again after Undo', await page.locator(`${takeBox} [data-take-add]`).isEnabled());

    // ---- Leaving the workspace releases everything.
    await enable();
    await page.keyboard.down('KeyA');
    await page.click('[data-action=creative-dock][data-value=keyboard]');
    await page.waitForFunction(() => !document.querySelector('.creative-dock [data-dock-title]'));
    check('closing LYNXtone releases notes and musical mode', await probe('voices') === 0 && !(await page.evaluate(() => document.body.classList.contains('musical-keys'))));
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
      && await page.locator(`${panel} [data-action=open-instruments]`).count() === 1);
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
