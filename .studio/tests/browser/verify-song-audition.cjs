// SPDX-License-Identifier: GPL-3.0-or-later
// Isolating the beat and auditioning new layers on the live song: a synthetic one-bar project at 96 BPM in 4/4 grows to
// three percussion Rings × 8 placements (Ring 1 and Ring 2 are the beat, Ring 3 the layer above it). Bars 5–6 loop while
// a probe on the song's output counts each repetition's strokes: the full song, both beat Tracks soloed from their
// headers, Mute over Solo, a volume trim, and Restore. P previews a Clip alone and looped, P again restores the mix and
// what Play covers. With the loop playing, LYNXtone and the Beat Maker open without stopping it; the Beat Maker's loop
// joins as a layer on the song's clock, an opened placed rhythm hides its own Clips so the backing never sounds twice,
// and leaving the tool leaves no voice or note sounding. Nothing but Add writes. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1366x900 node verify-song-audition.cjs
// It creates a project titled "Audition <time>".
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1366x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [], measured = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 500)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const BEAT = 60 / 96;
const RINGS = [[0, 1, 2, 3], [.5, 2.5], [1.5, 3.5]];
const SOUNDS = ['graph-low-punch', 'graph-brass-pin', 'graph-paper-snap'];
const WRITES = /apply|_edit|_set|_create|_add|_remove|undo|redo|_place|_move|import|delete|render/;

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => { try { localStorage.setItem('mia:theme', JSON.stringify(value)); } catch {} }, theme);
  const page = await context.newPage();
  const errors = [], operations = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of 503/.test(message.text())) errors.push(message.text()); });
  page.on('response', response => { if (response.status() === 503 && !response.url().endsWith('/api/events')) errors.push(`503 ${response.url()}`); });
  context.on('request', request => {
    try { const operation = JSON.parse(request.postData() || '{}').operation; if (operation) operations.push(operation); } catch {}
  });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const report = () => page.evaluate(() => globalThis.miaSongProbe.report());
  const places = () => page.evaluate(() => globalThis.miaPlacesProbe.of());
  const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const blur = () => page.evaluate(() => document.activeElement?.blur());
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `song-audition-${width}x${height}-${theme}-${name}.png`)});
  };
  const writesSince = from => operations.slice(from).filter(op => WRITES.test(op));
  const header = (track, control) => `[data-track-header="${track}"] [data-action=track-monitor][data-control=${control}]`;
  const probe = () => page.evaluate(async () => {
    const ctx = globalThis.miaSongProbe.context();
    await ctx.audioWorklet.addModule('/overdub-probe-worklet.js');
    globalThis.songProbe?.disconnect();
    const node = new AudioWorkletNode(ctx, 'overdub-probe', {numberOfInputs: 2, numberOfOutputs: 0, processorOptions: {threshold: 0.01, quiet: 0.05, limit: 400}});
    globalThis.miaSongProbe.signal().connect(node);
    globalThis.songProbe = node;
  });
  const onsets = () => page.evaluate(() => new Promise(resolve => {
    globalThis.songProbe.port.onmessage = ({data}) => resolve({frames: data.onsets[0], rate: data.sampleRate});
    globalThis.songProbe.port.postMessage('read');
  }));
  // The strokes heard in one repetition of the loop (leg), once it has passed.
  const legStrokes = async leg => {
    await page.waitForFunction(k => (globalThis.miaSongProbe.report().leg ?? -1) > k, leg, {timeout: 30000});
    await settle(120);
    const r = await report(), heard = await onsets(), length = r.plan.to - r.plan.from;
    const from = r.begun + (leg === 0 ? 0 : (r.plan.to - r.start) + (leg - 1) * length);
    return heard.frames.filter(frame => frame >= Math.round((from - .01) * heard.rate) && frame < Math.round((from + length - .01) * heard.rate)).length;
  };
  const legNow = async () => (await report()).leg;

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:song-places'); localStorage.setItem('mia:snap', JSON.stringify('bar')); });
    const stamp = new Date().toISOString().slice(11, 19);
    const project = (await call('create', {title: `Audition ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;
    let revision = (await call('composition_inspect', {project_id: project})).revision;
    const instruments = [];
    for (const sound of SOUNDS) {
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
    const built = await call('composition_apply', {project_id: project, revision, steps});
    revision = built.revision;
    const tracks = built.project.tracks.map(track => track.id);
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#song-transport');
    await page.waitForFunction(() => globalThis.miaSongProbe.report().state === 'ready', null, {timeout: 90000});
    const start = operations.length;

    // ---- Header controls act on the live song without a render ----------------------------------------------------
    const toggle = await page.$eval(header(tracks[0], 'solo'), node => ({disabled: node.getAttribute('aria-disabled'), source: node.dataset.source, title: node.title}));
    check('without a render, M and S in the headers act on the live song', toggle.disabled === 'false' && toggle.source === 'song' && /live song/.test(toggle.title), JSON.stringify(toggle));
    check('the song transport offers Preview and a disabled Restore mix', await page.isVisible('#song-preview') && await page.isDisabled('#song-restore')
      && await page.getAttribute('#song-preview', 'aria-keyshortcuts') === 'P');

    // ---- Loop bars 5–6 and count each repetition --------------------------------------------------------------------
    await page.click('#song-range-menu summary');
    await page.fill('[name=song-range-from]', '5');
    await page.fill('[name=song-range-to]', '6');
    await page.press('[name=song-range-to]', 'Enter');
    await page.click('#song-range-menu summary');
    await blur();
    await page.keyboard.press('l');
    await settle(150);
    check('bars 5–6 loop', (await places()).loop && (await places()).range.start === 16 && (await places()).range.end === 24);
    await probe();
    await page.click('#song-play');
    measured.full = await legStrokes(0);
    check('a repetition of the full song sounds 16 strokes', measured.full === 16, measured.full);
    await page.click(header(tracks[0], 'solo'));
    await page.click(header(tracks[1], 'solo'));
    let leg = await legNow();
    measured.beat = await legStrokes(leg + 1);
    const soloed = await report();
    check('soloing both beat Tracks from their headers isolates the beat: 12 strokes, Ring 3 silent, still playing', measured.beat === 12 && soloed.playing
      && soloed.monitor[tracks[0]].solo && soloed.monitor[tracks[1]].solo && !(await page.evaluate(id => globalThis.miaSongProbe.report().monitor[id]?.solo, tracks[2])), measured.beat);
    check('the headers show the solo and the silenced Track', await page.getAttribute(header(tracks[0], 'solo'), 'aria-pressed') === 'true'
      && await page.$eval(`[data-track-header="${tracks[2]}"]`, node => node.hasAttribute('data-silent')) && !(await page.isDisabled('#song-restore')));
    await page.click(header(tracks[1], 'mute'));
    leg = await legNow();
    measured.muted = await legStrokes(leg + 1);
    check('Mute wins over Solo: only Ring 1 sounds', measured.muted === 8, measured.muted);
    const levels = await page.$$eval('[data-track-level]', nodes => nodes.map(node => node.dataset.level));
    check('the levels follow what is heard', levels.join() === 'live,silent,silent', levels.join());
    await shot('isolated');
    await page.click('#song-restore');
    leg = await legNow();
    measured.restored = await legStrokes(leg + 1);
    check('Restore mix brings every Track back while playing', measured.restored === 16 && Object.keys((await report()).monitor).length === 0 && await page.isDisabled('#song-restore'), measured.restored);

    // ---- Volume trim in the Mixer -------------------------------------------------------------------------------------
    await page.keyboard.press('x');
    await page.waitForSelector('[data-live-mix]');
    await page.fill(`[name=live-volume][data-track="${tracks[2]}"]`, '-12');
    await settle(150);
    check('the Mixer’s live rows trim a Track’s volume, temporarily', (await report()).monitor[tracks[2]].volume === -12
      && (await page.textContent(`[data-live-db="${tracks[2]}"]`)).trim() === '−12 dB'.replace('−', '-') && !(await page.isDisabled('#song-restore')));
    await page.click('[data-live-mix] [data-action=live-monitor][data-control=mute][data-value="' + tracks[0] + '"]');
    check('the Mixer and the headers share one setting', await page.getAttribute(header(tracks[0], 'mute'), 'aria-pressed') === 'true');
    await shot('mixer');
    await page.click('[data-live-mix] [data-action=live-restore]');
    await page.keyboard.press('x');
    await settle(150);

    // ---- Preview a Clip and restore -------------------------------------------------------------------------------------
    const clip = built.project.clips.find(c => c.track === tracks[2] && c.start === 24);
    await page.click(`.music-block[data-command=clip][data-value="${clip.id}"]`);
    await settle(150);
    await page.keyboard.press('p');
    await settle(300);
    const previewed = await report(), previewPlaces = await places();
    check('P previews the selected Clip alone, looped over its own bars, while playing', previewed.playing && previewed.monitor[tracks[2]].solo
      && !previewed.monitor[tracks[0]]?.solo && previewPlaces.range.start === 24 && previewPlaces.range.end === 28 && previewPlaces.loop
      && await page.getAttribute('#song-preview', 'aria-pressed') === 'true', JSON.stringify(previewPlaces));
    leg = await legNow();
    measured.preview = await legStrokes(leg + 1);
    check('the previewed Clip sounds its 2 strokes per repetition', measured.preview === 2, measured.preview);
    await page.keyboard.press('p');
    await settle(300);
    const back = await places();
    check('P again restores the mix and what Play covered', back.range.start === 16 && back.range.end === 24 && back.loop && Object.keys((await report()).monitor).length === 0
      && (await report()).playing && await page.getAttribute('#song-preview', 'aria-pressed') === 'false', JSON.stringify(back));
    check('monitoring and previewing wrote nothing', writesSince(start).length === 0, writesSince(start).join());

    // ---- LYNXtone opens over the playing song ---------------------------------------------------------------------------
    await page.waitForFunction(() => globalThis.miaPlacesProbe.of().range.start === 16 && (globalThis.miaSongProbe.report().leg ?? 0) >= 0);
    const before = await report();
    await blur();
    await page.keyboard.press('Alt+K');
    await page.waitForSelector('#creative-dock [data-kb-mode]', {timeout: 60000});
    await settle(500);
    const keys = await report();
    check('opening LYNXtone keeps the song playing on the same clock', keys.playing && keys.started === before.started && keys.begun === before.begun
      && await page.getAttribute('#song-source', 'data-source') === 'song');
    await page.click('#creative-dock [data-kb=toggle]');
    await page.waitForSelector('#creative-dock [data-kb-mode=on]');
    for (const code of ['KeyA', 'KeyH']) { await page.keyboard.down(code); await settle(150); await page.keyboard.up(code); await settle(100); }
    check('keys played over the song leave nothing held and the song plays on', (await page.evaluate(() => globalThis.miaKeyboardProbe.held().length)) === 0 && (await report()).playing);
    await page.keyboard.press('Escape');
    await settle(150);

    // ---- The Beat Maker joins the song as a layer -----------------------------------------------------------------------
    await blur();
    await page.keyboard.press('Alt+B');
    const B = '#creative-dock [data-beat-maker]';
    await page.waitForSelector(`${B} [data-beat=play]`);
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(16));
    await settle(200);
    check('opening the Beat Maker keeps the song playing', (await report()).playing && (await report()).started === before.started);
    const writesBeforeLayer = operations.length;
    await page.click(`${B} [data-beat=play]`);
    await settle(1500);
    const layered = await report(), log = await page.evaluate(() => globalThis.miaSongProbe.log());
    check('Play in the Beat Maker joins the playing song as a layer instead of replacing it', layered.playing && layered.started === before.started
      && layered.layers.includes('beat-maker') && await beats('playing') && (await beats('song')).layered && !(await beats('song')).layered.started
      && await page.getAttribute('#song-source', 'data-source') === 'song', JSON.stringify({layers: layered.layers, started: layered.started}));
    const strokes = log.filter(entry => entry.layer === 'beat-maker'), events = log.filter(entry => !entry.layer);
    const onBeat = strokes.filter(s => Math.abs(((s.at / BEAT) % 1 + 1) % 1) < 1e-6 || Math.abs(((s.at / BEAT) % 1) - 1) < 1e-6);
    const aligned = onBeat.filter(s => events.some(e => Math.abs(e.when - s.when) < 1e-9));
    measured.layer = {strokes: strokes.length, onBeat: onBeat.length, aligned: aligned.length};
    check('the layer’s strokes on a beat start on the same audio frame as the song’s beat', strokes.length > 0 && onBeat.length > 0 && aligned.length === onBeat.length, JSON.stringify(measured.layer));
    check('a new rhythm hides nothing of the backing', layered.hidden.length === 0);
    await page.waitForFunction(k => (globalThis.miaSongProbe.report().leg ?? 0) > k + 1, layered.leg, {timeout: 30000});
    check('the layer keeps sounding across the song’s loop', (await page.evaluate(() => globalThis.miaSongProbe.log())).filter(entry => entry.layer).length > strokes.length);
    await shot('layer');
    check('auditioning the layer wrote nothing', writesSince(writesBeforeLayer).length === 0, writesSince(writesBeforeLayer).join());

    // ---- Add places the rhythm; its copy in the song is hidden while the layer plays ---------------------------------------
    for (let ring = 0; ring < (await beats('targets')).length; ring++) {
      await page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="${ring}"]`);
      const sounds = await page.$$(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"]`);
      if (!sounds.length) continue;
      await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] .glyph-select-button`);
      await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] [role=option][data-value="graph-paper-snap"]`);
    }
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.sounds().every(s => s.state !== 'loading'), null, {timeout: 120000});
    const ringsBefore = (await call('composition_inspect', {project_id: project})).project.clips.length;
    await page.click(`${B} [data-beat=add]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.editing() && globalThis.miaSongProbe.report().hidden.length > 0, null, {timeout: 90000});
    const placedProject = (await call('composition_inspect', {project_id: project})).project;
    const hidden = (await report()).hidden, placed = placedProject.clips.slice(ringsBefore).map(c => c.id);
    check('after Add the layer plays the placed rhythm and its Clips are muted in the song: the beat sounds once', hidden.length === placed.length
      && placed.every(id => hidden.includes(id)) && (await report()).playing && await beats('playing'), JSON.stringify({hidden, placed}));
    const cut = await page.evaluate(() => globalThis.miaSongProbe.context().currentTime + 0.05);
    await settle(2500);
    const doubled = (await page.evaluate(() => globalThis.miaSongProbe.log())).filter(entry => !entry.layer && entry.when > cut && placed.some(id => entry.id.startsWith(`${id}:`)));
    check('no Event of the hidden Clips is scheduled while the layer plays', doubled.length === 0, doubled.length);
    await page.click(`${B} [data-beat=stop]`);
    await settle(300);
    const left = await report();
    check('Stop in the Beat Maker removes the layer, shows the placed Clips again and leaves the song playing', left.playing && left.layers.length === 0
      && left.hidden.length === 0 && left.layerPending === 0 && !(await beats('playing')));

    // ---- Leaving: nothing sounds -----------------------------------------------------------------------------------------
    await page.click('#song-stop');
    await settle(400);
    const done = await report();
    check('Stop leaves no voice scheduled and no key held', !done.playing && done.pending === 0 && done.layerPending === 0
      && (await page.evaluate(() => globalThis.miaKeyboardProbe.held().length)) === 0);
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
