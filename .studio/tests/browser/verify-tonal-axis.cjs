// SPDX-License-Identifier: GPL-3.0-or-later
// Tonal Axis (issue 128) browser check on original synthetic material, against a running Mia (no project is read or written):
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-tonal-axis.cjs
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
const sorted = keys => [...keys].sort((a, b) => a - b).join();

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
    await page.locator('#workspace-content').screenshot({path: path.join(screenshots, `tonal-axis-${width}x${height}-${theme}-${name}.png`)});
  };
  let codes = {}, actions = {};
  const refreshCodes = async () => { actions = await probe('actions'); codes = Object.fromEntries(Object.entries(actions).map(([id, a]) => [id, a.code])); };
  const down = async ids => { for (const id of ids) await page.keyboard.down(codes[id]); };
  const up = async ids => { for (const id of ids) await page.keyboard.up(codes[id]); };
  const chord = async ids => { await down(ids); await up(ids); };
  const keysOf = ids => ids.map(id => actions[id].key);
  const axis = () => probe('axis');
  const axisDom = () => page.evaluate(sel => {
    const host = document.querySelector(`${sel} [data-ac-axis]`);
    return {
      notes: [...host.querySelectorAll('[data-ta-note]')].map(n => ({key: Number(n.dataset.taNote), states: n.dataset.taStates.split(' '), label: n.querySelector('.ta-note-label')?.textContent || ''})),
      scale: [...host.querySelectorAll('.ta-position.scale')].map(p => Number(p.dataset.taOffset)),
      names: [...host.querySelectorAll('.ta-position.scale .ta-name')].map(n => n.textContent),
      degrees: [...host.querySelectorAll('.ta-position.scale .ta-degree')].map(n => n.textContent),
      gaps: [...host.querySelectorAll('[data-ta-gap]')].map(g => `${g.textContent}`),
      half: [...host.querySelectorAll('.ta-gap.half')].map(g => g.dataset.taGap),
      intervals: [...host.querySelectorAll('[data-ta-interval]')].map(i => i.dataset.taInterval),
      caption: host.querySelector('[data-ta-caption]').textContent,
      left: Object.fromEntries([...host.querySelectorAll('.ta-position')].map(p => [p.dataset.taOffset, p.getBoundingClientRect().left])),
    };
  }, root);
  const withState = (dom, state) => sorted(dom.notes.filter(n => n.states.includes(state)).map(n => n.key));
  const keyState = cls => page.evaluate(([sel, cls]) => [...document.querySelectorAll(`${sel} [data-ac-surface] .kb-key.${cls}`)].map(n => n.dataset.kbKey), [root, cls]);
  const waitRun = async (test, what, timeout = 8000) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) { last = await run(); if (test(last)) return last; await sleep(50); }
    throw new Error(`${what}: ${JSON.stringify(last)}`);
  };
  const waitDemoEnd = () => page.waitForFunction(() => !globalThis.miaAcademyProbe.demo().running, null, {timeout: 30000});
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

    const placement = await page.evaluate(sel => {
      const axisBox = document.querySelector(`${sel} [data-ac-axis]`).getBoundingClientRect();
      const frame = document.querySelector(`${sel} [data-ac-surface]`), keys = frame.querySelector('[data-kb-diagram]').getBoundingClientRect();
      return {inFrame: frame.contains(document.querySelector(`${sel} [data-ac-axis]`)), axisBottom: axisBox.bottom, keysTop: keys.top, axisLeft: axisBox.left, axisRight: axisBox.right, page: document.documentElement.scrollWidth};
    }, root);
    check('the axis sits directly above the keys in the keyboard frame, inside the page width', placement.inFrame && placement.axisBottom <= placement.keysTop + 1
      && placement.keysTop - placement.axisBottom < 40 && placement.axisRight <= width && placement.page <= width, JSON.stringify(placement));
    let dom = await axisDom();
    check('free play shows C major from C4 to C5 at offsets 0 2 4 5 7 9 11 12', dom.scale.join() === '0,2,4,5,7,9,11,12' && dom.names.join(' ') === 'C4 D E F G A B C5'
      && dom.degrees.join('') === '12345678', JSON.stringify(dom));
    check('C major steps read W W H W W W H with the half steps E–F and B–C', dom.gaps.join(' ') === 'W W H W W W H' && dom.half.join() === '4-5,11-12', JSON.stringify(dom.gaps));
    const unit = (dom.left[12] - dom.left[0]) / 12;
    check('positions are drawn proportional to semitones', Math.abs(dom.left[5] - dom.left[4] - unit) < 1.5 && Math.abs(dom.left[4] - dom.left[2] - 2 * unit) < 1.5, JSON.stringify(dom.left));
    measurements.halfStepPixels = Math.round(unit);
    await shot('free');

    await open('major-and-minor-scales', 'two-step-sizes');
    await page.click(`${root} [data-ac="listen"]`);
    let samples = 0, agreed = 0;
    while ((await probe('demo')).running) {
      const [demo, shown] = await Promise.all([probe('demo'), axisDom()]);
      const lit = sorted(demo.lit.map(id => actions[id].key));
      if (lit) { samples++; if (lit === withState(shown, 'demo')) agreed++; }
      await sleep(60);
    }
    measurements.demoSamples = samples;
    check('during a demonstration the axis marks exactly the keys lit on the keyboard', samples >= 4 && agreed >= samples - 1, `${agreed}/${samples}`);
    check('nothing stays marked after the demonstration', !(await axisDom()).notes.length);

    await probe('goto', 'minor-up');
    await page.waitForSelector(`${root} [data-ac-step="minor-up"]`);
    await refreshCodes();
    dom = await axisDom();
    check('a step in C minor redraws the axis: C D E♭ F G A♭ B♭ C, W H W W H W W', dom.names.join(' ') === 'C4 D E♭ F G A♭ B♭ C5' && dom.gaps.join(' ') === 'W H W W H W W', JSON.stringify(dom));
    check('the expected key is outlined on both views', withState(dom, 'expect') === sorted(keysOf((await probe('expected')).switches)) && (await keyState('ac-expect')).join() === 'Ri2');
    await shot('minor');

    await probe('goto', 'new-home');
    await page.waitForSelector(`${root} [data-ac-step="new-home"]`);
    await refreshCodes();
    dom = await axisDom();
    check('a transposed step draws G major from G4 to G5', dom.names.join(' ') === 'G4 A B C D E F♯ G5' && dom.gaps.join(' ') === 'W W H W W W H', dom.names.join(' '));
    await probe('goto', 'from-memory');
    await page.waitForSelector(`${root} [data-ac-step="from-memory"]`);
    check('a recall step outlines nothing on the axis or the keyboard', !(await axisDom()).notes.length && !(await keyState('ac-expect')).length);
    await refreshCodes();
    await down(['Ri2', 'Rm2']);
    dom = await axisDom();
    check('without answer cues, held notes show but their intervals stay hidden', dom.notes.length === 2 && !dom.intervals.length && /hidden/.test(dom.caption), JSON.stringify(dom));
    await up(['Ri2', 'Rm2']);

    await open('building-chords', 'home-triad');
    dom = await axisDom();
    check('a chord exercise highlights C E G together as degrees 1 3 5', withState(dom, 'expect') === '60,64,67' && /degrees 1 3 5/.test(dom.caption), JSON.stringify(dom));
    check('the chord shows its intervals: a major third, then a minor third', dom.intervals.join() === 'M3,m3' && /C major|· C ·/.test(dom.caption)
      && /major third \(4 half steps\), E–G minor third \(3 half steps\)/.test(dom.caption), dom.caption);
    await shot('chord-expected');
    const outline = await page.evaluate(sel => getComputedStyle(document.querySelector(`${sel} [data-kb-key="Ri2"] rect.ac-mark-expect`)).fill, root);
    check('an outlined key keeps its degree and name visible on the keyboard', outline === 'none', outline);
    const pressesBefore = requests.length;
    await down(['Ri2', 'Rm2']);
    dom = await axisDom();
    check('held keys are marked as played correctly on both views', withState(dom, 'match') === '60,64' && (await keyState('ac-match')).sort().join() === 'Ri2,Rm2', JSON.stringify(dom.notes));
    await down(['Rr2']);
    await up(['Ri2', 'Rm2', 'Rr2']);
    await waitRun(x => x.reps === 1, 'home triad');
    await down(['Rm2', 'Rr2', 'Ri1']);
    dom = await axisDom();
    const marks = await probe('marks');
    check('an incorrect note is a miss on both views', withState(dom, 'miss') === '62' && marks.Ri1 === 'miss', JSON.stringify(dom.notes));
    await up(['Rm2', 'Rr2', 'Ri1']);
    check('no request per key press', requests.length === pressesBefore, requests.slice(pressesBefore).map(q => q.path));

    await probe('goto', 'any-octave');
    await page.waitForSelector(`${root} [data-ac-step="any-octave"]`);
    await page.click(`${root} [data-ac="answer"] >> nth=0`);
    let below = null;
    while ((await probe('demo')).running && !below) { const shown = await axisDom(); below = shown.notes.find(n => n.label.startsWith('↓')) ? shown : null; await sleep(50); }
    await waitDemoEnd();
    check('notes of the left hand are placed by pitch class and marked an octave below', below && below.notes.some(n => n.label === '↓C3'), JSON.stringify(below?.notes));

    await probe('goto', 'find-the-chord');
    await page.waitForSelector(`${root} [data-ac-step="find-the-chord"]`);
    await page.click(`${root} [data-ac="ask"]`);
    let leaked = false;
    while ((await probe('demo')).running) { if ((await axisDom()).notes.length) leaked = true; await sleep(50); }
    check('a question by ear shows nothing on the axis while it plays', !leaked);
    await page.click(`${root} [data-ac="reveal"]`);
    const r = await run();
    await sleep(100);
    dom = await axisDom();
    check('a revealed answer appears on the axis as the expected notes', withState(dom, 'expect') === sorted(r.target[0]), JSON.stringify([dom.notes, r.target]));
    await waitDemoEnd();

    await open('octaves-and-registers', 'two-keys');
    await refreshCodes();
    const both = Object.entries(actions).filter(([, a]) => a.type === 'note' && a.key === 60).map(([id]) => id);
    check('two switches sound C4 with these registers', both.length === 2, both);
    await down(both);
    dom = await axisDom();
    check('two switches with one pitch are one point on the axis', dom.notes.length === 1 && dom.notes[0].key === 60, JSON.stringify(dom.notes));
    await up(both);

    await open('major-and-minor-chords', 'one-finger');
    await down(['Ri2', 'Rm3', 'Rr2']);
    dom = await axisDom();
    check('a lowered note sits on its chromatic position and is spelled E♭', dom.notes.some(n => n.key === 63 && n.label === 'E♭') && dom.intervals.join() === 'm3,M3', JSON.stringify(dom));
    await up(['Ri2', 'Rm3', 'Rr2']);
    await shot('minor-chord');

    const keyCount = await page.locator(`${root} [data-ac-surface] [data-kb-key]`).count();
    const pointerKey = page.locator(`${root} [data-ac-surface] [data-kb-key="Rr2"]`);
    const box = await pointerKey.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    dom = await axisDom();
    check('a pointer press on the keyboard shows on the axis', dom.notes.some(n => n.key === 67), JSON.stringify(dom.notes));
    await page.mouse.up();
    check('the keyboard itself is unchanged: every switch drawn, the held note released', keyCount >= 20 && !(await probe('held')).length, keyCount);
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
