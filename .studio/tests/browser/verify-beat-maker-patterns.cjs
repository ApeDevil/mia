// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker's Ring patterns (issue 180) and the whole program 177 workflow, on a synthetic 100 BPM project whose
// second bar changes to 3/4: one Ring, its sound, Patterns beside its steps (eight patterns for the meter and bars, the
// ones that do not fit listed with their reason), a pattern started from a stopped loop and cancelled, a second Ring,
// patterns heard on the running loop with the other Ring and without a restart or a doubled stroke (also under rapid
// changes), drawing and Add waiting, Apply and Undo, the keyboard and Esc, a pattern over the live song on its clock,
// Add, reopen with the applied pattern and Update. No render is needed. Run:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1600x1000 node verify-beat-maker-patterns.cjs
// It creates one project titled "Patterns <time>".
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
  const B = '#creative-dock [data-beat-maker]';
  const P = `${B} [data-beat-patterns]`;
  const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
  const song = () => page.evaluate(() => globalThis.miaSongProbe.report());
  const inspect = project => call('composition_inspect', {project_id: project});
  const settle = (ms = 150) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#creative-dock').screenshot({path: path.join(screenshots, `beat-patterns-${width}x${height}-${theme}-${name}.png`)});
  };
  const pickRow = async i => { await page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="${i}"]`); await settle(); };
  const pick = async (ring, sound) => {
    await pickRow(ring);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] .glyph-select-button`);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] [role=option][data-value="${sound}"]`);
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.sounds().some(s => s.id === id && s.state === 'ready'), sound, {timeout: 120000});
    await settle(300);
  };
  const item = id => `${P} [data-beat=pattern][data-value="${id}"]`;
  const tryPattern = async id => {
    await page.click(item(id));
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.patterns()?.pattern === id, id, {timeout: 20000});
    await settle(250);
  };
  const heard = async ring => codes((await beats('heard')).rings[ring].cells);
  const written = async ring => codes((await beats('rhythm')).rings[ring].cells);
  const ringEvents = async ring => (await beats('timing')).events.filter(e => e.ring === ring).map(e => [e.step, e.velocity, Number(e.gateSeconds.toFixed(6))]);
  const visibleCircle = () => page.evaluate(B => {
    const box = document.querySelector(`${B} [data-beat-circle]`).getBoundingClientRect(), body = document.querySelector('#creative-dock .creative-dock-body').getBoundingClientRect();
    return {size: Math.round(Math.min(box.width, box.height)), inView: box.width > 0 && box.top < body.bottom && box.bottom > body.top};
  }, B);
  const message = () => page.textContent(`${B} [data-beat-message]`);

  let project = '';
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Patterns ${stamp}`, kind: 'composition', schema_version: 2, tempo: 100})).project;
    let r = await inspect(project);
    r = await call('section_append', {project_id: project, revision: r.revision, name: 'Waltz', duration: 6});
    r = await call('meter_point_set', {project_id: project, revision: r.revision, beat: 4, numerator: 3, denominator: 4});
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-beat-settings]`);
    await page.waitForSelector(`${B} [data-glyph-select=beat-sound] [role=option][data-value="graph-low-punch"]`, {state: 'attached', timeout: 60000});

    // ---- One Ring and its sound (#178, #179) ------------------------------------------------------------------------
    check('the Beat Maker starts with one Ring of four strokes', (await beats('rhythm')).rings.length === 1 && await written(0) === 'Xxxx');
    await pick(0, 'graph-low-punch');
    const one = await beats('rhythm');

    // ---- The pattern list replaces the settings; the circle stays ---------------------------------------------------
    await page.click(`${B} [data-beat=patterns][data-ring="0"]`);
    await page.waitForSelector(P);
    const circle = await visibleCircle();
    check('Patterns beside the steps opens the list in place of the settings, with the circle in view', !(await page.isVisible(`${B} [data-beat-settings]`)) && circle.inView && circle.size >= 140, JSON.stringify(circle));
    const listed = await page.$$eval(`${P} [data-beat=pattern]`, nodes => nodes.map(n => ({id: n.dataset.value, off: n.getAttribute('aria-disabled') === 'true', text: n.textContent.replace(/\s+/g, ' ').trim()})));
    check('eight patterns are offered for 4/4, all of them fitting one bar', same(listed.map(l => l.id), ['straight', 'offbeat', 'triplet', 'syncopated', 'four', 'shuffle', 'euclidean', 'empty']) && listed.every(l => !l.off), JSON.stringify(listed));
    check('each pattern shows its steps small and says what it is', await page.locator(`${P} .beat-pattern-cells`).count() === 8 && listed.find(l => l.id === 'offbeat').text.includes('Between the counts'));
    check('the focus is on the first pattern and the list names the tempo and meter', await page.evaluate(() => document.activeElement?.matches('[data-beat=pattern][data-value=straight]'))
      && (await page.textContent(`${P} [data-patterns-mode]`)).includes('♩ 100 · 4/4 · 1 bar'));
    await shot('list');

    // ---- Unavailable patterns say why --------------------------------------------------------------------------------
    await page.selectOption(`${B} [name=beat-bars]`, '4');
    await settle();
    const four = await beats('patterns');
    check('over four bars of 4/4 the patterns that need more than 24 steps are listed with the reason', four.options.filter(o => o.refused).map(o => o.id).join() === 'straight,offbeat,triplet,syncopated,shuffle,euclidean'
      && four.options.find(o => o.id === 'four').steps === 16 && /needs 32 steps for 4 bars of 4\/4; a Part holds at most 24: choose fewer bars/.test(await page.textContent(`${item('straight')} .beat-pattern-note`)), JSON.stringify(four.options));
    await page.click(item('triplet'), {force: true});
    await settle();
    check('choosing one that does not fit plays nothing, changes nothing and says why', !(await beats('playing')) && !(await beats('patterns')).pattern && same(await beats('rhythm'), {...one, bars: 4})
      && /needs 48 steps/.test(await page.textContent(`${P} [data-patterns-status]`)) && await page.getAttribute(item('triplet'), 'aria-disabled') === 'true');
    await page.selectOption(`${B} [name=beat-bars]`, '1');
    await settle();
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(4));
    await settle();
    const waltz = await beats('patterns');
    check('in 3/4 Four-on-the-floor is unavailable and says why; the others fit three counts', /even number of counts.*3\/4 has 3/.test(waltz.options.find(o => o.id === 'four').refused)
      && waltz.options.find(o => o.id === 'straight').steps === 6 && waltz.options.find(o => o.id === 'triplet').steps === 9 && await page.getAttribute(item('four'), 'aria-disabled') === 'true', JSON.stringify(waltz.options));
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(0));
    await settle();

    // ---- From a stopped loop: a pattern starts it; Cancel stops it and keeps the Ring --------------------------------
    await tryPattern('offbeat');
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing(), null, {timeout: 10000});
    check('a pattern chosen while stopped starts the loop and is heard on the Ring', (await beats('patterns')).started && await heard(0) === '.x.x.x.x' && await written(0) === 'Xxxx');
    check('the circle draws the tried pattern, marked as a trial', await page.locator(`${B} .beat-ring.trial .beat-step`).count() === 8 && await page.getAttribute(`${B} .beat-ring.trial`, 'data-trial') === 'offbeat');
    check('the list says choices now play in the running loop', await page.getAttribute(`${P} [data-patterns-mode]`, 'data-patterns-mode') === 'loop'
      && (await page.textContent(`${P} [data-patterns-status]`)).includes('Offbeat on Part 1: 8 steps'));
    await page.click(`${P} [data-beat=patterns-cancel]:not(.beat-compare-close)`);
    await settle();
    check('Cancel keeps the Ring, stops the loop it started and returns the focus to Patterns', !(await beats('patterns')) && same(await beats('rhythm'), one) && !(await beats('playing'))
      && await page.isVisible(`${B} [data-beat-settings]`) && await page.evaluate(() => document.activeElement?.matches('[data-beat=patterns][data-ring="0"]')));

    // ---- A second Ring; patterns on the running loop -----------------------------------------------------------------
    await page.click(`${B} [data-beat=add-ring]`);
    await settle();
    await pick(1, 'graph-paper-snap');
    await page.click(`${B} [data-beat=play]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing(), null, {timeout: 10000});
    await settle(400);
    const started = (await beats('player')).started, ring0 = await ringEvents(0), two = await beats('rhythm');
    await page.click(`${B} [data-beat=patterns][data-ring="1"]`);
    await page.waitForSelector(P);
    await tryPattern('straight');
    let player = await beats('player');
    check('a pattern plays on the running loop on that Ring only, with the other Ring, without a restart or a doubled stroke', player.started === started && player.doubled === 0 && await beats('playing')
      && !(await beats('patterns')).started && same(await ringEvents(0), ring0) && await heard(1) === 'Xxxxxxxx' && same(await beats('rhythm'), two), JSON.stringify(player));
    await tryPattern('shuffle');
    check('Shuffle is heard long–short with the first two thirds held', await heard(1) === 'X-xx-xx-xx-x' && (await ringEvents(1))[0][2] > (await ringEvents(1))[1][2]);
    for (const id of ['euclidean', 'four', 'syncopated', 'triplet', 'offbeat', 'euclidean']) await page.click(item(id));
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.patterns()?.pattern === 'euclidean', null, {timeout: 20000});
    await settle(500);
    player = await beats('player');
    check('rapid choices end on the last one, still on the same clock and never doubled', player.started === started && player.doubled === 0 && await heard(1) === 'X...x..x..x..x..'
      && same(await ringEvents(0), ring0) && await page.getAttribute(item('euclidean'), 'aria-pressed') === 'true', JSON.stringify(player));
    await shot('playing');
    await page.click(`${B} [data-beat=tool][data-value=draw]`);
    await page.click(`${B} .beat-step[data-ring="1"][data-step="1"]`);
    await settle();
    check('drawing on the tried Ring waits for Apply or Cancel', same(await beats('rhythm'), two) && /Apply or cancel it to draw on it/.test(await message()));
    await page.click(`${B} [data-beat=tool][data-value=select]`);
    check('Add waits while a pattern is on trial', await page.isDisabled(`${B} [data-beat=add]`) && /Apply or cancel the pattern of Part 2/.test(await page.textContent(`${B} [data-beat-blocked]`)));

    // ---- Apply and Undo ------------------------------------------------------------------------------------------------
    await page.click(`${P} [data-beat=patterns-apply]`);
    await settle(300);
    player = await beats('player');
    check('Apply gives only the selected Ring the pattern and keeps the loop running', !(await beats('patterns')) && await written(1) === 'X...x..x..x..x..' && await written(0) === codes(two.rings[0].cells)
      && player.started === started && player.doubled === 0 && await beats('playing') && (await beats('choices')).r2 === 'graph-paper-snap');
    check('Undo is offered beside Patterns and names the pattern', (await page.textContent(`${B} [data-beat=pattern-undo][data-ring="1"]`)).includes('Undo Euclidean') && (await beats('patternUndo')).undoable);
    await page.click(`${B} [data-beat=pattern-undo][data-ring="1"]`);
    await settle();
    check('Undo gives the Ring its steps back and disappears', same(await beats('rhythm'), two) && !(await page.$(`${B} [data-beat=pattern-undo]`)) && (await beats('player')).started === started);

    // ---- The keyboard: arrows, Enter, Esc ------------------------------------------------------------------------------
    await page.click(`${B} [data-beat=patterns][data-ring="1"]`);
    await page.waitForSelector(P);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    check('the arrow keys move along the patterns', await page.evaluate(() => document.activeElement?.dataset.value) === 'syncopated');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.patterns()?.pattern === 'syncopated');
    await page.keyboard.press('Escape');
    await settle();
    check('Esc closes the list, keeps the Ring, leaves the loop it did not start running and keeps the dock', !(await beats('patterns')) && same(await beats('rhythm'), two)
      && await beats('playing') && (await beats('player')).started === started && await page.isVisible(B));
    await page.click(`${B} [data-beat=patterns][data-ring="1"]`);
    await page.waitForSelector(P);
    await tryPattern('syncopated');
    await page.click(`${P} [data-beat=patterns-apply]`);
    await settle();
    check('a pattern applied with the keyboard flow is the Ring’s steps', await written(1) === 'X..x..x.');
    await page.click(`${B} [data-beat=patterns][data-ring="1"]`);
    await tryPattern('four');
    await pickRow(0);
    check('selecting another Ring cancels the trial', !(await beats('patterns')) && await written(1) === 'X..x..x.' && await page.isVisible(`${B} [data-beat-settings][data-ring="0"]`));
    await page.click(`${B} [data-beat=stop]`);
    await settle();

    // ---- Add, and reopen with the applied pattern -------------------------------------------------------------------
    const before = await inspect(project);
    await page.click(`${B} [data-beat=add]`);
    await page.waitForFunction(() => /Added|not changed|registered/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''), null, {timeout: 180000});
    await settle(400);
    const placed = (await inspect(project)).project;
    const snaps = placed.patterns.find(p => p.name === 'Beat');
    const snapKey = Number(/ring 2 · .* · key (\d+)/.exec(snaps?.description || '')?.[1]);
    check('Add places the applied pattern as Part 2 of the beat', placed.revision > before.project.revision && snaps && snaps.events.filter(e => e.key === snapKey).map(e => e.beat).join() === '0,1.5,3' && snaps.description.includes('8 steps · X..x..x.'), JSON.stringify(snaps?.events));
    await page.click(`${B} [data-beat=edit-stop]`);
    await settle();
    const clip = placed.clips.find(c => c.pattern === snaps.id);
    await page.click(`.music-block[data-command=clip][data-value="${clip.id}"]`);
    await page.waitForSelector('[data-action=beat-edit]');
    await page.click('[data-action=beat-edit]');
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.editing()?.clip === id, clip.id);
    await settle(400);
    check('reopening brings back both Rings with the applied pattern and their sounds', await written(1) === 'X..x..x.' && (await beats('rhythm')).rings.length === 2
      && same(Object.values(await beats('choices')), ['graph-low-punch', 'graph-paper-snap']), JSON.stringify(await beats('choices')));

    // ---- Over the live song: the pattern is heard on the song's clock ----------------------------------------------------
    await page.waitForSelector(`${B} [name=beat-song]:not([disabled])`, {timeout: 60000});
    await page.check(`${B} [name=beat-song]`);
    await page.click(`${B} [data-beat=play]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing() && globalThis.miaSongProbe.report().playing, null, {timeout: 60000});
    await settle(400);
    const under = await song();
    await page.click(`${B} [data-beat=patterns][data-ring="0"]`);
    await page.waitForSelector(P);
    await tryPattern('four');
    await tryPattern('straight');
    const after = await song();
    check('over the song a pattern changes the layer, not the song: same start, still playing, the placed copy muted', after.playing && after.start === under.start && after.layers.includes('beat-maker')
      && (await beats('song')).hidden.length === 1 && await heard(0) === 'Xxxxxxxx' && /over the song/.test(await page.textContent(`${P} [data-patterns-status]`)), JSON.stringify({under: under.start, after: after.start, layers: after.layers}));
    await page.click(`${P} [data-beat=patterns-apply]`);
    await settle();
    check('Apply over the song keeps the song and the layer playing', (await song()).playing && (await song()).start === under.start && await beats('playing') && await written(0) === 'Xxxxxxxx');
    await page.click(`${B} [data-beat=stop]`);
    await settle(300);
    check('Stop silences the loop and the song it started', !(await song()).playing && !(await beats('playing')));
    const opened = await inspect(project);
    await page.click(`${B} [data-beat=update]`);
    await page.waitForFunction(() => /Updated|not changed|Nothing to update/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''), null, {timeout: 120000});
    await settle(400);
    const updated = (await inspect(project)).project, kick = snaps, kickKey = Number(/ring 1 · .* · key (\d+)/.exec(snaps.description)[1]);
    const kickNow = updated.patterns.filter(p => p.id === kick.id).sort((a, b) => a.revision - b.revision).at(-1);
    check('Update writes the applied pattern into the next revision of the beat, Part 2 as it was', updated.revision === opened.project.revision + 1 && kickNow.revision > kick.revision && updated.patterns.filter(p => p.id === kick.id).length === 2
      && kickNow.events.filter(e => e.key === kickKey).length === 8 && kickNow.events.filter(e => e.key === snapKey).map(e => e.beat).join() === '0,1.5,3' && /Updated the beat/.test(await message()), JSON.stringify({rev: [opened.project.revision, updated.revision], kick: [kick.revision, kickNow.revision, kickNow.events.length]}));

    // ---- Docs mode ------------------------------------------------------------------------------------------------------
    await page.click('#docs-toggle');
    await page.locator(`${B} [data-beat=patterns][data-ring="0"]`).scrollIntoViewIfNeeded();
    const opener = await page.locator(`${B} [data-beat=patterns][data-ring="0"]`).boundingBox();
    await page.mouse.click(opener.x + opener.width / 2, opener.y + opener.height / 2);
    await settle(300);
    check('Docs mode explains Ring patterns and writes nothing', (await page.textContent('#docs-sheet')).includes('Part patterns') && (await inspect(project)).project.revision === updated.revision);
    await page.click('#docs-toggle');
    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, viewport: `${width}x${height}`, theme, checks: results.length, project}, null, 1));
  } catch (error) {
    if (screenshots) await page.screenshot({path: path.join(screenshots, `beat-patterns-${width}x${height}-${theme}-failure.png`)}).catch(() => {});
    console.log(JSON.stringify({ok: false, viewport: `${width}x${height}`, theme, error: error.message, results, errors}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
