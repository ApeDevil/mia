// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker in the arrangement (issue 135; one Beat Track per beat, owner request 2026-12-20), end to end on
// synthetic projects: the + choice opens it at the chosen position; Add writes the whole beat as one Pattern of trigger
// Events on one Beat Track, whose kit Instrument plays each Part's graph Sound Object on the Part's key, with one Clip
// per pass, in one revision; the render sounds the strokes where the Tempo Map puts them and the loop can be auditioned
// as a layer of the live song; a placed beat opens again from its one Clip, Update moves only the chosen Clips to the
// new revision (every other Clip, a copy included, keeps its pinned one), Undo restores the previous revision, and
// cancelling writes nothing. A second project in 3/4 with a tempo change inside the loop checks mixed subdivisions,
// holds and rests, a second beat on the same Beat Track, a kit that grows without changing the earlier Clip, and its
// Undo. Docs mode explains Add and edits nothing; Voice and LYNXtone stay in the choice. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-beat-maker-arrangement.cjs
// It creates two projects titled "Rhythm <time>" and "Waltz <time>".
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 500)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const near = (a, b, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const LINE = /^Beat Maker rhythm · ring (\d) · (\d) bars? · (\d+) steps? · ([xX.-]+) · key (\d+)/;
const LINES = text => String(text || '').split('\n').map(line => LINE.exec(line)).filter(Boolean);
const KIT = 'project:Assets/GraphKits/';

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [], operations = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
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
  const B = '#creative-dock [data-beat-maker]';
  const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `beat-arrange-${width}x${height}-${theme}-${name}.png`)});
  };
  const inspect = project => call('composition_inspect', {project_id: project});
  const message = () => page.textContent(`${B} [data-beat-message]`);
  const ready = sound => page.waitForFunction(id => globalThis.miaDockProbe.beats.sounds().some(s => s.id === id && s.state !== 'loading'), sound, {timeout: 120000});
  const pick = async (name, ring, value) => {
    if (name === 'beat-sound') { await page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="${ring}"]`); await settle(80); }
    await page.click(`${B} [data-glyph-select=${name}][data-ring="${ring}"] .glyph-select-button`);
    await page.click(`${B} [data-glyph-select=${name}][data-ring="${ring}"] [role=option][data-value="${value}"]`);
  };
  const choose = async (ring, sound) => { await pick('beat-sound', ring, sound); await ready(sound); await settle(); };
  const stepClick = async (ring, s) => {
    const area = page.locator(`${B} .beat-step[data-ring="${ring}"][data-step="${s}"] .beat-hit-area`);
    await area.scrollIntoViewIfNeeded();
    const box = await area.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await settle(80);
  };
  const busy = () => page.waitForFunction(() => !document.querySelector('#creative-dock [data-beat-arrange] button[disabled][data-beat=add], #creative-dock [data-beat-arrange] button[disabled][data-beat=update]')
    || document.querySelector('#creative-dock [data-beat-message]')?.textContent.match(/not changed|Added|Updated|Undone|registered/), null, {timeout: 120000});
  const add = async () => { await page.click(`${B} [data-beat=add]`); await page.waitForFunction(() => /Added|not changed|registered/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''), null, {timeout: 180000}); await settle(400); };
  const update = async () => { await page.click(`${B} [data-beat=update]`); await page.waitForFunction(() => /Updated|not changed|Nothing to update/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''), null, {timeout: 120000}); await settle(400); };
  const openClip = async clip => {
    await page.click(`.music-block[data-command=clip][data-value="${clip}"]`);
    await page.waitForSelector('[data-action=beat-edit]');
    await page.click('[data-action=beat-edit]');
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.editing()?.clip === id, clip);
    await settle(400);
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => localStorage.removeItem('mia:creative-dock'));
    const stamp = new Date().toISOString().slice(11, 19);

    // ---- An empty project: + → Beat Maker → Add --------------------------------------------------------------
    const project = (await call('create', {title: `Rhythm ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    const empty = await inspect(project);
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll .create-row');
    await page.click('.create-row [data-action=arrangement-create]');
    await page.waitForSelector('.create-menu');
    const items = await page.$$eval('.create-menu [data-create-tool]', nodes => nodes.map(n => [n.dataset.createTool, n.textContent.replace(/\s+/g, ' ').trim()]));
    check('the + choice offers Voice, LYNXtone and Beat Maker', items.map(i => i[0]).join() === 'microphone,keyboard,beats', JSON.stringify(items));
    check('the Beat Maker choice names its target: a new Beat Track', items[2][1].includes('a new Beat Track'), items[2][1]);
    await page.keyboard.press('Escape');
    check('Esc closes the choice without an edit', !(await page.$('.create-menu')) && (await inspect(project)).revision === empty.revision);
    await page.click('.create-row [data-action=arrangement-create]');
    await page.click('[data-create-tool=beats]');
    await page.waitForSelector(`${B} [data-beat-arrange]`);
    check('a new Beat Maker opens on one Ring (issue 178)', (await beats('rhythm')).rings.length === 1);
    await page.click(`${B} [data-beat=preset][data-value=straight]`);
    check('choosing Beat Maker opens it in the dock at the position', (await page.evaluate(() => globalThis.miaDockProbe.state())).tool === 'beats'
      && (await page.textContent(`${B} [data-beat-placement]`)).includes('From bar 1.1 to bar 2.1'));
    await page.waitForSelector(`${B} [data-glyph-select=beat-sound][data-ring="0"] [role=group]`, {state: 'attached', timeout: 60000});
    const options = await page.$$eval(`${B} [data-glyph-select=beat-sound][data-ring="0"] .glyph-group`, nodes => nodes.map(n => [n.querySelector('.glyph-group-name').textContent, [...n.querySelectorAll('[role=option]')].map(o => o.dataset.value)]));
    check('graph percussion Sound Objects are offered as Instruments, the legacy ones for the audition only',
      options[0][0] === 'Percussion Sound Objects' && options[0][1].includes('graph-low-punch') && options[0][1].includes('graph-paper-snap') && options[1][0] === 'Audition only' && options[1][1].includes('felt-tick'), JSON.stringify(options));

    // The click and audition-only sounds cannot become an Instrument: Add waits and each Ring says what to choose.
    await page.fill(`${B} [name=beat-repeats]`, '1');
    await page.press(`${B} [name=beat-repeats]`, 'Tab');
    await settle();
    check('Rings on the click wait for a percussion sound, with an offer per Ring, and Add is disabled', await page.isDisabled(`${B} [data-beat=add]`)
      && (await page.textContent(`${B} [data-beat-missing="0"]`)).includes('Plays the Click') && await page.locator(`${B} [data-beat-missing] [data-beat=use-sound]`).count() === 2
      && (await page.textContent(`${B} [data-beat-blocked]`)).includes('Part 1 and Part 2') && (await inspect(project)).revision === empty.revision);

    await choose(0, 'graph-low-punch');
    await choose(1, 'graph-paper-snap');
    await page.fill(`${B} [name=beat-repeats]`, '2');
    await page.press(`${B} [name=beat-repeats]`, 'Tab');
    await settle();
    check('a loop past the end of the arrangement previews the new end and Add extends it', await page.getAttribute(`${B} [data-beat-reach]`, 'data-beat-reach') === '4'
      && (await page.textContent(`${B} [data-beat-reach]`)).includes('+4 beats') && !(await page.$(`${B} [data-beat-missing]`)) && !(await page.isDisabled(`${B} [data-beat=add]`)));
    check('the Draft lane shows the loop from its position, twice, as a draft', (await page.textContent('#draft-lane')).includes('Beat Maker loop') && (await page.textContent('#draft-lane')).includes('× 2')
      && (await page.textContent('#draft-lane')).includes('draft, not in the song'));
    await shot('before-add');
    const beforeAdd = operations.length;
    await add();
    const added = await inspect(project), p1 = added.project;
    const writes = operations.slice(beforeAdd).filter(op => /^(graph_(instrument|kit)_|composition_(apply|undo|redo)|clip_|pattern_|event_|instrument_|track_|section_|tempo_|meter_)/.test(op));
    check('Add registers one kit for the beat, then writes the beat in one composition_apply',
      same(writes, ['graph_kit_create', 'composition_apply']), writes.join());
    check('the project went two revisions on: the kit, then the beat', p1.revision === empty.project.revision + 2, `${empty.project.revision} → ${p1.revision}`);
    const beatTrack = p1.tracks[0], kit = p1.instruments.find(x => x.id === beatTrack?.instrument);
    check('one Beat Track for the whole beat, authored as percussion and unpitched', p1.tracks.length === 1 && beatTrack.name === 'Beat' && p1.track_context.length === 1
      && p1.track_context.every(c => c.roles.includes('percussion') && c.pitchedness === 'unpitched'), JSON.stringify(p1.tracks.map(t => t.name)));
    check('the Track plays a kit: both Sound Objects as one native-speed sampler', kit.engine === 'sfizz' && kit.sample_pitch.mode === 'native' && kit.path.startsWith(KIT) && kit.assets.length === 2, JSON.stringify(kit));
    check('the arrangement was extended by exactly the loop', p1.beats === 8 && p1.sections.length === 2, `${p1.beats}`);
    const beat = p1.patterns.find(x => x.name === 'Beat'), lines = LINES(beat.description);
    const keyOf = part => Number(lines.find(line => line[1] === String(part))[5]), on = (pattern, key) => pattern.events.filter(e => e.key === key);
    check('one Pattern carries both Parts, each on its own key and with its sound', p1.patterns.length === 1 && lines.length === 2 && keyOf(1) !== keyOf(2)
      && beat.description.includes('sound graph-low-punch') && beat.description.includes('sound graph-paper-snap'), beat.description);
    check('Part 1 is four trigger Events on the beats, accents louder', beat.duration === 4 && on(beat, keyOf(1)).map(e => e.beat).join() === '0,1,2,3'
      && on(beat, keyOf(1)).every(e => e.kind === 'trigger' && e.duration === 1) && on(beat, keyOf(1))[0].velocity > on(beat, keyOf(1))[1].velocity, JSON.stringify(beat.events));
    check('Part 2 is eight eighth-note triggers', on(beat, keyOf(2)).map(e => e.beat).join() === '0,0.5,1,1.5,2,2.5,3,3.5' && on(beat, keyOf(2)).every(e => e.duration === 0.5 && e.kind === 'trigger'));
    check('the Part lines read back as the Beat Maker wrote them', lines[1][4] === 'xxxxxxxx' && lines[0][3] === '4', beat.description);
    const clipsOf = pattern => p1.clips.filter(c => c.pattern === pattern.id).sort((a, b) => a.start - b.start);
    check('the beat is placed twice, one cycle apart, as one Clip per pass on its one Track', p1.clips.length === 2 && clipsOf(beat).map(c => c.start).join() === '0,4'
      && clipsOf(beat).every(c => c.track === beatTrack.id));
    check('the Beat Maker keeps the placed beat open for editing; the Draft lane no longer shows it', (await beats('editing'))?.clip && !(await page.textContent('#draft-lane')).includes('Beat Maker loop'));
    check('Studio draws one lane of rhythmic Clips for the beat', await page.locator('.music-block.rhythmic').count() === 2 && await page.locator('#arrangement-scroll .track-lane[data-track]').count() === 1);
    await shot('added');

    // ---- Undo, and Add again ------------------------------------------------------------------------------------
    await page.click(`${B} [data-beat=undo]`);
    await page.waitForFunction(() => /Undone/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''));
    const undone = await inspect(project);
    check('Undo restores the previous revision as a new one; the kit stays registered', undone.project.clips.length === 0 && undone.project.patterns.length === 0
      && undone.project.tracks.length === 0 && undone.project.instruments.length === 1 && undone.project.beats === 4, JSON.stringify({clips: undone.project.clips.length, inst: undone.project.instruments.length}));
    check('after Undo the Parts stay in the page as a new beat', !(await beats('editing')) && (await page.textContent('#draft-lane')).includes('Beat Maker loop'));
    const before = (await inspect(project)).project.revision;
    await add();
    const p2 = (await inspect(project)).project;
    check('adding again reuses the registered kit: only the beat is a new revision', p2.instruments.length === 1 && p2.clips.length === 2 && p2.revision === before + 1, `${before} → ${p2.revision}`);

    // ---- The render and the loop over the song -------------------------------------------------------------------
    const job = await call('render', {project_id: project});
    let finished = null;
    for (const until = Date.now() + 300000; Date.now() < until; await settle(2000)) {
      finished = (await call('jobs')).find(j => j.id === job.id);
      if (finished && !['queued', 'running', 'rendering', 'analysing', 'started'].includes(finished.state)) break;
    }
    check('the project renders with the rhythm', ['passed', 'review'].includes(finished.state) && finished.candidate, JSON.stringify({state: finished.state, error: finished.error}));
    const detail = await call('project', {project_id: project});
    const heard = await page.evaluate(async candidate => {
      const query = new URLSearchParams({project: candidate.project, group: 'Masters', name: candidate.name, ...(candidate.run ? {archive: candidate.run} : {})});
      const bytes = await fetch('/audio?' + query).then(r => r.arrayBuffer());
      const ctx = new OfflineAudioContext(1, 48000, 48000);
      const audio = await ctx.decodeAudioData(bytes), data = audio.getChannelData(0), rate = audio.sampleRate;
      const energy = (a, b) => { let sum = 0; for (let i = Math.max(0, Math.round(a * rate)); i < Math.round(b * rate); i++) sum += data[i] * data[i]; return sum / Math.max(1, Math.round((b - a) * rate)); };
      // Each eighth (0.25 s at 120 BPM) over both passes: the 30 ms after it against the 30 ms before it.
      return Array.from({length: 16}, (_, i) => { const t = i * 0.25; return {t, rise: energy(t, t + 0.03) / Math.max(1e-12, energy(t - 0.04, t - 0.01)), after: energy(t, t + 0.03)}; });
    }, {...detail.current_candidate, project});
    check('the render strikes on every eighth of both passes', heard.filter(h => h.after > 1e-6 && (h.t === 0 || h.rise > 1.5)).length >= 15, JSON.stringify(heard.map(h => [h.t, Math.round(h.rise * 10) / 10])));
    await page.reload();
    await page.waitForSelector('#arrangement-scroll');
    if (!(await page.$(B))) await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [name=beat-song]:not([disabled])`, {timeout: 60000});
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(4));
    await page.check(`${B} [name=beat-song]`);
    await page.click(`${B} [data-beat=play]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing() && globalThis.miaSongProbe.report().playing, null, {timeout: 60000});
    await settle(600);
    const song = await page.evaluate(() => globalThis.miaSongProbe.report());
    const loopTiming = await beats('timing');
    check('With the song plays the loop as a layer of the live song, which starts at the loop’s origin',
      song.layers.includes('beat-maker') && song.layered > 0 && near(song.start, 2, 1e-6) && near(loopTiming.cycle.seconds, 2) && (await beats('song')).layered?.started, JSON.stringify({start: song.start, layers: song.layers, layered: song.layered}));
    check('a new rhythm hides nothing of the song', (await beats('song')).hidden.length === 0 && song.hidden.length === 0);
    await page.click(`${B} [data-beat=stop]`);
    await settle(200);
    const quiet = await page.evaluate(() => globalThis.miaSongProbe.report());
    check('Stop silences the loop and the song it started', !quiet.playing && quiet.layers.length === 0 && quiet.layerPending === 0 && !(await beats('playing')));
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(0));

    // ---- Reopen a placed beat and update one placement (a copy of the beat, changed on its own) --------------------
    const second = p2.clips.find(c => c.start === 4);
    const beatId = second.pattern, beatLines = LINES(p2.patterns.find(x => x.id === beatId).description);
    const hatKey = Number(beatLines.find(line => line[1] === '2')[5]);
    await openClip(second.id);
    const opened = await beats('editing');
    const rhythm = await beats('rhythm');
    check('Edit in Beat Maker opens both Parts of the beat from its one Clip, at its position', opened.start === 4 && opened.origins.length === 2
      && opened.origins.every(o => o.clip === second.id && o.others.length === 1) && rhythm.rings.map(r => r.steps).join() === '4,8' && rhythm.rings[0].cells.join() === 'accent,hit,accent,hit', JSON.stringify(opened));
    check('the sounds of the Parts come back from the beat', JSON.stringify(Object.values(await beats('choices'))) === '["graph-low-punch","graph-paper-snap"]', JSON.stringify(await beats('choices')));
    check('the placed beat names its one Track', await beats('beatTrack') === second.track && (await page.textContent(`${B} [data-beat-beat-track]`)).includes('Beat'));
    check('a placed beat keeps its length while open', await page.isDisabled(`${B} [name=beat-bars]`));
    await page.click(`${B} [data-beat=tool][data-value=draw]`);
    await stepClick(1, 3);
    await page.click(`${B} [data-beat=stroke][data-value=hold]`);
    await stepClick(1, 5);
    await page.click(`${B} [data-beat=stroke][data-value=hit]`);
    const beforeUpdate = await inspect(project);
    const updateOps = operations.length;
    await update();
    const p3 = (await inspect(project)).project;
    const beatNow = p3.patterns.filter(x => x.id === beatId).sort((a, b) => a.revision - b.revision);
    const latest = beatNow.at(-1);
    check('Update writes one revision: the next revision of the beat, and no new kit for the same sounds', p3.revision === beforeUpdate.project.revision + 1 && beatNow.length === 2
      && !operations.slice(updateOps).includes('graph_kit_create') && (await message()).includes('Updated the beat'), await message());
    check('the new revision rests step 4 and holds step 5 into step 6 of Part 2', on(latest, hatKey).map(e => `${e.beat}:${e.duration}`).join() === '0:0.5,0.5:0.5,1:0.5,2:1,3:0.5,3.5:0.5', JSON.stringify(on(latest, hatKey)));
    const original = beatNow[0].events.map(e => e.id);
    check('every Event still struck at its onset keeps its identity in the new revision (the held one and Part 1 too)', latest.events.every(e => original.includes(e.id)) && latest.events.length === 10, JSON.stringify(latest.events.map(e => e.id)));
    check('only this placement moved to the new revision; the other keeps its pinned one', p3.clips.find(c => c.id === second.id).pattern_revision === latest.revision
      && p3.clips.find(c => c.pattern === beatId && c.id !== second.id).pattern_revision === beatNow[0].revision && p3.tracks.length === 1);
    await page.click(`${B} [data-beat=undo]`);
    await page.waitForFunction(() => /Undone/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''));
    const p4 = (await inspect(project)).project;
    check('Undo puts the placement back on its earlier revision and keeps the beat open', p4.clips.find(c => c.id === second.id).pattern_revision === beatNow[0].revision
      && (await beats('editing'))?.clip === second.id);
    await stepClick(1, 7);
    await page.check(`${B} [name=beat-everywhere]`);
    await settle();
    await update();
    const p5 = (await inspect(project)).project;
    const beatRevision = Math.max(...p5.patterns.filter(x => x.id === beatId).map(x => x.revision));
    check('with the other placements chosen, every Clip of the beat moves to the new revision', p5.clips.filter(c => c.pattern === beatId).every(c => c.pattern_revision === beatRevision) && p5.clips.length === 2);
    await page.click(`${B} [data-beat=edit-stop]`);
    await settle();
    check('Stop editing writes nothing and keeps the Parts as a new beat', !(await beats('editing'))
      && (await inspect(project)).project.revision === p5.revision && !(await page.isDisabled(`${B} [name=beat-bars]`)));

    // ---- Docs mode ---------------------------------------------------------------------------------------------
    await page.click('#docs-toggle');
    const box = await page.locator(`${B} [data-beat=add]`).boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await settle(300);
    check('Docs mode explains Add to Studio and writes nothing', (await page.textContent('#docs-sheet')).includes('Add to Studio') && (await inspect(project)).project.revision === p5.revision);
    await page.evaluate(() => document.getElementById('docs-toggle').click());

    // ---- 3/4 with a tempo change inside the loop, an existing percussion Track -----------------------------------
    const waltz = (await call('create', {title: `Waltz ${stamp}`, kind: 'composition', schema_version: 2, tempo: 90})).project;
    let w = await inspect(waltz);
    w = await call('meter_point_set', {project_id: waltz, revision: w.revision, beat: 0, numerator: 3, denominator: 4});
    w = await call('section_append', {project_id: waltz, revision: w.revision, name: 'Verse', duration: 8});
    w = await call('tempo_point_set', {project_id: waltz, revision: w.revision, beat: 4, bpm: 60});
    await page.goto(`${appURL}#studio?view=Arrangement&project=${waltz}`);
    await page.waitForSelector('#arrangement-scroll .create-row');
    await page.click('.create-row [data-action=arrangement-create]');
    await page.click('[data-create-tool=beats]');
    await page.waitForSelector(`${B} [data-beat-arrange]`);
    await page.click(`${B} [data-beat=preset][data-value=triplet]`);
    await choose(0, 'graph-low-punch');
    await choose(1, 'graph-dust-brush');
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(3));
    await settle();
    const t = await beats('timing');
    check('in 3/4 the loop is one bar of three beats from bar 2', t.cycle.beats === 3 && t.cycle.signature === '3/4' && t.cycle.label === '2.1', JSON.stringify(t.cycle));
    check('the tempo change inside the loop stretches its seconds, not its beats', near(t.cycle.seconds, 60 / 90 + 2 * 1, 1e-9), `${t.cycle.seconds}`);
    await page.fill(`${B} [name=beat-repeats]`, '1');
    await page.press(`${B} [name=beat-repeats]`, 'Tab');
    await settle();
    const v0 = (await inspect(waltz)).project;
    await add();
    const w1 = (await inspect(waltz)).project;
    const waltzBeat = w1.patterns[0], waltzLines = LINES(waltzBeat.description);
    const keyFor = sound => Number(waltzLines.find(line => line.input.includes(`sound ${sound}`))[5]);
    const brush = on(waltzBeat, keyFor('graph-dust-brush')), low = on(waltzBeat, keyFor('graph-low-punch'));
    check('mixed subdivisions: the 12-step Part strikes at exact quarter beats with held gates, rests silent', waltzBeat.duration === 3 && w1.patterns.length === 1
      && brush.map(e => `${e.beat}:${e.duration}`).join() === '0:0.5,0.5:0.25,0.75:0.5,1.25:0.25,1.5:0.5,2:0.25,2.25:0.5,2.75:0.25', JSON.stringify(brush.map(e => `${e.beat}:${e.duration}`)));
    check('the 4-step Part divides the bar of 3/4 into four equal strokes', low.map(e => e.beat).join() === '0,1.5' && low.every(e => e.duration === 0.75), JSON.stringify(low));
    check('beats are written, never seconds: the one Clip starts at beat 3 whatever the tempo', w1.clips.length === 1 && w1.clips.every(c => c.start === 3 && c.duration === 3), JSON.stringify(w1.clips));
    check('nothing else changed in the project', JSON.stringify(w1.time) === JSON.stringify(v0.time) && w1.sections.length === v0.sections.length && w1.beats === v0.beats);
    await page.click(`${B} [data-beat=edit-stop]`);
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(6));
    await settle();
    const waltzTrack = w1.clips[0].track, firstKit = w1.tracks[0].instrument;
    await page.click('[data-action=creative-dock][data-value=beats]');
    await settle(300);
    const lane = page.locator(`.lane-create[data-track="${waltzTrack}"]`);
    await lane.focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Home');
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.create-menu');
    check('on a Beat Track the Beat Maker choice adds to that Track', (await page.textContent('.create-menu [data-create-tool=beats]')).includes('Track Beat'));
    await page.click('[data-create-tool=beats]');
    await page.waitForSelector(`${B} [data-beat-arrange]`);
    await settle(400);
    check('the beat goes to that Beat Track; no Part is sent elsewhere', await beats('beatTrack') === waltzTrack && (await beats('targets')).every(t => t.track === ''), JSON.stringify(await beats('targets')));
    await add();
    const w2 = (await inspect(waltz)).project;
    const onBeat = w2.clips.filter(c => c.track === waltzTrack).sort((a, b) => a.start - b.start);
    check('a second beat joins the Beat Track at beat 6, the same kit plays it, and the earlier Clip stays as it was', onBeat.map(c => c.start).join() === '3,6'
      && JSON.stringify(onBeat[0]) === JSON.stringify(w1.clips[0]) && w2.tracks.length === 1 && w2.tracks[0].instrument === firstKit, JSON.stringify(onBeat));
    await choose(1, 'graph-paper-snap');
    await update();
    const w3 = (await inspect(waltz)).project;
    const grown = w3.instruments.find(x => x.id === w3.tracks[0].instrument);
    const firstLines = LINES(w3.patterns.find(x => x.id === w1.clips[0].pattern && x.revision === w1.clips[0].pattern_revision).description);
    const secondLines = LINES(w3.patterns.find(x => x.id === onBeat[1].pattern && x.revision === w3.clips.find(c => c.id === onBeat[1].id).pattern_revision).description);
    check('a new sound grows the kit: the Track plays the larger kit, the earlier beat keeps its keys and sounds', grown.id !== firstKit && grown.path.startsWith(KIT) && grown.assets.length === 3
      && w3.tracks.length === 1 && firstLines.map(line => line[5]).join() === waltzLines.map(line => line[5]).join()
      && secondLines.find(line => line.input.includes('graph-paper-snap')) && !waltzLines.some(line => line[5] === secondLines.find(l => l.input.includes('graph-paper-snap'))[5]), await message());
    await page.click(`${B} [data-beat=undo]`);
    for (const until = Date.now() + 30000; (await inspect(waltz)).project.revision === w3.revision && Date.now() < until;) await settle(200);
    const w4 = (await inspect(waltz)).project;
    check('Undo puts back the smaller kit and the beat as they were', JSON.stringify(w4.clips) === JSON.stringify(w2.clips) && w4.tracks[0].instrument === firstKit);

    // ---- The other tools stay ------------------------------------------------------------------------------------
    await page.click(`.lane-create[data-track="${waltzTrack}"]`, {force: true}).catch(() => {});
    await page.keyboard.press('Escape');
    await page.click('.create-row [data-action=arrangement-create]');
    await page.click('[data-create-tool=keyboard]');
    await page.waitForSelector('#creative-dock [data-dock-keyboard]:not([hidden])');
    check('LYNXtone still opens the Keyboard from the + choice', (await page.evaluate(() => globalThis.miaDockProbe.state())).tool === 'keyboard');
    check('no page errors', !errors.length, errors.join(' | '));
  } finally {
    await browser.close();
  }
}

main().then(() => {
  const failed = results.filter(r => !r.ok);
  console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results}, null, 1));
  process.exit(failed.length ? 1 : 0);
}).catch(error => {
  console.log(JSON.stringify({passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length + 1, error: error.message, results}, null, 1));
  process.exit(1);
});
