// SPDX-License-Identifier: GPL-3.0-or-later
// Copying, pasting and varying placements (issue 213, program 207) on a synthetic one-bar, four-part song at 96 BPM in
// 4/4: Ctrl+A, Ctrl+G and Ctrl+D place a grouped, linked copy right after the bar; Ctrl+C writes nothing and Ctrl+V
// pastes at the insertion point, growing the song in one revision; Shift-drag copies the group; Cut and Paste re-create
// it; the context menu opens by right-click and Shift+F10 and closes with Esc; Make independent varies only the last
// repetition and its edit stays isolated; Update all linked moves every linked Clip to the newest revision; Delete
// removes a selection in one Undo; Undo and Redo; Ctrl+C in a text field and keys in Docs mode stay theirs; a paste
// into another song is refused without writing; the timing survives a reload. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark node verify-clip-clipboard.cjs
// MIA_SIZES (default 1366x768,1920x1080), MIA_CHROME (87). MIA_SCREENSHOTS names a directory outside the repository.
// It creates two projects per size titled "Copy <size> <time>" and "Other <size> <time>" and writes nothing else.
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
  const shot = async name => { if (screenshots) await page.screenshot({path: path.join(screenshots, `clipboard-${label}-${theme}-${name}.png`)}); };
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

  try {
    for (const [width, height] of sizes) {
      label = `${width}x${height}`;
      await page.setViewportSize({width, height: height - chrome});
      await page.goto(appURL);
      await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
      await page.evaluate(() => { for (const key of ['creative-dock', 'detail-open', 'studio-layout', 'song-places']) localStorage.removeItem(`mia:${key}`);
        localStorage.setItem('mia:detail-open', 'false'); localStorage.setItem('mia:snap', JSON.stringify('bar')); });
      const stamp = new Date().toISOString().slice(11, 19);
      project = (await call('create', {title: `Copy ${label} ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;

      // ---- A one-bar song at 96 BPM in 4/4 with four aligned parts, one Clip on each of four Tracks.
      await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
      const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4})).changed.id;
      const tracks = [], first = [], patterns = [];
      for (const [index, name] of PARTS.entries()) {
        tracks.push((await act('instrument_track_create', {instrument_id: instrument, changes: {name}})).changed.id);
        const events = [0, 1, 2, 3].map(beat => ({kind: 'note', beat, duration: .5, key: 48 + 7 * index + beat, velocity: 100}));
        patterns.push((await act('pattern_create', {name, duration: 4, events})).changed.id);
        first.push((await act('clip_place', {pattern: patterns[index], track: tracks[index], start: 0})).changed.id);
      }
      const original = await inspect();
      check(`${label}: fixture is a one-bar, four-part song at 96 BPM`, original.project.beats === 4 && original.project.tempo === 96 && first.length === 4);
      const assignments = JSON.stringify(original.project.tracks.map(track => [track.id, track.instrument]));

      await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
      await page.waitForSelector(block(first[0]), {timeout: 20000});
      await page.selectOption('#compose-snap', 'bar');
      await settle(500);

      // ---- Select all four, group them, copy: copying writes nothing.
      await page.locator(block(first[0])).focus();
      await page.keyboard.press('Control+a');
      await settle();
      await page.keyboard.press('Control+g');
      await page.waitForFunction(() => document.querySelectorAll('#arrangement-scroll .music-block[data-group]').length === 4, null, {timeout: 5000});
      let mark = requests.length;
      await page.keyboard.press('Control+c');
      await settle();
      check(`${label}: Ctrl+C copies the selection and writes nothing`, /Copied 4 Clips/.test(await notice()) && !writesSince(mark).length, await notice());
      check(`${label}: the inspector offers Cut, Copy, Paste, Duplicate and Delete`, await page.evaluate(() =>
        ['clipboard_cut', 'clipboard_copy', 'clipboard_paste', 'selection_duplicate', 'selection_remove'].every(command => document.querySelector(`#inspector [data-command=${command}]:not([disabled])`))));

      // ---- Ctrl+D: a copy right after the bar, each part on its own Track, linked and grouped, in one revision.
      mark = requests.length;
      await press('Control+d');
      let copies = await at(4);
      check(`${label}: Ctrl+D duplicates the four parts at bar 2 in one composition_apply and grows the song`,
        writesSince(mark, SCORE).join() === 'composition_apply' && copies.length === 4 && (await inspect()).project.beats === 8
          && tracks.every(track => copies.some(clip => clip.track === track)), JSON.stringify({writes: writesSince(mark), copies, notice: await notice()}));
      check(`${label}: the copies are linked to the same Pattern revisions`, copies.every(clip => patterns.includes(clip.pattern) && clip.pattern_revision === 1));
      const presentation = await call('presentation_inspect', {project_id: project});
      check(`${label}: the copies form a group of their own, selected`, Object.keys(presentation.groups).length === 2 && (await selected()).length === 4
        && (await selected()).every(id => copies.some(clip => clip.id === id)), JSON.stringify({groups: presentation.groups, selected: await selected()}));

      // ---- Paste at the insertion point (bar 3): the song grows in the same revision.
      await markAt(8);
      await page.locator(block(copies[0].id)).focus();
      mark = requests.length;
      await press('Control+v');
      const third = await at(8);
      check(`${label}: Ctrl+V pastes the copied bar at the insertion point in one revision`,
        writesSince(mark, SCORE).join() === 'composition_apply' && third.length === 4 && (await inspect()).project.beats === 12
          && tracks.every(track => third.some(clip => clip.track === track)), JSON.stringify({writes: writesSince(mark), third, notice: await notice()}));
      await shot('pasted');

      // ---- Shift-drag the pasted group: a copy at bar 4, originals stay.
      const dragged = third.find(clip => clip.track === tracks[1]);
      await click(dragged.id);
      const box = await page.locator(block(dragged.id)).boundingBox();
      const dx = (await beatX(tracks[1], 12)) - (await beatX(tracks[1], 8));
      mark = requests.length;
      let before = await revision();
      await page.keyboard.down('Shift');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 8, box.y + box.height / 2, {steps: 2});
      await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, {steps: 10});
      const ghost = await page.evaluate(() => document.querySelector('.musical-ghost')?.textContent || '');
      await page.mouse.up();
      await page.keyboard.up('Shift');
      await waitRevision(before);
      const fourth = await at(12);
      check(`${label}: the ghost says it copies the group`, /^Copy 4 Clips · bar 4\.1/.test(ghost), ghost);
      check(`${label}: Shift-drag copies the group a bar later and keeps the originals`,
        writesSince(mark, SCORE).join() === 'composition_apply' && fourth.length === 4 && (await at(8)).length === 4 && (await inspect()).project.beats === 16,
        JSON.stringify({writes: writesSince(mark), fourth: fourth.length}));

      // ---- Cut the last bar and paste it back: one removal, one re-creation.
      await click(fourth[0].id);
      await page.locator(block(fourth[0].id)).focus();
      mark = requests.length;
      await press('Control+x');
      check(`${label}: Ctrl+X removes the selection in one revision`, writesSince(mark, SCORE).join() === 'composition_apply' && !(await at(12)).length && (await clips()).length === 12,
        JSON.stringify(writesSince(mark)));
      await markAt(12);
      await page.locator('#arrangement-scroll').focus();
      mark = requests.length;
      await press('Control+v');
      const back = await at(12);
      check(`${label}: Ctrl+V after Cut re-creates the four parts on their Tracks`, writesSince(mark, SCORE).join() === 'composition_apply' && back.length === 4
        && tracks.every((track, index) => back.some(clip => clip.track === track && clip.pattern === patterns[index] && clip.pattern_revision === 1)), JSON.stringify(back));

      // ---- Every part now repeats at bars 1 to 4.
      const placed = await clips();
      check(`${label}: four repetitions at bars 1, 2, 3 and 4 for every part`, tracks.every(track => [0, 4, 8, 12].every(start => placed.some(clip => clip.track === track && clip.start === start))),
        JSON.stringify(placed.map(clip => [clip.track.slice(0, 4), clip.start])));

      // ---- The context menu by keys: Shift+F10 opens it, arrows move, Esc closes and returns the focus.
      const lastKick = back.find(clip => clip.track === tracks[0]);
      await click(lastKick.id, ['Alt']);
      await page.locator(block(lastKick.id)).focus();
      mark = requests.length;
      await page.keyboard.press('Shift+F10');
      await page.waitForSelector('.clip-menu [role=menuitem]', {timeout: 5000});
      const items = await menuItems();
      await shot('menu');
      check(`${label}: Shift+F10 opens the Clip's actions with their keys`, ['Cut', 'Copy', 'Paste at the insertion point', 'Duplicate', 'Delete', 'Make independent'].every(name => items.some(item => item.startsWith(name)))
        && items.some(item => /Ctrl\+C/.test(item)), items.join(' | '));
      const focusedFirst = await page.evaluate(() => document.activeElement?.closest('.clip-menu') ? document.activeElement.textContent.trim() : '');
      await page.keyboard.press('ArrowDown');
      const focusedNext = await page.evaluate(() => document.activeElement?.textContent.trim());
      await page.keyboard.press('Escape');
      await settle();
      check(`${label}: arrows move through the menu and Esc closes it onto the Clip without writing`, focusedFirst && focusedNext !== focusedFirst && !(await page.$('.clip-menu'))
        && await page.evaluate(id => document.activeElement?.dataset.value === id, lastKick.id) && !writesSince(mark).length, JSON.stringify({focusedFirst, focusedNext}));

      // ---- Right-click → Make independent varies only the last repetition.
      await page.click(block(lastKick.id), {button: 'right'});
      await page.waitForSelector('.clip-menu [role=menuitem]', {timeout: 5000});
      mark = requests.length;
      before = await revision();
      await page.click('.clip-menu [data-menu-command=selection_independent]');
      await waitRevision(before);
      let now = await clips();
      const varied = now.find(clip => clip.id === lastKick.id);
      check(`${label}: Make independent gives only the last kick its own Pattern`, writesSince(mark, SCORE).join() === 'clip_unique' && varied.pattern !== patterns[0]
        && now.filter(clip => clip.track === tracks[0] && clip.id !== lastKick.id).every(clip => clip.pattern === patterns[0]), JSON.stringify(writesSince(mark)));
      await act('event_add', {pattern_id: varied.pattern, pattern_revision: varied.pattern_revision, event: {kind: 'note', beat: 3.5, duration: .25, key: 72, velocity: 90}});
      const kickRevisions = (await inspect()).project.patterns.filter(item => item.id === patterns[0]);
      check(`${label}: editing the variation leaves the shared kick Pattern untouched`, kickRevisions.length === 1 && kickRevisions[0].events.length === 4, JSON.stringify(kickRevisions.map(item => item.revision)));

      // ---- Update all linked: a new revision of the snare is taken by every linked snare at once.
      const newer = (await act('event_add', {pattern_id: patterns[1], pattern_revision: 1, event: {kind: 'note', beat: 3.5, duration: .25, key: 60, velocity: 90}})).changed.revision;
      await page.reload();
      await page.waitForSelector('#arrangement-scroll .music-block', {timeout: 20000});
      await settle(500);
      const snare = (await clips()).find(clip => clip.track === tracks[1] && clip.start === 0);
      await click(snare.id, ['Alt']);
      const linkedText = await page.evaluate(() => [...document.querySelectorAll('#inspector .facts div')].find(row => row.querySelector('dt')?.textContent === 'Linked')?.querySelector('dd')?.textContent || '');
      check(`${label}: the Clip inspector says how many Clips share its Pattern`, /With 3 other Clips of this Pattern · 4 not on r/.test(linkedText), linkedText);
      mark = requests.length;
      before = await revision();
      await page.click('#inspector [data-command=clip_update_all]');
      await waitRevision(before);
      now = await clips();
      check(`${label}: Update all linked moves every linked snare to the newest revision in one clip_update_many`,
        writesSince(mark, SCORE).join() === 'clip_update_many' && now.filter(clip => clip.pattern === patterns[1]).every(clip => clip.pattern_revision === newer)
          && now.filter(clip => clip.pattern === patterns[2]).every(clip => clip.pattern_revision === 1), JSON.stringify(writesSince(mark)));

      // ---- Delete removes the selected group in one Undo; Undo and Redo.
      const second = (await clips()).filter(clip => clip.start === 4);
      await click(second[0].id);
      await page.locator(block(second[0].id)).focus();
      mark = requests.length;
      await press('Delete');
      check(`${label}: Delete removes the whole selected group in one revision`, writesSince(mark, SCORE).join() === 'composition_apply' && !(await at(4)).length, JSON.stringify(writesSince(mark)));
      await page.locator('#arrangement-scroll').focus();
      await press('Control+z');
      check(`${label}: one Undo restores the four parts`, (await at(4)).length === 4);
      await press('Control+Shift+z');
      check(`${label}: Redo removes them again`, !(await at(4)).length);
      await press('Control+z');

      // ---- Text fields and Docs mode keep their keys.
      await click(snare.id, ['Alt']);
      mark = requests.length;
      const field = page.locator('#inspector [data-compose-form=clip_move] [name=start]');
      await field.focus();
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+c');
      await page.keyboard.press('Control+v');
      await settle();
      check(`${label}: Ctrl+C and Ctrl+V in a text field stay with the field`, !/Copied/.test(await notice()) && !writesSince(mark).length, await notice());
      await page.locator(block(snare.id)).focus();
      await page.click('#docs-toggle');
      await settle();
      await page.locator(block(snare.id)).focus();
      mark = requests.length;
      await page.keyboard.press('Control+v');
      await page.keyboard.press('Delete');
      await settle();
      check(`${label}: in Docs mode Ctrl+V and Delete change nothing`, !writesSince(mark).length);
      await page.keyboard.press('Escape');
      await settle();
      if (await page.evaluate(() => document.getElementById('docs-toggle')?.getAttribute('aria-pressed') === 'true')) await page.click('#docs-toggle');
      await settle();

      // ---- Reopen: timing, instruments and sources intact.
      await page.reload();
      await page.waitForSelector('#arrangement-scroll .music-block', {timeout: 20000});
      const reopened = await inspect();
      check(`${label}: after reopening, 16 Clips at bars 1–4 on their Tracks, instruments unchanged`,
        reopened.project.clips.length === 16 && tracks.every(track => [0, 4, 8, 12].every(start => reopened.project.clips.some(clip => clip.track === track && clip.start === start)))
          && JSON.stringify(reopened.project.tracks.map(track => [track.id, track.instrument])) === assignments && reopened.project.tempo === 96,
        JSON.stringify(reopened.project.clips.map(clip => clip.start)));

      // ---- A paste into another song is refused before any request.
      await click(snare.id, ['Alt']);
      await page.locator(block(snare.id)).focus();
      await page.keyboard.press('Control+c');
      const other = (await call('create', {title: `Other ${label} ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;
      const otherTrack = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Kick'}}, other).catch(() => null));
      await page.goto(`${appURL}#studio?view=Arrangement&project=${other}`);
      await page.waitForSelector('#arrangement-scroll', {timeout: 20000});
      await settle(500);
      await page.locator('#arrangement-scroll').focus();
      mark = requests.length;
      await page.keyboard.press('Control+v');
      await settle();
      check(`${label}: a paste into another song is refused and writes nothing`, /another song/.test(await notice()) && !writesSince(mark).length, JSON.stringify({notice: await notice(), otherTrack: Boolean(otherTrack)}));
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
