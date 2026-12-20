// SPDX-License-Identifier: GPL-3.0-or-later
// Musical position in the Step inspector and the Academy (issue 192), and the program 189 scenario, on a synthetic
// 100 BPM 4/4 project. Three Parts (4, 16 and 12 steps) are added from the centre; while the loop plays a dot and the
// ring between dots are inspected without changing anything, and the Step inspector names bar, beat, subdivision and
// spoken count: in a straight 16-step bar step 5 is beat 2 and step 7 the & of 2; triplet, two-bar and uneven (5 across
// 4) Parts are counted without misleading syllables. One step is edited, a drag is drawn and undone, the rhythm is
// placed and reopened with the same positions. The Academy's counting lesson shows the same counts for the same
// steps, and Docs mode explains both. No render is needed. Run:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1600x1000 node verify-beat-maker-position.cjs
// It creates one project titled "Position <time>".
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
const codes = cells => cells.map(c => ({hit: 'x', accent: 'X', hold: '-', rest: '.'})[c]).join('');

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
  const B = '#creative-dock [data-beat-maker]', S = `${B} [data-beat-step-inspector]`, A = '#academy-panel';
  const F = `${B} [data-beat-part-details]`;
  // The facts of the selected step sit in its Part's details on the left: opened from the Step inspector when they
  // show another Part or none.
  const openDetails = async () => {
    const wanted = await page.evaluate(S => document.querySelector(S)?.dataset.ring ?? null, S);
    const shown = await page.evaluate(F => document.querySelector(F)?.dataset.ring ?? null, F);
    if (wanted !== null && shown !== wanted) { await page.click(`${S} [data-beat=details]`); await page.waitForSelector(`${F}[data-ring="${wanted}"]`); }
  };
  const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
  const rhythm = () => beats('rhythm');
  const parts = async () => (await rhythm()).rings.map(r => codes(r.cells));
  const settle = (ms = 150) => page.waitForTimeout(ms);
  const text = async selector => (await page.textContent(selector))?.replace(/\s+/g, ' ').trim() || '';
  const history = async () => (await beats('stepHistory')).undo.length;
  const shot = async (name, selector = '#creative-dock') => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator(selector).screenshot({path: path.join(screenshots, `beat-position-${width}x${height}-${theme}-${name}.png`)});
  };
  const step = (ring, s) => `${B} .beat-step[data-ring="${ring}"][data-step="${s}"]`;
  const onPath = (ring, fraction) => page.evaluate(([B, ring, fraction]) => {
    const svg = document.querySelector(`${B} [data-beat-circle]`), track = svg.querySelector(`.beat-ring[data-ring-index="${ring}"] .beat-track`);
    const r = Number(track.getAttribute('r')), point = svg.createSVGPoint();
    point.x = r * Math.sin(2 * Math.PI * fraction); point.y = -r * Math.cos(2 * Math.PI * fraction);
    const body = svg.closest('.creative-dock-body'), view = body.getBoundingClientRect();
    const first = point.matrixTransform(svg.getScreenCTM());
    if (first.y < view.top + 40 || first.y > view.bottom - 40) body.scrollTop += first.y - (view.top + view.bottom) / 2;
    const at = point.matrixTransform(svg.getScreenCTM());
    return {x: at.x, y: at.y};
  }, [B, ring, fraction]);
  const clickStep = async (ring, s, steps) => { const at = await onPath(ring, s / steps); await page.mouse.click(at.x, at.y); await settle(); };
  const drag = async (ring, steps, route) => {
    const start = await onPath(ring, route[0] / steps);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (const s of route.slice(1)) { const at = await onPath(ring, s / steps); await page.mouse.move(at.x, at.y, {steps: 2}); }
    await page.mouse.up();
    await settle();
  };
  const setSteps = async (ring, n) => {
    await page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="${ring}"]`);
    await page.fill(`${B} [name=beat-steps][data-ring="${ring}"]`, String(n));
    await page.press(`${B} [name=beat-steps][data-ring="${ring}"]`, 'Enter');
    await settle();
  };
  const position = async () => (await openDetails(), {bar: await text(`${F} [data-beat-step-bar]`), beat: await text(`${F} [data-beat-step-beat]`),
    subdivision: await text(`${F} [data-beat-step-subdivision]`), count: await text(`${F} [data-beat-step-count]`),
    now: await page.locator(`${F} .beat-counting .now`).textContent().catch(() => null)});
  const pick = async (ring, sound) => {
    await page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="${ring}"]`);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] .glyph-select-button`);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] [role=option][data-value="${sound}"]`);
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.sounds().some(s => s.id === id && s.state !== 'loading'), sound, {timeout: 120000});
    await settle(300);
  };

  let project = '';
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Position ${stamp}`, kind: 'composition', schema_version: 2, tempo: 100})).project;
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-beat-settings]`);
    await page.waitForSelector(`${B} [data-glyph-select=beat-sound] [role=option][data-value="graph-low-punch"]`, {state: 'attached', timeout: 60000});

    // ---- Three Parts from the centre: 4, 16 and 12 steps -------------------------------------------------------------
    await page.click(`${B} [data-beat=add-ring]`);
    await page.click(`${B} [data-beat=add-ring]`);
    await setSteps(1, 16);
    await setSteps(2, 12);
    check('three Parts: 4, 16 and 12 steps, Part 1 innermost', same((await rhythm()).rings.map(r => r.steps), [4, 16, 12]));
    await page.click(`${B} [data-beat=tool][data-value=draw]`);
    for (const s of [0, 4, 6, 8, 12]) if ((await rhythm()).rings[1].cells[s] !== 'hit') await clickStep(1, s, 16);
    for (const s of [2, 10, 14]) if ((await rhythm()).rings[1].cells[s] === 'hit') await clickStep(1, s, 16);
    await page.click(`${B} [data-beat=tool][data-value=select]`);
    const start = await parts(), edits = await history();
    check('Part 2 strikes steps 1, 5, 7, 9 and 13', start[1] === 'x...x.x.x...x...', start[1]);

    // ---- While the loop plays: inspect a dot and the ring, nothing changes ---------------------------------------------
    await page.click(`${B} [data-beat=play]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing(), null, {timeout: 20000});
    const started = (await beats('player')).started;
    await clickStep(1, 4, 16);
    check('step 5 of a straight 16-step bar is beat 2', same(await position(), {bar: '1 of 1', beat: '2 of 4 (4/4)', subdivision: '1st of 4 sixteenths in beat 2', count: 'Say “2”2e&a', now: '2'}),
      JSON.stringify(await position()));
    await clickStep(1, 6, 16);
    check('step 7 of a straight 16-step bar is the & of 2', same(await position(), {bar: '1 of 1', beat: '2 of 4 (4/4)', subdivision: '3rd of 4 sixteenths in beat 2', count: 'Say “& of 2”2e&a', now: '&'}),
      JSON.stringify(await position()));
    check('the dot names the same position', (await page.getAttribute(step(1, 6), 'aria-label')) === 'Part 2 (Click), step 7 of 16, bar 1 · beat 2 · & of 2: hit (selected)', await page.getAttribute(step(1, 6), 'aria-label'));
    await shot('and-of-two');
    const between = await onPath(1, 7.5 / 16);
    await page.mouse.click(between.x, between.y);
    await settle();
    check('inspecting a dot and the ring while playing changes neither the rhythm, the history nor the loop',
      same(await parts(), start) && await history() === edits && await beats('playing') && (await beats('player')).started === started && (await beats('player')).doubled === 0
      && await page.isVisible(`${B} [data-beat-settings][data-ring="1"]`), JSON.stringify({parts: await parts(), history: await history(), playing: await beats('playing'), player: await beats('player'), started}));

    // ---- Triplets, uneven and two bars ------------------------------------------------------------------------------
    await clickStep(2, 5, 12);
    check('a triplet step is the let of 2, never an &', same(await position(), {bar: '1 of 1', beat: '2 of 4 (4/4)', subdivision: '3rd of 3 eighth-note triplets in beat 2', count: 'Say “let of 2”2triplet', now: 'let'}),
      JSON.stringify(await position()));
    await page.click(`${B} [data-beat=stop]`);
    await setSteps(0, 5);
    await clickStep(0, 2, 5);
    const uneven = await position();
    check('5 steps across 4 beats get no invented count, only their exact place', uneven.beat === '2 of 4 (4/4)' && /No spoken count/.test(uneven.count) && uneven.now === null
      && /5 steps across 4 beats do not divide them evenly; 3\/5 of the way from beat 2 to beat 3/.test(uneven.subdivision), JSON.stringify(uneven));
    check('the uneven dot names its place without a syllable', /step 3 of 5, bar 1 · beat 2 \+ 3\/5: /.test(await page.getAttribute(step(0, 2), 'aria-label')));
    await shot('uneven');
    await setSteps(0, 4);
    await page.selectOption(`${B} [name=beat-bars]`, '2');
    await settle();
    await clickStep(1, 11, 16);
    check('over two bars the same 16 steps are eighths and step 12 is the & of 2 in bar 2', same(await position(), {bar: '2 of 2', beat: '2 of 4 (4/4)', subdivision: '2nd of 2 eighths in beat 2', count: 'Say “& of 2”2&', now: '&'}),
      JSON.stringify(await position()));
    await page.selectOption(`${B} [name=beat-bars]`, '1');
    await settle();
    const oneBar = await parts();

    // ---- Edit only the intended step, draw and undo --------------------------------------------------------------------
    await clickStep(1, 6, 16);
    await page.click(`${S} [data-beat=step-accent]`);
    await settle();
    let now = await parts();
    check('Accent changes only step 7 of Part 2', now[1] === oneBar[1].slice(0, 6) + 'X' + oneBar[1].slice(7) && now[0] === oneBar[0] && now[2] === oneBar[2], JSON.stringify(now));
    await page.click(`${B} [data-beat=tool][data-value=draw]`);
    await drag(2, 12, [6, 8]);
    check('a drag draws on Part 3 only', (await parts())[2].slice(6, 9) === 'xxx' && same((await parts()).slice(0, 2), now.slice(0, 2)));
    await page.click(`${B} [data-beat=step-undo]`);
    await settle();
    check('Undo takes the drag back and keeps the Accent', same(await parts(), now));
    await page.click(`${B} [data-beat=tool][data-value=select]`);

    // ---- Placed and reopened: the same positions ----------------------------------------------------------------------
    for (const [i, sound] of [[0, 'graph-low-punch'], [1, 'graph-paper-snap'], [2, 'graph-paper-snap']]) await pick(i, sound);
    const placedValue = await rhythm();
    await page.click(`${B} [data-beat=add]`);
    await page.waitForFunction(() => Boolean(globalThis.miaDockProbe.beats.added()?.revision), null, {timeout: 180000});
    await settle(600);
    const placed = (await call('composition_inspect', {project_id: project})).project;
    const clip = placed.clips.find(c => placed.patterns.some(p => p.id === c.pattern && p.name === 'Beat'));
    const beat = placed.patterns.find(p => p.id === clip.pattern), key2 = Number(/ring 2 · .* · key (\d+)/.exec(beat.description)[1]);
    const part2 = {events: beat.events.filter(e => e.key === key2)};
    check('step 7, the & of 2, is placed at beat 1.5 with the Accent velocity', part2.events.some(e => e.beat === 1.5 && e.velocity === 124), JSON.stringify(part2.events));
    await page.click(`${B} [data-beat=edit-stop]`).catch(() => {});
    await page.click('[data-dock=close]');
    await settle(400);
    await page.dblclick(`#arrangement-scroll .music-block[data-command=clip][data-value="${clip.id}"]`);
    await page.waitForFunction(() => Boolean(globalThis.miaDockProbe.beats.editing()), null, {timeout: 20000});
    await settle(400);
    check('the placed rhythm reopens unchanged', same((await rhythm()).rings.map(r => r.cells), placedValue.rings.map(r => r.cells)));
    await clickStep(1, 6, 16);
    check('the reopened step 7 still reads the & of 2', (await position()).count.startsWith('Say “& of 2”'));

    // ---- Docs mode explains the position and the words -----------------------------------------------------------------
    await page.click('#docs-toggle');
    await openDetails();
    await page.locator(`${F} [data-beat-step-position]`).click();
    await page.waitForSelector('#docs-sheet:not([hidden])');
    check('Docs mode explains where a step falls', await page.getAttribute('#docs-sheet [data-docs-entry]', 'data-docs-entry') === 'beats.position'
      && /Step 5 of 16 is beat 2 and step 7 the & of 2/.test(await text('#docs-sheet')));
    await page.click('#docs-sheet [data-docs-close]').catch(() => {});
    await page.click('#docs-toggle');
    await page.click('[data-dock=close]').catch(() => {});

    // ---- The Academy counts the same ----------------------------------------------------------------------------------
    await page.evaluate(() => localStorage.removeItem('mia:academy-progress'));
    await page.evaluate(() => { location.hash = '#academy'; });
    await page.waitForSelector(`${A} [data-ac-lesson="counting-a-bar"]`);
    check('the counting lesson is listed after Sound and keys', /After Sound and keys/.test(await text(`${A} [data-ac-lesson="counting-a-bar"] [data-ac-requires]`)));
    await page.click(`${A} [data-ac-lesson="counting-a-bar"] [data-ac="start"]`);
    await page.waitForSelector(`${A} [data-ac-step="the-beat"]`);
    await page.click(`${A} [data-ac="continue"]`);
    await page.waitForSelector(`${A} [data-ac-step="sixteen-steps"] [data-ac-grid]`);
    const labels = await page.locator(`${A} [data-ac-grid-step] .ac-grid-count`).allTextContents();
    check('the lesson grid counts 1 e & a … 4 e & a', labels.join(' ') === '1 e & a 2 e & a 3 e & a 4 e & a', labels.join(' '));
    const shown = await page.locator(`${A} [data-ac-grid-show]`).allTextContents();
    check('the lesson describes steps 5 and 7 as the Step inspector does', /Step 5: bar 1, beat 2\. 1st of 4 sixteenths in beat 2\. Say “2”\./.test(shown[0])
      && /Step 7: bar 1, beat 2\. 3rd of 4 sixteenths in beat 2\. Say “& of 2”\./.test(shown[1]), shown.join(' | '));
    check('the struck steps of the demonstration are marked', same(await page.locator(`${A} .ac-grid-step.sounding`).evaluateAll(n => n.map(x => Number(x.dataset.acGridStep))), [1, 5, 7, 9, 13]));
    await page.evaluate(A => {
      globalThis.litSteps = [];
      new MutationObserver(() => { const n = document.querySelector(`${A} .ac-grid-step.now`); if (n && globalThis.litSteps.at(-1) !== n.dataset.acGridStep) globalThis.litSteps.push(n.dataset.acGridStep); })
        .observe(document.querySelector(A), {subtree: true, attributes: true, attributeFilter: ['class']});
    }, A);
    await page.click(`${A} [data-ac="listen"]`);
    await page.waitForFunction(() => globalThis.miaAcademyProbe.demo().running, null, {timeout: 5000});
    await page.waitForTimeout(1400);
    await shot('academy', '#workspace-content');
    await page.waitForFunction(() => !globalThis.miaAcademyProbe.demo().running, null, {timeout: 20000});
    const lit = await page.evaluate(() => globalThis.litSteps);
    check('the step sounding now is lit in the grid, in order', same(lit, ['1', '5', '7', '9', '13']), JSON.stringify(lit));
    check('nothing is lit once the demonstration ends', await page.locator(`${A} .ac-grid-step.now`).count() === 0);
    await page.click(`${A} [data-ac="continue"]`);
    await page.click(`${A} [data-ac="continue"]`);
    await page.click(`${A} [data-ac="continue"]`);
    await page.waitForSelector(`${A} [data-ac-step="which-count"]`);
    check('the recognition step shows the grid without marking the answer', await page.locator(`${A} [data-ac-grid-step]`).count() === 16 && await page.locator(`${A} .ac-grid-step.sounding`).count() === 0);
    await page.click(`${A} [data-ac="ask"]`);
    await page.waitForTimeout(800);
    check('a question lights no step', await page.locator(`${A} .ac-grid-step.now`).count() === 0);
    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, viewport: `${width}x${height}`, theme, checks: results.length, project}, null, 1));
  } catch (error) {
    if (screenshots) await page.screenshot({path: path.join(screenshots, `beat-position-${width}x${height}-${theme}-failure.png`)}).catch(() => {});
    console.log(JSON.stringify({ok: false, viewport: `${width}x${height}`, theme, error: error.message, results, errors}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
