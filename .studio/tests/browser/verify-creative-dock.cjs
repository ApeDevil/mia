// SPDX-License-Identifier: GPL-3.0-or-later
// Arrangement's creative dock (#65) browser check on original synthetic material. In an empty and a populated v2
// project: the Keyboard and Microphone actions, opening, resizing, collapsing and closing the lower dock with the
// arrangement and its inspector still visible; free keyboard capture and microphone takes (Chromium's fake capture
// device plays a synthetic hum) shown as drafts in the Draft lane at an insertion point chosen from a number, a Section
// selection or the lane; the draft placed through the Tempo Map (a tempo change inside the passage, positions checked
// against Core's time_convert); explicit Add as one revision and Undo for notes and for audio; tool switching and
// expanding to the full Keyboard and Sample Lab without losing a draft; project isolation; asking before a take is
// replaced or the page is left; Ctrl+Z inside the dock never editing the arrangement; the existing deep links; and no
// render, analysis or write before an explicit action. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-creative-dock.cjs
// It creates projects titled "Dock empty <time>" and "Dock song <time>".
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
const RIGHTS = {creator: 'Mia engineering fixture', source: 'Generated harmonic tone', acquired: '2026-01-01', method: 'original',
  evidence: 'Analytic fixture in test source', license: 'CC0-1.0', recording_rights: 'Original procedural signal',
  composition_rights: 'Original procedural signal', use: true, modify: true, commercial: true, redistribute: true};
// Operations that write, render, analyse or prepare: none may run before the artist asks for it.
const ACTIVE = /^(composition_apply|composition_undo|composition_redo|audio_clip_|audio_instrument_|render|analysis_run|melody_audition|live_instrument_prepare|time_convert|time_snap|section_|tempo_|clip_|pattern_|instrument_)/;

