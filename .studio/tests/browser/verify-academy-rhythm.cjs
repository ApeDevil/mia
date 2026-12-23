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
  await page.click('#nav [data-value="Academy"]');
  await page.waitForSelector(`${root} [data-ac-rhythm-lessons]`);
  await page.waitForLoadState('networkidle');
  const postsAtOpen = posts.length;
  const rhythm = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaAcademyProbe.rhythm[name](...args), [name, args]);
  const run = () => rhythm('run'), player = () => rhythm('player');
  const until = async (read, test, label, timeout = 15000) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) { last = await read(); if (test(last)) return last; await sleep(40); }
    throw new Error(`${label}: ${JSON.stringify(last)}`);
  };
  const act = name => page.click(`${root} [data-as="${name}"]`);
  const slide = (key, value, part = null) => page.evaluate(([key, value, part]) => {
    const input = document.querySelector(`#academy-panel [data-as-control="${key}"]${part === null ? '' : `[data-part="${part}"]`}`);
    input.value = String(value);
    input.dispatchEvent(new Event('input', {bubbles: true}));
  }, [key, value, part]);
  const tap = (part, step) => page.click(`${root} .as-own .rp-circle .beat-step[data-ring="${part}"][data-step="${step}"] .beat-dot`);
  const open = id => page.click(`${root} [data-ac="rhythm-start"][data-value="${id}"]`);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#workspace-content').screenshot({path: path.join(screenshots, `academy-rhythm-${theme}-${name}.png`)});
  };
  const quietNetwork = name => check(`${name}: the lessons post nothing to the server`, posts.length === postsAtOpen, posts.slice(postsAtOpen));
  const clean = name => { check(`${name}: no page errors`, errors.length === 0, errors.join(' | ')); check(`${name}: no request leaves this origin`, foreign.length === 0, foreign); };
  return {context, page, rhythm, run, player, until, act, slide, tap, open, shot, clean, quietNetwork};
}

const targetRow = page => page.locator(`${root} [data-as-target-pictures] svg`).count();
async function setPart(ui, step, own, wanted, i) {
  for (const key of ['steps', 'spread', 'turn']) {
    if (!step.controls.includes(key) || wanted[key] === null) continue;
    if (key === 'steps' && step.choices) await ui.page.click(`${root} [data-as="steps"][data-part="${i}"][data-value="${wanted.steps}"]`);
    else await ui.slide(key, wanted[key], i);
  }
  if (step.controls.includes('strokes')) for (let s = 0; s < wanted.cells.length; s++) if ((wanted.cells[s] === 'rest') !== (own.cells[s] === 'rest')) await ui.tap(i, s);
}

async function moveStep(ui, step, label) {
  await ui.act('loop');
  await ui.until(ui.player, p => p.playing && p.owner === 'own' && p.fraction > 0.02, `${label} plays`);
  const before = await ui.player(), start = (await ui.run()).beat;
  if (step.controls.includes('mute')) for (let i = 0; i < 2; i++) await ui.page.click(`${root} [data-as="mute"][data-part="0"]`);
  const {goal} = step;
  if (goal.key === 'tempo') await ui.slide('tempo', (goal.range[0] + goal.range[1]) / 2);
  else if (goal.key === 'strokes') for (let s = 0; s < 8; s++) { if ((start.parts[goal.part].cells[s] === 'rest') === goal.hits.includes(s)) await ui.tap(goal.part, s); }
  else {
    for (const key of step.controls) if (['steps', 'spread', 'turn'].includes(key) && key !== goal.key) await ui.slide(key, key === 'turn' ? 1 : 12, goal.part);
    await setPart(ui, {...step, controls: [goal.key]}, null, {steps: null, spread: null, turn: null, [goal.key]: goal.value}, goal.part);
  }
  await ui.until(ui.run, r => r.stepDone, `${label} is done after every control moved`);
  const after = await ui.player();
  check(`${label}: the beat keeps running through every change and no stroke is doubled`, after.playing && after.started === before.started && after.doubled === 0, {before, after});
}

