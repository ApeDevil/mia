// SPDX-License-Identifier: GPL-3.0-or-later
// Interface: MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 [MIA_LESSON=id] [MIA_SCREENSHOTS=dir] node verify-academy-keys.cjs
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark', screenshots = process.env.MIA_SCREENSHOTS;
const root = '#academy-panel', results = [];
const check = (name, ok, detail = '') => { results.push({name, ok: Boolean(ok), detail: ok ? '' : JSON.stringify(detail)?.slice(0, 400)}); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.stack));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const probe = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaAcademyProbe[name](...args), [name, args]);
  const run = () => probe('run');
  const click = selector => page.click(`${root} ${selector}`);
  const count = selector => page.locator(`${root} ${selector}`).count();
  const idle = () => page.waitForFunction(() => !globalThis.miaAcademyProbe.demo().running, null, {timeout: 30000});
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator(`${root}`).screenshot({path: path.join(screenshots, `${name}-${width}-${theme}.png`)});
  };
  let codes = {};
  const remember = async () => { codes = Object.fromEntries(Object.entries(await probe('actions')).map(([id, action]) => [id, action.code])); };
  const chord = async switches => {
    for (const id of switches) await page.keyboard.down(codes[id]);
    for (const id of switches) await page.keyboard.up(codes[id]);
  };
  const wideEnough = async where => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${where}: nothing sticks out sideways`, overflow <= 0, overflow);
  };
  const noFocusBox = async where => {
    const style = await page.evaluate(root => { const h = document.querySelector(`${root} .ac-step h2`); h.focus(); const s = getComputedStyle(h); return [s.outlineStyle, s.boxShadow]; }, root);
    check(`${where}: the title takes focus without a box`, style.join() === 'none,none', style);
  };

  const visit = {
    async listen(at) {
      await click('[data-ac=listen]');
      await page.waitForFunction(() => globalThis.miaAcademyProbe.demo().lit.length);
      if ((await run()).picture?.kinds.includes('ladder')) check(`${at}: the ladder lights with the sound`, await count('[data-ac-pictures] .now') > 0);
      await idle();
      check(`${at}: listening is noted`, (await run()).heard);
    },
    async predict(at, step) {
      check(`${at}: no picture and no answer before the guess`, !(await count('[data-ac-pictures] svg')) && !(await count('[data-ac-reveal]')));
      const wrong = step.options.find(option => option.id !== step.answer).id;
      await click(`[data-ac=answer][data-value="${wrong}"]`);
      check(`${at}: the answer appears after a guess`, await count('[data-ac-reveal]') === 1 && await count('[data-ac=answer].good') === 1);
      check(`${at}: the picture follows the guess`, !step.picture || await count('[data-ac-pictures] svg') === step.picture.kinds.length);
      check(`${at}: the answer is heard`, (await probe('demo')).running);
      check(`${at}: a wrong guess does not hold the learner back`, await page.locator(`${root} [data-ac=continue]`).isEnabled());
      await page.waitForFunction(() => globalThis.miaAcademyProbe.demo().sounding?.length || globalThis.miaAcademyProbe.demo().lit.length || true);
    },
    async move(at, step) {
      check(`${at}: Continue waits for the goal`, step.goal === null || await page.locator(`${root} [data-ac=continue]`).isDisabled());
      for (const key of step.controls) {
        const slider = page.locator(`${root} [data-ac-control="${key}"]`), before = (await run()).shape, started = (await probe('stats')).started;
        const picture = await page.locator(`${root} [data-ac-pictures]`).innerHTML();
        if (await slider.count()) {
          const max = Number(await slider.getAttribute('max')), now = Number(await slider.inputValue());
          await slider.fill(String(now === max ? 0 : max));
          check(`${at}: ${key} keeps its slider while it moves`, await slider.evaluate(node => node === document.activeElement || node.isConnected));
        } else await click(`[data-ac=shape][data-control="${key}"][aria-pressed=false] >> nth=0`);
        const after = await run();
        check(`${at}: ${key} changes the shape`, after.shape[key] !== before[key], [before, after.shape]);
        check(`${at}: ${key} redraws the picture`, await page.locator(`${root} [data-ac-pictures]`).innerHTML() !== picture);
        check(`${at}: ${key} is heard`, await page.waitForFunction(n => globalThis.miaAcademyProbe.stats().started > n, started, {timeout: 3000}).then(() => true, () => false));
      }
      for (const [key, value] of Object.entries(step.goal || {})) await probe('set', key, value);
      check(`${at}: the goal opens the way`, step.goal === null || (await run()).reached && await page.locator(`${root} [data-ac=continue]`).isEnabled());
    },
    async name(at, step) {
      check(`${at}: every word is explained`, await count('[data-ac-terms] dt') === step.terms.length && await count('[data-ac-terms] dd') === step.terms.length);
      if (step.picture) {
        const marked = await page.locator(`${root} [data-ac-pictures] .sp-term, ${root} [data-ac-pictures] .rp-term-mark`).allTextContents();
        check(`${at}: the picture carries the words`, marked.length > 0, marked);
      }
    },
    async imitate(at) {
      for (let guard = 0; guard < 200 && !(await run()).stepDone; guard++) {
        const {next} = await probe('expected');
        if (!next.length) break;
        await chord(next);
      }
      check(`${at}: playing it finishes the step`, (await run()).stepDone, await run());
    },
    async choose(at, step) {
      for (let guard = 0; guard < 60 && !(await run()).stepDone; guard++) {
        if (!(await run()).asked) await click('[data-ac=ask]');
        const now = await run();
        await click(`[data-ac=answer][data-value="${now.answer}"]`);
        await sleep(30);
        if (await count('[data-ac=next]')) await click('[data-ac=next]');
      }
      check(`${at}: answering finishes the step`, (await run()).stepDone, await run());
    },
    async make(at, step, lesson) {
      check(`${at}: an empty phrase cannot be kept`, await page.locator(`${root} [data-ac=keep]`).isDisabled());
      for (const id of (await run()).allowed.slice(0, 4)) { await page.keyboard.down(codes[id]); await sleep(70); await page.keyboard.up(codes[id]); }
      check(`${at}: the phrase is drawn as it is played`, (await probe('phrase')).notes.length === 4 && await count('[data-ac-phrase] .ps-note') === 4, await probe('phrase'));
      await click('[data-ac=play-phrase]');
      await page.waitForFunction(() => globalThis.miaAcademyProbe.demo().lit.length);
      await idle();
      await click('[data-ac=keep]');
      const kept = (await probe('keptPhrases')).phrases;
      check(`${at}: the phrase is kept with its lesson`, kept.some(item => item.origin.lesson === lesson.id && item.phrase.notes.length === 4), kept);
    },
  };
  visit['by-ear'] = async (at, step) => {
    for (let guard = 0; guard < 200 && !(await run()).stepDone; guard++) {
      if (step.cue === 'sound' && !(await run()).asked) await click('[data-ac=ask]');
      const {next} = await probe('expected');
      if (!next.length) { if (await count('[data-ac=next]')) await click('[data-ac=next]'); else break; }
      else await chord(next);
    }
    check(`${at}: finding every note finishes the step`, (await run()).stepDone, await run());
  };

  try {
    await page.goto(`${appURL}#academy`);
    await page.waitForSelector(`${root} [data-ac-lesson]`);
    await page.waitForFunction(() => globalThis.miaAcademyProbe.scales() === 'knowledge');
    const {LESSONS} = await import(path.join(__dirname, '../../mia-ui/academy-lessons.js'));
    const {validateLesson} = await import(path.join(__dirname, '../../mia-ui/academy-model.js'));
    for (const lesson of LESSONS.map(validateLesson).filter(({id}) => !process.env.MIA_LESSON || process.env.MIA_LESSON.split(',').includes(id))) {
      await click(`[data-ac=start][data-value="${lesson.id}"]`);
      for (const [index, step] of lesson.steps.entries()) {
        const at = `${lesson.id} / ${step.id}`;
        await page.waitForSelector(`${root} [data-ac-step="${step.id}"]`);
        await remember();
        check(`${at}: playable here`, !(await run()).blocked.length, (await run()).blocked);
        if (index === 1) await noFocusBox(at);
        await visit[step.kind](at, step, lesson);
        await wideEnough(at);
        await shot(`${lesson.id}-${String(index + 1).padStart(2, '0')}-${step.kind}`);
        await click('[data-ac=continue]');
      }
      await page.waitForSelector(`${root} [data-ac-step=complete]`);
      check(`${lesson.id}: the last page says what was learned`, (await page.locator(`${root} [data-ac-complete-text]`).textContent()) === lesson.texts.complete);
      check(`${lesson.id}: the last page names the kept phrase`, await count('[data-ac-complete-kept]') === 1);
      await shot(`${lesson.id}-complete`);
      await click('[data-ac=leave]');
    }
    await page.evaluate(() => { location.hash = '#lab'; });
    await page.waitForSelector('.kept-phrase');
    const cards = page.locator('.kept-phrase');
    check('every kept phrase is listed in the Lab', await cards.count() >= 1 && await cards.first().locator('.kept-picture svg').count() === 1);
    await cards.first().locator('[data-kept=play], button').first().click();
    await page.waitForFunction(() => globalThis.miaKeptSoundsProbe.phrasePlayer().started > 0);
    if (screenshots) await page.locator('#workspace-content').screenshot({path: path.join(screenshots, `lab-${width}-${theme}.png`)});
    check('no page errors', !errors.length, errors);
  } catch (error) { check('the walk reaches its end', false, `${error.message} ${JSON.stringify(await run().catch(() => null))} ${errors.join(' | ')}`); await shot('failure'); }
  await browser.close();
  const failed = results.filter(result => !result.ok);
  console.log(JSON.stringify({theme, viewport: `${width}x${height}`, checks: results.length, failed}, null, 1));
  process.exit(failed.length ? 1 : 0);
}
main();
