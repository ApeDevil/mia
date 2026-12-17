// SPDX-License-Identifier: GPL-3.0-or-later
// Voice layout browser check on synthetic projects, against a running Mia:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_OUT=/tmp/voice-layout node verify-voice-layout.cjs
// The dock's Voice puts capture and input left, the take's waveform centred and the take with its edits right, at about
// 25/50/25 of its width; either side folds to a rail. The centre always says what the microphone is doing (waiting for
// permission, counting in, recording, ready, kept and added), what is heard, and offers Stop while it records.
// Chromium's fake capture device plays a synthetic hum: a free take and a take against the click are recorded, a second
// Record asks before replacing the unkept take, the take survives closing and reopening the dock, and Keep places it in
// the arrangement. Nothing leaves the running workspace.
// MIA_SIZES lists parent (screen) sizes; MIA_CHROME is the browser chrome taken from their height (default 87).
// MIA_THEMES lists the themes measured (default dark,light); the interaction part runs once, in the first theme.
// MIA_REPORT=1 measures without failing and skips the interaction part (the before half of a before/after comparison).
// It creates the projects "Voice layout empty <time>" and "Voice layout song <time>" in the running workspace.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const out = process.env.MIA_OUT || '';
const chrome = Number(process.env.MIA_CHROME ?? 87);
const themes = (process.env.MIA_THEMES || 'dark,light').split(',');
const reportOnly = process.env.MIA_REPORT === '1';
const parents = (process.env.MIA_SIZES || '1366x768,1920x1080,2048x1152,3440x1440').split(',').map(s => s.split('x').map(Number));
const results = [], measurements = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok && !reportOnly) throw new Error(`${name} failed ${detail}`);
};
const D = '#creative-dock', V = `${D} [data-voice-desk]`, C = `${D} [data-voice-centre]`;

function hum(file, seconds = 8) {
  const rate = 48000, frames = rate * seconds, data = Buffer.alloc(44 + frames * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + frames * 2, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22); data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) {
    const t = i / rate, swell = 0.5 + 0.5 * Math.sin(2 * Math.PI * 0.5 * t);
    const v = swell * (0.25 * Math.sin(2 * Math.PI * 220 * t) + 0.08 * Math.sin(2 * Math.PI * 440 * t));
    data.writeInt16LE(Math.round(32767 * v), 44 + i * 2);
  }
  fs.writeFileSync(file, data);
}

function voiceLayout() {
  const r = el => { const b = el.getBoundingClientRect(); return {x: Math.round(b.left), y: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height)}; };
  const dock = document.querySelector('#creative-dock'), body = dock.querySelector('.creative-dock-body'), desk = dock.querySelector('[data-voice-desk]');
  const transport = document.querySelector('.transport');
  const part = sel => { const el = dock.querySelector(sel); return el && el.getClientRects().length ? r(el) : null; };
  if (!desk) return {legacy: true, dock: r(dock), body: r(body), bodyScroll: body.scrollHeight - body.clientHeight,
    transportTop: transport ? Math.round(transport.getBoundingClientRect().top) : innerHeight,
    pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, pageOverflowY: document.documentElement.scrollHeight - document.documentElement.clientHeight};
  const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const controls = [...desk.querySelectorAll('button, select, input, meter')].filter(shown);
  const widest = controls.map(el => ({el: el.dataset.dock || el.dataset.overdub || el.dataset.take || el.name || el.tagName, w: Math.round(el.getBoundingClientRect().width)})).sort((a, b) => b.w - a.w)[0];
  const outside = controls.filter(el => {
    const b = el.getBoundingClientRect(), column = el.closest('.voice-side, .voice-centre').getBoundingClientRect();
    return b.left < column.left - 1 || b.right > column.right + 1;
  }).map(el => el.dataset.dock || el.dataset.overdub || el.name || el.className);
  return {dock: r(dock), body: r(body), desk: r(desk), capture: part('[data-voice-side=capture]'), centre: part('[data-voice-centre]'), takes: part('[data-voice-side=takes]'),
    wave: part('[data-voice-wave]'), state: desk.querySelector('[data-voice-state]')?.dataset.voiceState || null, stateText: desk.querySelector('[data-voice-status]')?.textContent.trim() || '',
    monitor: desk.querySelector('[data-voice-monitor]')?.textContent || '', widest, outside, controls: controls.length,
    bodyScroll: body.scrollHeight - body.clientHeight, transportTop: transport ? Math.round(transport.getBoundingClientRect().top) : innerHeight,
    pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    pageOverflowY: document.documentElement.scrollHeight - document.documentElement.clientHeight};
}

