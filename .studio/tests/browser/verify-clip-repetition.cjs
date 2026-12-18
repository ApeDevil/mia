// SPDX-License-Identifier: GPL-3.0-or-later
// Repeating and trimming placed material and the whole program 207 scenario (issue 214) on a synthetic one-bar,
// four-part song at 96 BPM in 4/4: the upper-right handle of the selected four parts repeats them to eight bars (20 s)
// in one revision while its ghost names the repetitions, bars and seconds; Undo and Redo; staggered entries at bars
// 1/3/5/7; Make independent varies only the last repetition; the lower-right and left handles trim the bass without
// cutting its held note and restore it; a shorter last repetition; Alt+Shift+arrows and Ctrl+arrows; the context menu;
// a repeat onto existing material changes nothing or layers it whole; tools switch while the song plays with a
// Beat Maker draft intact; the timing survives a reload. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark node verify-clip-repetition.cjs
// MIA_SIZES (default 1366x768,1920x1080), MIA_CHROME (87). MIA_SCREENSHOTS names a directory outside the repository.
// It creates one project per size titled "Repeat <size> <time>" and writes nothing else.
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const theme = process.env.MIA_THEME || 'dark';
const chrome = Number(process.env.MIA_CHROME || 87);
const sizes = (process.env.MIA_SIZES || '1366x768,1920x1080').split(',').map(size => size.split('x').map(Number));
const screenshots = process.env.MIA_SCREENSHOTS;
const WRITES = /^(composition_apply|composition_undo|composition_redo|clip_|audio_clip_|section_|vocal_|presentation_edit)/;
const SCORE = /^(composition_apply|composition_undo|composition_redo|clip_|audio_clip_|section_|vocal_)/;
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .002, decay: .05, sustain: .8, release: .02}), node('vca', 'vca'), node('out', 'amplitude', {level: .5})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};
const PARTS = ['Kick', 'Snare', 'Hat', 'Bass'];
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

