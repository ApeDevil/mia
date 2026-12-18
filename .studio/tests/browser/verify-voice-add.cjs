// SPDX-License-Identifier: GPL-3.0-or-later
// Add to Arrangement browser check on synthetic projects, against a running Mia:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_OUT=/tmp/voice-add node verify-voice-add.cjs
// In a one-bar 4/4 project at 96 BPM a free microphone take of about 8.81 s is added at bar 1 with one click and no
// declarations: the song grows to the end of the bar the take ends in, in the same revision as the Audio Clip, and the
// Clip holds the whole take. A failed import keeps the take in the page; a failed placement keeps the Recording once
// and places it again without a second import; Undo takes back the Clip and the extension; Discard writes nothing.
// A take against the click outlasts the one-bar song and is placed whole. A clipping take shows its clipping until it
// is added. Chromium's fake capture device plays synthetic files. It creates the projects "Voice add <time>" and
// "Voice add click <time>" in the running workspace.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const out = process.env.MIA_OUT || '';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const D = '#creative-dock', C = `${D} [data-voice-centre]`, T = `${D} [data-voice-side=takes]`;
const TEMPO = 96, TAKE = 8.81;

function tone(file, {seconds = 20, drive = 1} = {}) {
  const rate = 48000, frames = rate * seconds, data = Buffer.alloc(44 + frames * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + frames * 2, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22); data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) {
    const t = i / rate, v = drive * (0.25 * Math.sin(2 * Math.PI * 220 * t) + 0.08 * Math.sin(2 * Math.PI * 440 * t));
    data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(32768 * v))), 44 + i * 2);
  }
  fs.writeFileSync(file, data);
}

const call = (page, operation, args = {}) => page.evaluate(async ([operation, args]) => {
  const {token} = await fetch('/api/session').then(r => r.json());
  const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token}, body: JSON.stringify({operation, arguments: args})});
  const body = await response.json();
  if (!response.ok) throw new Error(`${operation}: ${body.error}`);
  return body.result;
}, [operation, args]);

async function oneBar(page, title) {
  const project = (await call(page, 'create', {title, kind: 'composition', schema_version: 2, tempo: TEMPO})).project;
  const {revision, project: value} = await call(page, 'composition_inspect', {project_id: project});
  if (value.beats < 4) await call(page, 'section_append', {project_id: project, revision, name: 'Bar', duration: 4 - value.beats});
  if ((await call(page, 'composition_inspect', {project_id: project})).project.beats !== 4) throw new Error('the new project is not one bar long');
  return project;
}
async function open(page, project) {
  await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
  await page.waitForSelector('#arrangement-scroll');
  await page.waitForTimeout(400);
  if (!(await page.isVisible(`${D} [data-dock-microphone]`))) await page.click('[data-action=creative-dock][data-value=microphone]');
  await page.waitForSelector(`${D} [data-dock-recorder] [data-take=start]`);
  await page.evaluate(() => globalThis.miaDockProbe.setAnchor(0));
  await page.waitForTimeout(300);
}
const voiceState = page => page.getAttribute(`${C} [data-voice-state]`, 'data-voice-state');
const waitState = (page, state, timeout = 30000) => page.waitForFunction(([sel, state]) => document.querySelector(sel)?.dataset.voiceState === state, [`${C} [data-voice-state]`, state], {timeout});
const dock = page => page.evaluate(() => globalThis.miaDockProbe.state());
async function freeTake(page, seconds) {
  await page.click(`${D} [data-dock-recorder] [data-take=start]`);
  await waitState(page, 'recording');
  await page.waitForTimeout(seconds * 1000);
  await page.click(`${C} [data-dock=voice-stop]`);
  await waitState(page, 'ready');
  return (await dock(page)).microphone;
}
// The song end that holds audio of `seconds` from beat 0 in a 4/4 song at TEMPO: the end of the bar it ends in.
const fittedEnd = seconds => Math.max(4, 4 * Math.ceil((seconds * TEMPO / 60 + 1e-6) / 4));

