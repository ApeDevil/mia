// SPDX-License-Identifier: GPL-3.0-or-later
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const origin = new URL(appURL).origin;
const [width, height] = (process.env.MIA_VIEWPORT || '1280x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const PAGES_AT_ONCE = 2;
const results = [], measurements = {};
const check = (name, ok, detail = '') => {
  const text = String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 400);
  results.push({name, ok: Boolean(ok), detail: text});
  if (!ok) throw new Error(`${name} failed ${text}`);
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = '#academy-panel';
const busyEventStream = message => /503/.test(message.text()) && new URL(message.location().url || origin).pathname === '/api/events';

async function openAcademy(browser) {
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: screenshots ? 2 : 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  context.setDefaultTimeout(10000);
  const page = await context.newPage(), errors = [], foreign = [], posts = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !busyEventStream(message)) errors.push(message.text()); });
  context.on('request', request => {
    const url = new URL(request.url());
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== origin) foreign.push(request.url());
    if (request.method() === 'POST') posts.push(url.pathname);
  });
  await page.goto(appURL);
  await page.waitForSelector('#nav [data-value="Academy"]', {state: 'attached'});
  await page.evaluate(() => document.querySelector('#nav [data-value="Academy"]').click());
  await page.waitForSelector(`${root} [data-ac-stage="melody"]`);
  await page.waitForLoadState('networkidle');
  const postsAtOpen = posts.length;
  const piece = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaAcademyProbe.piece[name](...args), [name, args]);
  const run = () => piece('run'), player = () => piece('player');
  const until = async (read, test, label, timeout = 15000) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) { last = await read(); if (test(last)) return last; await sleep(40); }
    throw new Error(`${label}: ${JSON.stringify(last)}`);
  };
  const act = name => page.click(`${root} [data-as="${name}"]`);
  const choose = (name, value) => page.click(`${root} [data-as="${name}"][data-value="${value}"]`);
  const tap = (column, note) => page.click(`${root} .as-own .pp-cell[data-column="${column}"][data-note="${note}"]`);
  const open = id => page.locator(`${root} [data-ac-lesson="${id}"] .tools button`).first().click();
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#workspace-content').screenshot({path: path.join(screenshots, `academy-piece-${theme}-${name}.png`)});
  };
  const quietNetwork = name => check(`${name}: the lessons post nothing to the server`, posts.length === postsAtOpen, posts.slice(postsAtOpen));
  const clean = name => { check(`${name}: no page errors`, errors.length === 0, errors.join(' | ')); check(`${name}: no request leaves this origin`, foreign.length === 0, foreign); };
  return {context, page, piece, run, player, until, act, choose, tap, open, shot, clean, quietNetwork};
}

const targetSeen = page => page.locator(`${root} [data-as-target-pictures] .pp-figure`).count();
async function solveStep(ui, step, target) {
  const own = (await ui.run()).piece;
  if (step.controls.includes('layers')) for (const layer of own.layers) if (own.muted.includes(layer) !== target.muted.includes(layer)) await ui.choose('layers', layer);
  if (step.controls.includes('tune')) for (const [column, note] of target.tune.entries()) if (note !== own.tune[column]) await ui.tap(column, note ?? own.tune[column]);
  for (const key of ['chords', 'bass']) if (step.controls.includes(key)) for (const [bar, degree] of target[key].entries()) if (degree !== own[key][bar]) await ui.choose(key, `${bar}:${degree}`);
}

async function moveStep(ui, step, label) {
  await ui.act('loop');
  await ui.until(ui.player, p => p.playing && p.owner === 'own' && p.fraction > 0.01, `${label} plays`);
  const before = await ui.player(), {goal} = step, {piece} = await ui.run();
  if (goal.key === 'layers') for (const layer of piece.layers) if (!goal.only.includes(layer)) await ui.choose('layers', layer);
  if (goal.does === 'uses') { await ui.tap(5, 0); await ui.tap(6, 12); }
  if (goal.does === 'home') for (let i = 0; i < goal.least; i++) await ui.tap(piece.open[i], i === goal.least - 1 ? 0 : 4);
  if (goal.key === 'rungs') { await ui.choose('rungs', 'seven'); await ui.choose('rungs', goal.rungs); await ui.tap(7, 4); }
  if (goal.key === 'bass') for (let bar = 0; bar < piece.bars; bar++) if (piece.bass[bar] !== piece.chords[bar]) await ui.choose('bass', `${bar}:${piece.chords[bar]}`);
  if (goal.key === 'chords') await ui.choose('chords', `${piece.bars - 1}:${goal.last}`);
  if (goal.key !== 'layers' && step.controls.includes('layers')) for (let i = 0; i < 2; i++) await ui.choose('layers', 'chords');
  await ui.until(ui.run, r => r.stepDone, `${label} is done after every control moved`);
  const after = await ui.player();
  check(`${label}: the piece keeps running through every change and no note is doubled`, after.playing && after.started === before.started && after.doubled === 0, {before, after});
}