async function open(page, project) {
  await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
  await page.waitForSelector('#arrangement-scroll');
  await page.waitForTimeout(400);
  if (!(await page.isVisible(`${D} [data-dock-microphone]`))) await page.click('[data-action=creative-dock][data-value=microphone]');
  await page.waitForSelector(`${D} [data-dock-recorder] [data-take=start]`);
  await page.waitForTimeout(400);
}
const state = page => page.getAttribute(`${C} [data-voice-state]`, 'data-voice-state');


async function main() {
  if (out) fs.mkdirSync(out, {recursive: true});
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-voice-'));
  const fake = path.join(work, 'hum.wav');
  hum(fake);
  const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${fake}`, '--autoplay-policy=no-user-gesture-required']});
  const setup = await browser.newPage();
  const errors = [];
  const call = (page, operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token}, body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  await setup.goto(appURL);
  await setup.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
  const stamp = new Date().toISOString().slice(11, 19);
  const empty = (await call(setup, 'create', {title: `Voice layout empty ${stamp}`, kind: 'composition', schema_version: 2})).project;
  const song = (await call(setup, 'create', {title: `Voice layout song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;
  const act = async (operation, args) => call(setup, operation, {project_id: song, revision: (await call(setup, 'composition_inspect', {project_id: song})).revision, ...args});
  for (const name of ['Intro', 'Verse', 'Chorus', 'Outro']) await act('section_append', {name, duration: 16});

  try {
    for (const theme of themes) for (const [pw, ph] of parents) {
      const width = pw, height = ph - chrome, size = `${pw}x${ph}`;
      const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
      await context.addInitScript(value => { localStorage.setItem('mia:theme', JSON.stringify(value)); localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:studio-layout'); localStorage.removeItem('mia:voice-sides'); }, theme);
      const page = await context.newPage();
      page.on('pageerror', e => errors.push(`${size} ${theme}: ${e.message}`));
      for (const [label0, project] of [['song', song], ['empty', empty]]) {
        const label = `${size} ${theme} ${label0}`;
        await open(page, project);
        const at = await page.evaluate(voiceLayout);
        measurements[label] = at;
        if (out) await page.screenshot({path: path.join(out, `${size}-${theme}-${label0}.png`)});
        check(`${label}: no page overflow`, at.pageOverflowX <= 1 && at.pageOverflowY <= 1, JSON.stringify([at.pageOverflowX, at.pageOverflowY]));
        check(`${label}: the dock stays above the transport`, at.body.b <= at.transportTop + 1, JSON.stringify([at.body.b, at.transportTop]));
        if (reportOnly && at.legacy) continue;
        const share = part => part.w / at.desk.w;
        measurements[label].shares = {capture: Math.round(share(at.capture) * 100), centre: Math.round(share(at.centre) * 100), takes: Math.round(share(at.takes) * 100)};
        check(`${label}: capture left, waveform centred, take right at about 25/50/25`, at.capture.r <= at.centre.x && at.centre.r <= at.takes.x
          && share(at.capture) >= 0.16 && share(at.capture) <= 0.32 && share(at.centre) >= 0.4 && share(at.centre) <= 0.6 && share(at.takes) >= 0.18 && share(at.takes) <= 0.34,
          JSON.stringify(measurements[label].shares));
        check(`${label}: the waveform spans its column and takes most of its height`, at.wave && at.wave.w >= at.centre.w - 2 && at.wave.h >= Math.min(120, 0.5 * at.centre.h),
          JSON.stringify({wave: at.wave, centre: at.centre}));
        check(`${label}: the centre says no take is there yet and what is heard`, at.state === 'idle' && /No take/.test(at.stateText) && /never played back/.test(at.monitor), at.stateText);
        check(`${label}: no control stretches (widest under 30 % of Voice)`, at.widest.w <= 0.3 * at.desk.w, JSON.stringify(at.widest));
        check(`${label}: every control sits inside its column`, !at.outside.length, at.outside.join());
        check(`${label}: Voice fills the dock without scrolling it`, at.bodyScroll <= 1 && at.desk.b <= at.body.b + 1, JSON.stringify([at.bodyScroll, at.desk, at.body]));
      }
      if (!reportOnly && theme === themes[0] && size === '1920x1080') await interact(page, call, song, size);
      await context.close();
    }
  } finally {
    await browser.close();
    fs.rmSync(work, {recursive: true, force: true});
  }
  check('no page errors', !errors.length, errors.join(' | '));
  if (out) fs.writeFileSync(path.join(out, 'voice-layout.json'), JSON.stringify({results, measurements}, null, 2));
  const failed = results.filter(r => !r.ok);
  console.log(`${results.length - failed.length}/${results.length} voice layout checks passed`);
  for (const r of failed) console.log(`FAIL ${r.name} ${r.detail}`);
  if (failed.length && !reportOnly) process.exitCode = 1;
}

async function interact(page, call, song, size) {
  await open(page, song);
  const shot = name => out ? page.screenshot({path: path.join(out, `${size}-${name}.png`)}) : null;

  // A free take: the centre follows permission, recording with the live level and Stop, then the take's waveform.
  await page.click(`${D} [data-dock-recorder] [data-take=start]`);
  await page.waitForFunction(sel => ['requesting', 'recording'].includes(document.querySelector(sel)?.dataset.voiceState), `${C} [data-voice-state]`);
  await page.waitForFunction(sel => document.querySelector(sel)?.dataset.voiceState === 'recording', `${C} [data-voice-state]`);
  await page.waitForTimeout(1500);
  check('recording: the centre shows Recording with Stop and the free take', await page.isVisible(`${C} [data-dock=voice-stop]`) && /Recording/.test(await page.textContent(`${C} [data-voice-status]`)) && /free take/.test(await page.textContent(`${C} [data-voice-detail]`)));
  const trace = await page.getAttribute(`${C} [data-voice-trace]`, 'd');
  check('recording: the live level is drawn in the centre', (trace.match(/M/g) || []).length > 5, trace.slice(0, 60));
  await shot('recording');
  await page.click(`${C} [data-dock=voice-stop]`);
  await page.waitForFunction(sel => document.querySelector(sel)?.dataset.voiceState === 'ready', `${C} [data-voice-state]`);
  check('ready: the centre shows the take waveform', ((await page.getAttribute(`${C} .voice-peaks`, 'd')) || '').length > 100);
  check('ready: the take and its Keep form are on the right', await page.isVisible(`${D} [data-voice-side=takes] [data-dock-take=ready]`) && await page.isVisible(`${D} [data-voice-side=takes] [data-take-form=keep]`));

  // Draft protection: Record again asks in the centre first, with Keep the take focused; Enter keeps it.
  await page.click(`${D} [data-dock-recorder] [data-take=start]`);
  await page.waitForSelector(`${C} [data-voice-confirm]`);
  check('replace: the question is in the centre and Keep the take has the focus', await page.evaluate(() => document.activeElement?.dataset.dock === 'mic-keep'));
  await shot('replace');
  await page.keyboard.press('Enter');
  await page.waitForSelector(`${C} [data-voice-confirm]`, {state: 'detached'});
  check('replace: keeping leaves the take ready', await state(page) === 'ready');

  // Sides fold by keyboard; with Capture folded the centre offers Record.
  await page.focus(`${D} [data-dock=voice-side][data-value=capture]`);
  await page.keyboard.press('Enter');
  await page.waitForFunction(sel => document.querySelector(sel)?.dataset.hiddenSides.includes('capture'), V);
  const folded = await page.evaluate(voiceLayout);
  check('fold: Capture folds to a rail and the centre widens', folded.capture.w < 60 && folded.centre.w > 0.6 * folded.desk.w, JSON.stringify({capture: folded.capture, centre: folded.centre}));
  check('fold: the toggle reports it and keeps the focus', await page.evaluate(() => document.activeElement?.dataset.dock === 'voice-side' && document.activeElement.getAttribute('aria-expanded') === 'false'));
  check('fold: the centre offers Record while Capture is folded', await page.isVisible(`${C} [data-dock=voice-record]`));
  await page.focus(`${D} [data-dock=voice-side][data-value=takes]`);
  await page.keyboard.press('Space');
  await page.waitForFunction(sel => document.querySelector(sel)?.dataset.hiddenSides.includes('takes'), V);
  const both = await page.evaluate(voiceLayout);
  check('fold: with both sides folded the waveform takes nearly the whole width', both.wave.w > 0.85 * both.desk.w, JSON.stringify({wave: both.wave, desk: both.desk}));
  await shot('folded');
  await page.keyboard.press('Enter');
  await page.focus(`${D} [data-dock=voice-side][data-value=capture]`);
  await page.keyboard.press('Enter');
  await page.waitForFunction(sel => !document.querySelector(sel)?.dataset.hiddenSides, V);
  check('fold: the sides open again', (await page.evaluate(voiceLayout)).capture.w > 150);

  // Against the click: R records, the confirmation protects the free take, the centre states the monitor and Stop.
  await page.selectOption(`${D} [data-dock-voice] [name=overdub-source]`, 'click');
  await page.selectOption(`${D} [data-dock-voice] [name=overdub-count]`, '0');
  await page.focus(`${D} [data-dock=voice-side][data-value=capture]`);
  await page.keyboard.press('r');
  await page.waitForSelector(`${C} [data-voice-confirm]`);
  check('replace: R with an unkept take asks first', /against the song/.test(await page.textContent(`${C} [data-voice-confirm]`)));
  await page.click(`${C} [data-dock=mic-replace]`);
  await page.waitForFunction(sel => document.querySelector(sel)?.dataset.voiceState === 'recording', `${C} [data-voice-state]`, {timeout: 30000});
  await page.waitForTimeout(2500);
  check('song: the centre says the click is heard and the microphone is not played back', /Hearing/.test(await page.textContent(`${C} [data-voice-monitor]`)) && /never played back/.test(await page.textContent(`${C} [data-voice-monitor]`)), await page.textContent(`${C} [data-voice-monitor]`));
  check('song: the centre says the take runs against the song', /against the song/.test(await page.textContent(`${C} [data-voice-detail]`)));
  await page.focus(`${D} [data-dock=voice-side][data-value=capture]`);
  await page.keyboard.press('r');
  await page.waitForFunction(sel => document.querySelector(sel)?.dataset.voiceState === 'ready', `${C} [data-voice-state]`, {timeout: 30000});
  check('song: R stops; the waveform marks the passes and the passage start', await page.$(`${C} [data-voice-pass]`) && await page.$(`${C} [data-voice-zero]`) && await page.isVisible(`${D} [data-voice-side=takes] [data-dock-take=voice]`));
  await shot('voice-take');

  // Reopening keeps the take.
  const before = await page.getAttribute(`${C} .voice-peaks`, 'd');
  await page.click(`${D} [data-dock=close]`);
  await page.waitForTimeout(500);
  await page.click('[data-action=creative-dock][data-value=microphone]');
  await page.waitForFunction(sel => document.querySelector(sel)?.dataset.voiceState === 'ready', `${C} [data-voice-state]`);
  check('reopen: the take and its waveform are still there', await page.getAttribute(`${C} .voice-peaks`, 'd') === before);

  // Keep places it; the centre shows the added take and where.
  const form = `${D} [data-voice-side=takes] [data-take-form=keep]`;
  await page.fill(`${form} [name=creator]`, 'Synthetic test');
  await page.check(`${form} [name=attest]`);
  await page.click(`${form} button.primary`);
  await page.waitForFunction(sel => document.querySelector(sel)?.dataset.voiceState === 'placed', `${C} [data-voice-state]`, {timeout: 60000});
  const inspected = await call(page, 'composition_inspect', {project_id: song});
  const clips = inspected.project.audio_clips || [];
  check('placed: the take is one Audio Clip on a new Audio Track', clips.length === 1 && (inspected.project.audio_tracks || []).length === 1, JSON.stringify(clips).slice(0, 300));
  check('placed: the centre says where it was added and keeps its waveform', /Added/.test(await page.textContent(`${C} [data-voice-status]`)) && /bar/.test(await page.textContent(`${C} [data-voice-detail]`)) && Boolean(await page.$(`${C} .voice-wave-svg.placed .voice-peaks`)));
  await shot('placed');
}

main().catch(error => { console.error(error); process.exit(1); });
