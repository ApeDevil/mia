// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker in the arrangement (issue 135), end to end on synthetic projects: the + choice opens it at the chosen
// position; Add writes each sounding Ring as a Pattern of trigger Events on a percussion Track (a native-speed sampler
// of its graph Sound Object) with its Clips, in one revision; the render sounds the strokes where the Tempo Map puts
// them and the loop can be auditioned as a layer of the live song; a placed rhythm opens again, Update moves only the chosen Clips to the
// new revision (every other Clip keeps its pinned one), Undo restores the previous revision, and cancelling writes
// nothing. A second project in 3/4 with a tempo change inside the loop checks mixed subdivisions, holds and rests,
// adding to an existing percussion Track, layering on one Track and its Undo. Docs mode explains Add and
// edits nothing; Voice and LYNXtone stay in the choice. Run against a disposable workspace:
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
const LINE = /^Beat Maker rhythm · ring (\d) · (\d) bars? · (\d+) steps? · ([xX.-]+) · key (\d+)/;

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
  const ringOf = (p, clip) => { const c = p.clips.find(x => x.id === clip); const pattern = p.patterns.find(x => x.id === c.pattern && x.revision === c.pattern_revision); return LINE.exec(pattern.description || ''); };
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
    check('the Beat Maker choice names its target: new percussion Tracks', items[2][1].includes('new percussion Tracks'), items[2][1]);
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
    const writes = operations.slice(beforeAdd).filter(op => /^(graph_instrument_|composition_(apply|undo|redo)|clip_|pattern_|event_|instrument_|track_|section_|tempo_|meter_)/.test(op));
    check('Add registers one native-speed sampler per sound, then writes the rhythm in one composition_apply',
      writes.filter(op => op === 'graph_instrument_create').length === 2 && writes.filter(op => op === 'composition_apply').length === 1 && writes.at(-1) === 'composition_apply', writes.join());
    check('the project went three revisions on: two Instruments, then the rhythm', p1.revision === empty.project.revision + 3, `${empty.project.revision} → ${p1.revision}`);
    check('two percussion Tracks, each authored as percussion and unpitched', p1.tracks.length === 2 && p1.track_context.length === 2
      && p1.track_context.every(c => c.roles.includes('percussion') && c.pitchedness === 'unpitched') && p1.tracks.map(t => t.name).join() === 'Low Punch,Paper Snap', JSON.stringify(p1.tracks.map(t => t.name)));
    check('each Track plays its Sound Object as a sampler at its own pitch', p1.tracks.every(t => { const i = p1.instruments.find(x => x.id === t.instrument); return i.engine === 'sfizz' && i.sample_pitch.mode === 'native'; }));
    check('the arrangement was extended by exactly the loop', p1.beats === 8 && p1.sections.length === 2, `${p1.beats}`);
    const kick = p1.patterns.find(x => x.name === 'Beat · Part 1'), hats = p1.patterns.find(x => x.name === 'Beat · Part 2');
    check('Ring 1 is a Pattern of four trigger Events on the beats, accents louder', kick.duration === 4 && kick.events.map(e => e.beat).join() === '0,1,2,3'
      && kick.events.every(e => e.kind === 'trigger' && e.duration === 1 && e.key === 36) && kick.events[0].velocity > kick.events[1].velocity, JSON.stringify(kick.events));
    check('Ring 2 is eight eighth-note triggers', hats.events.map(e => e.beat).join() === '0,0.5,1,1.5,2,2.5,3,3.5' && hats.events.every(e => e.duration === 0.5 && e.kind === 'trigger'));
    check('each Pattern carries its Ring for the Beat Maker', LINE.test(kick.description) && kick.description.includes('sound graph-low-punch') && hats.description.includes('8 steps · xxxxxxxx'), kick.description);
    const clipsOf = pattern => p1.clips.filter(c => c.pattern === pattern.id).sort((a, b) => a.start - b.start);
    check('each Ring is placed twice, one cycle apart, on its own Track', clipsOf(kick).map(c => c.start).join() === '0,4' && clipsOf(hats).map(c => c.start).join() === '0,4'
      && new Set(clipsOf(kick).map(c => c.track)).size === 1 && clipsOf(kick)[0].track !== clipsOf(hats)[0].track);
    check('the Beat Maker keeps the placed rhythm open for editing; the Draft lane no longer shows it', (await beats('editing'))?.clip && !(await page.textContent('#draft-lane')).includes('Beat Maker loop'));
    check('the Arrangement draws the new Clips as rhythmic', await page.locator('.music-block.rhythmic').count() === 4);
    await shot('added');

    // ---- Undo, and Add again ------------------------------------------------------------------------------------
    await page.click(`${B} [data-beat=undo]`);
    await page.waitForFunction(() => /Undone/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''));
    const undone = await inspect(project);
    check('Undo restores the previous revision as a new one; the Instruments stay registered', undone.project.clips.length === 0 && undone.project.patterns.length === 0
      && undone.project.tracks.length === 0 && undone.project.instruments.length === 2 && undone.project.beats === 4, JSON.stringify({clips: undone.project.clips.length, inst: undone.project.instruments.length}));
    check('after Undo the Rings stay in the page as a new rhythm', !(await beats('editing')) && (await page.textContent('#draft-lane')).includes('Beat Maker loop'));
    const again = operations.length;
    await add();
    const p2 = (await inspect(project)).project;
    check('adding again reuses the registered Instruments', !operations.slice(again).includes('graph_instrument_create') && p2.instruments.length === 2 && p2.clips.length === 4, operations.slice(again).join());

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

    // ---- Reopen a placed rhythm and update one placement -------------------------------------------------------
    const second = p2.clips.filter(c => c.start === 4);
    const hatSecond = second.find(c => ringOf(p2, c.id)[1] === '2'), kickSecond = second.find(c => ringOf(p2, c.id)[1] === '1');
    await openClip(hatSecond.id);
    const opened = await beats('editing');
    const rhythm = await beats('rhythm');
    check('Edit in Beat Maker opens both Rings placed there, at their position, with their revisions', opened.start === 4 && opened.origins.length === 2
      && rhythm.rings.map(r => r.steps).join() === '4,8' && rhythm.rings[0].cells.join() === 'accent,hit,accent,hit' && opened.origins.every(o => o.others.length === 1), JSON.stringify(opened));
    check('the sounds of the Rings come back from their Patterns', JSON.stringify(Object.values(await beats('choices'))) === '["graph-low-punch","graph-paper-snap"]', JSON.stringify(await beats('choices')));
    check('a placed rhythm keeps its length while open', await page.isDisabled(`${B} [name=beat-bars]`));
    await page.click(`${B} [data-beat=tool][data-value=draw]`);
    await stepClick(1, 3);
    await page.click(`${B} [data-beat=stroke][data-value=hold]`);
    await stepClick(1, 5);
    await page.click(`${B} [data-beat=stroke][data-value=hit]`);
    const beforeUpdate = await inspect(project);
    await update();
    const p3 = (await inspect(project)).project;
    const hatsNow = p3.patterns.filter(x => x.id === hatSecond.pattern).sort((a, b) => a.revision - b.revision);
    const latest = hatsNow.at(-1);
    check('Update writes one revision: the next revision of the changed Ring only', p3.revision === beforeUpdate.project.revision + 1 && hatsNow.length === 2
      && p3.patterns.filter(x => x.id === kickSecond.pattern).length === 1 && (await message()).includes('Part 1 unchanged'), await message());
    check('the new revision rests step 4 and holds step 5 into step 6', latest.events.map(e => `${e.beat}:${e.duration}`).join() === '0:0.5,0.5:0.5,1:0.5,2:1,3:0.5,3.5:0.5', JSON.stringify(latest.events));
    const original = hatsNow[0].events.map(e => e.id);
    check('every Event still struck at its onset keeps its identity in the new revision (the held one too)', latest.events.every(e => original.includes(e.id)) && latest.events.length === 6, JSON.stringify(latest.events.map(e => e.id)));
    check('only this placement moved to the new revision; the other keeps its pinned one', p3.clips.find(c => c.id === hatSecond.id).pattern_revision === latest.revision
      && p3.clips.find(c => c.pattern === hatSecond.pattern && c.id !== hatSecond.id).pattern_revision === hatsNow[0].revision);
    await page.click(`${B} [data-beat=undo]`);
    await page.waitForFunction(() => /Undone/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''));
    const p4 = (await inspect(project)).project;
    check('Undo puts the placement back on its earlier revision and keeps the rhythm open', p4.clips.find(c => c.id === hatSecond.id).pattern_revision === hatsNow[0].revision
      && (await beats('editing'))?.clip === hatSecond.id);
    await stepClick(1, 7);
    await page.check(`${B} [name=beat-everywhere]`);
    await settle();
    await update();
    const p5 = (await inspect(project)).project;
    const hatRevision = Math.max(...p5.patterns.filter(x => x.id === hatSecond.pattern).map(x => x.revision));
    check('with the other placements chosen, every Clip of the Pattern moves to the new revision', p5.clips.filter(c => c.pattern === hatSecond.pattern).every(c => c.pattern_revision === hatRevision)
      && p5.clips.filter(c => c.pattern === kickSecond.pattern).every(c => c.pattern_revision === 1));
    await page.click(`${B} [data-beat=edit-stop]`);
    await settle();
    check('Stop editing writes nothing and keeps the Rings as a new rhythm', (await inspect(project)).revision === (await inspect(project)).revision && !(await beats('editing'))
      && (await inspect(project)).project.revision === p5.revision && !(await page.isDisabled(`${B} [name=beat-bars]`)));

    // ---- Docs mode ---------------------------------------------------------------------------------------------
    await page.click('#docs-toggle');
    const box = await page.locator(`${B} [data-beat=add]`).boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await settle(300);
    check('Docs mode explains Add to Arrangement and writes nothing', (await page.textContent('#docs-sheet')).includes('Add to Arrangement') && (await inspect(project)).project.revision === p5.revision);
    await page.click('#docs-toggle');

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
    const v0 = (await inspect(waltz)).project;
    await add();
    const w1 = (await inspect(waltz)).project;
    const brush = w1.patterns.find(x => x.description.includes('graph-dust-brush')), low = w1.patterns.find(x => x.description.includes('graph-low-punch'));
    check('mixed subdivisions: the 12-step Ring strikes at exact quarter beats with held gates, rests silent', brush.duration === 3
      && brush.events.map(e => `${e.beat}:${e.duration}`).join() === '0:0.5,0.5:0.25,0.75:0.5,1.25:0.25,1.5:0.5,2:0.25,2.25:0.5,2.75:0.25', JSON.stringify(brush.events.map(e => `${e.beat}:${e.duration}`)));
    check('the 4-step Ring divides the bar of 3/4 into four equal strokes', low.events.map(e => e.beat).join() === '0,1.5' && low.events.every(e => e.duration === 0.75), JSON.stringify(low.events));
    check('beats are written, never seconds: the Clips start at beat 3 whatever the tempo', w1.clips.every(c => c.start === 3 && c.duration === 3));
    check('nothing else changed in the project', JSON.stringify(w1.time) === JSON.stringify(v0.time) && w1.sections.length === v0.sections.length && w1.beats === v0.beats);
    await page.click(`${B} [data-beat=edit-stop]`);
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(6));
    await settle();
    const lowTrack = w1.clips.find(c => c.pattern === low.id).track;
    await page.click('[data-action=creative-dock][data-value=beats]');
    await settle(300);
    const lane = page.locator(`.lane-create[data-track="${lowTrack}"]`);
    await lane.focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Home');
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.create-menu');
    check('on a percussion Track the Beat Maker choice adds to that Track', (await page.textContent('.create-menu [data-create-tool=beats]')).includes('Track Low Punch'));
    await page.click('[data-create-tool=beats]');
    await page.waitForSelector(`${B} [data-beat-arrange]`);
    await settle(400);
    const targets = await beats('targets');
    check('the first Ring goes to that Track, the second to a new one', targets[0].track === lowTrack && targets[1].track === '', JSON.stringify(targets));
    await add();
    const w2 = (await inspect(waltz)).project;
    const onLow = w2.clips.filter(c => c.track === lowTrack).sort((a, b) => a.start - b.start);
    check('the rhythm joins the existing percussion Track at beat 6 and leaves its earlier Clip as it was', onLow.map(c => c.start).join() === '3,6'
      && JSON.stringify(onLow[0]) === JSON.stringify(w1.clips.find(c => c.track === lowTrack)) && w2.tracks.length === 3, JSON.stringify(onLow));
    await page.click(`${B} [data-beat=edit-stop]`);
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(6));
    await pick('beat-track', 0, lowTrack);
    await settle();
    await pick('beat-track', 1, lowTrack);
    await settle();
    await add();
    const w3 = (await inspect(waltz)).project;
    check('both Rings can layer on one chosen percussion Track, beside the Clip already there', w3.clips.filter(c => c.track === lowTrack && c.start === 6).length === 3 && w3.tracks.length === 3, await message());
    await page.click(`${B} [data-beat=undo]`);
    await page.waitForFunction(() => /Undone/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''));
    const w4 = (await inspect(waltz)).project;
    check('Undo leaves the clips exactly as before that Add', JSON.stringify(w4.clips) === JSON.stringify(w2.clips) && w4.patterns.length === w2.patterns.length);

    // ---- The other tools stay ------------------------------------------------------------------------------------
    await page.click(`.lane-create[data-track="${lowTrack}"]`, {force: true}).catch(() => {});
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
