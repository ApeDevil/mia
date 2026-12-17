// SPDX-License-Identifier: GPL-3.0-or-later
// Recording at the insertion point against the live song, and the whole Live Transport workflow end to end, on a
// synthetic one-bar project at 96 BPM in 4/4 with one pitched native Graph Instrument (a sine) to try:
//   - the Beat Maker places two sounding Rings × 8 from the Add row; Play sounds all eight bars live without a render;
//     M while listening marks bar 5; the selection bars 5–8 loops;
//   - Record (R) asks for an armed Track first; percussion Tracks cannot be armed and say why;
//   - with LYNXtone open, the song transport's Record counts in one bar with clicks and no music, then records against
//     the looped song: the song's first stroke sounds exactly at the passage start and again one loop later, and every
//     captured note has its live sound after its placement by the measured delay; a stop during the count-in records
//     nothing; a seek while recording stops the capture and keeps it; the metronome clicks on the beats;
//   - Add writes one revision with the new Track at bar 5; playing again sounds both; soloing the beat isolates it;
//     Undo and Redo are revisions; after a reload the places, the Click and the count-in persist and the song plays;
//   - Voice records only after its Record: R counts in, the synthetic microphone (the song, delayed 150 ms) is found at
//     the known delay minus the reported compensation on the 96 BPM grid, each repetition one pass at bar 5; Record
//     again asks before replacing the unkept take, and Keep leaves it as it was;
//   - with musical keys on, R plays the keys and never records; no request is made while recording.
// Hardware latency (LYNX v4 USB, a real microphone, the audio device) and listening are not covered. Run against a
// disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1366x900 node verify-song-record.cjs
// It creates one project titled "Record <time>".
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1366x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [], measured = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 600)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const BEAT = 60 / 96, BAR = 4 * BEAT, LOOP = 4 * BAR, LOOP_DELAY = 0.15;
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .002, decay: .05, sustain: .8, release: .02}), node('vca', 'vca'), node('out', 'amplitude', {level: .5})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};
const WRITES = /^(graph_|native_instrument_|composition_(apply|undo|redo)|clip_|pattern_|event_|instrument_|track_|section_|tempo_|meter_|audio_|render|analysis_run)/;

