// SPDX-License-Identifier: GPL-3.0-or-later
// Editing Clips in place (issue 150) on a synthetic song while it plays: selection shows properties, double-click or
// Enter on the selected Clip opens the editor its material needs (notes, triggers, a Beat Maker rhythm, a spoken
// phrase, an Audio Clip), edits stay revision-checked and keep shared Pattern semantics, and Esc closes the innermost
// layer and returns the focus to the Clip without stopping the song or losing a draft. Run against a disposable
// workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark node verify-edit-in-place.cjs
// MIA_SIZES (default 1366x768,1920x1080,2048x1152,3440x1440), MIA_CHROME (87). It creates one project titled
// "Edit song <time>" and renders it once.
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const theme = process.env.MIA_THEME || 'dark';
const chrome = Number(process.env.MIA_CHROME || 87);
const sizes = (process.env.MIA_SIZES || '1366x768,1920x1080,2048x1152,3440x1440').split(',').map(size => size.split('x').map(Number));
const results = [];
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
const RIGHTS = {creator: 'Mia engineering fixture', source: 'Generated harmonic tone', acquired: '2026-01-01', method: 'original',
  evidence: 'Analytic fixture in test source', license: 'CC0-1.0', recording_rights: 'Original procedural signal',
  composition_rights: 'Original procedural signal', use: true, modify: true, commercial: true, redistribute: true};
