// SPDX-License-Identifier: GPL-3.0-or-later
// Beat Maker layout and sound identity browser check on synthetic projects, against a running Mia:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_OUT=/tmp/beat-layout node verify-beat-maker-layout.cjs
// The dock's Beat Maker puts the rhythm controls left, the largest circle that fits centred, and Rings, audition and
// the arrangement right, at about 25/50/25 of its width with no stretched control. Sounds show a glyph for what they
// are (in the choices, the chosen value, the circle and the percussion Tracks), with a fallback glyph and a keyboard
// listbox. The stroke, Ring and division keys act only inside the Beat Maker. A rhythm is placed and reopened.
// MIA_SIZES lists parent (screen) sizes; MIA_CHROME is the browser chrome taken from their height (default 87).
// MIA_THEMES lists the themes measured (default dark,light); the interaction part runs once, in the first theme.
// MIA_REPORT=1 measures without failing and skips the interaction part (the before half of a before/after comparison).
// It creates the projects "Beat layout empty <time>" and "Beat layout song <time>" in the running workspace.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const out = process.env.MIA_OUT || '';
const chrome = Number(process.env.MIA_CHROME ?? 87);
const themes = (process.env.MIA_THEMES || 'dark,light').split(',');
const reportOnly = process.env.MIA_REPORT === '1';
const parents = (process.env.MIA_SIZES || '1366x768,1920x1080,2048x1152,3440x1440').split(',').map(s => s.split('x').map(Number));
const results = [], measurements = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok && !reportOnly) throw new Error(`${name} failed ${detail}`);
};
const B = '#creative-dock [data-beat-maker]';

const EXPECTED_KINDS = {'Felt Tick': 'click', 'Focus Click': 'click', 'Glass Switch': 'click', 'Snare Cloud': 'snare', 'Copper Drop': 'drop',
  'Brush Scatter': 'shaker', 'Cracked Shell': 'shaker', 'Soft Thud': 'kick', 'Hollow Mallet': 'tom', 'Paper Snap': 'snap',
  'Low Punch': 'kick', 'Dust Brush': 'shaker', 'Tin Strike': 'cymbal', 'Wooden Ping': 'percussion'};

function beatLayout() {
  const r = el => { const b = el.getBoundingClientRect(); return {x: Math.round(b.left), y: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height)}; };
  const dock = document.querySelector('#creative-dock'), body = dock.querySelector('.creative-dock-body'), host = dock.querySelector('[data-beat-maker]');
  const svg = host.querySelector('[data-beat-circle]');
  const transport = document.querySelector('.transport');
  const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const controls = [...host.querySelectorAll('button, select, input, [role=button]')].filter(el => shown(el) && !el.closest('[role=listbox], [data-beat-circle]'));
  const panels = [...host.querySelectorAll('.beat-panel')];
  const hostBox = host.getBoundingClientRect(), bodyBox = body.getBoundingClientRect();
  const widest = controls.map(el => ({el: el.dataset.beat || el.name || el.className || el.tagName, w: Math.round(el.getBoundingClientRect().width)})).sort((a, b) => b.w - a.w)[0];
  const outside = controls.filter(el => {
    const b = el.getBoundingClientRect(), panel = el.closest('.beat-panel');
    if (panel) { const p = panel.getBoundingClientRect(); return b.left < p.left - 1 || b.right > p.right + 1; }
    return b.left < bodyBox.left - 1 || b.right > bodyBox.right + 1 || b.top < bodyBox.top - 1 || b.bottom > bodyBox.bottom + 1;
  }).map(el => el.dataset.beat || el.name || el.className);
  const part = sel => { const el = host.querySelector(sel); return el ? r(el) : null; };
  return {dock: r(dock), body: r(body), host: r(host), circle: r(svg), rhythm: part('[data-beat-rhythm]'), centre: part('[data-beat-centre]'), side: part('[data-beat-side]'),
    message: part('[data-beat-message]'), messageInRhythm: Boolean(host.querySelector('[data-beat-rhythm] > [data-beat-message]')), play: part('[data-beat=play], [data-beat=stop]'), widest, outside, controls: controls.length,
    panelsScroll: panels.map(p => p.scrollHeight > p.clientHeight + 1), bodyScroll: body.scrollHeight - body.clientHeight,
    transportTop: transport ? Math.round(transport.getBoundingClientRect().top) : innerHeight,
    pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    pageOverflowY: document.documentElement.scrollHeight - document.documentElement.clientHeight,
    hostWidth: Math.round(hostBox.width)};
}