async function matchStep(ui, step, label) {
  for (let i = 0; i < step.targets.length; i++) {
    const target = await ui.rhythm('target'), {see} = step.targets[i], at = `${label} target ${i + 1} (${see})`;
    await ui.act('target');
    await ui.until(ui.player, p => p.playing && p.owner === 'target', `${at} sounds`);
    check(`${at}: the target is ${see === 'shown' ? 'visible' : 'covered'} at first`, (await targetRow(ui.page) > 0) === (see === 'shown'));
    if (see !== 'shown') check(`${at}: the own hand stands still while the target sounds`, await ui.page.locator(`${root} .as-own .beat-step.now`).count() === 0);
    await ui.act('check');
    const missed = await ui.run();
    check(`${at}: a miss is said and the target stops`, !missed.solved && missed.tries === 1 && /^Not yet/.test(await ui.page.textContent(`${root} [data-as-feedback]`)) && !(await ui.player()).playing);
    check(`${at}: after a check the target is ${see === 'hidden' ? 'still covered' : 'visible'}`, (await targetRow(ui.page) > 0) === (see !== 'hidden'));
    const own = (await ui.run()).beat;
    for (let p = 0; p < target.beat.parts.length; p++) if (target.beat.parts[p].edit) await setPart(ui, step, own.parts[p], target.beat.parts[p], p);
    if (step.controls.includes('tempo')) await ui.slide('tempo', target.beat.tempo + 2);
    await ui.act('check');
    const solved = await ui.until(ui.run, r => r.solved, `${at} solved`);
    check(`${at}: once found, the target is shown and the own beat is locked`, await targetRow(ui.page) > 0 && await ui.page.locator(`${root} .as-own .beat-step[role=button]`).count() === 0);
    if (!solved.stepDone) await ui.act('next');
  }
}

