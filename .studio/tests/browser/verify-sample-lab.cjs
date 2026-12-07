// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab workspace (#39) browser check, end to end on a synthetic microphone take. Chromium's fake capture device
// plays a whistled melody (C6, E6, a wrong F#6, G6, repeating every 2 s) as the microphone; no real microphone or
// private audio is involved. It records a take, removes the wrong note, transcribes the edited sequence (Audio to
// Melody), makes a quick variation, keeps the take with its edited sequence, makes and saves a Core transformation
// (Audio to Sound), adds the notes and the Recording to Studio, and checks along the way:
//   one header with the primary actions, one toolbar, the contextual inspector and the shared transport; lanes in
//   lineage order under one time ruler with shared zoom, scroll and playhead; playback, ruler seek and scrubbing; range
//   removal, split, move, duplicate, refused overlap, Escape and undo/redo; note alignment with the audio; time domain
//   labels; results of an earlier version marked and never recomputed implicitly; cancelling a transcription; no Core
//   request and no transcription code while recording, editing and navigating; keeping and saving through existing Core
//   operations, the saved sequence equal to the heard preview within PCM24 and the original's checksum unchanged;
//   Add to Studio as one revision with undo; lanes kept per source and project; keyboard lane focus; bounded long
//   tasks, memory and requests with several lanes. MIA_EVIDENCE=0 skips the optional pYIN evidence lane.
// Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x720 MIA_SCREENSHOTS=/tmp/lab node verify-sample-lab.cjs
// It creates projects titled "Sample Lab <time>" and "Sample Lab other <time>".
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
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
// 0.0–0.3 C6, 0.4–0.7 E6, 0.8–1.1 F#6 (the mistake), 1.2–1.5 G6, rest until 2.0; repeating.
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
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .01, decay: .05, sustain: .8, release: .2}), node('vca', 'vca'), node('out', 'amplitude', {level: .25})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-lab-'));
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
  const text = selector => page.locator(selector).first().textContent();
  const status = () => text('[data-message]');
  const summary = () => text(`${lab} [data-edit-summary]`);
  const slices = async () => Number((await summary()).match(/^(\d+) slice/)[1]);
  const editedSeconds = async () => { const [, m, s] = (await summary()).match(/(\d+):(\d+\.\d+) edited/); return Number(m) * 60 + Number(s); };
  const laneIds = () => page.locator(`${lab} [data-lab-lane]`).evaluateAll(nodes => nodes.map(n => n.dataset.labLane));
  const laneHead = id => page.locator(`${lab} [data-lab-lane="${id}"]`);
  const selectedLane = () => page.locator(`${lab} [data-lab-lane][aria-pressed=true]`).getAttribute('data-lab-lane');
  const waitStatus = (pattern, timeout = 30000) => page.waitForFunction(source => new RegExp(source).test(document.querySelector('[data-message]')?.textContent || ''), pattern.source, {timeout});
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `sample-lab-${width}x${height}-${theme}-${name}.png`)});
  };
  // The view's mapping from the lanes' data attributes: x = seconds × rate / scale − scroll.
  const geometry = async (lane = 'source') => {
    const svg = page.locator(`${lab} [data-edit-svg]`);
    await svg.scrollIntoViewIfNeeded();
    const box = await svg.boundingBox();
    const data = await svg.evaluate(node => ({scale: Number(node.dataset.scale), scroll: Number(node.dataset.scroll), rate: Number(node.dataset.rate)}));
    const band = await page.locator(`${lab} [data-edit-svg] [data-lane="${lane}"]`).evaluate(node => ({top: Number(node.dataset.top), bottom: Number(node.dataset.bottom)}));
    return {...data, box, x: seconds => box.x + seconds * data.rate / data.scale - data.scroll, lane: box.y + (band.top + band.bottom) / 2, ruler: box.y + 10};
  };
  const operations = since => requests.slice(since).filter(r => r.path.startsWith('/api/operation')).map(r => r.operation);
  const melodyCode = () => requests.filter(item => /^\/melody-(transcriber|plan|worker)\.js$/.test(item.path));
  const notes = async () => {
    const rows = page.locator(`${inspector} [data-melody-row]`);
    const names = await rows.locator('td:nth-child(2)').allTextContents();
    const starts = (await rows.locator('td:nth-child(3)').allTextContents()).map(value => parseFloat(value));
    const lengths = (await rows.locator('td:nth-child(4)').allTextContents()).map(value => parseFloat(value));
    return names.map((name, i) => ({name, start: starts[i], end: starts[i] + lengths[i]}));
  };
  const transform = async route => {
    await page.click(`${header} [data-lab=transform]`);
    await page.check(`${inspector} [name=route][value=${route}]`);
  };
  const transcribe = async () => {
    const before = new Set(await laneIds());
    await transform('melody');
    await page.click(`${inspector} [data-lab=run-melody]`);
    await page.waitForFunction(() => document.querySelector('#inspector [data-melody-row]') || /No notes|silent/i.test(document.querySelector('[data-message]')?.textContent || ''), null, {timeout: 30000});
    return (await laneIds()).find(id => !before.has(id));
  };
  let project, other;
  const inspect = () => call('composition_inspect', {project_id: project});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Sample Lab ${stamp}`, kind: 'composition', schema_version: 2})).project;
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 1, binding: {policy: 'legato'}})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;
    await act('section_append', {name: 'Room', duration: 16});
    await page.goto(`${appURL}#lab?view=Sample&project=${project}`);
    await page.waitForSelector(`${header} [data-take=start]`);

    // ---- The workspace: one header with the primary actions, an empty state, the inspector beside it.
    const actions = await page.locator(`${header} button`).evaluateAll(nodes => nodes.map(n => n.textContent.trim()));
    check('the header carries Record, Import, Transform, Save and Add to Studio', ['Record', 'Import', 'Transform', 'Save', 'Add to Studio'].every(label => actions.includes(label)), actions.join('|'));
    check('the empty state explains where to start', /Start with sound/.test(await page.locator('.lab-empty').textContent()));
    check('Transform and Add to Studio wait for a source', await page.locator(`${header} [data-lab=transform]`).isDisabled() && await page.locator(`${header} [data-lab=studio]`).isDisabled());
    await shot('empty');

    // ---- Record a take with a wrong note in it. Recording and editing make no Core request and load no analyzer.
    const quiet = requests.length;
    await page.click(`${header} [data-take=start]`);
    await page.waitForSelector(`${header} [data-take=stop]`, {timeout: 10000});
    await page.waitForTimeout(800);
    check('recording shows its state, time and level in the header', await page.locator(`${header} .take-live`).isVisible()
      && /\d\.\d\d s of 30 s/.test(await text(`${header} [data-take-time]`)));
    await shot('recording');
    await page.waitForTimeout(1350);
    await page.click(`${header} [data-take=stop]`);
    const stoppedAt = Date.now();
    await page.waitForSelector(`${lab} [data-edit-svg] [data-edit-slice]`);
    check('the finished take becomes the original lane', JSON.stringify(await laneIds()) === '["source"]' && /Not kept/.test(await laneHead('source').textContent()));
    check('the take lane is selected and described in the inspector', (await selectedLane()) === 'source' && /Microphone take/.test(await text(inspector))
      && /In this page until you keep or discard it/.test(await text(inspector)));
    check('there is one toolbar for playback and editing', (await page.locator(`${lab} [role=toolbar]`).count()) === 1);
    check('the summary says the take is unedited', (await summary()).startsWith('1 slice') && (await summary()).includes('unedited'));
    await shot('take');

    // ---- Playback through the shared transport, with the playhead at the audible position.
    await page.click(`${lab} [data-edit=play]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active());
    measurements.stop_to_first_audition_ms = Date.now() - stoppedAt;
    check('Play plays the selected lane through the shared transport', (await text('#playback-kind')).startsWith('Sample Lab')
      && (await page.evaluate(() => document.getElementById('player').src)).startsWith('blob:'));
    await page.waitForTimeout(500);
    let g = await geometry();
    const [headX, heard] = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() =>
      resolve([document.querySelector('[data-lab-timeline] [data-edit-playhead]').getAttribute('transform'), globalThis.miaPlaybackProbe.time()])))));
    const expectedX = heard * g.rate / g.scale - g.scroll;
    check('one playhead is drawn at the audible position', Math.abs(parseFloat(headX.match(/translate\(([-\d.]+)/)[1]) - expectedX) < 12, `${headX} ${expectedX}`);
    check('the audible lane is named', /^Playing/.test(await text(`${lab} [data-edit-audible]`)));
    await page.click(`${lab} [data-edit=play]`);
    check('Pause pauses', !(await probe('active')));
    await page.click(`${lab} [data-edit=stop]`);
    check('Stop returns to the start', (await probe('time')) === 0);

    // Seek by clicking the ruler; scrub by dragging it.
    await page.click(`${lab} [data-edit=play]`);
    await page.click(`${lab} [data-edit=play]`);
    g = await geometry();
    await page.mouse.click(g.x(1.0), g.ruler);
    check('clicking the ruler seeks', Math.abs((await probe('time')) - 1.0) < .02, await probe('time'));
    await page.mouse.move(g.x(.5), g.ruler);
    await page.mouse.down();
    await page.mouse.move(g.x(.7), g.ruler, {steps: 4});
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.scrub()?.state === 'scrubbing', null, {timeout: 5000});
    for (let i = 0; i < 20; i++) await page.mouse.move(g.x(.7 + (i % 10) * .08), g.ruler);
    await page.mouse.move(g.x(1.5), g.ruler, {steps: 3});
    const scrubStats = (await probe('scrub')).stats;
    await page.mouse.up();
    check('dragging the ruler scrubs with bounded grains', scrubStats.grains > 0 && scrubStats.maxLive <= 24, JSON.stringify(scrubStats));
    check('release moves the audible position to the scrub target', Math.abs((await probe('time')) - 1.5) < .03 && (await probe('scrub')) === null, await probe('time'));

    // ---- Remove the wrong note (0.8–1.1 s): range, remove leaving silence, undo, redo, close the gap.
    const before = await editedSeconds();
    const cut = [.76, 1.15];
    await page.check(`${lab} [name=edit-tool][value=range]`);
    g = await geometry('source');
    await page.mouse.move(g.x(cut[0]), g.lane);
    await page.mouse.down();
    await page.mouse.move(g.x((cut[0] + cut[1]) / 2), g.lane, {steps: 4});
    await page.mouse.move(g.x(cut[1]), g.lane, {steps: 4});
    await page.mouse.up();
    check('dragging selects a range', (await summary()).includes('range') && (await page.locator(`${lab} [data-edit-range]`).count()) === 1);
    await page.click(`${lab} [data-edit=remove]`);
    check('Remove leaves silence and shows the edited sequence as its own lane', (await slices()) === 2 && (await summary()).includes('of silence in gaps')
      && JSON.stringify(await laneIds()) === '["source","sequence"]' && Math.abs((await editedSeconds()) - before) < .002, await summary());
    const sourceEnd = await page.locator(`${lab} [data-edit-svg] [data-lane=source]`).evaluate(lane => Math.max(...[...lane.children]
      .filter(child => !child.matches('.editor-lane, .lab-lane-rule')).map(child => child.getBoundingClientRect().right)));
    check('the original lane keeps the whole take', Math.abs(sourceEnd - g.x(before)) < 4, `${sourceEnd} ${g.x(before)}`);
    await page.keyboard.press('Control+z');
    check('Undo restores the unedited take', (await slices()) === 1 && (await summary()).includes('unedited'), await summary());
    await page.keyboard.press('Control+Shift+z');
    check('Redo reapplies the removal', (await slices()) === 2);
    await page.click(`${lab} [data-edit=close-gaps]`);
    const removed = before - await editedSeconds();
    check('Close gaps removes the silence exactly', Math.abs(removed - (cut[1] - cut[0])) < .025 && !(await summary()).includes('silence'), `${removed} ${cut}`);
    await shot('edited');

    // ---- Split at the playhead, move a slice (a gap), Escape, duplicate, refused overlap, numeric edit.
    await page.check(`${lab} [name=edit-tool][value=move]`);
    g = await geometry('sequence');
    const splitAt = .55;
    await page.mouse.click(g.x(splitAt), g.lane);
    await page.locator(`${lab} [data-edit-scroll]`).focus();
    await page.keyboard.press('s');
    check('S splits at the playhead', (await slices()) === 3, await summary());
    const at = () => page.locator(`${inspector} [data-sample-form=slice-edit] [name=at]`).inputValue().then(Number);
    check('the new slice starts exactly at the playhead', Math.abs((await at()) - splitAt) < .005, `${await at()} ${splitAt}`);
    const dragFrom = cut[0] + .2, total = await editedSeconds();
    g = await geometry('sequence');
    await page.mouse.move(g.x(dragFrom), g.lane);
    await page.mouse.down();
    await page.mouse.move(g.x(dragFrom + .15), g.lane, {steps: 5});
    await page.mouse.move(g.x(dragFrom + .3), g.lane, {steps: 5});
    await page.mouse.up();
    check('dragging a slice moves it and leaves a gap', Math.abs((await editedSeconds()) - total - .3) < .02 && (await summary()).includes('silence'), await summary());
    const movedAt = await at();
    await page.mouse.move(g.x(movedAt + .2), g.lane);
    await page.mouse.down();
    await page.mouse.move(g.x(movedAt + .5), g.lane, {steps: 5});
    await page.keyboard.press('Escape');
    await page.mouse.up();
    check('Escape cancels a drag without an edit', (await at()) === movedAt);
    g = await geometry('sequence');
    await page.mouse.click(g.x(.05), g.lane);
    const withCopy = await editedSeconds();
    await page.keyboard.press('Control+d');
    check('Ctrl+D duplicates the selected slice at the end', (await slices()) === 4 && (await editedSeconds()) > withCopy + splitAt - .01, await summary());
    g = await geometry('sequence');
    const copyAt = await at();
    await page.mouse.move(g.x(copyAt + .2), g.lane);   // inside the slice, clear of its trim edge at any width
    await page.mouse.down();
    await page.mouse.move(g.x(.5), g.lane, {steps: 6});
    check('an overlapping drag previews as refused', (await page.locator(`${lab} .editor-slice.refused`).count()) === 1);
    await page.mouse.up();
    check('an overlapping move is refused clearly', /cannot overlap/.test(await text(`${lab} [data-edit-message]`)) && (await slices()) === 4 && (await at()) === copyAt,
      await text(`${lab} [data-edit-message]`));
    await page.fill(`${inspector} [data-sample-form=slice-edit] [name=at]`, (copyAt + .1).toFixed(3));
    await page.click(`${inspector} [data-sample-form=slice-edit] button`);
    check('numeric editing in the inspector moves the slice exactly', (await at()) === Number((copyAt + .1).toFixed(3)));
    await page.locator(`${lab} [data-edit-scroll]`).focus();
    await page.keyboard.press('Control+z');
    check('Ctrl+Z after an inspector edit undoes it', (await at()) === copyAt);
    check('no Core request and no analyzer while recording, playing and editing', !operations(quiet).length && !melodyCode().length,
      `${operations(quiet)} ${melodyCode().map(r => r.path)}`);

    // ---- Audio to Melody on the edited sequence: a cancelled run leaves nothing, a finished run adds a notes lane.
    await page.click(`${lab} [data-lab-lane=sequence]`);
    await transform('melody');
    check('the Transform inspector offers both routes', await page.locator(`${inspector} [name=route][value=sound]`).count() === 1
      && /Audio to Melody/.test(await text(inspector)));
    await shot('transform');
    await page.click(`${inspector} [data-lab=run-melody]`);
    await page.waitForSelector(`${inspector} [data-lab-cancel]`, {timeout: 10000});
    const lanesWhileRunning = await laneIds();
    await page.click(`${inspector} [data-lab-cancel]`);
    check('cancelling a transcription removes its lane and writes nothing', (await laneIds()).length === lanesWhileRunning.length - 1 && /cancelled.*Nothing was written/i.test(await status()),
      `${lanesWhileRunning} → ${await laneIds()} · ${await status()}`);
    await page.click(`${lab} [data-lab-lane=sequence]`);
    const melodyStarted = Date.now();
    const melodyLane = await transcribe();
    measurements.melody_transcription_ms = Date.now() - melodyStarted;
    const edited = await notes();
    measurements.edited_notes = edited.map(item => item.name).join(' ');
    check('the notes lane sits directly below the edited sequence', JSON.stringify(await laneIds()) === JSON.stringify(['source', 'sequence', melodyLane]));
    check('the edited sequence has no wrong note', !edited.some(item => /F.?6|G♭6|Gb6/.test(item.name)) && edited.length >= 4, measurements.edited_notes);
    check('the notes lane names its time domain', /Sequence time/.test(await text(inspector)), await text(inspector));
    g = await geometry(melodyLane);
    const rects = await page.locator(`${lab} [data-melody-note]`).evaluateAll(nodes => nodes.map(n => ({index: Number(n.dataset.melodyNote), x: n.getBoundingClientRect().x})));
    const misaligned = edited.map((note, i) => Math.abs(rects[i].x - g.x(note.start))).filter(value => value > 3);
    check('every note is drawn at its onset on the shared ruler', rects.length === edited.length && !misaligned.length, JSON.stringify(misaligned));
    check('melody code loads only on request', melodyCode().length > 0);
    await shot('melody');

    // ---- A quick variation (page-local, listening only) in transformed time.
    await page.click(`${lab} [data-lab-lane=sequence]`);
    await transform('sound');
    await page.fill(`${inspector} [data-sample-form=variation] [name=playbackRate]`, '1.25');
    await page.click(`${inspector} [data-sample-form=variation] button`);
    await page.waitForFunction(() => /Listening only/.test(document.querySelector('[data-lab-timeline]').textContent));
    const variationLane = (await laneIds()).at(-1);
    check('the variation lane names its transformed time', /length ×0\.8/.test(await text(inspector)), await text(inspector));
    await page.click(`${lab} [data-lab-listen="${variationLane}"]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active());
    await page.waitForFunction(() => Number.isFinite(document.getElementById('player').duration));
    const duration = await page.evaluate(() => document.getElementById('player').duration);
    check('the variation plays the sequence at 1.25 × speed', Math.abs(duration - (await editedSeconds()) / 1.25) < .02, `${duration}`);
    await page.click(`${lab} [data-edit=stop]`);
    // The notes lane reads the project once (composition_inspect) for its Add to Studio targets; nothing else reaches Core.
    check('quick variations make no Core request', !operations(quiet).filter(op => op !== 'composition_inspect').length, operations(quiet).join(' '));

    // ---- An edit marks the results of the earlier sequence; undo makes them current again.
    await page.click(`${lab} [data-lab-lane=sequence]`);
    await page.locator(`${lab} [data-edit-scroll]`).focus();
    await page.click(`${lab} [data-edit=close-gaps]`);
    check('results of the earlier sequence are marked, not recomputed', /Earlier version/.test(await laneHead(melodyLane).textContent())
      && /Earlier version/.test(await laneHead(variationLane).textContent()) && (await notes()).length === 0);
    await page.click(`${lab} [data-lab-lane="${melodyLane}"]`);
    check('the inspector offers to make the result again from the current version', await page.locator(`${inspector} [data-lab=recompute]`).count() === 1);
    await shot('earlier');
    await page.click(`${lab} [data-lab-lane=sequence]`);
    await page.locator(`${lab} [data-edit-scroll]`).focus();
    await page.keyboard.press('Control+z');
    check('undo makes them current again', !/Earlier version/.test(await laneHead(melodyLane).textContent()));

    // ---- Add the notes to Studio: Prepare at an exact revision, Add as one revision, Undo.
    await page.click(`${lab} [data-lab-lane="${melodyLane}"]`);
    await page.click(`${header} [data-lab=studio]`);
    await page.waitForSelector(`${inspector} [data-melody-form=prepare]`);
    await page.selectOption(`${inspector} [name=target]`, `track:${track}`);
    await page.fill(`${inspector} [name=anchor]`, '1');
    await page.fill(`${inspector} [data-melody-form=prepare] [name=name]`, 'Edited whistle');
    await page.click(`${inspector} [data-melody-form=prepare] button`);
    await page.waitForSelector(`${inspector} [data-melody=commit]`);
    const revision = (await inspect()).revision;
    await page.click(`${inspector} [data-melody=commit]`);
    await waitStatus(/^(Added|Nothing was added)/, 15000);
    const added = await inspect();
    const pattern = added.project.patterns.find(item => item.name === 'Edited whistle');
    check('the notes are added as one revision after explicit confirmation', added.revision !== revision && pattern && /^Added/.test(await status()), await status());
    check('the notes lane shows it was added', /Added to Studio/.test(await laneHead(melodyLane).textContent()));
    await page.click(`${inspector} [data-melody=undo]`);
    await waitStatus(/^Undone/, 15000);
    check('Undo restores the previous score as a new revision', !(await inspect()).project.patterns.some(item => item.name === 'Edited whistle'));

    // ---- Keep the take and its edited sequence; the lanes continue on the kept Recording.
    await page.click(`${lab} [data-lab-lane=sequence]`);
    await page.click(`${lab} [data-edit=play]`);
    await page.click(`${lab} [data-edit=play]`);
    const previewURL = await page.evaluate(() => document.getElementById('player').src);
    await page.click(`${header} [data-lab=save]`);
    await page.fill(`${inspector} [data-take-form=keep] [name=name]`, 'Whistle take');
    await page.fill(`${inspector} [data-take-form=keep] [name=creator]`, 'Fixture artist');
    await page.check(`${inspector} [data-take-form=keep] [name=attest]`);
    check('the Keep form offers the edited sequence', await page.locator(`${inspector} [data-take-sequence]`).isVisible());
    await page.fill(`${inspector} [name=sequence_name]`, 'Whistle · edited');
    await shot('keep');
    const keepFrom = requests.length;
    await page.click(`${inspector} [data-take-form=keep] button.primary`);
    await waitStatus(/Take kept|not kept/);
    check('keeping saves the take and the edited Sample', /Take kept.*Saved Sample Whistle · edited.*matches the edited preview within the PCM 24-bit encoding/.test(await status()), await status());
    const assets = await call('audio_list', {project_id: project});
    const kept = assets.find(item => item.category === 'recording'), sequenceSample = assets.find(item => item.name === 'Whistle · edited');
    check('the derivative pins the kept Recording and its sequence', sequenceSample && sequenceSample.source_asset === kept.id && sequenceSample.source_sha256 === kept.sha256
      && sequenceSample.recipe.steps[0].op === 'sequence' && sequenceSample.recipe.steps[0].placements.length === 4, JSON.stringify(sequenceSample?.recipe));
    check('keeping used the existing import and recipe operations', operations(keepFrom).includes('audio_transform') && requests.slice(keepFrom).some(r => r.path === '/api/audio-import'));
    const difference = await page.evaluate(async ([preview, query, rate]) => {
      const decode = async url => (await new OfflineAudioContext(1, 1, rate).decodeAudioData(await (await fetch(url)).arrayBuffer())).getChannelData(0);
      const [a, b] = await Promise.all([decode(preview), decode('/audio?' + new URLSearchParams(query))]);
      if (a.length !== b.length) return {length: [a.length, b.length]};
      let most = 0;
      for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i]));
      return {most, frames: a.length};
    }, [previewURL, {project, audio_asset: sequenceSample.id}, kept.sample_rate]);
    measurements.preview_vs_saved = difference;
    check('the saved sequence equals the heard preview within PCM24', difference.most !== undefined && difference.most <= 3e-7, JSON.stringify(difference));
    check('the lanes continue on the kept Recording', (await laneIds()).join() === ['source', 'sequence', melodyLane, variationLane].join()
      && /Original Recording · kept/.test(await laneHead('source').textContent()) && await page.click(`${lab} [data-lab-lane=sequence]`).then(() => text(`${header} [data-lab=save]`)).then(label => /Saved/.test(label)),
      `${await laneIds()} · ${await laneHead('source').textContent()} · ${await text(`${header} [data-lab=save]`)}`);
    const checksum = kept.sha256, originalSha = kept.original_sha256;
    await shot('kept');

    // ---- Audio to Sound through Core: a pitch shift of the saved sequence previews as a lane, then saves as a Sample.
    await page.click(`${lab} [data-lab-lane=sequence]`);
    await transform('sound');
    await page.selectOption(`${inspector} [data-sample-form=add-step] [name=operation]`, 'pitch-shift');
    await page.fill(`${inspector} [data-sample-form=add-step] [name=semitones]`, '5').catch(() => {});
    await page.click(`${inspector} [data-sample-form=add-step] button`);
    const coreFrom = requests.length, registered = (await call('audio_list', {project_id: project})).length;
    await page.click(`${inspector} [data-lab=run-sound]`);
    await waitStatus(/Preview added|not/);
    const soundLane = (await laneIds()).find(id => ![...['source', 'sequence', melodyLane, variationLane]].includes(id));
    check('the Core preview becomes a lane below the sequence', Boolean(soundLane) && /Preview/.test(await laneHead(soundLane).textContent()), await status());
    check('the preview ran in Core and registered nothing', operations(coreFrom).includes('audio_transform') && (await call('audio_list', {project_id: project})).length === registered);
    check('a pitch shift stays in sequence time', /Sequence time/.test(await text(inspector)) && !/length ×/.test(await text(inspector)));
    await page.fill(`${inspector} [data-sample-form=save-lane] [name=name]`, 'Whistle · up a fourth');
    await page.click(`${inspector} [data-sample-form=save-lane] button`);
    await waitStatus(/Saved Sample Whistle · up a fourth/);
    const upFourth = (await call('audio_list', {project_id: project})).find(item => item.name === 'Whistle · up a fourth');
    check('the saved transformation pins the Recording and the whole chain', upFourth && upFourth.source_asset === kept.id
      && upFourth.recipe.steps.map(step => step.op).join() === 'sequence,pitch-shift', JSON.stringify(upFourth?.recipe));
    await shot('sound');

    // ---- Optional detailed analysis (pYIN) of the kept original as an evidence lane.
    if (process.env.MIA_EVIDENCE !== '0') {
      await page.click(`${lab} [data-lab-lane=source]`);
      await transform('melody');
      await page.locator(`${inspector} details:has([data-lab=run-evidence]) summary`).click();
      await page.click(`${inspector} [data-lab=run-evidence]`);
      await waitStatus(/Analysis complete|failed|could not/i, 120000);
      check('the pYIN analysis appears as an evidence lane of the original', /Estimates/.test(await page.locator(`${lab} .lab-heads`).textContent())
        && /Analysis complete/.test(await status()), await status());
    }

    // ---- Lanes stay with their source and project; other projects start empty.
    other = (await call('create', {title: `Sample Lab other ${stamp}`, kind: 'composition', schema_version: 2})).project;
    const navigateFrom = requests.length;
    await page.goto(`${appURL}#lab?view=Sample&project=${other}`);
    await page.waitForSelector('.lab-empty');
    check('another project shows none of these lanes', (await page.locator(`${lab} [data-lab-lane]`).count()) === 0);
    await page.goto(`${appURL}#lab?view=Sample&project=${project}&asset=${kept.id}`);
    await page.waitForSelector(`${lab} [data-lab-lane="${soundLane}"]`, {timeout: 15000});
    check('returning restores the lanes of the Recording', (await laneIds()).includes(melodyLane));
    measurements.navigation_operations = operations(navigateFrom).length;

    // ---- Keyboard: Up and Down select lanes; the inspector follows.
    await page.click(`${lab} [data-lab-lane=source]`);
    await page.locator(`${lab} [data-edit-scroll]`).focus();
    await page.keyboard.press('ArrowDown');
    check('Down selects the next lane', (await selectedLane()) === 'sequence');
    await page.keyboard.press('ArrowUp');
    check('Up selects the previous lane', (await selectedLane()) === 'source' && /Whistle take/.test(await text(inspector)));

    // ---- Responsiveness and resources with several lanes: zoom, scroll, lane changes and scrubbing.
    const laneCount = (await laneIds()).length;
    measurements.lanes = laneCount;
    const heapBefore = await page.evaluate(() => { globalThis.gc?.(); return performance.memory?.usedJSHeapSize || 0; });
    const longBefore = await page.evaluate(() => globalThis.__longTasks.length);
    const interactFrom = requests.length;
    let t0 = Date.now();
    for (let i = 0; i < 6; i++) { await page.click(`${lab} [data-edit=zoom-in]`); await page.click(`${lab} [data-edit=zoom-out]`); }
    measurements.zoom_ms = Math.round((Date.now() - t0) / 12);
    t0 = Date.now();
    for (let i = 0; i < 10; i++) await page.locator(`${lab} [data-edit-scroll]`).evaluate((node, value) => { node.scrollLeft = value; node.dispatchEvent(new Event('scroll')); }, (i % 5) * 40);
    measurements.scroll_ms = Math.round((Date.now() - t0) / 10);
    await page.click(`${lab} [data-edit=fit]`);
    t0 = Date.now();
    const ids = await laneIds();
    for (let i = 0; i < 12; i++) await page.click(`${lab} [data-lab-lane="${ids[i % ids.length]}"]`);
    measurements.lane_select_ms = Math.round((Date.now() - t0) / 12);
    g = await geometry('source');
    t0 = Date.now();
    await page.mouse.move(g.x(.2), g.ruler);
    await page.mouse.down();
    for (let i = 0; i < 40; i++) await page.mouse.move(g.x(.2 + (i % 20) * .06), g.ruler);
    await page.mouse.up();
    measurements.scrub_move_ms = Math.round((Date.now() - t0) / 40 * 10) / 10;
    const heapAfter = await page.evaluate(() => { globalThis.gc?.(); return performance.memory?.usedJSHeapSize || 0; });
    const longTasks = (await page.evaluate(() => globalThis.__longTasks)).slice(longBefore);
    measurements.heap_mb = Math.round(heapAfter / 1e5) / 10;
    measurements.heap_growth_mb = Math.round((heapAfter - heapBefore) / 1e5) / 10;
    measurements.long_tasks = longTasks.length;
    measurements.longest_task_ms = Math.round(Math.max(0, ...longTasks));
    measurements.interaction_operations = operations(interactFrom).length;
    check('zoom, scroll, lane changes and scrubbing make no Core request', !operations(interactFrom).length, operations(interactFrom).join(' '));
    check('interaction with several lanes causes no long task over 100 ms', longTasks.every(value => value < 100), JSON.stringify(longTasks));
    check('memory stays bounded', heapAfter - heapBefore < 60e6, measurements.heap_growth_mb);

    // ---- Add the Recording to Studio as an Audio Clip.
    await page.click(`${lab} [data-lab-lane=source]`);
    await page.click(`${header} [data-lab=studio]`);
    await page.waitForSelector(`${inspector} [data-sample-form=place]`);
    await shot('studio');
    await page.click(`${inspector} [data-sample-form=place] button`);
    await page.waitForFunction(() => location.hash.startsWith('#studio'), null, {timeout: 15000});
    check('placing the Recording adds one Audio Clip and opens Studio', ((await inspect()).project.audio_clips || []).length === 1);

    const final = await call('audio_list', {project_id: project});
    const original = final.find(item => item.id === kept.id);
    check('the original Recording keeps its checksum and original bytes', original.sha256 === checksum && original.original_sha256 === originalSha);
    check('no request left the Mia origin', !foreign.length, foreign.join(' '));
    check('no page errors', !errors.length, errors.join(' | '));
  } catch (error) {
    results.push({name: 'unexpected failure', ok: false, detail: error.stack || error.message});
    if (screenshots) await page.screenshot({path: path.join(screenshots, `sample-lab-failure-${theme}.png`), fullPage: true}).catch(() => {});
  } finally {
    await browser.close();
    fs.rmSync(work, {recursive: true, force: true});
  }
  const failed = results.filter(item => !item.ok).length;
  console.log(JSON.stringify({viewport: `${width}x${height}`, theme, project, other, passed: results.length - failed, failed, measurements,
    results: results.filter(item => !item.ok || process.env.MIA_VERBOSE)}, null, 1));
  process.exit(failed ? 1 : 0);
}
main();