// A sung hum (220 Hz with two partials) for the fake microphone: 16-bit mono WAV at 48 kHz.
function hum(file, seconds = 6) {
  const rate = 48000, frames = rate * seconds, data = Buffer.alloc(44 + frames * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + frames * 2, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22); data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) {
    const t = i / rate, v = 0.25 * Math.sin(2 * Math.PI * 220 * t) + 0.08 * Math.sin(2 * Math.PI * 440 * t) + 0.04 * Math.sin(2 * Math.PI * 660 * t);
    data.writeInt16LE(Math.round(32767 * v), 44 + i * 2);
  }
  fs.writeFileSync(file, data);
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-dock-'));
  const fake = path.join(work, 'hum.wav');
  hum(fake);
  const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${fake}`, '--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.grantPermissions(['microphone'], {origin});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [], requests = [], foreign = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409)/.test(message.text())) errors.push(message.text()); });
  context.on('request', request => {
    const url = new URL(request.url());
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== origin) foreign.push(request.url());
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    requests.push({path: url.pathname, operation});
  });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const importTone = (project, name) => page.evaluate(async ([project, name, rights]) => {
    const rate = 48000, frames = Math.round(1.4 * rate);
    const data = new DataView(new ArrayBuffer(44 + frames * 2));
    const text = (o, s) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
    text(0, 'RIFF'); data.setUint32(4, 36 + frames * 2, true); text(8, 'WAVEfmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true);
    data.setUint16(22, 1, true); data.setUint32(24, rate, true); data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
    text(36, 'data'); data.setUint32(40, frames * 2, true);
    for (let i = 0; i < frames; i++) { const t = i / rate; data.setInt16(44 + i * 2, Math.round(0.5 * 32767 * Math.min(1, t / 0.003) * Math.exp(-2 * t) * Math.sin(2 * Math.PI * 440 * t)), true); }
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch(`/api/audio-import?project=${encodeURIComponent(project)}`, {method: 'POST', body: data.buffer,
      headers: {'Content-Type': 'application/octet-stream', 'X-Mia-Token': token, 'X-Mia-Audio-Metadata': encodeURIComponent(JSON.stringify({filename: `${name}.wav`, rights, name}))}});
    const body = await response.json();
    if (!response.ok) throw new Error(`import: ${body.error}`);
    return body.result;
  }, [project, name, RIGHTS]);
  let project;
  const inspect = (id = project) => call('composition_inspect', {project_id: id});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  const dock = () => page.evaluate(() => globalThis.miaDockProbe.state());
  const D = '#creative-dock';
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const opsSince = from => requests.slice(from).filter(r => r.path === '/api/operation').map(r => r.operation);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `dock-${width}x${height}-${theme}-${name}.png`)});
  };
  const open = async id => {
    await page.goto(`${appURL}#studio?view=Arrangement&project=${id}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.waitForSelector('[data-action=creative-dock][data-value=keyboard]');
  };
  const enable = async () => {
    if ((await page.locator(`${D} [data-kb-mode]`).getAttribute('data-kb-mode')) !== 'on') await page.click(`${D} [data-kb=toggle]`);
    await page.waitForSelector(`${D} [data-kb-mode=on]`);
  };
  const play = async (codes, hold = 160, gap = 120) => {
    for (const code of codes) { await page.keyboard.down(code); await settle(hold); await page.keyboard.up(code); await settle(gap); }
  };
  const setInsert = async beat => {
    await page.fill(`${D} input[name=dock-insert]`, String(beat));
    await page.dispatchEvent(`${D} input[name=dock-insert]`, 'change');
    await page.waitForFunction(b => Math.abs(globalThis.miaDockProbe.state().anchor - b) < 1e-9, beat);
  };
  const box = selector => page.locator(selector).first().boundingBox();

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:studio-layout'); });
    const stamp = new Date().toISOString().slice(11, 19);

    // ---- An empty project ---------------------------------------------------------------------------------
    const empty = (await call('create', {title: `Dock empty ${stamp}`, kind: 'composition', schema_version: 2})).project;
    project = empty;
    const emptyBefore = await inspect();
    await open(empty);
    const actions = await page.$$eval('#tool-row .dock-action', nodes => nodes.map(n => ({value: n.dataset.value, label: n.textContent.trim(),
      shown: n.querySelector('.label-text').getBoundingClientRect().width > 1, icon: Boolean(n.querySelector('svg.icon')), pressed: n.getAttribute('aria-expanded')})));
    check('Arrangement offers LYNXtone, Voice, Beat Maker and Bass actions with icon and label', actions.map(a => a.label).join() === 'LYNXtone,Voice,Beat Maker,Bass'
      && actions.every(a => a.icon && a.pressed === 'false') && (width <= 880 || actions.every(a => a.shown)), JSON.stringify(actions));
    check('a closed dock adds no Draft lane or panel', !(await page.$(D)) && !(await page.$('#draft-row')));
    await shot('closed');
    let mark = requests.length;
    const arrangementBefore = await box('#arrangement-scroll');
    await page.click('[data-action=creative-dock][data-value=keyboard]');
    await page.waitForSelector(`${D} [data-kb-main] [data-kb-surface]`);
    await page.waitForSelector('#draft-row');
    const arrangementOpen = await box('#arrangement-scroll'), dockBox = await box(D);
    check('the Keyboard opens in the lower dock with the arrangement still visible', arrangementOpen.height >= 110 && dockBox.y >= arrangementOpen.y + arrangementOpen.height - 2
      && dockBox.height >= 150, JSON.stringify({arrangementBefore, arrangementOpen, dockBox}));
    check('the inspector keeps the project and selection context', (await page.textContent('#inspector')).includes(`Dock empty ${stamp}`)
      && !(await page.$('#inspector [data-kb-inspector]')));
    check('the dock reuses the Keyboard panel itself (one keyboard, one toolbar)', (await page.$$('[data-kb-main]')).length === 1 && (await page.$$('.kb-toolbar')).length === 1
      && (await page.$$('#transport, .transport')).length <= 1);
    check('the Draft lane names itself and an insertion marker shows the insertion point', (await page.textContent('#draft-row .draft-head')).includes('Not in the project')
      && Boolean(await page.$('#insertion-marker')));
    check('opening the dock renders, analyses and writes nothing', !opsSince(mark).some(op => ACTIVE.test(op)), JSON.stringify(opsSince(mark)));
    check('the action shows the open tool', await page.getAttribute('.dock-action[data-value=keyboard]', 'aria-expanded') === 'true');

    // Resize and collapse.
    const handle = await box('#tool-row > [data-resize=creative]');
    await page.mouse.move(handle.x + 200, handle.y + 2);
    await page.mouse.down(); await page.mouse.move(handle.x + 200, handle.y - 90, {steps: 5}); await page.mouse.up();
    const resized = await box(D);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('mia:studio-layout')));
    check('dragging the handle resizes the dock and remembers the proportion for this tool', resized.height > dockBox.height + 40 && stored?.shares?.keyboard < 0.4,
      JSON.stringify({before: dockBox.height, after: resized.height, stored}));
    await page.click(`${D} [data-dock=collapse]`);
    await page.waitForSelector(`${D}.collapsed`);
    const collapsed = await box(D);
    check('collapsing keeps only the dock bar and releases the keys', collapsed.height < 110 && !(await page.isVisible(`${D} [data-dock-body]`)) && !(await page.evaluate(() => globalThis.miaKeyboardProbe.held().length)),
      JSON.stringify(collapsed));
    await page.click(`${D} [data-dock=collapse]`);
    await page.waitForSelector(`${D}:not(.collapsed) [data-kb-surface]`);

    // Free keyboard capture in the empty project: a draft at the chosen insertion point, nothing written.
    await setInsert(4);
    const markerLeft = await page.$eval('#insertion-marker', n => parseFloat(n.style.left));
    const beats = (await inspect()).project.beats;
    check('the insertion point moves the marker through the arrangement', Math.abs(markerLeft - 100 * Math.min(4, beats) / beats) < 0.01, `${markerLeft} of ${beats} beats`);
    await page.click(`${D} [data-kb=capture-start]`);
    await page.waitForSelector(`${D} [data-kb-recording]`);
    await page.waitForSelector('#draft-lane [data-draft=keyboard][data-draft-state=recording]');
    await play(['KeyA', 'KeyH']);
    await page.click(`${D} [data-kb=capture-stop]`);
    await page.waitForSelector('#draft-lane [data-draft=keyboard][data-draft-state=ready]');
    const emptyDraft = (await dock()).keyboard;
    check('a free capture becomes a keyboard draft at the insertion point', emptyDraft.state === 'ready' && emptyDraft.count === 2 && emptyDraft.anchor === 4, JSON.stringify(emptyDraft));
    check('an empty project explains what the notes need before they can be added', /no Instrument that can play these notes/.test(await page.textContent(`${D} [data-kb-transfer]`)));
    check('capturing in the empty project wrote nothing', (await inspect()).revision === emptyBefore.revision);
    await shot('empty-keyboard');

    // ---- A populated project with a tempo change ---------------------------------------------------------
    const song = (await call('create', {title: `Dock song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    project = song;
    const tone = await importTone(song, 'Whistle');
    const whistle = (await act('audio_instrument_create', {asset_id: tone.id, expected: tone.sha256, name: 'Whistle', sample_pitch: {mode: 'chromatic', root_key: 69, tune_cents: 0}})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: whistle, changes: {name: 'Whistle line'}})).changed.id;
    await act('section_append', {name: 'Verse', duration: 16});
    await act('section_append', {name: 'Chorus', duration: 16});
    await act('tempo_point_set', {beat: 12, bpm: 90});
    const songBefore = await inspect();
    mark = requests.length;
    await open(song);
    await page.waitForSelector(`${D} [data-kb-surface]`);
    let state = await dock();
    check('another project shows neither draft of the first (project isolation)', state.project === song && !state.keyboard && !(await page.$('#draft-lane [data-draft]')), JSON.stringify(state));

    // Insertion point from the arrangement selection: the Chorus section.
    const chorus = songBefore.project.sections.findIndex(s => s.name === 'Chorus');
    await page.click(`.section-marker[data-value="${chorus}"]`);
    await page.waitForSelector(`${D} [data-dock=insert-selection]:not([disabled])`);
    await page.click(`${D} [data-dock=insert-selection]`);
    await page.waitForFunction(b => globalThis.miaDockProbe.state().anchor === b, songBefore.project.sections[chorus].start, {timeout: 5000})
      .catch(async error => { throw new Error(`${error.message} ${JSON.stringify(await dock())} ${JSON.stringify(songBefore.project.sections)}`); });
    check('Selection sets the insertion point to the selected Section start', (await dock()).anchor === songBefore.project.sections[chorus].start);
    // A click in the Draft lane sets it too (to the nearest beat). Where the inspector overlays the workspace, it is
    // closed first so the lane is reachable.
    if (await page.evaluate(() => { const i = document.getElementById('inspector'), a = document.getElementById('arrangement-scroll').getBoundingClientRect();
      return !i.hidden && i.getBoundingClientRect().left < a.right - 4; })) await page.click('#inspector-toggle');
    await page.locator('#draft-lane').scrollIntoViewIfNeeded();
    const lane = await box('#draft-lane');
    await page.mouse.click(lane.x + lane.width * 10.2 / songBefore.project.beats, lane.y + lane.height - 4);
    await page.waitForFunction(() => globalThis.miaDockProbe.state().anchor === 10);
    check('a click in the Draft lane sets the insertion point to the nearest beat', (await dock()).anchor === 10);

    // Capture across the tempo change (120 BPM to 90 BPM at beat 12): starting at beat 10 = 5 s.
    await page.click(`${D} [data-kb=capture-start]`);
    await page.waitForSelector(`${D} [data-kb-recording]`);
    await enable();
    await play(['KeyA', 'KeyE', 'KeyH', 'KeyL'], 220, 260);
    await page.click(`${D} [data-kb=capture-stop]`);
    await page.waitForSelector('#draft-lane [data-draft=keyboard][data-draft-state=ready]');
    const draft = (await dock()).keyboard;
    check('the song capture is a draft of four notes at beat 10', draft.count === 4 && draft.anchor === 10, JSON.stringify(draft));
    const ghost = await page.$eval('#draft-lane [data-draft=keyboard]', n => ({at: parseFloat(n.style.getPropertyValue('--at')), length: parseFloat(n.style.getPropertyValue('--length'))}));
    const truth = (await call('time_convert', {project_id: song, revision: songBefore.revision, positions: [{beat: 10}]})).positions[0];
    const lastEnd = Math.max(...draft.notes.map(n => n.offset), draft.seconds);   // the capture's length, to Stop
    const endBeat = (await call('time_convert', {project_id: song, revision: songBefore.revision, positions: [{seconds: truth.seconds + lastEnd}]})).positions[0].beat;
    check('the ghost spans the draft through the Tempo Map', Math.abs(ghost.at - 100 * 10 / songBefore.project.beats) < 1e-6
      && Math.abs(ghost.length - 100 * (endBeat - 10) / songBefore.project.beats) < 0.05 && endBeat > 12, JSON.stringify({ghost, endBeat}));
    check('playing, capturing and drawing the draft wrote nothing', (await inspect()).revision === songBefore.revision && !opsSince(mark).some(op => /^(composition_apply|composition_undo|audio_clip_add|render|analysis_run|melody_audition)/.test(op)), JSON.stringify(opsSince(mark)));

    // Prepare and Add: the exact target and positions, then one revision and Undo.
    await page.keyboard.press('Escape');
    await page.waitForSelector(`${D} [data-kb-form=prepare]`);
    await page.selectOption(`${D} [data-kb-form=prepare] select[name=target]`, `track:${track}`);
    check('the placement form follows the insertion point', Number(await page.inputValue(`${D} [data-kb-form=prepare] input[name=anchor]`)) === 10);
    await page.click(`${D} [data-kb-form=prepare] button`);
    await page.waitForSelector(`${D} [data-kb-plan]`);
    const planText = await page.textContent(`${D} [data-kb-plan]`);
    const plan = (await dock()).keyboard.plan;
    const firstTruth = (await call('time_convert', {project_id: song, revision: songBefore.revision, positions: [{seconds: truth.seconds + draft.notes[0].onset}]})).positions[0].beat;
    check('the prepared plan names the exact target, Instrument and revision', /Track Whistle line/.test(planText) && /Plays on: Whistle/.test(planText) && plan.revision === songBefore.revision, planText);
    check('the plan positions are Core\'s Tempo Map conversion', Math.abs(plan.first - firstTruth) < 1e-3 && plan.last > 12, JSON.stringify({plan, firstTruth}));
    await page.waitForSelector('#draft-lane [data-draft=keyboard][data-draft-state=prepared]');
    mark = requests.length;
    await page.click(`${D} [data-kb=commit]`);
    await page.waitForSelector(`${D} [data-kb-added]`);
    const afterAdd = await inspect();
    check('Add writes one revision with one Pattern and one Clip at the insertion point', afterAdd.project.revision === songBefore.project.revision + 1
      && afterAdd.project.clips.length === songBefore.project.clips.length + 1 && opsSince(mark).filter(op => op === 'composition_apply').length === 1
      && afterAdd.project.clips.some(c => c.track === track && Math.abs(c.start - 10) < 1e-6), JSON.stringify(afterAdd.project.clips));
    check('the Arrangement shows the added Clip while the dock stays open', await page.isVisible(`.track-lane[data-track="${track}"] .music-block`) && await page.isVisible(`${D} [data-kb-added]`));
    // Ctrl+Z inside the dock never undoes the arrangement.
    await page.focus(`${D} [data-dock=insert-playhead]`).catch(() => page.focus(`${D} input[name=dock-insert]`));
    await page.focus(`${D} [data-dock=collapse]`);
    await page.keyboard.press('Control+z');
    await settle(400);
    check('Ctrl+Z inside the dock leaves the arrangement unchanged', (await inspect()).revision === afterAdd.revision);
    await page.click(`${D} [data-kb=undo]`);
    await page.waitForFunction(() => !document.querySelector('#creative-dock [data-kb-added]'));
    const afterUndo = await inspect();
    check('Undo restores the previous arrangement as a new revision', afterUndo.project.clips.length === songBefore.project.clips.length && afterUndo.project.revision === songBefore.project.revision + 2);

    // Switching tools while capturing stops and keeps the capture.
    await page.click(`${D} [data-kb=capture-start]`);
    await enable();
    await play(['KeyA']);
    await page.click(`[data-action=creative-dock][data-value=microphone]`);
    await page.waitForSelector(`${D} [data-dock-recorder] [data-take=start]`);
    state = await dock();
    check('switching to the Microphone stops the keyboard capture and keeps it', state.tool === 'microphone' && state.keyboard?.state === 'ready' && state.keyboard.count === 1
      && !(await page.evaluate(() => globalThis.miaKeyboardProbe.recording())), JSON.stringify(state.keyboard));

    // ---- The microphone -------------------------------------------------------------------------------------
    await setInsert(20);
    mark = requests.length;
    await page.click(`${D} [data-dock-recorder] [data-take=start]`);
    await page.waitForSelector(`${D} [data-dock-recorder] [data-take=stop]`);
    await settle(1500);
    await page.click(`${D} [data-dock-recorder] [data-take=stop]`);
    await page.waitForSelector(`${D} [data-dock-take=ready]`);
    await page.waitForSelector('#draft-lane [data-draft=microphone]');
    state = await dock();
    check('a microphone take becomes a draft at the insertion point', state.microphone && state.microphone.seconds > 1 && state.microphone.project === song && state.unkept, JSON.stringify(state));
    check('recording a take wrote and analysed nothing', !opsSince(mark).some(op => ACTIVE.test(op)) && !requests.slice(mark).some(r => r.path === '/api/audio-import'), JSON.stringify(opsSince(mark)));
    const micGhost = await page.$eval('#draft-lane [data-draft=microphone]', n => parseFloat(n.style.getPropertyValue('--at')));
    check('the take ghost starts at the insertion point', Math.abs(micGhost - 100 * 20 / songBefore.project.beats) < 1e-6, micGhost);
    await page.click(`${D} [data-dock=mic-listen]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.context()?.kind === 'Audition');
    check('Listen plays the take on the shared transport as an audition, not the arrangement', (await page.evaluate(() => globalThis.miaPlaybackProbe.context())).kind === 'Audition');
    await page.click(`${D} [data-dock-recorder] [data-take=start]`);
    await page.waitForSelector(`${D} .take-confirm`);
    check('Record again asks before replacing the unkept take', (await page.textContent(`${D} .take-confirm`)).includes('replaces the unkept take'));
    await page.click(`${D} [data-dock=mic-keep]`);
    check('keeping the take leaves it in place', (await dock()).microphone?.seconds === state.microphone.seconds && !(await page.$(`${D} .take-confirm`)));
    await shot('microphone');
    // Add to Arrangement: the Recording import, then one composition_apply at the insertion point.
    check('the add plan names the target and position, and its documentation the registration', /new Audio Track/.test(await page.textContent(`${D} [data-dock-mic-plan]`))
      && await page.getAttribute(`${D} [data-dock-mic-plan]`, 'data-doc') === 'dock.keep-take');
    mark = requests.length;
    const micBefore = await inspect();
    await page.click(`${D} [data-take-form=keep] button.primary`);
    await page.waitForSelector(`${D} [data-dock-added]`, {timeout: 30000});
    const micAfter = await inspect();
    const recordings = await call('audio_list', {project_id: song});
    const placed = micAfter.project.audio_clips.find(c => Math.abs(c.start - 20) < 1e-9);
    check('Add to Arrangement registers the take and places one Audio Clip as one revision', placed && micAfter.project.revision === micBefore.project.revision + 1
      && recordings.some(r => r.id === placed.asset) && requests.slice(mark).filter(r => r.path === '/api/audio-import').length === 1
      && opsSince(mark).filter(op => op === 'composition_apply').length === 1, JSON.stringify(micAfter.project.audio_clips));
    check('the draft lane no longer shows the kept take', !(await page.$('#draft-lane [data-draft=microphone]')) && !(await dock()).unkept);
    await page.click(`${D} [data-dock=mic-undo]`);
    await page.waitForFunction(() => !document.querySelector('#creative-dock [data-dock-added]'));
    const micUndone = await inspect();
    check('Undo removes the Audio Clip and keeps the Recording', !(micUndone.project.audio_clips || []).length && (await call('audio_list', {project_id: song})).some(r => r.id === placed.asset));

    // Expand to Sample Lab with a new take, and back: the take survives.
    await page.click(`${D} [data-dock-recorder] [data-take=start]`);
    await page.waitForSelector(`${D} [data-dock-recorder] [data-take=stop]`);
    await settle(900);
    await page.click(`${D} [data-dock-recorder] [data-take=stop]`);
    await page.waitForSelector(`${D} [data-dock-take=ready]`);
    await page.click(`${D} .creative-dock-bar [data-dock=expand]`);
    await page.waitForFunction(() => location.hash.startsWith('#lab') && location.hash.includes('view=Sample'));
    await page.waitForSelector('[data-lab-timeline]:not([hidden])', {timeout: 20000});
    check('Sample Lab opens the dock\'s take for editing, melody and Instrument workflows', await page.isVisible('[data-lab-timeline]') && !(await page.$(D)));
    await page.goBack();
    await page.waitForSelector(`${D} [data-dock-take=ready]`, {timeout: 20000});
    check('back in Arrangement the take is still a draft', (await dock()).unkept && Boolean(await page.$('#draft-lane [data-draft=microphone]')));

    // Expand the Keyboard: the full workspace has the same capture.
    await page.click(`[data-action=creative-dock][data-value=keyboard]`);
    await page.waitForSelector(`${D} [data-kb-surface]`);
    await page.click(`${D} .creative-dock-bar [data-dock=expand]`);
    await page.waitForSelector('#inspector [data-kb-inspector]');
    const full = await page.evaluate(() => globalThis.miaKeyboardProbe.take());
    check('the full Keyboard continues the dock\'s capture', full && full.notes?.length === 1, JSON.stringify(full?.notes));
    check('the full Keyboard shows the keyboard profile in the inspector', Boolean(await page.$('#inspector [data-kb-inspector]')) && Boolean(await page.$('.studio-center.tool-focused')));
    // Old deep links arrive in the Arrangement.
    await page.goto(`${appURL}#studio?view=Editor&project=${song}`);
    await page.waitForSelector('#detail-dock:not([hidden])');
    check('an old Editor link opens the detail editor in the Arrangement', /view=Arrangement/.test(await page.evaluate(() => location.hash)));
    check('the Clip Editor takes the bottom panel: the tool closes, its capture stays in the page', !(await dock()).open && Boolean((await dock()).keyboard));
    await open(song);
    await page.click(`[data-action=creative-dock][data-value=keyboard]`);
    await page.waitForSelector(`${D} [data-kb-surface]`);
    check('the tool reopens with its capture', (await dock()).open && (await dock()).tool === 'keyboard' && Boolean((await dock()).keyboard));

    // Close: the drafts stay in this page; leaving asks first.
    await page.click(`${D} [data-dock=close]`);
    await page.waitForFunction(() => !document.getElementById('creative-dock') && !document.getElementById('draft-row'));
    check('Close removes the dock and the Draft lane', !(await page.$('#draft-lane')));
    let asked = false;
    page.on('dialog', async dialog => { asked = dialog.type() === 'beforeunload'; await dialog.dismiss(); });
    await page.close({runBeforeUnload: true});
    await new Promise(r => setTimeout(r, 800));
    check('leaving the page with an unkept draft asks first', asked);
    check('no page errors', !errors.length, errors.join(' | '));
    check('no foreign requests', !foreign.length, foreign.join(' '));
  } finally {
    await browser.close();
    fs.rmSync(work, {recursive: true, force: true});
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