async function playLesson(browser, id) {
  const ui = await openAcademy(browser);
  await ui.open(id);
  const lesson = await ui.page.evaluate(async id => (await import('/academy-rhythm-lessons.js')).RHYTHM_LESSONS.find(l => l.id === id), id);
  for (let index = 0; index < lesson.steps.length; index++) {
    const step = lesson.steps[index], label = `${id}/${step.id}`;
    await ui.until(ui.run, r => r && r.index === index, `${id} reaches step ${index + 1}`);
    check(`${label}: a step starts silent and shows its pictures`, !(await ui.player()).playing && await ui.page.$$eval(`${root} .as-own [data-as-picture]`, nodes => nodes.map(n => n.dataset.asPicture).join()) === step.pictures.join());
    if (step.kind === 'hear') {
      check(`${label}: Continue waits for listening`, await ui.page.locator(`${root} [data-as="continue"]`).isDisabled());
      await ui.act('listen');
      await ui.until(ui.player, p => p.playing && p.fraction > 0.3, `${label} turns`);
      check(`${label}: the playing beat is named and the hand turns on ring and row`, /Playing: /.test(await ui.page.textContent(`${root} [data-as-playing]`))
        && !/rotate\(0\)/.test(await ui.page.getAttribute(`${root} [data-beat-playhead]`, 'transform')) && await ui.page.locator(`${root} .rp-circle .beat-step.now`).count() > 0);
      await ui.until(ui.run, r => r.stepDone, `${label} heard`, 45000);
    } else if (step.kind === 'predict') {
      check(`${label}: the answer is not shown before the prediction`, await ui.page.locator(`${root} [data-as-reveal]`).count() === 0);
      await ui.page.click(`${root} [data-as="answer"][data-value="${step.answer}"]`);
      check(`${label}: the prediction is judged, explained and played`, (await ui.run()).right && await ui.page.locator(`${root} [data-as-reveal]`).count() === 1);
      await ui.until(ui.player, p => p.playing && p.owner === 'sequence', `${label} plays the answer`);
    } else if (step.kind === 'move') await moveStep(ui, step, label);
    else if (step.kind === 'name') check(`${label}: every term is explained`, await ui.page.locator(`${root} [data-as-terms] dt`).count() === step.terms.length);
    else if (step.kind === 'match') await matchStep(ui, step, label);
    else {
      if (step.controls.includes('tempo')) await ui.slide('tempo', 101);
      await ui.page.fill(`${root} [data-as-keep-name]`, `Beat of ${id}`);
      await ui.act('keep');
      check(`${label}: the kept beat is listed in the step`, (await ui.page.textContent(`${root} [data-as-kept]`)).includes(`Beat of ${id}`));
    }
    await ui.shot(`${id}-${index + 1}-${step.kind}`);
    await ui.act('continue');
  }
  await ui.page.waitForSelector(`${root} [data-as-step="complete"]`);
  check(`${id}: the last view names the kept beat and nothing sounds`, /From lessons/.test(await ui.page.textContent(`${root} [data-as-complete-kept]`)) && !(await ui.player()).playing);
  await ui.act('leave');
  check(`${id}: a finished lesson offers a restart`, await ui.page.locator(`${root} [data-ac="rhythm-restart"][data-value="${id}"]`).count() === 1);
  ui.quietNetwork(id);
  await ui.page.reload();
  await ui.page.waitForSelector('#nav [data-value="Lab"]', {state: 'attached'});
  await ui.page.click('#nav [data-value="Lab"]');
  await ui.page.waitForSelector('#kept-sounds [data-kept-list="beat"]');
  check(`${id}: the Lab lists the kept beat with its lesson`, (await ui.page.textContent('#kept-sounds [data-kept-origin]')).startsWith(lesson.title));
  await ui.page.click('#kept-sounds [data-kept-action="play"]');
  await ui.until(() => ui.page.evaluate(() => globalThis.miaKeptSoundsProbe.player()), p => p.playing && p.scheduled > 0, `${id} plays in the Lab`);
  if (id === 'kick-snare-and-hat') await ui.shot('lab');
  await ui.page.click('#kept-sounds [data-kept-action="remove"]');
  check(`${id}: Remove silences and deletes it`, await ui.page.locator('#kept-sounds [data-kept]').count() === 0 && !(await ui.page.evaluate(() => globalThis.miaKeptSoundsProbe.player())).playing);
  ui.clean(id);
  await ui.context.close();
}

