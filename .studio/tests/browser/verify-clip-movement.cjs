// SPDX-License-Identifier: GPL-3.0-or-later
// Moving Clips along their Track and growing the Timeline (issue 211, program 207) on a synthetic one-bar song at 96 BPM:
// empty bars after the song end that change nothing, a Clip body dragged left and right locked to its Track with a ghost
// that names the bar and the new song end, snapping and Snap off (Alt), Esc and a drop outside that write nothing, a
// move past the end that grows the song in one revision that one Undo takes back, Shift+Left/Right nudges on the Snap
// grid, edge auto-scroll while zoomed, click selection and double-click editing kept, a move onto another Clip that
// overwrites nothing, and an Audio Clip moved past the end. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark node verify-clip-movement.cjs
// MIA_SIZES (default 1366x768,1920x1080), MIA_CHROME (87). MIA_SCREENSHOTS names a directory outside the repository.
// It creates one project per size titled "Move <size> <time>" and writes nothing else.
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const theme = process.env.MIA_THEME || 'dark';
const chrome = Number(process.env.MIA_CHROME || 87);
const sizes = (process.env.MIA_SIZES || '1366x768,1920x1080').split(',').map(size => size.split('x').map(Number));
const screenshots = process.env.MIA_SCREENSHOTS;
const WRITES = /^(composition_apply|composition_undo|composition_redo|clip_|audio_clip_|section_|vocal_)/;
const RIGHTS = {creator: 'Mia engineering fixture', source: 'Generated harmonic tone', acquired: '2026-01-01', method: 'original',
  evidence: 'Analytic fixture in test source', license: 'CC0-1.0', recording_rights: 'Original procedural signal',
  composition_rights: 'Original procedural signal', use: true, modify: true, commercial: true, redistribute: true};
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .002, decay: .05, sustain: .8, release: .02}), node('vca', 'vca'), node('out', 'amplitude', {level: .5})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};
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
  const writesSince = from => requests.slice(from).filter(operation => WRITES.test(operation));
  const shot = async name => { if (screenshots) await page.screenshot({path: path.join(screenshots, `move-${label}-${theme}-${name}.png`)}); };
  const block = (command, id) => `#arrangement-scroll .music-block[data-command="${command}"][data-value="${id}"]`;
  const lane = id => `#arrangement-scroll .track-lane[data-track="${id}"]`;
  const waitRevision = async before => page.waitForFunction(r => { const t = document.querySelector('.context-revision')?.textContent || ''; return t && t !== `Creative r${r}`; }, before, {timeout: 20000})
    .catch(async error => { throw new Error(`${error.message.split('\n')[0]} notice: ${await page.textContent('#notice')}`); });
  const importTone = name => page.evaluate(async ([project, name, rights]) => {
    const rate = 48000, frames = Math.round(1.25 * rate);
    const data = new DataView(new ArrayBuffer(44 + frames * 2));
    const text = (o, s) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
    text(0, 'RIFF'); data.setUint32(4, 36 + frames * 2, true); text(8, 'WAVEfmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true);
    data.setUint16(22, 1, true); data.setUint32(24, rate, true); data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
    text(36, 'data'); data.setUint32(40, frames * 2, true);
    for (let i = 0; i < frames; i++) { const t = i / rate; data.setInt16(44 + i * 2, Math.round(0.4 * 32767 * Math.exp(-3 * t) * Math.sin(2 * Math.PI * 330 * t)), true); }
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch(`/api/audio-import?project=${encodeURIComponent(project)}`, {method: 'POST', body: data.buffer,
      headers: {'Content-Type': 'application/octet-stream', 'X-Mia-Token': token, 'X-Mia-Audio-Metadata': encodeURIComponent(JSON.stringify({filename: `${name}.wav`, rights, name}))}});
    const body = await response.json();
    if (!response.ok) throw new Error(`import: ${body.error}`);
    return body.result;
  }, [project, name, RIGHTS]);
  const timeline = () => page.evaluate(() => {
    const grid = document.querySelector('#arrangement-scroll .arrangement-grid'), ruler = document.getElementById('arrangement-ruler');
    const beyond = document.querySelector('.ruler-row > .lane-beyond');
    return {end: Number(grid.dataset.timelineEnd), beats: Number(ruler.dataset.beats), rows: document.querySelectorAll('.lane-row > .lane-beyond').length,
      lanes: document.querySelectorAll('.lane-row > .track-lane[data-track]').length,
      labels: [...(beyond?.querySelectorAll('span') || [])].map(n => n.textContent),
      ruler: ruler.getBoundingClientRect().width, after: beyond?.getBoundingClientRect().width || 0};
  });
  // Presses the Clip's body at `at` (a fraction of its width), moves by dx (and dy) pixels and releases; `hold`
  // inspects the page before the release, `cancel` presses Esc instead.
  const drag = async (selector, dx, {dy = 0, at = .5, hold = null, alt = false, cancel = false} = {}) => {
    await page.locator(selector).scrollIntoViewIfNeeded();
    const box = await page.locator(selector).boundingBox();
    const x = box.x + box.width * at, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    if (alt) await page.keyboard.down('Alt');
    await page.mouse.move(x + Math.sign(dx || 1) * 8, y, {steps: 2});
    await page.mouse.move(x + dx, y + dy, {steps: 10});
    const seen = hold ? await hold() : null;
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    if (alt) await page.keyboard.up('Alt');
    return seen;
  };
  const during = () => page.evaluate(() => {
    const ghost = document.querySelector('.musical-ghost');
    const box = ghost && !ghost.hidden ? ghost.getBoundingClientRect() : null;
    return {ghost: box ? ghost.textContent : null, top: box?.top, left: box?.left, dragging: document.body.classList.contains('clip-dragging'),
      moving: document.querySelectorAll('.music-block.moving').length, cursor: getComputedStyle(document.body).cursor};
  });
  const beatX = async (track, beat) => {
    const box = await page.locator(lane(track)).boundingBox();
    const beats = Number(await page.getAttribute('#arrangement-ruler', 'data-beats'));
    return box.x + box.width * beat / beats;
  };

  try {
    for (const [width, height] of sizes) {
      label = `${width}x${height}`;
      await page.setViewportSize({width, height: height - chrome});
      await page.goto(appURL);
      await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
      await page.evaluate(() => { for (const key of ['creative-dock', 'detail-open', 'studio-layout']) localStorage.removeItem(`mia:${key}`);
        localStorage.setItem('mia:detail-open', 'false'); localStorage.setItem('mia:snap', JSON.stringify('bar')); });
      const stamp = new Date().toISOString().slice(11, 19);
      project = (await call('create', {title: `Move ${label} ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;

      // ---- A one-bar song at 96 BPM in 4/4: a note Pattern Clip and a second Clip on the Lead Track, an Audio Clip.
      await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
      const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4})).changed.id;
      const leadTrack = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;
      const notes = [0, 1, 2, 3].map(beat => ({kind: 'note', beat, duration: .5, key: 72 + beat, velocity: 100}));
      const riff = (await act('pattern_create', {name: 'Riff', duration: 4, events: notes})).changed.id;
      const first = (await act('clip_place', {pattern: riff, track: leadTrack, start: 0})).changed.id;
      const tone = await importTone('Tone');
      await act('audio_clip_add', {new_track: 'Vox', asset: tone.id, sha256: tone.sha256, source_rate: tone.sample_rate,
        source_start: 0, source_end: tone.frames, start: 0, repeats: 1});
      let detail = await inspect();
      const audio = detail.project.audio_clips[0].id, vox = detail.project.audio_tracks[0].id;
      check(`${label}: fixture is a one-bar song with a Clip and an Audio Clip`, detail.project.beats === 4 && detail.project.clips.length === 1 && detail.project.audio_clips.length === 1, JSON.stringify({beats: detail.project.beats, sections: detail.project.sections}));

      const opened = requests.length;
      await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
      await page.waitForSelector(block('clip', first), {timeout: 20000});
      await page.selectOption('#compose-snap', 'bar');
      await settle(500);

      // ---- Empty bars after the song end.
      let seen = await timeline();
      check(`${label}: the Timeline shows eight empty bars after the one-bar song`, seen.beats === 4 && seen.end === 36 && seen.labels.join() === '2,3,4,5,6,7,8,9', JSON.stringify(seen));
      check(`${label}: every Track has the empty bars beside its lane`, seen.rows === seen.lanes && seen.lanes === 2, JSON.stringify(seen));
      check(`${label}: the empty bars are drawn to scale with the song`, Math.abs(seen.after / seen.ruler - 8) < .05, JSON.stringify(seen));
      check(`${label}: showing them changes nothing in the song`, (await inspect()).project.beats === 4 && !writesSince(opened).length, writesSince(opened).join());
      const cursor = await page.evaluate(selector => getComputedStyle(document.querySelector(selector)).cursor, block('clip', first));
      const edge = await page.evaluate(selector => getComputedStyle(document.querySelector(`${selector} .musical-edge.end`)).cursor, block('clip', first));
      check(`${label}: the Clip body shows a grab cursor and its edges a resize cursor`, cursor === 'grab' && edge === 'ew-resize', `${cursor} ${edge}`);
      await shot('empty-bars');

      // ---- Click selects; no write.
      let mark = requests.length;
      await page.click(block('clip', first));
      await settle();
      check(`${label}: a click still selects the Clip and writes nothing`, await page.getAttribute(block('clip', first), 'aria-pressed') === 'true' && !writesSince(mark).length);

      // ---- Esc and a drop that does not move write nothing.
      mark = requests.length;
      await drag(block('clip', first), (await beatX(leadTrack, 8)) - (await beatX(leadTrack, 0)), {cancel: true});
      await settle();
      check(`${label}: Esc cancels a Clip drag and writes nothing`, !writesSince(mark).length && !(await page.evaluate(() => document.body.classList.contains('clip-dragging'))));
      mark = requests.length;
      await drag(block('clip', first), 12);
      await settle();
      check(`${label}: a drag that snaps back to the same bar writes nothing`, !writesSince(mark).length, writesSince(mark).join());

      // ---- Move past the end: ghost, locked Track, one revision.
      let before = (await inspect()).project.revision;
      const originTop = (await page.locator(lane(leadTrack)).boundingBox()).y;
      const dx = (await beatX(leadTrack, 8)) - (await beatX(leadTrack, 0));
      mark = requests.length;
      seen = await drag(block('clip', first), dx, {dy: 90, hold: during});
      await waitRevision(before);
      detail = await inspect();
      check(`${label}: the ghost names the bar and the new song end`, seen.ghost === 'Move Clip · bar 3.1 · song end bar 2.1 → 4.1', JSON.stringify(seen));
      check(`${label}: the drag stays on its own Track when the pointer leaves it`, Math.abs(seen.top - originTop - 2) < 2, JSON.stringify({seen, originTop}));
      check(`${label}: the dragged Clip is marked and the cursor grabs`, seen.dragging && seen.moving === 1 && seen.cursor === 'grabbing', JSON.stringify(seen));
      const moved = detail.project.clips.find(c => c.id === first);
      check(`${label}: releasing past the end moves the Clip and grows the song in one revision`, writesSince(mark).join() === 'composition_apply'
        && detail.project.revision === before + 1 && moved.start === 8 && moved.track === leadTrack && detail.project.beats === 12
        && detail.project.sections.length === 2, JSON.stringify({writes: writesSince(mark), beats: detail.project.beats, moved}));
      seen = await timeline();
      check(`${label}: the Timeline grows with the song and keeps empty bars after it`, seen.beats === 12 && seen.end === 44, JSON.stringify(seen));
      check(`${label}: the moved Clip stays selected`, await page.getAttribute(block('clip', first), 'aria-pressed') === 'true');
      await shot('moved-past-end');

      // ---- One Undo takes the move and the extension back; Redo restores both.
      before = detail.project.revision;
      await page.locator(block('clip', first)).focus();
      await page.keyboard.press('Control+z');
      await waitRevision(before);
      detail = await inspect();
      check(`${label}: one Undo restores the start and the song end`, detail.project.beats === 4 && detail.project.clips.find(c => c.id === first).start === 0, JSON.stringify(detail.project.clips));
      before = detail.project.revision;
      await page.locator('#arrangement-scroll').focus();
      await page.keyboard.press('Control+Shift+z');
      await waitRevision(before);
      detail = await inspect();
      check(`${label}: Redo restores both`, detail.project.beats === 12 && detail.project.clips.find(c => c.id === first).start === 8);

      // ---- Shift+Left/Right nudge on the Snap grid (bar), past the end too.
      await page.locator(block('clip', first)).focus();
      before = detail.project.revision;
      mark = requests.length;
      await page.keyboard.press('Shift+ArrowLeft');
      await waitRevision(before);
      detail = await inspect();
      check(`${label}: Shift+Left nudges one bar earlier with one clip_move`, writesSince(mark).join() === 'clip_move' && detail.project.clips.find(c => c.id === first).start === 4);
      check(`${label}: the nudged Clip keeps the focus`, await page.evaluate(id => document.activeElement?.dataset?.value === id, first));
      before = detail.project.revision;
      mark = requests.length;
      await page.keyboard.press('Shift+ArrowRight');
      await waitRevision(before);
      before = (await inspect()).project.revision;
      await page.keyboard.press('Shift+ArrowRight');
      await waitRevision(before);
      detail = await inspect();
      check(`${label}: Shift+Right past the end grows the song in the same edit`, writesSince(mark).join() === 'clip_move,composition_apply'
        && detail.project.clips.find(c => c.id === first).start === 12 && detail.project.beats === 16, writesSince(mark).join());
      mark = requests.length;
      await page.keyboard.press('ArrowLeft');
      await settle();
      check(`${label}: a plain arrow writes nothing`, !writesSince(mark).length);

      // ---- Snap off with Alt: an exact beat.
      await page.selectOption('#compose-snap', '1');
      await settle();
      before = detail.project.revision;
      mark = requests.length;
      const exact = (await beatX(leadTrack, 1.5)) - (await beatX(leadTrack, 0));
      await drag(block('clip', first), -exact, {alt: true, at: .5});
      await waitRevision(before);
      detail = await inspect();
      const offGrid = detail.project.clips.find(c => c.id === first).start;
      check(`${label}: with Alt the move leaves the grid`, writesSince(mark).join() === 'clip_move' && Math.abs(offGrid - 10.5) < .2 && offGrid % 1 !== 0, offGrid);
      before = detail.project.revision;
      await drag(block('clip', first), -(await beatX(leadTrack, 1.4)) + (await beatX(leadTrack, 0)));
      await waitRevision(before);
      detail = await inspect();
      check(`${label}: with a one-beat Snap the move lands on a beat`, detail.project.clips.find(c => c.id === first).start % 1 === 0, detail.project.clips.find(c => c.id === first).start);

      // ---- Onto another Clip: nothing is overwritten.
      const second = (await act('clip_place', {pattern: riff, track: leadTrack, start: 0})).changed.id;
      await page.reload();
      await page.waitForSelector(block('clip', second), {timeout: 20000});
      await settle(500);
      detail = await inspect();
      before = detail.project.revision;
      const target = detail.project.clips.find(c => c.id === first).start;
      await drag(block('clip', second), (await beatX(leadTrack, target + 1)) - (await beatX(leadTrack, 0)));
      await waitRevision(before);
      detail = await inspect();
      const rows = await page.evaluate(([a, b]) => [a, b].map(id => getComputedStyle(document.querySelector(`.music-block[data-value="${id}"]`)).gridRowStart), [first, second]);
      check(`${label}: a Clip moved onto another keeps both, layered in the lane`, detail.project.clips.length === 2
        && detail.project.clips.find(c => c.id === first).start === target && detail.project.clips.find(c => c.id === second).start === target + 1 && rows[0] !== rows[1],
        JSON.stringify({clips: detail.project.clips, rows}));

      // ---- Double-click still opens the editor.
      await page.dblclick(block('clip', first));
      await page.waitForFunction(() => { const d = document.getElementById('detail-dock'); return d && !d.hidden && d.getClientRects().length; }, null, {timeout: 5000});
      check(`${label}: double-click still edits the Clip in place`, true);
      await page.keyboard.press('Escape');
      await settle();

      // ---- Edge auto-scroll while zoomed.
      for (let i = 0; i < 4; i++) { await page.click('[data-action=composition][data-command=zoom_in]'); await settle(150); }
      await page.locator(block('clip', second)).scrollIntoViewIfNeeded();
      await settle();
      const startScroll = await page.evaluate(() => document.getElementById('arrangement-scroll').scrollLeft);
      const scroll = await page.locator('#arrangement-scroll').boundingBox();
      const box = await page.locator(block('clip', second)).boundingBox().catch(() => null);
      if (box) {
        await page.mouse.move(box.x + Math.min(20, box.width / 2), box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 30, box.y + box.height / 2, {steps: 2});
        await page.mouse.move(scroll.x + scroll.width - 6, box.y + box.height / 2, {steps: 8});
        await page.waitForTimeout(700);
        const scrolled = await page.evaluate(() => document.getElementById('arrangement-scroll').scrollLeft);
        await page.keyboard.press('Escape');
        await page.mouse.up();
        check(`${label}: a drag held at the right edge scrolls the zoomed Timeline`, scrolled > startScroll + 40, JSON.stringify({startScroll, scrolled}));
      } else check(`${label}: the second Clip is visible for the scroll check`, false);
      await page.click('[data-action=composition][data-command=fit]');
      await settle();

      // ---- An Audio Clip past the end.
      detail = await inspect();
      before = detail.project.revision;
      mark = requests.length;
      const songEnd = detail.project.beats;
      seen = await drag(block('audioClip', audio), (await beatX(vox, songEnd + 2)) - (await beatX(vox, 0)), {at: .3, hold: during});
      await waitRevision(before).catch(error => { throw new Error(`${error.message} ${JSON.stringify(seen)}`); });
      detail = await inspect();
      const clip = detail.project.audio_clips.find(c => c.id === audio);
      check(`${label}: an Audio Clip moved past the end grows the song in one revision`, writesSince(mark).join() === 'composition_apply'
        && clip.track === vox && clip.start === songEnd + 2 && detail.project.beats > songEnd, JSON.stringify({clip, beats: detail.project.beats}));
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
