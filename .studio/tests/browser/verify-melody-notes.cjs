// SPDX-License-Identifier: GPL-3.0-or-later
// Melody to notes (#30) browser check, as Audio to Melody lanes in the Sample Lab workspace of #39. Chromium's fake capture device plays a synthetic whistled melody (C6, E6, G6
// repeating) as the microphone, so no real microphone or private audio is involved.
// Covers: no transcription code or worker before the explicit request; on-device analysis with no Core request and no
// other origin; the page staying usable while analysing (slowed CPU); cancel; a failed analyzer; a silent selection;
// the preview (the notes lane, notes, flags, include/exclude); listening to the original, the notes and both; performed
// timing converted through the project's Tempo Map at an insertion point; optional snapping; a stale prepared plan
// that cannot write; notes of an earlier version marked as such; the explicit commit through composition_apply as
// ordinary editable notes on an existing native Instrument; undo; transcription of a kept recording region with the
// original audio unchanged. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ node verify-melody-notes.cjs
// It creates a project titled "Melody notes <time>".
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
const MELODY = [84, 88, 91];   // C6, E6, G6: 0.3 s each with 0.1 s rests, repeating every 1.2 s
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
  const local = t % 1.2, slot = Math.floor(local / 0.4), within = local - slot * 0.4;
  if (within >= 0.3) return 0;
  const envelope = Math.min(1, within / 0.02, (0.3 - within) / 0.03);
  return 0.3 * envelope * Math.sin(2 * Math.PI * hz(MELODY[slot]) * t);
};

const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .01, decay: .05, sustain: .8, release: .2}), node('vca', 'vca'), node('out', 'amplitude', {level: .25})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};