async function checkHands(browser) {
  const ui = await openAcademy(browser), {page} = ui;
  const lessons = await ui.rhythm('lessons');
  check('six rhythm lessons load, between the sound and the keyboard lessons', lessons.length === 6 && lessons.every(l => !l.error) && await page.evaluate(() => {
    const [sound, rhythm, keyboard] = ['[data-ac-sound-lessons]', '[data-ac-rhythm-lessons]', '[data-ac-lesson]'].map(s => document.querySelector(`#academy-panel ${s}`));
    const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    return before(sound, rhythm) && before(rhythm, keyboard);
  }), lessons);
  check('the first card names the sound lesson before it', (await page.textContent(`${root} [data-as-lesson="pulse-and-tempo"]`)).includes('After Drum, bass or melody'));
  await ui.shot('overview');

  await ui.open('pulse-and-tempo');
  await ui.rhythm('goto', 'change-the-speed');
  await ui.act('loop');
  await ui.until(ui.player, p => p.fraction > 0.3, 'the pulse runs');
  const jump = await page.evaluate(async () => {
    const {rhythm} = globalThis.miaAcademyProbe, before = rhythm.player();
    rhythm.set('tempo', 140);
    await new Promise(resolve => setTimeout(resolve, 0));
    const after = rhythm.player();
    return {before: before.fraction, after: after.fraction, was: before.cycle, now: after.cycle, doubled: after.doubled};
  });
  measurements.tempoChange = jump;
  check('a tempo change keeps the hand where it is and changes the round’s length', Math.abs(jump.after - jump.before) < 0.03 && jump.now < jump.was && jump.doubled === 0, jump);
  await ui.act('leave');
  check('leaving a lesson stops the beat', !(await ui.player()).playing);

  await ui.open('kick-snare-and-hat');
  await ui.rhythm('goto', 'your-beat');
  await ui.act('loop');
  await ui.until(ui.player, p => p.playing, 'the beat runs');
  let peak = 0;
  for (let i = 0; i < 60; i++) {
    peak = Math.max(peak, await page.evaluate(() => { const a = globalThis.miaAcademyProbe.rhythm.analyser(), d = new Float32Array(a.fftSize); a.getFloatTimeDomainData(d); return d.reduce((m, v) => Math.max(m, Math.abs(v)), 0); }));
    await sleep(30);
  }
  measurements.peak = Number(peak.toFixed(3));
  check('three drums together are heard and do not clip', peak > 0.05 && peak < 1, peak);
  await ui.act('loop');
  const kickAt = step => ui.run().then(r => r.beat.parts[0].cells[step]);
  await page.click(`${root} [data-rp-row] .beat-step[data-ring="0"][data-step="3"] .beat-dot`);
  check('a step can be tapped on the row too', await kickAt(3) === 'hit');
  await page.focus(`${root} .rp-circle .beat-step[role=button][tabindex="0"]`);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  check('arrows and Enter change a step from the keyboard', await kickAt(4) === 'rest');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Space');
  check('Space changes a step of the next ring, keeps the focus there and starts no transport', (await ui.run()).beat.parts[1].cells[4] === 'hit'
    && await page.evaluate(() => document.activeElement?.dataset?.ring === '1' && document.activeElement?.dataset?.step === '4') && !(await ui.player()).playing);
  check('without a kept sound there is nothing to choose from', await page.locator(`${root} [data-as-control="sound"]`).count() === 0);
  await page.evaluate(async () => {
    const {KEPT_SOUNDS} = await import('/kept-sounds.js'), {sketchOf} = await import('/sound-sketch-model.js'), {remember} = await import('/ui.js');
    remember(KEPT_SOUNDS.preference, KEPT_SOUNDS.keep(KEPT_SOUNDS.read(null), {name: 'My kick', sketch: sketchOf({pitch: 60, drop: 12, length: 0.3}), lesson: {id: 'drum-bass-or-melody', title: 'Drum, bass or melody'}, step: 'your-kit'}, '2026-12-23'));
  });
  await ui.rhythm('goto', 'your-beat');
  await page.selectOption(`${root} [data-as-control="sound"][data-part="0"]`, {label: 'My kick'});
  check('a sound kept from a sound lesson can play a part', (await ui.run()).beat.parts[0].name === 'My kick' && (await ui.run()).beat.parts[0].sketch.pitch === 60);
  await ui.act('loop');
  await ui.until(ui.player, p => p.playing && p.scheduled > 0, 'the beat runs with the kept sound');
  ui.quietNetwork('hands');
  await page.click('#nav [data-value="Lab"]');
  await page.waitForSelector('#kept-sounds');
  check('leaving the Academy stops the beat', !(await ui.player()).playing);
  ui.clean('hands');
  await ui.context.close();
}

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const ids = ['pulse-and-tempo', 'kick-snare-and-hat', 'dividing-the-beat', 'off-the-beat', 'even-and-uneven', 'two-against-each-other'];
  try {
    const waiting = [() => checkHands(browser), ...ids.map(id => () => playLesson(browser, id))];
    const worker = async () => { while (waiting.length) await waiting.shift()(); };
    await Promise.all(Array.from({length: PAGES_AT_ONCE}, worker));
  } finally {
    await browser.close();
    const failed = results.filter(r => !r.ok);
    console.log(JSON.stringify({theme, viewport: `${width}x${height}`, passed: results.length - failed.length, failed: failed.length, measurements, results: failed}, null, 2));
  }
}
main().catch(error => { console.error(error.message); process.exit(1); });
