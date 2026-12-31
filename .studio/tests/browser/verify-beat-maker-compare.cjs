// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker's sound drawer (issue 179, program 177), on a synthetic one-bar 4/4 project: Compare beside the
// selected Ring's sound, or the centre of the circle, opens a drawer that pairs every percussion sound with Hit, Accent,
// Hold and Rest while the circle stays in view. Stopped, one click plays that stroke once (Hold in context, Rest as
// silence); playing, it is heard on the running loop in that Ring only, with no restart, no doubled strokes and the
// other Rings unchanged, also under rapid changes. Hold that cannot differ from Hit, audition-only sounds and Rest say
// so before they are played. Apply gives the Ring the sound, Cancel, Close and Esc keep it, the drawing stroke stays
// the circle's own, and Add waits while the drawer is open; a Ring given an audition-only sound shows the missing-sound
// offer of #172 again. No render is needed. Run:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1600x1000 node verify-beat-maker-compare.cjs
// It creates one project titled "Compare <time>".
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
  const D = `${B} [data-beat-compare]`;
  const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
  const settle = (ms = 150) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#creative-dock').screenshot({path: path.join(screenshots, `beat-compare-${width}x${height}-${theme}-${name}.png`)});
  };
  const cell = (sound, stroke) => `${D} [data-beat=audition][data-value="${sound}"][data-stroke="${stroke}"]`;
  // A cell's sound is ready when its candidate is heard, or the drawer says why it is not.
  const audition = async (sound, stroke) => {
    await page.click(cell(sound, stroke));
    await page.waitForFunction(([sound, stroke]) => {
      const c = globalThis.miaDockProbe.beats.compare();
      return c && ((c.heard === sound && c.stroke === stroke) || /could not be prepared/.test(c.status));
    }, [sound, stroke], {timeout: 120000});
    await settle();
  };
  const pickRow = async i => { await page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="${i}"]`); await settle(); };
  const pick = async (ring, sound) => {
    await pickRow(ring);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] .glyph-select-button`);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] [role=option][data-value="${sound}"]`);
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.sounds().some(s => s.id === id && s.state !== 'loading'), sound, {timeout: 120000});
    await settle(300);
  };
  const ringEvents = async ring => (await beats('timing')).events.filter(e => e.ring === ring).map(e => [e.step, e.velocity, Number(e.gateSeconds.toFixed(6))]);
  const visibleCircle = () => page.evaluate(B => {
    const box = document.querySelector(`${B} [data-beat-circle]`).getBoundingClientRect(), body = document.querySelector('#creative-dock .creative-dock-body').getBoundingClientRect();
    return {size: Math.round(Math.min(box.width, box.height)), inView: box.width > 0 && box.top < body.bottom && box.bottom > body.top};
  }, B);

  let project = '';
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Compare ${stamp}`, kind: 'composition', schema_version: 2, tempo: 100})).project;
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-beat-settings]`);
    await page.waitForSelector(`${B} [data-glyph-select=beat-sound] [role=option][data-value="graph-low-punch"]`, {state: 'attached', timeout: 60000});

    // ---- Open from the sound: the drawer replaces the settings and the circle stays --------------------------------
    await pick(0, 'graph-low-punch');
    const before = await beats('rhythm');
    await page.click(`${B} [data-beat=compare][data-ring="0"]`);
    await page.waitForSelector(D);
    const circle = await visibleCircle();
    check('Compare beside the sound opens the drawer in place of the settings, with the circle in view', !(await page.isVisible(`${B} [data-beat-settings]`))
      && circle.inView && circle.size >= 140 && await page.locator(`${B} .beat-step`).count() === 4, JSON.stringify(circle));
    const rows = await page.$$eval(`${D} .beat-compare-row`, nodes => nodes.map(n => ({id: n.dataset.compareSound, preview: n.classList.contains('preview-only'), original: n.classList.contains('original'),
      cells: [...n.querySelectorAll('[data-beat=audition]')].map(c => c.dataset.stroke)})));
    check('every sound is paired with Hit, Accent, Hold and Rest: the Click and the percussion Sound Objects', rows[0].id === '' && ['graph-low-punch', 'graph-dust-brush', 'graph-paper-snap'].every(id => rows.some(r => r.id === id))
      && rows.every(r => same(r.cells, ['hit', 'accent', 'hold', 'rest'])), JSON.stringify(rows.slice(0, 4)));
    check('the Ring’s own sound is marked', rows.find(r => r.original)?.id === 'graph-low-punch');
    const previewOnly = rows.find(r => r.preview);
    check('audition-only sounds say they cannot become a Track', previewOnly && /cannot become a percussion Track/.test(await page.textContent(`${D} .beat-compare-row[data-compare-sound="${previewOnly.id}"] .beat-compare-note`)), JSON.stringify(previewOnly));
    check('the Click’s Hold says it sounds like Hit, and every Rest says it is silence', await page.getAttribute(cell('', 'hold'), 'data-fit') === 'same'
      && /sounds like Hit/.test(await page.getAttribute(cell('', 'hold'), 'aria-label')) && await page.locator(`${D} [data-stroke=rest][data-fit=silent]`).count() === rows.length);
    check('the focus is in the drawer, on the Ring’s sound', await page.evaluate(() => document.activeElement?.matches('[data-beat=audition][data-value="graph-low-punch"][data-stroke=hit]')));
    await shot('stopped');

    // ---- Stopped: one click plays one stroke ---------------------------------------------------------------------------
    await audition('graph-dust-brush', 'hit');
    let demo = await beats('demo');
    check('a click plays the stroke once, not the loop', demo?.stroke === 'hit' && demo.sound === 'graph-dust-brush' && demo.strokes === 1 && !(await beats('playing')), JSON.stringify(demo));
    await audition('graph-dust-brush', 'hold');
    demo = await beats('demo');
    check('Hold is played in context: the stroke, a rest, then the stroke held through the next step', demo?.strokes === 2 && /held through the next step/.test(await page.textContent(`${D} [data-compare-status]`)), JSON.stringify(demo));
    await audition('graph-dust-brush', 'rest');
    demo = await beats('demo');
    check('Rest plays nothing and shows a step of silence', demo?.strokes === 0 && await page.getAttribute(D, 'data-compare-silence') !== null && /silence/.test(await page.textContent(`${D} [data-compare-status]`)));
    await audition('graph-paper-snap', 'accent');
    check('auditioning changes neither the Ring’s sound, its steps nor the drawing stroke', (await beats('choices')).r1 === 'graph-low-punch' && same(await beats('rhythm'), before) && await beats('stroke') === 'hit');
    check('Add waits while the drawer is open', await page.isDisabled(`${B} [data-beat=add]`) && /Apply or cancel/.test(await page.textContent(`${B} [data-beat-blocked]`)));
    // Drawing on the circle stays independent: the drawer's stroke is only heard.
    await page.click(`${B} [data-beat=tool][data-value=draw]`);
    await page.click(`${B} .beat-step[data-ring="0"][data-step="1"]`);
    await settle();
    check('a click on a step while comparing draws with the circle’s own stroke', (await beats('rhythm')).rings[0].cells[1] === 'rest' && (await beats('compare')).stroke === 'accent');
    await page.click(`${B} [data-beat=tool][data-value=select]`);
    await page.click(`${B} .beat-step[data-ring="0"][data-step="1"]`);
    await settle();
    check('in Select a click on a rest strikes it while the drawer stays open', (await beats('rhythm')).rings[0].cells[1] === 'hit' && (await beats('compare')).stroke === 'accent' && await page.isVisible(D));
    await page.click(`${D} [data-beat=compare-cancel]:not(.beat-compare-close)`);
    await settle();
    check('Cancel keeps the Ring’s sound, closes the drawer on the struck step and returns the focus to Compare', !(await beats('compare')) && (await beats('choices')).r1 === 'graph-low-punch'
      && await page.isVisible(`${B} [data-beat-step-inspector][data-step="1"]`) && await page.evaluate(() => document.activeElement?.matches('[data-beat=compare][data-ring="0"]')));
    await page.click(`${B} [data-beat-step-inspector] [data-beat=ring]`);

    // ---- Open from the centre; Esc and the keyboard ---------------------------------------------------------------------
    await page.click(`${B} .beat-compare-hit`);
    await page.waitForSelector(D);
    check('the centre of the circle opens the drawer', await page.isVisible(D));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    const focused = await page.evaluate(() => ({sound: document.activeElement?.dataset.value, stroke: document.activeElement?.dataset.stroke}));
    const order = rows.map(r => r.id), next = order[order.indexOf('graph-low-punch') + 1];
    check('the arrow keys move between strokes and sounds', focused.stroke === 'accent' && focused.sound === next, JSON.stringify({focused, next}));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.compare()?.stroke === 'accent', null, {timeout: 120000});
    check('Enter auditions the focused pair', (await beats('compare')).sound === next);
    await page.keyboard.press('Escape');
    await settle();
    check('Esc closes the drawer, keeps the sound and the dock, and returns the focus to the centre', !(await beats('compare')) && (await beats('choices')).r1 === 'graph-low-punch'
      && await page.isVisible(B) && await page.evaluate(() => document.activeElement?.matches('.beat-compare-hit')));

    // ---- Playing: candidates on the running loop ------------------------------------------------------------------------
    await page.click(`${B} [data-beat=add-ring]`);
    await settle();
    await pick(1, 'graph-paper-snap');
    await page.click(`${B} [data-beat=play]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing(), null, {timeout: 10000});
    await settle(400);
    const started = (await beats('player')).started, ring0 = await ringEvents(0), ring1 = await ringEvents(1), ring1Cells = (await beats('rhythm')).rings[1].cells;
    await page.click(`${B} .beat-compare-hit`);
    await page.waitForSelector(D);
    check('while the loop plays, the centre opens the drawer for the selected Ring and says choices play in the loop', (await beats('compare')).ring === 1
      && await page.getAttribute(`${D} .beat-compare-hint`, 'data-compare-mode') === 'loop');
    await audition('graph-dust-brush', 'accent');
    let player = await beats('player');
    check('a candidate plays on the running loop in that Ring only, without restarting it or sounding twice', player.started === started && player.doubled === 0 && await beats('playing')
      && !(await beats('demo')) && same(await ringEvents(0), ring0) && (await ringEvents(1)).every(e => e[1] === 124), JSON.stringify({player, ring1: await ringEvents(1)}));
    check('the centre shows the candidate while the settings keep the Ring’s sound', /Dust Brush/.test(await page.textContent(`${B} .beat-identity-name`)) && (await beats('choices')).r2 === 'graph-paper-snap');
    await audition('graph-dust-brush', 'hold');
    const heldRing = (await beats('heard')).rings[1].cells;
    check('Hold in the loop: each stroke lasts until the next is due', heldRing.includes('hold') && same((await beats('rhythm')).rings[1].cells, ring1Cells) && same(await ringEvents(0), ring0), JSON.stringify(heldRing));
    await audition('graph-dust-brush', 'rest');
    check('Rest in the loop silences the Ring and leaves the others', (await ringEvents(1)).length === 0 && same(await ringEvents(0), ring0) && (await beats('player')).started === started);
    // Rapid changes: six choices without waiting; the last one is heard, once.
    const burst = [['graph-low-punch', 'hit'], ['', 'accent'], ['graph-paper-snap', 'hold'], ['graph-dust-brush', 'hit'], ['graph-low-punch', 'accent'], ['graph-paper-snap', 'accent']];
    for (const [sound, stroke] of burst) await page.click(cell(sound, stroke));
    await page.waitForFunction(() => { const c = globalThis.miaDockProbe.beats.compare(); return c.heard === 'graph-paper-snap' && c.stroke === 'accent'; }, null, {timeout: 120000});
    await settle(500);
    player = await beats('player');
    check('rapid choices end on the last one, still without a restart or a doubled stroke', player.started === started && player.doubled === 0 && same(await ringEvents(0), ring0)
      && (await ringEvents(1)).every(e => e[1] === 124) && await page.getAttribute(cell('graph-paper-snap', 'accent'), 'aria-pressed') === 'true', JSON.stringify(player));
    await shot('playing');
    await audition('graph-dust-brush', 'hit');
    await page.click(`${D} [data-beat=compare-apply]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.choices().r2 === 'graph-dust-brush', null, {timeout: 20000});
    await settle();
    player = await beats('player');
    check('Apply gives the selected Ring the sound, keeps its strokes and the loop running', !(await beats('compare')) && same((await beats('rhythm')).rings[1].cells, (await beats('heard')).rings[1].cells)
      && same((await ringEvents(1)).map(e => e[1]), ring1.map(e => e[1])) && (await beats('choices')).r1 === 'graph-low-punch' && player.started === started && player.doubled === 0);
    check('the circle and the list show the applied sound', /Dust Brush/.test(await page.textContent(`${B} .beat-ring-row[data-ring-row="1"] .beat-ring-sound`)));

    // ---- Selecting another Ring closes the drawer unchanged ---------------------------------------------------------------
    await page.click(`${B} [data-beat=compare][data-ring="1"]`);
    await audition('graph-low-punch', 'hit');
    await pickRow(0);
    check('selecting another Ring cancels the comparison', !(await beats('compare')) && (await beats('choices')).r2 === 'graph-dust-brush' && await page.isVisible(`${B} [data-beat-settings][data-ring="0"]`));
    await page.click(`${B} [data-beat=stop]`);
    await settle();

    // ---- Placement validity (#172): an applied audition-only sound needs a percussion sound again --------------------------
    await page.click(`${B} [data-beat=compare][data-ring="0"]`);
    await audition(previewOnly.id, 'hit');
    await page.click(`${D} [data-beat=compare-apply]`);
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.choices().r1 === id, previewOnly.id, {timeout: 60000});
    await settle(300);
    check('a Ring given an audition-only sound shows the missing-sound offer and Add waits for it', await page.locator(`${B} [data-beat-missing="0"]`).count() === 1 && await page.isDisabled(`${B} [data-beat=add]`));
    await page.click(`${B} [data-beat-missing="0"] [data-beat=use-sound]`);
    await page.waitForFunction(() => !document.querySelector('#creative-dock [data-beat-missing]'), null, {timeout: 60000});
    check('the offer gives the Ring a percussion Sound Object and Add is possible again', !(await page.isDisabled(`${B} [data-beat=add]`)));
    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, viewport: `${width}x${height}`, theme, checks: results.length, project}, null, 1));
  } catch (error) {
    if (screenshots) await page.screenshot({path: path.join(screenshots, `beat-compare-${width}x${height}-${theme}-failure.png`)}).catch(() => {});
    console.log(JSON.stringify({ok: false, viewport: `${width}x${height}`, theme, error: error.message, results, errors}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
