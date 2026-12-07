// SPDX-License-Identifier: GPL-3.0-or-later
// Microphone take (#29) browser check. Chromium's fake capture device plays synthetic WAV files (a hum, silence,
// full-scale clipping) as the microphone, so no real microphone or private audio is involved.
// Covers: start/stop with level feedback, no network or Core processing before the first preview, light on-device
// variations, cancel, discard, navigation and device failure releasing the microphone, denied permission and a
// missing device (stubbed getUserMedia errors), silence and clipping warnings, the take limit, keeping a take through
// the recording import and making a pitch-shifted named derivative in Sample Lab with the original unchanged.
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
  const recorder = '[data-take-recorder]', editor = '[data-audio-editor]';
  // Selects the take's only slice in the Audio Editor and trims it to start..end seconds of the source.
  const selectSlice = async (start, end) => {
    await page.locator(`${editor} [data-edit-svg]`).scrollIntoViewIfNeeded();
    const box = await page.locator(`${editor} [data-edit-svg]`).boundingBox();
    await page.mouse.click(box.x + 4, box.y + 80);
    await page.fill(`${editor} [data-edit-form=slice] [name=start]`, String(start));
    await page.fill(`${editor} [data-edit-form=slice] [name=end]`, String(end));
    await page.fill(`${editor} [data-edit-form=slice] [name=at]`, '0');
    await page.click(`${editor} [data-edit-form=slice] button`);
  };
  const takeMessage = () => page.locator(`${recorder} [data-take-message]`).textContent();
  const released = () => page.evaluate(() => globalThis.__takeStreams.every(stream => stream.getTracks().every(track => track.readyState === 'ended'))
    && globalThis.__takeContexts.every(context => context.state === 'closed'));
  const waitReleased = () => page.waitForFunction(() => globalThis.__takeStreams.every(stream => stream.getTracks().every(track => track.readyState === 'ended'))
    && globalThis.__takeContexts.every(context => context.state === 'closed'), null, {timeout: 5000});
  let project;
  const openSampleLab = async () => {
    await page.goto(`${appURL}#lab?view=Sample&project=${project}`);
    await page.waitForSelector(`${recorder}:not([hidden]) h2`);
  };
  const record = async milliseconds => {
    await page.click(`${recorder} [data-take=start]`);
    await page.waitForSelector(`${recorder} [data-take=stop]`, {timeout: 10000});
    await page.waitForTimeout(milliseconds);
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
    check('Sample Lab offers to record a take', await page.locator(`${recorder} [data-take=start]`).isVisible());
    check('the recorder explains permission and that nothing is monitored or kept',
      /asks the browser for access.*never plays the input back.*keeps nothing until you choose Keep/s.test(await page.locator(recorder).textContent()));

    // ---- Record a hum: live state and level, then Stop. No API request from Start until the first preview plays.
    const startedAt = Date.now();
    await record(1500);
    check('the recording state is shown', await page.locator(`${recorder} .take-live`).isVisible());
    check('the elapsed time counts', /\d\.\d\d s of 30 s/.test(await page.locator(`${recorder} [data-take-time]`).textContent()));
    const level = await page.locator(`${recorder} [data-take-level]`).evaluate(node => node.value);
    check('the input level meter moves', level > .05, level);
    check('no clipping is reported for the hum', await page.locator(`${recorder} [data-take-clip]`).isHidden());
    const stopAt = Date.now();
    await page.click(`${recorder} [data-take=stop]`);
    await page.waitForSelector(`${editor} [data-edit-slice]`);
    await waitReleased();
    check('stopping releases the microphone and its audio context', await released());
    check('the take shows duration, rate and peak', /\d\.\d\d s · \d+ Hz · mono · peak -\d/.test(await page.locator(recorder).textContent()));
    check('the hum is neither silent nor clipped', !(await page.locator(`${recorder} .take-warning`).count()));
    await page.click(`${editor} [data-edit=play]`);
    await page.waitForFunction(() => !document.getElementById('player').paused && document.getElementById('player').currentTime > 0, null, {timeout: 5000});
    measurements.stop_to_first_sound_ms = Date.now() - stopAt;
    check('the take auditions from the page', (await page.locator('#playing').textContent()) === 'Microphone take (not kept yet) · edited sequence');
    check('the audition source is local to the page', (await page.evaluate(() => document.getElementById('player').src)).startsWith('blob:'));
    const early = requests.filter(item => item.at >= startedAt);
    check('capture and first preview make no API request', early.length === 0, JSON.stringify(early));

    // ---- Light on-device variation of a selected slice (0.2–1.2 s): gain, fades and playback rate.
    await selectSlice(.2, 1.2);
    await page.click(`${editor} .editor-details summary`);
    await page.fill(`${editor} [name=gainDb]`, '-6');
    await page.fill(`${editor} [name=fadeIn]`, '0.05');
    await page.fill(`${editor} [name=playbackRate]`, '1.5');
    const variationAt = Date.now();
    await page.click(`${editor} [data-edit-form=variation] button`);
    await page.waitForFunction(() => document.getElementById('playing').textContent.endsWith('variation preview'));
    await page.waitForFunction(() => !document.getElementById('player').paused, null, {timeout: 5000});
    const duration = await page.evaluate(() => document.getElementById('player').duration);
    check('playback rate 1.5 shortens a 1 s selection', Math.abs(duration - 1 / 1.5) < .01, duration);
    measurements.variation_to_sound_ms = Date.now() - variationAt;
    check('variations stay on the device', requests.filter(item => item.at >= startedAt).length === 0);

    // ---- Discard: nothing registered and the score is unchanged.
    await page.click(`${recorder} [data-take=discard]`);
    check('discard confirms nothing was kept', (await takeMessage()).includes('Nothing was kept'));
    check('a discarded take registers nothing', await registered() === 0);

    // ---- Cancel while recording.
    await record(400);
    await page.click(`${recorder} [data-take=cancel]`);
    await waitReleased();
    check('cancel releases the microphone', await released());
    check('cancel confirms nothing was kept', (await takeMessage()).includes('Recording cancelled'));

    // ---- Navigation while recording releases the microphone.
    await record(400);
    await page.click('#nav [data-value=Studio]');
    await waitReleased();
    check('leaving Sample Lab while recording releases the microphone', await released());

    // ---- Device failure: the capture track ends; the partial take is discarded.
    await openSampleLab();
    await record(400);
    await page.evaluate(() => globalThis.__takeStreams.at(-1).getAudioTracks()[0].dispatchEvent(new Event('ended')));
    await page.waitForFunction(() => document.querySelector('[data-take-message]')?.textContent.includes('stopped delivering audio'));
    await waitReleased();
    check('a device failure releases the microphone and discards the take', await released() && await registered() === 0);

    // ---- Denied permission and a missing device (synthetic getUserMedia errors).
    for (const [failure, expected] of [['NotAllowedError', 'denied'], ['NotFoundError', 'No usable microphone']]) {
      await page.evaluate(name => { globalThis.__takeFailure = name; }, failure);
      await page.click(`${recorder} [data-take=start]`);
      await page.waitForFunction(text => document.querySelector('[data-take-message]')?.textContent.includes(text), expected);
      check(`${failure} is explained`, await page.locator(`${recorder} [data-take=start]`).isVisible(), await takeMessage());
    }
    await page.evaluate(() => { globalThis.__takeFailure = null; });

    // ---- Take limit: recording stops on its own at 30 s and keeps the take for review.
    if (process.env.MIA_TAKE_LIMIT_CHECK !== '0') {
      await page.click(`${recorder} [data-take=start]`);
      await page.waitForSelector(`${recorder} [data-take=edit]`, {timeout: 40000});
      check('the take limit stops recording', (await takeMessage()).includes('30 s take limit'));
      check('the limited take is 30 s long', /30\.00 s · /.test(await page.locator(recorder).textContent()));
      await waitReleased();
      await page.click(`${recorder} [data-take=discard]`);
    }

    // ---- Keep a take, then work with it in Sample Lab.
    await record(2000);
    await page.click(`${recorder} [data-take=stop]`);
    await page.waitForSelector(`${editor} [data-edit-slice]`);
    await selectSlice(.25, 1.25);
    // Keep only the original take: no edited sequence is saved when its name is empty.
    await page.fill(`${recorder} [name=sequence_name]`, '');
    await page.fill(`${recorder} [name=name]`, 'Hum take');
    await page.fill(`${recorder} [name=creator]`, 'Browser fixture');
    await page.check(`${recorder} [name=attest]`);
    const keepRequests = requests.length;
    await page.click(`${recorder} [data-take-form=keep] button:not([type=button])`);
    await page.waitForSelector('[data-sample-body] [data-wave]', {timeout: 15000});
    const imports = requests.slice(keepRequests).filter(item => item.path === '/api/audio-import');
    check('keeping uses the existing recording import once', imports.length === 1, JSON.stringify(imports));
    const rows = await call('audio_list', {project_id: project});
    check('the take is registered once as a recording', rows.length === 1 && rows[0].category === 'recording', JSON.stringify(rows).slice(0, 200));
    const take = rows[0];
    check('the take is declared self-recorded and private', take.rights.method === 'original' && take.rights.review_status === 'user-attested'
      && take.rights.use && take.rights.modify && !take.rights.redistribute && take.clearance === 'private-use-review', JSON.stringify(take.rights));
    check('the take keeps its name and mono 24-bit working audio', take.name === 'Hum take' && take.channels === 1 && take.canonical_encoding === 'PCM_24');
    const rate = take.sample_rate;
    check('Sample Lab opens the kept take with the selected slice\'s region', (await page.locator('[data-sample-body]').textContent())
      .includes(`Selected ${Math.round(.25 * rate)}–${Math.round(1.25 * rate)} frames`), await page.locator('[data-sample-body] .tools span').first().textContent());
    check('keeping a take does not change the score', (await call('composition_inspect', {project_id: project})).revision === scoreBefore);

    // Dry source selection and a pitch-preserving transform are requested explicitly; only then does Core process.
    check('no recipe ran before it was requested', !requests.some(item => item.operation === 'audio_transform'));
    await page.click('[data-sample=selection]');
    await page.waitForFunction(() => document.getElementById('playing').textContent === 'Source selection', null, {timeout: 15000});
    await page.selectOption('[data-sample-form=step] [name=operation]', 'pitch-shift');
    await page.fill('[data-sample-form=step] [name=semitones]', '5');
    await page.click('[data-sample-form=step] button');
    await page.waitForSelector('text=pitch-shift');
    await page.click('[data-sample-form=transform] button');
    await page.waitForFunction(() => document.getElementById('playing').textContent === 'Processed selection', null, {timeout: 30000});
    check('the transformed preview registers nothing', await registered() === 1);
    await page.fill('[data-sample-form=transform] [name=name]', 'Hum up a fourth');
    await page.click('[data-sample-form=transform] button');
    await page.waitForFunction(() => document.querySelector('[data-message]')?.textContent.includes('Saved a new immutable sample'), null, {timeout: 30000});
    const after = await call('audio_list', {project_id: project});
    const derived = after.find(item => item.name === 'Hum up a fourth');
    check('a named derivative is saved from the take', derived && derived.source_asset === take.id && derived.recipe.steps[0].op === 'pitch-shift', JSON.stringify(derived).slice(0, 300));
    check('the derivative pins the selection', derived.recipe.start === Math.round(.25 * rate) && derived.recipe.end === Math.round(1.25 * rate));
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
      if (expectation === 'clipping') check('clipping is shown while recording', await page.locator(`${recorder} [data-take-clip]`).isVisible());
      await page.click(`${recorder} [data-take=stop]`);
      await page.waitForSelector(`${recorder} .take-warning`);
      const warning = await page.locator(`${recorder} .take-warning`).first().textContent();
      check(`a ${expectation} take is reported`, warning.toLowerCase().includes(expectation), warning);
      await page.click(`${recorder} [data-take=discard]`);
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
