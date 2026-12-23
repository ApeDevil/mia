// SPDX-License-Identifier: GPL-3.0-or-later
// Academy musical combinations (issue 110) browser check on original synthetic material. Covers: the combinations lessons
// listed after the orientation lessons with what each builds on; a step in its own key (the minor scale) mapping the
// surface, its labels and its demonstration to that key and back; lowered notes spelled with flats; a C chord played in
// the left hand under the chord rule, with the rule shown and the reason given; major to minor by one finger with the
// held chord named; the chord on 5 asking for its root at the bottom and then counting; a progression played chord
// after chord with a shared note held over; the same progression demonstrated in G from G4; a recall step with nothing
// outlined; a chord found by ear in another octave; polyphony within the audition's bound during chord demonstrations;
// no request per key press and no request to another origin. Run against a running Mia (no project is read or written):
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-academy-combinations.cjs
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
const COMBINATIONS = ['major-and-minor-scales', 'every-interval', 'building-chords', 'major-and-minor-chords', 'chords-on-every-degree', 'chord-progressions'];

async function main() {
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
    await page.locator('#workspace-content').screenshot({path: path.join(screenshots, `academy-combinations-${width}x${height}-${theme}-${name}.png`)});
  };
  let codes = {};
  const refreshCodes = async () => { codes = Object.fromEntries(Object.entries(await probe('actions')).map(([id, a]) => [id, a.code])); };
  const down = async ids => { for (const id of ids) await page.keyboard.down(codes[id]); };
  const up = async ids => { for (const id of ids) await page.keyboard.up(codes[id]); };
  const chord = async ids => { await down(ids); await up(ids); };
  const label = id => page.locator(`${root} [data-kb-key="${id}"] .kb-code`).textContent();
  const feedback = () => page.locator(`${root} [data-ac-feedback]`).textContent();
  const waitRun = async (test, what, timeout = 8000) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) { last = await run(); if (test(last)) return last; await sleep(50); }
    throw new Error(`${what}: ${JSON.stringify(last)}`);
  };
  const waitDemoEnd = () => page.waitForFunction(() => !globalThis.miaAcademyProbe.demo().running, null, {timeout: 30000});
  // Opens a lesson from its start and jumps to a step through the probe (the steps before it are checked elsewhere).
  const open = async (id, stepId) => {
    if (await page.locator(`${root} [data-ac="leave"]`).count()) await page.click(`${root} [data-ac="leave"]`);
    const again = page.locator(`${root} [data-ac-lesson="${id}"] [data-ac="restart"]`);
    await ((await again.count()) ? again.click() : page.click(`${root} [data-ac-lesson="${id}"] [data-ac="start"]`));
    await page.waitForSelector(`${root} [data-ac-step]`);
    if (stepId) { await probe('goto', stepId); await page.waitForSelector(`${root} [data-ac-step="${stepId}"]`); }
    await refreshCodes();
  };

  try {
    await page.goto(appURL);
    await page.evaluate(() => localStorage.removeItem('mia:academy-progress'));
    await page.evaluate(() => { location.hash = '#academy'; });
    await page.waitForSelector(`${root} [data-ac-lesson="chord-progressions"]`);
    await page.waitForFunction(() => globalThis.miaAcademyProbe.scales() === 'knowledge');
    const listed = await page.locator(`${root} [data-ac-lesson]`).evaluateAll(nodes => nodes.map(n => n.dataset.acLesson));
    const combinations = listed.indexOf(COMBINATIONS[0]);
    check('the combinations lessons follow the first intervals', listed[combinations - 1] === 'first-intervals' && listed.slice(combinations, combinations + COMBINATIONS.length).join() === COMBINATIONS.join(), listed);
    check('every lesson validates', (await probe('lessons')).every(l => !l.error), JSON.stringify(await probe('lessons')));
    check('the scales lesson carries its number on the path', (await page.locator(`${root} [data-ac-lesson="major-and-minor-scales"] .ac-number`).textContent()) === '5.2');
    await shot('overview');

    // ---- A step in its own key: the minor scale --------------------------------------------------------------------
    await open('major-and-minor-scales', 'two-step-sizes');
    check('the lesson plays in C major', (await probe('settings')).scale === 'major' && await label('Rm2') === 'E4');
    await probe('goto', 'minor-ladder');
    await page.waitForSelector(`${root} [data-ac-step="minor-ladder"]`);
    let settings = await probe('settings');
    check('a minor step maps the surface to C minor and says so', settings.scale === 'natural-minor' && settings.root === 0
      && /Natural minor/.test(await page.locator(`${root} [data-ac-key]`).textContent()), JSON.stringify(settings));
    check('the minor third is labelled E♭4 on the middle finger\'s home key', await label('Rm2') === 'E♭4');
    const before = (await probe('stats')).log.length;
    await page.click(`${root} [data-ac="listen"]`);
    await waitDemoEnd();
    const ladder = (await probe('stats')).log.slice(before).map(e => e.key);
    check('the minor ladder sounds C D E♭ F G A♭ B♭ C', ladder.slice(0, 8).join() === '60,62,63,65,67,68,70,72', ladder.join());
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="minor-up"]`);
    await refreshCodes();
    const minorIds = ['Ri2', 'Ri1', 'Rm2', 'Rm1', 'Rr2', 'Rr1', 'Rp2', 'Rp1'];
    for (const id of minorIds) await chord([id]);
    let r = await run();
    check('the minor scale on the same switches counts', r.reps === 1 && r.firstTries === 1, JSON.stringify(r));
    await shot('minor');
    await probe('goto', 'the-third-decides');
    await page.waitForSelector(`${root} [data-ac-step="the-third-decides"]`);
    settings = await probe('settings');
    check('back in C major with the lower row on, the lowered third is spelled E♭4, not D♯4', settings.scale === 'major' && settings.lowerRow === 'flat'
      && await label('Rm3') === 'E♭4' && await label('Rm2') === 'E4');
    await probe('goto', 'new-home');
    await page.waitForSelector(`${root} [data-ac-step="new-home"]`);
    check('a step from another home plays G major from G4', (await probe('settings')).root === 7 && await label('Ri2') === 'G4' && await label('Rp2') === 'F♯5'
      && /from G/.test(await page.locator(`${root} [data-ac-key]`).textContent()));

    // ---- Chords in any position ---------------------------------------------------------------------------------------
    await open('building-chords', 'c-chord-anywhere');
    check('the chord rule is shown with the hint', /Any octave, order or hand/.test(await page.locator(`${root} [data-ac-match="chord"]`).textContent()));
    check('the expected outline is the C chord in the right hand', (await probe('expected')).switches.join() === 'Ri2,Rm2,Rr2');
    const pressesBefore = requests.length;
    await down(['Li2', 'Lm2', 'Lr2']);
    check('the held left-hand chord is named C', (await page.locator(`${root} [data-ac-chord]`).textContent()) === 'C');
    await up(['Li2', 'Lm2', 'Lr2']);
    r = await waitRun(x => x.reps === 1, 'left-hand C chord');
    check('the C chord in the left hand counts, and the learner is told why', r.firstTries === 1 && /another octave or order/.test(await feedback()), await feedback());
    await chord(['Rm2', 'Rr2', 'Rp1']);
    r = await waitRun(x => x.reps === 2, 'inversion');
    check('an inversion with E at the bottom counts', r.firstTries === 2);
    await chord(['Ri2', 'Ri1']);
    r = await run();
    check('a note outside the chord is marked as a slip', r.reps === 2 && /Not that note/.test(await feedback()));
    check('no request per key press', requests.length === pressesBefore, requests.slice(pressesBefore).map(q => q.path));
    await shot('chord-anywhere');

    // ---- Major and minor by one finger ---------------------------------------------------------------------------------
    await open('major-and-minor-chords', 'one-finger');
    check('the major/minor lesson spells the lower key as a flat', await label('Rm3') === 'E♭4');
    for (let rep = 0; rep < 3; rep++) {
      await down(['Ri2', 'Rr2', 'Rm2']);
      if (!rep) check('C major is named while held', (await page.locator(`${root} [data-ac-chord]`).textContent()) === 'C');
      await up(['Rm2']); await down(['Rm3']);
      if (!rep) check('moving only the middle finger makes C minor', (await page.locator(`${root} [data-ac-chord]`).textContent()) === 'Cm'
        && (await page.locator(`${root} [data-ac-held]`).textContent()).includes('E♭4'));
      await up(['Rm3']); await down(['Rm2']);
      await up(['Ri2', 'Rr2', 'Rm2']);
    }
    r = await waitRun(x => x.stepDone, 'major-minor-major');
    check('major, minor, major with one finger completes the step, the hints faded to none', r.reps === 3 && r.firstTries === 3 && r.hint === 3, JSON.stringify(r));

    // ---- Root position across both hands ---------------------------------------------------------------------------------
    await open('chords-on-every-degree', 'five-root-position');
    check('the root-position rule is shown', /root as the lowest note/.test(await page.locator(`${root} [data-ac-match="root-position"]`).textContent()));
    check('the chord on 5 is outlined across both hands', (await probe('expected')).switches.join() === 'Lr2,Lp2,Ri1');
    await down(['Lp2', 'Ri1', 'Rr2']);
    r = await run();
    const fb = await feedback();
    check('G B D with B lowest asks for the root at the bottom, without a slip', r.reps === 0 && /root goes at the bottom/.test(fb) && !Object.values(await probe('marks')).includes('miss'), fb);
    await down(['Lr2']);
    await up(['Lp2', 'Ri1', 'Rr2', 'Lr2']);
    r = await waitRun(x => x.reps === 1, 'root position');
    check('adding G3 below completes the chord in root position', r.firstTries === 1);
    await shot('root-position');

    // ---- A progression, and the same in G ---------------------------------------------------------------------------------
    await open('chord-progressions', 'away-and-home');
    await page.click(`${root} [data-ac="listen"]`);
    let peak = 0;
    while ((await probe('demo')).running) { peak = Math.max(peak, await probe('voices')); await sleep(40); }
    measurements.progressionPeakVoices = peak;
    check('a chord demonstration stays within the audition\'s sixteen voices', peak >= 3 && peak <= 16, peak);
    await page.click(`${root} [data-ac="continue"]`);
    await page.waitForSelector(`${root} [data-ac-step="one-four-five"]`);
    await refreshCodes();
    // I (C E G), IV with C held over (C F A), V (D G B), I.
    await down(['Ri2', 'Rm2', 'Rr2']); await up(['Rm2', 'Rr2']);
    check('the first chord moves the progression on', (await run()).pos === 1);
    await down(['Rm1', 'Rr1']); await up(['Ri2', 'Rm1', 'Rr1']);
    check('C held over completes the chord on 4', (await run()).pos === 2);
    await chord(['Ri1', 'Rr2', 'Rp2']);
    await chord(['Ri2', 'Rm2', 'Rr2']);
    r = await waitRun(x => x.reps === 1, 'I IV V I');
    check('I IV V I completes a rep', r.firstTries === 1 && r.pos === 0);
    await probe('goto', 'new-key');
    await page.waitForSelector(`${root} [data-ac-step="new-key"]`);
    const gBefore = (await probe('stats')).log.length;
    await page.click(`${root} [data-ac="listen"]`);
    await waitDemoEnd();
    const g = (await probe('stats')).log.slice(gBefore).map(e => e.key);
    check('the progression in G is demonstrated from G4 with the same shapes', g.slice(0, 3).sort((a, b) => a - b).join() === '67,71,74' && (await probe('demo')).log[0].switches.join() === 'Ri2,Rm2,Rr2', g.join());
    await probe('goto', 'from-memory');
    await page.waitForSelector(`${root} [data-ac-step="from-memory"]`);
    r = await run();
    check('a recall step outlines nothing and says so', r.hint === 3 && (await probe('expected')).switches.length === 0 && /from memory/.test(await page.locator(`${root} [data-ac-hint]`).textContent()));
    await shot('recall');
    await probe('goto', 'which-chord');
    await page.waitForSelector(`${root} [data-ac-step="which-chord"]`);
    await page.click(`${root} [data-ac="ask"]`);
    await waitDemoEnd();
    r = await run();
    const ctx = (await probe('demo')).log;
    check('the question plays home G4 first, with nothing lit', ctx[0].keys[0] === 67 && ctx.every(e => e.lit.length === 0));
    // Answer an octave lower, in the left hand: the chord rule accepts it.
    const actions = await probe('actions');
    const lower = r.target[0].map(k => Object.entries(actions).find(([id, a]) => a.type === 'note' && a.key === k - 12 && id.startsWith('L'))?.[0]);
    check('the chord exists an octave lower in the left hand', lower.every(Boolean), JSON.stringify(r.target));
    await chord(lower);
    r = await waitRun(x => x.question === 1, 'chord found by ear');
    check('a chord found by ear an octave lower counts as a first try', r.firstTries === 1);
    await page.click(`${root} [data-ac="leave"]`);
    settings = await probe('settings');
    check('leaving the lesson returns the surface to its free key', settings.root === 0 && settings.scale === 'major' && settings.lowerRow === 'off');
    check('no request left this origin', foreign.length === 0, foreign);
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    const failed = results.filter(r => !r.ok);
    console.log(JSON.stringify({theme, viewport: `${width}x${height}`, passed: results.length - failed.length, failed: failed.length, measurements, results: failed}, null, 2));
  }
}
main().catch(error => { console.error(error.message); process.exit(1); });
