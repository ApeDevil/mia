// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker (issue 134) on a synthetic project: the circle and its Rings, editing by pointer and keyboard, holds and
// rests, the straight, triplet and 3:4 starting points auditioned on the page's audio clock with every stroke measured
// at its sample frame against the Tempo Map, loop alignment, a clean Stop, a percussive Sound Object prepared by its
// checksum, the shared transport, bounded work while playing (no request, bounded scheduling and DOM work), Docs mode,
// and no write to the project. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-beat-maker.cjs
// It creates a project titled "Beats <time>".
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const WRITES = /^(composition_apply|composition_undo|composition_redo|audio_clip_|audio_instrument_|render|time_|section_|tempo_|clip_|pattern_|instrument_|track_|variant|sweep)/;

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  context.on('request', request => {
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    requests.push({path: new URL(request.url()).pathname, operation, at: Date.now()});
  });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const B = '#creative-dock [data-beat-maker]';
  const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
  const settle = (ms = 200) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#creative-dock').screenshot({path: path.join(screenshots, `beats-${width}x${height}-${theme}-${name}.png`)});
  };
  const cells = async ring => (await beats('rhythm')).rings[ring].cells;
  const step = (ring, s) => `${B} .beat-step[data-ring="${ring}"][data-step="${s}"]`;
  const clickStep = async (ring, s, modifiers = []) => {
    await page.locator(`${step(ring, s)} .beat-hit-area`).scrollIntoViewIfNeeded();
    const b = await page.locator(`${step(ring, s)} .beat-hit-area`).boundingBox();
    for (const key of modifiers) await page.keyboard.down(key);
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    for (const key of modifiers) await page.keyboard.up(key);
    await settle(60);
  };

  // Plays the current rhythm with a probe on the Beat Maker's output and returns the measured onsets (in frames of
  // the page clock), the expected onsets from the Tempo Map and the loop origin.
  async function audition(passes = 2) {
    await page.evaluate(async () => {
      const {pageContext} = await import('/page-audio.js');
      await pageContext().audioWorklet.addModule('/overdub-probe-worklet.js');
    });
    await page.click(`${B} [data-beat=play]`);
    await page.evaluate(() => {
      const probe = globalThis.miaDockProbe.beats, ctx = probe.context();
      const node = new AudioWorkletNode(ctx, 'overdub-probe', {numberOfInputs: 2, numberOfOutputs: 0, processorOptions: {threshold: 0.02, quiet: 0.02, limit: 400}});
      probe.output().connect(node);
      globalThis.beatProbe = node;
    });
    const timing = await beats('timing');
    await page.waitForTimeout(Math.ceil((timing.cycle.seconds * passes + 0.25) * 1000));
    return page.evaluate(([passes]) => new Promise(resolve => {
      const probe = globalThis.miaDockProbe.beats, ctx = probe.context(), timing = probe.timing(), origin = probe.origin();
      globalThis.beatProbe.port.onmessage = ({data}) => {
        const expected = [...new Set(timing.events.flatMap(e => Array.from({length: passes}, (_, p) => Math.round((origin + p * timing.cycle.seconds + e.seconds) * ctx.sampleRate))))].sort((a, b) => a - b);
        resolve({onsets: data.onsets[0], expected, rate: data.sampleRate, origin, cycle: timing.cycle, report: probe.player()});
      };
      globalThis.beatProbe.port.postMessage('read');
    }), [passes]);
  }
  async function stop() {
    await page.click(`${B} [data-beat=stop]`);
    await settle(120);
    await page.evaluate(() => { globalThis.beatProbe?.port.postMessage('stop'); globalThis.beatProbe?.disconnect(); });
  }
  const compare = ({onsets, expected, rate, cycle}) => {
    const first = onsets.filter(f => f <= expected[expected.length - 1] + 2);
    const errors = expected.map((frame, i) => (first[i] ?? Infinity) - frame);
    return {count: first.length === expected.length, worst: Math.max(...errors.map(Math.abs)), errors, loop: Math.round(cycle.seconds * rate)};
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => localStorage.removeItem('mia:creative-dock'));
    const stamp = new Date().toISOString().slice(11, 19);
    const project = (await call('create', {title: `Beats ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    const before = await call('composition_inspect', {project_id: project});
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    check('Arrangement offers the Beat Maker beside Keyboard and Microphone', await page.isVisible('[data-action=creative-dock][data-value=beats]'));
    const mark = requests.length;
    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-beat-circle]`);

    // ---- The circle -------------------------------------------------------------------------------------------
    let rhythm = await beats('rhythm');
    check('it opens on one playable Ring of 4 steps (issue 178)', rhythm.rings.length === 1 && rhythm.rings[0].steps === 4 && rhythm.rings[0].cells.join() === 'accent,hit,hit,hit' && rhythm.bars === 1, JSON.stringify(rhythm));
    await page.click(`${B} [data-beat=preset][data-value=straight]`);
    rhythm = await beats('rhythm');
    check('Straight gives Part 1 of 4 inside and Part 2 of 8 outside', rhythm.rings.map(r => r.steps).join() === '4,8', JSON.stringify(rhythm));
    check('the circle draws every step and the four counted beats', await page.locator(`${B} .beat-step`).count() === 12 && await page.locator(`${B} .beat-mark`).count() === 4
      && (await page.locator(`${B} .beat-mark-label`).allTextContents()).join() === '1,2,3,4');
    check('the loop states its tempo, meter and start from the Tempo Map', (await page.textContent(`${B} [data-beat-where]`)).includes('♩ 120 · 4/4 · bar 1.1'));
    check('the dock bar offers no full workspace for the Beat Maker', !(await page.$('#creative-dock [data-dock=expand]')));
    check('steps name their Ring and its sound, position, count and stroke', (await page.getAttribute(step(1, 1), 'aria-label')) === 'Part 2 (Click), step 2 of 8, bar 1 · beat 1 · & of 1: hit'
      && (await page.getAttribute(step(0, 0), 'aria-label')).endsWith('bar 1 · beat 1: accented hit'));
    const geometry = await page.evaluate(sel => [...document.querySelectorAll(sel)].map(n => { const c = n.querySelector('.beat-dot'); return [Number(c.getAttribute('cx')), Number(c.getAttribute('cy'))]; }), `${B} .beat-step[data-ring="1"]`);
    check('steps sit at equal angles, the first at the top', geometry.every(([x, y], i) => Math.abs(Math.atan2(x, -y) - (2 * Math.PI * i / 8 > Math.PI ? 2 * Math.PI * i / 8 - 2 * Math.PI : 2 * Math.PI * i / 8)) < 0.02), JSON.stringify(geometry));
    await shot('straight');

    // ---- Editing ----------------------------------------------------------------------------------------------
    await page.click(`${B} [data-beat=tool][data-value=draw]`);
    await clickStep(1, 1);
    check('clicking a struck step with Hit rests it', (await cells(1))[1] === 'rest' && (await page.getAttribute(step(1, 1), 'aria-pressed')) === 'false');
    await clickStep(1, 1);
    check('clicking it again strikes it', (await cells(1))[1] === 'hit');
    await clickStep(1, 2, ['Shift']);
    check('Shift+click holds the stroke before it', (await cells(1))[2] === 'hold' && await page.locator(`${B} .beat-hold`).count() === 1);
    await clickStep(1, 2, ['Shift']);
    await page.click(`${B} [data-beat=stroke][data-value=accent]`);
    await clickStep(1, 4);
    check('the Accent stroke accents a step', (await cells(1))[4] === 'accent');
    await page.click(`${B} [data-beat=stroke][data-value=hold]`);
    await clickStep(0, 0);
    check('Hold on the first step is refused and said so', (await cells(0))[0] === 'accent' && (await page.textContent(`${B} [data-beat-message]`)).includes('no stroke before it'));
    await page.click(`${B} [data-beat=stroke][data-value=hit]`);
    await page.focus(step(0, 0));
    await page.keyboard.press('ArrowRight');
    check('Right moves along the Ring', await page.evaluate(() => document.activeElement.dataset.step) === '1');
    await page.keyboard.press('Delete');
    check('Delete rests the focused step', (await cells(0))[1] === 'rest' && await page.evaluate(() => document.activeElement.dataset.step) === '1');
    await page.keyboard.press('Enter');
    check('Enter applies the stroke and keeps the focus', (await cells(0))[1] === 'hit' && await page.evaluate(() => document.activeElement.dataset.step) === '1');
    await page.keyboard.press('ArrowUp');
    check('Up moves to the same place on the Part outside', await page.evaluate(() => [document.activeElement.dataset.ring, document.activeElement.dataset.step].join()) === '1,2');
    check('one step per Ring is in the tab order', await page.locator(`${B} .beat-step[tabindex="0"]`).count() === 1);
    await page.click(`${B} [data-beat=steps][data-ring="1"][data-value="1"]`);
    check('More steps changes the division and keeps nothing off its steps', (await beats('rhythm')).rings[1].steps === 9 && (await cells(1)).filter(c => c !== 'rest').length === 1);
    await page.fill(`${B} [name=beat-steps][data-ring="1"]`, '16');
    await page.press(`${B} [name=beat-steps][data-ring="1"]`, 'Enter');
    await settle(60);
    check('typing a step count sets it', (await beats('rhythm')).rings[1].steps === 16);
    await page.click(`${B} [data-beat=add-ring]`);
    check('a Ring can be added (up to four)', (await beats('rhythm')).rings.length === 3);
    await page.click(`${B} [data-beat=remove][data-ring="2"]`);
    check('and removed', (await beats('rhythm')).rings.length === 2);

    // ---- Straight, triplet and 3:4 against the clock -----------------------------------------------------------
    const auditioned = {};
    for (const preset of ['straight', 'triplet', 'polyrhythm']) {
      await page.click(`${B} [data-beat=preset][data-value=${preset}]`);
      const heard = await audition(2);
      await shot(`${preset}-playing`);
      await stop();
      const verdict = compare(heard);
      auditioned[preset] = {...verdict, measured: heard.onsets.length, expected: heard.expected.length, report: heard.report};
      check(`${preset}: every stroke of two passes is heard and nothing else`, verdict.count, JSON.stringify({onsets: heard.onsets.slice(0, 30), expected: heard.expected.slice(0, 30)}));
      check(`${preset}: each stroke starts within 2 frames of its Tempo Map position`, verdict.worst <= 2, JSON.stringify(verdict.errors));
      const half = heard.expected.length / 2;
      check(`${preset}: the second pass is exactly one cycle after the first`, heard.onsets.slice(half, 2 * half).every((f, i) => Math.abs(f - heard.onsets[i] - verdict.loop) <= 1), `${verdict.loop}`);
    }
    check('3:4 sounds the downbeat once, three strokes across it and four beats', auditioned.polyrhythm.expected === 2 * (1 + 2 + 3));
    check('the triplet holds and rests are not struck', auditioned.triplet.expected === 2 * 8);

    // ---- Rests are silent and holds sound through, rendered through the same strokes -----------------------------
    await page.click(`${B} [data-beat=preset][data-value=triplet]`);
    const shuffle = await page.evaluate(async () => {
      const {renderLoop} = await import('/beat-maker-audio.js');
      const timing = globalThis.miaDockProbe.beats.timing(), rate = 48000, third = timing.cycle.seconds / 12;
      const tone = new AudioBuffer({length: rate, sampleRate: rate, numberOfChannels: 1});
      tone.getChannelData(0).forEach((_, i, a) => { a[i] = 0.5 * Math.sin(2 * Math.PI * 300 * i / rate); });
      const muted = {...timing, events: timing.events.filter(e => e.ring === 1)};
      const audio = await renderLoop(muted, {passes: 1, sampleRate: rate, sounds: () => ({buffer: tone, gain: 1}), tail: 0});
      const data = audio.getChannelData(0), peak = (a, b) => { let m = 0; for (let i = Math.round(a * rate); i < Math.round(b * rate); i++) m = Math.max(m, Math.abs(data[i])); return m; };
      return [0, 1, 2].map(s => ({step: s, middle: peak(s * third + third * 0.3, s * third + third * 0.7), end: peak((s + 1) * third - 0.003, (s + 1) * third - 0.0005)}));
    });
    check('a struck step sounds and its hold sounds on (the stroke lasts two thirds of the beat)', shuffle[0].middle > 0.05 && shuffle[1].middle > 0.05, JSON.stringify(shuffle));
    const rests = await page.evaluate(async () => {
      const {renderLoop} = await import('/beat-maker-audio.js');
      const model = await import('/beat-maker-model.js');
      const {timeMap} = await import('/musical-time.js');
      const value = model.rhythm({rings: [model.ring({id: 'q', steps: 4, hits: [0, 2]})]});
      const timing = model.timingOf(value, timeMap({tempo: 120, meter: '4/4', beats: 8}), 0), rate = 48000;
      const tone = new AudioBuffer({length: rate * 2, sampleRate: rate, numberOfChannels: 1});
      tone.getChannelData(0).fill(0.5);
      const audio = await renderLoop(timing, {passes: 2, sampleRate: rate, sounds: () => ({buffer: tone, gain: 1}), tail: 0});
      const data = audio.getChannelData(0), peak = (a, b) => { let m = 0; for (let i = Math.round(a * rate); i < Math.round(b * rate); i++) m = Math.max(m, Math.abs(data[i])); return m; };
      return {struck: [peak(0.01, 0.49), peak(1.01, 1.49)], rests: [peak(0.505, 0.999), peak(1.505, 1.999), peak(2.505, 2.999), peak(3.505, 3.999)]};
    });
    check('a rest is exact silence even after a long sound (its stroke stops at the end of its step)', rests.rests.every(v => v === 0) && rests.struck.every(v => v > 0.1), JSON.stringify(rests));

    // ---- A percussive Sound Object ------------------------------------------------------------------------------
    await page.click(`${B} [data-beat=preset][data-value=straight]`);
    const options = await page.$$eval(`${B} [data-glyph-select=beat-sound][data-ring="0"] [role=option]`, nodes => nodes.map(n => n.dataset.value));
    check('percussive Sound Objects of the Shared library are offered beside the click', options[0] === '' && options.includes('felt-tick') && !options.includes('sub-current'), options.join());
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="0"] .glyph-select-button`);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="0"] [role=option][data-value="felt-tick"]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.sounds().some(s => s.id === 'felt-tick' && s.state !== 'loading'), null, {timeout: 120000});
    const prepared = (await beats('sounds')).find(s => s.id === 'felt-tick');
    check('the chosen Sound Object is prepared once and verified by its checksum', prepared.state === 'ready' && /^[0-9a-f]{64}$/.test(prepared.sha256), JSON.stringify(prepared));
    const withSound = await audition(1);
    await stop();
    check('the Ring plays the Sound Object on its steps', withSound.onsets.length >= 4, JSON.stringify(withSound.onsets));

    // ---- The shared transport and bounded work -----------------------------------------------------------------
    await page.click(`${B} [data-beat=play]`);
    await settle(150);
    check('the loop is the transport’s source', (await page.textContent('#playing')).includes('Beat Maker loop') && await beats('playing'));
    const quiet = requests.length;
    const work = await page.evaluate(() => new Promise(resolve => {
      const svg = document.querySelector('#creative-dock [data-beat-circle]');
      let playhead = 0, other = 0;
      const observer = new MutationObserver(list => { for (const m of list) { if (m.target.matches?.('[data-beat-playhead]')) playhead++; else other++; } });
      observer.observe(svg, {attributes: true, subtree: true, childList: true, characterData: true});
      setTimeout(() => { observer.disconnect(); resolve({playhead, other, report: globalThis.miaDockProbe.beats.player()}); }, 2000);
    }));
    check('while playing nothing reaches the server', requests.slice(quiet).filter(r => r.path.startsWith('/api/operation')).length === 0, JSON.stringify(requests.slice(quiet)));
    check('per frame only the playhead turns; steps and the count change once per step', work.playhead > 20 && work.other <= 2 * (4 + 8) * 2 + 40, JSON.stringify(work));
    check('the scheduler looks ahead a bounded window', work.report.maxWindow <= 12 && work.report.ticks > 40, JSON.stringify(work.report));
    await page.click('#stop');
    await settle(150);
    const stopped = await beats('player');
    check('the transport’s Stop stops the loop cleanly: no timer, nothing pending or sounding', !(await beats('playing')) && !stopped.timer && stopped.pending === 0 && stopped.sounding === 0, JSON.stringify(stopped));
    check('Stop on the transport shows Play in the Beat Maker', await page.isVisible(`${B} [data-beat=play]`));

    // ---- The insertion point is the loop's origin ---------------------------------------------------------------
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(4));
    await settle();
    check('moving the insertion point moves the loop to that bar', (await page.textContent(`${B} [data-beat-where]`)).includes('bar 2.1') && (await beats('timing')).cycle.start === 4);

    // ---- Docs mode ---------------------------------------------------------------------------------------------
    const unchanged = JSON.stringify(await beats('rhythm'));
    await page.click('#docs-toggle');
    await clickStep(1, 3);
    check('Docs mode explains the circle and edits nothing', (await page.textContent('#docs-sheet')).includes('Beat circle') && JSON.stringify(await beats('rhythm')) === unchanged);
    await page.click('#docs-toggle');

    // ---- Leaving -----------------------------------------------------------------------------------------------
    await page.click(`${B} [data-beat=play]`);
    await settle(200);
    await page.click('[data-action=creative-dock][data-value=keyboard]');
    await page.waitForSelector('#creative-dock [data-dock-keyboard]:not([hidden])');
    check('switching tools stops the loop and frees the transport', !(await page.evaluate(() => globalThis.miaPlaybackProbe.context())));
    const after = await call('composition_inspect', {project_id: project});
    check('the project was never written', after.revision === before.revision);
    const used = [...new Set(requests.slice(mark).filter(r => r.path === '/api/operation').map(r => r.operation))];
    check('the Beat Maker only read the library and prepared a sound', !used.some(op => WRITES.test(op)) && used.includes('library') && used.includes('sound'), used.join());
    check('no page errors', !errors.length, errors.join(' | '));
    console.error(JSON.stringify({auditioned: Object.fromEntries(Object.entries(auditioned).map(([k, v]) => [k, {worst: v.worst, measured: v.measured, expected: v.expected, maxWindow: v.report.maxWindow}]))}));
  } finally {
    await browser.close();
  }
}

main().then(() => {
  const failed = results.filter(r => !r.ok);
  console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results}, null, 1));
  process.exit(failed.length ? 1 : 0);
}).catch(error => {
  console.log(JSON.stringify({passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length + 1, error: error.message, results}, null, 1));
  process.exit(1);
});