function onsets(samples, rate, {threshold = .02, quiet = .1} = {}) {
  const found = [];
  let below = Infinity;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) >= threshold) { if (below >= quiet * rate) found.push(i); below = 0; }
    else below++;
  }
  return found;
}
const median = values => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme, permissions: ['microphone']});
  await context.addInitScript(([value, delay]) => {
    try { localStorage.setItem('mia:theme', JSON.stringify(value)); } catch {}
    // The synthetic microphone: the live song's output, delayed by a known 150 ms in the song's own AudioContext.
    globalThis.__mic = {calls: 0, streams: []};
    navigator.mediaDevices.getUserMedia = async () => {
      const mic = globalThis.__mic;
      mic.calls++;
      const ctx = globalThis.miaSongProbe.context(), destination = ctx.createMediaStreamDestination(), line = ctx.createDelay(1);
      destination.channelCount = 1;
      line.delayTime.value = delay;
      globalThis.miaSongProbe.signal().connect(line).connect(destination);
      const stream = destination.stream;
      Object.defineProperty(stream.getAudioTracks()[0], 'label', {value: 'Synthetic song loopback'});
      mic.streams.push(stream);
      return stream;
    };
  }, [theme, LOOP_DELAY]);
  const page = await context.newPage();
  const errors = [], operations = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of 503/.test(message.text())) errors.push(message.text()); });
  context.on('request', request => {
    const url = new URL(request.url());
    let operation = null;
    try { operation = JSON.parse(request.postData() || '{}').operation || null; } catch {}
    if (operation) operations.push(operation);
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
  let project;
  const inspect = async () => (await call('composition_inspect', {project_id: project})).project;
  const D = '#creative-dock', B = `${D} [data-beat-maker]`, V = `${D} [data-dock-voice]`;
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const report = () => page.evaluate(() => globalThis.miaSongProbe.report());
  const places = () => page.evaluate(() => globalThis.miaPlacesProbe.of());
  const od = () => page.evaluate(() => globalThis.miaDockProbe.overdub.state());
  const vo = () => page.evaluate(() => globalThis.miaDockProbe.voice.state());
  const dock = () => page.evaluate(() => globalThis.miaDockProbe.state());
  const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
  const text = selector => page.textContent(selector);
  const writesSince = from => operations.slice(from).filter(op => WRITES.test(op));
  const notice = () => page.evaluate(() => document.getElementById('notice')?.textContent || '');
  const blur = () => page.evaluate(() => document.activeElement?.blur());
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `song-record-${width}x${height}-${theme}-${name}.png`)});
  };
  const capturing = (which = 'overdub') => page.evaluate(w => { const s = globalThis.miaDockProbe[w].state(), p = globalThis.miaDockProbe[w].player();
    return s.capture && p ? p.ctx.currentTime - s.capture.start : null; }, which);
  const waitPlayback = (t, which = 'overdub') => page.waitForFunction(([t, w]) => { const s = globalThis.miaDockProbe[w].state(), p = globalThis.miaDockProbe[w].player();
    return s.capture && p && p.ctx.currentTime - s.capture.start >= t; }, [t, which], {timeout: 40000, polling: 5});
  const note = async (code, ms = 140) => { await page.keyboard.down(code); await settle(ms); await page.keyboard.up(code); };
  const musical = async on => {
    if ((await page.locator(`${D} [data-kb-mode]`).getAttribute('data-kb-mode') === 'on') !== on) await page.click(`${D} [data-kb=toggle]`);
    await page.waitForSelector(`${D} [data-kb-mode=${on ? 'on' : 'off'}]`);
    if (on) await page.focus(`${D} [data-kb-surface]`);
  };
  const addRow = async tool => {
    await page.click('.create-row [data-action=arrangement-create]');
    await page.click(`[data-create-tool=${tool}]`);
  };
  const header = (track, control) => `[data-track-header="${track}"] [data-action=track-monitor][data-control=${control}]`;

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { for (const key of ['mia:creative-dock', 'mia:song-places', 'mia:overdub', 'mia:song-click', 'mia:song-count-in', 'mia:voice-offset']) localStorage.removeItem(key);
      localStorage.setItem('mia:snap', JSON.stringify('bar')); });
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Record ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;
    let revision = (await call('composition_inspect', {project_id: project})).revision;
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const made = await call('native_instrument_create', {project_id: project, revision, graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4});
    const leadInstrument = made.changed.id;
    const empty = await inspect();
    check('the parent example starts as one bar of 4/4 at 96 BPM with an Instrument to try', empty.beats === 4 && empty.tracks.length === 0 && empty.instruments.length === 1, JSON.stringify({beats: empty.beats}));

    // ---- Two sounding Rings × 8 from the Add row -----------------------------------------------------------------
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll .create-row');
    await addRow('beats');
    await page.click(`${B} [data-beat=preset][data-value=straight]`);
    await page.waitForSelector(`${B} [data-beat-missing] [data-beat=use-sound]`, {timeout: 60000});
    for (const ring of [0, 1]) {
      const offered = await page.getAttribute(`${B} [data-beat-missing="${ring}"] [data-beat=use-sound]`, 'data-value');
      await page.click(`${B} [data-beat-missing="${ring}"] [data-beat=use-sound]`);
      await page.waitForFunction(id => globalThis.miaDockProbe.beats.sounds().some(s => s.id === id && s.state === 'ready'), offered, {timeout: 120000});
      await settle();
    }
    await page.fill(`${B} [name=beat-repeats]`, '8'); await page.press(`${B} [name=beat-repeats]`, 'Tab'); await settle();
    await page.click(`${B} [data-beat=add]`);
    await page.waitForFunction(() => /Added/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''), null, {timeout: 180000});
    const placed = await inspect();
    const ringTracks = placed.tracks.map(t => t.id);
    check('the Beat Maker placed two Rings × 8: eight bars, two Tracks, sixteen Clips', placed.beats === 32 && ringTracks.length === 2 && placed.clips.length === 16, JSON.stringify({beats: placed.beats, clips: placed.clips.length}));
    await page.click(`${D} [data-dock=close]`);
    await page.waitForFunction(() => !globalThis.miaDockProbe.state().open);

    // ---- Play all eight bars live, mark bar 5 while listening ----------------------------------------------------
    await page.waitForFunction(() => globalThis.miaSongProbe.report().state === 'ready' && globalThis.miaSongProbe.report().revision, null, {timeout: 90000});
    const listen0 = requests.length, ops0 = operations.length;
    await page.click('#song-play');
    await page.waitForFunction(() => globalThis.miaSongProbe.report().playing);
    await page.waitForFunction(at => globalThis.miaSongProbe.report().playing && globalThis.miaSongProbe.report().position !== undefined
      && (globalThis.miaSongProbe.report().begun !== null) && globalThis.miaSongProbe.context().currentTime - globalThis.miaSongProbe.report().begun >= at, 4 * BAR + .05, {timeout: 20000, polling: 5});
    await blur();
    await page.keyboard.press('m');
    await page.waitForFunction(() => globalThis.miaPlacesProbe.of().mark != null);
    check('M while listening marks bar 5 on the bar grid', (await places()).mark === 16, JSON.stringify(await places()));
    await page.waitForFunction(() => globalThis.miaSongProbe.report().ended >= 1, null, {timeout: 20000});
    const all = await page.evaluate(() => globalThis.miaSongProbe.log());
    const bars = new Set(all.filter(e => !e.click && !e.layer).map(e => Math.floor(e.at / (4 * 60 / 96) + 1e-6) + 1));
    check('Play sounded all eight bars live, with no render and no audio fetched', [1, 2, 3, 4, 5, 6, 7, 8].every(b => bars.has(b))
      && !requests.slice(listen0).some(r => r.path === '/audio') && !writesSince(ops0).length, JSON.stringify([...bars]));

    // ---- Loop bars 5–8; Click and count-in --------------------------------------------------------------------------
    await page.click('#song-range-menu summary');
    await page.fill('[name=song-range-from]', '5');
    await page.fill('[name=song-range-to]', '8');
    await page.press('[name=song-range-to]', 'Enter');
    await page.click('#song-range-menu summary');
    await page.click('#song-loop');
    const loop = await places();
    check('the selection bars 5–8 loops', loop.mode === 'selection' && loop.range.start === 16 && loop.range.end === 32 && loop.loop, JSON.stringify(loop));
    const recordControls = await page.$$eval('#song-transport .song-record [aria-label], #song-transport .song-record select', nodes => nodes.map(n => ({id: n.id, label: n.getAttribute('aria-label'), title: n.title, icon: Boolean(n.querySelector?.('svg.icon'))})));
    check('the song transport has Record, Click and a count-in, each named and with a tooltip', ['song-record', 'song-click', 'song-count'].every(id => recordControls.some(c => c.id === id && c.label && (c.title || id === 'song-count')))
      && await page.getAttribute('#song-record', 'aria-keyshortcuts') === 'R', JSON.stringify(recordControls));
    await page.click('#song-click');
    await page.selectOption('#song-count', '1');
    check('Click turns the song metronome on', await page.getAttribute('#song-click', 'aria-pressed') === 'true' && (await report()).metronome === true);

    // ---- Record asks for an armed Track ---------------------------------------------------------------------------
    await blur();
    await page.keyboard.press('r');
    await settle(200);
    check('R with nothing armed says how to arm a Track and records nothing', /Arm a Track/.test(await notice()) && !(await report()).playing, await notice());
    const ringArm = await page.$eval(`[data-track-header="${ringTracks[0]}"] [data-action=track-arm]`, n => ({disabled: n.getAttribute('aria-disabled'), title: n.title}));
    check('a percussion Track cannot be armed and says why', ringArm.disabled === 'true' && /pitched Tracks/.test(ringArm.title), JSON.stringify(ringArm));

    // ---- LYNXtone: stop during the count-in records nothing ------------------------------------------------------
    await addRow('keyboard');
    await page.waitForSelector(`${D} [data-overdub-state]`);
    await page.waitForSelector(`${D} [data-kb-surface]`);
    check('with LYNXtone open, Record names it', /Record LYNXtone at the insertion point/.test(await page.getAttribute('#song-record', 'title')) && await page.getAttribute('#song-record', 'data-state') === 'armed');
    const strip = await od();
    check('the strip offers the live song first and follows the song transport’s loop, Click and count-in', strip.choices[0] === 'song' && strip.source === 'song'
      && /Loop bars 5(\.1)?–9(\.1)?/.test(await text(`${D} [data-overdub-song-loop]`)) && strip.click === true && strip.countIn === 1, JSON.stringify(strip) + await text(`${D} [data-overdub-song-loop]`));
    await page.click('#song-record');
    await page.waitForFunction(() => globalThis.miaDockProbe.overdub.state().capture?.state === 'count-in');
    check('Record shows the count-in', await page.getAttribute('#song-record', 'data-state') === 'count-in' && await page.getAttribute('#song-record', 'aria-pressed') === 'true');
    await page.click('#song-stop');
    await page.waitForFunction(() => !globalThis.miaDockProbe.overdub.state().capture);
    check('Stop during the count-in records nothing and keeps nothing', /nothing was recorded/.test((await od()).message) && !(await od()).result && !(await dock()).keyboard, (await od()).message);

    // ---- A seek while recording stops the capture and keeps it --------------------------------------------------------
    await musical(true);
    await page.click('#song-record');
    await page.focus(`${D} [data-kb-surface]`);
    await waitPlayback(.3);
    await note('KeyA');
    await page.click('#song-mark-go');
    await page.waitForFunction(() => !globalThis.miaDockProbe.overdub.state().capture);
    const moved = await od();
    check('a seek while recording stops the capture there and keeps what was played', /song moved/.test(moved.message) && moved.result?.passes.length === 1 && moved.result.passes[0].notes === 1, moved.message);
    await page.click('#song-stop');

    // ---- The take at the marker, looped: count-in, clock, passes ---------------------------------------------------
    await page.evaluate(async () => { globalThis.__probe = await globalThis.miaDockProbe.overdub.listen({threshold: .01, quiet: .08}); });
    const ops1 = operations.length, req1 = requests.length;
    await page.click('#song-record');
    await page.waitForFunction(() => globalThis.miaDockProbe.overdub.state().capture?.state === 'count-in');
    await page.focus(`${D} [data-kb-surface]`);
    const counting = await report();
    check('the count-in is one bar at 96 BPM before the song starts at bar 5', Math.abs(counting.countIn.seconds - BAR) < 1e-6 && counting.countIn.clicks === 4 && Math.abs(counting.start - 10) < 1e-6
      && counting.plan.loop && Math.abs(counting.plan.from - 10) < 1e-6 && Math.abs(counting.plan.to - 20) < 1e-6, JSON.stringify(counting.countIn));
    await waitPlayback(.5); await note('KeyA');
    await waitPlayback(2.05); await note('KeyE');
    await waitPlayback(5.1); await note('KeyH');
    const during = operations.length;
    await waitPlayback(LOOP + .6); await note('KeyL');
    await waitPlayback(LOOP + 1.4);
    check('no request is made while recording', operations.length === during && !requests.slice(req1).some(r => r.path === '/audio'), JSON.stringify(operations.slice(ops1)));
    await page.click('#song-record');
    await page.waitForFunction(() => globalThis.miaDockProbe.overdub.state().result && !globalThis.miaDockProbe.overdub.state().capture);
    let state = await od();
    const result = state.result;
    check('Record again stops and keeps two passes of the loop; the first complete pass is used', result.passes.length === 2 && result.passes[0].complete && !result.passes[1].complete
      && result.passes[0].notes === 3 && result.passes[1].notes === 1 && result.chosen === 0 && result.passage.start === 16 && result.passage.end === 32 && result.passage.loop,
      JSON.stringify(result.passes.map(p => [p.index, p.notes, p.complete])));
    const draft = (await dock()).keyboard;
    check('the chosen pass is the LYNXtone draft at bar 5', draft.state === 'ready' && draft.anchor === 16 && draft.count === 3 && draft.sync?.pass === 1, JSON.stringify(draft));
    check('recording wrote nothing', !writesSince(ops1).length, JSON.stringify(writesSince(ops1)));

    // Evidence in context frames: the song's output and the live notes.
    const evidence = await page.evaluate(() => globalThis.__probe.read());
    await page.evaluate(() => globalThis.__probe.stop());
    const rate = evidence.sampleRate, origin = result.report.start;
    const song = evidence.onsets[0].map(f => f / rate), keys = evidence.onsets[1].map(f => f / rate);
    const before = song.filter(t => t >= origin - BAR - .05 && t < origin - .01);
    measured.countIn = before.map(t => (t - origin).toFixed(4));
    check('the count-in clicks four times on the beat before the start, with no music', before.length === 4 && before.every(t => Math.abs(((origin - t) / BEAT) - Math.round((origin - t) / BEAT)) * BEAT < .002), JSON.stringify(measured.countIn));
    const first = song.find(t => t >= origin - .01), again = song.find(t => t >= origin + LOOP - .01);
    measured.song = {first: (first - origin) * 1000, again: (again - origin - LOOP) * 1000};
    check('bar 5 sounds at the passage start and again exactly one loop later (no drift)', Math.abs(first - origin) < .002 && Math.abs(again - origin - LOOP) < .002, JSON.stringify(measured.song));
    const clicks = (await page.evaluate(() => globalThis.miaSongProbe.log())).filter(e => e.click === 'beat' || e.click === 'bar');
    const lastLeg = clicks.filter(e => e.at >= 10 - 1e-6 && e.at < 20);
    check('the metronome clicks every beat of bars 5–8, accented on the bar', lastLeg.length >= 16 && lastLeg.every(e => Math.abs(e.at / BEAT - Math.round(e.at / BEAT)) < 1e-6)
      && lastLeg.filter(e => e.click === 'bar').every(e => Math.abs(e.at / BAR - Math.round(e.at / BAR)) < 1e-6), String(lastLeg.length));
    const known = (result.report.delay.median ?? 0) + (result.report.handled.median ?? 0);
    const raw = result.passes.flatMap(p => p.events.filter(e => e.type === 'on').map(e => p.index * LOOP + e.t));
    const offsets = raw.map(t => { const heard = origin + t; const sound = keys.filter(k => k >= heard - .002).sort((a, b) => a - b)[0]; return sound == null ? null : (sound - heard) * 1000 - known; });
    measured.keys = {offsets, known};
    // The median delay is subtracted; each key event's own handling time varies by a few milliseconds in headless Chromium.
    check('every captured note sounds where it was placed, within the measured delay and its event-handling jitter', offsets.length === 4 && offsets.every(v => v != null && v >= -10 && v < 20)
      && Math.max(...offsets) - Math.min(...offsets) < 15, JSON.stringify(measured.keys));
    await shot('recorded');

    // ---- Add, hear both, isolate the beat, Undo, Redo ------------------------------------------------------------------
    await musical(false);
    await page.waitForSelector(`${D} [data-kb-form=prepare]`);
    await page.selectOption(`${D} [data-kb-form=prepare] select[name=target]`, `instrument:${leadInstrument}`);
    await page.click(`${D} [data-kb-form=prepare] button`);
    await page.waitForSelector(`${D} [data-kb-plan]`);
    const ops2 = operations.length;
    await page.click(`${D} [data-kb=commit]`);
    await page.waitForSelector(`${D} [data-kb-added]`, {timeout: 30000});
    const added = await inspect();
    const layerTrack = added.tracks.find(t => !ringTracks.includes(t.id))?.id;
    check('Add writes one revision with a new Track and its Clip at bar 5', writesSince(ops2).filter(op => op === 'composition_apply').length === 1
      && layerTrack && added.clips.some(c => c.track === layerTrack && c.start === 16), JSON.stringify(writesSince(ops2)));
    await page.waitForFunction(rev => globalThis.miaSongProbe.report().number === rev && globalThis.miaSongProbe.report().state === 'ready', added.revision, {timeout: 60000});
    const armed = await page.$eval(`[data-track-header="${layerTrack}"] [data-action=track-arm]`, n => ({disabled: n.getAttribute('aria-disabled'), tool: n.dataset.tool}));
    check('the new pitched Track can be armed for LYNXtone', armed.disabled === 'false' && armed.tool === 'keyboard', JSON.stringify(armed));
    await page.click('#song-play');
    await page.waitForFunction(() => globalThis.miaSongProbe.report().playing);
    await page.waitForFunction(track => globalThis.miaSongProbe.log().some(e => e.track === track), layerTrack, {timeout: 15000});
    const both = await report();
    check('Play sounds the beat and the recorded layer together', ringTracks.concat(layerTrack).every(id => both.playable.includes(id)) && both.plan.loop, JSON.stringify(both.playable));
    for (const id of ringTracks) await page.click(header(id, 'solo'));
    await settle(150);
    const isolated = await page.evaluate(ids => ids.map(id => globalThis.miaSongProbe.report().monitor[id]?.solo === true), ringTracks);
    check('soloing both Ring Tracks isolates the beat while it plays', isolated.every(Boolean) && (await report()).playing && await page.evaluate(id => document.querySelector(`[data-track-header="${id}"]`).hasAttribute('data-silent'), layerTrack));
    await page.click('#song-restore');
    await page.click('#song-stop');
    await page.click(`${D} [data-dock=close]`).catch(() => {});
    await blur();
    await page.keyboard.press('Control+z');
    await page.waitForFunction(rev => globalThis.miaSongProbe.report().number > rev, added.revision, {timeout: 20000});
    const undone = await inspect();
    check('Undo removes the recorded layer as a new revision', !undone.clips.some(c => c.track === layerTrack) && undone.revision === added.revision + 1, JSON.stringify({revision: undone.revision}));
    await blur();
    await page.keyboard.press('Control+Shift+z');
    await page.waitForFunction(rev => globalThis.miaSongProbe.report().number > rev, undone.revision, {timeout: 20000});
    const redone = await inspect();
    check('Redo brings it back as another revision', redone.clips.some(c => c.track === layerTrack && c.start === 16) && redone.revision === undone.revision + 1);

    // ---- Persistence after a reload -----------------------------------------------------------------------------------
    await page.reload();
    await page.waitForSelector('#song-transport');
    await page.waitForFunction(() => globalThis.miaSongProbe.report().state === 'ready', null, {timeout: 90000});
    const kept = await places();
    check('after a reload the mark, the loop of bars 5–8, Click and the count-in are kept', kept.mark === 16 && kept.range?.start === 16 && kept.range?.end === 32 && kept.loop
      && (await report()).metronome && await page.inputValue('#song-count') === '1', JSON.stringify(kept));
    check('the recorded layer is in the reloaded arrangement and plays live', (await report()).playable.includes(layerTrack)
      && await page.isVisible(`.track-lane[data-track="${layerTrack}"] .music-block`));

    // ---- Voice: consent, R, loopback timing, passes, no silent replacement ----------------------------------------
    await page.click('#song-click');
    check('Click off stops the metronome', (await report()).metronome === false && await page.getAttribute('#song-click', 'aria-pressed') === 'false');
    await page.click(header(layerTrack, 'mute'));
    check('the recorded layer is muted for the next take: the beat alone plays', (await report()).monitor[layerTrack]?.mute === true);
    await addRow('microphone');
    await page.waitForSelector(`${V} [data-overdub=record]`);
    check('opening Voice opens no microphone', (await page.evaluate(() => globalThis.__mic.calls)) === 0);
    const ops3 = operations.length;
    await blur();
    await page.keyboard.press('r');
    await page.waitForFunction(() => globalThis.miaDockProbe.voice.state().capture?.state === 'recording', null, {timeout: 20000});
    check('R records Voice only now: the microphone is asked once, after Record', (await page.evaluate(() => globalThis.__mic.calls)) === 1 && (await vo()).source === 'song');
    await waitPlayback(LOOP + 2, 'voice');
    await blur();
    await page.keyboard.press('r');
    await page.waitForFunction(() => { const s = globalThis.miaDockProbe.state(); return !globalThis.miaDockProbe.voice.state().capture && s.microphone?.voice; }, null, {timeout: 20000});
    const take = await dock(), v = take.microphone.voice;
    check('the take holds two passes of the loop, each placed at bar 5', v.passage.start === 16 && v.passage.loop && v.passes.length === 2 && Math.abs(take.microphone.placed.start - 16) < 1e-6,
      JSON.stringify({passes: v.passes.length, placed: take.microphone.placed}));
    const pass = v.passes.find(p => p.index === v.chosen), samples = await page.evaluate(([a, b]) => globalThis.miaDockProbe.takeSamples(a, b), [pass.start, pass.end]);
    const sampleRate = await page.evaluate(() => globalThis.miaSongProbe.context().sampleRate);
    const found = onsets(samples, sampleRate).map(i => i / sampleRate - pass.at);
    // Where the beat's strokes lie in bar 5 and 6, from what the song scheduled (the Beat Maker's own rhythm).
    const strokes = (await page.evaluate(() => globalThis.miaSongProbe.log())).filter(e => ringTracks.includes(e.track) && e.at >= 10 - 1e-6 && e.at < 10 + 2 * BAR).map(e => e.at - 10);
    const expected = [...new Set(strokes.map(t => Math.round(t * 1e6) / 1e6))].sort((a, b) => a - b).filter((t, i, all) => i === 0 || t - all[i - 1] > .15);
    const pairs = expected.map(e => { const near = found.reduce((best, f) => Math.abs(f - e) < Math.abs(best - e) ? f : best, Infinity); return near - e; }).filter(d => Math.abs(d) < .2);
    const lag = median(pairs), extra = lag - (LOOP_DELAY - v.compensation.seconds);
    measured.voice = {lag, compensation: v.compensation.seconds, extra, pairs};
    check('the microphone hears the song at the known 150 ms delay minus the reported compensation (stream buffering under 60 ms), on the 96 BPM grid',
      pairs.length >= 5 && extra > -.002 && extra < .06 && pairs.every(d => Math.abs(d - lag) < .0015), JSON.stringify(measured.voice));
    check('recording Voice wrote nothing', !writesSince(ops3).length, JSON.stringify(writesSince(ops3)));
    const unkept = take.microphone.key;
    await blur();
    await page.keyboard.press('r');
    await page.waitForSelector(`${D} .take-confirm`);
    check('Record again asks before replacing the unkept take', /replaces the unkept take/.test(await text(`${D} .take-confirm`)) && !(await vo()).capture);
    await page.click(`${D} [data-dock=mic-keep]`);
    check('Keep leaves the earlier take as it was', (await dock()).microphone?.key === unkept && (await page.evaluate(() => globalThis.__mic.calls)) === 1);
    await shot('voice');

    // ---- Musical keys keep R ------------------------------------------------------------------------------------------
    await page.click(`${D} [data-dock=close]`).catch(() => {});
    await addRow('keyboard');
    await page.waitForSelector(`${D} [data-kb-surface]`);
    await musical(true);
    await page.keyboard.press('r');
    await settle(300);
    check('with musical keys on, R plays the keys and never records', !(await od()).capture && !(await report()).playing);
    await musical(false);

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
