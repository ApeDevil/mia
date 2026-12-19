// SPDX-License-Identifier: GPL-3.0-or-later
// Parts from the centre outward and the Part inspector (issue 190, program 189), on a synthetic one-bar 4/4 project:
// Part 1 is the innermost ring and every added or duplicated Part goes outside the others, keeping every existing
// Part's identity, number and colour. Ring chips, list rows, the centre, the inspector and the placed Patterns name the
// same Part after Add, Duplicate, Delete and reopening. A Part is selected from its ring between the dots or from the
// list, also while the loop plays, and selecting changes neither the rhythm nor playback. No render is needed. Run:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1600x1000 node verify-beat-maker-parts.cjs
// It creates one project titled "Parts <time>".
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1600x1000').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 500)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => { try { localStorage.setItem('mia:theme', JSON.stringify(value)); localStorage.removeItem('mia:creative-dock'); } catch {} }, theme);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const B = '#creative-dock [data-beat-maker]';
  const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
  const rhythm = () => beats('rhythm');
  const settle = (ms = 150) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#creative-dock').screenshot({path: path.join(screenshots, `beat-parts-${width}x${height}-${theme}-${name}.png`)});
  };
  const inspect = async project => (await call('composition_inspect', {project_id: project})).project;
  const selected = async () => Number(await page.getAttribute(`${B} [data-beat-settings]`, 'data-ring'));
  const pickRow = async i => { await page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="${i}"]`); await settle(); };
  // A point on a Ring's path halfway between two steps, in page pixels.
  const onPath = (ring, fraction) => page.evaluate(([B, ring, fraction]) => {
    const svg = document.querySelector(`${B} [data-beat-circle]`), track = svg.querySelector(`.beat-ring[data-ring-index="${ring}"] .beat-track`);
    const r = Number(track.getAttribute('r')), point = svg.createSVGPoint();
    point.x = r * Math.sin(2 * Math.PI * fraction); point.y = -r * Math.cos(2 * Math.PI * fraction);
    // In the compact layout the dock body scrolls: bring the point into its view first.
    const body = svg.closest('.creative-dock-body'), view = body.getBoundingClientRect();
    const first = point.matrixTransform(svg.getScreenCTM());
    if (first.y < view.top + 20 || first.y > view.bottom - 20) body.scrollTop += first.y - (view.top + view.bottom) / 2;
    const at = point.matrixTransform(svg.getScreenCTM());
    return {x: at.x, y: at.y};
  }, [B, ring, fraction]);
  const clickPath = async (ring, fraction) => { const at = await onPath(ring, fraction); await page.mouse.click(at.x, at.y); await settle(); };
  const pick = async (ring, sound) => {
    await pickRow(ring);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] .glyph-select-button`);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] [role=option][data-value="${sound}"]`);
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.sounds().some(s => s.id === id && s.state !== 'loading'), sound, {timeout: 120000});
    await settle(300);
  };
  const colours = () => page.evaluate(B => {
    const css = (el, prop) => el ? getComputedStyle(el)[prop] : null;
    return [...document.querySelectorAll(`${B} .beat-ring`)].map(g => {
      const i = Number(g.dataset.ringIndex), row = document.querySelector(`${B} .beat-ring-row[data-ring-row="${i}"]`);
      const struck = g.querySelector('.beat-step:not([data-cell=rest]) .beat-dot');
      return {ring: i, name: g.dataset.ringColour, path: css(g.querySelector('.beat-track'), 'stroke'), point: css(struck, 'fill'),
        chip: css(g.querySelector('.beat-ring-chip circle'), g.classList.contains('current') ? 'fill' : 'stroke'), row: css(row?.querySelector('.beat-swatch'), 'backgroundColor'),
        rowIcon: css(row?.querySelector('.beat-ring-pick > svg'), 'color'), current: g.classList.contains('current'),
        width: Number.parseFloat(css(g.querySelector('.beat-track'), 'strokeWidth'))};
    }).sort((a, b) => a.ring - b.ring);
  }, B);
  const commit = async () => {
    const was = (await beats('added'))?.revision ?? null;
    await page.click(`${B} [data-beat=add], ${B} [data-beat=update]`);
    await page.waitForFunction(was => (globalThis.miaDockProbe.beats.added()?.revision ?? null) !== was
      || /not changed|registered/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''), was, {timeout: 180000});
    await settle(600);
  };

  // What every view says about each Part: its ring radius, chip number, list number, and which Part is selected where.
  const views = () => page.evaluate(B => {
    const parts = [...document.querySelectorAll(`${B} .beat-ring`)].map(g => ({index: Number(g.dataset.ringIndex), radius: Number(g.querySelector('.beat-track').getAttribute('r')),
      chip: g.querySelector('.beat-ring-chip text').textContent.trim(), colour: g.dataset.ringColour, current: g.classList.contains('current')})).sort((a, b) => a.index - b.index);
    const rows = [...document.querySelectorAll(`${B} .beat-ring-row`)].map(row => ({index: Number(row.dataset.ringRow), number: row.querySelector('.beat-ring-number').textContent.trim(),
      current: row.classList.contains('current')}));
    const text = selector => document.querySelector(`${B} ${selector}`)?.textContent.replace(/\s+/g, ' ').trim() || '';
    return {parts, rows, inspector: text('[data-beat-settings-ring]'), inspectors: document.querySelectorAll(`${B} [data-beat-settings]`).length,
      centre: text('.beat-identity-ring'), selected: Number(document.querySelector(`${B} [data-beat-settings]`)?.dataset.ring)};
  }, B);
  // Every view numbers Part n as n and agrees on the selected Part; Part 1 is innermost, the last Part outermost.
  const consistent = (v, selected) => v.parts.every((p, i) => p.index === i && p.chip === String(i + 1) && p.current === (i === selected))
    && v.rows.every((r, i) => r.index === i && r.number === String(i + 1) && r.current === (i === selected)) && v.rows.length === v.parts.length
    && v.inspector === `Part ${selected + 1}` && v.centre === `Part ${selected + 1}` && v.selected === selected && v.inspectors === 1
    && v.parts.every((p, i) => i === 0 || p.radius > v.parts[i - 1].radius);
  const identities = value => value.rings.map(r => [r.id, r.colour]);
  const between = async (index, steps) => clickPath(index, 1.5 / steps);

  let project = '';
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Parts ${stamp}`, kind: 'composition', schema_version: 2, tempo: 100})).project;
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-beat-settings]`);
    await page.waitForSelector(`${B} [data-glyph-select=beat-sound] [role=option][data-value="graph-low-punch"]`, {state: 'attached', timeout: 60000});

    // ---- Part 1 innermost; new Parts outward ---------------------------------------------------------------------------
    let v = await views();
    check('a new rhythm shows Part 1 on the full circle, numbered 1 everywhere', v.parts.length === 1 && v.parts[0].radius === 132 && consistent(v, 0), JSON.stringify(v));
    let value = await rhythm();
    for (const n of [2, 3]) {
      const before = identities(value);
      await page.click(`${B} [data-beat=add-ring]`);
      await settle();
      value = await rhythm();
      v = await views();
      check(`Part ${n} is added outside the others and selected; earlier Parts keep their ids, numbers and colours`, value.rings.length === n
        && same(identities(value).slice(0, n - 1), before) && v.parts[n - 1].radius === 132 && consistent(v, n - 1), JSON.stringify({v, ids: identities(value)}));
    }
    check('three Parts sit a gap apart from the centre outward', same(v.parts.map(p => p.radius), [72, 102, 132]) && new Set(v.parts.map(p => p.colour)).size === 3, JSON.stringify(v.parts));
    const add = await page.evaluate(B => document.querySelector(`${B} [data-beat=add-ring]`).textContent.replace(/\s+/g, ' ').trim(), B);
    check('the list header says Add Part', add.startsWith('Add Part') && (await page.textContent(`${B} #beat-rings-heading`)).trim() === 'Parts', add);
    await shot('three-parts');

    // ---- The Part inspector --------------------------------------------------------------------------------------------
    await pickRow(0);
    await page.click(`${B} [data-ring-row="0"] [data-beat=details]`);
    const inspector = await page.evaluate(B => {
      const panel = document.querySelector(`${B} [data-beat-settings]`), has = selector => Boolean(panel.querySelector(selector));
      const facts = document.querySelector(`${B} [data-ring-row="0"] [data-beat-part-details]`);
      return {ring: panel.dataset.ring, cells: facts.querySelectorAll('[data-beat-part-rhythm] .beat-pattern-cells > i').length, rhythm: facts.querySelector('[data-beat-part-rhythm]').textContent,
        plays: facts.querySelector('[data-beat-part-plays]').textContent, mix: facts.querySelector('[data-beat-part-mix]').textContent, factsInPanel: Boolean(panel.querySelector('[data-beat-part-rhythm]')),
        controls: ['[data-glyph-select=beat-sound]', '[data-beat=steps]', '[data-beat=division]', '[data-beat=patterns]', '[data-beat=solo]', '[data-beat=mute]', '[data-beat=duplicate]', '[data-beat=remove]'].filter(s => !has(s)),
        foreign: [...panel.querySelectorAll('[data-ring]')].filter(node => node.dataset.ring !== panel.dataset.ring).length};
    }, B);
    check('the inspector shows only Part 1 (its rhythm, Track and mix in its details on the left): sound, steps, resolution, patterns, solo, mute, duplicate and delete', inspector.ring === '0' && inspector.cells === value.rings[0].steps
      && /4 steps, 4 struck/.test(inspector.rhythm) && /Click, in this audition only/.test(inspector.plays) && /Mixer/.test(inspector.mix) && !inspector.factsInPanel && !inspector.controls.length && !inspector.foreign, JSON.stringify(inspector));
    await page.click(`${B} [data-ring-row="0"] [data-beat-part-details] [data-beat=details]`);

    // ---- Selecting by ring and list, stopped and playing -------------------------------------------------------------------
    const unchanged = JSON.stringify(await rhythm());
    await between(2, value.rings[2].steps);
    v = await views();
    check('clicking Part 3’s ring between its dots selects it in the circle, list, centre and inspector', consistent(v, 2) && JSON.stringify(await rhythm()) === unchanged, JSON.stringify(v));
    await page.click(`${B} [data-beat=play]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing(), null, {timeout: 10000});
    await settle(300);
    const origin = await beats('origin'), events = JSON.stringify((await beats('timing')).events);
    await between(1, value.rings[1].steps);
    check('during playback the ring selects Part 2 and the loop plays on, unchanged', consistent(await views(), 1) && await beats('playing') && await beats('origin') === origin
      && JSON.stringify((await beats('timing')).events) === events && JSON.stringify(await rhythm()) === unchanged);
    await pickRow(0);
    check('during playback a list row selects Part 1 and the loop plays on, unchanged', consistent(await views(), 0) && await beats('playing') && await beats('origin') === origin
      && JSON.stringify((await beats('timing')).events) === events && JSON.stringify(await rhythm()) === unchanged);
    await page.click(`${B} [data-beat=patterns][data-ring="0"]`);
    await page.click(`${B} [data-beat=pattern][data-value=offbeat]`);
    await settle(300);
    await pickRow(2);
    check('selecting another Part while a pattern is on trial ends the trial, keeps the rhythm and leaves the loop playing', !(await beats('patterns')) && await beats('playing')
      && await beats('origin') === origin && JSON.stringify(await rhythm()) === unchanged && consistent(await views(), 2));
    await page.click(`${B} [data-beat=stop]`);
    await settle();

    // ---- Duplicate and delete keep every view in step --------------------------------------------------------------------
    let before = identities(await rhythm());
    await pickRow(0);
    await page.click(`${B} [data-beat=duplicate][data-ring="0"]`);
    await settle();
    value = await rhythm();
    v = await views();
    check('Duplicate of Part 1 becomes Part 4, outermost and selected, and Parts 1 to 3 keep their ids, numbers and colours', value.rings.length === 4 && same(identities(value).slice(0, 3), before)
      && same(value.rings[3].cells, value.rings[0].cells) && consistent(v, 3) && v.parts[3].radius === 132, JSON.stringify({v, ids: identities(value)}));
    before = identities(value);
    await pickRow(1);
    await page.click(`${B} [data-beat=remove][data-ring="1"]`);
    await settle();
    value = await rhythm();
    v = await views();
    check('Delete of Part 2 renumbers the Parts outside it in every view and selects Part 1', same(identities(value), [before[0], before[2], before[3]]) && consistent(v, 0), JSON.stringify({v, ids: identities(value)}));
    await shot('after-delete');

    // ---- Each list row deletes its own Part; Restore puts the last deleted one back -------------------------------------
    before = identities(await rhythm());
    const cellsBefore = (await rhythm()).rings.map(r => r.cells);
    await page.click(`${B} [data-beat-rhythm] .beat-ring-remove[data-ring="2"]`);
    await settle();
    value = await rhythm();
    check('the bin on the row of Part 3 deletes Part 3 without selecting it first', same(identities(value), before.slice(0, 2)), JSON.stringify(identities(value)));
    check('Restore names the deleted Part', /Restore Part 3/.test(await page.textContent(`${B} [data-beat=restore-ring]`)));
    await page.click(`${B} [data-beat=restore-ring]`);
    await settle();
    value = await rhythm();
    v = await views();
    check('Restore puts Part 3 back with its identity, colour and steps, selected, and leaves no Restore behind',
      same(identities(value), before) && same(value.rings.map(r => r.cells), cellsBefore) && consistent(v, 2) && !(await page.$(`${B} [data-beat=restore-ring]`)), JSON.stringify({v, ids: identities(value)}));
    await page.focus(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="1"]`);
    await page.keyboard.press('Delete');
    await settle();
    value = await rhythm();
    check('Delete on a focused Part row deletes that Part and keeps the focus in the list', same(identities(value), [before[0], before[2]])
      && await page.evaluate(B => Boolean(document.activeElement?.closest(`${B} .beat-ring-row`)), B), JSON.stringify(identities(value)));
    await page.click(`${B} [data-beat=restore-ring]`);
    await settle();
    check('Restore returns it to its own number', same(identities(await rhythm()), before));
    await page.click(`${B} [data-beat=add-ring]`);
    await settle();
    const deleteAll = async () => { while ((await rhythm()).rings.length > 1) { await page.click(`${B} [data-beat-rhythm] .beat-ring-remove[data-ring="0"]`); await settle(); } };
    await deleteAll();
    check('the last Part stays: its row bin is disabled', await page.isDisabled(`${B} [data-beat-rhythm] .beat-ring-remove[data-ring="0"]`));
    await page.click(`${B} [data-beat=restore-ring]`);
    await settle();
    check('only the last deleted Part comes back', (await rhythm()).rings.length === 2 && !(await page.$(`${B} [data-beat=restore-ring]`)));
    await page.click(`${B} [data-beat=add-ring]`);
    await settle();

    // ---- Placement and reopening name the same Parts ----------------------------------------------------------------------
    for (const [i, sound] of [[0, 'graph-low-punch'], [1, 'graph-paper-snap'], [2, 'graph-low-punch']]) await pick(i, sound);
    const placedValue = await rhythm();
    await commit();
    const placed = await inspect(project);
    const names = placed.patterns.map(p => p.name).sort();
    const lines = placed.patterns.map(p => /ring (\d)/.exec(p.description)?.[1]).sort();
    check('each Part becomes a Pattern named for its number, read back under the same number', same(names, ['Beat · Part 1', 'Beat · Part 2', 'Beat · Part 3']) && same(lines, ['1', '2', '3']), JSON.stringify({names, lines}));
    await page.click(`${B} [data-beat=edit-stop]`);
    await page.click('[data-dock=close]');
    await settle(400);
    const third = placed.patterns.find(p => p.name === 'Beat · Part 3'), clip = placed.clips.find(c => c.pattern === third.id);
    await page.dblclick(`#arrangement-scroll .music-block[data-command=clip][data-value="${clip.id}"]`);
    await page.waitForFunction(() => Boolean(globalThis.miaDockProbe.beats.editing()), null, {timeout: 20000});
    await settle(400);
    const reopened = await rhythm();
    v = await views();
    check('the placed rhythm reopens with Part 1 innermost and every Part under its number and steps', same(reopened.rings.map(r => r.cells), placedValue.rings.map(r => r.cells))
      && consistent(v, 0) && same(v.parts.map(p => p.radius), [72, 102, 132]), JSON.stringify({v, steps: reopened.rings.map(r => r.steps)}));
    await pickRow(2);
    await page.click(`${B} [data-ring-row="2"] [data-beat=details]`);
    const plays = await page.textContent(`${B} [data-beat-part-plays]`);
    check('the inspector of a placed Part names its Track', /Track .+ \(placed\)/.test(plays) && /Mixer/.test(await page.textContent(`${B} [data-beat-part-mix]`)), plays);
    await shot('reopened');
    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, viewport: `${width}x${height}`, theme, checks: results.length, project}, null, 1));
  } catch (error) {
    if (screenshots) await page.screenshot({path: path.join(screenshots, `beat-parts-${width}x${height}-${theme}-failure.png`)}).catch(() => {});
    console.log(JSON.stringify({ok: false, viewport: `${width}x${height}`, theme, error: error.message, results, errors}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
