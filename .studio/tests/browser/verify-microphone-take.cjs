// SPDX-License-Identifier: GPL-3.0-or-later
// Microphone take (#29) browser check, in the Sample Lab workspace of #39. Chromium's fake capture device plays synthetic WAV files (a hum, silence,
// full-scale clipping) as the microphone, so no real microphone or private audio is involved.
// Covers: start/stop with level feedback, no network or Core processing before the first preview, light on-device
// variations, cancel, discard, navigation and device failure releasing the microphone, denied permission and a
// missing device (stubbed getUserMedia errors), silence and clipping warnings, the take limit, keeping a take through
// the recording import and making a pitch-shifted named derivative of a range in Sample Lab with the original unchanged.
// Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ node verify-microphone-take.cjs
// It creates a project titled "Microphone take <time>". MIA_TAKE_LIMIT_CHECK=0 skips the 30 s limit check.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const origin = new URL(appURL).origin;
const results = [], measurements = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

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

// Records every stream and audio context the page opens, so the check can prove they were released.
const instrument = () => {
  globalThis.__takeStreams = [];
  globalThis.__takeContexts = [];
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async constraints => {
    const failure = globalThis.__takeFailure;
    if (failure) throw new DOMException('Synthetic failure', failure);
    const stream = await original(constraints);
    globalThis.__takeStreams.push(stream);
    return stream;
  };
  const Context = globalThis.AudioContext;
  globalThis.AudioContext = class extends Context {
    constructor(...args) { super(...args); globalThis.__takeContexts.push(this); }
  };
};

