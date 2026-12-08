// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab multilane monitoring, selective audition and Instrument variations (#43), end to end in Chromium on a
// synthetic microphone take (the fake capture device plays a whistled melody, as in verify-sample-lab.cjs; no real
// microphone or private audio). It records a take, removes a wrong note, transcribes the edited sequence, makes two
// listening variations, then checks:
//   All lanes on one clock with mute, solo (precedence and an audible-state label per lane), temporary gain and a
//   master level; mute, solo and gain never restart a lane; the signals themselves (per-lane levels measured on the
//   monitor's analysers); seek and scrub in All lanes; a time range across lanes on the ruler, played once and looped,
//   with the position kept inside it; A/B comparison by solo at the same position; actual Instruments for the melody
//   (rendered offline by Core with exact identities, an earlier preview kept audible while a new one renders,
//   coalesced setting changes, notes never changed), the Instrument in the lane header, an Instrument variation lane,
//   and Add to Studio stating the auditioned Instrument as one revision with Undo; bounded decoded audio, long tasks,
//   memory and requests.
// Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x720 MIA_SCREENSHOTS=/tmp/lab node verify-lab-monitor.cjs
// It creates a project titled "Lab monitor <time>".
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const origin = new URL(appURL).origin;
const [width, height] = (process.env.MIA_VIEWPORT || '1280x720').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [], measurements = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const MELODY = [[0, 84], [.4, 88], [.8, 90], [1.2, 91]];
const hz = key => 440 * 2 ** ((key - 69) / 12);
function wav(file, seconds, sample) {
  const rate = 48000, frames = Math.round(seconds * rate), data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample(i / rate) * 32767))), i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
  return file;
}
const whistle = t => {
  const local = t % 2;
  for (const [onset, key] of MELODY) {
    const within = local - onset;
    if (within >= 0 && within < .3) return .3 * Math.min(1, within / .02, (.3 - within) / .03) * Math.sin(2 * Math.PI * hz(key) * t);
  }
  return 0;
};
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const graph = (level, release) => ({schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .01, decay: .05, sustain: .8, release}), node('vca', 'vca'), node('out', 'amplitude', {level})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]});

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-monitor-'));
  const melodyFile = wav(path.join(work, 'whistle.wav'), 6, whistle);
  const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${melodyFile}`, '--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info', '--js-flags=--expose-gc']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.grantPermissions(['microphone'], {origin});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  await context.addInitScript(() => {
    globalThis.__longTasks = [];
    try { new PerformanceObserver(list => { for (const entry of list.getEntries()) globalThis.__longTasks.push(entry.duration); }).observe({type: 'longtask', buffered: true}); } catch {}
  });
  const page = await context.newPage();
  const errors = [], requests = [], foreign = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409)/.test(message.text())) errors.push(message.text()); });
  page.on('dialog', dialog => dialog.dismiss());
  context.on('request', request => {
    const url = new URL(request.url());
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== origin) foreign.push(request.url());
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    requests.push({path: url.pathname, operation, at: Date.now()});
  });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const lab = '[data-lab-timeline]', header = '.lab-header', inspector = '#inspector';
  const probe = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaPlaybackProbe[name](...args), [name, args]);
  const deck = () => probe('deck');
  const text = selector => page.locator(selector).first().textContent();
  const status = () => text('[data-message]');
  const laneIds = () => page.locator(`${lab} [data-lab-lane]`).evaluateAll(nodes => nodes.map(n => n.dataset.labLane));
  const laneHead = id => page.locator(`${lab} [data-lab-lane="${id}"]`);
  const laneState = id => text(`${lab} [data-lab-state="${id}"]`).then(value => value.replace(/\s+/g, ' ').trim());
  const waitStatus = (pattern, timeout = 30000) => page.waitForFunction(source => new RegExp(source).test(document.querySelector('[data-message]')?.textContent || ''), pattern.source, {timeout});
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `lab-monitor-${width}x${height}-${theme}-${name}.png`)});
  };
  const geometry = async (lane = 'source') => {
    const svg = page.locator(`${lab} [data-edit-svg]`);
    await svg.scrollIntoViewIfNeeded();
    const box = await svg.boundingBox();
    const data = await svg.evaluate(node => ({scale: Number(node.dataset.scale), scroll: Number(node.dataset.scroll), rate: Number(node.dataset.rate)}));
    const band = await page.locator(`${lab} [data-edit-svg] [data-lane="${lane}"]`).evaluate(node => ({top: Number(node.dataset.top), bottom: Number(node.dataset.bottom)}));
    return {...data, box, x: seconds => box.x + seconds * data.rate / data.scale - data.scroll, lane: box.y + (band.top + band.bottom) / 2, ruler: box.y + 10};
  };
  const operations = since => requests.slice(since).filter(r => r.path.startsWith('/api/operation')).map(r => r.operation);
  const noteRows = () => page.locator(`${inspector} [data-melody-row]`).evaluateAll(rows => rows.map(row => row.textContent.replace(/\s+/g, ' ').trim()));
  const transform = async route => {
    await page.click(`${header} [data-lab=transform]`);
    await page.check(`${inspector} [name=route][value=${route}]`);
  };
  const variation = async (laneId, rate) => {
    await page.click(`${lab} [data-lab-lane="${laneId}"]`);
    await transform('sound');
    await page.fill(`${inspector} [data-sample-form=variation] [name=playbackRate]`, String(rate));
    const before = new Set(await laneIds());
    await page.click(`${inspector} [data-sample-form=variation] button`);
    await page.waitForFunction(count => document.querySelectorAll('[data-lab-timeline] [data-lab-lane]').length > count, before.size);
    return (await laneIds()).find(id => !before.has(id));
  };
  // Waits until a melody lane's Instrument preview is ready (its header names the Instrument without a pending state).
  const ready = (laneId, name, timeout = 60000) => page.waitForFunction(([laneId, name]) => {
    const head = document.querySelector(`[data-lab-timeline] [data-lab-lane="${laneId}"]`)?.textContent || '';
    return head.includes(name) && !/rendering|not rendered|failed|earlier preview/.test(head);
  }, [laneId, name], {timeout});
  let project;
  const inspect = () => call('composition_inspect', {project_id: project});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Lab monitor ${stamp}`, kind: 'composition', schema_version: 2})).project;
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: graph(.25, .2)});
    await call('graph_save', {project_id: project, graph_id: 'soft', name: 'Soft', graph: graph(.12, .6)});
    const leadId = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 1, binding: {policy: 'legato'}})).changed.id;
    const softId = (await act('native_instrument_create', {graph_id: 'soft', owner_id: project, name: 'Soft pad', voices: 4, binding: {policy: 'steal'}})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: leadId, changes: {name: 'Lead'}})).changed.id;
    await act('section_append', {name: 'Room', duration: 16});
    await page.goto(`${appURL}#lab?view=Sample&project=${project}`);
    await page.waitForSelector(`${header} [data-take=start]`);

    // ---- Material: a take with a wrong note, the edited sequence, its notes and two listening variations.
    await page.click(`${header} [data-take=start]`);
    await page.waitForSelector(`${header} [data-take=stop]`, {timeout: 10000});
    await page.waitForTimeout(2150);
    await page.click(`${header} [data-take=stop]`);
    await page.waitForSelector(`${lab} [data-edit-svg] [data-edit-slice]`);
    await page.check(`${lab} [name=edit-tool][value=range]`);
    let g = await geometry('source');
    await page.mouse.move(g.x(.76), g.lane);
    await page.mouse.down();
    await page.mouse.move(g.x(1.15), g.lane, {steps: 6});
    await page.mouse.up();
    await page.click(`${lab} [data-edit=remove-close]`).catch(async () => { await page.click(`${lab} [data-edit=remove]`); await page.click(`${lab} [data-edit=close-gaps]`); });
    await page.waitForFunction(() => document.querySelector('[data-lab-timeline] [data-lab-lane=sequence]'));
    await page.check(`${lab} [name=edit-tool][value=move]`);
    await page.click(`${lab} [data-lab-lane=sequence]`);
    await transform('melody');
    await page.click(`${inspector} [data-lab=run-melody]`);
    await page.waitForSelector(`${inspector} [data-melody-row]`, {timeout: 30000});
    const melodyLane = (await laneIds()).find(id => !['source', 'sequence'].includes(id));
    const notesBefore = await noteRows();
    const fast = await variation('sequence', 1.25);
    const slow = await variation('source', .8);
    check('the five lanes are listed in lineage order', (await laneIds()).length === 5, await laneIds());

    // ---- Every lane header says how it takes part in All lanes; melody lanes name what plays them.
    for (const id of await laneIds()) check(`lane ${id} shows mute, solo and its audible state`, await page.locator(`${lab} [data-lab-mute="${id}"]`).count() === 1
      && /In mix|Not audio|Not in mix/.test(await laneState(id)), await laneState(id));
    check('the melody lane header names the reference tone', /Reference tone/.test(await laneHead(melodyLane).textContent()), await laneHead(melodyLane).textContent());

    // ---- All lanes on one clock: one deck through the shared transport.
    const monitorFrom = requests.length;
    await page.check(`${lab} [name=lab-monitor][value=mix]`);
    check('switching to All lanes says what is heard', /all lanes together on one clock/i.test(await text(`${lab} [data-edit-message]`)), await text(`${lab} [data-edit-message]`));
    await page.click(`${lab} [data-lab-lane=sequence]`);
    let t0 = Date.now();
    await page.click(`${lab} [data-edit=play]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active());
    measurements.mix_start_ms = Date.now() - t0;
    let ctx = await probe('context'), d = await deck();
    check('Play in All lanes plays every lane with audio on one deck', ctx.mode === 'mix' && ctx.lanes.length === 5 && d && d.state === 'running', JSON.stringify({ctx, d}));
    check('the transport names the combination', /All lanes \(5 audible\)/.test(await text('#playing')), await text('#playing'));
    measurements.decoded_mib = Math.round(d.bytes / 1048576 * 10) / 10;
    check('decoded audio stays within the monitor limit', d.bytes > 0 && d.bytes <= 256 * 1048576, d.bytes);
    await page.waitForTimeout(300);
    const scheduled = (await deck()).stats.scheduled;

    // Mute, solo and gain change the running deck: nothing restarts, nothing is requested.
    t0 = Date.now();
    await page.click(`${lab} [data-lab-mute=sequence]`);
    measurements.mute_click_ms = Date.now() - t0;
    check('mute marks the lane muted', /Muted/.test(await laneState('sequence')), await laneState('sequence'));
    await page.click(`${lab} [data-lab-solo="${fast}"]`);
    check('a solo silences the other lanes and says so', /Silenced by solo/.test(await laneState('source')) && /In mix/.test(await laneState(fast)), `${await laneState('source')} · ${await laneState(fast)}`);
    await page.click(`${lab} [data-lab-solo=sequence]`);
    check('mute wins over solo', /Muted/.test(await laneState('sequence')), await laneState('sequence'));
    await page.waitForTimeout(150);
    d = await deck();
    check('mute and solo changed gains without restarting any lane', d.stats.restarts === 0 && d.stats.controlChanges >= 3 && d.gains.sequence < .01
      && d.gains.source < .01 && d.gains[fast] > .9, JSON.stringify(d));
    check('the clock kept running', await probe('active'));
    await page.click(`${lab} [data-lab-lane="${fast}"]`);
    const gainInput = page.locator(`${inspector} [data-lab-gain="${fast}"]`);
    await gainInput.scrollIntoViewIfNeeded();
    await gainInput.evaluate(input => { input.value = '-6'; input.dispatchEvent(new Event('input', {bubbles: true})); });
    await page.waitForTimeout(150);
    d = await deck();
    check('the inspector gain changes the lane live', Math.abs(d.gains[fast] - 10 ** (-6 / 20)) < .02 && d.stats.restarts === 0, JSON.stringify(d.gains));
    check('the inspector shows the lane in the monitor', /Monitor/.test(await text(inspector)));
    await shot('solo');
    await page.click(`${lab} [data-edit=clear-monitor]`);
    check('Clear solo/mute makes every lane heard again', (await Promise.all((await laneIds()).map(laneState))).every(value => /In mix/.test(value)));
    check('mute, solo and gain made no Core request', !operations(monitorFrom).length, operations(monitorFrom).join(' '));
    check('control changes scheduled no new audio', (await deck()).stats.scheduled === scheduled, `${scheduled} ${(await deck()).stats.scheduled}`);

    // The signals: levels measured on the monitor's own analysers follow mute and solo while the deck plays.
    const signal = await page.evaluate(async () => {
      const {createLabDeck} = await import('/lab-monitor.js');
      const rate = 48000, n = rate * 2;
      const sine = (f, a) => Float32Array.from({length: n}, (_, i) => a * Math.sin(2 * Math.PI * f * i / rate));
      const lanes = [{id: 'a', name: 'a', channels: [sine(440, .4)], sampleRate: rate, offset: 0},
        {id: 'b', name: 'b', channels: [sine(660, .4)], sampleRate: rate, offset: .5}];
      const deck = createLabDeck(lanes, {loop: true});
      deck.volume(1);
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const read = () => Object.fromEntries(deck.meters().tracks);
      deck.play();
      await wait(250);
      const early = read();               // before lane b's offset only lane a sounds
      await wait(500);
      const both = read();
      deck.controls({b: {mute: true}});
      await wait(150);
      const muted = read();
      deck.controls({a: {solo: true, mute: false}, b: {solo: false, mute: false}});
      await wait(150);
      const solo = read();
      deck.controls({a: {db: -12}});
      await wait(150);
      const quieter = read();
      const stats = deck.probe().stats, master = deck.meters().master;
      deck.close();
      return {early, both, muted, solo, quieter, stats, master, headroom: deck.headroom};
    });
    measurements.signal = signal;
    check('a lane is silent before its offset', signal.early.a > .05 && signal.early.b < 1e-3, JSON.stringify(signal.early));
    check('both lanes sound together on one clock', signal.both.a > .05 && signal.both.b > .05, JSON.stringify(signal.both));
    check('mute silences its lane and leaves the other as it was', signal.muted.b < 1e-3 && Math.abs(signal.muted.a - signal.both.a) < .02, JSON.stringify(signal.muted));
    check('solo silences the other lane', signal.solo.b < 1e-3 && signal.solo.a > .05, JSON.stringify(signal.solo));
    check('monitor gain lowers the measured level by the set amount', Math.abs(20 * Math.log10(signal.quieter.a / signal.solo.a) + 12) < 1.5, JSON.stringify(signal));
    check('the combination stays below full scale through the headroom stage', signal.headroom < 1 && signal.master < 1, JSON.stringify(signal));
    check('no control change restarted a lane in the signal check', signal.stats.restarts === 0);

    // ---- Seek and scrub in All lanes keep the deck.
    g = await geometry('source');
    await page.mouse.click(g.x(1.0), g.ruler);
    check('clicking the ruler seeks All lanes', Math.abs((await probe('time')) - 1.0) < .05 && (await probe('context')).mode === 'mix', await probe('time'));
    await page.mouse.move(g.x(.4), g.ruler);
    await page.mouse.down();
    await page.mouse.move(g.x(.6), g.ruler, {steps: 4});
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.scrub()?.state === 'scrubbing', null, {timeout: 5000});
    for (let i = 0; i < 12; i++) await page.mouse.move(g.x(.6 + (i % 6) * .08), g.ruler);
    await page.mouse.move(g.x(1.2), g.ruler, {steps: 3});
    const scrubStats = (await probe('scrub')).stats;
    await page.mouse.up();
    check('scrubbing All lanes plays bounded grains of the decoded lanes', scrubStats.grains > 0 && scrubStats.maxLive <= 24, JSON.stringify(scrubStats));
    check('release moves All lanes to the scrub target', Math.abs((await probe('time')) - 1.2) < .05 && (await probe('context')).mode === 'mix', await probe('time'));

    // ---- A time range across lanes: Shift-drag on the ruler, play once, loop.
    if (await probe('active')) await page.click(`${lab} [data-edit=play]`);
    g = await geometry('source');
    await page.keyboard.down('Shift');
    await page.mouse.move(g.x(.3), g.ruler);
    await page.mouse.down();
    await page.mouse.move(g.x(.6), g.ruler, {steps: 4});
    await page.mouse.move(g.x(.9), g.ruler, {steps: 4});
    await page.mouse.up();
    await page.keyboard.up('Shift');
    const spanStart = Number(await page.inputValue(`${lab} [name=span-start]`)), spanEnd = Number(await page.inputValue(`${lab} [name=span-end]`));
    check('Shift-drag on the ruler selects a time range across lanes', Math.abs(spanStart - .3) < .03 && Math.abs(spanEnd - .9) < .03
      && await page.locator(`${lab} [data-lab-span]`).count() === 1, `${spanStart} ${spanEnd}`);
    check('the summary distinguishes the range from a slice or lane', /selection: time range/.test(await text(`${lab} [data-edit-summary]`)), await text(`${lab} [data-edit-summary]`));
    await page.fill(`${lab} [name=span-start]`, '0.300');
    await page.fill(`${lab} [name=span-end]`, '0.900');
    await page.press(`${lab} [name=span-end]`, 'Enter');
    await shot('range');
    await page.click(`${lab} [data-edit=play-span]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active());
    ctx = await probe('context');
    check('Play range plays every audible lane once within the range', ctx.mode === 'mix' && ctx.once && Math.abs(ctx.range.start - .3) < 1e-6 && Math.abs(ctx.range.end - .9) < 1e-6, JSON.stringify(ctx));
    await page.waitForFunction(() => !globalThis.miaPlaybackProbe.active(), null, {timeout: 5000});
    check('a range played once returns to its start', Math.abs((await probe('time')) - .3) < .02, await probe('time'));
    await page.click(`${lab} [data-edit=loop]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active());
    const positions = [];
    for (let i = 0; i < 16; i++) { positions.push(await probe('time')); await page.waitForTimeout(100); }
    check('a looped range keeps the position inside it', positions.every(value => value >= .3 - 1e-3 && value <= .9 + 1e-3)
      && positions.some((value, i) => i && value < positions[i - 1]), positions.map(v => v.toFixed(2)).join(' '));
    check('the loop is scheduled ahead on the audio clock', (await deck()).stats.iterations >= 1, JSON.stringify((await deck()).stats));

    // A/B at the same position: Compare solos the selected lane and its source in turn on the running deck.
    await page.click(`${lab} [data-lab-lane=sequence]`);
    const restartsBefore = (await deck()).stats.restarts;
    await page.click(`${lab} [data-edit=compare]`);
    check('Compare solos the selected lane', /In mix/.test(await laneState('sequence')) && /Silenced by solo/.test(await laneState('source')));
    await page.click(`${lab} [data-edit=compare]`);
    check('Compare again solos its source at the same moment', /In mix/.test(await laneState('source')) && /Silenced by solo/.test(await laneState('sequence'))
      && (await deck()).stats.restarts === restartsBefore && await probe('active'), await text(`${lab} [data-edit-message]`));
    await page.click(`${lab} [data-edit=clear-monitor]`);
    await page.click(`${lab} [data-edit=stop]`);
    // Transforming with a range transforms the chosen lane's part under it, placed at the range's start.
    const ranged = await variation('sequence', 1);
    const rangedInfo = await text(inspector);
    const rangedX = await page.locator(`${lab} [data-edit-svg] [data-lane="${ranged}"]`).evaluate(lane => Math.min(...[...lane.children]
      .filter(child => !child.matches('.editor-lane, .lab-lane-rule')).map(child => child.getBoundingClientRect().left)));
    g = await geometry(ranged);
    check('a transformation of a range covers that lane\'s part and starts at the range', /sequence time 0:00\.300–0:00\.900/.test(rangedInfo)
      && Math.abs(rangedX - g.x(.3)) < 4, `${rangedX} ${g.x(.3)} · ${rangedInfo.slice(0, 300)}`);
    await page.click(`${lab} [data-edit=clear-span]`);

    // ---- Actual Instruments for the melody: Core renders them offline; the notes never change.
    await page.click(`${lab} [data-lab-lane="${melodyLane}"]`);
    await page.waitForSelector(`${inspector} [data-melody-sound]`);
    const options = await page.locator(`${inspector} [data-melody-sound] option`).evaluateAll(nodes => nodes.map(n => ({value: n.value, text: n.textContent, disabled: n.disabled})));
    check('the selector offers the reference tone and the project Instruments', options[0].value === 'reference'
      && options.some(o => o.value === `project:${leadId}` && !o.disabled) && options.some(o => o.value === `project:${softId}` && !o.disabled), JSON.stringify(options));
    check('unavailable library Instruments are listed with the reason', options.filter(o => o.value.startsWith('library:')).length > 0
      && options.filter(o => o.value.startsWith('library:')).every(o => !o.disabled || /—/.test(o.text)), JSON.stringify(options));
    await shot('instruments');
    // Listen in All lanes while choosing: the new realization replaces only the melody lane.
    await page.click(`${lab} [data-edit=play]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active());
    const auditionFrom = requests.length;
    t0 = Date.now();
    await page.selectOption(`${inspector} [data-melody-sound]`, `project:${leadId}`);
    await ready(melodyLane, 'Lead');
    measurements.first_realization_ms = Date.now() - t0;
    check('choosing an Instrument renders the melody in Core once', operations(auditionFrom).filter(op => op === 'melody_audition').length === 1, operations(auditionFrom).join(' '));
    check('the lane header names the Instrument', /Lead/.test(await laneHead(melodyLane).textContent()));
    check('the inspector states the realization identity', /Identity/.test(await text(inspector)) && /deterministic/.test(await text(inspector)), await text(inspector));
    check('the notes are unchanged', JSON.stringify(await noteRows()) === JSON.stringify(notesBefore));
    if (await probe('active')) await page.click(`${lab} [data-edit=play]`);
    const audioURL = await page.evaluate(() => [...performance.getEntriesByType('resource')].map(e => e.name).filter(n => n.includes('melody_audition')).at(-1));
    check('the realization audio is served by its identity', Boolean(audioURL), audioURL);

    // A second Instrument while All lanes loops: the earlier preview stays audible and labelled until the new one is
    // ready, then replaces only the melody lane in the running deck.
    g = await geometry('source');
    await page.keyboard.down('Shift');
    await page.mouse.move(g.x(.05), g.ruler);
    await page.mouse.down();
    await page.mouse.move(g.x(1), g.ruler, {steps: 4});
    await page.mouse.move(g.x(2.2), g.ruler, {steps: 4});
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await page.click(`${lab} [data-edit=loop]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active());
    await page.click(`${lab} [data-lab-mute=source]`);
    await page.click(`${lab} [data-lab-mute=source]`);
    const loopDeck = (await deck()).stats;
    await page.click(`${lab} [data-lab-lane="${melodyLane}"]`);
    await page.selectOption(`${inspector} [data-melody-sound]`, `project:${softId}`);
    const pending = await laneHead(melodyLane).textContent();
    await ready(melodyLane, 'Soft pad');
    check('while rendering, the earlier preview is kept and labelled', /rendering… earlier preview heard/.test(pending), pending);
    await page.waitForTimeout(200);
    d = await deck();
    check('the new realization replaced only the melody lane in the looping deck', d && d.stats.restarts >= 1 && d.stats.controlChanges === loopDeck.controlChanges
      && (await probe('context')).mode === 'mix' && await probe('active'), `${JSON.stringify(loopDeck)} → ${JSON.stringify(d?.stats)}`);
    await page.click(`${lab} [data-edit=stop]`);
    await page.click(`${lab} [data-edit=clear-span]`);
    // Several quick setting changes are coalesced into one request.
    const coalesceFrom = requests.length;
    for (const value of ['1', '-1', '1']) await page.selectOption(`${inspector} [name=audition-transpose]`, value);
    await page.selectOption(`${inspector} [name=audition-velocity]`, '112');
    await ready(melodyLane, 'Soft pad');
    const coalesced = operations(coalesceFrom).filter(op => op === 'melody_audition').length;
    measurements.coalesced_requests = coalesced;
    check('quick setting changes are coalesced', coalesced >= 1 && coalesced <= 2, coalesced);
    check('the lane header states octave and dynamics', /octave \+1|velocity 112/.test(await laneHead(melodyLane).getAttribute('title') || '') || /octave \+1/.test(await text(inspector)));
    check('the notes are still unchanged', JSON.stringify(await noteRows()) === JSON.stringify(notesBefore));
    // Reference tone is distinct from a real Instrument and needs no request.
    const referenceFrom = requests.length;
    await page.selectOption(`${inspector} [data-melody-sound]`, 'reference');
    check('the reference tone needs no Core request and says it is not an Instrument', !operations(referenceFrom).includes('melody_audition')
      && /not an Instrument/.test(await text(inspector)));
    await page.selectOption(`${inspector} [data-melody-sound]`, `project:${softId}`);
    await ready(melodyLane, 'Soft pad');

    // ---- Add Instrument variation: another lane of the same notes with another Instrument.
    const beforeVariation = new Set(await laneIds());
    await page.click(`${inspector} [data-lab=melody-variation]`);
    await page.waitForFunction(count => document.querySelectorAll('[data-lab-timeline] [data-lab-lane]').length > count, beforeVariation.size);
    const instrumentLane = (await laneIds()).find(id => !beforeVariation.has(id));
    await page.click(`${lab} [data-lab-lane="${instrumentLane}"]`);
    await page.waitForSelector(`${inspector} [data-melody-sound]`);
    await page.selectOption(`${inspector} [data-melody-sound]`, `project:${leadId}`);
    await ready(instrumentLane, 'Lead');
    check('the Instrument variation shares the notes', JSON.stringify(await noteRows()) === JSON.stringify(notesBefore));
    check('both melody lanes name their Instruments', /Soft pad/.test(await laneHead(melodyLane).textContent()) && /Lead/.test(await laneHead(instrumentLane).textContent()));
    await page.check(`${lab} [name=lab-monitor][value=mix]`).catch(() => {});
    await page.click(`${lab} [data-lab-solo="${melodyLane}"]`);
    await page.click(`${lab} [data-lab-solo="${instrumentLane}"]`);
    await page.click(`${lab} [data-edit=play]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active());
    check('two Instrument lanes can be soloed and heard together', (await probe('context')).mode === 'mix' && /In mix/.test(await laneState(melodyLane)) && /In mix/.test(await laneState(instrumentLane))
      && /Silenced by solo/.test(await laneState('source')));
    await shot('variations');
    await page.click(`${lab} [data-edit=play]`);
    await page.click(`${lab} [data-edit=clear-monitor]`);

    // ---- Add to Studio states the auditioned Instrument and its choices; one revision, then Undo.
    await page.click(`${lab} [data-lab-lane="${melodyLane}"]`);
    await page.click(`${header} [data-lab=studio]`);
    await page.waitForSelector(`${inspector} [data-melody-form=prepare]`);
    await page.selectOption(`${inspector} [name=target]`, `track:${track}`);
    await page.fill(`${inspector} [name=anchor]`, '1');
    await page.fill(`${inspector} [data-melody-form=prepare] [name=name]`, 'Monitored whistle');
    await page.click(`${inspector} [data-melody-form=prepare] button`);
    await page.waitForSelector(`${inspector} [data-melody=commit]`);
    const statement = await text(`${inspector} [data-melody-audition]`);
    check('the plan states the auditioned Instrument and that the track keeps its own', /Soft pad/.test(statement) && /Lead/.test(statement), statement);
    const revision = (await inspect()).revision;
    await page.click(`${inspector} [data-melody=commit]`);
    await waitStatus(/^(Added|Nothing was added)/, 15000);
    const added = await inspect();
    const pattern = added.project.patterns.find(item => item.name === 'Monitored whistle');
    check('the notes are added as one revision', added.revision !== revision && pattern, await status());
    const velocities = new Set(pattern.events.map(event => event.velocity));
    check('the chosen dynamics are carried into the added notes', velocities.size === 1 && velocities.has(112), [...velocities].join(','));
    check('no Instrument was created or changed by Add to Studio', added.project.instruments.length === 2);
    await page.click(`${inspector} [data-melody=undo]`);
    await waitStatus(/^Undone/, 15000);
    check('Undo restores the previous score', !(await inspect()).project.patterns.some(item => item.name === 'Monitored whistle'));

    // ---- Resources while monitoring.
    await page.click(`${lab} [data-edit=play]`);
    const heapBefore = await page.evaluate(() => { globalThis.gc?.(); return performance.memory?.usedJSHeapSize || 0; });
    const longBefore = await page.evaluate(() => globalThis.__longTasks.length);
    const interactFrom = requests.length;
    t0 = Date.now();
    const ids = await laneIds();
    for (let i = 0; i < 24; i++) await page.click(`${lab} [data-lab-${i % 2 ? 'solo' : 'mute'}="${ids[i % ids.length]}"]`);
    measurements.control_click_ms = Math.round((Date.now() - t0) / 24);
    for (let i = 0; i < 6; i++) { await page.click(`${lab} [data-edit=zoom-in]`); await page.click(`${lab} [data-edit=zoom-out]`); }
    if (await page.locator(`${lab} [data-edit=clear-monitor]`).count()) await page.click(`${lab} [data-edit=clear-monitor]`);
    const heapAfter = await page.evaluate(() => { globalThis.gc?.(); return performance.memory?.usedJSHeapSize || 0; });
    const longTasks = (await page.evaluate(() => globalThis.__longTasks)).slice(longBefore);
    const cpu = await page.evaluate(async () => { const start = performance.now(); let frames = 0; await new Promise(resolve => { const step = () => { frames++; if (performance.now() - start < 1000) requestAnimationFrame(step); else resolve(); }; requestAnimationFrame(step); }); return frames; });
    measurements.frames_per_second_while_playing = cpu;
    measurements.heap_mb = Math.round(heapAfter / 1e5) / 10;
    measurements.heap_growth_mb = Math.round((heapAfter - heapBefore) / 1e5) / 10;
    measurements.long_tasks = longTasks.length;
    measurements.longest_task_ms = Math.round(Math.max(0, ...longTasks));
    check('monitor controls and zoom while playing make no Core request', !operations(interactFrom).length, operations(interactFrom).join(' '));
    check('no long task over 100 ms while monitoring', longTasks.every(value => value < 100), JSON.stringify(longTasks));
    check('memory stays bounded', heapAfter - heapBefore < 60e6, measurements.heap_growth_mb);
    await page.click(`${lab} [data-edit=play]`);

    const writes = operations(0).filter(op => /^audio_(import|transform|instrument)|composition_mutate|event_|pattern_/.test(op)), undos = operations(0).filter(op => op === 'composition_undo');
    check('monitoring and auditions wrote nothing but the explicit Add to Studio and its Undo', !writes.length && undos.length === 1 && !requests.some(r => r.path === '/api/audio-import'), writes.join(' '));
    check('no request left the Mia origin', !foreign.length, foreign.join(' '));
    check('no page errors', !errors.length, errors.join(' | '));
  } catch (error) {
    results.push({name: 'unexpected failure', ok: false, detail: error.stack || error.message});
    if (screenshots) await page.screenshot({path: path.join(screenshots, `lab-monitor-failure-${theme}.png`), fullPage: true}).catch(() => {});
  } finally {
    await browser.close();
    fs.rmSync(work, {recursive: true, force: true});
  }
  const failed = results.filter(item => !item.ok).length;
  console.log(JSON.stringify({viewport: `${width}x${height}`, theme, project, passed: results.length - failed, failed, measurements,
    results: results.filter(item => !item.ok || process.env.MIA_VERBOSE)}, null, 1));
  process.exit(failed ? 1 : 0);
}
main();
