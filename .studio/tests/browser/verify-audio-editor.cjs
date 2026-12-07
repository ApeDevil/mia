// SPDX-License-Identifier: GPL-3.0-or-later
// Audio Editor (#33) browser check, end to end on a synthetic microphone take. Chromium's fake capture device plays a
// whistled melody (C6, E6, a wrong F#6, G6, repeating every 2 s) as the microphone; no real microphone or private
// audio is involved. Covers: playback controls of the edited sequence and the original through the shared transport,
// ruler seek and playhead scrubbing, range selection and removal of the wrong note (leaving silence, then closing the
// gap), split at the playhead, moving and duplicating slices, refused overlap, undo/redo, loop audition, no Core
// request and no transcription code during recording and editing, a draft that survives leaving Sample Lab, Melody to
// notes on the edited sequence (not the source) with a stale result after another edit, adding the notes to an
// existing Instrument, keeping the take with a named edited derivative that matches the preview within PCM24, the
// original unchanged, and bounded long tasks and memory during repeated edits and scrubbing. Run against a disposable
// workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-audio-editor.cjs
// It creates a project titled "Audio editor <time>".
const fs = require('node:fs');
const os = require('node:os');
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
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-editor-'));
  const melodyFile = wav(path.join(work, 'whistle.wav'), 6, whistle);
  const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${melodyFile}`, '--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.grantPermissions(['microphone'], {origin});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  // Long tasks of the page, to bound the cost of gestures.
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
  const recorder = '[data-take-recorder]', editor = '[data-audio-editor]', panel = '[data-melody-panel]';
  const probe = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaPlaybackProbe[name](...args), [name, args]);
  const summary = () => page.locator(`${editor} [data-edit-summary]`).textContent();
  const editMessage = () => page.locator(`${editor} [data-edit-message]`).textContent();
  const slices = async () => Number((await summary()).match(/^(\d+) slice/)[1]);
  const editedSeconds = async () => { const [, m, s] = (await summary()).match(/(\d+):(\d+\.\d+) edited/); return Number(m) * 60 + Number(s); };
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator(editor).screenshot({path: path.join(screenshots, `editor-${width}x${height}-${theme}-${name}.png`)});
  };
  // The view's mapping from the waveform's data attributes: frame = (scroll + x) × scale.
  const geometry = async () => {
    const svg = page.locator(`${editor} [data-edit-svg]`);
    await svg.scrollIntoViewIfNeeded();
    const box = await svg.boundingBox();
    const data = await svg.evaluate(node => ({scale: Number(node.dataset.scale), scroll: Number(node.dataset.scroll), rate: Number(node.dataset.rate)}));
    return {...data, box, x: seconds => box.x + seconds * data.rate / data.scale - data.scroll, lane: box.y + 80, ruler: box.y + 10};
  };
  const operations = since => requests.slice(since).filter(r => r.path.startsWith('/api/operation')).map(r => r.operation);
  const melodyCode = () => requests.filter(item => /^\/melody-(transcriber|plan|worker)\.js$/.test(item.path));
  const notes = async () => {
    const names = await page.locator(`${panel} [data-melody-row] td:nth-child(2)`).allTextContents();
    const starts = (await page.locator(`${panel} [data-melody-row] td:nth-child(3)`).allTextContents()).map(text => parseFloat(text));
    const lengths = (await page.locator(`${panel} [data-melody-row] td:nth-child(4)`).allTextContents()).map(text => parseFloat(text));
    return names.map((name, i) => ({name, start: starts[i], end: starts[i] + lengths[i]}));
  };
  const transcribe = async () => {
    await page.click(`${panel} [data-melody=transcribe]`);
    await page.waitForSelector(`${panel} [data-melody-status]`, {timeout: 30000});
    return notes();
  };
  let project;
  const inspect = () => call('composition_inspect', {project_id: project});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    project = (await call('create', {title: `Audio editor ${new Date().toISOString().slice(11, 19)}`, kind: 'composition', schema_version: 2})).project;
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 1, binding: {policy: 'legato'}})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;
    await act('section_append', {name: 'Room', duration: 16});
    await page.goto(`${appURL}#lab?view=Sample&project=${project}`);
    await page.waitForSelector(`${recorder}:not([hidden]) h2`);
    check('the editor waits for a take or Recording', await page.locator(editor).isHidden());

    // ---- Record a take with a wrong note in it. Recording and editing make no Core request and load no analyzer.
    const quiet = requests.length;
    await page.click(`${recorder} [data-take=start]`);
    await page.waitForSelector(`${recorder} [data-take=stop]`, {timeout: 10000});
    await page.waitForTimeout(2150);
    await page.click(`${recorder} [data-take=stop]`);
    const stoppedAt = Date.now();
    await page.waitForSelector(`${editor}:not([hidden]) [data-edit-svg] [data-edit-slice]`);
    check('a finished take opens in the Audio Editor', (await summary()).startsWith('1 slice') && (await summary()).includes('unedited'));
    check('the editor names the source and says the take never changes', /Microphone take \(not kept yet\).*the take itself never changes/s.test(await page.locator(editor).textContent()));
    check('the editor explains the draft lifecycle', /reloading or closing the page discards them/.test(await page.locator(editor).textContent()));
    await shot('take');

    // ---- 1. Playback: discoverable controls, the audible source named, the playhead and time moving with it.
    await page.click(`${editor} [data-edit=play]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active());
    measurements.stop_to_edited_audition_ms = Date.now() - stoppedAt;
    check('Play edited plays the edited sequence through the shared transport', (await page.locator('#playing').textContent()).endsWith('edited sequence')
      && (await page.evaluate(() => document.getElementById('player').src)).startsWith('blob:'));
    check('the transport names the editor as the audible source', (await page.locator('#playback-kind').textContent()).startsWith('Audio editor'));
    await page.waitForTimeout(500);
    const [shown, audibleNow] = [await page.locator(`${editor} [data-edit-time]`).textContent(), await probe('time')];
    const shownSeconds = parseFloat(shown.split(':')[1]);
    check('the editor time follows the audible position', Math.abs(shownSeconds - audibleNow) < .15, `${shown} ${audibleNow}`);
    check('the audible source is identified in the editor', (await page.locator(`${editor} [data-edit-audible]`).textContent()) === 'Playing · edited sequence');
    let g = await geometry();
    // Read the drawn playhead and the audible time in the same frame.
    const [headX, heard] = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() =>
      resolve([document.querySelector('[data-audio-editor] [data-edit-playhead]').getAttribute('transform'), globalThis.miaPlaybackProbe.time()])))));
    const expectedX = heard * g.rate / g.scale - g.scroll;
    check('the playhead is drawn at the audible position', Math.abs(parseFloat(headX.match(/translate\(([-\d.]+)/)[1]) - expectedX) < 12, `${headX} ${expectedX}`);
    await page.click(`${editor} [data-edit=play]`);
    check('Pause pauses', !(await probe('active')) && (await page.locator(`${editor} [data-edit-audible]`).textContent()).startsWith('Paused'));
    await page.click(`${editor} [data-edit=stop]`);
    check('Stop returns to the start', (await probe('time')) === 0);
    await page.click(`${editor} [data-edit=original]`);
    await page.waitForFunction(() => document.getElementById('playing').textContent.endsWith('original'));
    check('Play original plays the unedited source and shows it', (await page.locator(`${editor} [data-edit-view]`).inputValue()) === 'original');
    await page.click(`${editor} [data-edit=original]`);
    await page.selectOption(`${editor} [data-edit-view]`, 'edited');

    // Seek by clicking the ruler; scrub by dragging it.
    await page.click(`${editor} [data-edit=play]`);
    await page.click(`${editor} [data-edit=play]`);
    g = await geometry();
    await page.mouse.click(g.x(1.0), g.ruler);
    check('clicking the ruler seeks the audible sequence', Math.abs((await probe('time')) - 1.0) < .02, await probe('time'));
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

    // ---- Find the wrong note by transcribing the take as recorded (an explicit request).
    check('no Core request and no analyzer while recording, playing and scrubbing', !operations(quiet).length && !melodyCode().length,
      `${operations(quiet)} ${melodyCode().map(r => r.path)}`);
    const recorded = await transcribe();
    const wrong = recorded.find(item => item.name === 'F♯6' || item.name === 'F#6' || item.name === 'Gb6' || item.name === 'G♭6');
    check('the take as recorded contains the wrong note', Boolean(wrong), JSON.stringify(recorded));
    measurements.recorded_notes = recorded.map(item => item.name).join(' ');

    // ---- 2. Remove it: select the range (range tool), remove leaving silence, undo, remove and close the gap.
    const before = await editedSeconds();
    const cut = [Math.max(0, wrong.start - .04), wrong.end + .04];
    await page.check(`${editor} [name=edit-tool][value=range]`);
    g = await geometry();
    await page.mouse.move(g.x(cut[0]), g.lane);
    await page.mouse.down();
    await page.mouse.move(g.x((cut[0] + cut[1]) / 2), g.lane, {steps: 4});
    await page.mouse.move(g.x(cut[1]), g.lane, {steps: 4});
    await page.mouse.up();
    check('dragging selects a range', (await summary()).includes('range') && (await page.locator(`${editor} [data-edit-range]`).count()) === 1);
    await page.click(`${editor} [data-edit=remove]`);
    check('Remove leaves silence where the range was', (await slices()) === 2 && (await summary()).includes('of silence in gaps')
      && Math.abs((await editedSeconds()) - before) < .002, await summary());
    await page.keyboard.press('Control+z');
    check('Undo restores the unedited sequence', (await slices()) === 1 && (await summary()).includes('unedited'), await summary());
    await page.keyboard.press('Control+Shift+z');
    check('Redo reapplies the removal', (await slices()) === 2);
    await page.click(`${editor} [data-edit=close-gaps]`);
    const removed = before - await editedSeconds();
    check('Close gaps removes the silence exactly', Math.abs(removed - (cut[1] - cut[0])) < .025 && !(await summary()).includes('silence'), `${removed} ${cut}`);
    await shot('removed');

    // ---- Split at the playhead, move the second part later (a gap), duplicate the first part, refuse an overlap.
    g = await geometry();
    await page.check(`${editor} [name=edit-tool][value=move]`);
    const splitAt = Math.max(.2, wrong.start - .06 - .3);   // just before E6 of the first cycle, after the cut
    await page.mouse.click(g.x(splitAt), g.lane);
    await page.locator(`${editor} [data-edit-scroll]`).focus();
    await page.keyboard.press('s');
    check('S splits at the playhead', (await slices()) === 3, await summary());
    const firstStart = await page.locator(`${editor} [data-edit-form=slice] [name=at]`).inputValue();
    check('the new slice starts exactly at the playhead', Math.abs(Number(firstStart) - splitAt) < .005, `${firstStart} ${splitAt}`);
    // Move the slice after the cut (where G6 follows E6) 0.3 s later by dragging it.
    g = await geometry();
    const dragFrom = cut[0] + .2, total = await editedSeconds();
    await page.mouse.move(g.x(dragFrom), g.lane);
    await page.mouse.down();
    await page.mouse.move(g.x(dragFrom + .15), g.lane, {steps: 5});
    await page.mouse.move(g.x(dragFrom + .3), g.lane, {steps: 5});
    await page.mouse.up();
    check('dragging a slice moves it and leaves a gap', Math.abs((await editedSeconds()) - total - .3) < .02 && (await summary()).includes('silence'), await summary());
    const movedAt = Number(await page.locator(`${editor} [data-edit-form=slice] [name=at]`).inputValue());
    // Escape cancels a drag in progress.
    await page.mouse.move(g.x(movedAt + .2), g.lane);
    await page.mouse.down();
    await page.mouse.move(g.x(movedAt + .5), g.lane, {steps: 5});
    await page.keyboard.press('Escape');
    await page.mouse.up();
    check('Escape cancels a drag without an edit', Number(await page.locator(`${editor} [data-edit-form=slice] [name=at]`).inputValue()) === movedAt);
    // Select the first slice and duplicate it to the end.
    g = await geometry();
    await page.mouse.click(g.x(.05), g.lane);
    const withCopy = await editedSeconds();
    await page.keyboard.press('Control+d');
    check('Ctrl+D duplicates the selected slice at the end', (await slices()) === 4 && (await editedSeconds()) > withCopy + splitAt - .01, await summary());
    // Dragging the copy onto the first slice is refused.
    g = await geometry();
    const copyAt = Number(await page.locator(`${editor} [data-edit-form=slice] [name=at]`).inputValue());
    await page.mouse.move(g.x(copyAt + .05), g.lane);
    await page.mouse.down();
    await page.mouse.move(g.x(.5), g.lane, {steps: 6});
    check('an overlapping drag previews as refused', (await page.locator(`${editor} .editor-slice.refused`).count()) === 1);
    await page.mouse.up();
    check('an overlapping move is refused clearly', /cannot overlap/.test(await editMessage()) && (await slices()) === 4
      && Number(await page.locator(`${editor} [data-edit-form=slice] [name=at]`).inputValue()) === copyAt, await editMessage());
    // Precise numeric editing of the selected slice.
    await page.fill(`${editor} [data-edit-form=slice] [name=at]`, String((copyAt + .1).toFixed(3)));
    await page.click(`${editor} [data-edit-form=slice] button`);
    check('numeric editing moves the slice to the exact position', Number(await page.locator(`${editor} [data-edit-form=slice] [name=at]`).inputValue()) === Number((copyAt + .1).toFixed(3)));
    await page.keyboard.press('Control+z');
    check('Ctrl+Z after a form edit undoes it', Number(await page.locator(`${editor} [data-edit-form=slice] [name=at]`).inputValue()) === copyAt);
    await shot('arranged');

    // ---- Loop audition of the selected slice, then the edited sequence follows an edit while it plays.
    await page.click(`${editor} [data-edit=loop]`);
    await page.waitForFunction(() => document.getElementById('playing').textContent.includes('loop'));
    check('Loop selection repeats the selected slice', await page.evaluate(() => document.getElementById('player').loop)
      && (await page.locator(`${editor} [data-edit-audible]`).textContent()) === 'Playing · loop of the selection');
    await page.click(`${editor} [data-edit=play]`);
    await page.waitForFunction(() => document.getElementById('playing').textContent.endsWith('edited sequence') && globalThis.miaPlaybackProbe.active());
    check('Play edited ends the loop', !(await page.evaluate(() => document.getElementById('player').loop)));
    const keyBefore = (await probe('context')).key;
    await page.keyboard.press('Control+z');
    await page.waitForFunction(key => globalThis.miaPlaybackProbe.context()?.key !== key, keyBefore);
    check('an edit during playback reloads what is heard', (await page.locator(`${editor} [data-edit-audible]`).textContent()).endsWith('edited sequence'));
    await page.keyboard.press('Control+Shift+z');
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.context()?.key && true);
    await page.click(`${editor} [data-edit=stop]`);
    check('still no Core request or analysis request from editing', operations(quiet).filter(op => op !== 'composition_inspect').length === 0,
      operations(quiet).join(' '));

    // ---- The draft survives leaving Sample Lab in this page.
    const arranged = await summary();
    await page.goto(`${appURL}#studio?project=${project}`);
    await page.waitForTimeout(400);
    await page.goto(`${appURL}#lab?view=Sample&project=${project}`);
    await page.waitForSelector(`${editor}:not([hidden]) [data-edit-slice]`);
    check('the unkept take and its edits survive leaving Sample Lab', (await summary()) === arranged, `${await summary()} | ${arranged}`);
    check('undo history survives too', await page.locator(`${editor} [data-edit=undo]`).isEnabled());

    // ---- 3. Melody to notes analyses the edited sequence, not the source.
    check('Melody to notes offers the edited sequence and chooses it', (await page.locator(`${panel} [name=melody-source][value=edit]`).isChecked()));
    const edited = await transcribe();
    measurements.edited_notes = edited.map(item => item.name).join(' ');
    check('the edited sequence has no wrong note', !edited.some(item => /F.?6|G♭6|Gb6/.test(item.name)) && edited.length >= 4, measurements.edited_notes);
    check('the duplicated slice ends the melody again', edited.at(-1).name === recorded[0].name || edited.at(-1).start > edited.at(-2).start, measurements.edited_notes);
    const gapNote = edited.find(item => item.start > movedAt - .01);
    check('performed timing keeps the moved slice after its gap', gapNote && gapNote.start >= movedAt - .02, JSON.stringify(edited));
    // Another edit makes the result stale; undo makes it current again.
    await page.locator(`${editor} [data-edit-scroll]`).focus();
    await page.click(`${editor} [data-edit=close-gaps]`);
    await page.waitForSelector(`${panel} .take-warning`);
    check('an edit marks the transcription stale and hides Prepare', /earlier selection or edit/.test(await page.locator(panel).textContent())
      && (await page.locator(`${panel} [data-melody-form=prepare]`).count()) === 0);
    await page.click(`${editor} [data-edit=undo]`);
    await page.waitForSelector(`${panel} [data-melody-form=prepare]`);
    check('undo returns to the analysed sequence', (await page.locator(`${panel} .take-warning`).count()) === 0);
    await page.selectOption(`${panel} [name=target]`, `track:${track}`);
    await page.fill(`${panel} [name=anchor]`, '1');
    await page.fill(`${panel} [name=name]`, 'Edited whistle');
    await page.click(`${panel} [data-melody-form=prepare] button`);
    await page.waitForSelector(`${panel} [data-melody-plan]`);
    const revision = (await inspect()).revision;
    await page.click(`${panel} [data-melody=commit]`);
    await page.waitForFunction(() => /^(Added|Nothing was added)/.test(document.querySelector('[data-melody-message]')?.textContent || ''), null, {timeout: 15000});
    check('the notes are added after explicit confirmation', (await page.locator(`${panel} [data-melody-message]`).textContent()).startsWith('Added'));
    const after = await inspect();
    const pattern = after.project.patterns.find(item => item.name === 'Edited whistle');
    check('the Pattern names the edited sequence as its source', after.revision !== revision && pattern && /Audio Editor sequence/.test(pattern.description || ''),
      pattern?.description);

    // ---- Keep the take and a named derivative of the edits; the original is unchanged.
    await page.fill(`${recorder} [name=creator]`, 'Fixture artist');
    await page.check(`${recorder} [name=attest]`);
    check('the Keep form offers the edited sequence', await page.locator(`${recorder} [data-take-sequence]`).isVisible());
    await page.fill(`${recorder} [name=sequence_name]`, 'Whistle · edited');
    // The page-local preview of the edited sequence, as heard.
    await page.click(`${editor} [data-edit=play]`);
    await page.click(`${editor} [data-edit=play]`);
    const previewURL = await page.evaluate(() => document.getElementById('player').src);
    const keepFrom = requests.length;
    await page.click(`${recorder} [data-take-form=keep] > button:not([type])`);
    await page.waitForFunction(() => /Saved Sample|was not saved|not kept/.test(document.querySelector('[data-message]')?.textContent || '') ||
      /not kept/.test(document.querySelector('[data-take-message]')?.textContent || ''), null, {timeout: 30000});
    const status = await page.locator('[data-message]').textContent();
    check('keeping saves the take and the edited Sample', /Take kept.*Saved Sample Whistle · edited.*matches the edited preview within the PCM 24-bit encoding/.test(status), status);
    const assets = await call('audio_list', {project_id: project});
    const kept = assets.find(item => item.category === 'recording'), derived = assets.find(item => item.name === 'Whistle · edited');
    check('the derivative pins the kept Recording and its sequence', derived && derived.source_asset === kept.id && derived.source_sha256 === kept.sha256
      && derived.recipe.steps[0].op === 'sequence' && derived.method.endsWith('/sequence-v1') && derived.recipe.steps[0].placements.length === 4, JSON.stringify(derived?.recipe));
    check('keeping used the existing import and recipe operations', operations(keepFrom).includes('audio_transform') && requests.slice(keepFrom).some(r => r.path === '/api/audio-import'));
    const difference = await page.evaluate(async ([preview, query, rate]) => {
      const decode = async url => (await new OfflineAudioContext(1, 1, rate).decodeAudioData(await (await fetch(url)).arrayBuffer())).getChannelData(0);
      const [a, b] = await Promise.all([decode(preview), decode('/audio?' + new URLSearchParams(query))]);
      if (a.length !== b.length) return {length: [a.length, b.length]};
      let most = 0;
      for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i]));
      return {most, frames: a.length};
    }, [previewURL, {project, audio_asset: derived.id}, kept.sample_rate]);
    measurements.preview_vs_saved = difference;
    check('the saved derivative equals the heard preview within PCM24', difference.most !== undefined && difference.most <= 3e-7, JSON.stringify(difference));
    check('the editor continues on the kept Recording with the same edits', (await page.locator(`${editor} p.muted`).first().textContent()).includes(kept.name)
      && (await slices()) === 4);
    const checksum = kept.sha256, originalSha = kept.original_sha256;

    // ---- Edit the kept Recording further and save another version; the Recording never changes.
    await page.locator(`${editor} [data-edit-scroll]`).focus();
    await page.click(`${editor} [data-edit=close-gaps]`);
    await page.fill(`${editor} [data-edit-form=save] [name=name]`, 'Whistle · tight');
    await page.click(`${editor} [data-edit-form=save] button`);
    await page.waitForFunction(() => /Saved Sample|Nothing was saved/.test(document.querySelector('[data-edit-message]')?.textContent || ''), null, {timeout: 30000});
    check('a Recording\'s edits save as another named Sample', /Saved Sample Whistle · tight.*matches/.test(await editMessage()), await editMessage());
    const final = await call('audio_list', {project_id: project});
    const original = final.find(item => item.id === kept.id);
    check('the original Recording keeps its checksum and original bytes', original.sha256 === checksum && original.original_sha256 === originalSha);
    await call('audio_waveform', {project_id: project, asset_id: kept.id, expected: checksum, buckets: 8});
    check('the Sample Lab opens the new Sample for its Recipe and Instrument workflows', (await page.locator('[data-sample-body] h2').nth(1).textContent()) === 'Whistle · tight');

    // ---- Repeated edits and scrubbing stay bounded.
    const heapBefore = await page.evaluate(() => performance.memory?.usedJSHeapSize || 0);
    const longBefore = await page.evaluate(() => globalThis.__longTasks.length);
    const t0 = Date.now();
    g = await geometry();
    for (let i = 0; i < 15; i++) {
      await page.mouse.click(g.x(.1 + (i % 5) * .05), g.lane);
      await page.keyboard.press('Control+d');
      await page.keyboard.press('Control+z');
    }
    measurements.edit_cycle_ms = (Date.now() - t0) / 15;
    await page.mouse.move(g.x(.2), g.ruler);
    await page.mouse.down();
    for (let i = 0; i < 40; i++) await page.mouse.move(g.x(.2 + (i % 20) * .06), g.ruler);
    await page.mouse.up();
    const heapAfter = await page.evaluate(() => { globalThis.gc?.(); return performance.memory?.usedJSHeapSize || 0; });
    const longTasks = (await page.evaluate(() => globalThis.__longTasks)).slice(longBefore);
    measurements.heap_growth_mb = Math.round((heapAfter - heapBefore) / 1e5) / 10;
    measurements.long_tasks_during_edits = longTasks.length;
    measurements.longest_task_ms = Math.round(Math.max(0, ...longTasks));
    check('repeated edits and scrubbing cause no long tasks over 100 ms', longTasks.every(value => value < 100), JSON.stringify(longTasks));
    check('repeated edits keep memory bounded', heapAfter - heapBefore < 60e6, measurements.heap_growth_mb);
    await shot('recording');

    // ---- Discard releases: a new take's edits are dropped with it and playback of it stops.
    await page.click(`${recorder} [data-take=start]`);
    await page.waitForSelector(`${recorder} [data-take=stop]`, {timeout: 10000});
    await page.waitForTimeout(800);
    await page.click(`${recorder} [data-take=stop]`);
    await page.waitForSelector(`${recorder} [data-take=edit]`);
    await page.click(`${recorder} [data-take=edit]`);
    await page.waitForFunction(() => /not kept yet/.test(document.querySelector('[data-audio-editor] p.muted')?.textContent || ''));
    await page.click(`${editor} [data-edit=play]`);
    await page.click(`${recorder} [data-take=discard]`);
    check('discarding the take stops its playback and closes its editor', !(await probe('active')) &&
      !/not kept yet/.test(await page.locator(editor).textContent()));
    check('no request left the Mia origin', !foreign.length, foreign.join(' '));
    check('no page errors', !errors.length, errors.join(' | '));
  } catch (error) {
    results.push({name: 'unexpected failure', ok: false, detail: error.stack || error.message});
    if (screenshots) await page.screenshot({path: path.join(screenshots, `editor-failure-${theme}.png`), fullPage: true}).catch(() => {});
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
