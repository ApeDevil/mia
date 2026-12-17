// SPDX-License-Identifier: GPL-3.0-or-later
// Shared actions, shortcuts, keycap hints and the ? reference (issue 147) in the running Studio: hints on hover and
// focus, menus with keycaps, search, remap with collision and reserved-key refusal, reset, the default keys, Ctrl+D
// between Docs mode and duplicate, key repeat, and musical keys that never edit, record or open anything. Run against a
// disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1366x681 node verify-shortcuts.cjs
// It creates a project titled "Keys song <time>" and renders it once.
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1366x681').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .002, decay: .05, sustain: .8, release: .02}), node('vca', 'vca'), node('out', 'amplitude', {level: .5})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};
const WRITES = /^(composition_apply|composition_undo|composition_redo|render|clip_|pattern_|section_|tempo_|instrument_|audio_clip_|graph_|native_)/;

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409)/.test(message.text())) errors.push(message.text()); });
  context.on('request', request => {
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    requests.push({path: new URL(request.url()).pathname, operation});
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
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const D = '#creative-dock';
  const writesSince = from => requests.slice(from).filter(r => r.path === '/api/operation' && WRITES.test(r.operation)).map(r => r.operation);
  const tip = () => page.evaluate(() => { const t = document.getElementById('action-tip');
    return t && !t.hidden ? {text: t.textContent.replace(/\s+/g, ' ').trim(), keys: [...t.querySelectorAll('.keycap')].map(k => [...k.querySelectorAll('kbd')].map(p => p.textContent).join('+'))} : null; });
  const aria = selector => page.getAttribute(selector, 'aria-keyshortcuts');
  const dockState = () => page.evaluate(() => globalThis.miaDockProbe.state());
  const docsOn = () => page.evaluate(() => document.documentElement.dataset.docs === 'on');
  const focusTimeline = async () => { await page.waitForSelector('#arrangement-scroll'); await page.evaluate(() => document.getElementById('arrangement-scroll').focus()); };
  const focusClip = id => page.evaluate(value => document.querySelector(`.music-block[data-value="${value}"]`).focus(), id);
  const freeLane = async () => {
    if (await page.evaluate(() => { const i = document.getElementById('inspector'), a = document.getElementById('arrangement-scroll').getBoundingClientRect();
      return !i.hidden && i.getBoundingClientRect().left < a.right - 4; })) await page.click('#inspector-toggle');
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:shortcuts'); localStorage.setItem('mia:snap', JSON.stringify('0')); });
    const stamp = new Date().toISOString().slice(11, 19);

    project = (await call('create', {title: `Keys song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    await act('section_append', {name: 'Body', duration: 32});
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;
    const notes = Array.from({length: 4}, (_, beat) => ({kind: 'note', beat, duration: .25, key: 72, velocity: 100}));
    const pattern = (await act('pattern_create', {name: 'Pulse', duration: 4, events: notes})).changed.id;
    await act('clip_place', {pattern, track, start: 0});
    const clip = (await inspect()).project.clips[0].id;
    await act('clip_move', {clip_id: clip, changes: {track, start: 4}});
    const rendered = await call('render', {project_id: project, wait: true});
    check('fixture: a song with one Clip renders', ['passed', 'review'].includes(rendered.state), JSON.stringify(rendered).slice(0, 200));

    await page.goto(`${appURL}#studio?project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    await freeLane();

    // ---- Hints: keycaps on hover and on keyboard focus, aria-keyshortcuts on every bound control.
    check('Undo declares its keys', await aria('[data-command=composition_undo]') === 'Control+Z', await aria('[data-command=composition_undo]'));
    check('Redo declares both of its keys', await aria('[data-command=composition_redo]') === 'Control+Shift+Z Control+Y');
    check('the tool actions declare their keys', await aria('.dock-action[data-value=keyboard]') === 'Alt+K' && await aria('.dock-action[data-value=microphone]') === 'Alt+V'
      && await aria('.dock-action[data-value=beats]') === 'Alt+B' && await aria('.create-head') === 'Shift+T' && await aria('#play') === 'Space' && await aria('#docs-toggle') === 'Control+D');
    await page.hover('[data-command=composition_undo]');
    await page.waitForFunction(() => !document.getElementById('action-tip').hidden);
    let hint = await tip();
    check('hovering Undo shows its name and Ctrl+Z', hint.text.startsWith('Undo') && JSON.stringify(hint.keys) === '["Ctrl+Z"]', JSON.stringify(hint));
    check('the native title is held while the hint shows', !(await page.getAttribute('[data-command=composition_undo]', 'title')));
    await page.mouse.move(5, height - 5);
    await settle(100);
    check('leaving hides the hint and restores the title', !(await tip()) && Boolean(await page.getAttribute('[data-command=composition_undo]', 'title')));
    await page.focus('.dock-action[data-value=microphone]');
    await page.keyboard.press('Shift+Tab');
    const focusHint = await page.evaluate(() => {
      const target = document.activeElement, t = document.getElementById('action-tip');
      return {value: target.dataset.value, visible: target.matches(':focus-visible'), shown: !t.hidden, text: t.textContent};
    });
    check('keyboard focus shows the hint at once', focusHint.value === 'keyboard' && focusHint.visible && focusHint.shown && focusHint.text.includes('Alt'), JSON.stringify(focusHint));

    // ---- Menus: the Add menu shows the tool keys; Shift+T opens it.
    await focusTimeline();
    let mark = requests.length;
    await page.keyboard.press('Shift+T');
    await page.waitForSelector('.create-menu [role=menuitem]');
    const menuKeys = await page.$$eval('.create-menu [data-create-tool]', items => items.map(i => [i.dataset.createTool, i.querySelector('.menu-keycap')?.textContent.trim()]));
    check('Shift+T opens the Add menu and its items show their keycaps', JSON.stringify(menuKeys) === JSON.stringify([['microphone', 'AltV'], ['keyboard', 'AltK'], ['beats', 'AltB']])
      || menuKeys.every(([tool, keys]) => keys && keys.endsWith({microphone: 'V', keyboard: 'K', beats: 'B'}[tool])), JSON.stringify(menuKeys));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.create-menu'));
    check('opening the menu writes nothing', !writesSince(mark).length, JSON.stringify(writesSince(mark)));

    // ---- Tools: Alt+K, Alt+V, Alt+B open and close; F focuses the arrangement.
    await focusTimeline();
    await page.keyboard.press('Alt+K');
    await page.waitForSelector(`${D} [data-kb-main]`);
    check('Alt+K opens the Keyboard', (await dockState()).tool === 'keyboard');
    await settle(800);
    await page.keyboard.press('Alt+V');
    await page.waitForFunction(() => globalThis.miaDockProbe.state().tool === 'microphone');
    await settle(500);
    await page.keyboard.press('Alt+B');
    await page.waitForFunction(() => globalThis.miaDockProbe.state().tool === 'beats');
    await settle(500);
    await page.keyboard.press('Alt+B');
    await page.waitForFunction(() => !globalThis.miaDockProbe.state().open);
    check('Alt+V and Alt+B switch the tool, the same keys again close it', true);
    await page.click(`.music-block[data-value="${clip}"]`);
    await page.focus('[data-command=zoom_in]');
    await page.keyboard.press('f');
    check('F moves the focus to the selected Clip', await page.evaluate(value => document.activeElement?.dataset.value === value, clip));

    // ---- Ctrl+D: duplicate on the focused selected Clip, Docs mode elsewhere.
    mark = requests.length;
    await page.keyboard.press('Control+d');
    await page.waitForFunction(count => document.querySelectorAll('.arrangement-scroll .music-block[data-command=clip]').length > count, 1, {timeout: 20000});
    const after = (await inspect()).project.clips;
    check('Ctrl+D on the selected Clip duplicates it right after itself', after.length === 2 && after.some(c => c.start === 8) && writesSince(mark).includes('clip_duplicate') && !(await docsOn()),
      JSON.stringify({clips: after.map(c => c.start), writes: writesSince(mark)}));
    await focusTimeline();
    await page.keyboard.press('Control+d');
    check('Ctrl+D elsewhere turns Docs mode on', await docsOn());
    await page.click('[data-command=composition_undo]');
    await page.waitForSelector('#docs-sheet:not([hidden]) [data-docs-keys]');
    check('the Docs explanation names the keys of the control', (await page.textContent('#docs-sheet [data-docs-keys]')).includes('Z'));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+d');
    check('Ctrl+D again leaves Docs mode', !(await docsOn()));

    // ---- Undo, repeat and Space.
    await focusTimeline();
    mark = requests.length;
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.querySelectorAll('.arrangement-scroll .music-block[data-command=clip]').length === 1, null, {timeout: 20000});
    check('Ctrl+Z undoes as a new revision', writesSince(mark).includes('composition_undo'), JSON.stringify(writesSince(mark)));
    mark = requests.length;
    await page.evaluate(() => document.getElementById('arrangement-scroll').dispatchEvent(new KeyboardEvent('keydown', {key: 'z', code: 'KeyZ', ctrlKey: true, repeat: true, bubbles: true, cancelable: true})));
    await settle(500);
    check('a repeated key never repeats an action', !writesSince(mark).length, JSON.stringify(writesSince(mark)));
    const ruler = await page.locator('#arrangement-ruler').boundingBox();
    await page.mouse.click(ruler.x + ruler.width * 0.1, ruler.y + ruler.height / 2);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.time() > 0, null, {timeout: 30000});
    await focusTimeline();
    const before = await page.evaluate(() => globalThis.miaPlaybackProbe.active());
    await page.keyboard.press('Space');
    await settle(300);
    check('Space plays or pauses the transport', await page.evaluate(() => globalThis.miaPlaybackProbe.active()) !== before);
    if (await page.evaluate(() => globalThis.miaPlaybackProbe.active())) { await page.keyboard.press('Space'); await settle(200); }

    // ---- Record and Loop in the open tool; musical keys never edit, record or open anything.
    await focusTimeline();
    await page.keyboard.press('Alt+K');
    await page.waitForSelector(`${D} [data-overdub=record]`);
    await page.focus(`${D} [data-overdub=record]`);
    await page.keyboard.press('Shift');
    await focusTimeline();
    const loop = () => page.isChecked(`${D} [name=overdub-loop]`);
    const looped = await loop();
    await page.keyboard.press('l');
    await settle(150);
    check('L toggles Loop in the open tool', await loop() !== looped);
    await page.keyboard.press('l');
    await page.click(`${D} [data-kb=toggle]`);
    await page.waitForFunction(() => document.body.classList.contains('musical-keys'));
    const codes = await page.evaluate(() => globalThis.miaKeyboardProbe.codes());
    mark = requests.length;
    const state = () => page.getAttribute(`${D} [data-overdub-state]`, 'data-overdub-state');
    const idle = await state();
    for (const key of ['r', 'l', 'f', 'T', 'q', 'y', 'u']) { await page.keyboard.press(key === 'T' ? 'Shift+T' : key); await settle(60); }
    check('musical keys never record, loop, open the Add menu or move the focus', await state() === idle && await loop() === looped && !(await page.$('.create-menu'))
      && !writesSince(mark).length && await page.evaluate(() => document.body.classList.contains('musical-keys')), JSON.stringify({idle, now: await state(), writes: writesSince(mark)}));
    const held = Object.keys(codes).find(code => /^Key[A-Z]$/.test(code));
    await page.keyboard.down(held);
    await settle(120);
    const sounding = await page.evaluate(() => globalThis.miaKeyboardProbe.held().length);
    await page.keyboard.press('Alt+K');
    await page.waitForFunction(() => !globalThis.miaDockProbe.state().open);
    await page.keyboard.up(held);
    check('closing the tool with Alt+K while a note is held releases it', sounding === 1 && await page.evaluate(() => globalThis.miaKeyboardProbe.held().length) === 0,
      JSON.stringify({sounding}));
    await focusTimeline();
    await page.keyboard.press('Alt+K');
    await page.waitForSelector(`${D} [data-overdub=record]:not([disabled])`, {timeout: 30000});
    await focusTimeline();
    await page.keyboard.press('r');
    await page.waitForFunction(() => !['idle', 'ready', 'loading'].includes(document.querySelector('[data-overdub-state]').dataset.overdubState), null, {timeout: 20000});
    check('R records against the song with musical keys off', true);
    await page.keyboard.press('r');
    await page.waitForFunction(() => ['idle', 'ready'].includes(document.querySelector('[data-overdub-state]').dataset.overdubState), null, {timeout: 20000});
    check('R again stops', true);
    await page.click(`${D} [data-dock=close]`).catch(() => {});

    // ---- The reference: search, remap, collision, reserved keys, reset.
    await focusTimeline();
    await page.keyboard.press('?');
    await page.waitForSelector('#shortcut-sheet');
    check('? opens the reference with the search focused', await page.evaluate(() => document.activeElement?.id === 'shortcut-search'));
    await page.keyboard.type('duplicate');
    const found = await page.$$eval('.shortcut-row:not([hidden])', rows => rows.map(r => [r.dataset.shortcutRow || 'fixed', r.dataset.search.includes('duplicate')]));
    check('searching lists only the matching actions', ['clip.duplicate', 'capture.duplicate', 'lab.duplicate'].every(id => found.some(([row]) => row === id))
      && found.every(([, hit]) => hit) && !found.some(([row]) => row === 'composition.undo'), JSON.stringify(found));
    await page.fill('#shortcut-search', 'ctrl+z');
    check('searching by keys finds Undo', await page.isVisible('[data-shortcut-row="composition.undo"]'));
    await page.fill('#shortcut-search', '');
    await page.click('[data-remap="composition.undo"]');
    await page.keyboard.press('Control+u');
    check('a remap takes effect in the reference at once', (await page.textContent('[data-shortcut-row="composition.undo"] [data-shortcut-keys]')).replace(/\s/g, '') === 'CtrlU');
    check('the change is stored in this browser', (await page.evaluate(() => localStorage.getItem('mia:shortcuts'))).includes('Ctrl+U'));
    await page.click('[data-remap="tool.record"]');
    await page.keyboard.press('l');
    check('a key another action uses in the same place is refused', (await page.textContent('#shortcut-status')).includes('Already Loop'), await page.textContent('#shortcut-status'));
    await page.click('[data-remap="tool.record"]');
    await page.keyboard.press('Control+t');
    check('a key the browser keeps is refused', (await page.textContent('#shortcut-status')).includes('browser'), await page.textContent('#shortcut-status'));
    await page.click('[data-remap="clip.duplicate"]');
    await page.keyboard.press('Escape');
    check('Esc cancels a change and keeps the sheet open', await page.isVisible('#shortcut-sheet') && (await page.textContent('#shortcut-status')).includes('Unchanged'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('shortcut-sheet'));
    check('the control hint follows the remap', await aria('[data-command=composition_undo]') === 'Control+U');
    await page.hover('[data-command=composition_undo]');
    await page.waitForFunction(() => !document.getElementById('action-tip').hidden);
    check('the hover hint shows the new keys', JSON.stringify((await tip()).keys) === '["Ctrl+U"]', JSON.stringify(await tip()));
    await focusTimeline();
    mark = requests.length;
    await page.keyboard.press('Control+z');
    await settle(500);
    check('the old keys no longer undo', !writesSince(mark).includes('composition_undo'), JSON.stringify(writesSince(mark)));
    await page.keyboard.press('Control+u');
    await page.waitForFunction(() => document.querySelector('.arrangement-scroll .music-block[data-command=clip]')?.style.getPropertyValue('--at') === '0%', null, {timeout: 20000}).catch(() => {});
    await settle(300);
    check('the new keys undo', writesSince(mark).includes('composition_undo'), JSON.stringify(writesSince(mark)));
    await focusTimeline();
    await page.keyboard.press('?');
    await page.waitForSelector('#shortcut-sheet');
    await page.click('[data-reset="composition.undo"]');
    check('Reset restores the original keys', (await page.textContent('[data-shortcut-row="composition.undo"] [data-shortcut-keys]')).replace(/\s/g, '') === 'CtrlZ');
    await page.click('[data-remap="tool.loop"]');
    await page.keyboard.press('Backspace');
    check('Backspace removes the keys of an action', (await page.textContent('[data-shortcut-row="tool.loop"] [data-shortcut-keys]')).includes('No keys'));
    await page.click('#shortcut-reset-all');
    check('Reset all restores every key', (await page.evaluate(() => localStorage.getItem('mia:shortcuts'))) === '{}');
    await page.keyboard.press('Escape');
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    console.log(JSON.stringify({passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok), checks: results.map(r => r.name)}, null, 1));
    await browser.close();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
