// SPDX-License-Identifier: GPL-3.0-or-later
// Academy adaptive practice (issue 111) browser check on original synthetic material: the complete beginner path from
// an empty browser. Covers: nothing to practise before a lesson; the first lesson played to the end by keyboard codes;
// its items waiting for the next day, with the three skills counted apart as practised with help; the record across a
// reload; the next day's session from memory (nothing outlined, the replay heard and unlit, wrong-note feedback in the
// live status line), a slip recorded as not yet and gone over at once with every key outlined; the day after, the
// missed item first, an item recalled the day before checked in a new key (the surface follows it), and an item learned
// after two days; export to a file, clearing asked first, and import asked first; no request per key press and no
// request to another origin. The day is set through the probe (never stored). Run against a running Mia:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-academy-practice.cjs
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const origin = new URL(appURL).origin;
const [width, height] = (process.env.MIA_VIEWPORT || '1280x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const D0 = '2026-12-13', D1 = '2026-12-14', D2 = '2026-12-15';

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme, acceptDownloads: true});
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
    await page.locator('#workspace-content').screenshot({path: path.join(screenshots, `academy-practice-${width}x${height}-${theme}-${name}.png`)});
  };
  let codes = {};
  const refreshCodes = async () => { codes = Object.fromEntries(Object.entries(await probe('actions')).map(([id, a]) => [id, a.code])); };
  const chord = async ids => { for (const id of ids) await page.keyboard.down(codes[id]); for (const id of ids) await page.keyboard.up(codes[id]); };
  const waitRun = async (test, what, timeout = 8000) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) { last = await run(); if (test(last)) return last; await sleep(50); }
    throw new Error(`${what}: ${JSON.stringify(last)}`);
  };
  const waitDemoEnd = () => page.waitForFunction(() => !globalThis.miaAcademyProbe.demo().running, null, {timeout: 30000});
  const panel = () => page.locator(`${root} [data-ac-practice]`);
  const cell = (skill, column) => page.locator(`${root} [data-ac-skill="${skill}"] td`).nth(column).textContent().then(Number);
  // Plays the current step right (or with one wrong key first when `slip`), by keyboard codes, as a learner would.
  async function playStep({slip = false} = {}) {
    let r = await run();
    await refreshCodes();
    if (r.kind === 'predict') await page.click(`${root} [data-ac="answer"] >> nth=0`);
    if (r.kind === 'move') await page.locator(`${root} [data-ac-control="degree"]`).fill('7');
    if (!['imitate', 'by-ear', 'choose'].includes(r.kind)) return;
    if (r.kind === 'choose') {
      while (!(r = await run()).stepDone) {
        if (!r.asked) { if (r.question === 0) await page.click(`${root} [data-ac="ask"]`); r = await waitRun(x => x.asked || x.stepDone, 'question asked'); }
        if (r.stepDone) break;
        await waitDemoEnd();
        await page.click(`${root} [data-ac="answer"][data-value="${r.answer}"]`);
        await waitRun(x => x.stepDone || x.question !== r.question, 'answered');
      }
      return;
    }
    let slipped = !slip;
    while (!(r = await run()).stepDone) {
      if (r.kind === 'by-ear' && !r.asked) {
        if (r.question === 0) await page.click(`${root} [data-ac="ask"]`);
        r = await waitRun(x => x.asked || x.stepDone, 'question asked');
        if (r.stepDone) break;
        await waitDemoEnd();
      }
      const want = await probe('expected');
      if (!slipped) {
        const actions = await probe('actions');
        const miss = Object.keys(actions).find(id => actions[id].type === 'note' && actions[id].code && !r.target.flat().includes(actions[id].key));
        const misses = (await probe('progress'), r.tries);
        await chord([miss]);
        slipped = true;
        await waitRun(x => r.kind === 'by-ear' ? x.tries > misses : true, 'slip judged');
        continue;
      }
      const before = r;
      await chord(want.next);
      await waitRun(x => x.stepDone || x.pos !== before.pos || x.reps !== before.reps || x.question !== before.question, 'part played');
    }
  }
  async function playSession(slips = []) {
    for (let n = 0; n < 12; n++) {
      const r = await run();
      if (!r || r.complete) return;
      await playStep({slip: slips.includes(r.step)});
      if ((await run()).complete) return;
      await page.click(`${root} [data-ac="continue"]`);
      await waitRun(x => x.complete || x.index === r.index + 1, 'next step');
    }
  }

  try {
    await page.goto(appURL);
    await page.evaluate(() => { localStorage.removeItem('mia:academy-progress'); location.hash = '#academy'; });
    await page.waitForSelector(`${root} [data-ac-practice]`);
    await page.waitForFunction(() => globalThis.miaAcademyProbe.scales() === 'knowledge');
    await probe('setDay', D0);
    check('a new learner has nothing to practise yet and is pointed to the first lesson',
      (await panel().locator('[data-ac-due]').getAttribute('data-ac-due')) === '0' && /Sound and keys/.test(await panel().textContent())
      && await page.locator(`${root} [data-ac="practise"]`).isDisabled() && !(await page.locator(`${root} [data-ac-skills]`).count()));
    await shot('empty');

    // ---- Day 0: the first lesson, start to finish -------------------------------------------------------------
    await page.click(`${root} [data-ac-lesson="sound-and-keys"] [data-ac="start"]`);
    await page.waitForSelector(`${root} [data-ac-step]`);
    for (let n = 0; n < 10 && !(await run()).complete; n++) {
      const r = await run();
      await playStep();
      if ((await run()).complete) break;
      await page.click(`${root} [data-ac="continue"]`);
      await waitRun(x => x.complete || x.index === r.index + 1, 'next lesson step');
    }
    check('the first lesson is played to its end by keyboard codes', (await run()).complete);
    await page.click(`${root} [data-ac="leave"]`);
    await page.waitForSelector(`${root} [data-ac-skills]`);
    check('its items wait for the next day', (await panel().locator('[data-ac-due]').getAttribute('data-ac-due')) === '0' && /next on/.test(await panel().textContent()));
    check('the three skills are counted apart: two key items and one ear item practised with help, none learned',
      await cell('keys', 2) === 2 && await cell('ear', 2) === 1 && await cell('concept', 2) === 0 && await cell('keys', 0) === 0, await page.locator(`${root} [data-ac-skills]`).textContent());
    check('the lesson card says it is completed', /Completed/.test(await page.locator(`${root} [data-ac-lesson="sound-and-keys"] [data-ac-lesson-state]`).textContent()));
    await shot('after-lesson');

    // ---- The record survives a reload ----------------------------------------------------------------------------
    await page.reload();
    await page.waitForSelector(`${root} [data-ac-skills]`);
    await probe('setDay', D0);
    check('the practice record survives a reload', await cell('keys', 2) === 2 && Object.keys(await probe('skills')).length === 3);

    // ---- Day 1: from memory, a slip, and going over it with help --------------------------------------------------
    await probe('setDay', D1);
    await page.waitForSelector(`${root} [data-ac-due="3"]`);
    check('the next day the three items are due', (await panel().textContent()).includes('3 due today'));
    const startRequests = requests.length;
    await page.click(`${root} [data-ac="practise"]`);
    await page.waitForSelector(`${root} [data-ac-practice-reason]`);
    const plan = (await probe('practice')).planned;
    check('the session holds the due items, interleaved, in their own key', plan.length === 3 && plan.every(p => p.reason === 'due' && p.root === 0)
      && plan[0].id.split('/')[0] === 'sound-and-keys', JSON.stringify(plan));
    // Go to the climbing item, played from memory with a slip.
    for (let n = 0; n < 3; n++) {
      const r = await run();
      if (r.kind === 'imitate') {
        check('an imitation from memory outlines nothing', (await probe('expected')).switches.length === 0 && (await page.locator(`${root} [data-ac-hint]`).getAttribute('data-ac-hint')) === 'none');
        await page.click(`${root} [data-ac="listen"]`);
        await page.waitForFunction(() => globalThis.miaAcademyProbe.demo().log.length > 0);
        await waitDemoEnd();
        check('hearing it again stays available and lights nothing at this level', (await probe('demo')).log.every(e => e.lit.length === 0));
      }
      const slip = r.step.endsWith('fingers-up');
      await playStep({slip});
      if (slip) check('a slip gets plain feedback in the live status line', (await page.locator(`${root} [data-ac-feedback]`).getAttribute('aria-live')) === 'polite');
      await page.click(`${root} [data-ac="continue"]`);
      if ((await run()).complete) break;
      await waitRun(x => x.index === r.index + 1, 'next practice step');
    }
    await page.waitForSelector(`${root} [data-ac-practice-done]`);
    const outcomes = (await probe('practice')).outcomes;
    check('the results are shown per item: the slip as not yet, the rest from memory or first tries',
      await page.locator(`${root} [data-ac-practice-result="sound-and-keys/fingers-up"][data-ok="no"]`).count() === 1
      && await page.locator(`${root} [data-ac-practice-result][data-ok="yes"]`).count() === 2, JSON.stringify(outcomes));
    check('no request per key press during practice (progress is written once per step, in this browser)',
      requests.slice(startRequests).every(r => !/\/api\//.test(r.path)), requests.slice(startRequests).map(r => r.path).join());
    await shot('session-done');
    await page.click(`${root} [data-ac="practise-help"]`);
    await page.waitForSelector(`${root} [data-ac-practice-reason="again"]`);
    check('going over the missed one starts with every key outlined', (await page.locator(`${root} [data-ac-hint]`).getAttribute('data-ac-hint')) === 'all'
      && (await probe('expected')).switches.length > 0);
    await playSession();
    await page.waitForSelector(`${root} [data-ac-practice-done]`);
    await page.click(`${root} [data-ac="leave"]`);
    let skills = await probe('skills');
    check('the go-over is recorded as help and the miss stays a miss', skills['sound-and-keys/fingers-up'].checks.map(c => `${c.ok}/${c.help}`).join() === 'false/false,false/true'
      && skills['sound-and-keys/fingers-up'].due === D2 && skills['sound-and-keys/find-home'].due === D2, JSON.stringify(skills['sound-and-keys/fingers-up']));
    check('the slipped item is listed as coming back more often', /Climb the home keys/.test(await page.locator(`${root} [data-ac-weak]`).textContent()));

    // ---- Day 2: missed first, a new key, learned after two days --------------------------------------------------
    await probe('setDay', D2);
    await page.click(`${root} [data-ac="practise"]`);
    await page.waitForSelector(`${root} [data-ac-practice-reason]`);
    const plan2 = (await probe('practice')).planned;
    check('the item missed yesterday comes first, from memory again after its go-over', plan2[0].id === 'sound-and-keys/fingers-up' && plan2[0].mode === 'recall', JSON.stringify(plan2));
    const moved = plan2.filter(p => p.root !== 0);
    check('items recalled yesterday are checked in a new key', moved.length === 2 && moved.every(p => [7, 2, 10, 9, 6].includes(p.root)), JSON.stringify(plan2));
    for (let n = 0; n < 3; n++) {
      const r = await run();
      const planned = plan2[r.index];
      if (planned.root !== 0) {
        check(`the surface follows the new key for ${planned.id}`, (await probe('settings')).root === planned.root
          && await page.locator(`${root} [data-ac-transfer]`).count() === 1 && /This step plays in/.test(await page.locator(`${root} [data-ac-key]`).textContent()));
      }
      await playStep();
      await page.click(`${root} [data-ac="continue"]`);
      if ((await run()).complete) break;
      await waitRun(x => x.index === r.index + 1, 'next practice step');
    }
    await page.waitForSelector(`${root} [data-ac-practice-done]`);
    await shot('day-2-done');
    await page.click(`${root} [data-ac="leave"]`);
    await page.waitForSelector(`${root} [data-ac-skills]`);
    check('two days from memory: finding home and finding by ear are learned, and both succeeded in a new key',
      await cell('keys', 0) === 1 && await cell('ear', 0) === 1 && await cell('keys', 5) === 1 && await cell('ear', 5) === 1, await page.locator(`${root} [data-ac-skills]`).textContent());
    check('the item that slipped is still learning after one success', await cell('keys', 1) === 1);
    await shot('progress');

    // ---- Export, clear and import ----------------------------------------------------------------------------------
    const [download] = await Promise.all([page.waitForEvent('download'), page.click(`${root} [data-ac="export"]`)]);
    const file = path.join(os.tmpdir(), `academy-progress-${process.pid}.json`);
    await download.saveAs(file);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    check('export saves the lessons and the practice record to a file', saved.format === 'mia-academy-progress-export/1' && saved.exported === D2
      && Object.keys(saved.progress.skills).length === 3 && saved.progress.lessons['sound-and-keys'].completed === D0);
    await page.click(`${root} [data-ac="clear"]`);
    check('clearing asks first', await page.locator(`${root} [data-ac-confirm="clear"]`).count() === 1);
    await page.click(`${root} [data-ac="cancel"]`);
    check('keeping it changes nothing', await page.locator(`${root} [data-ac-confirm]`).count() === 0 && await cell('keys', 0) === 1);
    await page.click(`${root} [data-ac="clear"]`);
    await page.click(`${root} [data-ac="confirm"]`);
    await page.waitForSelector(`${root} [data-ac-due="0"]`);
    check('cleared: nothing to practise, lessons not started', !(await page.locator(`${root} [data-ac-skills]`).count())
      && /Not started/.test(await page.locator(`${root} [data-ac-lesson="sound-and-keys"] [data-ac-lesson-state]`).textContent())
      && Object.keys(await probe('skills')).length === 0);
    await page.setInputFiles(`${root} [data-ac-import-file]`, file);
    await page.waitForSelector(`${root} [data-ac-confirm="import"]`);
    check('import asks before replacing, naming what the file holds', /1 lessons, 3 practice items/.test(await page.locator(`${root} [data-ac-confirm="import"]`).textContent()));
    await page.click(`${root} [data-ac="confirm"]`);
    await page.waitForSelector(`${root} [data-ac-skills]`);
    check('import restores the record', await cell('keys', 0) === 1 && await cell('ear', 5) === 1);
    await page.reload();
    await page.waitForSelector(`${root} [data-ac-skills]`);
    check('and the imported record survives a reload', await cell('keys', 0) === 1);
    fs.unlinkSync(file);

    check('no request to another origin', !foreign.length, foreign.join());
    check('no page errors', !errors.length, errors.join(' | '));
  } finally {
    await browser.close();
  }
}

main().then(() => {
  for (const r of results) console.log(`ok   ${r.name}`);
  console.log(`\n${results.length}/${results.length} passed (${width}x${height} ${theme})`);
}, error => {
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}`);
  console.error(error.message);
  process.exit(1);
});
