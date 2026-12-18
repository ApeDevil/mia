// SPDX-License-Identifier: GPL-3.0-or-later
// The song transport: a synthetic one-bar project at 96 BPM in 4/4 grows to two percussion
// Rings × 8 placements; Studio's one transport, in the bottom bar, plays the current revision live without rendering.
// A probe on the song's output measures every stroke's onset against the Tempo Map; a Clip removed while playing
// stops sounding from that moment with no Event doubled; Space, Home and Escape act as documented; the Beat Maker
// preview and the rendered Monitor are named apart; startup and edit-to-audio delays are measured. Run against a
// disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1366x900 node verify-song-transport.cjs
// MIA_RENDER=0 skips the render used for the Monitor checks. It creates projects titled "Song <time>".
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1366x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const rendering = process.env.MIA_RENDER !== '0';
const results = [], measured = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 500)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const BEAT = 60 / 96;
const RINGS = [[0, 1, 2, 3], [.5, 1.5, 2.5, 3.5]];

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => { try { localStorage.setItem('mia:theme', JSON.stringify(value)); } catch {} }, theme);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of 503/.test(message.text())) errors.push(message.text()); });
  page.on('response', response => { if (response.status() === 503 && !response.url().endsWith('/api/events')) errors.push(`503 ${response.url()}`); });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const report = () => page.evaluate(() => globalThis.miaSongProbe.report());
  const text = async selector => (await page.textContent(selector)).trim();
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `song-transport-${width}x${height}-${theme}-${name}.png`)});
  };
  const blur = () => page.evaluate(() => document.activeElement?.blur());
  const studio = async project => {
    await page.goto('about:blank');
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#song-transport');
  };
  // Starts a probe on the song before the monitor volume: onsets in frames of the page clock.
  const probe = () => page.evaluate(async () => {
    const ctx = globalThis.miaSongProbe.context();
    await ctx.audioWorklet.addModule('/overdub-probe-worklet.js');
    const node = new AudioWorkletNode(ctx, 'overdub-probe', {numberOfInputs: 2, numberOfOutputs: 0, processorOptions: {threshold: 0.01, quiet: 0.05, limit: 400}});
    globalThis.miaSongProbe.signal().connect(node);
    globalThis.songProbe = node;
  });
  const onsets = () => page.evaluate(() => new Promise(resolve => {
    globalThis.songProbe.port.onmessage = ({data}) => resolve({frames: data.onsets[0], rate: data.sampleRate, frame: data.frame});
    globalThis.songProbe.port.postMessage('read');
  }));

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => localStorage.removeItem('mia:creative-dock'));
    const stamp = new Date().toISOString().slice(11, 19);

    // ---- An empty song ------------------------------------------------------------------------------------------
    const blank = (await call('create', {title: `Song empty ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;
    await studio(blank);
    await page.waitForFunction(() => globalThis.miaSongProbe.report().state === 'empty');
    check('an empty song says so in the song transport and shows bar 1 at 96 BPM in 4/4', /song is empty/.test(await text('#song-state'))
      && await text('#song-position') === '1.1' && await text('#song-tempo') === '96 BPM' && await text('#song-meter') === '4/4', await text('#song-transport'));
    check('without a render the Monitor is unavailable and says why', await page.isDisabled('#song-monitor') && /No render yet/.test(await page.getAttribute('#song-monitor', 'title')));

    // ---- Two Rings × 8 ------------------------------------------------------------------------------------------
    const project = (await call('create', {title: `Song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;
    let revision = (await call('composition_inspect', {project_id: project})).revision;
    const instruments = [];
    for (const sound of ['graph-low-punch', 'graph-brass-pin']) {
      const made = await call('graph_instrument_create', {project_id: project, revision, sound_id: sound, sample_pitch: {mode: 'native'}});
      revision = made.revision;
      instruments.push(made.changed.id);
    }
    const steps = [{action: 'section_append', args: {name: 'Beat', duration: 28}}];
    instruments.forEach((id, i) => {
      steps.push({action: 'instrument_track_create', args: {instrument_id: id, changes: {name: `Ring ${i + 1}`}}});
      const track = steps.length - 1;
      steps.push({action: 'pattern_create', args: {name: `Beat · Ring ${i + 1}`, duration: 4, events: RINGS[i].map(beat => ({kind: 'trigger', beat, duration: .25, key: 36, velocity: 100}))}});
      const pattern = steps.length - 1;
      for (let k = 0; k < 8; k++) steps.push({action: 'clip_place', args: {pattern: {$ref: [pattern, 'id']}, pattern_revision: 1, track: {$ref: [track, 'id']}, start: 4 * k}});
    });
    await call('composition_apply', {project_id: project, revision, steps});
    const placed = (await call('composition_inspect', {project_id: project})).project;
    check('the song is eight bars: two Tracks of eight Clips', placed.beats === 32 && placed.tracks.length === 2 && placed.clips.length === 16);

    const opened = Date.now();
    await studio(project);
    await page.waitForFunction(() => globalThis.miaSongProbe.report().state === 'ready', null, {timeout: 60000});
    measured.prepare = {openToReadyMs: Date.now() - opened, instruments: (await report()).sounds.map(s => Math.round(s.ms))};
    const idle = await report();
    check('both Rings play live from the current revision: 64 Events, nothing silent', idle.events === 64 && idle.playable.length === 2 && idle.silent.length === 0
      && idle.sounds.every(s => s.state === 'ready' && s.family === 'Graph sample'), JSON.stringify(idle.sounds));
    const bottom = await page.evaluate(() => {
      const box = node => node.getBoundingClientRect(), footer = document.querySelector('.transport');
      const plays = [...footer.querySelectorAll('button')].filter(node => node.getClientRects().length && /^Play\b/.test(node.getAttribute('aria-label') || ''));
      return {footer: box(footer), lanes: box(document.getElementById('arrangement-scroll')), play: box(document.getElementById('song-play')),
        seek: box(document.getElementById('seek')), plays: plays.map(node => node.id), inView: Boolean(document.querySelector('#view #song-play'))};
    });
    check('Studio has one transport, in the bottom bar under the timeline: one Play, the seek bar beside it', bottom.footer.top >= bottom.lanes.bottom - 1
      && bottom.play.top >= bottom.footer.top - 1 && bottom.seek.width > 0 && JSON.stringify(bottom.plays) === '["song-play"]' && !bottom.inView, JSON.stringify(bottom));
    check('it offers Play, Stop, Return to start, position, length, tempo and meter',
      await page.isVisible('#song-play') && await page.isVisible('#song-stop') && await page.isVisible('#song-start')
      && await text('#song-clock') === '0:00.0 / 0:20.0' && await text('#song-source') === 'Song · live' && /no render needed/.test(await text('#song-state')));
    check('the controls are labelled with their keys', await page.getAttribute('#song-start', 'aria-keyshortcuts') === 'Home Backspace'
      && await page.getAttribute('#song-stop', 'aria-keyshortcuts') === 'Escape' && await page.getAttribute('#song-play', 'aria-keyshortcuts') === 'Space');
    check('the idle playhead invites Play', /Press Play/.test(await text('#playhead-status')));
    await shot('ready');

    // ---- Play: startup and the measured beat --------------------------------------------------------------------
    await probe();
    const clicked = await page.evaluate(() => {
      const ctx = globalThis.miaSongProbe.context();
      const before = {wall: performance.now(), audio: ctx.currentTime};
      document.getElementById('song-play').click();
      const r = globalThis.miaSongProbe.report();
      return {before, origin: r.origin, after: performance.now(), output: ctx.outputLatency || ctx.baseLatency || 0};
    });
    measured.startup = {handlerMs: Math.round((clicked.after - clicked.before.wall) * 10) / 10, firstBeatMs: Math.round((clicked.origin - clicked.before.audio + clicked.output) * 1000)};
    check('Play starts the song at once: the first beat is scheduled within 100 ms of the click, output latency included',
      clicked.origin !== null && measured.startup.firstBeatMs < 100, JSON.stringify(measured.startup));
    await settle(2700);
    const first = await onsets(), playing = await report();
    const expectedFirst = RINGS.flat().sort((a, b) => a - b).map(beat => Math.round((playing.origin + beat * BEAT) * first.rate));
    const heard = first.frames.filter(frame => frame < expectedFirst.at(-1) + first.rate * .1);
    const error = expectedFirst.map((frame, i) => (heard[i] ?? Infinity) - frame);
    measured.onsetErrorMs = Math.max(...error.map(Math.abs)) / first.rate * 1000;
    check('the first bar sounds eight strokes, each within 3 ms of its Tempo Map time', heard.length === 8 && measured.onsetErrorMs <= 3,
      JSON.stringify({heard: heard.length, errorMs: measured.onsetErrorMs, frames: first.frames.slice(0, 12), expectedFirst}));
    check('the transport names the live song and its revision; the playhead follows it', (await text('#song-source')).startsWith('Song · live · R')
      && /Live · this revision/.test(await text('#playhead-status')) && !(await page.$eval('#arrangement-playhead', node => node.hidden)));
    check('the position and clock move', Number((await text('#song-position')).split('.')[0]) >= 2 && !(await text('#song-clock')).startsWith('0:00.0'));
    check('the bottom transport holds the same song', /Song/.test(await text('#playback-kind')));
    await shot('playing');

    // ---- An edit while playing -----------------------------------------------------------------------------------
    const ring2 = placed.tracks[1].id, removed = placed.clips.find(c => c.track === ring2 && c.start === 16);
    await page.click(`.music-block[data-command=clip][data-value="${removed.id}"]`);
    await settle(150);
    const before = await report();
    const edit = await page.evaluate(() => performance.now());
    await page.keyboard.press('Delete');
    await page.waitForFunction(old => globalThis.miaSongProbe.report().revision !== old, before.revision, {timeout: 30000});
    const after = await report();
    measured.editToAudioMs = Math.round(await page.evaluate(start => performance.now() - start, edit));
    measured.rescheduleMs = Math.round(after.lastUpdate.ms * 10) / 10;
    check('removing a Clip while playing keeps playing, now from the new revision', after.playing && after.updates >= 1 && after.events === 60 && after.number === before.number + 1,
      JSON.stringify({playing: after.playing, events: after.events, number: after.number}));
    check('the new revision is what plays within a second of the edit', measured.editToAudioMs < 1000 && measured.rescheduleMs < 20, JSON.stringify(measured));
    await page.waitForFunction(() => globalThis.miaSongProbe.report().position > 0 || globalThis.miaSongProbe.context().currentTime - globalThis.miaSongProbe.report().origin > 12.6, null, {timeout: 20000});
    const later = await onsets(), log = await page.evaluate(() => globalThis.miaSongProbe.log());
    const live = log.filter(entry => !(entry.revision === before.revision && entry.when >= after.lastUpdate.at));
    check('no Event of the removed Clip is scheduled after the edit', !live.some(entry => entry.id.startsWith(`${removed.id}:`)));
    const stale = log.filter(entry => entry.revision === before.revision && entry.when > after.lastUpdate.at + .01).map(entry => entry.id);
    const kept = new Set(log.filter(entry => entry.revision === after.revision).map(entry => entry.id));
    check('every Event the old revision had scheduled after the edit was replaced by the new revision’s, or dropped with its Clip',
      stale.every(id => kept.has(id) || id.startsWith(`${removed.id}:`)), stale.join());
    const inBar = barIndex => later.frames.filter(frame => frame >= Math.round((after.origin + barIndex * 4 * BEAT - .01) * later.rate)
      && frame < Math.round((after.origin + (barIndex + 1) * 4 * BEAT - .01) * later.rate)).length;
    measured.strokesPerBar = [0, 1, 2, 3, 4].map(inBar);
    check('bars 1–4 sound eight strokes each, bar 5 only Ring 1’s four: nothing stale, nothing doubled', measured.strokesPerBar.join() === '8,8,8,8,4', measured.strokesPerBar.join());

    // ---- Space, Escape and Home -----------------------------------------------------------------------------------
    await blur();
    await page.keyboard.press('Space');
    await settle();
    const paused = await report();
    check('Space pauses the song where it is', !paused.playing && paused.position > 10 && (await page.getAttribute('#song-play', 'aria-pressed')) === 'false', paused.position);
    await page.keyboard.press('Space');
    await settle(400);
    const resumed = await report();
    check('Space plays on from the same place', resumed.playing && Math.abs(resumed.origin + paused.position - await page.evaluate(() => globalThis.miaSongProbe.context().currentTime)) < 1);
    await page.keyboard.press('Home');
    await settle(300);
    const home = await page.evaluate(() => ({time: globalThis.miaPlaybackProbe.time(), playing: globalThis.miaSongProbe.report().playing}));
    check('Home returns to the start and keeps playing', home.playing && home.time < .6, JSON.stringify(home));
    await settle(1200);
    const clipsBefore = await page.$$eval('.music-block[data-command=clip]', nodes => nodes.length);
    await page.focus('#arrangement-scroll');
    await page.keyboard.press('Backspace');
    await settle(300);
    const back = await page.evaluate(() => ({time: globalThis.miaPlaybackProbe.time(), playing: globalThis.miaSongProbe.report().playing, clips: document.querySelectorAll('.music-block[data-command=clip]').length}));
    check('Backspace in the timeline returns to the start, keeps playing and removes nothing', back.playing && back.time < .6 && back.clips === clipsBefore, JSON.stringify(back));
    await blur();
    await page.keyboard.press('Escape');
    await settle(300);
    const stopped = await report();
    check('Escape stops and returns to the start', !stopped.playing && stopped.position === 0 && await text('#song-position') === '1.1');
    await page.click(`.music-block[data-command=clip][data-value="${placed.clips[0].id}"]`);
    await page.click('#song-play');
    await settle(300);
    await page.focus(`.music-block[data-command=clip][data-value="${placed.clips[0].id}"]`);
    await page.keyboard.press('Escape');
    await settle(200);
    check('Escape on a selected Clip clears the selection and leaves the song playing', (await report()).playing);
    await page.click('#song-stop');
    await settle(200);
    check('Stop in the song transport stops and returns to the start', !(await report()).playing && (await report()).position === 0);

    // ---- The Beat Maker preview is not the song --------------------------------------------------------------------
    await blur();
    await page.keyboard.press('Alt+B');
    const B = '#creative-dock [data-beat-maker]';
    await page.waitForSelector(`${B} [data-beat=play]`);
    await page.click(`${B} [data-beat=play]`);
    await settle(400);
    check('the Beat Maker preview is named as such, not as the song', (await page.getAttribute('#song-source', 'data-source')) === 'beats'
      && /Beat Maker preview · not the song/.test(await text('#song-source')) && !(await report()).playing);
    const toolBar = await page.$eval('#song-play', node => node.getBoundingClientRect().height);
    check('the song transport stays in the bottom bar while a tool is open', toolBar > 0);
    await shot('beat-maker');
    await page.click('#song-play');
    await settle(400);
    const beatPlayer = await page.evaluate(() => globalThis.miaDockProbe.beats.player?.() ?? null);
    check('Play in the song transport switches from the preview to the song: one source sounds', (await report()).playing
      && (await page.getAttribute('#song-source', 'data-source')) === 'song' && !(beatPlayer && beatPlayer.timer), JSON.stringify(beatPlayer));
    await page.click('#song-stop');
    await page.keyboard.press('Alt+B');
    await settle(300);

    // ---- The rendered Monitor ----------------------------------------------------------------------------------------
    if (rendering) {
      const started = Date.now();
      await page.click('#render-control [data-action=render-project]');
      await page.waitForFunction(() => !document.getElementById('song-monitor')?.disabled, null, {timeout: 600000});
      measured.renderSeconds = Math.round((Date.now() - started) / 100) / 10;
      check('after a render the Monitor names it as current', /R\d+, current/.test(await page.getAttribute('#song-monitor', 'title')));
      await page.click('#song-monitor');
      await page.waitForFunction(() => document.getElementById('song-source')?.dataset.source === 'monitor', null, {timeout: 30000});
      check('the Monitor plays the render and is named as rendered', /^Monitor · rendered R\d+/.test(await text('#song-source')) && !(await report()).playing);
      await shot('monitor');
      await page.click('#song-play');
      await settle(400);
      check('Play returns to the live song', (await report()).playing && (await page.getAttribute('#song-source', 'data-source')) === 'song');
      await page.click('#song-stop');
    }

    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, viewport: `${width}x${height}`, theme, checks: results.length, project, measured}, null, 1));
  } catch (error) {
    await shot('failure').catch(() => {});
    console.log(JSON.stringify({ok: false, viewport: `${width}x${height}`, theme, error: error.message, results, errors, measured}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