async function session(fakeFile) {
  const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${fakeFile}`, '--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width: 1280, height: 900}, deviceScaleFactor: 1});
  await context.grantPermissions(['microphone'], {origin});
  const page = await context.newPage();
  await page.addInitScript(instrument);
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of 400/.test(message.text())) errors.push(message.text()); });
  page.on('request', request => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/')) return;
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    requests.push({path: url.pathname, operation, at: Date.now()});
  });
  return {browser, page, errors, requests};
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-take-'));
  const humFile = wav(path.join(work, 'hum.wav'), 4, t => .3 * Math.sin(2 * Math.PI * 220 * t) + .1 * Math.sin(2 * Math.PI * 440 * t));
  const silentFile = wav(path.join(work, 'silent.wav'), 4, () => 0);
  const clipFile = wav(path.join(work, 'clip.wav'), 4, t => Math.sin(2 * Math.PI * 110 * t) >= 0 ? 1 : -1);
  let {browser, page, errors, requests} = await session(humFile);
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const header = '.lab-header', lab = '[data-lab-timeline]', inspector = '#inspector';
  const status = () => page.locator('[data-message]').textContent();
  const inspectorText = () => page.locator(inspector).textContent();
  // Selects start..end seconds of the original lane with the Range tool.
  const selectRange = async (start, end) => {
    await page.check(`${lab} [name=edit-tool][value=range]`);
    const svg = page.locator(`${lab} [data-edit-svg]`);
    await svg.scrollIntoViewIfNeeded();
    const box = await svg.boundingBox();
    const data = await svg.evaluate(node => ({scale: Number(node.dataset.scale), scroll: Number(node.dataset.scroll), rate: Number(node.dataset.rate)}));
    const band = await page.locator(`${lab} [data-edit-svg] [data-lane=source]`).evaluate(node => ({top: Number(node.dataset.top), bottom: Number(node.dataset.bottom)}));
    const x = seconds => box.x + seconds * data.rate / data.scale - data.scroll, y = box.y + (band.top + band.bottom) / 2;
    await page.mouse.move(x(start), y);
    await page.mouse.down();
    await page.mouse.move(x((start + end) / 2), y, {steps: 4});
    await page.mouse.move(x(end), y, {steps: 4});
    await page.mouse.up();
    await page.check(`${lab} [name=edit-tool][value=move]`);
  };
  // Released: every microphone track ended, and no audio context besides the page's one clock (#88), which stays open
  // for the page and is never the capture's to close.
  const releasedNow = () => globalThis.__takeStreams.every(stream => stream.getTracks().every(track => track.readyState === 'ended'))
    && globalThis.__takeContexts.filter(context => context.state !== 'closed').length <= 1;
  const released = () => page.evaluate(releasedNow);
  const waitReleased = () => page.waitForFunction(releasedNow, null, {timeout: 5000});
  const waitStatus = (pattern, timeout = 15000) => page.waitForFunction(source => new RegExp(source).test(document.querySelector('[data-message]')?.textContent || ''), pattern.source, {timeout});
  let project;
  const openSampleLab = async () => {
    await page.goto(`${appURL}#lab?view=Sample&project=${project}`);
    await page.waitForSelector(`${header} [data-take=start]`);
  };
  const record = async milliseconds => {
    await page.click(`${header} [data-take=start]`);
    await page.waitForSelector(`${header} [data-take=stop]`, {timeout: 10000});
    await page.waitForTimeout(milliseconds);
  };
  const discard = async () => {
    await page.click(`${lab} [data-lab-lane=source]`);
    await page.click(`${inspector} [data-take=discard]`);
  };
  const registered = async () => (await call('audio_list', {project_id: project})).length;
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const title = `Microphone take ${new Date().toISOString().slice(11, 19)}`;
    project = (await call('create', {title, kind: 'composition', schema_version: 2})).project;
    check('a disposable v2 project exists', Boolean(project), project);
    const scoreBefore = (await call('composition_inspect', {project_id: project})).revision;
    await openSampleLab();
    check('Sample Lab offers to record a take in its header', await page.locator(`${header} [data-take=start]`).isVisible());
    check('Record says the input is never played back', /never played back/.test(await page.locator(`${header} [data-take=start]`).getAttribute('title')));
    check('Sample Lab says only Keep, Save and Add to Studio write', /Keep, Save and Add to Studio are the only actions that write/.test(await page.locator('#sample-lab').textContent()));

    // ---- Record a hum: live state and level, then Stop. No API request from Start until the first preview plays.
    const startedAt = Date.now();
    await record(1500);
    check('the recording state is shown', await page.locator(`${header} .take-live`).isVisible());
    check('the elapsed time counts', /\d\.\d\d s of 30 s/.test(await page.locator(`${header} [data-take-time]`).textContent()));
    const level = await page.locator(`${header} [data-take-level]`).evaluate(node => node.value);
    check('the input level meter moves', level > .05, level);
    check('no clipping is reported for the hum', await page.locator(`${header} [data-take-clip]`).isHidden());
    const stopAt = Date.now();
    await page.click(`${header} [data-take=stop]`);
    await page.waitForSelector(`${lab} [data-edit-slice]`);
    await waitReleased();
    check('stopping releases the microphone and opens no audio context beyond the page clock', await released());
    check('the take shows duration, rate and peak', /Length\s*\d\.\d\d s.*Format\s*\d+ Hz · mono.*Peak\s*-\d/s.test(await inspectorText()), await inspectorText());
    check('the hum is neither silent nor clipped', !(await page.locator(`${inspector} .take-warning`).count()));
    await page.click(`${lab} [data-edit=play]`);
    await page.waitForFunction(() => !document.getElementById('player').paused && document.getElementById('player').currentTime > 0, null, {timeout: 5000});
    measurements.stop_to_first_sound_ms = Date.now() - stopAt;
    check('the take auditions from the page', (await page.locator('#playing').textContent()).startsWith('Microphone take'), await page.locator('#playing').textContent());
    check('the audition source is local to the page', (await page.evaluate(() => document.getElementById('player').src)).startsWith('blob:'));
    const early = requests.filter(item => item.at >= startedAt);
    check('capture and first preview make no API request', early.length === 0, JSON.stringify(early));

    // ---- Light on-device variation of a selected range (0.2–1.2 s): gain, fades and playback rate, as a lane.
    await page.click(`${lab} [data-edit=stop]`);
    await selectRange(.2, 1.2);
    await page.click(`${header} [data-lab=transform]`);
    await page.check(`${inspector} [name=route][value=sound]`);
    await page.fill(`${inspector} [name=gainDb]`, '-6');
    await page.fill(`${inspector} [name=fadeIn]`, '0.05');
    await page.fill(`${inspector} [name=playbackRate]`, '1.5');
    const variationAt = Date.now();
    await page.click(`${inspector} [data-sample-form=variation] button`);
    await page.waitForFunction(() => /Listening only/.test(document.querySelector('[data-lab-timeline]').textContent));
    const variation = await page.locator(`${lab} [data-lab-lane]`).last().getAttribute('data-lab-lane');
    await page.click(`${lab} [data-lab-listen="${variation}"]`);
    await page.waitForFunction(() => !document.getElementById('player').paused && Number.isFinite(document.getElementById('player').duration), null, {timeout: 5000});
    const duration = await page.evaluate(() => document.getElementById('player').duration);
    measurements.variation_to_sound_ms = Date.now() - variationAt;
    check('playback rate 1.5 shortens a 1 s selection', Math.abs(duration - 1 / 1.5) < .02, duration);
    check('variations stay on the device', requests.filter(item => item.at >= startedAt).length === 0);

    // ---- Discard: nothing registered and the score is unchanged.
    await discard();
    check('discard confirms nothing was kept', (await status()).includes('Nothing was kept'), await status());
    check('a discarded take registers nothing', await registered() === 0);
    check('discarding removes the take and its lanes', (await page.locator(`${lab} [data-lab-lane]`).count()) === 0);

    // ---- Cancel while recording.
    await record(400);
    await page.click(`${header} [data-take=cancel]`);
    await waitReleased();
    check('cancel releases the microphone', await released());
    check('cancel confirms nothing was kept', (await status()).includes('Recording cancelled'), await status());

    // ---- Navigation while recording releases the microphone.
    await record(400);
    await page.click('#nav [data-value=Studio]');
    await waitReleased();
    check('leaving Sample Lab while recording releases the microphone', await released());

    // ---- Device failure: the capture track ends; the partial take is discarded.
    await openSampleLab();
    await record(400);
    await page.evaluate(() => globalThis.__takeStreams.at(-1).getAudioTracks()[0].dispatchEvent(new Event('ended')));
    await waitStatus(/stopped delivering audio/);
    await waitReleased();
    check('a device failure releases the microphone and discards the take', await released() && await registered() === 0);

    // ---- Denied permission and a missing device (synthetic getUserMedia errors).
    for (const [failure, expected] of [['NotAllowedError', 'denied'], ['NotFoundError', 'No usable microphone']]) {
      await page.evaluate(name => { globalThis.__takeFailure = name; }, failure);
      await page.click(`${header} [data-take=start]`);
      await page.waitForFunction(value => document.querySelector('[data-message]')?.textContent.includes(value), expected);
      check(`${failure} is explained`, await page.locator(`${header} [data-take=start]`).isVisible(), await status());
    }
    await page.evaluate(() => { globalThis.__takeFailure = null; });

    // ---- Take limit: recording stops on its own at 30 s and keeps the take for review.
    if (process.env.MIA_TAKE_LIMIT_CHECK !== '0') {
      await page.click(`${header} [data-take=start]`);
      await page.waitForSelector(`${lab} [data-edit-slice]`, {timeout: 40000});
      check('the take limit stops recording', (await status()).includes('30 s take limit'), await status());
      check('the limited take is 30 s long', /Length\s*30\.00 s/.test(await inspectorText()));
      await waitReleased();
      await discard();
    }

    // ---- Keep a take, then transform a range of it in Core.
    await record(2000);
    await page.click(`${header} [data-take=stop]`);
    await page.waitForSelector(`${lab} [data-edit-slice]`);
    await selectRange(.25, 1.25);
    await page.click(`${header} [data-lab=save]`);
    check('an unedited take offers no edited sequence', !(await page.locator(`${inspector} [data-take-sequence]`).count()));
    await page.fill(`${inspector} [data-take-form=keep] [name=name]`, 'Hum take');
    await page.fill(`${inspector} [data-take-form=keep] [name=creator]`, 'Browser fixture');
    await page.check(`${inspector} [data-take-form=keep] [name=attest]`);
    const keepRequests = requests.length;
    await page.click(`${inspector} [data-take-form=keep] button.primary`);
    await waitStatus(/Take kept|not kept/);
    const imports = requests.slice(keepRequests).filter(item => item.path === '/api/audio-import');
    check('keeping uses the existing recording import once', imports.length === 1, JSON.stringify(imports));
    const rows = await call('audio_list', {project_id: project});
    check('the take is registered once as a recording', rows.length === 1 && rows[0].category === 'recording', JSON.stringify(rows).slice(0, 200));
    const take = rows[0];
    check('the take is declared self-recorded and private', take.rights.method === 'original' && take.rights.review_status === 'user-attested'
      && take.rights.use && take.rights.modify && !take.rights.redistribute && take.clearance === 'private-use-review', JSON.stringify(take.rights));
    check('the take keeps its name and mono 24-bit working audio', take.name === 'Hum take' && take.channels === 1 && take.canonical_encoding === 'PCM_24');
    const rate = take.sample_rate;
    check('Sample Lab opens the kept take as the original lane', /Original Recording · kept/.test(await page.locator(`${lab} [data-lab-lane=source]`).textContent()));
    check('keeping a take does not change the score', (await call('composition_inspect', {project_id: project})).revision === scoreBefore);

    // A pitch shift of the selected range is requested explicitly; only then does Core process, and nothing registers.
    check('no recipe ran before it was requested', !requests.some(item => item.operation === 'audio_transform'));
    await page.click(`${lab} [data-lab-lane=source]`);
    await selectRange(.25, 1.25);
    const selected = await page.locator(`${lab} [data-edit-summary]`).textContent();
    await page.click(`${header} [data-lab=transform]`);
    await page.check(`${inspector} [name=route][value=sound]`);
    await page.selectOption(`${inspector} [data-sample-form=add-step] [name=operation]`, 'pitch-shift');
    await page.fill(`${inspector} [data-sample-form=add-step] [name=semitones]`, '5');
    await page.click(`${inspector} [data-sample-form=add-step] button`);
    await page.click(`${inspector} [data-lab=run-sound]`);
    await waitStatus(/Preview added|not/, 30000);
    check('the transformed preview registers nothing', await registered() === 1, await status());
    await page.fill(`${inspector} [data-sample-form=save-lane] [name=name]`, 'Hum up a fourth');
    await page.click(`${inspector} [data-sample-form=save-lane] button`);
    await waitStatus(/Saved Sample Hum up a fourth/, 30000);
    const after = await call('audio_list', {project_id: project});
    const derived = after.find(item => item.name === 'Hum up a fourth');
    check('a named derivative is saved from the take', derived && derived.source_asset === take.id && derived.recipe.steps[0].op === 'pitch-shift', JSON.stringify(derived).slice(0, 300));
    check('the derivative pins the selection', Math.abs(derived.recipe.start - Math.round(.25 * rate)) < rate * .01 && Math.abs(derived.recipe.end - Math.round(1.25 * rate)) < rate * .01,
      `${derived.recipe.start} ${derived.recipe.end} · ${selected}`);
    const original = after.find(item => item.id === take.id);
    check('the original take is unchanged', original.sha256 === take.sha256 && original.original_sha256 === take.original_sha256);
    check('the score is still unchanged', (await call('composition_inspect', {project_id: project})).revision === scoreBefore);
    check('no page errors', !errors.length, errors.join(' | '));
    await browser.close();

    // ---- Silence and clipping feedback with other synthetic inputs.
    for (const [file, expectation] of [[silentFile, 'silent'], [clipFile, 'clipping']]) {
      ({browser, page, errors, requests} = await session(file));
      await openSampleLab();
      await record(1200);
      if (expectation === 'clipping') check('clipping is shown while recording', await page.locator(`${header} [data-take-clip]`).isVisible());
      await page.click(`${header} [data-take=stop]`);
      await page.waitForSelector(`${inspector} .take-warning`);
      const warning = await page.locator(`${inspector} .take-warning`).first().textContent();
      check(`a ${expectation} take is reported`, warning.toLowerCase().includes(expectation), warning);
      await discard();
      check(`the ${expectation} take is not kept`, await registered() === 2);
      check(`no page errors (${expectation})`, !errors.length, errors.join(' | '));
      await browser.close();
    }
  } finally {
    await browser.close().catch(() => {});
    fs.rmSync(work, {recursive: true, force: true});
    const failed = results.filter(item => !item.ok);
    console.log(JSON.stringify({project, passed: results.length - failed.length, failed, measurements}, null, 2));
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
