// SPDX-License-Identifier: GPL-3.0-or-later
// Synchronized voice overdubbing (#67) browser check on original synthetic material. A v2 project with a sine note
// on every beat, 120 BPM stepping to 96 BPM at beat 8, is rendered once. The microphone is a synthetic loopback: the
// browser's getUserMedia is replaced by a stream of the song itself, delayed by a known 150 ms inside the song's own
// AudioContext (a known time offset on known signals). In Arrangement's creative dock, Microphone tool:
//   - nothing is fetched until Play along or Record; permission denial starts nothing; a silent input records
//     silence while the song plays (the input alone is recorded, never the song or the click); a device lost while
//     recording discards the partial take and stops the song;
//   - a take recorded at beat 10 (after the tempo change) is placed there: the song's beat onsets inside the take are
//     found at the known delay minus the reported compensation; the placement adjustment then aligns them within a
//     millisecond, and the onsets keep the Tempo Map's spacing;
//   - a one-bar loop gives bounded separate passes of the one original, each placed at the loop start; a pass is
//     chosen, heard alone and with the song, edited in Sample Lab's Audio Editor and shown edited at the same place;
//     Keep as Audio keeps the complete take and places one Audio Clip of the edited pass (a derived Sample), Undo
//     removes it and the Recording stays;
//   - Audio to Melody of a take places its notes where they were sung (on the song's beats); Create Instrument keeps
//     the take, makes a sampled Instrument of the pass and plays it on the Keyboard;
//   - an empty project records against the click and adds the take at beat 0;
//   - leaving releases the song, the clock and the microphone; no request is made while recording, and nothing is
//     written, rendered or analysed unless asked.
// Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-voice-overdub.cjs
// It creates projects titled "Voice song <time>" and "Voice empty <time>".
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const origin = new URL(appURL).origin;
const [width, height] = (process.env.MIA_VIEWPORT || '1280x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const LOOP_DELAY = 0.15;
const results = [], measured = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .002, decay: .05, sustain: .8, release: .02}), node('vca', 'vca'), node('out', 'amplitude', {level: .5})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};
const ACTIVE = /^(composition_apply|composition_undo|render|analysis_run|melody_audition|live_instrument_prepare|audio_transform|audio_clip_add|audio_instrument_create)/;

