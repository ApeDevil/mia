// SPDX-License-Identifier: GPL-3.0-or-later
// Tonal Axis on every LYNXtone surface (issue 140) browser check on original synthetic material, against a running Mia:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-tonal-axis-surfaces.cjs
// Covers Studio → Keyboard (E Dorian and other scales, transposition by root and register, simultaneous notes, release,
// octave endpoints, notes outside the scale and outside the octave, pointer play, focus, no request per key), the
// Arrangement's creative dock and the Academy. It creates a project titled "Axis <time>".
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
const sorted = keys => [...keys].sort((a, b) => a - b).join();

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
    requests.push({path: url.pathname});
  });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const probe = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaKeyboardProbe[name](...args), [name, args]);
  const shot = async (selector, name) => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator(selector).first().screenshot({path: path.join(screenshots, `axis-surfaces-${width}x${height}-${theme}-${name}.png`)});
  };
  // The axis as drawn, read from the page inside `frame` (the keyboard frame of one surface).
  const axisDom = frame => page.evaluate(sel => {
    const host = document.querySelector(`${sel} [data-kb-axis]`);
    return {
      notes: [...host.querySelectorAll('[data-ta-note]')].map(n => ({key: Number(n.dataset.taNote), states: n.dataset.taStates.split(' '), outside: n.classList.contains('outside'),
        label: n.querySelector('.ta-note-label')?.textContent || '', left: n.getBoundingClientRect().left + n.getBoundingClientRect().width / 2})),
      scale: [...host.querySelectorAll('.ta-position.scale')].map(p => Number(p.dataset.taOffset)),
      names: [...host.querySelectorAll('.ta-position.scale .ta-name')].map(n => n.textContent),
      degrees: [...host.querySelectorAll('.ta-position.scale .ta-degree')].map(n => n.textContent),
      gaps: [...host.querySelectorAll('[data-ta-gap]')].map(g => g.textContent),
      intervals: [...host.querySelectorAll('[data-ta-interval]')].map(i => i.dataset.taInterval),
      caption: host.querySelector('[data-ta-caption]').textContent,
      legend: host.querySelectorAll('.ta-legend').length,
      left: Object.fromEntries([...host.querySelectorAll('.ta-position')].map(p => [p.dataset.taOffset, p.getBoundingClientRect().left])),
    };
  }, frame);
  // Where the axis sits: inside the frame, ahead of the keys, directly above them and within the page.
  const placement = frame => page.evaluate(sel => {
    const surface = document.querySelector(sel), axis = surface?.querySelector(':scope > [data-kb-axis]'), keys = surface?.querySelector(':scope > [data-kb-diagram]');
    if (!axis || !keys) return {ok: false};
    const a = axis.getBoundingClientRect(), k = keys.getBoundingClientRect(), s = surface.getBoundingClientRect();
    return {ok: true, first: surface.firstElementChild === axis, axisBottom: a.bottom, keysTop: k.top, axisTop: a.top, surfaceTop: s.top,
      axisLeft: a.left, axisRight: a.right, surfaceLeft: s.left, surfaceRight: s.right, axisHeight: a.height, page: document.documentElement.scrollWidth};
  }, frame);
  const directlyAbove = p => p.ok && p.first && p.axisTop >= p.surfaceTop - 1 && p.axisBottom <= p.keysTop + 1 && p.keysTop - p.axisBottom < 24
    && p.axisLeft >= p.surfaceLeft - 1 && p.axisRight <= p.surfaceRight + 1 && p.page <= width;
  const played = dom => sorted(dom.notes.filter(n => n.states.includes('played')).map(n => n.key));
  // At narrow widths the open inspector overlays the workspace: close it before clicking there.
  const freeWorkspace = async over => {
    if (await page.evaluate(sel => { const i = document.getElementById('inspector'), a = document.querySelector(sel).getBoundingClientRect();
      return !i.hidden && i.getBoundingClientRect().width > 0 && i.getBoundingClientRect().left < a.right - 4; }, over)) await page.click('#inspector-toggle');
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { localStorage.removeItem('mia:keyboard-settings'); localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:academy-progress'); });
    const stamp = new Date().toISOString().slice(11, 19);
    const project = (await call('create', {title: `Axis ${stamp}`, kind: 'composition', schema_version: 2})).project;

    // ---- Studio → Keyboard ------------------------------------------------------------------------------------
    const panel = '#keyboard-panel', frame = `${panel} [data-kb-surface]`;
    await page.goto(`${appURL}#studio?view=Keyboard&project=${project}`);
    await page.waitForSelector(`${frame} [data-kb-diagram]`);
    await page.waitForFunction(() => document.querySelector('#keyboard-panel [data-kb-axis] .ta'));
    await freeWorkspace(panel);
    let where = await placement(frame);
    measurements.studio_axis_height = Math.round(where.axisHeight);
    check('Studio Keyboard: the axis is the first part of the keyboard frame, directly above the keys, within the page', directlyAbove(where), JSON.stringify(where));
    check('Studio Keyboard: the axis is compact (no lesson legend)', (await axisDom(frame)).legend === 0 && where.axisHeight < 150, where.axisHeight);
    let dom = await axisDom(frame);
    check('the default axis is C major from the right hand\'s C4 to C5', dom.names.join(' ') === 'C4 D E F G A B C5' && dom.scale.join() === '0,2,4,5,7,9,11,12' && !dom.notes.length, JSON.stringify(dom));

    const mark = () => requests.filter(r => r.path.startsWith('/api/')).length;
    await page.check(`${panel} input[name=root][value="4"]`);
    await page.check(`${panel} input[name=scale][value=dorian]`);
    dom = await axisDom(frame);
    check('E Dorian: E4 F♯ G A B C♯ D E5 at offsets 0 2 3 5 7 9 10 12, degrees 1–8', dom.names.join(' ') === 'E4 F♯ G A B C♯ D E5'
      && dom.scale.join() === '0,2,3,5,7,9,10,12' && dom.degrees.join('') === '12345678', JSON.stringify(dom));
    check('E Dorian steps read W H W W W H W', dom.gaps.join(' ') === 'W H W W W H W', dom.gaps.join(' '));
    const unit = (dom.left[12] - dom.left[0]) / 12;
    check('positions are proportional to half steps', Math.abs(dom.left[3] - dom.left[2] - unit) < 1.5 && Math.abs(dom.left[2] - dom.left[0] - 2 * unit) < 1.5, JSON.stringify(dom.left));

    // Simultaneous notes, release, endpoints, other octaves and notes outside the scale.
    await page.click(`${panel} [data-kb=toggle]`);
    await page.waitForSelector(`${panel} [data-kb-mode=on]`);
    let actions = await probe('actions');
    const code = id => actions[id].code;
    const before = mark();
    for (const id of ['Ri2', 'Rm2', 'Rr2']) await page.keyboard.down(code(id));
    dom = await axisDom(frame);
    await shot(`${panel} [data-kb-instrument]`, 'studio-chord');
    const triad = ['Ri2', 'Rm2', 'Rr2'].map(id => actions[id].key);
    check('a held E minor triad appears at once on the axis (E4 G4 B4, degrees 1 3 5)', played(dom) === sorted(triad) && triad.join() === '64,67,71'
      && /E4 G4 B4 · Em · degrees 1 3 5/.test(dom.caption), `${played(dom)} ${dom.caption}`);
    check('the triad shows its intervals m3 and M3 above the line', dom.intervals.join() === 'm3,M3', dom.intervals.join());
    check('the axis marks the same notes the keyboard holds', sorted((await probe('held')).map(n => n.key)) === played(dom));
    await page.keyboard.up(code('Rm2'));
    dom = await axisDom(frame);
    check('releasing one note removes only that note', played(dom) === sorted([64, 71]), played(dom));
    await page.keyboard.up(code('Ri2')); await page.keyboard.up(code('Rr2'));
    dom = await axisDom(frame);
    check('releasing every note clears the axis', !dom.notes.length && !dom.caption, JSON.stringify(dom.notes));
    const right = Object.entries(actions).filter(([, a]) => a.type === 'note' && a.hand === 'right');
    const top = right.find(([, a]) => a.key === actions.Ri2.key + 12 && !a.altered);
    check('the right hand reaches its octave (degree 8)', Boolean(top));
    await page.keyboard.down(code(top[0]));
    dom = await axisDom(frame);
    check('degree 8 sits at the upper endpoint, not an octave above the line', dom.notes.length === 1 && dom.notes[0].key === 76 && !dom.notes[0].label
      && Math.abs(dom.notes[0].left - dom.left[12]) < 3, JSON.stringify(dom.notes));
    await page.keyboard.up(code(top[0]));
    const outside = right.find(([, a]) => a.altered && a.key === actions.Rr2.key - 1);
    check('the lower key under B plays B♭, outside E Dorian', outside && outside[1].key === 70);
    await page.keyboard.down(code(outside[0]));
    dom = await axisDom(frame);
    check('a note outside the scale sits on its half step and is named', dom.notes.length === 1 && dom.notes[0].outside && dom.notes[0].label === 'A♯'
      && Math.abs(dom.notes[0].left - dom.left[6]) < 3, JSON.stringify(dom.notes));
    await page.keyboard.up(code(outside[0]));
    // The left hand moves the axis to its register; a right-hand note then sounds an octave above it.
    await page.keyboard.down(code('Li2'));
    dom = await axisDom(frame);
    check('a left-hand note draws the axis from the left register (E3 to E4)', dom.names[0] === 'E3' && dom.names.at(-1) === 'E4' && played(dom) === '52', JSON.stringify(dom.names));
    await page.keyboard.down(code('Rr2'));
    dom = await axisDom(frame);
    const high = dom.notes.find(n => n.key === 71);
    check('both hands at once: the right-hand B4 is marked an octave above the line', high && high.label === '↑B4' && played(dom) === '52,71', JSON.stringify(dom.notes));
    await page.keyboard.up(code('Rr2')); await page.keyboard.up(code('Li2'));
    check('the left register stays drawn after release', (await axisDom(frame)).names[0] === 'E3');
    await page.keyboard.down(code('Ri2')); await page.keyboard.up(code('Ri2'));
    check('playing the right hand again returns the axis to E4', (await axisDom(frame)).names[0] === 'E4');
    check('playing made no request', mark() === before, `${mark() - before} requests`);
    await shot(`${panel} [data-kb-instrument]`, 'studio-e-dorian');

    // Transposition: register, root and scale redraw the axis with the keys.
    await page.click(`${panel} [data-kb-register-control=right] .kb-step-up`);
    actions = await probe('actions');
    await page.keyboard.down(code('Ri2'));
    dom = await axisDom(frame);
    check('a register step moves the axis an octave (E5 to E6) with the keys', dom.names[0] === 'E5' && dom.names.at(-1) === 'E6' && played(dom) === '76', JSON.stringify(dom.names));
    await page.keyboard.up(code('Ri2'));
    await page.click(`${panel} [data-kb-register-control=right] .kb-step-down`);
    for (const [root, scale, names, offsets] of [
      [7, 'mixolydian', 'G4 A B C D E F G5', '0,2,4,5,7,9,10,12'],
      [9, 'natural-minor', 'A4 B C D E F G A5', '0,2,3,5,7,8,10,12'],
      [2, 'lydian', 'D4 E F♯ G♯ A B C♯ D5', '0,2,4,6,7,9,11,12']]) {
      await page.check(`${panel} input[name=root][value="${root}"]`);
      await page.check(`${panel} input[name=scale][value=${scale}]`);
      dom = await axisDom(frame);
      check(`${names.split(' ')[0].replace(/\d/, '')} ${scale}: the axis follows root and scale`, dom.names.join(' ') === names && dom.scale.join() === offsets, dom.names.join(' '));
    }
    await page.selectOption(`${panel} [name=scale-more]`, 'harmonic-minor');
    dom = await axisDom(frame);
    check('harmonic minor shows its wider gap of 3 half steps', dom.gaps.includes('3'), dom.gaps.join(' '));
    await page.selectOption(`${panel} [name=scale-more]`, 'chromatic');
    dom = await axisDom(frame);
    check('Chromatic names every half step', dom.scale.length === 13, dom.scale.join());
    actions = await probe('actions');
    await page.keyboard.down(code('Ri2')); await page.keyboard.down(code('Rm2'));
    dom = await axisDom(frame);
    check('in Chromatic, held notes still land on their pitch', played(dom) === sorted([actions.Ri2.key, actions.Rm2.key]) && dom.intervals.length === 1, played(dom));
    await page.keyboard.up(code('Ri2')); await page.keyboard.up(code('Rm2'));
    await page.check(`${panel} input[name=root][value="4"]`);
    await page.check(`${panel} input[name=scale][value=dorian]`);

    // Pointer play and focus.
    actions = await probe('actions');
    await page.locator(`${frame} [data-kb-key=Rm2]`).scrollIntoViewIfNeeded();
    const keyBox = await page.locator(`${frame} [data-kb-key=Rm2]`).boundingBox();
    await page.mouse.move(keyBox.x + keyBox.width / 2, keyBox.y + keyBox.height / 2);
    await page.mouse.down();
    dom = await axisDom(frame);
    check('a pointer press shows its note on the axis', played(dom) === String(actions.Rm2.key), played(dom));
    await page.mouse.up();
    check('a pointer release clears it', !(await axisDom(frame)).notes.length);
    await page.focus(frame);
    await page.keyboard.down(code('Ri2')); await page.keyboard.up(code('Ri2'));
    check('the keyboard frame keeps the focus while notes repaint the axis', await page.evaluate(() => document.activeElement?.hasAttribute('data-kb-surface')));
    check('musical keys are still on', (await page.locator(`${panel} [data-kb-mode]`).getAttribute('data-kb-mode')) === 'on');
    await page.keyboard.press('Escape');

    // ---- Arrangement: the dock's LYNXtone ------------------------------------------------------------------
    const D = '#creative-dock';
    await page.evaluate(() => { localStorage.removeItem('mia:studio-layout'); localStorage.removeItem('mia:creative-dock'); });
    await page.evaluate(p => { location.hash = `#studio?view=Arrangement&project=${p}`; }, project);
    await page.reload();
    await page.waitForSelector('#arrangement-scroll');
    await freeWorkspace('#arrangement-scroll');
    await page.focus('.create-lane .lane-create');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.create-menu');
    await page.click('.create-menu [data-create-tool=keyboard]');
    await page.waitForSelector(`${D} [data-kb-surface] [data-kb-axis] .ta`);
    where = await placement(`${D} [data-kb-surface]`);
    check('Arrangement LYNXtone: the axis sits directly above the keys in the dock\'s keyboard frame', directlyAbove(where), JSON.stringify(where));
    dom = await axisDom(`${D} [data-kb-surface]`);
    check('the dock keeps the Keyboard\'s E Dorian', dom.names.join(' ') === 'E4 F♯ G A B C♯ D E5', dom.names.join(' '));
    await page.click(`${D} [data-kb=toggle]`);
    await page.waitForSelector(`${D} [data-kb-mode=on]`);
    const dockBefore = mark();
    await page.keyboard.down(code('Ri2')); await page.keyboard.down(code('Rr2'));
    dom = await axisDom(`${D} [data-kb-surface]`);
    check('notes held in the dock appear on its axis', played(dom) === '64,71' && dom.intervals.join() === 'P5', `${played(dom)} ${dom.intervals}`);
    await shot(`${D} [data-kb-instrument]`, 'dock');
    await page.keyboard.up(code('Ri2')); await page.keyboard.up(code('Rr2'));
    check('and leave it on release, with no request', !(await axisDom(`${D} [data-kb-surface]`)).notes.length && mark() === dockBefore);
    await page.click(`${D} [data-kb=capture-start]`);
    await page.waitForSelector(`${D} [data-kb-recording]`);
    await page.keyboard.down(code('Rm2'));
    check('capturing still shows the played note on the axis', played(await axisDom(`${D} [data-kb-surface]`)) === '67');
    await page.keyboard.up(code('Rm2'));
    await page.click(`${D} [data-kb=capture-stop]`);
    await page.waitForFunction(() => globalThis.miaKeyboardProbe.capture()?.notes.length === 1);
    check('the capture recorded the note', (await probe('capture')).notes.map(n => n.key).join() === '67');
    await page.keyboard.press('Escape');

    // ---- Academy ----------------------------------------------------------------------------------------------
    await page.evaluate(() => { location.hash = '#academy'; });
    await page.waitForSelector('#academy-panel [data-ac-surface] [data-kb-axis] .ta');
    where = await placement('#academy-panel [data-ac-surface]');
    check('Academy: the axis sits directly above the keys in the lesson keyboard frame', directlyAbove(where), JSON.stringify(where));
    check('Academy keeps its legend and its own axis hook', (await axisDom('#academy-panel [data-ac-surface]')).legend === 1
      && await page.locator('#academy-panel [data-ac-surface] [data-kb-axis][data-ac-axis]').count() === 1);
    check('each surface draws one axis', await page.locator('#academy-panel [data-kb-axis]').count() === 1);

    check('the page raised no errors', !errors.length, errors.join(' | '));
    check('nothing outside Mia was requested', !foreign.length, foreign.join(' '));
  } finally {
    await browser.close();
    console.log(JSON.stringify({viewport: `${width}x${height}`, theme, passed: results.filter(r => r.ok).length, results, measurements}, null, 2));
  }
}

main().catch(error => { console.error(error); process.exit(1); });
