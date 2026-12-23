// SPDX-License-Identifier: GPL-3.0-or-later
// Academy musical orientation (#109) browser check on original synthetic material. Covers: the orientation lessons
// listed after the introductory lesson with what each builds on and its hands; louder versus higher heard at two
// velocities through the audition; a recognition question played with nothing lit, a wrong answer marked with a cross,
// the answer revealed with a dashed outline, the next question asked by itself and a round finished; practise again;
// fading hints down to an unaided rep whose replay sounds without lights; a question by name showing the note name of
// its target and counting a first-try find; an octave lesson in both hands, with the left pinky's upper key accepted
// for C4 and the learner told why; a question by ear after a context note; an interval held together; progress with
// unaided attempts and replays; a layout without a left hand blocking only the steps that need it; no request per key
// press and no request to another origin. Run against a running Mia (no project is read or written):
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-academy-orientation.cjs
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
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const {splitLayout} = await import(path.join(__dirname, 'keyboard-fixtures.mjs'));
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [], requests = [], foreign = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  context.on('request', request => {
    const url = new URL(request.url());
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== origin) foreign.push(request.url());
    requests.push({path: url.pathname});
  });
  const root = '#academy-panel';
  const probe = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaAcademyProbe[name](...args), [name, args]);
  const run = () => probe('run');
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#workspace-content').screenshot({path: path.join(screenshots, `academy-orientation-${width}x${height}-${theme}-${name}.png`)});
  };
  let codes = {};
  const refreshCodes = async () => { codes = Object.fromEntries(Object.entries(await probe('actions')).map(([id, a]) => [id, a.code])); };
  const press = async id => { await page.keyboard.down(codes[id]); await page.keyboard.up(codes[id]); };
  const keyFor = async key => Object.entries(await probe('actions')).find(([id, a]) => a.type === 'note' && a.key === key && id.startsWith('R'))?.[0];
  const keyClass = id => page.locator(`${root} [data-kb-key="${id}"]`).getAttribute('class');
  const feedback = () => page.locator(`${root} [data-ac-feedback]`).textContent();
  const waitRun = async (test, label, timeout = 8000) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) { last = await run(); if (test(last)) return last; await sleep(50); }
    throw new Error(`${label}: ${JSON.stringify(last)}`);
  };
  const waitDemoEnd = () => page.waitForFunction(() => !globalThis.miaAcademyProbe.demo().running, null, {timeout: 20000});
  const start = async (id, stepId) => {
    if (await page.locator(`${root} [data-ac="leave"]`).count()) await page.click(`${root} [data-ac="leave"]`);
    // Always from the first step: Start again where the lesson has progress, Start where it has none.
    const again = page.locator(`${root} [data-ac-lesson="${id}"] [data-ac="restart"]`);
    await ((await again.count()) ? again.click() : page.click(`${root} [data-ac-lesson="${id}"] [data-ac="start"]`));
    await page.waitForSelector(`${root} [data-ac-step]`);
    await refreshCodes();
    // Checks jump to the step under test by continuing through the steps before it (listen and explore always
    // allow it; others are skipped through the model only where the check says so).
    for (let guard = 0; guard < 20 && (await run()).step !== stepId; guard++) {
      const r = await run();
      if (!['listen', 'explore'].includes(r.kind)) throw new Error(`cannot reach ${stepId} past ${r.step}`);
      await page.click(`${root} [data-ac="continue"]`);
      await page.waitForSelector(`${root} [data-ac-step]`);
    }
  };
  // Finishes the current imitate step by playing its target keys `n` times (the target is read from the probe).
  const playTarget = async () => {
    const r = await run();
    for (const part of r.target) {
      const ids = [];
      for (const key of part) { const id = await keyFor(key); ids.push(id); await page.keyboard.down(codes[id]); }
      for (const id of ids) await page.keyboard.up(codes[id]);
    }
  };

  try {
    await page.goto(appURL);
    await page.evaluate(() => localStorage.removeItem('mia:academy-progress'));
    await page.evaluate(() => { location.hash = '#academy'; });
    await page.waitForSelector(`${root} [data-ac-lesson="first-intervals"]`);
    await page.waitForFunction(() => globalThis.miaAcademyProbe.scales() === 'knowledge');
    const listed = await page.locator(`${root} [data-ac-lesson]`).evaluateAll(nodes => nodes.map(n => n.dataset.acLesson));
    check('the orientation lessons follow the introductory lesson', listed.slice(listed.indexOf('sound-and-keys')).slice(0, 5).join() === 'sound-and-keys,higher-and-lower,steps-and-names,octaves-and-registers,first-intervals', listed);
    check('every lesson validates', (await probe('lessons')).every(l => !l.error));
    check('a lesson carries its number on the path', (await page.locator(`${root} [data-ac-lesson="higher-and-lower"] .ac-number`).textContent()) === '4.2');
    check('the octave lesson says it uses both hands', /both hands/.test(await page.locator(`${root} [data-ac-lesson="octaves-and-registers"]`).textContent()));
    await shot('overview');

    // ---- Higher and lower: loudness is not pitch ------------------------------------------------------------------
    await start('higher-and-lower', 'louder-or-higher');
    const before = (await probe('stats')).log.length;
    await page.click(`${root} [data-ac="listen"]`);
    await waitDemoEnd();
    const log = (await probe('stats')).log.slice(before);
    check('the same note sounds soft, then loud, then a higher note follows', log.length === 4 && log[0].key === log[1].key && log[0].velocity < log[1].velocity && log[3].key > log[2].key,
      JSON.stringify(log.map(e => [e.key, e.velocity])));
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="which-way"]`);
    check('a recognition step offers its answers, disabled until the question is heard', await page.locator(`${root} [data-ac="answer"]`).count() === 3
      && await page.locator(`${root} [data-ac="answer"]`).first().isDisabled());
    await page.click(`${root} [data-ac="ask"]`);
    await page.waitForFunction(() => globalThis.miaAcademyProbe.demo().running);
    const asked = await probe('demo');
    check('a recognition question lights nothing', asked.lit.length === 0);
    await waitDemoEnd();
    check('nothing was lit during the question', (await probe('demo')).log.every(e => e.lit.length === 0));
    let r = await run();
    const wrongAnswer = ['higher', 'lower', 'same'].find(a => a !== r.answer);
    await page.click(`${root} [data-ac="answer"][data-value="${wrongAnswer}"]`);
    check('a wrong answer is marked with a cross and feedback', /\bmiss\b/.test(await page.locator(`${root} [data-ac="answer"][data-value="${wrongAnswer}"]`).getAttribute('class'))
      && /Not that one/.test(await feedback()));
    await page.click(`${root} [data-ac="reveal"]`);
    check('the revealed answer has a dashed outline and is named', /\banswer\b/.test(await page.locator(`${root} [data-ac="answer"][data-value="${r.answer}"]`).getAttribute('class'))
      && (await feedback()).startsWith('It was'));
    await waitDemoEnd();
    await page.click(`${root} [data-ac="answer"][data-value="${r.answer}"]`);
    await waitRun(x => x.question === 1 && x.asked, 'the next question asks itself');
    check('the next question is played by itself', (await run()).firstTries === 0);
    await shot('recognition');
    for (let i = 1; i < 8; i++) {
      await waitRun(x => x.asked && x.question === i, `question ${i + 1}`);
      await waitDemoEnd();
      await page.click(`${root} [data-ac="answer"][data-value="${(await run()).answer}"]`);
    }
    r = await waitRun(x => x.stepDone, 'recognition round done');
    check('the round counts recognised first tries', r.firstTries === 7 && /7 of 8 recognised/.test(await feedback()), await feedback());
    check('a finished step can be practised again', await page.locator(`${root} [data-ac="again"]`).count() === 1);
    await page.click(`${root} [data-ac="again"]`);
    r = await run();
    check('practise again deals a new round of the same step', r.step === 'which-way' && !r.stepDone && r.question === 0 && r.firstTries === 0);
    let progress = await page.evaluate(() => JSON.parse(localStorage.getItem('mia:academy-progress')));
    check('the finished round was recorded before practising again', progress.lessons['higher-and-lower'].steps['which-way'].firstTries === 7);

    // ---- Fading hints to an unaided rep; a replay is heard, not shown ------------------------------------------------
    await page.click(`${root} [data-ac="leave"]`);
    await page.click(`${root} [data-ac-lesson="higher-and-lower"] [data-ac="start"]`);
    await page.waitForSelector(`${root} [data-ac-step]`);
    r = await run();
    check('the lesson continues at the first unfinished step', r.step === 'where-is-higher', r.step);
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="climb-up"]`);
    await refreshCodes();
    check('the climb starts with its first key outlined', /\bac-expect\b/.test(await keyClass('Ri2')));
    for (let i = 0; i < 2; i++) for (const id of ['Ri2', 'Ri1', 'Rm2']) await press(id);
    r = await run();
    check('after two clean reps the finger is named and no key is outlined', r.hint === 2 && (await probe('expected')).switches.length === 0
      && /Next: right index finger, home key/.test(await page.locator(`${root} [data-ac-hint]`).textContent()));
    await page.click(`${root} [data-ac="listen"]`);
    await page.waitForFunction(() => globalThis.miaAcademyProbe.demo().running);
    await sleep(500);
    const replay = await probe('demo');
    check('a replay at the finger-name level sounds without lighting a key', replay.log.length >= 1 && replay.log.every(e => e.lit.length === 0));
    await waitDemoEnd();
    for (let i = 0; i < 2; i++) for (const id of ['Ri2', 'Ri1', 'Rm2']) await press(id);
    r = await waitRun(x => x.stepDone, 'climb done');
    check('the last rep counts as unaided and the replay is counted', r.unaided === 1 && r.replays === 1, JSON.stringify(r));
    progress = await page.evaluate(() => JSON.parse(localStorage.getItem('mia:academy-progress')));
    check('progress keeps unaided attempts and replays', progress.lessons['higher-and-lower'].steps['climb-up'].unaided === 1 && progress.lessons['higher-and-lower'].steps['climb-up'].replays === 1);

    // ---- Steps and names: a question by name ---------------------------------------------------------------------------
    await start('steps-and-names', 'the-ladder');
    await page.click(`${root} [data-ac="listen"]`);
    await page.waitForFunction(() => globalThis.miaAcademyProbe.demo().lit.length > 0);
    check('the ladder demonstration lights the keys as they sound', (await probe('demo')).lit.length === 1);
    await page.click(`${root} [data-ac="panic"]`);
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="ladder-up"]`);
    for (let i = 0; i < 4; i++) await playTarget();
    await waitRun(x => x.stepDone, 'ladder done');
    await page.click(`${root} [data-ac="continue"]`);
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="find-by-name"]`);
    r = await run();
    const prompt = await page.locator(`${root} [data-ac-prompt]`).textContent();
    const named = await page.locator(`${root} [data-kb-key="${await keyFor(r.target[0][0])}"] .kb-code`).textContent();
    check('a question by name shows the target\'s note name, and nothing is outlined', prompt.includes(named) && r.asked && (await probe('expected')).switches.length === 0, `${prompt} / ${named}`);
    check('show the answer waits for a first try', await page.locator(`${root} [data-ac="reveal"]`).isDisabled());
    await press(await keyFor(r.target[0][0]));
    r = await waitRun(x => x.question === 1, 'found by name');
    check('a first-try find by name counts', r.firstTries === 1 && /found by name/.test(await feedback()));
    await shot('by-name');

    // ---- Octaves in both hands: two keys, one note ----------------------------------------------------------------------
    await start('octaves-and-registers', 'octave');
    check('the two-hand lesson draws its home in both hands', (await page.locator(`${root} [data-ac-surface]`).textContent()).includes('home'));
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="octave-together"]`);
    for (let i = 0; i < 3; i++) { await page.keyboard.down(codes.Ri2); await page.keyboard.down(codes.Rp1); await page.keyboard.up(codes.Rp1); await page.keyboard.up(codes.Ri2); }
    await waitRun(x => x.stepDone, 'octaves held');
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="left-hand"]`);
    await page.click(`${root} [data-ac="listen"]`);
    await page.waitForFunction(() => globalThis.miaAcademyProbe.demo().lit.includes('Li2'));
    check('the left hand\'s notes are lit on the left hand', true);
    await page.click(`${root} [data-ac="panic"]`);
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="three-homes"]`);
    check('the first C is outlined on the left index home key', (await probe('expected')).switches.join() === 'Li2');
    await press('Li2');
    await press('Lp1');
    r = await run();
    check('the left pinky upper key counts for C4, and the learner is told why', r.pos === 2 && /same pitch/.test(await feedback()), await feedback());
    await press('Rp1');
    r = await run();
    check('the rep is complete and clean', r.reps === 1 && r.firstTries === 1);
    await shot('octaves');

    // ---- First intervals: a context note, then a note; then both together -------------------------------------------
    await start('first-intervals', 'apart');
    await probe('useLayout', null);
    const intervals = await run();
    check('the interval lesson starts by listening', intervals.kind === 'listen');
    // The model is exercised step by step elsewhere; here the by-ear step with a context is reached through the probe.
    await page.evaluate(() => globalThis.miaAcademyProbe.goto('play-the-second'));
    await page.waitForSelector(`${root} [data-ac-step="play-the-second"]`);
    await page.click(`${root} [data-ac="ask"]`);
    await waitDemoEnd();
    const ctx = await probe('demo');
    r = await run();
    check('the question plays home first, then the note', ctx.log.length === 2 && ctx.log[0].keys[0] === 60 && ctx.log[1].keys[0] === r.target[0][0] && ctx.log[0].lit.length === 0,
      JSON.stringify(ctx.log.map(e => e.keys)));
    await press(await keyFor(r.target[0][0]));
    r = await waitRun(x => x.question === 1, 'second note found');
    check('the second note found by ear counts', r.firstTries === 1);
    await page.evaluate(() => globalThis.miaAcademyProbe.goto('play-both'));
    await page.waitForSelector(`${root} [data-ac-step="play-both"]`);
    await page.click(`${root} [data-ac="ask"]`);
    await waitDemoEnd();
    r = await run();
    const pressesBefore = requests.length;
    const [lo, hi] = r.target[0];
    await page.keyboard.down(codes[await keyFor(lo)]);
    check('one note of an interval is not yet an answer', (await run()).question === 0);
    await page.keyboard.down(codes[await keyFor(hi)]);
    await page.keyboard.up(codes[await keyFor(hi)]); await page.keyboard.up(codes[await keyFor(lo)]);
    r = await waitRun(x => x.question === 1, 'interval together found');
    check('holding both notes finds the interval by ear', r.firstTries === 1);
    check('no request per key press', requests.length === pressesBefore, requests.slice(pressesBefore).map(q => q.path));

    // ---- A layout without a left hand -------------------------------------------------------------------------------------
    await start('octaves-and-registers', 'octave');
    const rightOnly = splitLayout();
    rightOnly.keys = rightOnly.keys.filter(k => k.hand !== 'left'); rightOnly.id = 'right-only-fixture';
    await probe('useLayout', rightOnly);
    check('the one-hand octave on the right still plays', !(await run()).blocked.length);
    await page.evaluate(() => globalThis.miaAcademyProbe.goto('left-hand'));
    await page.waitForSelector(`${root} [data-ac-unreachable]`);
    check('a step that needs the missing hand says so and offers skip', /left hand/.test(await page.locator(`${root} [data-ac-unreachable]`).textContent())
      && await page.locator(`${root} [data-ac="skip"]`).count() === 1);
    await page.click(`${root} [data-ac="skip"]`);
    check('skipping moves on', (await run()).step === 'three-homes');
    await probe('useLayout', null);
    await page.click(`${root} [data-ac="leave"]`);
    check('no request left this origin', foreign.length === 0, foreign);
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    const failed = results.filter(r => !r.ok);
    console.log(JSON.stringify({theme, viewport: `${width}x${height}`, passed: results.length - failed.length, failed: failed.length, measurements, results: failed}, null, 2));
  }
}
main().catch(error => { console.error(error.message); process.exit(1); });
