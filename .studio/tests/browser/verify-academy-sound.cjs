// SPDX-License-Identifier: GPL-3.0-or-later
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
  results.push({name, ok: Boolean(ok), detail: String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = '#academy-panel';

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: screenshots ? 2 : 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [], foreign = [], operations = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  context.on('request', request => {
    const url = new URL(request.url());
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== origin) foreign.push(request.url());
    if (request.method() === 'POST') operations.push(url.pathname);
  });
  const sound = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaAcademyProbe.sound[name](...args), [name, args]);
  const run = () => sound('run');
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#workspace-content').screenshot({path: path.join(screenshots, `academy-sound-${theme}-${name}.png`)});
  };
  const waitRun = async (test, label, timeout = 12000) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) { last = await run(); if (test(last)) return last; await sleep(40); }
    throw new Error(`${label}: ${JSON.stringify(last)}`);
  };
  const act = name => page.click(`${root} [data-as="${name}"]`);
  const slide = (key, value) => page.evaluate(async ([key, value]) => {
    const {positionOf} = await import('/sound-sketch-model.js');
    const input = document.querySelector(`#academy-panel [data-as-control="${key}"]`);
    if (key === 'hold') { if (input.checked !== value) input.click(); return; }
    input.value = String(Math.round(positionOf(key, value) * Number(input.max)));
    input.dispatchEvent(new Event('input', {bubbles: true}));
  }, [key, value]);
  const levels = frequencies => page.evaluate(frequencies => {
    const analyser = globalThis.miaAcademyProbe.sound.analyser();
    const data = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(data);
    const bin = analyser.context.sampleRate / analyser.fftSize;
    return frequencies.map(f => Math.round(Math.max(data[Math.floor(f / bin)], data[Math.ceil(f / bin)])));
  }, frequencies);
  const pictureKinds = scope => page.$$eval(`${root} ${scope} .sp-figure`, figures => figures.map(f => f.dataset.sp + (f.querySelector('.sp-hidden') ? ':hidden' : '')));

  async function moveStep(state, lesson) {
    const step = lesson.steps[state.index];
    if (step.mode === 'drone') {
      await act('sound');
      await sleep(350);
      const before = await sound('voice');
      check(`${step.id}: Sound on starts one sustained sound`, before.droning && before.sounding === 1, before);
      for (const key of step.controls) {
        const value = step.goal?.key === key ? (step.goal.range[0] + step.goal.range[1]) / 2 : key === 'pitch' ? 330 : key === 'level' ? 0.4 : key === 'harmonics' ? 12 : 0.7;
        const svg = await page.locator(`${root} [data-as-pictures]`).innerHTML();
        await slide(key, value);
        check(`${step.id}: moving ${key} redraws the picture`, svg !== await page.locator(`${root} [data-as-pictures]`).innerHTML());
      }
      const after = await sound('voice');
      check(`${step.id}: moving a control changes the running sound without restarting it`, after.drones === before.drones && after.updates >= before.updates + step.controls.length, {before, after});
    } else {
      const before = await sound('voice');
      for (const key of step.controls) await slide(key, key === 'hold' ? true : key === 'pitch' ? 200 : key === 'drop' ? 6 : key === 'noise' ? 0.5 : key === 'attack' ? 0.2 : 0.4);
      await sleep(500);
      const after = await sound('voice');
      check(`${step.id}: each change is heard at once`, after.strikes > before.strikes, {before, after});
    }
    await waitRun(r => r.stepDone, `${step.id} done after every control moved`);
  }

  const targetShown = () => page.locator(`${root} [data-as-target-pictures], ${root} [data-sp-target], ${root} .sp-region.wanted`).count();
  const ownHidden = async () => (await pictureKinds('.as-own')).every(k => k.endsWith(':hidden'));
  async function matchStep(state, lesson) {
    const step = lesson.steps[state.index];
    for (let i = 0; i < step.targets.length; i++) {
      const target = await sound('target'), see = step.targets[i].see, label = `${step.id} target ${i + 1} (${see})`;
      await act('target');
      await sleep(150);
      if (see === 'shown') check(`${label}: the pictures and the target are shown from the start`, !(await ownHidden()) && await targetShown() > 0);
      else check(`${label}: the pictures are hidden before the first check`, await ownHidden() && await targetShown() === 0, await pictureKinds('.as-own'));
      await act('check');
      const missed = await run();
      check(`${label}: an attempt that is off is said`, !missed.solved && missed.tries === 1 && (await page.locator(`${root} [data-as-feedback]`).textContent()).length > 8, missed);
      if (see === 'after') check(`${label}: the own picture appears after the first check, the target not yet`, !(await ownHidden()) && await targetShown() === 0);
      if (see === 'hidden') check(`${label}: the pictures stay hidden while matching by ear`, await ownHidden() && await targetShown() === 0);
      for (const key of step.controls) await slide(key, target.sketch[key]);
      await act('check');
      const solved = await waitRun(r => r.solved, `${label} solved`);
      check(`${label}: once matched, the pictures and the target are shown`, !(await ownHidden()) && await targetShown() > 0);
      if (!solved.stepDone) await act('next');
    }
  }

  async function playLesson(id, {kept}) {
    await page.click(`${root} [data-ac="sound-start"][data-value="${id}"], ${root} [data-ac="sound-restart"][data-value="${id}"]`);
    await page.waitForSelector(`${root} [data-as-step]`);
    const lesson = await page.evaluate(async id => (await import('/academy-sound-lessons.js')).SOUND_LESSONS.find(l => l.id === id), id);
    for (let index = 0; index < lesson.steps.length; index++) {
      const step = lesson.steps[index];
      let state = await waitRun(r => r && r.index === index, `${id} reaches step ${index + 1}`);
      check(`${id}/${step.id}: the step shows its pictures`, (await pictureKinds('.as-own')).map(k => k.split(':')[0]).join() === step.pictures.join(), await pictureKinds('.as-own'));
      check(`${id}/${step.id}: no more than three controls beside a hold switch`, step.kind === 'make' || (step.controls || []).filter(k => k !== 'hold').length <= 3);
      if (step.kind === 'hear') {
        check(`${id}/${step.id}: Continue waits for listening`, await page.locator(`${root} [data-as="continue"]`).isDisabled());
        await act('listen');
        await sleep(300);
        check(`${id}/${step.id}: the playing sound is named`, /Playing: /.test(await page.locator(`${root} [data-as-playing]`).textContent()));
        await waitRun(r => r.stepDone, `${id}/${step.id} heard`, 30000);
      } else if (step.kind === 'predict') {
        check(`${id}/${step.id}: the answer is hidden before the prediction`, await page.locator(`${root} [data-as-reveal]`).count() === 0);
        await page.click(`${root} [data-as="answer"][data-value="${step.answer}"]`);
        state = await waitRun(r => r.chosen !== null, 'predicted');
        check(`${id}/${step.id}: the prediction is judged and explained`, state.right && await page.locator(`${root} [data-as-reveal]`).count() === 1, state);
      } else if (step.kind === 'move') await moveStep(state, lesson);
      else if (step.kind === 'name') check(`${id}/${step.id}: every term is explained`, await page.locator(`${root} [data-as-terms] dt`).count() === step.terms.length);
      else if (step.kind === 'match') await matchStep(state, lesson);
      else if (step.kind === 'make') {
        await slide(step.controls[0], step.controls[0] === 'rate' ? 110 : step.controls[0] === 'pitch' ? 180 : step.controls[0] === 'attack' ? 0.05 : 9);
        await page.fill(`${root} [data-as-keep-name]`, kept);
        await act('keep');
        check(`${id}/${step.id}: the kept sound is listed in the step`, (await page.locator(`${root} [data-as-kept]`).textContent()).includes(kept));
      }
      if (index === 2) await shot(`${id}-${step.kind}`);
      await act('continue');
    }
    await page.waitForSelector(`${root} [data-as-step="complete"]`);
    check(`${id}: the complete view names the kept sound and where it is`, /From lessons/.test(await page.locator(`${root} [data-as-complete-kept]`).textContent()));
    check(`${id}: nothing sounds after the lesson`, (await sound('voice')).sounding === 0, await sound('voice'));
    await act('leave');
    await page.waitForSelector(`${root} [data-ac-sound-lessons]`);
  }

  try {
    await page.goto(appURL);
    await page.waitForSelector('#nav [data-value="Academy"]', {state: 'attached'});
    await page.click('#nav [data-value="Academy"]');
    await page.waitForSelector(`${root} [data-ac-sound-lessons]`);
    const lessons = await sound('lessons');
    const postsBefore = operations.length;
    check('five sound lessons load without error', lessons.length === 5 && lessons.every(l => !l.error), lessons);
    check('the sound lessons come before the keyboard lessons', await page.evaluate(() => {
      const first = document.querySelector('#academy-panel [data-ac-sound-lessons]'), keyboard = document.querySelector('#academy-panel [data-ac-lesson]');
      return Boolean(first.compareDocumentPosition(keyboard) & Node.DOCUMENT_POSITION_FOLLOWING);
    }));
    await shot('overview');

    await page.click(`${root} [data-ac="sound-start"][data-value="sound-is-movement"]`);
    await page.waitForSelector(`${root} [data-as-step]`);
    check('a lesson starts silent', (await sound('voice')).sounding === 0);
    await sound('goto', 'find-the-change');
    await act('sound');
    await sound('set', 'rate', 110);
    await sleep(700);
    const tone = await levels([110, 165, 220, 275, 330]);
    measurements.droneAt110 = tone;
    check('110 pulses a second sound as a tone built on 110 Hz', [0, 2, 4].every(i => tone[i] > -80) && [1, 3].every(i => tone[i] < Math.min(tone[i - 1], tone[i + 1]) - 12), tone);
    await shot('move-air');
    await act('leave');
    await sleep(150);
    check('leaving a lesson silences it', (await sound('voice')).sounding === 0, await sound('voice'));

    const names = {'sound-is-movement': 'First tone', 'high-low-loud-soft': 'Low hum', 'shape-of-a-sound': 'Soft pad', 'colour-of-a-sound': 'Bright buzz', 'drum-bass-or-melody': 'My kick'};
    for (const lesson of lessons) await playLesson(lesson.id, {kept: names[lesson.id]});

    const kept = await sound('kept');
    check('each lesson kept one sound with its origin', kept.sounds.length === 5 && kept.sounds.every(s => names[s.origin.lesson] === s.name && s.origin.title && s.origin.step), kept.sounds.map(s => s.name));
    const progress = await page.evaluate(() => JSON.parse(localStorage.getItem('mia:academy-progress')));
    check('progress records each completed sound lesson', lessons.every(l => progress.lessons?.[l.id]?.completed), Object.keys(progress.lessons || {}));
    check('completed lessons offer a restart', await page.locator(`${root} [data-ac="sound-restart"]`).count() === 5);
    check('lessons post nothing to the server', operations.length === postsBefore, operations.slice(postsBefore));

    await page.reload();
    await page.waitForSelector('#nav [data-value="Lab"]', {state: 'attached'});
    await page.click('#nav [data-value="Lab"]');
    await page.waitForSelector('#kept-sounds [data-kept-list]');
    const rows = await page.$$eval('#kept-sounds [data-kept]', items => items.map(li => ({name: li.querySelector('[data-kept-name]').textContent, origin: li.querySelector('[data-kept-origin]').textContent})));
    check('the Lab lists the kept sounds with their lesson after a reload', rows.length === 5 && rows.some(r => r.name === 'My kick' && r.origin.startsWith('Drum, bass or melody')), rows);
    await shot('lab-kept');
    await page.click('#kept-sounds [data-kept-action="play"] >> nth=0');
    await sleep(150);
    const lab = await page.evaluate(() => globalThis.miaKeptSoundsProbe.voice());
    check('Play in the Lab sounds the kept sound', lab.strikes + lab.drones === 1, lab);
    await page.click('#kept-sounds [data-kept-action="remove"] >> nth=0');
    check('Remove deletes one kept sound', await page.locator('#kept-sounds [data-kept]').count() === 4 && (await page.evaluate(() => globalThis.miaKeptSoundsProbe.kept())).sounds.length === 4);
    check('no request left this origin', foreign.length === 0, foreign);
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    const failed = results.filter(r => !r.ok);
    console.log(JSON.stringify({theme, viewport: `${width}x${height}`, passed: results.length - failed.length, failed: failed.length, measurements, results: failed}, null, 2));
  }
}
main().catch(error => { console.error(error.message); process.exit(1); });