const RING = 'Beat Maker rhythm · ring 1 · 1 bar · 16 steps · x...x...x...x... · key 36';

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const [firstWidth, firstHeight] = sizes[0];
  const context = await browser.newContext({viewport: {width: firstWidth, height: firstHeight - chrome}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409)/.test(message.text())) errors.push(message.text()); });
  context.on('request', request => {
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    if (operation) requests.push(operation);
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
  const settle = (ms = 300) => page.waitForTimeout(ms);
  const importTone = name => page.evaluate(async ([project, name, rights]) => {
    const rate = 48000, frames = Math.round(1.4 * rate);
    const data = new DataView(new ArrayBuffer(44 + frames * 2));
    const text = (o, s) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
    text(0, 'RIFF'); data.setUint32(4, 36 + frames * 2, true); text(8, 'WAVEfmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true);
    data.setUint16(22, 1, true); data.setUint32(24, rate, true); data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
    text(36, 'data'); data.setUint32(40, frames * 2, true);
    for (let i = 0; i < frames; i++) { const t = i / rate; data.setInt16(44 + i * 2, Math.round(0.5 * 32767 * Math.min(1, t / 0.003) * Math.exp(-2 * t) * Math.sin(2 * Math.PI * 440 * t)), true); }
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch(`/api/audio-import?project=${encodeURIComponent(project)}`, {method: 'POST', body: data.buffer,
      headers: {'Content-Type': 'application/octet-stream', 'X-Mia-Token': token, 'X-Mia-Audio-Metadata': encodeURIComponent(JSON.stringify({filename: `${name}.wav`, rights, name}))}});
    const body = await response.json();
    if (!response.ok) throw new Error(`import: ${body.error}`);
    return body.result;
  }, [project, name, RIGHTS]);
  const block = (command, id) => `.arrangement-scroll .music-block[data-command="${command}"][data-value="${id}"]`;
  const focused = () => page.evaluate(() => { const e = document.activeElement; return {command: e?.dataset?.command || '', value: e?.dataset?.value || '', inEditor: Boolean(e?.closest('#detail-dock')), inDock: Boolean(e?.closest('#creative-dock')), cls: e?.className || ''}; });
  const editorOpen = () => page.evaluate(() => { const d = document.getElementById('detail-dock'); return Boolean(d && !d.hidden && d.getClientRects().length); });
  const subject = () => page.evaluate(() => document.getElementById('detail-subject')?.textContent || '');
  const playing = () => page.evaluate(() => ({active: globalThis.miaPlaybackProbe.active(), time: globalThis.miaPlaybackProbe.time()}));
  let lastTime = 0;
  const stillPlaying = async label => {
    const now = await playing();
    check(`${label}: the song keeps playing`, now.active && now.time > lastTime, JSON.stringify({now, lastTime}));
    lastTime = now.time;
  };
  const backOn = async (label, command, id) => {
    await page.waitForFunction(selector => document.activeElement?.matches(selector), block(command, id), {timeout: 5000}).catch(() => {});
    const f = await focused();
    check(`${label}: Esc returns the focus to the originating Clip`, f.command === command && f.value === id, JSON.stringify(f));
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { localStorage.removeItem('mia:creative-dock'); localStorage.setItem('mia:detail-open', 'false'); localStorage.setItem('mia:snap', JSON.stringify('0')); });
    const stamp = new Date().toISOString().slice(11, 19);

    // ---- A 48-beat song: a shared note Pattern (two Clips), a trigger Pattern, a Beat Maker rhythm, an Audio Clip and a
    // spoken phrase.
    project = (await call('create', {title: `Edit song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    await act('section_append', {name: 'Body', duration: 44});
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4})).changed.id;
    const leadTrack = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;
    const kitTrack = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Kit'}})).changed.id;
    const notes = Array.from({length: 8}, (_, beat) => ({kind: 'note', beat, duration: .25, key: 72, velocity: 100}));
    const triggers = [0, 1, 2, 3].map(beat => ({kind: 'trigger', beat, duration: .1, key: 38, velocity: 100}));
    const pulse = (await act('pattern_create', {name: 'Pulse', duration: 8, events: notes})).changed.id;
    const hits = (await act('pattern_create', {name: 'Hits', duration: 4, events: triggers})).changed.id;
    const ring = (await act('pattern_create', {name: 'Ring 1', duration: 4, description: RING,
      events: [0, 1, 2, 3].map(beat => ({kind: 'trigger', beat, duration: .25, key: 36, velocity: 100}))})).changed.id;
    await act('clip_place', {pattern: pulse, track: leadTrack, start: 0});
    await act('clip_place', {pattern: pulse, track: leadTrack, start: 32});
    await act('clip_place', {pattern: hits, track: kitTrack, start: 8});
    await act('clip_place', {pattern: ring, track: kitTrack, start: 16});
    const tone = await importTone('Tone');
    await act('audio_clip_add', {new_track: 'Vox', asset: tone.id, sha256: tone.sha256, source_rate: tone.sample_rate, source_start: 0, source_end: tone.frames, start: 24, repeats: 1});
    let detail = await inspect();
    const clipAt = start => detail.project.clips.find(c => c.start === start).id;
    const [first, second, hitsClip, ringClip] = [0, 32, 8, 16].map(clipAt);
    const audio = detail.project.audio_clips[0].id;
    check('fixture: two linked Pulse Clips, Hits, a placed rhythm and an Audio Clip',
      detail.project.clips.length === 4 && detail.project.audio_clips.length === 1, JSON.stringify(detail.project.clips.map(c => c.start)));
    const rendered = await call('render', {project_id: project, wait: true});
    check('fixture: the song renders', ['passed', 'review'].includes(rendered.state), JSON.stringify({state: rendered.state, error: rendered.error}).slice(0, 400));
    // The spoken phrase comes after the render: Core and CI run without the optional voice runtimes.
    const part = (await act('vocal_part_create', {name: 'Narrator', voice_profile: 'espeak-ng-neutral',
      phrase: {text: 'Echoes return.', language: 'en', start: 40, duration: 4}})).changed;
    const phrase = part.phrases[0].id;

    const open = async () => {
      await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
      await page.waitForSelector(block('clip', first), {timeout: 20000});
      await settle(500);
    };

    // ---- At every window size the editor opens below the song and leaves both usable.
    for (const [width, height] of sizes) {
      const label = `${width}x${height}`;
      await page.setViewportSize({width, height: height - chrome});
      await open();
      await page.locator(block('clip', first)).scrollIntoViewIfNeeded();
      await page.dblclick(block('clip', first));
      await page.waitForFunction(() => !document.getElementById('detail-dock')?.hidden);
      await settle();
      const g = await page.evaluate(() => {
        const box = id => document.getElementById(id).getBoundingClientRect();
        return {editor: box('detail-dock').height, arrangement: box('arrangement-scroll').height, top: box('arrangement-scroll').top,
          editorTop: box('detail-dock').top, bottom: box('detail-dock').bottom, window: innerHeight,
          page: document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight};
      });
      check(`${label}: the editor opens below the song and both stay usable`, g.editor >= 100 && g.arrangement >= 100 && g.editorTop >= g.top && g.bottom <= g.window + 1, JSON.stringify(g));
      check(`${label}: the page itself does not scroll`, g.page === 0, g.page);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.getElementById('detail-dock')?.hidden);
      await backOn(label, 'clip', first);
    }

    // ---- The song plays while Clips are edited.
    await page.setViewportSize({width: firstWidth, height: firstHeight - chrome});
    await open();
    const ruler = await page.locator('#arrangement-ruler').boundingBox();
    await page.mouse.click(ruler.x + 4, ruler.y + ruler.height / 2);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.time() >= 0, null, {timeout: 30000});
    await page.click('#play');
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active(), null, {timeout: 30000});
    await settle(400);
    await stillPlaying('starting');

    // Select shows properties; nothing opens.
    await page.click(block('clip', first));
    await settle();
    check('a click selects the Clip and shows its properties', await page.getAttribute(block('clip', first), 'aria-pressed') === 'true'
      && /Pattern clip/.test(await page.textContent('#inspector')) && !(await editorOpen()));

    // Double-click: notes in place, named and shared.
    let revision = (await inspect()).revision;
    await page.dblclick(block('clip', first));
    await page.waitForFunction(() => !document.getElementById('detail-dock')?.hidden);
    await settle();
    let f = await focused();
    check('double-click opens the notes editor and moves the focus into it', await editorOpen() && f.inEditor && /piano-event/.test(f.cls), JSON.stringify(f));
    check('the editor names the material and its sharing', /^Notes · shared by 2 Clips$/.test(await subject()), await subject());
    await stillPlaying('opening the notes editor');
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction(r => document.querySelector('.context-revision')?.textContent !== `Creative r${r}`, revision, {timeout: 10000}).catch(() => {});
    await settle(500);
    detail = await inspect();
    const pulses = detail.project.patterns.filter(p => p.id === pulse);
    check('an edit in place is one revision-checked Pattern revision', detail.revision !== revision && pulses.length === 2 && requests.includes('event_edit'), JSON.stringify(pulses.map(p => p.revision)));
    check('both linked Clips keep their pinned revision', detail.project.clips.filter(c => c.pattern === pulse).every(c => c.pattern_revision === 1), JSON.stringify(detail.project.clips.map(c => c.pattern_revision)));
    check('the editor says the Clip still plays its pinned revision', /viewing r(?!1\b)\d+, the Clip plays r1$/.test(await subject()), await subject());
    f = await focused();
    check('the focus stays in the editor after the edit', f.inEditor, JSON.stringify(f));
    await stillPlaying('editing a note');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('detail-dock')?.hidden);
    await backOn('the notes editor', 'clip', first);
    check('the originating Clip is selected again', await page.getAttribute(block('clip', first), 'aria-pressed') === 'true');
    await stillPlaying('returning from the notes editor');
    await page.keyboard.press('Escape');
    await settle();
    check('a second Esc clears the selection', !(await page.$('.arrangement-scroll .music-block[aria-pressed=true]')));

    // Keyboard: Enter selects, Enter on the selected Clip edits in place.
    await page.focus(block('clip', second));
    await page.keyboard.press('Enter');
    await settle();
    check('Enter selects the focused Clip without opening the editor', await page.getAttribute(block('clip', second), 'aria-pressed') === 'true' && !(await editorOpen()));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('detail-dock')?.hidden);
    await settle();
    check('Enter on the selected Clip opens it in place', (await focused()).inEditor && /^Notes/.test(await subject()), await subject());
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('detail-dock')?.hidden);
    await backOn('the keyboard path', 'clip', second);

    // Triggers.
    await page.dblclick(block('clip', hitsClip));
    await page.waitForFunction(() => !document.getElementById('detail-dock')?.hidden);
    await settle();
    check('a trigger Pattern opens as triggers', await subject() === 'Triggers' && await page.$('#detail-content .piano-roll'), await subject());
    await page.click('#detail-dock [data-action=panel][data-value=editor]');
    await page.waitForFunction(() => document.getElementById('detail-dock')?.hidden);
    await backOn('Close in the editor', 'clip', hitsClip);

    // A rhythm the Beat Maker placed opens there, and Esc inside it keeps the draft.
    await page.dblclick(block('clip', ringClip));
    await page.waitForSelector('#creative-dock .beat-step', {timeout: 30000});
    await settle(600);
    const editing = await page.evaluate(() => globalThis.miaDockProbe.beats.editing());
    check('a placed rhythm opens in the Beat Maker, not the detail editor', (await page.evaluate(() => globalThis.miaDockProbe.state().tool)) === 'beats'
      && editing?.origins?.some(o => o.clip) && !(await editorOpen()), JSON.stringify(editing));
    await page.click('#creative-dock [data-beat=tool][data-value=draw]');
    await page.click('#creative-dock .beat-step[data-ring="0"][data-step="2"] .beat-hit-area');
    await settle();
    const draft = await page.evaluate(() => globalThis.miaDockProbe.beats.rhythm());
    await page.focus('#creative-dock .beat-step[data-ring="0"][data-step="2"] .beat-hit-area').catch(() => page.focus('#creative-dock button'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('creative-dock') && !/[?&]tool=/.test(location.hash), null, {timeout: 5000});
    await backOn('the Beat Maker', 'clip', ringClip);
    check('closing the Beat Maker keeps its rhythm draft', JSON.stringify(await page.evaluate(() => globalThis.miaDockProbe.beats.rhythm())) === JSON.stringify(draft));
    await stillPlaying('returning from the Beat Maker');

    // An Audio Clip edits in place through the existing revision-checked form.
    await page.locator(block('audioClip', audio)).scrollIntoViewIfNeeded();
    await page.dblclick(block('audioClip', audio));
    await page.waitForFunction(() => !document.getElementById('detail-dock')?.hidden);
    await settle();
    check('an Audio Clip opens its editor', await subject() === 'Audio Clip' && await page.$('#detail-content [data-compose-form=audio_clip_edit]'), await subject());
    check('the inspector keeps the Audio Clip properties', /Audio Clip/.test(await page.textContent('#inspector')) && !(await page.$('#inspector [data-compose-form=audio_clip_edit]')));
    revision = (await inspect()).revision;
    await page.fill('#detail-content [data-compose-form=audio_clip_edit] [name=gain_db]', '-3');
    await page.click('#detail-content [data-compose-form=audio_clip_edit] button');
    await page.waitForFunction(r => document.querySelector('.context-revision')?.textContent !== `Creative r${r}`, revision, {timeout: 10000});
    await settle(500);
    detail = await inspect();
    check('the Audio Clip edit is one revision', detail.project.audio_clips[0].gain_db === -3 && detail.revision !== revision);
    await page.focus('#detail-content [data-compose-form=audio_clip_edit] button');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('detail-dock')?.hidden);
    await backOn('the Audio Clip editor', 'audioClip', audio);
    await stillPlaying('editing the Audio Clip');

    // A spoken phrase opens its phrase editor.
    await page.locator(block('phrase', phrase)).scrollIntoViewIfNeeded();
    await page.dblclick(block('phrase', phrase));
    await page.waitForFunction(() => !document.getElementById('detail-dock')?.hidden);
    await settle();
    check('a spoken phrase opens its phrase editor', await subject() === 'Spoken phrase' && /Echoes return/.test(await page.inputValue('#detail-content textarea, #detail-content [name=text]').catch(() => '')), await subject());
    await page.focus('#detail-content button');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('detail-dock')?.hidden);
    await backOn('the phrase editor', 'phrase', phrase);
    await stillPlaying('editing the phrase');

    // Esc in a field leaves the editor open: a typed value is not thrown away.
    await page.dblclick(block('audioClip', audio));
    await page.waitForFunction(() => !document.getElementById('detail-dock')?.hidden);
    await page.fill('#detail-content [data-compose-form=audio_clip_edit] [name=repeats]', '2');
    await page.focus('#detail-content [data-compose-form=audio_clip_edit] [name=repeats]');
    await page.keyboard.press('Escape');
    await settle();
    check('Esc inside a field keeps the editor and the typed value', await editorOpen() && await page.inputValue('#detail-content [data-compose-form=audio_clip_edit] [name=repeats]') === '2');
    check('the Arrangement stayed open throughout', await page.isVisible('#arrangement-scroll') && !/view=Editor/.test(await page.evaluate(() => location.hash)));
    check('no page errors', !errors.length, errors.join(' | '));
  } finally {
    await browser.close();
    const failed = results.filter(r => !r.ok);
    console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results}, null, 1));
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
