// SPDX-License-Identifier: GPL-3.0-or-later
// Snap or free placement of the Beat Maker's strokes (owner request, 2026-12-29), on a synthetic one-bar 4/4 project at
// 120 BPM. Each Part has its own choice. On a free Part a dragged stroke goes to any place on its ring and is scheduled
// there while the other strokes and the snapped Part stay exact; Undo, Alt+arrows, To step and Snap take it back; Add
// writes the place as the Event's beat and the placed beat reopens with it. No render is needed. Run:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1600x1000 node verify-beat-maker-free.cjs
// It creates one project titled "Free <time>". MIA_SCREENSHOTS=DIR saves the dock.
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
  const B = '#creative-dock [data-beat-maker]', S = `${B} [data-beat-step-inspector]`;
  const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
  const settle = (ms = 150) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#creative-dock').screenshot({path: path.join(screenshots, `beat-free-${width}x${height}-${theme}-${name}.png`)});
  };
  const onPath = (ring, fraction) => page.evaluate(([B, ring, fraction]) => {
    const svg = document.querySelector(`${B} [data-beat-circle]`), track = svg.querySelector(`.beat-ring[data-ring-index="${ring}"] .beat-track`);
    const r = Number(track.getAttribute('r')), point = svg.createSVGPoint();
    point.x = r * Math.sin(2 * Math.PI * fraction); point.y = -r * Math.cos(2 * Math.PI * fraction);
    const at = point.matrixTransform(svg.getScreenCTM());
    return {x: at.x, y: at.y};
  }, [B, ring, fraction]);
  const clickStep = async (ring, s, steps) => { const at = await onPath(ring, s / steps); await page.mouse.click(at.x, at.y); await settle(); };
  const slide = async (ring, steps, from, to, {cancel = false} = {}) => {
    const start = await onPath(ring, from / steps);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let k = 1; k <= 12; k++) { const at = await onPath(ring, (from + (to - from) * k / 12) / steps); await page.mouse.move(at.x, at.y); }
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await settle();
  };
  const onsets = async ring => (await beats('timing')).events.filter(e => e.ring === ring).map(e => e.onset);
  const near = (list, wanted, slack = 0.03) => list.length === wanted.length && list.every((at, i) => Math.abs(at - wanted[i]) < slack);
  const pressed = ring => page.getAttribute(`${B} [data-beat-side] [data-beat=placement][data-value=free][data-ring="${ring}"]`, 'aria-pressed');
  const place = (ring, how) => page.click(`${B} [data-beat-side] [data-beat=placement][data-ring="${ring}"][data-value=${how}]`);
  const pickPart = ring => page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="${ring}"]`);

  let project = '';
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Free ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-beat-settings]`);

    await page.click(`${B} [data-beat=preset][data-value=straight]`);
    await settle();
    await pickPart(0);
    check('a Part starts snapped', await pressed(0) === 'false');
    await slide(0, 4, 1, 1.3);
    check('a snapped stroke stays on its step', near(await onsets(0), [0, 1, 2, 3], 1e-9), JSON.stringify(await onsets(0)));
    await pickPart(0);
    await place(0, 'free');
    await settle();
    check('Free is chosen for this Part and moves nothing', await pressed(0) === 'true' && near(await onsets(0), [0, 1, 2, 3], 1e-9));
    await pickPart(1);
    check('the other Part keeps its own choice', await pressed(1) === 'false');

    await slide(0, 4, 1, 1.3);
    check('a dragged stroke is scheduled where it was dropped, the others stay', near(await onsets(0), [0, 1.3, 2, 3]), JSON.stringify(await onsets(0)));
    check('the snapped Part stays exact', near(await onsets(1), [0, .5, 1, 1.5, 2, 2.5, 3, 3.5], 1e-9));
    const drawn = await page.evaluate(B => {
      const dot = document.querySelector(`${B} .beat-step[data-ring="0"][data-step="1"] .beat-dot`), x = Number(dot.getAttribute('cx')), y = Number(dot.getAttribute('cy'));
      return {turn: ((Math.atan2(x, -y) / (2 * Math.PI)) + 1) % 1 * 4, homes: document.querySelectorAll(`${B} .beat-home`).length};
    }, B);
    check('the dot is drawn at its place with a mark on its step', Math.abs(drawn.turn - 1.3) < 0.03 && drawn.homes === 1, JSON.stringify(drawn));
    check('the Step inspector says how far it moved', /later/.test(await page.textContent(`${S} [data-beat-step-offset]`)));
    await shot('slid');
    const slidTo = (await onsets(0))[1];
    await slide(0, 4, slidTo, 2.5);
    check('a stroke can be dragged past another one', near(await onsets(0), [0, 2, 2.5, 3]), JSON.stringify(await onsets(0)));
    await page.click(`${B} [data-beat=step-undo]`);
    await settle();
    check('Undo puts the last slide back', near(await onsets(0), [0, slidTo, 2, 3], 1e-9), JSON.stringify(await onsets(0)));
    await slide(0, 4, slidTo, 1.7, {cancel: true});
    check('Esc during the drag puts it back', near(await onsets(0), [0, slidTo, 2, 3], 1e-9), JSON.stringify(await onsets(0)));
    await clickStep(0, 2, 4);
    check('a click without a drag only selects', near(await onsets(0), [0, slidTo, 2, 3], 1e-9) && (await beats('inspected')).step === 2);
    await page.focus(`${B} .beat-step[data-ring="0"][data-step="2"]`);
    await page.keyboard.press('Alt+ArrowLeft');
    await settle();
    check('Alt+Left moves it a twentieth of a step', near(await onsets(0), [0, slidTo, 1.95, 3], 1e-6), JSON.stringify(await onsets(0)));
    await page.click(`${S} [data-beat=step-home]`);
    await settle();
    check('To step puts one stroke back exactly', near(await onsets(0), [0, slidTo, 2, 3], 1e-9));

    await page.click(`${B} [data-beat=play]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing(), null, {timeout: 20000});
    await slide(0, 4, 3, 3.4);
    await settle(1200);
    const running = await beats('player');
    check('the running loop follows a slide without doubling a stroke', near(await onsets(0), [0, slidTo, 2, 3.4]) && running.doubled === 0 && running.maxWindow > 0, JSON.stringify(running));
    await page.click(`${B} [data-beat=stop]`);

    await pickPart(0);
    await place(0, 'snap');
    await settle();
    check('Snap puts every stroke exactly on its step', near(await onsets(0), [0, 1, 2, 3], 1e-9) && await pressed(0) === 'false');
    await page.click(`${B} [data-beat=step-undo]`);
    await settle();
    const kept = await onsets(0);
    check('Undo returns the free places', near(kept, [0, slidTo, 2, 3.4]) && await pressed(0) === 'true', JSON.stringify(kept));

    for (const [ring, sound] of [[0, 'graph-low-punch'], [1, 'graph-paper-snap']]) {
      await pickPart(ring);
      await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] .glyph-select-button`);
      await page.click(`[role=option][data-value="${sound}"]`);
      await page.waitForFunction(([ring, sound]) => globalThis.miaDockProbe.beats.targets()[ring].sound === sound && globalThis.miaDockProbe.beats.sounds().some(s => s.id === sound && s.state === 'ready'), [ring, sound], {timeout: 60000});
    }
    await page.click(`${B} [data-beat=add]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.editing(), null, {timeout: 120000});
    const placed = (await call('composition_inspect', {project_id: project})).project;
    const pattern = placed.patterns.at(-1), key = (await beats('rhythm')).rings[0].key;
    const written = pattern.events.filter(e => e.key === key).map(e => e.beat);
    check('Add writes each stroke at its place in the song', near(written, kept, 1e-6), JSON.stringify(written));
    await page.reload();
    await page.waitForSelector('#arrangement-scroll');
    const clip = placed.clips.at(-1).id;
    const block = `.arrangement-scroll .music-block[data-command=clip][data-value="${clip}"]`;
    await page.waitForSelector(block);
    await page.dblclick(block);
    await page.waitForFunction(() => globalThis.miaDockProbe?.beats.editing?.(), null, {timeout: 60000});
    await settle(500);
    check('the placed beat reopens with its free places', near(await onsets(0), kept, 1e-6) && Array.isArray((await beats('rhythm')).rings[0].offsets) && !(await beats('rhythm')).rings[1].offsets, JSON.stringify(await onsets(0)));
    await shot('reopened');

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    console.log(JSON.stringify({ok: results.every(r => r.ok) && results.length > 0, checks: results.length, project, results}, null, 1));
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