async function matchStep(ui, step, label) {
  for (let i = 0; i < step.targets.length; i++) {
    const target = await ui.piece('target'), {see} = step.targets[i], at = `${label} target ${i + 1} (${see})`;
    await ui.act('target');
    await ui.until(ui.player, p => p.playing && p.owner === 'target' && p.fraction > 0.02, `${at} sounds`);
    check(`${at}: the target is ${see === 'shown' ? 'visible' : 'covered'} at first`, (await targetSeen(ui.page) > 0) === (see === 'shown'));
    check(`${at}: the own playhead stands still while the target sounds`, await ui.page.locator(`${root} .as-own [data-pp-playhead][visibility="visible"]`).count() === 0);
    await ui.act('check');
    const missed = await ui.run();
    check(`${at}: a miss is said and the target stops`, !missed.solved && missed.tries === 1 && /^Not yet/.test(await ui.page.textContent(`${root} [data-as-feedback]`)) && !(await ui.player()).playing);
    check(`${at}: after a check the target is ${see === 'hidden' ? 'still covered' : 'visible'}`, (await targetSeen(ui.page) > 0) === (see !== 'hidden'));
    await solveStep(ui, step, target.piece);
    if (see === 'shown') await ui.shot(label.replace('/', '-'));
    await ui.act('check');
    const solved = await ui.until(ui.run, r => r.solved, `${at} solved`);
    check(`${at}: once found, the target is shown and the own piece is locked`, await targetSeen(ui.page) > 0 && await ui.page.locator(`${root} .as-own .pp-cell[role=button], ${root} [data-as-controls] button:not([disabled])`).count() === 0);
    if (!solved.stepDone) await ui.act('next');
  }
}

