// SPDX-License-Identifier: GPL-3.0-or-later
// Marking and looping on the live song transport: a synthetic one-bar project at 96 BPM in 4/4 grows to two
// percussion Rings × 8 placements. While it plays, M marks bar 5 on the Snap grid; the mark stays across tool switches
// and a reload, moves by its flag and keys, and the dock's drafts start there. Selection takes bars 5–8 from the mark,
// L loops it, and a probe on the song's output counts every stroke of three repetitions against the Tempo Map: no
// drift, no duplicate. The same holds with a tempo change inside the loop. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1366x900 node verify-song-loop.cjs
// It creates projects titled "Loop <time>".
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1366x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [], measured = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 500)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const BEAT = 60 / 96;
const RINGS = [[0, 1, 2, 3], [.5, 1.5, 2.5, 3.5]];

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => { try { localStorage.setItem('mia:theme', JSON.stringify(value)); } catch {} }, theme);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of 503/.test(message.text())) errors.push(message.text()); });
  page.on('response', response => { if (response.status() === 503 && !response.url().endsWith('/api/events')) errors.push(`503 ${response.url()}`); });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const report = () => page.evaluate(() => globalThis.miaSongProbe.report());
  const places = () => page.evaluate(() => globalThis.miaPlacesProbe.of());
  const text = async selector => (await page.textContent(selector)).trim();
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `song-loop-${width}x${height}-${theme}-${name}.png`)});
  };
  const blur = () => page.evaluate(() => document.activeElement?.blur());
  const studio = async project => {
    await page.goto('about:blank');
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#song-transport');
    await page.waitForFunction(() => globalThis.miaSongProbe.report().state === 'ready', null, {timeout: 60000});
  };
  const probe = () => page.evaluate(async () => {
    const ctx = globalThis.miaSongProbe.context();
    await ctx.audioWorklet.addModule('/overdub-probe-worklet.js');
    globalThis.songProbe?.disconnect();
    const node = new AudioWorkletNode(ctx, 'overdub-probe', {numberOfInputs: 2, numberOfOutputs: 0, processorOptions: {threshold: 0.01, quiet: 0.05, limit: 400}});
    globalThis.miaSongProbe.signal().connect(node);
    globalThis.songProbe = node;
  });
  const onsets = () => page.evaluate(() => new Promise(resolve => {
    globalThis.songProbe.port.onmessage = ({data}) => resolve({frames: data.onsets[0], rate: data.sampleRate});
    globalThis.songProbe.port.postMessage('read');
  }));
  // Builds the eight-bar song of two Rings, optionally with a tempo point.
  const build = async (title, tempo = null) => {
    const project = (await call('create', {title, kind: 'composition', schema_version: 2, tempo: 96})).project;
    let revision = (await call('composition_inspect', {project_id: project})).revision;
    const instruments = [];
    for (const sound of ['graph-low-punch', 'graph-brass-pin']) {
      const made = await call('graph_instrument_create', {project_id: project, revision, sound_id: sound, sample_pitch: {mode: 'native'}});
      revision = made.revision;
      instruments.push(made.changed.id);
    }
    const steps = [{action: 'section_append', args: {name: 'Beat', duration: 28}}];
    instruments.forEach((id, i) => {
      steps.push({action: 'instrument_track_create', args: {instrument_id: id, changes: {name: `Ring ${i + 1}`}}});
      const track = steps.length - 1;
      steps.push({action: 'pattern_create', args: {name: `Beat · Ring ${i + 1}`, duration: 4, events: RINGS[i].map(beat => ({kind: 'trigger', beat, duration: .25, key: 36, velocity: 100}))}});
      const pattern = steps.length - 1;
      for (let k = 0; k < 8; k++) steps.push({action: 'clip_place', args: {pattern: {$ref: [pattern, 'id']}, pattern_revision: 1, track: {$ref: [track, 'id']}, start: 4 * k}});
    });
    revision = (await call('composition_apply', {project_id: project, revision, steps})).revision;
    if (tempo) await call('tempo_point_set', {project_id: project, revision, beat: tempo.beat, bpm: tempo.bpm});
    return project;
  };
  // The strokes the probe heard against their expected times: missing, extra and the largest timing error.
  const compare = (heard, expected, rate) => {
    const errors = [];
    let missing = 0;
    for (const time of expected) {
      const frame = Math.round(time * rate);
      const nearest = heard.reduce((best, f) => Math.abs(f - frame) < Math.abs(best - frame) ? f : best, Infinity);
      if (Math.abs(nearest - frame) > rate * .02) missing++; else errors.push(Math.abs(nearest - frame) / rate * 1000);
    }
    return {missing, extra: heard.length - (expected.length - missing), maxErrorMs: errors.length ? Math.max(...errors) : null};
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:song-places'); localStorage.setItem('mia:snap', JSON.stringify('bar')); });
    const stamp = new Date().toISOString().slice(11, 19);
    const project = await build(`Loop ${stamp}`);
    await studio(project);
    check('the song transport offers Mark, Song, Selection and Loop, labelled with their keys',
      await page.isVisible('#song-mark') && await page.isVisible('#song-mode-song') && await page.isVisible('#song-mode-selection') && await page.isVisible('#song-loop')
      && await page.getAttribute('#song-mark', 'aria-keyshortcuts') === 'M Shift+M' && await page.getAttribute('#song-loop', 'aria-keyshortcuts') === 'L'
      && await text('#song-mark-go') === 'No mark' && await page.isDisabled('#song-mark-go') && await text('#song-range-text') === 'No selection');
    check('Song is what Play covers to begin with, Loop is off', await page.getAttribute('#song-mode-song', 'aria-pressed') === 'true'
      && await page.getAttribute('#song-loop', 'aria-pressed') === 'false' && !(await page.$('#song-mark-flag')));
    check('Snap is at a bar', await page.$eval('#compose-snap', node => node.value) === 'bar');

    // ---- Mark bar 5 while listening --------------------------------------------------------------------------------
    await page.click('#song-play');
    await page.waitForFunction(() => globalThis.miaSongProbe.report().playing && globalThis.miaPlaybackProbe.time() > 9.55, null, {timeout: 20000});
    await blur();
    await page.keyboard.press('m');
    const heardAt = await page.evaluate(() => globalThis.miaPlaybackProbe.time());
    await settle(150);
    const marked = await places();
    check('M while listening late in bar 4 marks bar 5 on the Snap grid and keeps playing', marked.mark === 16 && (await report()).playing
      && await text('#song-mark-go') === 'Mark 5.1', JSON.stringify({marked, heardAt}));
    check('the mark shows as a flag on the ruler and a line down the timeline', await page.isVisible('#song-mark-flag') && await page.isVisible('#insertion-marker')
      && await page.getAttribute('#song-mark-flag', 'aria-valuetext') === 'bar 5.1');
    const flagX = await page.$eval('#song-mark-flag', node => node.getBoundingClientRect().left), ruler = await page.$eval('#arrangement-ruler', node => {
      const box = node.getBoundingClientRect(); return {left: box.left, width: box.width};
    });
    check('the flag stands at bar 5 on the ruler', Math.abs(flagX - (ruler.left + ruler.width * 16 / 32)) < 3, JSON.stringify({flagX, ruler}));
    await shot('marked');
    await page.click('#song-stop');
    await settle(200);

    // ---- The mark stays across tools and a reload; the dock starts there ------------------------------------------------
    await blur();
    for (const keys of ['Alt+B', 'Alt+K', 'Alt+V']) {
      await page.keyboard.press(keys);
      await page.waitForFunction(() => globalThis.miaDockProbe.state().open, null, {timeout: 20000});
      await settle(300);
      check(`with ${keys} the tool’s insertion point is bar 5`, (await page.evaluate(() => globalThis.miaDockProbe.state().anchor)) === 16
        && (await places()).mark === 16 && await page.isVisible('#song-mark-flag'));
    }
    await page.click('#creative-dock [data-dock=close]');
    await settle(300);
    check('closing the dock leaves bar 5 marked', (await places()).mark === 16 && await page.isVisible('#song-mark-flag'));
    await studio(project);
    check('after a reload bar 5 is still marked', (await places()).mark === 16 && await text('#song-mark-go') === 'Mark 5.1' && await page.isVisible('#song-mark-flag'));

    // ---- Adjust the mark --------------------------------------------------------------------------------------------
    await page.focus('#song-mark-flag');
    await page.keyboard.press('ArrowRight');
    await settle(100);
    check('the arrow key moves the mark one Snap step: a bar', (await places()).mark === 20);
    await page.keyboard.press('ArrowLeft');
    await settle(100);
    const box = await page.$eval('#song-mark-flag', node => { const b = node.getBoundingClientRect(); return {x: b.left + b.width / 2, y: b.top + b.height / 2}; });
    await page.mouse.move(box.x, box.y);
    await page.mouse.down();
    await page.mouse.move(box.x + ruler.width * 4.6 / 32, box.y, {steps: 6});
    await page.mouse.up();
    await settle(150);
    check('dragging the flag moves the mark on the Snap grid', (await places()).mark === 20 && !(await report()).playing, JSON.stringify(await places()));
    await page.focus('#song-mark-flag');
    await page.keyboard.press('ArrowLeft');
    await settle(100);
    await page.click('#song-mark-go');
    await settle(200);
    check('Mark with its bar moves the playhead to bar 5', Math.abs(await page.evaluate(() => globalThis.miaPlaybackProbe.time()) - 16 * BEAT) < .01 && await text('#song-position') === '5.1');

    // ---- Selection and Loop: bars 5–8 repeat ----------------------------------------------------------------------------
    await page.click('#song-stop');
    await settle(150);
    await page.click('#song-mode-selection');
    await settle(200);
    let state = await places();
    check('Selection takes the four bars from the mark: bars 5–8, and the playhead moves there', state.mode === 'selection' && state.range.start === 16 && state.range.end === 32
      && await text('#song-range-text') === 'bars 5–8' && await page.getAttribute('#song-mode-selection', 'aria-pressed') === 'true'
      && Math.abs(await page.evaluate(() => globalThis.miaPlaybackProbe.time()) - 10) < .01, JSON.stringify(state));
    check('the selection shows as a band with two edges on the ruler', await page.isVisible('#song-range-band') && (await page.$$('.song-range-edge')).length === 2);
    await blur();
    await page.keyboard.press('l');
    await settle(150);
    check('L turns Loop on', (await places()).loop && await page.getAttribute('#song-loop', 'aria-pressed') === 'true');
    await probe();
    await page.click('#song-play');
    await page.waitForFunction(() => (globalThis.miaSongProbe.report().leg ?? 0) >= 3, null, {timeout: 60000});
    const looped = await report(), heard = await onsets();
    const loopFrom = looped.plan.from, length = looped.plan.to - looped.plan.from;
    const expected = [];
    for (let leg = 0; leg < 3; leg++) for (let bar = 0; bar < 4; bar++) for (const beat of RINGS.flat()) expected.push(looped.begun + leg * length + (bar * 4 + beat) * BEAT);
    const window = heard.frames.filter(frame => frame < Math.round((looped.begun + 3 * length - .02) * heard.rate));
    const fit = compare(window, expected.sort((a, b) => a - b), heard.rate);
    measured.loop = {...fit, strokes: window.length, legs: 3, from: loopFrom, length};
    check('three repetitions of bars 5–8 sound 96 strokes, each within 3 ms of its Tempo Map time: no drift, no duplicate', window.length === 96 && fit.missing === 0
      && fit.maxErrorMs <= 3 && Math.abs(loopFrom - 10) < 1e-9 && Math.abs(length - 10) < 1e-9, JSON.stringify(measured.loop));
    const log = await page.evaluate(() => globalThis.miaSongProbe.log());
    const perLeg = [0, 1, 2].map(leg => log.filter(entry => entry.leg === leg));
    check('the schedule holds each of the 32 Events of bars 5–8 once per repetition', perLeg.every(items => items.length === 32 && new Set(items.map(e => e.id)).size === 32)
      && log.every(entry => entry.at >= 10 - 1e-9 && entry.at < 20 - 1e-9));
    check('while looping the position stays inside bars 5–8', Number((await text('#song-position')).split('.')[0]) >= 5);
    await shot('looping');

    // ---- An edit while looping ------------------------------------------------------------------------------------------
    const placed = (await call('composition_inspect', {project_id: project})).project;
    const removed = placed.clips.find(c => c.track === placed.tracks[1].id && c.start === 24);
    await page.click(`.music-block[data-command=clip][data-value="${removed.id}"]`);
    await page.keyboard.press('Delete');
    await page.waitForFunction(old => globalThis.miaSongProbe.report().revision !== old, looped.revision, {timeout: 30000});
    const edited = await report();
    await page.waitForFunction(at => globalThis.miaSongProbe.context().currentTime > at + 10.2, edited.lastUpdate.at, {timeout: 30000});
    const after = (await page.evaluate(() => globalThis.miaSongProbe.log())).filter(entry => entry.revision === edited.revision);
    check('an edit while looping keeps looping from the same place; the removed Clip no longer sounds in the loop', edited.playing && edited.plan.loop
      && after.length > 0 && !after.some(entry => entry.id.startsWith(`${removed.id}:`)), JSON.stringify({playing: edited.playing, n: after.length}));
    await blur();
    await page.keyboard.press('l');
    await settle(150);
    check('L again turns Loop off; Play then ends at the end of the selection', !(await places()).loop && !(await report()).plan.loop);
    await page.waitForFunction(() => !globalThis.miaSongProbe.report().playing, null, {timeout: 20000});
    check('the selection ends and returns to its start', Math.abs((await report()).position - 10) < 1e-6);

    // ---- Shift-drag a selection; Song plays the whole song again ---------------------------------------------------
    const rulerBox = await page.$eval('#arrangement-ruler', node => { const b = node.getBoundingClientRect(); return {left: b.left, width: b.width, y: b.top + b.height / 2}; });
    await page.keyboard.down('Shift');
    await page.mouse.move(rulerBox.left + rulerBox.width * 8.2 / 32, rulerBox.y);
    await page.mouse.down();
    await page.mouse.move(rulerBox.left + rulerBox.width * 15.8 / 32, rulerBox.y, {steps: 8});
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await settle(150);
    state = await places();
    check('Shift-drag on the ruler selects bars 3–4 on the Snap grid', state.range.start === 8 && state.range.end === 16 && await text('#song-range-text') === 'bars 3–4', JSON.stringify(state));
    await page.focus('.song-range-edge[data-range-edge=end]');
    await page.keyboard.press('ArrowRight');
    await settle(100);
    check('an edge moves by a Snap step with the arrow keys', (await places()).range.end === 20);
    await page.click('#song-range-menu summary');
    await page.fill('[name=song-range-from]', '5');
    await page.fill('[name=song-range-to]', '8');
    await page.press('[name=song-range-to]', 'Enter');
    await settle(150);
    state = await places();
    check('typing bars 5 to 8 selects them', state.range.start === 16 && state.range.end === 32 && state.mode === 'selection', JSON.stringify(state));
    await page.click('#song-range-menu summary');
    await page.click('#song-mode-song');
    await settle(150);
    check('Song covers the whole song again; the selection stays', (await places()).mode === 'song' && (await report()).range.mode === 'song' && (await places()).range.start === 16);

    // ---- Enter marks while playing, with Snap off: the nearest beat ---------------------------------------------------
    await page.selectOption('#compose-snap', '0');
    await page.click('#song-start');
    await page.click('#song-play');
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.time() > 3.2, null, {timeout: 20000});
    await blur();
    await page.keyboard.press('Enter');
    await settle(120);
    const entered = (await places()).mark;
    check('Enter while playing marks the nearest beat with Snap off', Number.isInteger(entered) && entered >= 5 && entered <= 7 && (await report()).playing, entered);
    await page.focus('#song-play');
    await page.keyboard.press('Enter');
    await settle(200);
    check('Enter on a control presses it and marks nothing', !(await report()).playing && (await places()).mark === entered);
    await page.selectOption('#compose-snap', 'bar');

    // ---- A tempo change inside the loop --------------------------------------------------------------------------------
    const tempo = await build(`Loop tempo ${stamp}`, {beat: 24, bpm: 120});
    await studio(tempo);
    await page.click('#song-range-menu summary');
    await page.fill('[name=song-range-from]', '5');
    await page.fill('[name=song-range-to]', '8');
    await page.press('[name=song-range-to]', 'Enter');
    await page.click('#song-range-menu summary');
    await blur();
    await page.keyboard.press('l');
    await settle(150);
    await probe();
    await page.click('#song-play');
    await page.waitForFunction(() => (globalThis.miaSongProbe.report().leg ?? 0) >= 3, null, {timeout: 60000});
    const tr = await report(), theard = await onsets();
    const tlen = tr.plan.to - tr.plan.from, slow = BEAT, fast = 60 / 120;
    const at = beat => beat < 8 ? beat * slow : 8 * slow + (beat - 8) * fast;
    const texpected = [];
    for (let leg = 0; leg < 3; leg++) for (let bar = 0; bar < 4; bar++) for (const beat of RINGS.flat()) texpected.push(tr.begun + leg * tlen + at(bar * 4 + beat));
    const twindow = theard.frames.filter(frame => frame < Math.round((tr.begun + 3 * tlen - .02) * theard.rate));
    const tfit = compare(twindow, texpected.sort((a, b) => a - b), theard.rate);
    measured.tempoLoop = {...tfit, strokes: twindow.length, length: tlen};
    check('with 120 BPM from bar 7 the loop lasts 9 s and three repetitions sound 96 strokes within 3 ms: no drift', Math.abs(tlen - 9) < 1e-9
      && twindow.length === 96 && tfit.missing === 0 && tfit.maxErrorMs <= 3, JSON.stringify(measured.tempoLoop));
    await page.click('#song-stop');

    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, viewport: `${width}x${height}`, theme, checks: results.length, project, measured}, null, 1));
  } catch (error) {
    await shot('failure').catch(() => {});
    console.log(JSON.stringify({ok: false, viewport: `${width}x${height}`, theme, error: error.message, results, errors, measured}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
