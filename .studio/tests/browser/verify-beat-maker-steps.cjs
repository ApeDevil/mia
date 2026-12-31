// SPDX-License-Identifier: GPL-3.0-or-later
// Select and Draw on the beat circle and the Step inspector (issue 191, program 189), on a synthetic one-bar 4/4
// project with three Parts, the outermost dense (24 steps). Select is the default: a click on a rest,
// on another Part too, selects that Part and step and strikes it while the loop plays; clicked again it rests; a stroke
// not yet selected is only selected. The Step inspector edits only its step; its ring between the dots, its Part button and Esc return to the
// Part inspector. Draw (button or D) adds or erases along one Part by click and drag, revisits change nothing, Esc
// cancels a drag, and Undo, Ctrl+Z and Redo give back exactly the steps of one edit. The rhythm is then placed and
// reopened unchanged. No render is needed. Run:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1600x1000 node verify-beat-maker-steps.cjs
// It creates one project titled "Steps <time>".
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
  const B = '#creative-dock [data-beat-maker]', S = `${B} [data-beat-step-inspector]`;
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
  const message = () => text(`${B} [data-beat-message]`);
  const history = async () => (await beats('stepHistory')).undo.length;
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#creative-dock').screenshot({path: path.join(screenshots, `beat-steps-${width}x${height}-${theme}-${name}.png`)});
  };
  const step = (ring, s) => `${B} .beat-step[data-ring="${ring}"][data-step="${s}"]`;
  // A point on a Part's ring at a fraction of the cycle, in page pixels; the compact dock body scrolls it into view.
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
  // A drag along one Part through the given steps, a few pointer moves between them (a fast hand skips steps).
  const drag = async (ring, steps, path, {cancel = false} = {}) => {
    const start = await onPath(ring, path[0] / steps);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (const s of path.slice(1)) { const at = await onPath(ring, s / steps); await page.mouse.move(at.x, at.y, {steps: 2}); }
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await settle();
  };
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
    project = (await call('create', {title: `Steps ${stamp}`, kind: 'composition', schema_version: 2, tempo: 100})).project;
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-beat-settings]`);
    await page.waitForSelector(`${B} [data-glyph-select=beat-sound] [role=option][data-value="graph-low-punch"]`, {state: 'attached', timeout: 60000});

    // ---- Three Parts, the outermost dense ------------------------------------------------------------------------------
    await page.click(`${B} [data-beat=add-ring]`);
    await page.click(`${B} [data-beat=add-ring]`);
    await page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="1"]`);
    await page.fill(`${B} [name=beat-steps][data-ring="1"]`, '16');
    await page.press(`${B} [name=beat-steps][data-ring="1"]`, 'Enter');
    await page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="2"]`);
    await page.fill(`${B} [name=beat-steps][data-ring="2"]`, '24');
    await page.press(`${B} [name=beat-steps][data-ring="2"]`, 'Enter');
    await settle();
    const start = await parts();
    check('three Parts: 4, 16 and 24 steps', same((await rhythm()).rings.map(r => r.steps), [4, 16, 24]), JSON.stringify(start));
    check('Select is the default tool and Draw is offered with its key', await beats('tool') === 'select' && await page.getAttribute(`${B} [data-beat=tool][data-value=select]`, 'aria-pressed') === 'true'
      && await page.getAttribute(`${B} [data-beat=tool][data-value=draw]`, 'aria-pressed') === 'false' && /D/.test(await text(`${B} [data-beat=tool][data-value=draw] [data-keycap]`)));
    check('the Draw toggle sits on the circle without shrinking it', await page.evaluate(B => {
      const tools = document.querySelector(`${B} [data-beat-tools]`).getBoundingClientRect(), centre = document.querySelector(`${B} [data-beat-centre]`).getBoundingClientRect();
      const svg = document.querySelector(`${B} [data-beat-circle]`).getBoundingClientRect();
      return tools.top >= centre.top - 1 && tools.left >= centre.left - 1 && tools.right <= centre.right + 1 && Math.abs(Math.min(centre.width, centre.height) - svg.width) <= 2;
    }, B));

    // ---- Select: a click strikes a rest, selects a stroke, rests the selected one -----------------------------------------------------
    await page.click(`${B} [data-beat=play]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing(), null, {timeout: 20000});
    const started = (await beats('player')).started;
    await clickStep(1, 3, 16);
    const struckRest = await parts();
    check('a click on a rest of another Part selects that step and strikes only it', struckRest[1] === start[1].slice(0, 3) + 'x' + start[1].slice(4) && struckRest[0] === start[0]
      && struckRest[2] === start[2] && same(await beats('inspected'), {index: 1, step: 3}) && same(await beats('cursor'), {ring: 1, step: 3}) && await history() === 1, JSON.stringify(struckRest));
    await clickStep(1, 3, 16);
    check('a click on the selected stroke rests it and keeps it selected', same(await parts(), start) && same(await beats('inspected'), {index: 1, step: 3}) && await history() === 2, JSON.stringify(await parts()));
    check('the loop keeps playing on the same clock', await beats('playing') && (await beats('player')).started === started && (await beats('player')).doubled === 0);
    check('the Step inspector replaces the Part inspector and names the Part and step', await page.isVisible(S) && !(await page.$(`${B} [data-beat-settings]`))
      && await text(`${S} [data-beat-step-name]`) === 'Part 2 · Step 4 of 16', await text(`${S} [data-beat-step-name]`));
    check('every view agrees: the list row, the ring and the inspected dot', (await page.getAttribute(`${B} .beat-ring-row[data-ring-row="1"]`, 'class')).includes('current')
      && (await page.getAttribute(step(1, 3), 'class')).includes('inspected') && await page.locator(`${B} .beat-step.inspected`).count() === 1);
    await openDetails();
    check('a rest shows its position, no velocity and no length, and cannot be auditioned', await text(`${F} [data-beat-step-bar]`) === '1 of 1' && await text(`${F} [data-beat-step-beat]`) === '1 of 4 (4/4)'
      && /Say “a of 1”/.test(await text(`${F} [data-beat-step-count]`)) && /4th of 4 sixteenths in beat 1/.test(await text(`${F} [data-beat-step-subdivision]`))
      && /None/.test(await text(`${F} [data-beat-step-velocity]`)) && /Silent/.test(await text(`${S} [data-beat-step-duration]`)) && await page.isDisabled(`${S} [data-beat=step-audition]`)
      && await page.getAttribute(`${S} [data-beat=step-cell][data-value=rest]`, 'aria-pressed') === 'true' && await page.isDisabled(`${S} [data-beat=step-accent]`), await text(S));
    await shot('step-rest');

    // ---- The Step inspector edits its step only --------------------------------------------------------------------------
    await page.click(`${S} [data-beat=step-cell][data-value=hit]`);
    await settle();
    let now = await parts();
    check('Hit strikes only the inspected step', now[1] === start[1].slice(0, 3) + 'x' + start[1].slice(4) && now[0] === start[0] && now[2] === start[2] && await history() === 3, JSON.stringify(now));
    await openDetails();
    check('a hit shows velocity 92 and one step of length', /92 \(Hit\)/.test(await text(`${F} [data-beat-step-velocity]`)) && /1 step · 0\.25 beats/.test(await text(`${S} [data-beat-step-duration]`)));
    await page.click(`${S} [data-beat=step-accent]`);
    await page.click(`${S} [data-beat=step-length][data-value="1"]`);
    await settle();
    now = await parts();
    check('Accent is the emphasis of the hit and Length holds the next step only', now[1].slice(3, 6) === 'X-.' && await page.getAttribute(`${S} [data-beat=step-accent]`, 'aria-pressed') === 'true'
      && /124 \(Accent\)/.test(await text(`${F} [data-beat-step-velocity]`)) && /2 steps · 0\.5 beats/.test(await text(`${S} [data-beat-step-duration]`))
      && now[0] === start[0] && now[2] === start[2] && await history() === 5, JSON.stringify(now));
    await page.click(`${S} [data-beat=step-audition]`);
    await settle();
    const demo = await beats('demo');
    check('Audition plays the step’s stroke at its velocity for its length', demo?.stroke === 'accent' && demo.strokes === 1 && demo.ring === 1 && same(await parts(), now), JSON.stringify(demo));
    const partTwo = now[1];
    await clickStep(1, 4, 16);
    await openDetails();
    check('a held step names the stroke it holds and leads back to it', /held from step 4/.test(await text(`${F} [data-beat-step-velocity]`)) && await page.isVisible(`${S} [data-beat=step][data-at="3"]`));
    await page.click(`${S} [data-beat=step][data-at="3"]`);
    check('the held step’s stroke is selected from the inspector', same(await beats('inspected'), {index: 1, step: 3}));

    // ---- Back to the Part inspector: ring, Part button, Esc ---------------------------------------------------------------
    const between = await onPath(1, 7.5 / 16);
    await page.mouse.click(between.x, between.y);
    await settle();
    check('the ring between the dots returns to the Part inspector of that Part', await page.isVisible(`${B} [data-beat-settings][data-ring="1"]`) && !(await beats('inspected')) && same(await parts(), now));
    await page.focus(step(0, 0));
    await page.keyboard.press('ArrowRight');
    await settle();
    check('the arrow keys inspect the focused step and keep the focus on it', same(await beats('inspected'), {index: 0, step: 1})
      && await page.evaluate(() => document.activeElement?.matches('.beat-step[data-ring="0"][data-step="1"]')) && same(await parts(), now));
    await page.keyboard.press('Enter');
    const rested = (await parts())[0];
    await page.keyboard.press('Enter');
    check('Enter in Select rests the selected stroke and strikes it again', rested === now[0][0] + '.' + now[0].slice(2) && same(await parts(), now) && await page.isVisible(S), rested);
    await page.keyboard.press('Escape');
    await settle();
    check('Esc returns to the Part inspector and keeps the dock and the focus', await page.isVisible(`${B} [data-beat-settings][data-ring="0"]`) && await page.isVisible(B)
      && await page.evaluate(() => document.activeElement?.matches('.beat-step[data-ring="0"][data-step="1"]')));
    await clickStep(0, 2, 4);
    await page.click(`${S} [data-beat=ring]`);
    check('the Part button returns to the Part inspector', await page.isVisible(`${B} [data-beat-settings][data-ring="0"]`));

    // ---- Draw: the toggle and its key ------------------------------------------------------------------------------------
    await page.focus(step(0, 0));
    await page.keyboard.press('d');
    await settle();
    check('D switches to Draw and the toggle says so', await beats('tool') === 'draw' && await page.getAttribute(`${B} [data-beat=tool][data-value=draw]`, 'aria-pressed') === 'true'
      && await page.isVisible(`${B} [data-beat-draws]`));
    check('the circle takes touch drags itself while drawing', await page.evaluate(B => getComputedStyle(document.querySelector(`${B} [data-beat-circle]`)).touchAction, B) === 'none');
    await page.click(`${B} [data-beat-settings] [data-beat=stroke][data-value=hit]`);

    // ---- Draw along the dense Part: fast, revisited, erased, cancelled ----------------------------------------------------
    const before = await parts();
    await drag(2, 24, [2, 5, 8]);
    now = await parts();
    const drawn = before[2].split('').map((c, i) => i >= 2 && i <= 8 ? 'x' : c).join('');
    check('a fast drag draws every step it passes on its own Part, and no other Part', now[2] === drawn && now[0] === before[0] && now[1] === before[1], JSON.stringify({before, now}));
    check('the drag is one step edit', (await beats('stepHistory')).undo.at(-1).changes.length === 7, JSON.stringify((await beats('stepHistory')).undo.at(-1)));
    await drag(2, 24, [12, 15, 13, 12]);
    const revisited = await parts();
    check('passing steps again in the same drag changes nothing more', revisited[2].slice(12, 16) === 'xxxx' && revisited[2].slice(2, 9) === 'xxxxxxx', revisited[2]);
    await drag(2, 24, [2, 4]);
    const erased = await parts();
    check('a drag that starts on a struck step erases with the same stroke', erased[2].slice(2, 9) === '...xxxx' && erased[2].slice(12, 16) === 'xxxx' && erased[0] === before[0] && erased[1] === before[1], erased[2]);
    const edits = await history();
    await drag(2, 24, [19, 23], {cancel: true});
    check('Esc during a drag puts the Part back and adds no step edit', same(await parts(), erased) && await history() === edits && !(await beats('gesture')) && await page.isVisible(B)
      && /cancelled/.test(await message()));
    await drag(1, 16, [8, 10]);
    const ringTwo = (await parts())[1];
    check('drawing next to the Part edited in the Step inspector keeps its steps', ringTwo.slice(0, 8) === partTwo.slice(0, 8) && ringTwo.slice(8, 11) === 'xxx', ringTwo);
    await shot('drawn');

    // ---- Undo and Redo give back one edit and nothing beside it --------------------------------------------------------------
    await page.click(`${B} [data-beat=step-undo]`);
    await settle();
    check('Undo takes back the last drag only', same(await parts(), erased), JSON.stringify(await parts()));
    await page.focus(step(2, 0));
    await page.keyboard.press('Control+z');
    await settle();
    check('Ctrl+Z in the Beat Maker undoes the erase drag only, not the composition', same(await parts(), revisited) && await page.isVisible(B), JSON.stringify(await parts()));
    await page.click(`${B} [data-beat=step-redo]`);
    await settle();
    check('Redo gives the erase back', same(await parts(), erased));
    await page.click(`${B} [data-beat=step-undo]`);
    await page.click(`${B} [data-beat=step-undo]`);
    await settle();
    check('undoing the revisited drag keeps the drag before it and the Step inspector edits', (await parts())[2] === drawn && (await parts())[1] === partTwo, JSON.stringify(await parts()));
    await page.click(`${B} [data-beat=step-redo]`);
    await page.click(`${B} [data-beat=step-redo]`);
    await settle();
    check('Redo again restores both drags', same(await parts(), erased));
    await clickStep(0, 1, 4);
    check('a click in Draw strikes like a short drag', (await parts())[0][1] === '.' && (await parts())[0] !== before[0]);
    await page.click(`${B} [data-beat=tool][data-value=select]`);
    const drafted = await parts();
    await clickStep(0, 1, 4);
    check('back in Select a click on the rest strikes it again', (await parts())[0] === drafted[0][0] + 'x' + drafted[0].slice(2) && same(await beats('inspected'), {index: 0, step: 1}), JSON.stringify(await parts()));
    const filled = await parts();
    await clickStep(0, 2, 4);
    check('a click on a stroke not yet selected only selects it', same(await parts(), filled) && same(await beats('inspected'), {index: 0, step: 2}));
    await page.click(`${B} [data-beat=stop]`);

    // ---- Placed and reopened unchanged ------------------------------------------------------------------------------------
    for (const [i, sound] of [[0, 'graph-low-punch'], [1, 'graph-paper-snap'], [2, 'graph-paper-snap']]) await pick(i, sound);
    const placedValue = await rhythm();
    await page.click(`${B} [data-beat=add]`);
    await page.waitForFunction(() => Boolean(globalThis.miaDockProbe.beats.added()?.revision), null, {timeout: 180000});
    await settle(600);
    const placed = (await call('composition_inspect', {project_id: project})).project;
    const clip = placed.clips.find(c => placed.patterns.some(p => p.id === c.pattern && p.name === 'Beat'));
    const beat = placed.patterns.find(p => p.id === clip.pattern), key2 = Number(/ring 2 · .* · key (\d+)/.exec(beat.description)[1]);
    const part2 = {events: beat.events.filter(e => e.key === key2)};
    check('the accented, held step is placed with velocity 124 and a two-step gate', part2.events.some(e => e.beat === 0.75 && e.velocity === 124 && e.duration === 0.5), JSON.stringify(part2.events));
    await page.click(`${B} [data-beat=edit-stop]`).catch(() => {});
    await page.click('[data-dock=close]');
    await settle(400);
    await page.dblclick(`#arrangement-scroll .music-block[data-command=clip][data-value="${clip.id}"]`);
    await page.waitForFunction(() => Boolean(globalThis.miaDockProbe.beats.editing()), null, {timeout: 20000});
    await settle(400);
    check('the placed rhythm reopens with every step as drawn', same((await rhythm()).rings.map(r => r.cells), placedValue.rings.map(r => r.cells)), JSON.stringify(await parts()));
    check('reopening keeps Select and starts a fresh step history', await beats('tool') === 'select' && (await beats('stepHistory')).undo.length === 0);
    await shot('reopened');
    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, viewport: `${width}x${height}`, theme, checks: results.length, project}, null, 1));
  } catch (error) {
    if (screenshots) await page.screenshot({path: path.join(screenshots, `beat-steps-${width}x${height}-${theme}-failure.png`)}).catch(() => {});
    console.log(JSON.stringify({ok: false, viewport: `${width}x${height}`, theme, error: error.message, results, errors}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
