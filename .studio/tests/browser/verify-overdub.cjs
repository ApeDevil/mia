// SPDX-License-Identifier: GPL-3.0-or-later
// Synchronized keyboard overdubbing and loop practice (#66) browser check on original synthetic material. A v2
// project with a native sine lead on every beat at 120 BPM is rendered once; then, in Arrangement's creative dock:
// nothing is fetched until Play along; the current render plays on the Keyboard's audio clock through the shared
// transport (the playhead follows it, a one-bar loop wraps); Record counts in, captures live notes over three loop
// passes with a note held across the loop end, refuses a seek while recording and stops part-way through a pass; the
// passes are offered, the last complete one is used and drawn in the Draft lane at the insertion point; an
// AudioWorklet probe measures, in the context's own frames, where the song and the live notes actually begin, and the
// captured placement is checked against them (the known offset is the measured output delay plus event handling);
// the draft is edited, previewed with the song, another pass chosen, then added as one revision and undone; the edit
// releases the outdated song; a tempo ramp makes the render's timing differ, so it is refused and the click alone
// accompanies a capture whose clicks follow the ramp; another transport source closes the player; Release frees it.
// No request is made per key, no render or analysis starts on its own and no note stays stuck. Run against a
// disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-overdub.cjs
// It creates a project titled "Overdub song <time>".
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const origin = new URL(appURL).origin;
const [width, height] = (process.env.MIA_VIEWPORT || '1280x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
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
// Operations that write, render or analyse: none may run except where the check asks for it explicitly.
const ACTIVE = /^(composition_apply|composition_undo|render|analysis_run|melody_audition|live_instrument_prepare|time_snap)/;

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => { localStorage.setItem('mia:theme', JSON.stringify(value)); localStorage.removeItem('mia:overdub'); }, theme);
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
  const inspect = () => call('composition_inspect', {project_id: project});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  const D = '#creative-dock';
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const od = () => page.evaluate(() => globalThis.miaDockProbe.overdub.state());
  const dock = () => page.evaluate(() => globalThis.miaDockProbe.state());
  const since = from => requests.slice(from);
  const opsSince = from => since(from).filter(r => r.path === '/api/operation' && !r.mine).map(r => r.operation);
  const audioSince = from => since(from).filter(r => r.path === '/audio' && !r.mine).length;
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `overdub-${width}x${height}-${theme}-${name}.png`)});
  };
  // Playback time of the running capture (seconds since the passage start became audible on the context clock).
  const playback = () => page.evaluate(() => { const s = globalThis.miaDockProbe.overdub.state(), p = globalThis.miaDockProbe.overdub.player();
    return s.capture && p ? p.ctx.currentTime - s.capture.start : null; });
  const waitPlayback = t => page.waitForFunction(t => { const s = globalThis.miaDockProbe.overdub.state(), p = globalThis.miaDockProbe.overdub.player();
    return s.capture && p && p.ctx.currentTime - s.capture.start >= t; }, t, {timeout: 20000, polling: 5});
  const enable = async () => {
    if ((await page.locator(`${D} [data-kb-mode]`).getAttribute('data-kb-mode')) !== 'on') await page.click(`${D} [data-kb=toggle]`);
    await page.waitForSelector(`${D} [data-kb-mode=on]`);
    await page.focus(`${D} [data-kb-surface]`);
  };
  const setInsert = async beat => {
    await page.fill(`${D} input[name=dock-insert]`, String(beat));
    await page.dispatchEvent(`${D} input[name=dock-insert]`, 'change');
    await page.waitForFunction(b => Math.abs(globalThis.miaDockProbe.state().anchor - b) < 1e-9, beat);
  };
  const strip = async (name, value) => {
    const selector = `${D} [name=${name}]`;
    if ((await page.getAttribute(selector, 'type')) === 'checkbox') { if ((await page.isChecked(selector)) !== value) await page.click(selector); }
    else { await page.selectOption(selector, String(value)); }
    await settle(60);
  };
  const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;
  const listen = () => page.evaluate(async () => { globalThis.__probe = await globalThis.miaDockProbe.overdub.listen({threshold: .01, quiet: .08}); });
  const readProbe = () => page.evaluate(() => globalThis.__probe.read());
  const stopProbe = () => page.evaluate(() => globalThis.__probe?.stop());

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);

    // ---- An original synthetic song: 16 beats at 120 BPM, a short sine note on every beat. Rendered once.
    project = (await call('create', {title: `Overdub song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    await act('section_append', {name: 'Body', duration: 12});
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;
    const beats = Array.from({length: 16}, (_, beat) => ({kind: 'note', beat, duration: .25, key: 72, velocity: 100}));
    const pattern = (await act('pattern_create', {name: 'Pulse', duration: 16, events: beats})).changed.id;
    await act('clip_place', {pattern, track, start: 0});
    const before = await inspect();
    check('the synthetic song is 16 beats at 120 BPM', before.project.beats === 16 && before.project.tempo === 120 && !before.project.time, JSON.stringify([before.project.beats, before.project.tempo]));
    const rendered = await call('render', {project_id: project, wait: true});
    check('the synthetic song renders', rendered.state === 'passed', JSON.stringify(rendered).slice(0, 200));
    const jobsBefore = (await call('jobs', {})).length;

    // ---- The dock: nothing is fetched or played until the artist asks.
    let mark = requests.length;
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('[data-action=creative-dock][data-value=keyboard]');
    // Studio itself prepares the song's Instruments for live playback (issue 173); opening the dock adds nothing.
    await page.waitForFunction(() => globalThis.miaSongProbe?.report().state !== 'preparing', null, {timeout: 30000});
    mark = requests.length;
    await page.click('[data-action=creative-dock][data-value=keyboard]');
    await page.waitForSelector(`${D} [data-overdub-state]`);
    await page.waitForSelector(`${D} [data-kb-surface]`);
    let state = await od();
    check('the dock offers the live song first, the current render and the click as accompaniment', state.choices.join() === 'song,render,click' && state.source === 'song', JSON.stringify(state.choices));
    await strip('overdub-source', 'render');
    state = await od();
    const buttons = await page.$$eval(`${D} .overdub-bar button[data-overdub]`, nodes => nodes.map(n => ({action: n.dataset.overdub, icon: Boolean(n.querySelector('svg.icon')), label: n.querySelector('.label-text')?.textContent || ''})));
    check('Play along, Record and Stop have an icon and a label', ['practice', 'record', 'stop'].every(a => buttons.some(b => b.action === a && b.icon && b.label)), JSON.stringify(buttons));
    check('opening the dock fetches no song and runs nothing', audioSince(mark) === 0 && !opsSince(mark).some(op => ACTIVE.test(op) || op === 'playback_timing'), JSON.stringify(opsSince(mark)));
    await shot('strip');

    // ---- Play along: the current render on the Keyboard's clock, in the shared transport, a one-bar loop at beat 4.
    await setInsert(4);
    await strip('overdub-loop', true);
    await strip('overdub-bars', 1);
    await strip('overdub-metronome', false);
    mark = requests.length;
    await page.click(`${D} [data-overdub=practice]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.overdub.state().playing, null, {timeout: 20000});
    state = await od();
    check('Play along loads the current render once, into the shared transport', state.loaded.id === 'render' && audioSince(mark) === 1
      && (await page.textContent('#playing')).includes('Play along') && (await page.textContent('#playback-kind')).startsWith('Arrangement'), JSON.stringify(state.loaded));
    const shared = await page.evaluate(() => globalThis.miaDockProbe.overdub.player().ctx === globalThis.miaKeyboardProbe.context());
    check('the song plays in the Keyboard\'s own AudioContext (one clock)', shared);
    await settle(2600);
    const looped = await page.evaluate(() => globalThis.miaPlaybackProbe.time());
    check('the loop keeps the transport inside bar 2 (2 s to 4 s of the render)', looped >= 2 - 1e-3 && looped < 4 + 1e-3, String(looped));
    check('the arrangement playhead follows the song', (await page.textContent('#playhead-status')).includes('Current render') && await page.isVisible('#arrangement-playhead'), await page.textContent('#playhead-status'));
    await enable();
    await page.keyboard.down('KeyA'); await settle(150); await page.keyboard.up('KeyA');
    check('the keys play over the song without stopping it', (await od()).playing && (await page.evaluate(() => globalThis.miaKeyboardProbe.stats().started)) >= 1);
    await page.click(`${D} [data-overdub=stop]`);
    await page.waitForFunction(() => !globalThis.miaDockProbe.overdub.state().playing);
    await shot('practice');

    // ---- Record against the song: count-in, three passes of the loop (the third partial), the probe listening.
    await listen();
    await strip('overdub-count', 1);
    mark = requests.length;
    await page.click(`${D} [data-overdub=record]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.overdub.state().capture?.state === 'count-in');
    check('Record counts in first (one bar)', (await od()).capture.passage.start === 4 && (await od()).capture.passage.end === 8);
    await page.focus(`${D} [data-kb-surface]`);
    await waitPlayback(0.4); await page.keyboard.down('KeyA'); await settle(120); await page.keyboard.up('KeyA');
    await waitPlayback(1.1); await page.keyboard.down('KeyE'); await settle(120); await page.keyboard.up('KeyE');
    await waitPlayback(2.3); await page.keyboard.down('KeyH'); await settle(120); await page.keyboard.up('KeyH');
    await waitPlayback(3.6); await page.keyboard.down('KeyL');              // held across the loop end
    await waitPlayback(4.3); await page.keyboard.up('KeyL');
    // A seek while recording would misplace the take: refused, and said so.
    await page.evaluate(() => { const seek = document.getElementById('seek'); seek.value = '0.5'; seek.dispatchEvent(new Event('input')); });
    await settle(80);
    check('a seek while recording is refused and explained', (await od()).capture && /Stop the capture before moving the playhead/.test((await od()).message), (await od()).message);
    await page.waitForSelector('#draft-lane [data-draft=keyboard][data-draft-state=recording]');
    const liveLane = await page.textContent('#draft-lane [data-draft=keyboard]');
    check('the Draft lane shows the capture as it is recorded', /Recording/.test(liveLane) && /pass 3/.test(liveLane), liveLane);
    await waitPlayback(4.7); await page.keyboard.down('KeyT'); await settle(120); await page.keyboard.up('KeyT');
    await waitPlayback(5.2);
    await page.click(`${D} [data-overdub=stop]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.overdub.state().result);
    state = await od();
    const result = state.result;
    measured.report = result.report;
    check('three passes are kept; the third is partial', result.passes.length === 3 && result.passes[0].complete && result.passes[1].complete && !result.passes[2].complete,
      JSON.stringify(result.passes.map(p => [p.index, p.notes, p.complete, p.length])));
    check('the note held across the loop end ends there and is counted', result.passes[1].carried === 1 && result.passes[1].notes === 2 && !result.passes[2].events.some(e => e.key === result.passes[1].events.find(x => x.t > 1.5)?.key && e.t === 0),
      JSON.stringify(result.passes[1]));
    check('the last complete pass is in use', result.chosen === 1);
    const draft = (await dock()).keyboard;
    check('the chosen pass is the Keyboard draft at the passage start', draft.state === 'ready' && draft.anchor === 4 && draft.count === 2 && draft.sync?.pass === 2, JSON.stringify(draft));
    check('the Draft lane names the pass with the song', /pass 2 with the song/.test(await page.textContent('#draft-lane [data-draft=keyboard]')));
    check('recording made no request per key and wrote nothing', !opsSince(mark).length && audioSince(mark) === 0 && (await inspect()).revision === before.revision, JSON.stringify(opsSince(mark)));

    // ---- Evidence: where the song and the live notes actually began, in context frames.
    const evidence = await readProbe();
    const rate = evidence.sampleRate;
    const songOnsets = evidence.onsets[0].map(f => f / rate), keyOnsets = evidence.onsets[1].map(f => f / rate);
    const origin = result.report.start;
    // The render plays a note on every beat: inside the loop (beats 4–8, 0.5 s apart), from the passage start.
    const songFromOrigin = songOnsets.filter(t => t >= origin - 0.01 && t < origin + 5.2).map(t => t - origin);
    // Where the render itself has its notes after 2 s (beat 4): decoded from the same file, thresholded the same way.
    const own = await page.evaluate(async project => {
      const detail = await (async () => { const {token} = await fetch('/api/session').then(r => r.json());
        const r = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token}, body: JSON.stringify({operation: 'project', arguments: {project_id: project}})});
        return (await r.json()).result; })();
      const c = detail.current_candidate;
      const bytes = await fetch('/audio?' + new URLSearchParams({project, group: 'Masters', name: c.name, ...(c.run ? {archive: c.run} : {})})).then(r => r.arrayBuffer());
      const buffer = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(bytes);
      const data = buffer.getChannelData(0), from = Math.round(2 * buffer.sampleRate);
      for (let i = from; i < data.length; i++) if (Math.abs(data[i]) >= .01) return (i - from) / buffer.sampleRate;
      return null;
    }, project);
    requests.forEach(r => { r.mine = true; });
    const beatGrid = songFromOrigin.map(t => t - own - Math.round((t - own) / .5) * .5);
    measured.song = {count: songFromOrigin.length, own, worst: Math.max(...beatGrid.map(Math.abs))};
    check('the song sounds from the passage start exactly as rendered, on its beat grid through the loop wraps', songFromOrigin.length >= 9 && near(songFromOrigin[0], own, .001)
      && beatGrid.every(d => Math.abs(d) < .001), JSON.stringify({own, heard: songFromOrigin.map(t => t.toFixed(4))}));
    // Each live note: its sound began `known` later than where it was placed (the measured output delay plus the event
    // handling); the remaining error is within a render quantum and timer granularity.
    const raw = result.passes.flatMap(p => p.events.filter(e => e.type === 'on').map(e => (p.index * 2) + e.t));
    const offsets = raw.map(t => { const heard = origin + t; const sound = keyOnsets.filter(k => k >= heard - .002).sort((a, b) => a - b)[0]; return sound == null ? null : (sound - heard) * 1000; });
    measured.keys = {offsets, delay: result.report.delay, handled: result.report.handled};
    const known = (result.report.delay.median ?? 0) + (result.report.handled.median ?? 0);
    check('every captured note has its live sound in the probe', offsets.length >= 4 && offsets.every(v => v != null && v >= -2 && v < 250), JSON.stringify(offsets));
    // The remainder after the measured offset is the live voice chain itself (the tone's attack reaching the probe
    // threshold; the Keyboard's output ceiling adds no delay): constant, so the placement does not depend on when you play.
    const residual = offsets.map(v => v - known);
    measured.keys.residual = residual;
    check('live notes sound after their placement by the measured offset plus a constant voice-chain delay', residual.every(v => v >= -2 && v < 20)
      && Math.max(...residual) - Math.min(...residual) < 10, JSON.stringify({offsets: offsets.map(v => v.toFixed(2)), known: known.toFixed(2)}));
    check('the timing report names the method and what is not measured', /output-timestamp|reported-latency/.test(result.report.method)
      && /not measured/.test(await page.textContent(`${D} [data-overdub-alignment]`)), result.report.method);
    await stopProbe();
    await shot('passes');

    // ---- Edit, preview with the song, choose another pass.
    await page.keyboard.press('Escape');
    await page.click(`${D} [data-take-notes] [data-note]`);
    await page.click(`${D} [data-take=remove]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.state().keyboard?.count === 1);
    check('the pass is edited in the existing capture editor', (await dock()).keyboard.edited === true);
    mark = requests.length;
    await page.click(`${D} [data-overdub=preview]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.overdub.state().preview?.state === 'playing', null, {timeout: 15000});
    check('Preview with song plays the edited draft with the song, with no request or render', (await od()).playing && !opsSince(mark).length && audioSince(mark) === 0);
    await page.waitForFunction(() => !globalThis.miaDockProbe.overdub.state().playing, null, {timeout: 10000});
    await page.click(`${D} [data-overdub=use][data-value="0"]`);
    await page.waitForSelector(`${D} [data-take-confirm], ${D} .take-confirm, ${D} [role=alertdialog]`);
    const confirmText = await page.textContent(`${D} [role=alertdialog]`).catch(() => '');
    check('choosing another pass asks before replacing the edited one', /replaces the edited capture/.test(confirmText), confirmText);
    await page.click(`${D} [role=alertdialog] button:has-text("Use the pass")`);
    await page.waitForFunction(() => globalThis.miaDockProbe.state().keyboard?.sync?.pass === 1);
    check('pass 1 is now the draft', (await dock()).keyboard.count === 2 && (await od()).result.chosen === 0);

    // ---- Explicit Add and Undo through the existing handoff.
    await page.waitForSelector(`${D} [data-kb-form=prepare]`);
    await page.selectOption(`${D} [data-kb-form=prepare] select[name=target]`, `track:${track}`);
    await page.click(`${D} [data-kb-form=prepare] button`);
    await page.waitForSelector(`${D} [data-kb-plan]`);
    const plan = (await dock()).keyboard.plan;
    const pass1 = (await od()).result.passes[0].events.find(e => e.type === 'on');
    check('the plan places pass 1 from beat 4 by its heard time', near(plan.first, 4 + pass1.t * 2, 1e-3), JSON.stringify({plan, pass1}));
    mark = requests.length;
    await page.click(`${D} [data-kb=commit]`);
    await page.waitForSelector(`${D} [data-kb-added]`);
    const added = await inspect();
    check('Add writes one revision with the Clip at beat 4', added.project.revision === before.project.revision + 1 && added.project.clips.some(c => c.track === track && c.start === 4)
      && opsSince(mark).filter(op => op === 'composition_apply').length === 1);
    await page.waitForFunction(() => /composition changed/.test(globalThis.miaDockProbe.overdub.state().message));
    check('the edit releases the now outdated song', !(await od()).loaded && !(await page.evaluate(() => globalThis.miaDockProbe.overdub.player())));
    await page.click(`${D} [data-kb=undo]`);
    await page.waitForFunction(() => !document.querySelector('#creative-dock [data-kb-added]'));
    check('Undo restores the arrangement as a new revision', (await inspect()).project.clips.length === before.project.clips.length);

    // ---- A tempo ramp: the render's timing differs (refused); the click follows the ramp.
    await act('tempo_point_set', {beat: 12, bpm: 80});
    await act('tempo_point_set', {beat: 4, bpm: 120, transition: 'linear'});
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.reload();
    await page.waitForSelector(`${D} [data-overdub-state]`);
    state = await od();
    check('without a current render the live song and the newest render, as outdated, are offered beside the click', state.choices.join() === 'song,outdated,click', JSON.stringify(state.choices));
    check('the live song needs no render: the strip does not ask for one', !(await page.isVisible(`${D} [data-overdub-norender]`)));
    await strip('overdub-source', 'outdated');
    mark = requests.length;
    await page.click(`${D} [data-overdub=practice]`);
    await page.waitForFunction(() => /different timing/.test(globalThis.miaDockProbe.overdub.state().message), null, {timeout: 15000});
    check('a render with different timing is refused and nothing plays', !(await od()).playing && !(await od()).loaded && audioSince(mark) === 0 && opsSince(mark).includes('playback_timing'));
    await strip('overdub-source', 'click');
    await setInsert(2);
    await strip('overdub-loop', false);
    await strip('overdub-count', 0);
    await page.click(`${D} [data-overdub=practice]`);             // loads the click player, then the probe listens to it
    await page.waitForFunction(() => globalThis.miaDockProbe.overdub.state().playing);
    await page.click(`${D} [data-overdub=stop]`);
    await listen();
    await page.click(`${D} [data-overdub=record]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.overdub.state().capture?.state === 'recording', null, {timeout: 15000});
    await enable();
    await waitPlayback(1.3); await page.keyboard.down('KeyH'); await settle(200); await page.keyboard.up('KeyH');
    await waitPlayback(2.6); await page.keyboard.down('KeyL'); await settle(200); await page.keyboard.up('KeyL');
    await waitPlayback(4.2);
    await page.click(`${D} [data-overdub=stop]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.overdub.state().result?.passage.start === 2);
    const ramped = await od();
    const clickEvidence = await readProbe();
    await stopProbe();
    const rampOrigin = ramped.result.report.start;
    const heardClicks = clickEvidence.onsets[0].map(f => f / clickEvidence.sampleRate - rampOrigin).filter(t => t > -0.01 && t < 4.1);
    const project2 = await inspect();
    const truth = (await call('time_convert', {project_id: project, revision: project2.revision, positions: [2, 3, 4, 5, 6, 7, 8, 9, 10].map(beat => ({beat}))})).positions.map(p => p.seconds - 1);
    const clickErrors = truth.filter(t => t < 4.05).map(t => Math.min(...heardClicks.map(h => Math.abs(h - t))) * 1000);
    measured.ramp = {heard: heardClicks.map(t => t.toFixed(4)), truth: truth.map(t => t.toFixed(4)), errors: clickErrors};
    check('the clicks follow the tempo ramp (Core\'s time_convert) within a millisecond', clickErrors.length >= 6 && clickErrors.every(e => e < 1), JSON.stringify(measured.ramp));
    const rampDraft = (await dock()).keyboard;
    check('the click capture is a draft at beat 2 with its gaps kept', rampDraft.anchor === 2 && rampDraft.count === 2 && rampDraft.notes[0].onset > 1.2, JSON.stringify(rampDraft));
    await page.keyboard.press('Escape');
    await page.selectOption(`${D} [data-kb-form=prepare] select[name=target]`, `track:${track}`);
    await page.click(`${D} [data-kb-form=prepare] button`);
    await page.waitForSelector(`${D} [data-kb-plan]`);
    const rampPlan = (await dock()).keyboard.plan;
    const rampTruth = (await call('time_convert', {project_id: project, revision: project2.revision, positions: [{seconds: 1 + rampDraft.notes[0].onset}]})).positions[0].beat;
    check('the plan converts the heard seconds through the ramp', near(rampPlan.first, rampTruth, 1e-3), JSON.stringify({rampPlan, rampTruth}));
    await page.click(`${D} [data-kb=discard-plan]`);

    // ---- Another transport source closes the player; Release frees it; nothing stuck.
    await page.click(`${D} [data-overdub=practice]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.overdub.state().playing);
    await page.click(`${D} [data-take=play]`);              // the capture editor's own listening loads another source
    await page.waitForFunction(() => !globalThis.miaDockProbe.overdub.state().loaded, null, {timeout: 10000});
    check('another transport source closes the player and frees the song', !(await page.evaluate(() => globalThis.miaDockProbe.overdub.player())));
    await page.click(`${D} [data-take=stop]`).catch(() => {});
    await page.click(`${D} [data-overdub=practice]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.overdub.state().playing);
    await page.click(`${D} [data-overdub=release]`);
    await page.waitForFunction(() => !globalThis.miaDockProbe.overdub.state().loaded);
    check('Release stops the song and empties the transport', !(await page.evaluate(() => globalThis.miaPlaybackProbe.context())));
    await settle(400);
    check('no note is left sounding', (await page.evaluate(() => globalThis.miaKeyboardProbe.sounding())) === 0 && !(await page.evaluate(() => globalThis.miaKeyboardProbe.held().length)));
    check('no render job started on its own', (await call('jobs', {})).length === jobsBefore);
    await shot('done');
    check('no page errors', !errors.length, errors.join(' | '));
    check('no request left this machine', !foreign.length, foreign.join(' '));
  } catch (error) {
    if (!results.some(r => !r.ok)) results.push({name: 'unexpected error', ok: false, detail: error.stack || error.message});
  } finally {
    await browser.close();
    for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : ` — ${r.detail}`}`);
    console.log(JSON.stringify(measured));
    console.log(`${results.filter(r => r.ok).length}/${results.length} checks passed (${width}x${height} ${theme})`);
    process.exit(results.some(r => !r.ok) || !results.length ? 1 : 0);
  }
}
main();