async function main() {
  if (out) fs.mkdirSync(out, {recursive: true});
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-voice-add-'));
  const clean = path.join(work, 'tone.wav'), hot = path.join(work, 'hot.wav');
  tone(clean); tone(hot, {drive: 4});
  const errors = [];
  const launch = file => chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${file}`, '--autoplay-policy=no-user-gesture-required']});
  let browser = await launch(clean);
  try {
    const context = await browser.newContext({viewport: {width: 1920, height: 993}, deviceScaleFactor: 1});
    await context.addInitScript(() => { localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:voice-sides'); });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    const requests = [];
    page.on('request', request => {
      const url = new URL(request.url());
      let operation = null;
      if (url.pathname === '/api/operation') try { operation = JSON.parse(request.postData() || '{}').operation; } catch { /* not JSON */ }
      requests.push({path: url.pathname, operation});
    });
    const shot = name => out ? page.screenshot({path: path.join(out, `${name}.png`)}) : null;
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    const project = await oneBar(page, `Voice add ${stamp}`);
    const inspect = () => call(page, 'composition_inspect', {project_id: project});
    const recordings = () => call(page, 'audio_list', {project_id: project});
    await open(page, project);

    // ---- The #193 timing case: a take of about 8.81 s at bar 1 of a one-bar song.
    const take = await freeTake(page, TAKE);
    check('the free take lasts about 8.81 s', Math.abs(take.seconds - TAKE) < 0.6, take.seconds);
    const form = `${T} [data-take-form=keep]`;
    const prompts = await page.evaluate(sel => {
      const f = document.querySelector(sel), shown = el => el.checkVisibility({contentVisibilityAuto: true, visibilityProperty: true});
      return {required: f.querySelectorAll('[required]').length, visibleInputs: [...f.querySelectorAll('input')].filter(shown).map(el => el.name),
        button: f.querySelector('button.primary')?.textContent.trim(), folded: !f.querySelector('[data-take-options]').open};
    }, form);
    check('Add to Arrangement is one button with no prompts in the way', prompts.required === 0 && !prompts.visibleInputs.length && prompts.folded && prompts.button === 'Add to Arrangement', JSON.stringify(prompts));
    check('Listen, Edit in Sample Lab and Discard stay with the take', await page.isVisible(`${T} [data-dock=mic-listen]`) && await page.isVisible(`${T} [data-dock=expand]`) && await page.isVisible(`${T} [data-dock=mic-discard]`));
    const end = fittedEnd(take.seconds);
    const plan = await page.textContent(`${T} [data-dock-mic-plan]`);
    check('the plan says the song is extended in the same edit', /extending the song from bar 2\.1 .* to bar \d+\.1 .* in the same edit/.test(plan), plan);
    await page.click(`${form} [data-take-options] summary`);
    check('the name is generated and can be changed', /^Take \d\d:\d\d$/.test(await page.inputValue(`${form} [name=name]`)));
    await page.fill(`${form} [name=name]`, 'Morning hum');
    await page.fill(`${form} [name=attribution]`, 'Synthetic tone');
    await shot('ready');

    // A failed import keeps the take in the page and registers nothing.
    const before = await inspect();
    await page.route('**/api/audio-import*', route => route.fulfill({status: 500, contentType: 'application/json', body: JSON.stringify({error: 'simulated disk failure'})}), {times: 1});
    await page.click(`${form} button.primary`);
    await waitState(page, 'ready');
    check('a failed import keeps the take and writes nothing', (await dock(page)).microphone?.seconds === take.seconds && !(await recordings()).length && (await inspect()).revision === before.revision);

    // A failed placement keeps the Recording once; placing it again does not import it again.
    await page.route('**/api/operation', route => {
      const body = JSON.parse(route.request().postData() || '{}');
      if (body.operation === 'composition_apply') return route.fulfill({status: 409, contentType: 'application/json', body: JSON.stringify({error: 'simulated revision conflict'})});
      return route.continue();
    }, {times: 3});
    await page.click(`${form} button.primary`);
    await waitState(page, 'unplaced');
    await page.unroute('**/api/operation');
    const kept = await recordings();
    check('a failed placement keeps the Recording once and leaves the song unchanged', kept.length === 1 && (await inspect()).revision === before.revision, JSON.stringify(kept.map(r => r.name)));
    check('the kept Recording claims nothing and carries the optional name and attribution', kept[0].name === 'Morning hum' && kept[0].rights.review_status === 'deferred'
      && kept[0].rights.creator === '' && kept[0].rights.attribution === 'Synthetic tone' && !kept[0].rights.commercial && !kept[0].rights.redistribute && Math.abs(kept[0].frames / kept[0].sample_rate - take.seconds) < 1e-6,
      JSON.stringify(kept[0].rights));
    check('placing again offers the same position', /Place it at bar 1\.1/.test(await page.textContent(`${T} [data-dock-unplaced]`)));
    const frames = kept[0].frames, mark = requests.length;
    await page.click(`${T} [data-dock=mic-place-again]`);
    await waitState(page, 'placed');
    const added = await inspect();
    const clip = (added.project.audio_clips || [])[0];
    check('placing again imports nothing and keeps one Recording', !requests.slice(mark).some(r => r.path === '/api/audio-import') && (await recordings()).length === 1);
    check('one revision adds the Clip and extends the song to the end of its bar', added.revision !== before.revision && Math.abs(added.project.beats - end) < 1e-9
      && added.project.sections.length === 2 && requests.slice(mark).filter(r => r.operation === 'composition_apply').length === 1, JSON.stringify([added.project.beats, end, added.project.sections.map(s => [s.name, s.start, s.end])]));
    check('the Clip holds the whole take from bar 1', clip && clip.start === 0 && clip.source_start === 0 && clip.source_end === frames, JSON.stringify(clip));
    const status = await page.textContent(`${C} [data-voice-detail]`);
    check('the centre says it was added', /Added/.test(await page.textContent(`${C} [data-voice-status]`)), status);
    await shot('placed');

    // Undo takes back the Clip and the extension together; the Recording stays.
    await page.click(`${T} [data-dock=mic-undo]`);
    await page.waitForFunction(() => !globalThis.miaDockProbe.state().added);
    const undone = await inspect();
    check('one Undo removes the Clip and the extension', undone.project.beats === 4 && !(undone.project.audio_clips || []).length && undone.project.sections.length === 1, JSON.stringify([undone.project.beats, undone.project.sections.length]));
    check('the Recording stays registered after Undo', (await recordings()).length === 1);

    // Discard writes nothing.
    const discardMark = requests.length;
    await freeTake(page, 1.5);
    await page.click(`${T} [data-dock=mic-discard]`);
    await waitState(page, 'idle');
    check('Discard keeps nothing', !requests.slice(discardMark).some(r => r.path === '/api/audio-import' || r.operation === 'composition_apply') && (await recordings()).length === 1 && !(await dock(page)).unkept);

    // ---- Against the click: the take outlasts the one-bar song and is placed whole.
    const clicked = await oneBar(page, `Voice add click ${stamp}`);
    await open(page, clicked);
    await page.selectOption(`${D} [data-dock-voice] [name=overdub-source]`, 'click');
    await page.selectOption(`${D} [data-dock-voice] [name=overdub-count]`, '0');
    await page.focus(`${D} [data-dock=voice-side][data-value=capture]`);
    await page.keyboard.press('r');
    await waitState(page, 'recording');
    await page.waitForTimeout(6000);
    await page.focus(`${D} [data-dock=voice-side][data-value=capture]`);
    await page.keyboard.press('r');
    await waitState(page, 'ready');
    const sung = (await dock(page)).microphone;
    const pass = sung.voice.passes[sung.voice.chosen];
    check('a take against the song runs past the song end and is not cut there', !sung.voice.passage.loop && pass.seconds > 5 && pass.seconds > sung.voice.passage.seconds + 2, JSON.stringify({pass: pass.seconds, passage: sung.voice.passage.seconds}));
    await page.click(`${T} [data-take-form=keep] button.primary`);
    await waitState(page, 'placed');
    const sungAdded = await call(page, 'composition_inspect', {project_id: clicked});
    const sungClip = sungAdded.project.audio_clips[0];
    check('the whole pass is placed where it was sung and the song is extended', sungClip.source_end - sungClip.source_start === pass.end - pass.start
      && sungAdded.project.beats >= sung.placed.end - 1e-9 && sungAdded.project.beats % 4 === 0, JSON.stringify({clip: sungClip, beats: sungAdded.project.beats, placed: sung.placed}));
    await context.close();
    await browser.close();

    // ---- A clipping take shows its clipping until it is added.
    browser = await launch(hot);
    const hotPage = await browser.newPage({viewport: {width: 1920, height: 993}});
    hotPage.on('pageerror', e => errors.push(e.message));
    await hotPage.goto(appURL);
    await hotPage.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await open(hotPage, clicked);
    await freeTake(hotPage, 1.5);
    check('clipping stays visible on the take and in the centre', await hotPage.isVisible(`${T} [data-take-clipping]`) && /clipping/.test(await hotPage.textContent(`${C} [data-voice-detail]`)), await hotPage.textContent(`${C} [data-voice-detail]`));
    if (out) await hotPage.screenshot({path: path.join(out, 'clipping.png')});
    await hotPage.click(`${T} [data-dock=mic-discard]`);
    await waitState(hotPage, 'idle');
  } finally {
    await browser.close();
    fs.rmSync(work, {recursive: true, force: true});
  }
  check('no page errors', !errors.length, errors.join(' | '));
  const failed = results.filter(r => !r.ok);
  console.log(`${results.length - failed.length}/${results.length} voice add checks passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch(error => {
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : ` — ${r.detail}`}`);
  console.error(error);
  process.exit(1);
});
