// SPDX-License-Identifier: GPL-3.0-or-later
// Academy (#108) browser check on original synthetic material. Covers: the Academy destination without a project and
// its modules loaded only on the first visit; the introductory lesson from listening through guided and unaided
// reproduction to free play on the built-in LYNX v4 (keyboard codes) and by pointer on the diagram; demonstrated keys
// lit in sync with the audition's own note starts and its signal at the demonstrated pitch; expected keys at each hint
// level and played keys marked as matching or not, each with its own shape; wrong-note feedback; the by-ear round with
// a revealed answer; a held chord named; musical-mode safety (off until a lesson starts, Ctrl shortcuts, Escape,
// focus loss, leaving mid-demonstration); no request per key press; progress written per step and kept after a
// reload; the Keyboard workspace's saved settings untouched; a synthetic split layout and a layout that cannot play the
// lesson (unreachable, said, skippable). Run against a running Mia (no project is read or written):
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-academy.cjs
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
const hz = key => 440 * 2 ** ((key - 69) / 12);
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
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    requests.push({path: url.pathname, operation});
  });
  const root = '#academy-panel';
  const probe = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaAcademyProbe[name](...args), [name, args]);
  const run = () => probe('run');
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#workspace-content').screenshot({path: path.join(screenshots, `academy-${width}x${height}-${theme}-${name}.png`)});
  };
  const levels = frequencies => page.evaluate(frequencies => {
    const analyser = globalThis.miaAcademyProbe.analyser();
    const data = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(data);
    const bin = analyser.context.sampleRate / analyser.fftSize;
    return frequencies.map(f => { let best = -Infinity; for (let i = Math.floor(f * 0.985 / bin); i <= Math.ceil(f * 1.015 / bin); i++) best = Math.max(best, data[i]); return best; });
  }, frequencies);
  let codes = {};
  const codeOf = id => codes[id];
  const press = async id => { await page.keyboard.down(codeOf(id)); await page.keyboard.up(codeOf(id)); };
  const tap = async id => {
    const key = page.locator(`${root} [data-kb-key="${id}"] rect`).first();
    await key.scrollIntoViewIfNeeded();
    const box = await key.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down(); await page.mouse.up();
  };
  const keyClass = id => page.locator(`${root} [data-kb-key="${id}"]`).getAttribute('class');
  const feedback = () => page.locator(`${root} [data-ac-feedback]`).textContent();
  const waitRun = async (test, label, timeout = 8000) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) { last = await run(); if (test(last)) return last; await sleep(50); }
    throw new Error(`${label}: ${JSON.stringify(last)}`);
  };

  try {
    await page.goto(appURL);
    await page.waitForSelector('#nav [data-value="Academy"]', {state: 'attached'});
    const destinations = await page.locator('#nav [data-action="nav"]').evaluateAll(nodes => nodes.map(n => n.dataset.value));
    check('Academy is a destination beside the others', destinations.join() === 'Projects,Studio,Library,Lab,Academy,Masters', destinations);
    await sleep(300);
    check('opening the app fetches no Academy module', !requests.some(r => /academy/.test(r.path)), requests.map(r => r.path).filter(p => /academy/.test(p)));
    const keyboardSettings = await page.evaluate(() => localStorage.getItem('mia:keyboard-settings'));
    await page.evaluate(() => localStorage.removeItem('mia:academy-progress'));

    // ---- The Academy without a project -----------------------------------------------------------------------
    const beforeAcademy = requests.length;
    // Narrow viewports fold the destinations into a menu; the route is the same.
    if (await page.locator('#nav [data-value="Academy"]').isVisible()) await page.click('#nav [data-value="Academy"]');
    else await page.evaluate(() => { location.hash = '#academy'; });
    await page.waitForSelector(`${root} [data-ac-lesson="sound-and-keys"]`);
    check('the route is #academy', (await page.evaluate(() => location.hash)) === '#academy');
    check('the Academy names no project', (await page.locator('#context').textContent()).trim() === '');
    check('the lesson is listed as not started', (await page.locator(`${root} [data-ac-lesson="sound-and-keys"] [data-ac-lesson-state]`).textContent()).includes('Not started'));
    const lessons = await probe('lessons');
    check('every lesson validates', lessons.length >= 1 && lessons.every(l => !l.error), JSON.stringify(lessons));
    await page.waitForFunction(() => globalThis.miaAcademyProbe.scales() === 'knowledge');
    const opened = requests.slice(beforeAcademy).filter(r => r.path === '/api/operation').map(r => r.operation);
    check('opening the Academy reads only the scale collection', opened.join() === 'knowledge_scales', opened);
    check('musical keys are off before a lesson starts', !(await page.evaluate(() => document.body.classList.contains('musical-keys'))));
    codes = Object.fromEntries(Object.entries(await probe('actions')).map(([id, a]) => [id, a.code]));
    check('the lesson surface is the built-in LYNX v4 with its LYNXgram codes', (await page.locator(`${root} [data-ac-layout]`).textContent()).includes('LYNX v4') && codeOf('Ri2'), codeOf('Ri2'));
    await page.keyboard.down(codeOf('Ri2')); await page.keyboard.up(codeOf('Ri2'));
    check('with musical keys off, keys play nothing', (await probe('stats')).started === 0);
    await shot('overview');

    // ---- Step 1: listen ---------------------------------------------------------------------------------------
    await page.click(`${root} [data-ac="start"][data-value="sound-and-keys"]`);
    await page.waitForSelector(`${root} [data-ac-step="home"]`);
    check('starting the lesson turns musical keys on', await page.evaluate(() => document.body.classList.contains('musical-keys')));
    check('the first step listens; nothing is expected', (await run()).kind === 'listen' && (await probe('expected')).switches.length === 0);
    check('degree first, letter name second on the keys', (await page.locator(`${root} [data-kb-key="Ri2"] .kb-note`).textContent()) === '1'
      && (await page.locator(`${root} [data-kb-key="Ri2"] .kb-code`).textContent()) === 'C4');
    check('the lower row is off in this lesson', !(await probe('actions')).Ri3);
    const speech = await page.locator(`${root} [data-ac="speak"], ${root} [data-ac-speech="unavailable"]`).count();
    check('reading aloud is offered with a local voice, or its absence is said', speech === 1);
    measurements.speech = await page.locator(`${root} [data-ac="speak"]`).count() ? 'local voice offered' : 'no local voice: text only';
    const before = (await probe('stats')).started;
    await page.click(`${root} [data-ac="listen"]`);
    await page.waitForFunction(() => globalThis.miaAcademyProbe.demo().lit.includes('Ri2'));
    check('a demonstrated key is drawn as demonstrated', /\bac-demo\b/.test(await keyClass('Ri2')));
    await sleep(300);                      // the analyser's window fills with the note
    const level = (await levels([hz(60), hz(66)]));
    check('the demonstration sounds at the lit pitch', level[0] > -70 && level[0] - level[1] > 20, level.map(v => v.toFixed(1)).join(' '));
    await page.waitForFunction(() => !globalThis.miaAcademyProbe.demo().running, null, {timeout: 15000});
    const demo = await probe('demo'), stats = await probe('stats');
    const started = stats.log.slice(-demo.log.length);
    // The lights are set in the callback that starts the notes; the audio clock may advance by one device buffer
    // inside that callback, so the bound is one render quantum or the context's own buffer, whichever is larger.
    const quantum = await page.evaluate(() => { const c = globalThis.miaAcademyProbe.analyser().context; return Math.max(128 / c.sampleRate, c.baseLatency || 0); });
    const skew = Math.max(...demo.log.map((e, i) => Math.abs(e.at - started[i].at)));
    check('each demonstrated note starts with its light, within one audio buffer', demo.log.length === 6 && stats.started - before === 6 && skew <= quantum
      && demo.log.every((e, i) => e.switches.length === 1 && started[i].key === e.keys[0]), `skew ${skew}`);
    measurements.demo_light_skew_ms = +(skew * 1000).toFixed(3);
    check('the demonstration plays home, wanders and returns', demo.log.map(e => e.keys[0]).join() === '60,60,62,64,62,60');
    check('after the demonstration no key stays lit', !/\bac-demo\b/.test(await keyClass('Ri2')) && (await run()).heard);

    // ---- Step 2: imitate with full hints, wrong-note feedback -------------------------------------------------
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="find-home"]`);
    check('the expected key is outlined', /\bac-expect\b/.test(await keyClass('Ri2')) && (await probe('expected')).switches.join() === 'Ri2');
    check('continue waits for the imitation', await page.locator(`${root} [data-ac="continue"]`).isDisabled());
    const pressesBefore = requests.length;
    await page.keyboard.down(codeOf('Ri1'));
    check('a wrong note is marked with a cross while held', /\bac-miss\b/.test(await keyClass('Ri1')) && (await probe('marks')).Ri1 === 'miss');
    check('a wrong note gets feedback', /Not that note/.test(await feedback()), await feedback());
    await page.keyboard.up(codeOf('Ri1'));
    check('released keys lose their mark', !/\bac-miss\b/.test(await keyClass('Ri1')));
    await page.keyboard.down(codeOf('Ri2'));
    await sleep(300);
    check('the right note is marked with a tick', /\bac-match\b/.test(await keyClass('Ri2')) && /\bheld\b/.test(await keyClass('Ri2')));
    const low = await levels([hz(60)]);
    check('the played note sounds through the audition', low[0] > -70, low[0]);
    await page.keyboard.up(codeOf('Ri2'));
    await press('Ri2');
    await waitRun(r => r.stepDone, 'imitation done');
    check('two homes finish the step', !(await page.locator(`${root} [data-ac="continue"]`).isDisabled()));
    let progress = await page.evaluate(() => JSON.parse(localStorage.getItem('mia:academy-progress')));
    check('progress is written at the end of a step', progress?.lessons?.['sound-and-keys']?.steps?.['find-home']?.misses === 1, JSON.stringify(progress));
    await page.keyboard.down('Control'); await page.keyboard.down(codeOf('Ri2')); await page.keyboard.up(codeOf('Ri2')); await page.keyboard.up('Control');
    check('a Ctrl shortcut plays nothing', (await probe('held')).length === 0 && (await run()).reps === 2);
    await shot('imitate');

    // ---- Step 3 and 4: one note per finger, fading hints, played by pointer -------------------------------------
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="four-fingers"]`);
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="fingers-up"]`);
    const ladder = ['Ri2', 'Rm2', 'Rr2', 'Rp2'];
    for (const id of ladder) await tap(id);
    let state = await run();
    check('clicking the diagram plays the pattern (pointer input)', state.reps === 1 && state.hint === 1, JSON.stringify(state));
    check('after a clean pass only the first key is outlined', (await probe('expected')).switches.join() === 'Ri2');
    await tap('Ri2');
    check('later keys are no longer outlined at that level', (await probe('expected')).switches.length === 0);
    await tap('Rr2');
    state = await run();
    check('a slip restarts the pattern with one hint back', state.pos === 0 && state.hint === 0 && /start the pattern again/.test(await feedback()));
    for (let pass = 0; pass < 3; pass++) for (const id of ladder) await press(id);
    state = await waitRun(r => r.stepDone, 'climbing done');
    check('the hints fade to finger names', state.hint === 2 && state.reps === 4, JSON.stringify(state));
    measurements.requests_during_presses = requests.slice(pressesBefore).filter(r => r.path.startsWith('/api')).map(r => r.operation);
    check('no request is made while playing', measurements.requests_during_presses.length === 0, measurements.requests_during_presses);

    // ---- Step 5: by ear ----------------------------------------------------------------------------------------
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="which-finger"]`);
    const byKey = Object.fromEntries(Object.entries(await probe('actions')).filter(([id, a]) => a.type === 'note' && a.hand === 'right').map(([id, a]) => [a.key, id]));
    for (let q = 0; q < 6; q++) {
      await page.click(`${root} [data-ac="ask"]`);
      const asked = await probe('demo');
      check(`question ${q + 1} is played with nothing lit`, asked.running && asked.lit.length === 0 && (await probe('expected')).switches.length === 0);
      await page.waitForFunction(() => !globalThis.miaAcademyProbe.demo().running, null, {timeout: 8000});
      state = await run();
      const answer = state.target[0][0];
      if (q === 1) {
        const wrong = [60, 64, 67].find(k => k !== answer);
        await press(byKey[wrong]);
        check('a wrong answer asks to listen again', /Not that one/.test(await feedback()));
        await page.click(`${root} [data-ac="reveal"]`);
        check('showing the answer outlines it', (await probe('expected')).switches.join() === byKey[answer]);
        await page.waitForFunction(() => !globalThis.miaAcademyProbe.demo().running, null, {timeout: 8000});
      }
      await press(byKey[answer]);
      await waitRun(r => r.question === q + 1 || r.stepDone, `answer ${q + 1}`);
      await page.waitForFunction(() => !globalThis.miaAcademyProbe.demo().running, null, {timeout: 8000});
      await sleep(950);                     // the next question plays itself after a short pause
      if ((await probe('demo')).running) await page.waitForFunction(() => !globalThis.miaAcademyProbe.demo().running, null, {timeout: 8000});
    }
    state = await run();
    check('the by-ear round counts only unrevealed first tries', state.stepDone && state.firstTries === 5, JSON.stringify(state));

    // ---- Step 6: explore, chord, safety --------------------------------------------------------------------------
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="play-freely"]`);
    check('keys outside the step are dimmed', /\bac-quiet\b/.test(await keyClass('Li2')) && !/\bac-quiet\b/.test(await keyClass('Ri2')));
    for (const id of ['Ri2', 'Rm2', 'Rr2']) await page.keyboard.down(codeOf(id));
    check('a held chord is named', (await page.locator(`${root} [data-ac-chord]`).textContent()) === 'C');
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    check('focus loss releases every note', (await probe('held')).length === 0 && (await probe('voices')) === 0);
    for (const id of ['Ri2', 'Rm2', 'Rr2']) await page.keyboard.up(codeOf(id));
    await page.keyboard.down(codeOf('Rr1'));
    await page.keyboard.press('Escape');
    check('Escape leaves musical keys and releases notes', !(await page.evaluate(() => document.body.classList.contains('musical-keys'))) && (await probe('voices')) === 0);
    await page.keyboard.up(codeOf('Rr1'));
    await page.click(`${root} [data-ac="toggle"]`);
    await shot('explore');
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="complete"]`);
    progress = await page.evaluate(() => JSON.parse(localStorage.getItem('mia:academy-progress')));
    check('the completed lesson is recorded', Boolean(progress.lessons['sound-and-keys'].completed) && progress.lessons['sound-and-keys'].steps['which-finger'].firstTries === 5);
    await shot('complete');

    // ---- Leaving mid-demonstration, reload ----------------------------------------------------------------------
    await page.click(`${root} [data-ac="restart"]`);
    await page.waitForSelector(`${root} [data-ac-step="home"]`);
    await page.click(`${root} [data-ac="listen"]`);
    await page.waitForFunction(() => globalThis.miaAcademyProbe.demo().running);
    await page.evaluate(() => { location.hash = '#projects'; });
    await page.waitForFunction(() => !document.querySelector('#academy-panel'));
    check('leaving the Academy stops the demonstration and every note', !(await probe('demo')).running && (await probe('sounding')) === 0
      && !(await page.evaluate(() => document.body.classList.contains('musical-keys'))));
    await page.reload();
    await page.goto(`${appURL}#academy`);
    await page.waitForSelector(`${root} [data-ac-lesson="sound-and-keys"] [data-ac-lesson-state]`);
    check('progress survives a reload', /Completed/.test(await page.locator(`${root} [data-ac-lesson="sound-and-keys"] [data-ac-lesson-state]`).textContent()));
    check('the Keyboard workspace\'s settings are untouched', (await page.evaluate(() => localStorage.getItem('mia:keyboard-settings'))) === keyboardSettings);

    // ---- A synthetic split layout and a layout that cannot play the lesson ---------------------------------------
    await page.click(`${root} [data-ac="restart"][data-value="sound-and-keys"]`);
    await page.waitForSelector(`${root} [data-ac-step="home"]`);
    check('a synthetic layout can replace the LYNX v4 for checks', (await probe('useLayout', splitLayout())) === 'split-fixture');
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="find-home"]`);
    codes = Object.fromEntries(Object.entries(await probe('actions')).map(([id, a]) => [id, a.code]));
    check('on the split layout home is its right index home key', (await probe('expected')).switches.join() === 'R-index-home' && codeOf('R-index-home') === 'KeyJ');
    await press('R-index-home'); await press('R-index-home');
    check('the split layout plays the lesson', (await run()).stepDone);
    const leftOnly = splitLayout();
    leftOnly.keys = leftOnly.keys.filter(k => k.hand !== 'right');
    leftOnly.id = 'left-only-fixture';
    await probe('useLayout', leftOnly);
    await page.waitForSelector(`${root} [data-ac-unreachable]`);
    check('a target the layout cannot play is said, and nothing else is expected', (await probe('expected')).switches.length === 0
      && /cannot be played/.test(await page.locator(`${root} [data-ac-unreachable]`).textContent()));
    await page.click(`${root} [data-ac="skip"]`);
    check('an unreachable step can be skipped', (await run()).index === 2);
    await probe('useLayout', null);
    await page.click(`${root} [data-ac="leave"]`);
    await page.waitForSelector(`${root} [data-ac-lesson]`);
    check('no request left this origin', foreign.length === 0, foreign);
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    const failed = results.filter(r => !r.ok);
    console.log(JSON.stringify({theme, viewport: `${width}x${height}`, passed: results.length - failed.length, failed: failed.length, measurements, results: failed}, null, 2));
  }
}
main().catch(error => { console.error(error.message); process.exit(1); });