// The first sample of each attack in `samples` (from `from`): a crossing of `threshold` after `quiet` seconds below it.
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
    localStorage.setItem('mia:theme', JSON.stringify(value));
    for (const key of ['mia:overdub', 'mia:voice-offset', 'mia:creative-dock']) localStorage.removeItem(key);
    // The synthetic microphone: 'loop' (the song bus, delayed), 'silent', 'deny' or 'lose' (ends after 600 ms).
    globalThis.__mic = {mode: 'loop', calls: 0, streams: []};
    navigator.mediaDevices.getUserMedia = async () => {
      const mic = globalThis.__mic;
      mic.calls++;
      if (mic.mode === 'deny') throw new DOMException('Permission denied', 'NotAllowedError');
      const player = globalThis.miaDockProbe.voice.player();
      if (!player) throw new DOMException('No song clock', 'NotReadableError');
      const ctx = player.ctx, destination = ctx.createMediaStreamDestination();
      destination.channelCount = 1;
      if (mic.mode === 'loop' || mic.mode === 'lose') {
        const line = ctx.createDelay(1);
        line.delayTime.value = delay;
        player.bus.connect(line).connect(destination);
      }
      const stream = destination.stream;
      Object.defineProperty(stream.getAudioTracks()[0], 'label', {value: `Synthetic ${mic.mode} input`});
      mic.streams.push(stream);
      if (mic.mode === 'lose') setTimeout(() => { const track = stream.getAudioTracks()[0]; track.stop(); track.dispatchEvent(new Event('ended')); }, 1600);
      return stream;
    };
  }, [theme, LOOP_DELAY]);
  const page = await context.newPage();
  const errors = [], requests = [], foreign = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409)/.test(message.text())) errors.push(message.text()); });
  context.on('request', request => {
    const url = new URL(request.url());
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== origin) foreign.push(request.url());
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    requests.push({path: url.pathname, operation, at: Date.now()});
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
  const inspect = (id = project) => call('composition_inspect', {project_id: id});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  const D = '#creative-dock', V = `${D} [data-dock-voice]`;
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const dock = () => page.evaluate(() => globalThis.miaDockProbe.state());
  const vo = () => page.evaluate(() => globalThis.miaDockProbe.voice.state());
  const mic = () => page.evaluate(() => ({mode: globalThis.__mic.mode, calls: globalThis.__mic.calls, live: globalThis.__mic.streams.flatMap(s => s.getAudioTracks()).filter(t => t.readyState === 'live').length}));
  const setMic = mode => page.evaluate(mode => { globalThis.__mic.mode = mode; }, mode);
  const opsSince = from => requests.slice(from).filter(r => r.path === '/api/operation').map(r => r.operation);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `voice-${width}x${height}-${theme}-${name}.png`)});
  };
  const setInsert = async beat => {
    await page.fill(`${D} input[name=dock-insert]`, String(beat));
    await page.dispatchEvent(`${D} input[name=dock-insert]`, 'change');
    await page.waitForFunction(b => Math.abs(globalThis.miaDockProbe.state().anchor - b) < 1e-9, beat);
  };
  const strip = async (name, value) => {
    const selector = `${V} [name=${name}]`;
    if ((await page.getAttribute(selector, 'type')) === 'checkbox') { if ((await page.isChecked(selector)) !== value) await page.click(selector); }
    else await page.selectOption(selector, String(value));
    await settle(60);
  };
  const playback = () => page.evaluate(() => { const s = globalThis.miaDockProbe.voice.state(), p = globalThis.miaDockProbe.voice.player();
    return s.capture?.start && p ? p.ctx.currentTime - s.capture.start : null; });
  const waitPlayback = t => page.waitForFunction(t => { const s = globalThis.miaDockProbe.voice.state(), p = globalThis.miaDockProbe.voice.player();
    return s.capture?.start && p && p.ctx.currentTime - s.capture.start >= t; }, t, {timeout: 30000, polling: 10})
    .catch(async error => { throw new Error(`${error.message} · voice ${(await vo()).message} ${JSON.stringify((await vo()).capture)} · dock ${(await dock()).message}`); });
  const waitTake = () => page.waitForFunction(() => { const s = globalThis.miaDockProbe.state(); return !globalThis.miaDockProbe.voice.state().capture && s.microphone?.voice; }, null, {timeout: 15000});
  // Records against the song until `seconds` of playback, then Stop.
  const recordFor = async seconds => {
    await page.click(`${V} [data-overdub=record]`);
    await waitPlayback(seconds);
    await page.click(`${V} [data-overdub=stop]`);
    await waitTake();
    await settle(150);
    return dock();
  };
  // The song's beat onsets inside the placed pass, against the Tempo Map: {lag (s, median), spacing errors (s)}.
  const alignment = async (state, beats) => {
    const v = state.microphone.voice, pass = v.passes.find(p => p.index === v.chosen), rate = state.microphone.seconds ? (await page.evaluate(() => globalThis.miaDockProbe.voice.player()?.ctx.sampleRate || 48000)) : 48000;
    const samples = await page.evaluate(([a, b]) => globalThis.miaDockProbe.takeSamples(a, b), [pass.start, pass.end]);
    const found = onsets(samples, rate).map(i => i / rate - pass.at);
    const truth = (await call('time_convert', {project_id: project, revision: v.revision, positions: beats.map(beat => ({beat}))})).positions.map(p => p.seconds);
    const startSeconds = truth[0];
    const expected = truth.map(t => t - startSeconds);
    const pairs = expected.map(e => { const near = found.reduce((best, f) => Math.abs(f - e) < Math.abs(best - e) ? f : best, Infinity); return near - e; }).filter(d => Math.abs(d) < .3);
    return {lag: median(pairs), pairs, found: found.length, rate};
  };
  const keep = async (submit = true) => {
    await page.fill(`${D} [data-take-form=keep] input[name=creator]`, 'Mia engineering fixture');
    await page.check(`${D} [data-take-form=keep] input[name=attest]`);
    if (submit) await page.click(`${D} [data-take-form=keep] button.primary`);
  };
  // reload: a fresh page; without it the page (and its unkept take) stays, as when the musician returns to Studio.
  // Studio prepares the song's Instruments for live playback by itself (issue 173); `ready` runs once that is done.
  const openMicDock = async (id, reload = true, ready = () => {}) => {
    await page.goto(`${appURL}#studio?view=Arrangement&project=${id}`);
    if (reload) await page.reload();
    await page.waitForSelector('[data-action=creative-dock][data-value=microphone]');
    await page.waitForFunction(() => globalThis.miaSongProbe?.report().state !== 'preparing', null, {timeout: 30000});
    ready();
    if (!(await dock()).open || (await dock()).tool !== 'microphone') await page.click('[data-action=creative-dock][data-value=microphone]');
    await page.waitForSelector(`${V} [data-overdub=record]`);
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);

    // ---- An original synthetic song: 24 beats, a short sine note on every beat, 120 BPM stepping to 96 at beat 8.
    project = (await call('create', {title: `Voice song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    await act('section_append', {name: 'Body', duration: 20});
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;
    const beats = Array.from({length: 24}, (_, beat) => ({kind: 'note', beat, duration: .25, key: 72, velocity: 100}));
    const pattern = (await act('pattern_create', {name: 'Pulse', duration: 24, events: beats})).changed.id;
    await act('clip_place', {pattern, track, start: 0});
    await act('tempo_point_set', {beat: 8, bpm: 96});
    const before = await inspect();
    check('the synthetic song is 24 beats with a tempo step at beat 8', before.project.beats === 24 && before.project.time?.tempo?.length === 2, JSON.stringify(before.project.time));
    const rendered = await call('render', {project_id: project, wait: true});
    check('the synthetic song renders', rendered.state === 'passed', JSON.stringify(rendered).slice(0, 200));
    const jobsBefore = (await call('jobs', {})).length;

    // ---- The Microphone tool: the play-along strip, headphones guidance, nothing fetched on opening.
    let mark = requests.length;
    await openMicDock(project, true, () => { mark = requests.length; });
    const buttons = await page.$$eval(`${V} .overdub-bar button[data-overdub]`, nodes => nodes.map(n => ({action: n.dataset.overdub, icon: Boolean(n.querySelector('svg.icon')), label: n.querySelector('.label-text')?.textContent || ''})));
    check('the microphone strip has Play along, Record and Stop with icon and label', ['practice', 'record', 'stop'].every(a => buttons.some(b => b.action === a && b.icon && b.label)), JSON.stringify(buttons));
    check('headphones guidance and the no-monitoring promise are shown', /headphones/i.test(await page.textContent(`${V} [data-overdub-headphones]`)) && /never played back/.test(await page.textContent(`${V} [data-overdub-headphones]`)));
    check('opening the Microphone tool fetches no song, opens no microphone and runs nothing', !requests.slice(mark).some(r => r.path === '/audio') && (await mic()).calls === 0 && !opsSince(mark).some(op => ACTIVE.test(op)), JSON.stringify(opsSince(mark)));
    let state = await vo();
    check('the voice strip offers the current render and the click (after the live song when it plays live)', state.input === 'microphone' && state.choices.filter(c => c !== 'song').join() === 'render,click', JSON.stringify(state.choices));
    if (state.choices.includes('song')) { await strip('overdub-source', 'render'); state = await vo(); }
    await shot('strip');

    // ---- Permission denied: nothing starts.
    await setMic('deny');
    await setInsert(10);
    await strip('overdub-count', 1);
    await page.click(`${V} [data-overdub=record]`);
    await page.waitForFunction(() => /denied/.test(globalThis.miaDockProbe.voice.state().message), null, {timeout: 10000});
    state = await vo();
    check('a denied microphone starts neither the recording nor the song', !state.capture && !state.playing && /Allow the microphone/.test(state.message), state.message);

    // ---- A silent input while the song plays: the take holds the input only.
    await setMic('silent');
    let take = await recordFor(1.2);
    const silentPeak = await page.evaluate(() => globalThis.miaDockProbe.takeSamples().reduce((m, x) => Math.max(m, Math.abs(x)), 0));
    check('the song played while recording (the transport deck was the song)', take.microphone.voice.stop > 1.1, take.microphone.voice.stop);
    check('a silent input records silence: neither the song nor the click is in the take', silentPeak < 1e-4, silentPeak);
    check('the silent pass is flagged', take.microphone.voice.passes.every(p => p.silent), JSON.stringify(take.microphone.voice.passes));
    check('the microphone is released after Stop', (await mic()).live === 0, JSON.stringify(await mic()));

    // ---- Record again asks before replacing the unkept take.
    await setMic('loop');
    await page.click(`${V} [data-overdub=record]`);
    await page.waitForSelector(`${D} .take-confirm`);
    check('Record against the song asks before replacing the unkept take', /against the song replaces the unkept take/.test(await page.textContent(`${D} .take-confirm`)) && !(await vo()).capture);

    // ---- A device lost while recording: the partial take is discarded and the song stops.
    await setMic('lose');
    await page.click(`${D} [data-dock=mic-replace]`);
    await page.waitForFunction(() => /discarded/.test(globalThis.miaDockProbe.voice.state().message), null, {timeout: 15000});
    state = await vo();
    check('a lost device discards the partial take and stops the song', !state.capture && !state.playing && !(await dock()).microphone, state.message);

    // ---- A take at beat 10, after the tempo change: placed where it was sung.
    await setMic('loop');
    mark = requests.length;
    await page.click(`${V} [data-overdub=record]`);
    await waitPlayback(.5);
    const during = opsSince(mark).length;
    await page.waitForSelector(`#draft-lane [data-draft=microphone][data-draft-state=recording]`);
    await waitPlayback(3.4);
    check('no request is made while recording', opsSince(mark).length === during && !requests.slice(mark).some(r => r.path === '/audio' && r.at > requests[mark]?.at + 2000), JSON.stringify(opsSince(mark)));
    await page.click(`${V} [data-overdub=stop]`);
    await waitTake();
    take = await dock();
    const v = take.microphone.voice;
    measured.input = {drift: take.microphone.drift, missing: take.microphone.missing};
    check('the take carries its first context frame and stays continuous on the clock', Number.isFinite(take.microphone.firstFrame) && Number.isFinite(take.microphone.drift) && take.microphone.drift <= 256, JSON.stringify([take.microphone.firstFrame, take.microphone.drift, take.microphone.missing]));
    check('one pass placed at the passage start (beat 10)', v.passes.length === 1 && Math.abs(take.microphone.placed.start - 10) < 1e-6 && v.passage.start === 10 && !v.passage.loop, JSON.stringify([v.passes, take.microphone.placed]));
    check('the count-in stays in the take before the passage start', v.zero > .9 * v.passes[0].start && v.passes[0].start > 0, JSON.stringify([v.zero, v.passes[0].start]));
    let aligned = await alignment(take, [10, 11, 12, 13]);
    const compensation = v.compensation.seconds;
    measured.loopback = {delay: LOOP_DELAY, compensation, lag: aligned.lag, browserBuffer: v.compensation.base, output: v.compensation.output, input: v.compensation.input, onsets: aligned.found};
    // Before adjustment the song's onsets sit at the known delay minus what the browser reported, plus the stream's own
    // buffering (unknown; measured here).
    const extra = aligned.lag - (LOOP_DELAY - compensation);
    measured.loopback.streamBuffering = extra;
    check('before adjustment the song is found at the known 150 ms delay minus the reported compensation (stream buffering under 60 ms)',
      aligned.pairs.length >= 3 && extra > -.002 && extra < .06, JSON.stringify(measured.loopback));
    check('the onsets keep the Tempo Map spacing at 96 BPM (within 1 ms)', aligned.pairs.every(d => Math.abs(d - aligned.lag) < .001), JSON.stringify(aligned.pairs));
    await page.waitForSelector(`${D} [data-dock-take=voice]`);
    check('the take card states the timing evidence and that physical latency is not measured', /browser reports/.test(await page.textContent(`${D} [data-dock-voice-timing]`)) && /adjust by ear/.test(await page.textContent(`${D} [data-dock-voice-timing]`)));
    // The placement adjustment: the measured lag, earlier.
    const adjust = -Math.round(aligned.lag * 1000);
    await page.fill(`${D} input[name=dock-voice-offset]`, String(adjust));
    await page.dispatchEvent(`${D} input[name=dock-voice-offset]`, 'change');
    await settle(100);
    take = await dock();
    aligned = await alignment(take, [10, 11, 12, 13]);
    measured.adjusted = {offset: adjust, lag: aligned.lag};
    check('after the adjustment the song beats line up within a millisecond', Math.abs(aligned.lag) < .001 && take.microphone.voice.offset === adjust, JSON.stringify(measured.adjusted));
    check('the adjustment moved the placed frames, not the take', Math.abs(take.microphone.voice.zero - (v.zero - adjust / 1000 * aligned.rate)) < 1 && take.microphone.seconds === (await page.evaluate(() => globalThis.miaDockProbe.state().microphone.seconds)), JSON.stringify([take.microphone.voice.zero, v.zero]));
    await page.click(`${D} [data-dock=mic-listen]`);
    await settle(400);
    check('Listen plays the pass alone on the transport', /Voice take, pass 1/.test(await page.textContent('#playing')), await page.textContent('#playing'));
    await page.click(`${D} [data-dock=voice-with-song]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.voice.state().preview?.state === 'playing', null, {timeout: 10000});
    check('With song plays the pass against the song on the same clock', (await vo()).playing);
    await page.click(`${V} [data-overdub=stop]`);
    await shot('take');

    // ---- A one-bar loop at beat 4: bounded separate passes of the one original.
    await setInsert(4);
    await strip('overdub-loop', true);
    await strip('overdub-bars', 1);
    await strip('overdub-count', 0);
    await page.click(`${V} [data-overdub=record]`);
    await page.waitForSelector(`${D} .take-confirm`);
    await page.click(`${D} [data-dock=mic-replace]`);
    await waitPlayback(4.6);
    await page.click(`${V} [data-overdub=stop]`);
    await waitTake();
    take = await dock();
    const lv = take.microphone.voice;
    check('a 2 s loop stopped at 4.6 s gives two complete passes and a partial third', lv.passes.length === 3 && lv.passes[0].complete && lv.passes[1].complete && !lv.passes[2].complete, JSON.stringify(lv.passes));
    check('the passes are consecutive ranges of the one original, each placed at beat 4', lv.passes[0].end === lv.passes[1].start && lv.passes.every(p => p.at === 0) && Math.abs(take.microphone.placed.start - 4) < 1e-6, JSON.stringify(lv.passes));
    check('the last complete pass is used by default', lv.chosen === 1, lv.chosen);
    aligned = await alignment(take, [4, 5, 6, 7]);
    measured.loop = {offset: lv.offset, lagPass2: aligned.lag};
    // The loopback stream's own buffering differs between captures (measured up to about 12 ms in headless Chromium),
    // so a carried-over adjustment is approximate by that much and is checked within 20 ms; the loop wrap itself must
    // not move anything (pass 1 against pass 2 below).
    check('the adjustment carries over to the next take (within the measured capture-to-capture variation)', lv.offset === adjust && Math.abs(aligned.lag) < .02, JSON.stringify(measured.loop));
    await page.click(`${D} [data-dock=voice-pass][data-value="0"]`);
    take = await dock();
    check('choosing pass 1 places it at the same beat', take.microphone.voice.chosen === 0 && Math.abs(take.microphone.placed.start - 4) < 1e-6);
    measured.loop.lagPass1 = (await alignment(take, [4, 5, 6, 7])).lag;
    check('across the loop wrap the passes line up with the song identically (within 0.1 ms)', Math.abs(measured.loop.lagPass1 - measured.loop.lagPass2) < .0001, JSON.stringify(measured.loop));
    check('the Draft lane shows the voice take at the captured position', await page.locator('#draft-lane [data-draft=microphone]').count() === 1);

    // ---- Edit in Sample Lab: the first half of pass 1 removed; the edit appears at the same position.
    await page.click(`${D} [data-dock=voice-route][data-value=edit]`);
    await page.waitForFunction(() => globalThis.miaSampleLabProbe?.placement() && globalThis.miaSampleLabProbe.state()?.selection?.kind === 'range', null, {timeout: 15000});
    const lab = await page.evaluate(() => ({placement: globalThis.miaSampleLabProbe.placement(), selection: globalThis.miaSampleLabProbe.state().selection}));
    const p0 = take.microphone.voice.passes[0];
    check('Sample Lab opens the take with the chosen pass selected and its capture stated', lab.selection.first === p0.start && lab.selection.last === p0.end && /Captured/.test(await page.textContent('#inspector')), JSON.stringify(lab));
    await page.evaluate(([a, b]) => globalThis.miaSampleLabProbe.setRange('edit', a, b), [p0.start, p0.start + Math.round((p0.end - p0.start) / 2)]);
    await page.click('[data-lab-timeline] [data-edit=remove]');
    await page.waitForFunction(() => globalThis.miaSampleLabProbe.state()?.edited);
    await openMicDock(project, false);
    await page.waitForSelector(`${D} [data-dock-take=voice]`);
    take = await dock();
    check('the edited take is shown in the Draft lane at the same position', take.microphone.edited && await page.locator('#draft-lane [data-draft-state=edited]').count() === 1);
    await page.click(`${D} [data-dock=voice-edited-with-song]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.voice.state().preview?.state === 'playing', null, {timeout: 10000});
    await page.click(`${V} [data-overdub=stop]`);

    // ---- Keep as Audio: the complete take kept, one Audio Clip of the edited pass where it was recorded; Undo.
    await page.selectOption(`${D} [name=dock-mic-audio]`, 'edited');
    mark = requests.length;
    const revisionBefore = (await inspect()).revision;
    await keep();
    await page.waitForSelector(`${D} [data-dock-added]`, {timeout: 20000});
    const added = await dock();
    const afterKeep = await inspect();
    const clip = (afterKeep.project.audio_clips || []).at(-1);
    const audioRows = await call('audio_list', {project_id: project});
    const recording = audioRows.find(row => row.id !== clip.asset && row.category === 'recording');
    const derived = audioRows.find(row => row.id === clip.asset);
    check('the complete take is kept as a Recording (count-in and every pass)', recording && recording.frames === Math.round(take.microphone.seconds * recording.sample_rate), JSON.stringify([recording?.frames, take.microphone.seconds]));
    check('the clip is the edited pass: a derived Sample of the Recording with the sequence recipe', derived && derived.source_asset === recording.id && derived.recipe?.steps?.[0]?.op === 'sequence', JSON.stringify(derived?.recipe));
    check('one Audio Clip at beat 4 covering the pass frames', clip && Math.abs(clip.start - 4) < 1e-6 && clip.source_start === p0.start && clip.source_end === p0.end, JSON.stringify(clip));
    check('Keep as Audio is one composition revision', afterKeep.revision !== revisionBefore && opsSince(mark).filter(op => op === 'audio_clip_add').length === 1, JSON.stringify(opsSince(mark)));
    await page.click(`${D} [data-dock=mic-undo]`);
    await page.waitForFunction(() => !globalThis.miaDockProbe.state().added);
    const undone = await inspect();
    check('Undo removes the clip; the Recording stays registered', (undone.project.audio_clips || []).length === (before.project.audio_clips || []).length
      && (await call('audio_list', {project_id: project})).some(row => row.id === recording.id), JSON.stringify(undone.project.audio_clips));
    check('nothing was added without the explicit Keep', added.added && added.added.asset === derived.id);

    // ---- Audio to Melody: notes placed where they were sung (on the song's beats).
    await setInsert(10);
    await strip('overdub-loop', false);
    await strip('overdub-count', 1);
    await strip('overdub-metronome', false);
    await page.click(`${V} [data-overdub=record]`);
    await waitPlayback(3.3);
    await page.click(`${V} [data-overdub=stop]`);
    await waitTake();
    take = await dock();
    await page.click(`${D} [data-dock=voice-route][data-value=melody]`);
    await page.waitForFunction(() => globalThis.miaSampleLabProbe?.route() === 'melody' && globalThis.miaSampleLabProbe.mode() === 'transform', null, {timeout: 15000});
    await page.click('#inspector [data-lab=run-melody]');
    await page.waitForFunction(() => /^(Proposed notes|No notes|The transcription)/.test(document.querySelector('[data-message]')?.textContent || '') || document.querySelector('#inspector [data-lab=studio]'), null, {timeout: 60000});
    await page.waitForSelector('#inspector [data-lab=studio]', {timeout: 60000});
    await page.click('#inspector [data-lab=studio]');
    await page.waitForSelector('#inspector [data-melody-form=prepare] [name=captured]');
    check('Add notes offers “Where it was sung”, checked', await page.isChecked('#inspector [data-melody-form=prepare] [name=captured]'));
    await page.selectOption('#inspector [name=target]', `track:${track}`);
    await page.click('#inspector [data-melody-form=prepare] button');
    await page.waitForSelector('#inspector [data-melody-plan]', {timeout: 20000});
    check('the plan says where the notes were placed', /Placed where it was sung/.test(await page.textContent('#inspector [data-melody-captured]')));
    await page.click('#inspector [data-melody=commit]');
    await page.waitForFunction(() => /^Added/.test(document.querySelector('[data-message]')?.textContent || ''), null, {timeout: 20000});
    const melodyProject = await inspect();
    const melodyClip = melodyProject.project.clips.at(-1), melodyPattern = melodyProject.project.patterns.find(p => p.id === melodyClip.pattern);
    const noteBeats = melodyPattern.events.map(e => melodyClip.start + e.beat);
    const offBeat = noteBeats.map(b => Math.abs(b - Math.round(b)));
    measured.melody = {beats: noteBeats.map(b => Math.round(b * 1000) / 1000), worst: Math.max(...offBeat)};
    check('the sung notes land on the song\'s beats (within 0.06 beats)', noteBeats.length >= 3 && offBeat.every(d => d < .06) && Math.round(noteBeats[0]) === 10, JSON.stringify(measured.melody));
    await page.click('#inspector [data-melody=undo]');
    await page.waitForFunction(() => /^Undone/.test(document.querySelector('[data-message]')?.textContent || ''), null, {timeout: 20000});

    // ---- Create Instrument: keep, make a sampled Instrument of the pass, play it on the Keyboard.
    await openMicDock(project, false);
    await page.waitForSelector(`${D} [data-dock-take=voice]`);
    await page.click(`${D} [data-dock=voice-route][data-value=instrument]`);
    await page.waitForSelector('#inspector [data-take-form=keep]', {timeout: 15000});
    await page.fill('#inspector [data-take-form=keep] input[name=creator]', 'Mia engineering fixture');
    await page.check('#inspector [data-take-form=keep] input[name=attest]');
    await page.click('#inspector [data-take-form=keep] button.primary');
    await page.waitForSelector('#inspector [data-sample-form=instrument]', {timeout: 20000});
    const region = await page.$$eval('#inspector [data-sample-form=instrument] input[type=hidden]', nodes => Object.fromEntries(nodes.map(n => [n.name, n.value])));
    const passNow = take.microphone.voice.passes[0];
    check('the sampled Instrument is made of the chosen pass', Number(region.first) === passNow.start && Number(region.last) === passNow.end, JSON.stringify([region, passNow]));
    await page.fill('#inspector [data-sample-form=instrument] [name=name]', 'Sung tone');
    await page.selectOption('#inspector [data-sample-form=instrument] [name=mode]', 'chromatic');
    await page.fill('#inspector [data-sample-form=instrument] [name=root_key]', '72');
    await page.click('#inspector [data-sample-form=instrument] button');
    await page.waitForSelector('#inspector [data-lab=play-instrument]', {timeout: 20000});
    await page.click('#inspector [data-lab=play-instrument]');
    await page.waitForFunction(() => globalThis.miaKeyboardProbe?.sound().name === 'Sung tone', null, {timeout: 30000});
    check('the new Instrument plays on the Arrangement Keyboard', (await dock()).tool === 'keyboard' && (await page.evaluate(() => globalThis.miaKeyboardProbe.sound().kind)) !== 'reference');

    // ---- An empty project: the click accompanies, the take is added at beat 0.
    const empty = (await call('create', {title: `Voice empty ${stamp}`, kind: 'composition', schema_version: 2, tempo: 100})).project;
    await openMicDock(empty);
    state = await vo();
    check('an empty project offers the click only', state.choices.join() === 'click', JSON.stringify(state.choices));
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(0));
    await page.click(`${V} [data-overdub=record]`);
    if (await page.locator(`${D} .take-confirm`).count()) await page.click(`${D} [data-dock=mic-replace]`);
    await waitPlayback(1.5);
    await page.click(`${V} [data-overdub=stop]`);
    await waitTake();
    project = empty;
    await page.waitForSelector(`${D} [data-take-form=keep]`);
    await keep();
    await page.waitForSelector(`${D} [data-dock-added]`, {timeout: 20000});
    const emptyAfter = await inspect(empty);
    check('the take is added at beat 0 of the empty project', emptyAfter.project.audio_clips?.length === 1 && emptyAfter.project.audio_clips[0].start === 0, JSON.stringify(emptyAfter.project.audio_clips));
    await shot('empty');

    // ---- Leaving releases the song, its clock and the microphone.
    await page.goto(`${appURL}#lab?view=Sample&project=${empty}`);
    await settle(500);
    const released = await page.evaluate(() => ({player: Boolean(globalThis.miaDockProbe.voice.player()), live: globalThis.__mic.streams.flatMap(s => s.getAudioTracks()).filter(t => t.readyState === 'live').length}));
    check('leaving the Arrangement releases the song and the microphone', !released.player && released.live === 0, JSON.stringify(released));
    check('no render job started on its own', (await call('jobs', {})).length === jobsBefore);
    check('no request left this machine', !foreign.length, foreign.join(' '));
    check('no page errors', !errors.length, errors.join(' | '));
  } catch (error) {
    const where = await page.evaluate(() => ({hash: location.hash, inspector: document.querySelector('#inspector')?.innerText.slice(0, 1200)})).catch(() => null);
    results.push({name: 'run', ok: false, detail: `${error.stack || error.message}\n${JSON.stringify(where)}`});
  } finally {
    await browser.close();
    for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : ` — ${r.detail}`}`);
    console.log('measured', JSON.stringify(measured));
    const failed = results.some(r => !r.ok) || !results.length;
    console.log(`${results.filter(r => r.ok).length}/${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
  }
}
main();
