// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker's panels and moving strokes (owner request, 2026-12-19), on a synthetic one-bar 4/4 project. Play
// stays at the top of the right panel while it scrolls. The right panel holds actions; a Part's facts and its selected
// step's position open in a details dialog beside the Part's row, which Esc closes. In Select a struck dot dragged
// along its Part moves to the step it is dropped on (swapping with a stroke there), as one step edit that Undo takes
// back; Esc during the drag puts it back, and Alt+Arrow moves it one step. Empty starts from one silent Part, the loop
// plays it, and keys played with Record on are written into it. No render is needed. Run:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1600x1000 node verify-beat-maker-panels.cjs
// It creates one project titled "Panels <time>". MIA_SCREENSHOTS=DIR saves the dock.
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
const codes = cells => cells.map(c => ({hit: 'x', accent: 'X', hold: '-', rest: '.'})[c]).join('');

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => { try { localStorage.setItem('mia:theme', JSON.stringify(value)); localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:input-open:beats'); } catch {} }, theme);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const B = '#creative-dock [data-beat-maker]', S = `${B} [data-beat-step-inspector]`, F = `${B} [data-beat-part-details]`;
  const I = '#creative-dock [data-tool-input=beats]';
  const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
  const parts = async () => (await beats('rhythm')).rings.map(r => codes(r.cells));
  const settle = (ms = 150) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#creative-dock').screenshot({path: path.join(screenshots, `beat-panels-${width}x${height}-${theme}-${name}.png`)});
  };
  const onPath = (ring, fraction) => page.evaluate(([B, ring, fraction]) => {
    const svg = document.querySelector(`${B} [data-beat-circle]`), track = svg.querySelector(`.beat-ring[data-ring-index="${ring}"] .beat-track`);
    const r = Number(track.getAttribute('r')), point = svg.createSVGPoint();
    point.x = r * Math.sin(2 * Math.PI * fraction); point.y = -r * Math.cos(2 * Math.PI * fraction);
    const at = point.matrixTransform(svg.getScreenCTM());
    return {x: at.x, y: at.y};
  }, [B, ring, fraction]);
  const clickStep = async (ring, s, steps) => { const at = await onPath(ring, s / steps); await page.mouse.click(at.x, at.y); await settle(); };
  const drag = async (ring, steps, from, to, {cancel = false} = {}) => {
    const start = await onPath(ring, from / steps);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let s = from + 1; s <= to; s++) { const at = await onPath(ring, s / steps); await page.mouse.move(at.x, at.y, {steps: 3}); }
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await settle();
  };
  const codeOf = async keyId => Object.entries((await beats('input')).codes).find(([, id]) => id === keyId)?.[0];

  let project = '';
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Panels ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-beat-settings]`);

    // ---- Play stays at the top of the right panel -------------------------------------------------------------------
    const pinned = await page.evaluate(B => {
      const side = document.querySelector(`${B} [data-beat-side]`);
      side.scrollTop = side.scrollHeight;
      const panel = side.getBoundingClientRect(), play = side.querySelector('[data-beat=play]').getBoundingClientRect();
      return {scrolled: side.scrollTop, scrollable: side.scrollHeight > side.clientHeight, top: play.top - panel.top, bottom: panel.bottom - play.bottom};
    }, B);
    check('Play stays at the top of the right panel when it scrolls', pinned.top >= -1 && pinned.top < 12 && pinned.bottom > 0, JSON.stringify(pinned));

    // ---- Facts on the left, actions on the right ---------------------------------------------------------------------
    const right = await page.evaluate(B => {
      const panel = document.querySelector(`${B} [data-beat-settings]`);
      return {facts: ['[data-beat-part-rhythm]', '[data-beat-part-plays]', '[data-beat-part-mix]'].filter(s => panel.querySelector(s)).length,
        actions: ['[data-glyph-select=beat-sound]', '[data-beat=steps]', '[data-beat=patterns]', '[data-beat=clear]', '[data-beat=remove]', '[data-beat=details]'].filter(s => panel.querySelector(s)).length};
    }, B);
    check('the Part inspector holds actions and no facts', right.facts === 0 && right.actions === 6, JSON.stringify(right));
    await page.click(`${B} [data-ring-row="0"] > [data-beat=details]`);
    await page.waitForSelector(`${B} [data-beat-rhythm] [data-ring-row="0"] ${'[data-beat-part-details]'}`);
    const facts = await page.evaluate(F => {
      const dialog = document.querySelector(F);
      return {role: dialog.getAttribute('role'), rhythm: dialog.querySelector('[data-beat-part-rhythm]')?.textContent.replace(/\s+/g, ' ').trim(),
        plays: Boolean(dialog.querySelector('[data-beat-part-plays]')), hint: dialog.querySelector('.beat-step-note')?.textContent || ''};
    }, F);
    check('Details beside the Part row opens its facts on the left', facts.role === 'dialog' && /4 steps/.test(facts.rhythm) && facts.plays && /Select a step/.test(facts.hint), JSON.stringify(facts));
    await clickStep(0, 2, 4);
    const stepped = await page.evaluate(([S, F]) => ({actions: ['[data-beat=step-cell]', '[data-beat=step-accent]', '[data-beat=step-length]', '[data-beat=step-audition]'].every(s => document.querySelector(`${S} ${s}`)),
      position: Boolean(document.querySelector(`${S} [data-beat-step-position]`)), bar: document.querySelector(`${F} [data-beat-step-beat]`)?.textContent,
      velocity: document.querySelector(`${F} [data-beat-step-velocity]`)?.textContent}), [S, F]);
    check('a selected step shows its actions on the right and its position in the open details', stepped.actions && !stepped.position && stepped.bar === '3 of 4 (4/4)' && /92 \(Hit\)/.test(stepped.velocity), JSON.stringify(stepped));
    await shot('details');
    await page.focus(`${F} [data-beat=details]`);
    await page.keyboard.press('Escape');
    await settle();
    check('Esc closes the details and returns the focus to its button', !(await page.$(F)) && await page.evaluate(B => document.activeElement?.matches(`${B} [data-ring-row="0"] > [data-beat=details]`), B));

    // ---- Drag a stroke along its Part ----------------------------------------------------------------------------------
    await page.click(`${B} [data-beat=preset][data-value=straight]`);
    await settle();
    const start = await parts(), edits = (await beats('stepHistory')).undo.length;
    check('Straight: Part 2 strikes every eighth', start[1] === 'xxxxxxxx' && start[0] === 'XxXx', JSON.stringify(start));
    await page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="0"]`);
    await page.click(`${B} [data-beat=clear][data-ring="0"]`);
    await settle();
    check('Clear makes every step of the Part a rest, as one step edit', (await parts())[0] === '....' && (await beats('stepHistory')).undo.length === edits + 1);
    await page.click(`${B} [data-beat=tool][data-value=draw]`);
    await clickStep(0, 0, 4);
    await page.click(`${B} [data-beat=tool][data-value=select]`);
    check('one hit drawn on step 1', (await parts())[0] === 'x...', (await parts())[0]);
    await drag(0, 4, 0, 2);
    let now = await parts();
    check('dragging the dot moves the stroke to the step it is dropped on and selects it', now[0] === '..x.' && now[1] === start[1]
      && JSON.stringify(await beats('inspected')) === JSON.stringify({index: 0, step: 2}), JSON.stringify({now, inspected: await beats('inspected')}));
    const history = await beats('stepHistory');
    check('the move is one step edit', history.undo.length === edits + 3 && /moved to step 3/.test(history.undo.at(-1).text), JSON.stringify(history.undo.at(-1)));
    await drag(0, 4, 2, 3, {cancel: true});
    check('Esc during the drag puts the stroke back', (await parts())[0] === '..x.', (await parts())[0]);
    await page.click(`${B} [data-beat=step-undo]`);
    await settle();
    check('Undo takes the move back', (await parts())[0] === 'x...', (await parts())[0]);
    await clickStep(0, 0, 4);
    await page.focus(`${B} .beat-step[data-ring="0"][data-step="0"]`);
    await page.keyboard.press('Alt+ArrowRight');
    await settle();
    check('Alt+Right moves the selected stroke one step', (await parts())[0] === '.x..' && JSON.stringify(await beats('inspected')) === JSON.stringify({index: 0, step: 1}), (await parts())[0]);
    await clickStep(0, 3, 4);
    await page.click(`${S} [data-beat=step-cell][data-value=hit]`);
    await page.click(`${S} [data-beat=step-accent]`);
    await settle();
    await drag(0, 4, 1, 3);
    check('a stroke dropped on another stroke swaps places with it', (await parts())[0] === '.X.x', (await parts())[0]);
    await clickStep(1, 4, 8);
    check('a plain click on a struck dot still only selects it', JSON.stringify(await beats('inspected')) === JSON.stringify({index: 1, step: 4}) && (await parts())[1] === start[1]);

    // ---- Empty: a silent loop plays, and keys are recorded into it -------------------------------------------------------
    await page.click(`${B} [data-beat=preset][data-value=empty]`);
    await settle();
    check('Empty starts from one silent Part on the counted beats', JSON.stringify(await parts()) === JSON.stringify(['....']));
    await page.click(`${B} [data-beat=play]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing(), null, {timeout: 20000});
    check('a silent loop plays', await beats('playing') && /silent/.test(await page.textContent(`${B} [data-beat-message]`)));
    await page.click(`${I} [data-input=listen]`);
    await page.click(`${I} [data-input=record]`);
    await settle(300);
    const key = await codeOf('Ri2');
    for (let n = 0; n < 3; n++) { await page.keyboard.press(key); await page.waitForTimeout(230); }
    await settle(200);
    now = await parts();
    check('keys played along are recorded into the empty Part', /x/i.test(now[0]), JSON.stringify(now));
    await shot('recorded');
    await page.click(`${B} [data-beat=stop]`);
    await page.keyboard.press('Escape');

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    console.log(JSON.stringify({ok: results.every(r => r.ok) && results.length > 0, checks: results.length, project, results}, null, 1));
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
