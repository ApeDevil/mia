// SPDX-License-Identifier: GPL-3.0-or-later
// Creating in the Arrangement (issue 133) on synthetic projects: the + at a lane position and the Add row, the Voice and
// LYNXtone choice (Beat Maker: verify-beat-maker-arrangement.cjs), the creative dock opened at that position with the compatible Track, capture and Add through the
// existing revision-checked operations, Undo, cancel without edits, selection, transport, keyboard and focus, Docs mode
// and legacy projects. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-arrangement-create.cjs
// It creates projects titled "Create empty <time>", "Create song <time>" and "Create legacy <time>".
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
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const RIGHTS = {creator: 'Mia engineering fixture', source: 'Generated harmonic tone', acquired: '2026-01-01', method: 'original',
  evidence: 'Analytic fixture in test source', license: 'CC0-1.0', recording_rights: 'Original procedural signal',
  composition_rights: 'Original procedural signal', use: true, modify: true, commercial: true, redistribute: true};
const ACTIVE = /^(composition_apply|composition_undo|composition_redo|audio_clip_|audio_instrument_|render|analysis_run|melody_audition|live_instrument_prepare|time_convert|time_snap|section_|tempo_|clip_|pattern_|instrument_)/;

function hum(file, seconds = 6) {
  const rate = 48000, frames = rate * seconds, data = Buffer.alloc(44 + frames * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + frames * 2, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22); data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(32767 * 0.25 * Math.sin(2 * Math.PI * 220 * i / rate)), 44 + i * 2);
  fs.writeFileSync(file, data);
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-create-'));
  const fake = path.join(work, 'hum.wav');
  hum(fake);
  const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${fake}`, '--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.grantPermissions(['microphone'], {origin});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409)/.test(message.text())) errors.push(message.text()); });
  context.on('request', request => {
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    requests.push({path: new URL(request.url()).pathname, operation});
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
    await page.screenshot({path: path.join(screenshots, `create-${width}x${height}-${theme}-${name}.png`)});
  };
  const open = async id => {
    await page.goto(`${appURL}#studio?view=Arrangement&project=${id}`);
    await page.waitForSelector('#arrangement-scroll');
  };
  const box = selector => page.locator(selector).first().boundingBox();
  const menuItems = () => page.$$eval('.create-menu [role=menuitem]', nodes => nodes.map(n => ({tool: n.dataset.createTool, text: n.textContent.replace(/\s+/g, ' ').trim()})));
  const freeLane = async () => {
    if (await page.evaluate(() => { const i = document.getElementById('inspector'), a = document.getElementById('arrangement-scroll').getBoundingClientRect();
      return !i.hidden && i.getBoundingClientRect().left < a.right - 4; })) await page.click('#inspector-toggle');
  };
  const clickLaneAt = async (selector, beat, beats) => {
    await page.locator(selector).scrollIntoViewIfNeeded();
    const lane = await box(selector);
    const x = lane.x + lane.width * beat / beats, y = lane.y + lane.height - 5;
    await page.mouse.move(x, y, {steps: 3});
    await page.mouse.click(x, y);
    await page.waitForSelector('.create-menu');
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { localStorage.removeItem('mia:creative-dock'); localStorage.setItem('mia:snap', JSON.stringify('0')); });
    const stamp = new Date().toISOString().slice(11, 19);

    // ---- An empty project ---------------------------------------------------------------------------------
    project = (await call('create', {title: `Create empty ${stamp}`, kind: 'composition', schema_version: 2})).project;
    const emptyBefore = await inspect();
    await open(project);
    await freeLane();
    check('an empty arrangement offers the Add row with a visible + instead of a dead end',
      await page.isVisible('.create-row.empty-arrangement .create-lane .lane-create') && await page.isVisible('.create-row .create-head')
      && !(await page.textContent('#arrangement-scroll')).includes('no arranged tracks'));
    check('the Add row names its choices compactly', (await page.textContent('.create-row .create-head')).replace(/\s+/g, ' ').includes('Voice · LYNXtone'));
    const addRow = await box('.create-row'), scrollBox = await box('#arrangement-scroll');
    check('the Add row stays compact', addRow.height <= 110 && addRow.y < scrollBox.y + scrollBox.height, JSON.stringify(addRow));
    await shot('empty');

    let mark = requests.length;
    await clickLaneAt('.create-lane', 2.2, emptyBefore.project.beats);
    let items = await menuItems();
    check('clicking the empty lane opens the choice of Voice, LYNXtone and Beat Maker (issue 135)', items.map(i => i.tool).join() === 'microphone,keyboard,beats'
      && /Voice/.test(items[0].text) && /LYNXtone/.test(items[1].text) && /Beat Maker/.test(items[2].text), JSON.stringify(items));
    check('the choice names the position (snapped to the nearest beat) and the target', (await page.textContent('.create-menu-where')).includes('bar 1.3')
      && /new Audio Track/.test(items[0].text) && /needs a project Instrument/.test(items[1].text), JSON.stringify(items));
    check('the first choice has the focus', await page.evaluate(() => document.activeElement?.dataset.createTool) === 'microphone');
    await page.keyboard.press('ArrowDown');
    check('arrow keys move through the choices', await page.evaluate(() => document.activeElement?.dataset.createTool) === 'keyboard');
    await shot('menu');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.create-menu'));
    check('Escape cancels: no menu, no dock, nothing written or rendered', !(await dock()).open && (await inspect()).revision === emptyBefore.revision
      && !opsSince(mark).some(op => ACTIVE.test(op)), JSON.stringify(opsSince(mark)));
    check('Escape returns the focus to the +', await page.evaluate(() => document.activeElement?.classList.contains('lane-create')));

    // Keyboard only: move the + by beats and a bar, open, choose LYNXtone.
    await page.focus('.create-lane .lane-create');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    check('ArrowRight moves the + by a beat', await page.getAttribute('.create-lane .lane-create', 'data-beat') === '1');
    await page.keyboard.press('Shift+ArrowRight');
    check('Shift+ArrowRight moves it to the next bar line', await page.getAttribute('.create-lane .lane-create', 'data-beat') === '4');
    await page.keyboard.press('ArrowLeft');
    check('the + names its position for assistive technology', /bar 1\.4/.test(await page.getAttribute('.create-lane .lane-create', 'aria-label')));
    await page.keyboard.press('Enter');
    await page.waitForSelector('.create-menu');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${D} [data-kb-surface]`);
    let state = await dock();
    check('LYNXtone opens the dock\'s keyboard at the chosen beat', state.open && state.tool === 'keyboard' && state.anchor === 3, JSON.stringify(state));
    check('the dock says where and what the notes still need', /^LYNXtone at bar 1\.4 .*, on a new Track\. Adding the notes needs a project Instrument/.test(state.message), state.message);
    await page.waitForSelector(`${D} [data-dock-overdub] [data-overdub=record]`);
    check('play-along, loop and count-in stay available in the dock', Boolean(await page.$(`${D} [data-dock-overdub] [data-overdub=practice]`))
      && Boolean(await page.$(`${D} [data-dock-overdub] [name=overdub-count]`)) && Boolean(await page.$(`${D} [data-dock-overdub] [name=overdub-loop]`)));
    await page.click(`${D} [data-kb=capture-start]`);
    await page.waitForSelector(`${D} [data-kb-recording]`);
    if ((await page.locator(`${D} [data-kb-mode]`).getAttribute('data-kb-mode')) !== 'on') await page.click(`${D} [data-kb=toggle]`);
    for (const code of ['KeyA', 'KeyH']) { await page.keyboard.down(code); await settle(150); await page.keyboard.up(code); await settle(110); }
    await page.click(`${D} [data-kb=capture-stop]`);
    await page.waitForSelector('#draft-lane [data-draft=keyboard][data-draft-state=ready]');
    check('the free capture is a draft at the chosen position; nothing written', (await dock()).keyboard.anchor === 3 && (await inspect()).revision === emptyBefore.revision);
    await shot('empty-keyboard');
    await page.click(`${D} [data-dock=close]`);
    await page.waitForFunction(() => !document.getElementById('creative-dock'));

    // ---- A populated project ---------------------------------------------------------------------------------
    project = (await call('create', {title: `Create song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    const tone = await importTone(project, 'Whistle');
    const whistle = (await act('audio_instrument_create', {asset_id: tone.id, expected: tone.sha256, name: 'Whistle', sample_pitch: {mode: 'chromatic', root_key: 69, tune_cents: 0}})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: whistle, changes: {name: 'Whistle line'}})).changed.id;
    await act('section_append', {name: 'Verse', duration: 16});
    await act('section_append', {name: 'Chorus', duration: 16});
    const placedTone = await act('audio_clip_add', {new_track: 'Vox', asset: tone.id, sha256: tone.sha256, source_rate: tone.sample_rate, source_start: 0, source_end: tone.frames, start: 0, repeats: 1});
    let songBefore = await inspect();
    const vox = songBefore.project.audio_tracks.find(t => t.name === 'Vox').id;
    check('fixture: one Audio Clip on the Vox Audio Track', placedTone && songBefore.project.audio_clips.length === 1);
    await open(project);
    await freeLane();
    const beats = songBefore.project.beats;
    check('every Track lane carries a + and the Add row follows the Tracks', (await page.$$('.track-lane[data-track] > .lane-create')).length === 2
      && Boolean(await page.$('.create-row:not(.empty-arrangement)')));

    // Select the Vox Audio Clip; creating must leave the selection and the transport alone.
    await page.click(`.track-lane[data-track="${vox}"] .music-block`);
    await page.waitForSelector(`.track-lane[data-track="${vox}"] .music-block[aria-pressed=true]`);
    const transportBefore = await page.evaluate(() => JSON.stringify(globalThis.miaPlaybackProbe.context() ?? null));
    check('clicking a Clip selects it and opens no choice', !(await page.$('.create-menu')));

    // Hover the Whistle lane: the + follows the pointer to the nearest beat.
    const whistleLane = `.track-lane[data-track="${track}"]`;
    await page.locator(whistleLane).scrollIntoViewIfNeeded();
    const wl = await box(whistleLane);
    await page.mouse.move(wl.x + wl.width * 8.3 / beats, wl.y + wl.height / 2, {steps: 4});
    await settle(250);
    const follower = await page.$eval(`${whistleLane} > .lane-create`, n => ({beat: n.dataset.beat, opacity: getComputedStyle(n).opacity}));
    check('the + follows the pointer at the snap grid', follower.beat === '8' && follower.opacity === '1', JSON.stringify(follower));
    mark = requests.length;
    await page.click(`${whistleLane} > .lane-create`);
    await page.waitForSelector('.create-menu');
    items = await menuItems();
    check('on a pitched Track, LYNXtone targets that Track and Voice a new Audio Track', /on Track Whistle line/.test(items[1].text) && /new Audio Track/.test(items[0].text), JSON.stringify(items));
    await page.click('.create-menu [data-create-tool=keyboard]');
    await page.waitForSelector(`${D} [data-kb-surface]`);
    state = await dock();
    check('LYNXtone opens at beat 8 on the Whistle Track', state.anchor === 8 && state.tool === 'keyboard' && /on Track Whistle line/.test(state.message), JSON.stringify(state));
    check('the selection and the transport are unchanged', await page.isVisible(`.track-lane[data-track="${vox}"] .music-block[aria-pressed=true]`)
      && await page.evaluate(() => JSON.stringify(globalThis.miaPlaybackProbe.context() ?? null)) === transportBefore);
    check('choosing wrote and rendered nothing', (await inspect()).revision === songBefore.revision && !opsSince(mark).some(op => ACTIVE.test(op)), JSON.stringify(opsSince(mark)));
    await page.click(`${D} [data-kb=capture-start]`);
    await page.waitForSelector(`${D} [data-kb-recording]`);
    if ((await page.locator(`${D} [data-kb-mode]`).getAttribute('data-kb-mode')) !== 'on') await page.click(`${D} [data-kb=toggle]`);
    for (const code of ['KeyA', 'KeyE', 'KeyH']) { await page.keyboard.down(code); await settle(180); await page.keyboard.up(code); await settle(140); }
    await page.click(`${D} [data-kb=capture-stop]`);
    await page.keyboard.press('Escape');
    await page.waitForSelector(`${D} [data-kb-form=prepare]`);
    check('the placement form already holds the chosen Track and beat', await page.inputValue(`${D} [data-kb-form=prepare] select[name=target]`) === `track:${track}`
      && Number(await page.inputValue(`${D} [data-kb-form=prepare] input[name=anchor]`)) === 8);
    await page.click(`${D} [data-kb-form=prepare] button`);
    await page.waitForSelector(`${D} [data-kb-plan]`);
    mark = requests.length;
    await page.click(`${D} [data-kb=commit]`);
    await page.waitForSelector(`${D} [data-kb-added]`);
    const added = await inspect();
    check('Add writes one revision with the Clip on the Whistle Track at beat 8', added.project.revision === songBefore.project.revision + 1
      && added.project.clips.some(c => c.track === track && Math.abs(c.start - 8) < 1e-6) && opsSince(mark).filter(op => op === 'composition_apply').length === 1,
      JSON.stringify(added.project.clips));
    await page.click(`${D} [data-kb=undo]`);
    await page.waitForFunction(() => !document.querySelector('#creative-dock [data-kb-added]'));
    const undone = await inspect();
    check('Undo restores the arrangement as a new revision', !undone.project.clips.length && undone.project.revision === songBefore.project.revision + 2);
    await shot('keyboard-added');

    // The Vox Audio Track at beat 20: Voice adds to that Track.
    songBefore = await inspect();
    await clickLaneAt(`.track-lane[data-track="${vox}"]`, 20.2, beats);
    items = await menuItems();
    check('on an Audio Track, Voice targets that Track', /on Audio Track Vox/.test(items[0].text) && /new Track playing Whistle/.test(items[1].text), JSON.stringify(items));
    await page.click('.create-menu [data-create-tool=microphone]');
    await page.waitForSelector(`${D} [data-dock-recorder] [data-take=start]`);
    state = await dock();
    check('Voice opens the microphone at beat 20', state.tool === 'microphone' && state.anchor === 20, JSON.stringify(state));
    await page.waitForSelector(`${D} [data-dock-voice] [data-overdub=record]`);
    check('recording against the song stays available beside the free take', Boolean(await page.$(`${D} [data-dock-voice] [name=overdub-count]`)));
    await page.click(`${D} [data-dock-recorder] [data-take=start]`);
    await page.waitForSelector(`${D} [data-dock-recorder] [data-take=stop]`);
    await settle(1200);
    await page.click(`${D} [data-dock-recorder] [data-take=stop]`);
    await page.waitForSelector(`${D} [data-dock-take=ready]`);
    check('the keep form already targets the Vox Audio Track', await page.inputValue(`${D} select[name=dock-mic-track]`) === vox
      && /Audio Track Vox/.test(await page.textContent(`${D} [data-dock-mic-plan]`)));
    await page.fill(`${D} [data-take-form=keep] input[name=creator]`, 'Mia engineering fixture');
    await page.check(`${D} [data-take-form=keep] input[name=attest]`);
    mark = requests.length;
    await page.click(`${D} [data-take-form=keep] button.primary`);
    await page.waitForSelector(`${D} [data-dock-added]`, {timeout: 30000});
    const kept = await inspect();
    check('Keep and add places one Audio Clip on Vox at beat 20 as one revision', kept.project.revision === songBefore.project.revision + 1
      && kept.project.audio_clips.some(c => c.track === vox && Math.abs(c.start - 20) < 1e-9) && kept.project.audio_tracks.length === 1
      && opsSince(mark).filter(op => op === 'audio_clip_add').length === 1, JSON.stringify(kept.project.audio_clips));
    await page.click(`${D} [data-dock=mic-undo]`);
    await page.waitForFunction(() => !document.querySelector('#creative-dock [data-dock-added]'));
    check('Undo removes that Audio Clip', (await inspect()).project.audio_clips.length === 1);

    // The Add row: a new Track, and cancelling by clicking elsewhere.
    songBefore = await inspect();
    mark = requests.length;
    await clickLaneAt('.create-lane', 12, beats);
    items = await menuItems();
    check('the Add row offers new Tracks', /new Audio Track/.test(items[0].text) && /new Track playing Whistle/.test(items[1].text), JSON.stringify(items));
    await page.mouse.click(5, 5);
    await page.waitForFunction(() => !document.querySelector('.create-menu'));
    check('clicking elsewhere cancels without edits', (await inspect()).revision === songBefore.revision && !opsSince(mark).some(op => ACTIVE.test(op)));

    // Dragging a Clip and releasing over the empty lane opens nothing.
    const clip = await box(`.track-lane[data-track="${vox}"] .music-block`);
    await page.mouse.move(clip.x + 8, clip.y + clip.height / 2);
    await page.mouse.down();
    await page.mouse.move(clip.x + 8 + (wl.width * 10 / beats), clip.y + clip.height / 2, {steps: 4});
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await settle(200);
    check('a Clip gesture released over the empty lane never opens the choice', !(await page.$('.create-menu')));

    // Docs mode explains the + instead of acting.
    await page.click('#docs-toggle');
    await page.click(`${whistleLane} > .lane-create`, {force: true});
    await page.waitForSelector('#docs-sheet:not([hidden])');
    check('Docs mode explains the + and opens no choice', (await page.textContent('#docs-sheet')).includes('Add music here') && !(await page.$('.create-menu')));
    await page.click('#docs-toggle');
    await page.click(`${D} [data-dock=close]`);
    await page.waitForFunction(() => !document.getElementById('creative-dock'));
    check('closing the dock leaves the project as it was', (await inspect()).revision === songBefore.revision);

    // ---- A legacy project has no creation affordance -----------------------------------------------------------
    project = (await call('create', {title: `Create legacy ${stamp}`, kind: 'composition', schema_version: 1})).project;
    await open(project);
    check('a v1 project shows no + and no Add row', !(await page.$('.lane-create')) && !(await page.$('.create-row')));
    check('no page errors', !errors.length, errors.join(' | '));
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