async function session(fakeFile) {
  const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${fakeFile}`, '--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.grantPermissions(['microphone'], {origin});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [], requests = [], foreign = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409)/.test(message.text())) errors.push(message.text()); });
  // Every request of the page and its workers: the origin, and for operations their name.
  context.on('request', request => {
    const url = new URL(request.url());
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== origin) foreign.push(request.url());
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    requests.push({path: url.pathname, operation, at: Date.now()});
  });
  return {browser, context, page, errors, requests, foreign};
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-melody-'));
  const melodyFile = wav(path.join(work, 'whistle.wav'), 4.8, whistle);
  const silentFile = wav(path.join(work, 'silent.wav'), 4, () => 0);
  let {browser, context, page, errors, requests, foreign} = await session(melodyFile);
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const header = '.lab-header', lab = '[data-lab-timeline]', inspector = '#inspector';
  const message = () => page.locator('[data-message]').textContent();
  const waitMessage = (pattern, timeout = 15000) => page.waitForFunction(source => new RegExp(source).test(document.querySelector('[data-message]')?.textContent || ''), pattern.source, {timeout});
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `melody-${width}x${height}-${theme}-${name}.png`)});
  };
  let project, melodyLane = null;
  const inspect = () => call('composition_inspect', {project_id: project});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  const openSampleLab = async () => {
    await page.goto(`${appURL}#lab?view=Sample&project=${project}`);
    await page.waitForSelector(`${header} [data-take=start]`);
  };
  const record = async milliseconds => {
    await page.click(`${header} [data-take=start]`);
    await page.waitForSelector(`${header} [data-take=stop]`, {timeout: 10000});
    await page.waitForTimeout(milliseconds);
    await page.click(`${header} [data-take=stop]`);
    await page.waitForSelector(`${lab} [data-edit-slice]`);
  };
  const laneIds = () => page.locator(`${lab} [data-lab-lane]`).evaluateAll(nodes => nodes.map(n => n.dataset.labLane));
  // Audio to Melody of the selected lane: a new notes lane below it. Resolves when the result (or a failure) is shown.
  const transcribe = async (parent = 'source') => {
    await page.click(`${lab} [data-lab-lane=${parent}]`);
    if (!(await page.locator(`${inspector} [name=route]`).count())) await page.click(`${header} [data-lab=transform]`);
    await page.check(`${inspector} [name=route][value=melody]`);
    const before = new Set(await laneIds());
    await page.click(`${inspector} [data-lab=run-melody]`);
    await page.waitForFunction(() => /^(Proposed notes|No notes|The transcription|Transcription|Select)|Nothing was written/.test(document.querySelector('[data-message]')?.textContent || '')
      && !/^Transcribing/.test(document.querySelector('[data-message]').textContent), null, {timeout: 30000});
    melodyLane = (await laneIds()).find(id => !before.has(id)) || null;
    return melodyLane;
  };
  const toStudio = async () => {
    await page.click(`${lab} [data-lab-lane="${melodyLane}"]`);
    if (!(await page.locator(`${inspector} [data-melody-form=prepare]`).count())) await page.click(`${header} [data-lab=studio]`);
    await page.waitForSelector(`${inspector} [data-melody-form=prepare]`);
  };
  // Waits for the outcome of Add notes and fails with the message unless the notes were added.
  const committed = async () => {
    await waitMessage(/^(Added|Nothing was added)/);
    const text = await message();
    if (!text.startsWith('Added')) throw new Error(`Add notes failed: ${text}`);
  };
  const melodyCode = () => requests.filter(item => /^\/melody-(transcriber|plan|worker)\.js$/.test(item.path));
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    project = (await call('create', {title: `Melody notes ${new Date().toISOString().slice(11, 19)}`, kind: 'composition', schema_version: 2})).project;
    // An existing native Instrument on a Track, a tempo change at beat 4 (so seconds and beats differ along the take)
    // and room in the arrangement.
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 1, binding: {policy: 'legato'}})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;
    await act('section_append', {name: 'Room', duration: 28});
    await act('tempo_point_set', {beat: 4, bpm: 150});
    const time = await call('time_describe', {project_id: project});
    check('the project has a Tempo Map with a change', time.time?.tempo?.length === 2, JSON.stringify(time.time));

    await openSampleLab();
    check('Transform waits for a source', await page.locator(`${header} [data-lab=transform]`).isDisabled());

    // ---- Record a take: recording and audition never load transcription.
    await record(3000);
    await page.click(`${lab} [data-edit=play]`);
    await page.waitForFunction(() => document.getElementById('playing').textContent.startsWith('Microphone take'));
    await page.click(`${lab} [data-edit=stop]`);
    await page.click(`${header} [data-lab=transform]`);
    await page.check(`${inspector} [name=route][value=melody]`);
    check('Audio to Melody offers the take', await page.locator(`${inspector} [data-lab=run-melody]`).isVisible());
    check('the route says nothing is written until the notes are added', /Nothing is written until you add the notes to Studio/.test(await page.locator(inspector).textContent()));
    check('no transcription code or worker before the explicit request', !melodyCode().length, JSON.stringify(melodyCode()));
    check('no worker exists before the request', await page.evaluate(() => performance.getEntriesByType('resource').every(e => !e.name.includes('melody-worker'))));
    const scoreBefore = (await inspect()).revision;

    // ---- Transcribe the take on the device.
    const startAt = Date.now(), before = requests.length;
    await transcribe('source');
    measurements.take_transcription_ms = Date.now() - startAt;
    const during = requests.slice(before);
    check('the analyzer and worker load on request', during.some(r => r.path === '/melody-worker.js') && during.some(r => r.path === '/melody-transcriber.js'));
    check('transcribing a take makes no Core request', !during.some(r => r.path.startsWith('/api/operation') && r.operation !== 'composition_inspect'),
      JSON.stringify(during.filter(r => r.path.startsWith('/api/'))));
    check('nothing leaves the Mia origin', !foreign.length, foreign.join(' '));
    const rows = await page.locator(`${inspector} [data-melody-row]`).count();
    const names = await page.locator(`${inspector} [data-melody-row] td:nth-child(2)`).allTextContents();
    check('the take gives proposed notes in a lane below it', rows >= 4 && JSON.stringify(await laneIds()) === JSON.stringify(['source', melodyLane]), `${rows} ${names}`);
    const cycle = ['C6', 'E6', 'G6'];
    check('the notes are the whistled melody in order', names.every((name, i) => !i || cycle.indexOf(name) === (cycle.indexOf(names[i - 1]) + 1) % 3),
      names.join(' '));
    check('the lane shows the proposed notes', await page.locator(`${lab} [data-melody-note]`).count() === rows);
    check('a proposal badge says nothing was added', (await page.locator(`${inspector} .badge.proposal`).textContent()).includes('not added'));
    check('the score is unchanged by transcription', (await inspect()).revision === scoreBefore);
    await shot('preview');

    // ---- Listening before committing: original, notes, both (page-local audio).
    for (const [value, label] of [['original', 'melody source'], ['notes', 'proposed notes'], ['both', 'source with notes']]) {
      await page.click(`${inspector} [data-melody=listen][data-value=${value}]`);
      await page.waitForFunction(text => document.getElementById('playing').textContent.endsWith(text), label, {timeout: 5000});
      check(`listening to ${value} plays page-local audio`, (await page.evaluate(() => document.getElementById('player').src)).startsWith('blob:'));
    }

    // ---- Exclude a note in the lane, include it again from the list.
    const chosenNote = await page.locator(`${lab} [data-melody-note]:not(.excluded)`).first().getAttribute('data-melody-note');
    const noteBox = await page.locator(`${lab} [data-melody-note="${chosenNote}"]`).boundingBox();
    await page.mouse.click(noteBox.x + noteBox.width / 2, noteBox.y + noteBox.height / 2);
    await page.waitForSelector(`${lab} [data-melody-note="${chosenNote}"].excluded`, {timeout: 5000});
    check('selecting a note in the lane excludes it', !(await page.locator(`${inspector} [data-melody-include="${chosenNote}"]`).isChecked()));
    await page.locator(`${inspector} [data-melody-include="${chosenNote}"]`).check();
    await page.waitForSelector(`${lab} [data-melody-note="${chosenNote}"]:not(.excluded)`);
    const included = await page.locator(`${inspector} [data-melody-include]:checked`).count();
    const flaggedOut = rows - included;
    measurements.take_notes = rows;
    measurements.take_flagged_excluded = flaggedOut;
    check('flagged notes start excluded and can be included', flaggedOut <= await page.locator(`${inspector} [data-melody-row].flagged`).count(), `${flaggedOut} excluded`);

    // ---- Prepare with performed timing at beat 2 (through the Tempo Map change at beat 4).
    await toStudio();
    check('the existing Track is offered', (await page.locator(`${inspector} [name=target] option[value="track:${track}"]`).count()) === 1);
    await page.selectOption(`${inspector} [name=target]`, `track:${track}`);
    await page.fill(`${inspector} [name=anchor]`, '2');
    check('performed timing is the default', (await page.locator(`${inspector} [name=snap]`).inputValue()) === '');
    await page.fill(`${inspector} [data-melody-form=prepare] [name=name]`, 'Whistled melody');
    await page.click(`${inspector} [data-melody-form=prepare] button`);
    await page.waitForSelector(`${inspector} [data-melody-plan]`);
    const planText = await page.locator(`${inspector} [data-melody-plan]`).textContent();
    check('the plan names the notes, Track, timing and revision', planText.includes(`${included} notes`) && planText.includes('Track Lead')
      && planText.includes('performed timing') && planText.includes((await inspect()).revision.slice(0, 10)), planText);
    check('preparing writes nothing', (await inspect()).revision === scoreBefore);

    // A stale plan: another edit changes the revision; adding is refused and writes nothing.
    await act('section_append', {name: 'Elsewhere', duration: 4});
    const edited = (await inspect()).revision;
    await page.click(`${inspector} [data-melody=commit]`);
    await waitMessage(/Nothing was added/, 10000);
    check('a stale plan writes nothing', (await inspect()).revision === edited && !(await inspect()).project.patterns.length, await message());
    check('the stale plan is withdrawn', !(await page.locator(`${inspector} [data-melody-plan]`).count()));

    // Prepare again and add the notes explicitly.
    await page.click(`${inspector} [data-melody-form=prepare] button`);
    await page.waitForSelector(`${inspector} [data-melody-plan]`);
    const commitAt = Date.now();
    await page.click(`${inspector} [data-melody=commit]`);
    await committed();
    measurements.commit_ms = Date.now() - commitAt;
    const added = await inspect();
    const pattern = added.project.patterns.find(p => p.name === 'Whistled melody');
    const clip = added.project.clips.find(c => c.pattern === pattern?.id);
    check('the notes are an ordinary editable Pattern on the existing Track', pattern && clip && clip.track === track && clip.start === 2
      && pattern.events.length === included && pattern.events.every(e => e.kind === 'note' && MELODY.includes(e.key)),
      JSON.stringify(pattern?.events?.slice(0, 3)));
    check('the Pattern records where its notes came from', /transcribed on this device from a microphone take.*performed timing kept/.test(pattern.description), pattern.description);
    // Performed timing: each written beat converts back through the Tempo Map to the measured seconds after the anchor.
    const notesTable = await page.evaluate(() => [...document.querySelectorAll('#inspector [data-melody-row]')]
      .filter(row => row.querySelector('[data-melody-include]').checked).map(row => Number.parseFloat(row.children[2].textContent)));
    const back = await call('time_convert', {project_id: project, positions: [{beat: 2}, ...pattern.events.map(e => ({beat: 2 + e.beat}))]});
    const errorsMs = pattern.events.map((e, i) => Math.abs((back.positions[i + 1].seconds - back.positions[0].seconds) - notesTable[i]) * 1000);
    check('performed timing converts through the Tempo Map (round trip under 1 ms)', Math.max(...errorsMs) < 1, errorsMs.map(v => v.toFixed(3)).join(','));
    check('notes past beat 4 are written at 150 BPM', pattern.events.some(e => 2 + e.beat > 4), pattern.events.map(e => e.beat).join(','));
    check('one revision wrote the notes (the stale attempt wrote nothing)', requests.filter(r => r.operation === 'composition_apply').length === 2
      && added.project.patterns.length === 1 && added.project.clips.length === 1);
    check('the notes lane says it was added', /Added to Studio/.test(await page.locator(`${lab} [data-lab-lane="${melodyLane}"]`).textContent()));

    // Undo restores the previous revision as a new revision.
    await page.click(`${inspector} [data-melody=undo]`);
    await waitMessage(/^Undone/, 10000);
    const undone = await inspect();
    check('undo removes the melody', !undone.project.patterns.length && !undone.project.clips.length && undone.revision !== added.revision);

    // ---- Optional snapping: the same take on the 1/16 grid at beat 0.
    await page.selectOption(`${inspector} [name=snap]`, '1/16');
    await page.fill(`${inspector} [name=anchor]`, '0');
    await page.click(`${inspector} [data-melody-form=prepare] button`);
    await page.waitForSelector(`${inspector} [data-melody-plan]`);
    check('snapping is named in the plan', (await page.locator(`${inspector} [data-melody-plan]`).textContent()).includes('snapped to 1/16'));
    await page.click(`${inspector} [data-melody=commit]`);
    await committed();
    const snapped = (await inspect()).project.patterns.at(-1);
    check('snapped notes lie on the 1/16 grid', snapped.events.every(e => Math.abs(e.beat * 4 - Math.round(e.beat * 4)) < 1e-6), snapped.events.map(e => e.beat).join(','));
    await page.click(`${inspector} [data-melody=undo]`);
    await waitMessage(/^Undone/);

    // ---- An edit of the take: the notes lane is from an earlier version, stays a valid alternative and says so.
    const firstLane = melodyLane;
    await page.click(`${lab} [data-lab-lane=source]`);
    await page.check(`${lab} [name=edit-tool][value=move]`);
    const box = await page.locator(`${lab} [data-edit-svg]`).boundingBox();
    await page.mouse.click(box.x + box.width * .1, box.y + 60);
    await page.click(`${lab} [data-edit=split]`);
    await transcribe('sequence');
    const sequenceLane = melodyLane;
    check('notes of the original stay current after an edit', !/Earlier version/.test(await page.locator(`${lab} [data-lab-lane="${firstLane}"]`).textContent()));
    await page.click(`${lab} [data-lab-lane=sequence]`);
    await page.locator(`${lab} [data-edit-scroll]`).focus();
    await page.click(`${lab} [data-edit=undo]`);
    check('an edit of the sequence marks its notes as an earlier version', /Earlier version/.test(await page.locator(`${lab} [data-lab-lane="${sequenceLane}"]`).textContent()));
    melodyLane = sequenceLane;
    await toStudio();
    await page.click(`${inspector} [data-melody-form=prepare] button`);
    await page.waitForSelector(`${inspector} [data-melody-plan]`);
    check('a plan from an earlier version says so', /earlier version/.test(await page.locator(`${inspector} [data-melody-plan]`).textContent()));
    await page.click(`${inspector} [data-melody=discard-plan]`);
    await page.click(`${lab} [data-lab-lane=sequence]`);
    await page.locator(`${lab} [data-edit-scroll]`).focus();
    await page.click(`${lab} [data-edit=redo]`);
    check('redoing the edit makes the notes current again', !/Earlier version/.test(await page.locator(`${lab} [data-lab-lane="${sequenceLane}"]`).textContent()));
    await page.click(`${lab} [data-lab-lane="${sequenceLane}"]`);
    await page.click(`${inspector} [data-lab=remove]`);
    melodyLane = firstLane;

    // ---- The page stays usable while analysing, and Cancel stops the job without a result. The analyzer served to
    // the worker is slowed (a busy wait every eighth frame), so the job runs for seconds on the worker thread.
    await page.route('**/melody-transcriber.js', async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace('if (f % 128 === 0) check(', 'if (f % 8 === 0) { const until = Date.now() + 40; while (Date.now() < until); } if (f % 128 === 0) check(');
      await route.fulfill({response, body});
    });
    await page.evaluate(() => { globalThis.__melodyLongTasks = []; new PerformanceObserver(list => globalThis.__melodyLongTasks.push(...list.getEntries().map(e => e.duration))).observe({type: 'longtask'}); });
    const lanesBefore = await laneIds();
    await page.click(`${lab} [data-lab-lane=source]`);
    await page.click(`${header} [data-lab=transform]`);
    await page.check(`${inspector} [name=route][value=melody]`);
    await page.click(`${inspector} [data-lab=run-melody]`);
    await page.waitForSelector(`${inspector} [data-lab-cancel]`);
    await page.waitForFunction(() => document.querySelector('[data-melody-progress]')?.value > 0.1, null, {timeout: 30000});
    const clickAt = Date.now();
    await page.click(`${lab} [data-lab-listen=source]`);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active(), null, {timeout: 5000});
    measurements.audition_while_analysing_ms = Date.now() - clickAt;
    check('the take can be auditioned while analysing', /Transcribing/.test(await page.locator(lab).textContent()), measurements.audition_while_analysing_ms);
    const longest = await page.evaluate(() => Math.max(0, ...globalThis.__melodyLongTasks));
    measurements.longest_main_thread_task_while_analysing_ms = Math.round(longest);
    check('the main thread has no long task while analysing', longest < 200, longest);
    const running = (await laneIds()).find(id => !lanesBefore.includes(id));
    await page.click(`${lab} [data-lab-lane="${running}"]`);
    await page.click(`${inspector} [data-lab-cancel]`);
    await waitMessage(/cancelled/i, 5000);
    check('cancel stops the job, removes its lane and says nothing was written', /Nothing was written/.test(await message()) && !(await laneIds()).includes(running));
    await page.waitForTimeout(1500);
    check('a cancelled job never shows a result', JSON.stringify(await laneIds()) === JSON.stringify(lanesBefore));
    await page.unroute('**/melody-transcriber.js');

    // ---- A failed analyzer: the worker cannot load; nothing is written and no lane remains.
    const failBefore = (await inspect()).revision;
    await page.route('**/melody-worker.js', route => route.fulfill({status: 200, contentType: 'text/javascript', body: 'throw new Error("synthetic analyzer failure");'}));
    await transcribe('source');
    check('a failed analysis is reported and writes nothing', /failed/.test(await message()) && (await inspect()).revision === failBefore
      && JSON.stringify(await laneIds()) === JSON.stringify(lanesBefore), await message());
    await page.unroute('**/melody-worker.js');

    // ---- Keep the take, then transcribe the kept Recording (its PCM24 working audio).
    await page.click(`${lab} [data-lab-lane=source]`);
    await page.click(`${header} [data-lab=save]`);
    await page.fill(`${inspector} [data-take-form=keep] [name=name]`, 'Whistle take');
    await page.fill(`${inspector} [data-take-form=keep] [name=creator]`, 'Browser fixture');
    await page.check(`${inspector} [data-take-form=keep] [name=attest]`);
    if (await page.locator(`${inspector} [name=sequence_name]`).count()) await page.fill(`${inspector} [name=sequence_name]`, '');
    await page.click(`${inspector} [data-take-form=keep] button.primary`);
    await waitMessage(/Take kept|not kept/);
    const [recording] = await call('audio_list', {project_id: project});
    check('the notes lane of the take stays with the kept Recording', (await laneIds()).includes(firstLane));
    await transcribe('source');
    await page.waitForFunction(() => document.querySelector('#inspector')?.textContent.includes('Recording Whistle take'));
    const recNames = await page.locator(`${inspector} [data-melody-row] td:nth-child(2)`).allTextContents();
    check('the kept Recording transcribes to the same melody', recNames.length >= 4 && recNames.every(name => cycle.includes(name)), recNames.join(' '));
    // Inserted one beat before the end: the plan appends a Section in the same revision (one undo step).
    const end = (await inspect()).project.beats;
    await toStudio();
    await page.fill(`${inspector} [name=anchor]`, String(end - 1));
    check('appending a Section is offered and on', await page.locator(`${inspector} [name=extend]`).isChecked());
    await page.click(`${inspector} [data-melody-form=prepare] button`);
    await page.waitForSelector(`${inspector} [data-melody-plan]`);
    check('the plan says the arrangement grows', (await page.locator(`${inspector} [data-melody-plan]`).textContent()).includes('The arrangement grows by a Section'));
    const beforeRecording = await inspect();
    await page.click(`${inspector} [data-melody=commit]`);
    await committed();
    const grown = await inspect();
    check('the melody and its Section are one revision', grown.project.beats > end && grown.project.sections.length === beforeRecording.project.sections.length + 1);
    const fromRecording = grown.project.patterns.at(-1);
    check('the Pattern cites the recording', fromRecording.description.includes(recording.id) && fromRecording.description.includes(recording.sha256.slice(0, 12)), fromRecording.description);
    const after = (await call('audio_list', {project_id: project})).find(item => item.id === recording.id);
    check('the original recording is unchanged', after.sha256 === recording.sha256 && after.original_sha256 === recording.original_sha256);
    check('nothing left the Mia origin during the run', !foreign.length, foreign.join(' '));
    await shot('added');
    check('no page errors', !errors.length, errors.join(' | '));
    await browser.close();

    // ---- A silent take: no notes, nothing to add.
    ({browser, context, page, errors, requests, foreign} = await session(silentFile));
    await openSampleLab();
    await record(1200);
    const silentBefore = (await inspect()).revision;
    await transcribe('source');
    check('a silent take gives no notes and offers nothing to add', /No notes|silent/i.test(await page.locator(inspector).textContent())
      && !(await page.locator(`${inspector} [data-melody-form=prepare]`).count()) && (await page.locator(`${header} [data-lab=studio]`).isDisabled()), await message());
    check('a silent take writes nothing', (await inspect()).revision === silentBefore);
    check('no page errors (silent)', !errors.length, errors.join(' | '));
  } finally {
    await browser.close().catch(() => {});
    fs.rmSync(work, {recursive: true, force: true});
    const failed = results.filter(item => !item.ok);
    if (process.env.MIA_VERBOSE) for (const item of results) console.log(`${item.ok ? "ok  " : "FAIL"} ${item.name}`);
    console.log(JSON.stringify({project, viewport: `${width}x${height}`, theme, passed: results.length - failed.length, failed, measurements}, null, 2));
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
