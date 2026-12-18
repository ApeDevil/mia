// SPDX-License-Identifier: GPL-3.0-or-later
// Selecting and grouping Clips across Tracks (issue 212, program 207) on a synthetic one-bar, four-part song at 96 BPM in
// 4/4: Ctrl-click adds and removes, Shift-click selects a range across Tracks, a rectangle drawn from empty space selects
// what it touches without touching the ruler's time selection, Ctrl+A selects everything in the Timeline, Group
// (Ctrl+G) and Ungroup (Ctrl+Shift+G) write only the presentation file, a grouped Clip selects its group, a group drag
// moves every member by one distance on its own Track in one revision that one Undo takes back, Shift+Right nudges the
// group, the group survives a reload, Alt-click picks one member that then moves and opens alone, and Delete refuses
// a multi-selection. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark node verify-clip-selection.cjs
// MIA_SIZES (default 1366x768,1920x1080), MIA_CHROME (87). MIA_SCREENSHOTS names a directory outside the repository.
// It creates one project per size titled "Select <size> <time>" and writes nothing else.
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
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|404|409)/.test(message.text())) errors.push(message.text()); });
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
  const inspect = () => call('composition_inspect', {project_id: project});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  const settle = (ms = 300) => page.waitForTimeout(ms);
  const writesSince = (from, pattern = WRITES) => requests.slice(from).filter(operation => pattern.test(operation));
  const shot = async name => { if (screenshots) await page.screenshot({path: path.join(screenshots, `select-${label}-${theme}-${name}.png`)}); };
  const block = id => `#arrangement-scroll .music-block[data-command="clip"][data-value="${id}"]`;
  const lane = id => `#arrangement-scroll .track-lane[data-track="${id}"]`;
  const waitRevision = async before => page.waitForFunction(r => { const t = document.querySelector('.context-revision')?.textContent || ''; return t && t !== `Creative r${r}`; }, before, {timeout: 20000})
    .catch(async error => { throw new Error(`${error.message.split('\n')[0]} notice: ${await page.textContent('#notice')}`); });
  const selected = () => page.evaluate(() => [...document.querySelectorAll('#arrangement-scroll .music-block[data-command]')]
    .filter(node => node.dataset.selected === 'true' || (node.getAttribute('aria-pressed') === 'true' && !document.querySelector('#arrangement-scroll .music-block[data-selected=true]')))
    .map(node => node.dataset.value).sort());
  const heading = () => page.evaluate(() => document.querySelector('#inspector h2')?.textContent || '');
  const grouped = () => page.evaluate(() => [...document.querySelectorAll('#arrangement-scroll .music-block[data-group]')].map(node => node.dataset.group));
  const click = async (id, modifiers = []) => { await page.click(block(id), {modifiers}); await settle(); };
  const starts = async () => Object.fromEntries((await inspect()).project.clips.map(clip => [clip.id, [clip.track, clip.start]]));
  const beatX = async (track, beat) => {
    const box = await page.locator(lane(track)).boundingBox();
    const beats = Number(await page.getAttribute('#arrangement-ruler', 'data-beats'));
    return box.x + box.width * beat / beats;
  };
  const drag = async (selector, dx, {hold = null, at = .5} = {}) => {
    const box = await page.locator(selector).boundingBox();
    const x = box.x + box.width * at, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + Math.sign(dx || 1) * 8, y, {steps: 2});
    await page.mouse.move(x + dx, y, {steps: 10});
    const seen = hold ? await hold() : null;
    await page.mouse.up();
    return seen;
  };
  const during = () => page.evaluate(() => {
    const ghost = document.querySelector('.musical-ghost');
    return {ghost: ghost && !ghost.hidden ? ghost.textContent : null, together: document.querySelectorAll('.music-block.moving-together').length,
      marquee: document.body.classList.contains('marquee-selecting'), hits: document.querySelectorAll('.music-block.marquee-hit').length,
      border: ghost ? getComputedStyle(ghost).borderStyle : null};
  });

  try {
    for (const [width, height] of sizes) {
      label = `${width}x${height}`;
      await page.setViewportSize({width, height: height - chrome});
      await page.goto(appURL);
      await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
      await page.evaluate(() => { for (const key of ['creative-dock', 'detail-open', 'studio-layout']) localStorage.removeItem(`mia:${key}`);
        localStorage.setItem('mia:detail-open', 'false'); localStorage.setItem('mia:snap', JSON.stringify('bar')); });
      const stamp = new Date().toISOString().slice(11, 19);
      project = (await call('create', {title: `Select ${label} ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;

      // ---- A one-bar song at 96 BPM in 4/4 with four aligned parts, one Clip on each of four Tracks.
      await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
      const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4})).changed.id;
      const tracks = [], clips = [];
      for (const [index, name] of PARTS.entries()) {
        tracks.push((await act('instrument_track_create', {instrument_id: instrument, changes: {name}})).changed.id);
        const events = [0, 1, 2, 3].map(beat => ({kind: 'note', beat, duration: .5, key: 48 + 7 * index + beat, velocity: 100}));
        const pattern = (await act('pattern_create', {name, duration: 4, events})).changed.id;
        clips.push((await act('clip_place', {pattern, track: tracks[index], start: 0})).changed.id);
      }
      const [kick, snare, hat, bass] = clips;
      const placed = await starts();
      check(`${label}: fixture is a one-bar, four-part song at 96 BPM`, (await inspect()).project.beats === 4 && clips.every((id, i) => placed[id][0] === tracks[i] && placed[id][1] === 0), JSON.stringify(placed));

      await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
      await page.waitForSelector(block(kick), {timeout: 20000});
      await page.selectOption('#compose-snap', 'bar');
      await settle(500);
      const opened = requests.length;

      // ---- Ctrl-click adds and removes; Shift-click selects across the Tracks between.
      await click(kick);
      await click(hat, ['ControlOrMeta']);
      check(`${label}: Ctrl-click adds a Clip on another Track`, JSON.stringify(await selected()) === JSON.stringify([kick, hat].sort()), await selected());
      check(`${label}: the inspector names the selection`, /2 Clips/.test(await heading()), await heading());
      await click(hat, ['ControlOrMeta']);
      check(`${label}: Ctrl-click on a selected Clip takes it out`, JSON.stringify(await selected()) === JSON.stringify([kick]), await selected());
      await click(bass, ['Shift']);
      check(`${label}: Shift-click selects every Clip on the Tracks from the first to this one`, (await selected()).length === 4, await selected());
      await page.locator(block(kick)).focus();
      await page.keyboard.press('Escape');
      await settle();
      check(`${label}: Esc clears the selection`, !(await page.$$('#arrangement-scroll .music-block[data-selected=true], #arrangement-scroll .music-block[aria-pressed=true]')).length);

      // ---- A rectangle from empty space selects Clips, not time.
      const rangeBefore = await page.evaluate(() => Boolean(document.querySelector('.song-range-tint, .song-range-edge')));
      const top = await page.locator(`${lane(tracks[0])} ~ .lane-beyond`).boundingBox();
      const bottom = await page.locator(`${lane(tracks[3])} ~ .lane-beyond`).boundingBox();
      const sx = top.x + top.width * .4, sy = top.y + 4, ex = (await beatX(tracks[3], 2)), ey = bottom.y + bottom.height - 4;
      await page.mouse.move(sx, sy);
      await page.mouse.down();
      await page.mouse.move(sx - 10, sy + 6, {steps: 2});
      await page.mouse.move(ex, ey, {steps: 10});
      const marquee = await during();
      await page.mouse.up();
      await settle();
      check(`${label}: a rectangle from empty space shows what it selects`, marquee.marquee && marquee.hits === 4 && marquee.ghost === 'Select 4 Clips' && marquee.border === 'solid', JSON.stringify(marquee));
      check(`${label}: releasing it selects the four Clips and writes nothing`, (await selected()).length === 4 && !writesSince(opened).length, JSON.stringify({sel: await selected(), writes: writesSince(opened)}));
      check(`${label}: the rectangle leaves the ruler's time selection alone`, rangeBefore === await page.evaluate(() => Boolean(document.querySelector('.song-range-tint, .song-range-edge'))));
      check(`${label}: no create menu opened after the rectangle`, !(await page.$('.create-menu')));
      await shot('marquee');

      // ---- Group (Ctrl+G) writes only the presentation file.
      let detail = await inspect();
      let before = detail.project.revision, mark = requests.length;
      await page.locator(block(kick)).focus();
      await page.keyboard.press('Control+g');
      await page.waitForFunction(() => document.querySelectorAll('#arrangement-scroll .music-block[data-group]').length === 4, null, {timeout: 5000});
      const groups = await grouped();
      check(`${label}: Ctrl+G groups the four Clips in the presentation file only`, new Set(groups).size === 1 && writesSince(mark).join() === 'presentation_edit'
        && (await inspect()).project.revision === before, JSON.stringify({groups, writes: writesSince(mark)}));
      const presentation = await call('presentation_inspect', {project_id: project});
      check(`${label}: the stored group names the four Clips`, Object.values(presentation.groups)[0]?.members.sort().join() === clips.map(id => `clip:${id}`).sort().join(), JSON.stringify(presentation.groups));
      await page.keyboard.press('Escape');
      await settle();
      await click(snare);
      check(`${label}: a click on one grouped Clip selects its group`, (await selected()).length === 4 && /Group/.test(await page.textContent('#inspector').catch(() => '')), await selected());

      // ---- Drag the group two bars later: one revision, Tracks and offsets kept, the song grows.
      before = (await inspect()).project.revision;
      mark = requests.length;
      const seen = await drag(block(snare), (await beatX(tracks[1], 8)) - (await beatX(tracks[1], 0)), {hold: during});
      await waitRevision(before);
      detail = await inspect();
      let now = await starts();
      check(`${label}: the ghost names the group, the bar and the new song end`, seen.ghost === 'Move 4 Clips · bar 3.1 · song end bar 2.1 → 4.1' && seen.together >= 3, JSON.stringify(seen));
      check(`${label}: the group moves together in one composition_apply`, writesSince(mark, SCORE).join() === 'composition_apply' && detail.project.revision === before + 1
        && clips.every((id, i) => now[id][0] === tracks[i] && now[id][1] === 8) && detail.project.beats === 12, JSON.stringify({writes: writesSince(mark), now, beats: detail.project.beats}));
      check(`${label}: the group stays selected after the move`, (await selected()).length === 4, await selected());
      await shot('group-moved');

      // ---- One Undo takes it back; Redo restores it.
      before = detail.project.revision;
      await page.locator(block(kick)).focus();
      await page.keyboard.press('Control+z');
      await waitRevision(before);
      now = await starts();
      check(`${label}: one Undo restores every member and the song end`, clips.every(id => now[id][1] === 0) && (await inspect()).project.beats === 4, JSON.stringify(now));
      before = (await inspect()).project.revision;
      await page.locator('#arrangement-scroll').focus();
      await page.keyboard.press('Control+Shift+z');
      await waitRevision(before);
      now = await starts();
      check(`${label}: Redo moves them all again`, clips.every(id => now[id][1] === 8), JSON.stringify(now));

      // ---- Shift+Right nudges the whole group.
      await click(hat);
      await page.locator(block(hat)).focus();
      before = (await inspect()).project.revision;
      mark = requests.length;
      await page.keyboard.press('Shift+ArrowLeft');
      await waitRevision(before);
      now = await starts();
      check(`${label}: Shift+Left nudges every member one bar in one edit`, writesSince(mark, SCORE).join() === 'composition_apply' && clips.every(id => now[id][1] === 4), JSON.stringify({now, writes: writesSince(mark)}));

      // ---- The group survives a reload.
      await page.reload();
      await page.waitForSelector(block(kick), {timeout: 20000});
      await settle(500);
      check(`${label}: after reopening, the four Clips are still one group`, (await grouped()).length === 4 && new Set(await grouped()).size === 1);
      await click(bass);
      check(`${label}: after reopening, a click selects the group`, (await selected()).length === 4, await selected());

      // ---- Alt-click picks one member: it moves and opens alone.
      await click(bass, ['Alt']);
      check(`${label}: Alt-click selects one Clip of the group alone`, JSON.stringify(await selected()) === JSON.stringify([bass]), await selected());
      before = (await inspect()).project.revision;
      mark = requests.length;
      await drag(block(bass), (await beatX(tracks[3], 8)) - (await beatX(tracks[3], 4)));
      await waitRevision(before);
      now = await starts();
      check(`${label}: the picked Clip moves alone`, writesSince(mark, SCORE).join() === 'clip_move' && now[bass][1] === 8 && [kick, snare, hat].every(id => now[id][1] === 4), JSON.stringify(now));
      await page.dblclick(block(bass));
      await page.waitForFunction(() => { const d = document.getElementById('detail-dock'); return d && !d.hidden && d.getClientRects().length; }, null, {timeout: 5000});
      const notes = await page.evaluate(() => [...document.querySelectorAll('#detail-content .piano-event')].map(node => node.getAttribute('title')?.split(' ·')[0]).sort());
      check(`${label}: double-click edits that one part in place`, notes.join() === 'A4,A♯4,B4,C5', notes.join());
      await page.keyboard.press('Escape');
      await settle();

      // ---- Delete refuses a multi-selection; Ungroup frees every member.
      await click(kick);
      mark = requests.length;
      await page.locator(block(kick)).focus();
      await page.keyboard.press('Delete');
      await settle();
      check(`${label}: Delete on several selected Clips removes nothing`, !writesSince(mark).length && (await inspect()).project.clips.length === 4);
      mark = requests.length;
      await page.keyboard.press('Control+Shift+g');
      await page.waitForFunction(() => !document.querySelector('#arrangement-scroll .music-block[data-group]'), null, {timeout: 5000});
      check(`${label}: Ctrl+Shift+G ungroups in the presentation file only`, writesSince(mark).join() === 'presentation_edit');
      await page.keyboard.press('Escape');
      await click(snare);
      check(`${label}: after Ungroup a click selects one Clip`, JSON.stringify(await selected()) === JSON.stringify([snare]), await selected());

      // ---- Ctrl+A in the Timeline selects everything.
      await page.locator(block(snare)).focus();
      await page.keyboard.press('Control+a');
      await settle();
      check(`${label}: Ctrl+A selects every Clip in the Timeline`, (await selected()).length === 4, await selected());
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