async function playLesson(browser, id) {
  const ui = await openAcademy(browser);
  await ui.open(id);
  const lesson = await ui.page.evaluate(async id => (await import('/academy-piece-lessons.js')).PIECE_LESSONS.find(l => l.id === id), id);
  for (let index = 0; index < lesson.steps.length; index++) {
    const step = lesson.steps[index], label = `${id}/${step.id}`;
    await ui.until(ui.run, r => r && r.index === index, `${id} reaches step ${index + 1}`);
    check(`${label}: a step starts silent and shows its pictures`, !(await ui.player()).playing && await ui.page.$$eval(`${root} .as-own [data-as-picture]`, nodes => nodes.map(n => n.dataset.asPicture).join()) === step.pictures.join());
    check(`${label}: nothing is wider than the page`, await ui.page.evaluate(() => document.querySelector('#academy-panel').scrollWidth <= document.querySelector('#academy-panel').clientWidth + 1));
    if (step.kind !== 'match') await ui.shot(label.replace('/', '-'));
    if (step.kind === 'hear') {
      check(`${label}: Continue waits for listening`, await ui.page.locator(`${root} [data-as="continue"]`).isDisabled());
      await ui.act('listen');
      await ui.until(ui.player, p => p.playing && p.fraction > 0.2, `${label} runs`);
      check(`${label}: the playing part is named and the playhead moves`, /Playing: /.test(await ui.page.textContent(`${root} [data-as-playing]`)) && await ui.page.locator(`${root} .as-own [data-pp-playhead][visibility="visible"]`).count() > 0);
      await ui.until(ui.run, r => r.stepDone, `${label} heard`, 60000);
    } else if (step.kind === 'predict') {
      check(`${label}: the answer is not shown before the prediction`, await ui.page.locator(`${root} [data-as-reveal]`).count() === 0);
      await ui.choose('answer', step.answer);
      check(`${label}: the prediction is judged, explained and played`, (await ui.run()).right && await ui.page.locator(`${root} [data-as-reveal]`).count() === 1);
      await ui.until(ui.player, p => p.playing && p.owner === 'sequence', `${label} plays the answer`);
    } else if (step.kind === 'move') await moveStep(ui, step, label);
    else if (step.kind === 'name') check(`${label}: every term is explained`, await ui.page.locator(`${root} [data-as-terms] dt`).count() === step.terms.length);
    else if (step.kind === 'match') await matchStep(ui, step, label);
    else {
      await ui.page.fill(`${root} [data-as-keep-name]`, `Piece of ${id}`);
      await ui.act('keep');
      check(`${label}: the kept piece is listed in the step`, (await ui.page.textContent(`${root} [data-as-kept]`)).includes(`Piece of ${id}`));
    }
    await ui.act('continue');
  }
  await ui.page.waitForSelector(`${root} [data-as-step="complete"]`);
  check(`${id}: the last view names the kept piece and nothing sounds`, /From lessons/.test(await ui.page.textContent(`${root} [data-as-complete-kept]`)) && !(await ui.player()).playing);
  const next = await ui.page.evaluate(async id => (await import('/academy-path.js')).lessonAfter(id), id);
  check(`${id}: the last view offers the next lesson on the path`, (await ui.page.textContent(`${root} [data-as="next-lesson"]`)).includes(`Next: ${next.number} `));
  await ui.act('leave');
  check(`${id}: a finished lesson offers a restart`, await ui.page.locator(`${root} [data-ac="restart"][data-value="${id}"]`).count() === 1);
  ui.quietNetwork(id);
  await ui.page.reload();
  await ui.page.waitForSelector('#nav [data-value="Lab"]', {state: 'attached'});
  await ui.page.evaluate(() => document.querySelector('#nav [data-value="Lab"]').click());
  await ui.page.waitForSelector('#kept-sounds [data-kept-list="piece"]');
  check(`${id}: the Lab lists the kept piece with its lesson`, (await ui.page.textContent('#kept-sounds [data-kept-origin]')).startsWith(lesson.title));
  await ui.page.click('#kept-sounds [data-kept-action="play"]');
  await ui.until(() => ui.page.evaluate(() => globalThis.miaKeptSoundsProbe.piecePlayer()), p => p.playing && p.scheduled > 0, `${id} plays in the Lab`);
  if (id === 'build-your-own-piece') await ui.shot('lab');
  await ui.page.click('#kept-sounds [data-kept-action="remove"]');
  check(`${id}: Remove silences and deletes it`, await ui.page.locator('#kept-sounds [data-kept]').count() === 0 && !(await ui.page.evaluate(() => globalThis.miaKeptSoundsProbe.piecePlayer())).playing);
  ui.clean(id);
  await ui.context.close();
}