async function main() {
  const browser = await chromium.launch();
  const [firstWidth, firstHeight] = sizes[0];
  const context = await browser.newContext({viewport: {width: firstWidth, height: firstHeight - chrome}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => { try { localStorage.setItem('mia:theme', JSON.stringify(value)); } catch {} }, theme);
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|404|409|503)/.test(message.text())) errors.push(message.text()); });
  // The job event stream may answer 503 while an earlier page's stream is still closing after the many reloads here.
  page.on('response', response => { if (response.status() === 503 && !new URL(response.url()).pathname.startsWith('/api/events')) errors.push(`503 ${response.url()}`); });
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
  let project, label = '';
  const inspect = (id = project) => call('composition_inspect', {project_id: id});
  const act = async (operation, args, id = project) => call(operation, {project_id: id, revision: (await inspect(id)).revision, ...args});
  const settle = (ms = 300) => page.waitForTimeout(ms);
  const writesSince = (from, pattern = WRITES) => requests.slice(from).filter(operation => pattern.test(operation));
  const shot = async name => { if (screenshots) await page.screenshot({path: path.join(screenshots, `repeat-${label}-${theme}-${name}.png`)}); };
  const block = id => `#arrangement-scroll .music-block[data-command="clip"][data-value="${id}"]`;
  const lane = id => `#arrangement-scroll .track-lane[data-track="${id}"]`;
  const revision = async () => (await inspect()).project.revision;
  const waitRevision = async before => page.waitForFunction(r => { const t = document.querySelector('.context-revision')?.textContent || ''; return t && t !== `Creative r${r}`; }, before, {timeout: 20000})
    .catch(async error => { throw new Error(`${error.message.split('\n')[0]} notice: ${await page.textContent('#notice')}`); });
  const selected = () => page.evaluate(() => [...document.querySelectorAll('#arrangement-scroll .music-block[data-command]')]
    .filter(node => node.dataset.selected === 'true' || (node.getAttribute('aria-pressed') === 'true' && !document.querySelector('#arrangement-scroll .music-block[data-selected=true]')))
    .map(node => node.dataset.value).sort());
  const notice = () => page.textContent('#notice').catch(() => '');
  const clips = async () => (await inspect()).project.clips;
  const at = async start => (await clips()).filter(clip => clip.start === start);
  const click = async (id, modifiers = []) => { await page.click(block(id), {modifiers}); await settle(); };
  const beatX = async (track, beat) => {
    const box = await page.locator(lane(track)).boundingBox();
    const beats = Number(await page.getAttribute('#arrangement-ruler', 'data-beats'));
    return box.x + box.width * beat / beats;
  };
  const press = async (keys, {write = true} = {}) => {
    const before = await revision();
    await page.keyboard.press(keys);
    if (write) await waitRevision(before); else await settle();
    await settle();
  };
  const markAt = async beat => {
    await page.evaluate(([id, mark]) => {
      const all = JSON.parse(localStorage.getItem('mia:song-places') || '{}');
      all[id] = {mark, range: null, mode: 'song', loop: false, at: Date.now()};
      localStorage.setItem('mia:song-places', JSON.stringify(all));
    }, [project, beat]);
    await page.reload();
    await page.waitForSelector('#arrangement-scroll .music-block', {timeout: 20000});
    await settle(500);
  };
  const menuItems = () => page.evaluate(() => [...document.querySelectorAll('.clip-menu [role=menuitem]')].map(item => item.textContent.replace(/\s+/g, ' ').trim()));

  const handle = async (id, which) => {
    const box = await page.locator(block(id)).boundingBox();
    return which === 'repeat' ? {x: box.x + box.width - 3, y: box.y + 3} : which === 'end' ? {x: box.x + box.width - 2, y: box.y + box.height - 3}
      : {x: box.x + 2, y: box.y + box.height / 2};
  };
  const dragHandle = async (id, which, track, fromBeat, toBeat, {expectWrite = true} = {}) => {
    const point = await handle(id, which), dx = (await beatX(track, toBeat)) - (await beatX(track, fromBeat));
    const before = await revision();
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x + Math.sign(dx || 1) * 8, point.y, {steps: 2});
    await page.mouse.move(point.x + dx, point.y, {steps: 12});
    const ghost = await page.evaluate(() => document.querySelector('.musical-ghost:not([hidden])')?.textContent || '');
    await page.mouse.up();
    if (expectWrite) await waitRevision(before); else await settle(500);
    await settle();
    return ghost;
  };
  const journal = async () => (await inspect()).project.journal?.undo?.length ?? 0;

  try {
    for (const [width, height] of sizes) {
      label = `${width}x${height}`;
      await page.setViewportSize({width, height: height - chrome});
      await page.goto(appURL);
      await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
      await page.evaluate(() => { for (const key of ['creative-dock', 'detail-open', 'studio-layout', 'song-places']) localStorage.removeItem(`mia:${key}`);
        localStorage.setItem('mia:detail-open', 'false'); localStorage.setItem('mia:snap', JSON.stringify('bar')); });
      const stamp = new Date().toISOString().slice(11, 19);
      project = (await call('create', {title: `Repeat ${label} ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;

      // ---- A one-bar song at 96 BPM in 4/4 with four aligned parts; the bass holds a note from beat 2 to beat 4.
      await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
      const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4})).changed.id;
      const tracks = [], first = [], patterns = [];
      for (const [index, name] of PARTS.entries()) {
        tracks.push((await act('instrument_track_create', {instrument_id: instrument, changes: {name}})).changed.id);
        const events = name === 'Bass' ? [{kind: 'note', beat: 0, duration: .5, key: 36, velocity: 100}, {kind: 'note', beat: 1, duration: 2, key: 43, velocity: 100}]
          : [0, 1, 2, 3].map(beat => ({kind: 'note', beat, duration: .5, key: 48 + 7 * index + beat, velocity: 100}));
        patterns.push((await act('pattern_create', {name, duration: 4, events})).changed.id);
        first.push((await act('clip_place', {pattern: patterns[index], track: tracks[index], start: 0})).changed.id);
      }
      const original = await inspect();
      check(`${label}: fixture is a one-bar, four-part song at 96 BPM`, original.project.beats === 4 && original.project.tempo === 96 && first.length === 4);
      const assignments = JSON.stringify(original.project.tracks.map(track => [track.id, track.instrument]));
      const sources = JSON.stringify(original.project.patterns);

      await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
      await page.waitForSelector(block(first[0]), {timeout: 20000});
      await page.selectOption('#compose-snap', 'bar');
      await settle(500);

      // ---- The handles: repeat upper right, the boundary lower right, the trim on the left; audio and phrases repeat only.
      await click(first[0]);
      const layout = await page.evaluate(selector => {
        const node = document.querySelector(selector), box = node.getBoundingClientRect();
        const at = name => node.querySelector(`[data-edge=${name}]`)?.getBoundingClientRect();
        const [repeat, end, start] = ['repeat', 'end', 'start'].map(at);
        return {box: [box.top, box.bottom, box.right], repeat: repeat && [repeat.top, repeat.bottom, repeat.right], end: end && [end.top, end.bottom, end.right],
          start: start && [start.left - box.left], cursors: ['repeat', 'end', 'start'].map(name => getComputedStyle(node.querySelector(`[data-edge=${name}]`)).cursor),
          visible: getComputedStyle(node.querySelector('[data-edge=repeat]'), '::after').opacity};
      }, block(first[0]));
      check(`${label}: a selected Clip shows a repeat handle at its upper right, a boundary handle at its lower right and a trim handle on the left`,
        layout.repeat && layout.end && layout.start && layout.repeat[1] <= layout.end[0] + 1 && Math.abs(layout.repeat[2] - layout.box[2]) < 2
          && Math.abs(layout.end[1] - layout.box[1]) < 2 && layout.start[0] < 2 && layout.cursors.join() === 'copy,ew-resize,ew-resize' && Number(layout.visible) > 0,
        JSON.stringify(layout));

      // ---- Select all four and drag the repeat handle to bar 9: eight bars, 20 s, one revision.
      await page.locator(block(first[0])).focus();
      await page.keyboard.press('Control+a');
      await settle();
      let mark = requests.length, undo = await journal();
      const ghost = await dragHandle(first[0], 'repeat', tracks[0], 4, 32);
      await shot('repeated');
      let placed = await clips();
      check(`${label}: the ghost names the repetitions, the bars, the seconds and the song end`, /^Repeat: 8 times · 8 bars · 20\.0 s · song end bar 2(\.1)? → 9(\.1)?$/.test(ghost), ghost);
      check(`${label}: one composition_apply repeats all four parts to eight bars and grows the song to 20 s`,
        writesSince(mark, SCORE).join() === 'composition_apply' && placed.length === 32 && (await inspect()).project.beats === 32 && 32 * 60 / 96 === 20
          && tracks.every((track, index) => [0, 4, 8, 12, 16, 20, 24, 28].every(start => placed.some(clip => clip.track === track && clip.start === start && clip.pattern === patterns[index] && clip.pattern_revision === 1))),
        JSON.stringify({writes: writesSince(mark), count: placed.length, notice: await notice()}));
      check(`${label}: the repeat is one Undo step and leaves Patterns and Instruments untouched`, (await journal()) === undo + 1
        && JSON.stringify((await inspect()).project.patterns) === sources && JSON.stringify((await inspect()).project.tracks.map(track => [track.id, track.instrument])) === assignments);
      check(`${label}: the originals and their copies stay selected`, (await selected()).length === 32, (await selected()).length);
      await page.locator('#arrangement-scroll').focus();
      await press('Control+z');
      check(`${label}: Undo takes the whole repeat back`, (await clips()).length === 4 && (await inspect()).project.beats === 4);
      await press('Control+Shift+z');
      placed = await clips();
      check(`${label}: Redo repeats it again`, placed.length === 32 && (await inspect()).project.beats === 32);

      // ---- Staggered entries at bars 1/3/5/7: the early repetitions of snare, hat and bass go in one Delete.
      await page.locator('#arrangement-scroll').focus();
      await page.keyboard.press('Escape');
      await settle();
      const early = placed.filter(clip => (clip.track === tracks[1] && clip.start < 8) || (clip.track === tracks[2] && clip.start < 16) || (clip.track === tracks[3] && clip.start < 24));
      await click(early[0].id, ['Alt']);
      for (const clip of early.slice(1)) await click(clip.id, ['Control']);
      mark = requests.length;
      await page.locator(block(early[0].id)).focus();
      await press('Delete');
      placed = await clips();
      const entries = tracks.map(track => Math.min(...placed.filter(clip => clip.track === track).map(clip => clip.start)));
      check(`${label}: the parts enter at bars 1, 3, 5 and 7 after one removal`, writesSince(mark, SCORE).join() === 'composition_apply' && entries.join() === '0,8,16,24' && placed.length === 20,
        JSON.stringify({entries, count: placed.length}));

      // ---- Vary only the last repetition of the kick.
      const lastKick = placed.find(clip => clip.track === tracks[0] && clip.start === 28);
      await page.click(block(lastKick.id), {button: 'right'});
      await page.waitForSelector('.clip-menu [role=menuitem]', {timeout: 5000});
      const items = await menuItems();
      check(`${label}: the context menu offers Repeat once more and One repetition fewer with their keys`,
        items.some(item => /^Repeat once more.*Alt\+Shift\+→/.test(item)) && !items.some(item => item.startsWith('One repetition fewer')), items.join(' | '));
      let before = await revision();
      mark = requests.length;
      await page.click('.clip-menu [data-menu-command=selection_independent]');
      await waitRevision(before);
      const varied = (await clips()).find(clip => clip.id === lastKick.id);
      await act('event_add', {pattern_id: varied.pattern, pattern_revision: varied.pattern_revision, event: {kind: 'note', beat: 3.5, duration: .25, key: 72, velocity: 90}});
      const kickFamily = (await inspect()).project.patterns.filter(item => item.id === patterns[0]);
      check(`${label}: only the last repetition varies; the other seven kicks keep the shared Pattern`, writesSince(mark, SCORE)[0] === 'clip_unique'
        && kickFamily.length === 1 && kickFamily[0].events.length === 4 && (await clips()).filter(clip => clip.track === tracks[0] && clip.pattern === patterns[0]).length === 7,
        JSON.stringify(writesSince(mark)));
      await page.reload();
      await page.waitForSelector('#arrangement-scroll .music-block', {timeout: 20000});
      await page.selectOption('#compose-snap', '1');
      await settle(500);

      // ---- Trim the last bass: the boundary handle never cuts the held note, and drags back to the whole Pattern.
      const lastBass = (await clips()).find(clip => clip.track === tracks[3] && clip.start === 28);
      await click(lastBass.id, ['Alt']);
      let trimGhost = await dragHandle(lastBass.id, 'end', tracks[3], 32, 30);
      let bass = (await clips()).find(clip => clip.id === lastBass.id);
      check(`${label}: the boundary handle at beat 2 of the held note keeps it whole and says so`, /kept a sounding note whole/.test(trimGhost) && [1, 3].includes(bass.duration) && bass.source_start === 0,
        JSON.stringify({trimGhost, bass}));
      check(`${label}: the trim keeps the bass Pattern whole`, JSON.stringify((await inspect()).project.patterns.find(item => item.id === patterns[3])) === JSON.stringify(original.project.patterns.find(item => item.id === patterns[3])));
      trimGhost = await dragHandle(lastBass.id, 'end', tracks[3], 28 + bass.duration, 33);
      bass = (await clips()).find(clip => clip.id === lastBass.id);
      check(`${label}: dragging the boundary out restores the whole Pattern and stops at its end`, bass.duration === 4 && /whole Pattern/.test(trimGhost) && (await inspect()).project.beats === 32,
        JSON.stringify({trimGhost, bass}));
      trimGhost = await dragHandle(lastBass.id, 'start', tracks[3], 28, 29);
      bass = (await clips()).find(clip => clip.id === lastBass.id);
      check(`${label}: the left trim moves the start and the source start together and keeps the end`, bass.start === 29 && bass.source_start === 1 && bass.duration === 3, JSON.stringify({trimGhost, bass}));
      await page.locator(block(lastBass.id)).focus();
      undo = await journal();
      await press('Control+Shift+ArrowLeft');
      bass = (await clips()).find(clip => clip.id === lastBass.id);
      check(`${label}: Ctrl+Shift+← moves the start one Snap step earlier`, bass.start === 28 && bass.source_start === 0 && (await journal()) === undo + 1, JSON.stringify(bass));
      await page.locator(block(lastBass.id)).focus();
      await press('Control+ArrowLeft');
      bass = (await clips()).find(clip => clip.id === lastBass.id);
      check(`${label}: Ctrl+← moves the end one Snap step earlier`, bass.duration === 3, JSON.stringify(bass));
      await page.locator(block(lastBass.id)).focus();
      await press('Control+ArrowLeft');
      bass = (await clips()).find(clip => clip.id === lastBass.id);
      check(`${label}: Ctrl+← steps past the held note to its start instead of cutting it`, bass.duration === 1, JSON.stringify(bass));
      await page.click(block(lastBass.id), {button: 'right'});
      await page.waitForSelector('.clip-menu [role=menuitem]', {timeout: 5000});
      before = await revision();
      await page.click('.clip-menu [data-menu-command=clip_full_length]');
      await waitRevision(before);
      bass = (await clips()).find(clip => clip.id === lastBass.id);
      check(`${label}: Restore the whole Pattern from the menu`, bass.duration === 4 && bass.start === 28, JSON.stringify(bass));

      // ---- Keys on the last bass: one repetition more past the end, then one fewer.
      await page.locator(block(lastBass.id)).focus();
      mark = requests.length;
      await press('Alt+Shift+ArrowRight');
      let after = await clips();
      check(`${label}: Alt+Shift+→ repeats the Clip once more and grows the song in one revision`, writesSince(mark, SCORE).join() === 'composition_apply'
        && after.some(clip => clip.track === tracks[3] && clip.start === 32) && (await inspect()).project.beats === 36, JSON.stringify(writesSince(mark)));
      await page.locator(block(lastBass.id)).focus();
      mark = requests.length;
      await press('Alt+Shift+ArrowLeft');
      after = await clips();
      check(`${label}: Alt+Shift+← removes the last repetition`, writesSince(mark, SCORE).join() === 'clip_remove' && !after.some(clip => clip.track === tracks[3] && clip.start === 32));

      // ---- A shorter last repetition: the bass repeated by six beats keeps one whole bar and the note before the held one.
      await click(lastBass.id, ['Alt']);
      const partialGhost = await dragHandle(lastBass.id, 'repeat', tracks[3], 32, 34.4);
      after = await clips();
      const tail = after.find(clip => clip.track === tracks[3] && clip.start === 32);
      check(`${label}: a repeat to the middle of the held note places a shorter window of the same Pattern revision`,
        /Repeat: 1 time \+ part of one/.test(partialGhost) && tail && tail.duration === 1 && tail.source_start === 0 && tail.pattern === patterns[3] && tail.pattern_revision === 1,
        JSON.stringify({partialGhost, tail}));

      // ---- A repeat onto existing material: layered whole, or refused without a write.
      const kickOne = after.find(clip => clip.track === tracks[0] && clip.start === 0);
      await click(kickOne.id, ['Alt']);
      await page.locator(block(kickOne.id)).focus();
      const count = after.length, rev = await revision();
      await page.keyboard.press('Alt+Shift+ArrowRight');
      await settle(1500);
      const layered = await clips();
      check(`${label}: a repeat onto the next kick either layers a whole copy or is refused and writes nothing`,
        (layered.length === count + 1 && (await revision()) === rev + 1) || (layered.length === count && (await revision()) === rev && /refus|Overlapping|overlap/i.test(await notice())),
        JSON.stringify({before: count, now: layered.length, notice: await notice()}));
      if (layered.length === count + 1) { await page.locator('#arrangement-scroll').focus(); await press('Control+z'); }

      // ---- Tools switch while the song plays; a Beat Maker draft stays.
      await page.waitForFunction(() => globalThis.miaSongProbe?.report().state === 'ready', null, {timeout: 120000});
      await page.click('#tool-row [data-tool-tab=beats]');
      await page.waitForSelector('#creative-dock [data-beat=add-ring]', {timeout: 20000});
      await page.click('#creative-dock [data-beat=add-ring]');
      await settle(300);
      const draft = await page.evaluate(() => JSON.stringify(globalThis.miaDockProbe.beats.rhythm()));
      await page.click('#song-play');
      await page.waitForFunction(() => globalThis.miaSongProbe.report().playing, null, {timeout: 20000});
      const started = await page.evaluate(() => globalThis.miaSongProbe.report().origin);
      mark = requests.length;
      let steady = true;
      for (const key of ['Alt+K', 'Alt+V', 'Alt+B']) {
        await page.locator('#arrangement-scroll').focus();
        await page.keyboard.press(key);
        await settle(700);
        const report = await page.evaluate(() => globalThis.miaSongProbe.report());
        steady = steady && report.playing && report.origin === started;
      }
      const kept = await page.evaluate(() => JSON.stringify(globalThis.miaDockProbe.beats.rhythm()));
      check(`${label}: LYNXtone, Voice and the Beat Maker switch while the song plays, and the Beat Maker draft stays`, steady && kept === draft && JSON.parse(draft).rings.length >= 2
        && !writesSince(mark, SCORE).length, JSON.stringify({steady, same: kept === draft}));
      await page.click('#song-stop');

      // ---- Reopen: timing, instruments and sources intact.
      const expected = await inspect();
      await page.reload();
      await page.waitForSelector('#arrangement-scroll .music-block', {timeout: 20000});
      const reopened = await inspect();
      check(`${label}: after reopening, every Clip keeps its start, window, Track and Pattern revision at 96 BPM`,
        JSON.stringify(reopened.project.clips) === JSON.stringify(expected.project.clips) && reopened.project.tempo === 96 && reopened.project.beats === expected.project.beats
          && JSON.stringify(reopened.project.tracks.map(track => [track.id, track.instrument])) === assignments
          && JSON.stringify(reopened.project.patterns.filter(item => patterns.includes(item.id))) === JSON.stringify(original.project.patterns),
        reopened.project.clips.length);
      check(`${label}: no page errors`, !errors.length, errors.join(' | '));
    }
  } catch (error) {
    console.log(JSON.stringify({ok: false, error: error.message, results}, null, 2));
    await browser.close();
    process.exit(1);
  }
  console.log(JSON.stringify({ok: true, checks: results.length, results: results.map(item => item.name)}, null, 2));
  await browser.close();
}

main();