async function main() {
  if (out) fs.mkdirSync(out, {recursive: true});
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const setup = await browser.newPage();
  const errors = [];
  const call = (page, operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token}, body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  await setup.goto(appURL);
  await setup.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
  const stamp = new Date().toISOString().slice(11, 19);
  const empty = (await call(setup, 'create', {title: `Beat layout empty ${stamp}`, kind: 'composition', schema_version: 2})).project;
  const song = (await call(setup, 'create', {title: `Beat layout song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 104})).project;
  const act = async (operation, args) => call(setup, operation, {project_id: song, revision: (await call(setup, 'composition_inspect', {project_id: song})).revision, ...args});
  for (const name of ['Intro', 'Verse', 'Chorus', 'Outro']) await act('section_append', {name, duration: 16});
  await setup.close();

  const open = async (page, project) => {
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.waitForTimeout(400);
    if (!(await page.isVisible(`${B}`))) await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-beat-circle]`);
    await page.waitForFunction(() => document.querySelectorAll('#creative-dock [data-glyph-select=beat-sound] [role=option]').length > 1 || document.querySelectorAll('#creative-dock [name=beat-sound] option').length > 1, null, {timeout: 60000});
    await page.waitForTimeout(400);
  };

  try {
    for (const theme of themes) for (const [pw, ph] of parents) {
      const width = pw, height = ph - chrome, size = `${pw}x${ph}`;
      const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
      await context.addInitScript(value => { localStorage.setItem('mia:theme', JSON.stringify(value)); localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:studio-layout'); }, theme);
      const page = await context.newPage();
      page.on('pageerror', e => errors.push(`${size} ${theme}: ${e.message}`));
      for (const [state, project] of [['song', song], ['empty', empty]]) {
        const label = `${size} ${theme} ${state}`;
        await open(page, project);
        const at = await page.evaluate(beatLayout);
        measurements[label] = at;
        if (out) await page.screenshot({path: path.join(out, `${size}-${theme}-${state}.png`)});
        const diameter = Math.min(at.circle.w, at.circle.h);
        check(`${label}: no page overflow`, at.pageOverflowX <= 1 && at.pageOverflowY <= 1, JSON.stringify([at.pageOverflowX, at.pageOverflowY]));
        check(`${label}: the dock stays above the transport`, at.body.b <= at.transportTop + 1, JSON.stringify([at.body.b, at.transportTop]));
        check(`${label}: the circle is at least the former fixed 220 px`, diameter >= 220, diameter);
        if (reportOnly && !at.centre) continue;
        const share = part => part.w / at.host.w;
        measurements[label].shares = {rhythm: Math.round(share(at.rhythm) * 100), centre: Math.round(share(at.centre) * 100), side: Math.round(share(at.side) * 100)};
        check(`${label}: rhythm left, circle centred, Rings right at about 25/50/25`, at.rhythm.r <= at.centre.x && at.centre.r <= at.side.x
          && share(at.rhythm) >= 0.18 && share(at.rhythm) <= 0.32 && share(at.centre) >= 0.4 && share(at.centre) <= 0.58 && share(at.side) >= 0.18 && share(at.side) <= 0.32,
          JSON.stringify(measurements[label].shares));
        const cx = at.circle.x + at.circle.w / 2, cy = at.circle.y + at.circle.h / 2;
        check(`${label}: the circle is centred in its column`, Math.abs(cx - (at.centre.x + at.centre.w / 2)) <= 2 && Math.abs(cy - (at.centre.y + at.centre.h / 2)) <= 2,
          JSON.stringify({circle: at.circle, centre: at.centre}));
        check(`${label}: the circle is the largest that fits its column`, diameter >= Math.min(at.centre.w, at.centre.h) - 2 && at.circle.r <= at.centre.r + 1 && at.circle.b <= at.centre.b + 1,
          JSON.stringify({circle: at.circle, centre: at.centre}));
        check(`${label}: no control stretches (widest under 30 % of the Beat Maker)`, at.widest.w <= 0.3 * at.host.w, JSON.stringify(at.widest));
        check(`${label}: every control sits inside its column or the dock`, !at.outside.length, at.outside.join());
        check(`${label}: the Beat Maker fills the dock without scrolling it`, at.bodyScroll <= 1 && at.host.b <= at.body.b + 1, JSON.stringify([at.bodyScroll, at.host, at.body]));
        check(`${label}: the message belongs to the rhythm column`, at.messageInRhythm);
        check(`${label}: Play is in view without scrolling`, at.play.b <= at.side.b + 1 && at.play.y >= at.side.y - 1, JSON.stringify(at.play));
      }
      await context.close();
    }
    if (reportOnly) return;

    const theme = themes[0];
    const context = await browser.newContext({viewport: {width: 1920, height: 993}, deviceScaleFactor: 1, colorScheme: theme});
    await context.addInitScript(value => { localStorage.setItem('mia:theme', JSON.stringify(value)); localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:studio-layout'); }, theme);
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(`interaction: ${e.message}`));
    const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
    const settle = (ms = 150) => page.waitForTimeout(ms);
    const step = (ring, s) => `${B} .beat-step[data-ring="${ring}"][data-step="${s}"]`;
    const stroke = () => page.getAttribute(`${B} [data-beat=stroke][aria-pressed=true]`, 'data-value');
    const cells = async ring => (await beats('rhythm')).rings[ring].cells;
    await open(page, song);
    await page.click(`${B} [data-beat=preset][data-value=straight]`);
    await page.click(`${B} [data-beat=tool][data-value=draw]`);
    await settle();

    await page.focus(step(1, 0));
    await page.keyboard.press('ArrowRight');
    check('Right moves along the Ring', JSON.stringify(await beats('cursor')) === JSON.stringify({ring: 1, step: 1}));
    await page.keyboard.press('Home');
    await page.keyboard.press('End');
    check('Home and End reach the first and last step', (await beats('cursor')).step === 7);
    await page.keyboard.press('ArrowDown');
    check('Down moves to the Part inside, Part 1, and makes it current', (await beats('cursor')).ring === 0 && await page.getAttribute(`${B} .beat-ring-row[data-ring-row="0"]`, 'class').then(c => c.includes('current'))
      && (await page.textContent(`${B} [data-beat-settings-ring]`)).trim() === 'Part 1');
    await page.keyboard.press('ArrowUp');
    check('Up moves to the Part outside', (await beats('cursor')).ring === 1 && (await page.textContent(`${B} [data-beat-settings-ring]`)).trim() === 'Part 2');
    await page.keyboard.press('Home');

    const pressed = {};
    for (const [key, value] of [['2', 'accent'], ['3', 'hold'], ['4', 'rest'], ['1', 'hit']]) { await page.keyboard.press(key); await settle(80); pressed[key] = await stroke(); }
    check('1 to 4 choose Hit, Accent, Hold and Rest inside the Beat Maker', JSON.stringify(pressed) === JSON.stringify({2: 'accent', 3: 'hold', 4: 'rest', 1: 'hit'}), JSON.stringify(pressed));
    check('the focus stays on the step after a stroke key', await page.evaluate(() => document.activeElement?.matches('.beat-step[data-ring="1"][data-step="0"]')));
    const before = await cells(1);
    await page.keyboard.press('Enter');
    check('Enter with Hit on a struck step rests it (toggle)', (await cells(1))[0] === 'rest' && before[0] === 'hit', JSON.stringify(await cells(1)));
    await page.keyboard.press('Enter');
    check('Enter again strikes it', (await cells(1))[0] === 'hit');
    await page.keyboard.press('2');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    check('Accent applies with Enter', (await cells(1))[1] === 'accent', JSON.stringify(await cells(1)));
    await page.keyboard.press('3');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    check('Hold applies with Enter after a stroke', (await cells(1))[2] === 'hold', JSON.stringify(await cells(1)));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Delete');
    check('Delete rests the focused step', (await cells(1))[3] === 'rest', JSON.stringify(await cells(1)));
    await page.keyboard.press('4');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    check('Rest applies with Enter', (await cells(1))[1] === 'rest', JSON.stringify(await cells(1)));
    await page.keyboard.press('1');

    const triplet = async () => (await beats('rhythm')).rings[1].steps;
    await page.keyboard.press('t');
    await settle();
    check('T switches the current Ring from 8 straight to 12 triplet steps', await triplet() === 12
      && await page.getAttribute(`${B} [data-beat=division][data-value=triplet]`, 'aria-pressed') === 'true', await triplet());
    check('the focus stays in the circle after T', await page.evaluate(() => Boolean(document.activeElement?.closest('[data-beat-circle]'))));
    await page.keyboard.press('t');
    await settle();
    check('T switches back to 8 straight steps', await triplet() === 8 && await page.getAttribute(`${B} [data-beat=division][data-value=straight]`, 'aria-pressed') === 'true');
    await page.click(`${B} [data-beat=division][data-value=triplet]`);
    check('the division buttons switch too', await triplet() === 12);
    await page.click(`${B} [data-beat=division][data-value=straight]`);
    await page.click(`${B} [data-beat=preset][data-value=triplet]`);
    await settle();
    check('the Triplet starting point is triplet on its second Ring', (await beats('rhythm')).rings[1].steps === 12);
    await page.click(`${B} [data-beat=ring][data-ring="1"]`);
    check('choosing a Ring makes it current', (await beats('cursor')).ring === 1 && await page.getAttribute(`${B} [data-beat=division][data-value=triplet]`, 'aria-pressed') === 'true');
    await page.click(`${B} [data-beat=preset][data-value=straight]`);
    await settle();
    check('the Straight starting point is straight', (await beats('rhythm')).rings[1].steps === 8 && (await beats('rhythm')).rings[0].steps === 4);

    await page.focus(step(0, 0));
    await page.keyboard.press('Shift+R');
    await settle();
    check('Shift+R adds a Ring', (await beats('rhythm')).rings.length === 3);
    await page.keyboard.press('Shift+R');
    await page.keyboard.press('Shift+R');
    await settle();
    check('Rings stop at four and the add control disables', (await beats('rhythm')).rings.length === 4 && await page.isDisabled(`${B} [data-beat=add-ring]`));
    await page.click(`${B} [data-beat=remove][data-ring="3"]`);
    await page.click(`${B} [data-beat=remove][data-ring="2"]`);
    check('Rings are removed with their button', (await beats('rhythm')).rings.length === 2);
    await page.click(`${B} [data-beat=ring][data-ring="1"]`);
    await page.click(`${B} [data-beat=mute][data-ring="1"]`);
    check('Mute toggles a Ring', (await beats('rhythm')).rings[1].muted === true);
    await page.click(`${B} [data-beat=mute][data-ring="1"]`);
    check('and unmutes it', (await beats('rhythm')).rings[1].muted === false);

    const snapshot = async () => JSON.stringify({rhythm: await beats('rhythm'), stroke: await stroke()});
    const kept = await snapshot();
    await page.focus('#arrangement-scroll');
    for (const key of ['2', '3', 't', 'Shift+R']) await page.keyboard.press(key);
    await settle();
    check('outside the Beat Maker its keys do nothing to the rhythm', await snapshot() === kept);
    await page.click(`${B} [data-beat=ring][data-ring="0"]`);
    await page.focus(`${B} [name=beat-steps][data-ring="0"]`);
    await page.keyboard.press('2');
    check('typing in a field does not choose a stroke', await stroke() === 'hit');
    await page.keyboard.press('Escape');
    check('Esc in a field leaves the Beat Maker open', await page.isVisible(`${B}`));

    await page.focus(step(0, 0));
    await page.keyboard.press('?');
    await page.waitForSelector('.shortcut-group[data-scope=rhythm]');
    const sheet = await page.textContent('.shortcut-group[data-scope=rhythm]');
    check('the shortcut sheet lists the Beat Maker keys in their own scope', ['Stroke: Hit', 'Stroke: Rest', 'Add a Part', 'Straight or triplet', 'Rest the focused step'].every(text => sheet.includes(text)), sheet.slice(0, 300));
    await page.keyboard.press('Escape');
    await settle();

    const picker = `${B} [data-glyph-select=beat-sound][data-ring="0"]`;
    const options = await page.$$eval(`${picker} [role=option]`, nodes => nodes.map(n => ({value: n.dataset.value, label: n.querySelector('.glyph-option-name').textContent, kind: n.dataset.kind, glyph: n.querySelector('svg')?.dataset.glyph})));
    check('every sound choice shows the glyph of its kind', options.every(o => o.glyph === o.kind), JSON.stringify(options.filter(o => o.glyph !== o.kind)));
    const present = options.filter(o => EXPECTED_KINDS[o.label]);
    check('the library sounds are identified (kick, snare, tom, cymbal, snap, drop, shaker, click and the fallback)', present.length >= 10
      && present.every(o => o.kind === EXPECTED_KINDS[o.label]), JSON.stringify(present.filter(o => o.kind !== EXPECTED_KINDS[o.label]).concat([{count: present.length}])));
    check('the click is first and a sound Mia cannot place gets the fallback glyph', options[0].value === '' && options[0].glyph === 'click'
      && options.some(o => o.kind === 'percussion'), JSON.stringify(options[0]));
    const kindsSeen = new Set(options.map(o => o.kind));
    measurements.kinds = [...kindsSeen];

    await page.focus(`${picker} .glyph-select-button`);
    await page.keyboard.press('ArrowDown');
    const listbox = await page.evaluate(sel => {
      const select = document.querySelector(sel), list = select.querySelector('[role=listbox]'), button = select.querySelector('button');
      const active = list.getAttribute('aria-activedescendant');
      return {open: !list.hidden, expanded: button.getAttribute('aria-expanded'), focus: document.activeElement === list, active: active && document.getElementById(active)?.dataset.value,
        popup: button.getAttribute('aria-haspopup'), name: button.getAttribute('aria-label'), within: list.getBoundingClientRect().bottom <= innerHeight && list.getBoundingClientRect().top >= 0};
    }, picker);
    check('the sound choice opens as a keyboard listbox on the chosen value', listbox.open && listbox.expanded === 'true' && listbox.focus && listbox.active === '' && listbox.popup === 'listbox'
      && listbox.name.startsWith('Sound of Part 1: Click') && listbox.within, JSON.stringify(listbox));
    await page.keyboard.type('snare');
    const typed = await page.evaluate(sel => { const list = document.querySelector(`${sel} [role=listbox]`); return document.getElementById(list.getAttribute('aria-activedescendant'))?.textContent.trim(); }, picker);
    check('typing a name moves to it', typed.startsWith('Snare Cloud'), typed);
    await page.keyboard.press('Escape');
    check('Esc closes only the list and returns to its button', await page.isHidden(`${picker} [role=listbox]`) && await page.isVisible(B)
      && await page.evaluate(sel => document.activeElement === document.querySelector(`${sel} button`), picker));
    const snap = options.find(o => o.label === 'Paper Snap'), punch = options.find(o => o.label === 'Low Punch');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.type('paper');
    await page.keyboard.press('Enter');
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.sounds().some(s => s.id === id && s.state !== 'loading'), snap.value, {timeout: 120000});
    await settle(300);
    const chosen = await page.evaluate(([sel, B]) => ({button: document.querySelector(`${sel} button svg`)?.dataset.glyph, name: document.querySelector(`${sel} .glyph-select-name`).textContent,
      row: document.querySelector(`${B} .beat-ring-row[data-ring-row="0"]`).dataset.soundKind, ring: document.querySelector(`${B} .beat-ring[data-ring-index="0"]`).dataset.soundKind,
      centre: document.querySelector(`${B} [data-beat-identity] svg`)?.dataset.glyph, centreName: document.querySelector(`${B} .beat-identity-name`)?.textContent}), [picker, B]);
    check('the chosen sound shows its glyph and name on the button, the Ring row, the circle and its centre', chosen.button === 'snap' && chosen.name === 'Paper Snap' && chosen.row === 'snap'
      && chosen.ring === 'snap' && chosen.centre === 'snap' && chosen.centreName === 'Paper Snap', JSON.stringify(chosen));
    check('the step names carry the sound', (await page.getAttribute(step(0, 0), 'aria-label')).startsWith('Part 1 (Snap)'));
    await page.click(`${B} [data-beat=ring][data-ring="1"]`);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="1"] .glyph-select-button`);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="1"] [role=option][data-value="${punch.value}"]`);
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.sounds().some(s => s.id === id && s.state !== 'loading'), punch.value, {timeout: 120000});
    await settle(300);
    check('a second Ring shows its own sound', JSON.stringify(await beats('kinds')) === JSON.stringify(['snap', 'kick']), JSON.stringify(await beats('kinds')));
    const targets = await page.$$eval(`${B} [data-glyph-select=beat-track] .glyph-select-button`, nodes => nodes.map(n => ({glyph: n.querySelector('svg')?.dataset.glyph, name: n.textContent.trim()})));
    check('each new Track is named and marked by its Ring’s sound', JSON.stringify(targets.map(t => t.glyph)) === JSON.stringify(['snap', 'kick'])
      && targets[0].name.includes('Paper Snap') && targets[1].name.includes('Low Punch'), JSON.stringify(targets));
    if (out) await page.locator('#creative-dock').screenshot({path: path.join(out, `identity-${theme}.png`)});
    const play = await page.isEnabled(`${B} [data-beat=play]`);
    await page.click(`${B} [data-beat=play]`);
    await settle(400);
    check('the audition plays from the right column and the centre gives way to the count', play && await beats('playing')
      && await page.getAttribute(`${B} [data-beat-identity]`, 'visibility') === 'hidden');
    await page.click(`${B} [data-beat=stop]`);
    await settle(200);
    check('stopped, the centre shows the sound again', await page.getAttribute(`${B} [data-beat-identity]`, 'visibility') === 'visible');

    await page.click(`${B} [data-beat=add]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.added(), null, {timeout: 240000});
    await page.waitForSelector('#arrangement-scroll .track-header');
    await settle(600);
    const heads = await page.$$eval('#arrangement-scroll .track-header .track-head', nodes => nodes.map(n => ({name: n.querySelector('.name strong').textContent, glyph: n.querySelector('svg')?.dataset.glyph})));
    check('the placed rhythm’s percussion Tracks show their sound’s glyph', heads.some(h => h.name === 'Paper Snap' && h.glyph === 'snap') && heads.some(h => h.name === 'Low Punch' && h.glyph === 'kick'), JSON.stringify(heads));
    const editing = await beats('editing');
    check('after Add the placed rhythm stays open', Boolean(editing?.clip) && editing.origins.length === 2, JSON.stringify(editing));

    await page.click(`${B} [data-beat=edit-stop]`);
    await settle();
    await page.click(`${B} [data-glyph-select=beat-track][data-ring="0"] .glyph-select-button`);
    const tracks = await page.$$eval(`${B} [data-glyph-select=beat-track][data-ring="0"] [role=group] [role=option]`, nodes => nodes.map(n => ({name: n.querySelector('.glyph-option-name').textContent, glyph: n.querySelector('svg')?.dataset.glyph})));
    check('existing percussion Tracks are offered with their glyphs', tracks.some(t => t.name === 'Paper Snap' && t.glyph === 'snap') && tracks.some(t => t.name === 'Low Punch' && t.glyph === 'kick'), JSON.stringify(tracks));
    await page.keyboard.press('Escape');

    await page.click('[data-dock=close]');
    await page.waitForSelector(B, {state: 'detached'}).catch(() => {});
    await settle(400);
    const clip = `#arrangement-scroll .music-block[data-command=clip][data-value="${editing.clip}"]`;
    await page.dblclick(clip);
    await page.waitForFunction(() => Boolean(globalThis.miaDockProbe.beats.editing()), null, {timeout: 20000});
    await page.waitForSelector(`${B} .beat-ring-row[data-ring-row="1"]`);
    await page.waitForFunction(() => JSON.stringify(globalThis.miaDockProbe.beats.kinds()) === JSON.stringify(['snap', 'kick']), null, {timeout: 20000}).catch(() => {});
    check('reopening the placed rhythm restores its Rings and their sounds', (await beats('editing')).clip === editing.clip && JSON.stringify(await beats('kinds')) === JSON.stringify(['snap', 'kick']),
      JSON.stringify(await beats('kinds')));
    const reopened = await page.evaluate(beatLayout);
    check('the reopened rhythm keeps the centred layout', Math.abs(reopened.circle.x + reopened.circle.w / 2 - (reopened.centre.x + reopened.centre.w / 2)) <= 2);
    check('no page errors', !errors.length, errors.join(' | '));
    await context.close();
  } finally {
    await browser.close();
    if (out) fs.writeFileSync(path.join(out, 'measurements.json'), JSON.stringify({results, measurements}, null, 1));
    console.log(JSON.stringify({passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).map(r => r.name + ' ' + r.detail), measurements: Object.fromEntries(Object.entries(measurements).map(([k, v]) => [k, v.circle ? {circle: v.circle.w, shares: v.shares} : v]))}, null, 1));
  }
}

main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