async function checkPath(browser) {
  const ui = await openAcademy(browser), {page} = ui;
  const path = await page.evaluate(async () => { const {LESSON_PATH, STAGES} = await import('/academy-path.js'); return {lessons: LESSON_PATH, stages: STAGES.map(s => s.id)}; });
  const rows = () => page.$$eval(`${root} [data-ac-lesson]`, nodes => nodes.map(n => ({id: n.dataset.acLesson, number: n.querySelector('.ac-number').textContent, top: n.getBoundingClientRect().top, next: n.getAttribute('aria-current')})));
  const listed = await rows();
  check('the page lists every lesson once, numbered from top to bottom', listed.map(r => `${r.number} ${r.id}`).join() === path.lessons.map(l => `${l.number} ${l.id}`).join() && listed.every((r, i) => i === 0 || r.top > listed[i - 1].top), listed);
  check('the first thing on the page is lesson 1.1, marked as the next', listed[0].number === '1.1' && listed[0].next === 'step' && listed.filter(r => r.next).length === 1);
  check('every stage is on the page in order', (await page.$$eval(`${root} [data-ac-stage]`, nodes => nodes.map(n => n.dataset.acStage))).join() === path.stages.join());
  check('stages without lessons say so and offer nothing to start', await page.locator(`${root} .ac-stage.later [data-ac-planned]`).count() === 7 && await page.locator(`${root} .ac-stage.later button`).count() === 0);
  check('practice comes after the path', await page.evaluate(() => { const stages = [...document.querySelectorAll('#academy-panel [data-ac-stage]')]; return Boolean(stages.at(-1).compareDocumentPosition(document.querySelector('#academy-panel [data-ac-practice]')) & Node.DOCUMENT_POSITION_FOLLOWING); }));
  await ui.shot('path');

  await page.evaluate(async () => {
    const {recordComplete} = await import('/academy-model.js'), {remember} = await import('/ui.js'), {PIECE_LESSONS} = await import('/academy-piece-lessons.js'), {validatePieceLesson} = await import('/academy-piece-model.js');
    remember('academy-progress', recordComplete({format: 'mia-academy-progress/1', lessons: {}, skills: {}}, validatePieceLesson(PIECE_LESSONS[0]), '2026-12-23'));
  });
  await page.reload();
  await page.waitForSelector(`${root} [data-ac-stage]`, {state: 'attached'});
  if (!await page.locator(`${root} [data-ac-stage]`).first().isVisible()) await page.evaluate(() => document.querySelector('#nav [data-value="Academy"]').click());
  check('a finished lesson moves the mark to the next one', (await rows()).find(r => r.next).number === '1.2' && /1 of 6/.test(await page.textContent(`${root} [data-ac-stage="sound"] [data-ac-stage-done]`)));
  await page.click(`${root} [data-ac="continue-path"]`);
  check('Continue opens the next lesson with its number', /^1\.2 Sound is movement/.test(await page.textContent(`${root} [data-as-step] .eyebrow`)));
  await ui.act('leave');

  await ui.open('make-a-tune');
  await ui.piece('goto', 'your-tune');
  await page.focus(`${root} .as-own .pp-cell[role=button][tabindex="0"]`);
  const at = () => page.evaluate(() => { const {column, note} = document.activeElement?.dataset || {}; return [Number(column), Number(note)]; });
  const [column] = await at();
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter');
  const [moved, note] = await at();
  check('arrows move over the ladder and Enter places a note there', moved === column + 1 && (await ui.run()).piece.tune[moved] === note, [column, moved, note]);
  await page.keyboard.press('Space');
  check('Space takes the note away and starts no transport', (await ui.run()).piece.tune[moved] === null && !(await ui.player()).playing);
  await ui.act('leave');

  await ui.open('inside-a-piece');
  await ui.piece('goto', 'your-mix');
  await ui.act('loop');
  await ui.until(ui.player, p => p.playing, 'the piece runs');
  let peak = 0;
  const seconds = (await ui.player()).cycle;
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    peak = Math.max(peak, await page.evaluate(() => { const a = globalThis.miaAcademyProbe.piece.analyser(), d = new Float32Array(a.fftSize); a.getFloatTimeDomainData(d); return d.reduce((m, v) => Math.max(m, Math.abs(v)), 0); }));
    await sleep(25);
  }
  measurements.peak = Number(peak.toFixed(3));
  check('four layers together are heard and do not clip', peak > 0.05 && peak < 1, peak);
  const jump = await page.evaluate(async () => {
    const {piece} = globalThis.miaAcademyProbe, before = piece.player();
    piece.set('tempo', 150);
    await new Promise(resolve => setTimeout(resolve, 0));
    const after = piece.player();
    return {before: before.fraction, after: after.fraction, was: before.cycle, now: after.cycle, doubled: after.doubled};
  });
  check('a tempo change keeps the place and changes the length', Math.abs(jump.after - jump.before) < 0.03 && jump.now < jump.was && jump.doubled === 0, jump);
  await page.evaluate(() => document.querySelector('#nav [data-value="Lab"]').click());
  await page.waitForSelector('#kept-sounds');
  check('leaving the Academy stops the piece', !(await ui.player()).playing);
  ui.clean('path');
  await ui.context.close();
}

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const ids = ['inside-a-piece', 'ladder-of-notes', 'home', 'your-first-scale', 'make-a-tune', 'bass-meets-chords', 'build-your-own-piece'];
  try {
    const waiting = [() => checkPath(browser), ...ids.map(id => () => playLesson(browser, id))];
    const worker = async () => { while (waiting.length) await waiting.shift()(); };
    await Promise.all(Array.from({length: PAGES_AT_ONCE}, worker));
  } finally {
    await browser.close();
    const failed = results.filter(r => !r.ok);
    console.log(JSON.stringify({theme, viewport: `${width}x${height}`, passed: results.length - failed.length, failed: failed.length, measurements, results: failed}, null, 2));
  }
}
main().catch(error => { console.error(error.message); process.exit(1); });
