// SPDX-License-Identifier: GPL-3.0-or-later
// Studio Resources and the Inspector on a synthetic song (issue 210, program 207): Resources on the left lists the
// song's Instruments, the project's recordings and Samples, its Patterns and the shared Library; dragging one onto a
// Track that accepts it marks the valid Tracks, shows where it lands and commits one revision; a wrong Track, Esc and
// a drop outside change nothing; each item's place button does the same from the keyboard. Selection and Review stay
// together in the Inspector, also while Sample Lab uses it, and Render, Review and Credits stay reachable without
// overlap with either side area collapsed. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark node verify-studio-resources.cjs
// MIA_SIZES (default 1366x768,1920x1080) are window sizes; MIA_CHROME (87) is subtracted from their height.
// MIA_SCREENSHOTS names a directory outside the repository for screenshots. It creates projects titled
// "Resources <size> <time>" and writes nothing else.
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const theme = process.env.MIA_THEME || 'dark';
const chrome = Number(process.env.MIA_CHROME || 87);
const sizes = (process.env.MIA_SIZES || '1366x768,1920x1080').split(',').map(size => size.split('x').map(Number));
const screenshots = process.env.MIA_SCREENSHOTS;
const WRITES = /^(composition_apply|composition_undo|composition_redo|render|clip_|pattern_|section_|tempo_|instrument_|audio_clip_|track_)/;
const RIGHTS = {creator: 'Mia engineering fixture', source: 'Generated harmonic tone', acquired: '2026-01-01', method: 'original',
  evidence: 'Analytic fixture in test source', license: 'CC0-1.0', recording_rights: 'Original procedural signal',
  composition_rights: 'Original procedural signal', use: true, modify: true, commercial: true, redistribute: true};
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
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
    requests.push({path: new URL(request.url()).pathname, operation});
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
  const settle = (ms = 300) => page.waitForTimeout(ms);
  const writesSince = from => requests.slice(from).filter(r => r.path === '/api/operation' && WRITES.test(r.operation)).map(r => r.operation);
  const importTone = name => page.evaluate(async ([project, name, rights]) => {
    const rate = 48000, frames = Math.round(1.5 * rate);
    const data = new DataView(new ArrayBuffer(44 + frames * 2));
    const text = (o, s) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
    text(0, 'RIFF'); data.setUint32(4, 36 + frames * 2, true); text(8, 'WAVEfmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true);
    data.setUint16(22, 1, true); data.setUint32(24, rate, true); data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
    text(36, 'data'); data.setUint32(40, frames * 2, true);
    for (let i = 0; i < frames; i++) { const t = i / rate; data.setInt16(44 + i * 2, Math.round(0.4 * 32767 * Math.min(1, t / 0.003) * Math.exp(-2 * t) * Math.sin(2 * Math.PI * 330 * t)), true); }
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch(`/api/audio-import?project=${encodeURIComponent(project)}`, {method: 'POST', body: data.buffer,
      headers: {'Content-Type': 'application/octet-stream', 'X-Mia-Token': token, 'X-Mia-Audio-Metadata': encodeURIComponent(JSON.stringify({filename: `${name}.wav`, rights, name}))}});
    const body = await response.json();
    if (!response.ok) throw new Error(`import: ${body.error}`);
    return body.result;
  }, [project, name, RIGHTS]);
  let label = '';
  const shot = async name => { if (screenshots) await page.screenshot({path: path.join(screenshots, `resources-${label}-${theme}-${name}.png`)}); };
  const item = (kind, id) => `#resource-panel [data-resource="${kind}"][data-value="${id}"]`;
  const lane = id => `#arrangement-scroll .track-lane[data-track="${id}"]`;
  const revision = async () => (await inspect()).project.revision;
  const waitRevision = async before => page.waitForFunction(r => { const t = document.querySelector('.context-revision')?.textContent || ''; return t && t !== `Creative r${r}`; }, before, {timeout: 20000})
    .catch(async error => { throw new Error(`${error.message.split('\n')[0]} notice: ${await page.textContent('#notice')} revision: ${await page.textContent('.context-revision')}`); });
  // Drags from the item's glyph to x (fraction of the lane) on the lane; `hold` inspects the page mid-drag.
  const drag = async (from, to, fraction = .25, hold = null) => {
    await page.locator(`${from} .resource-glyph`).scrollIntoViewIfNeeded();
    const source = await page.locator(`${from} .resource-glyph`).boundingBox();
    await page.locator(to).scrollIntoViewIfNeeded();
    const target = await page.locator(to).boundingBox();
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(source.x + 30, source.y + 10, {steps: 3});
    await page.mouse.move(target.x + target.width * fraction, target.y + target.height / 2, {steps: 8});
    const seen = hold ? await hold() : null;
    await page.mouse.up();
    return seen;
  };
  const during = () => page.evaluate(() => {
    const ghost = document.querySelector('.musical-ghost');
    return {dragging: document.body.classList.contains('resource-dragging'), ghost: ghost && !ghost.hidden ? ghost.textContent : null,
      drop: Object.fromEntries([...document.querySelectorAll('#arrangement-scroll .track-lane[data-track]')].map(n => [n.dataset.track, n.dataset.drop || '']))};
  });
  const sides = () => page.evaluate(() => {
    const box = node => { if (!node || node.hidden || !node.getClientRects().length) return null; const r = node.getBoundingClientRect(); return {left: r.left, right: r.right, top: r.top, bottom: r.bottom}; };
    const reachable = selector => { const n = document.querySelector(selector); if (!n || !n.getClientRects().length) return false; const r = n.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return Boolean(hit && (hit === n || n.contains(hit))) && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; };
    return {resources: box(document.getElementById('resource-panel')), centre: box(document.querySelector('.studio-center')), inspector: box(document.getElementById('inspector')),
      render: reachable('#render-control [data-action=render-project]'), review: reachable('#review-toggle'), resourcesToggle: reachable('#resources-toggle'),
      inspectorToggle: reachable('#inspector-toggle'), width: innerWidth};
  });
  const apart = (a, b) => !a || !b || a.right <= b.left + 1 || b.right <= a.left + 1;

  try {
    for (const [width, height] of sizes) {
      label = `${width}x${height}`;
      await page.setViewportSize({width, height: height - chrome});
      await page.goto('about:blank');
      await page.goto(appURL);
      await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
      await page.evaluate(() => { for (const key of ['creative-dock', 'studio-layout', 'detail-open', 'mixer-open', 'sample-open', 'inspector-view', 'inspector-collapsed', 'resources-open', 'resources-width', 'inspector-width']) localStorage.removeItem(`mia:${key}`); localStorage.setItem('mia:resources-open', 'true'); });
      const stamp = new Date().toISOString().slice(11, 19);
      project = (await call('create', {title: `Resources ${label} ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;
      let current = await inspect();
      const instruments = [];
      for (const sound of ['graph-low-punch', 'graph-brass-pin']) {
        const made = await call('graph_instrument_create', {project_id: project, revision: current.revision, sound_id: sound, sample_pitch: {mode: 'native'}});
        instruments.push(made.changed.id);
        current = await inspect();
      }
      const built = await call('composition_apply', {project_id: project, revision: current.revision, steps: [
        {action: 'section_append', args: {name: 'Verse', duration: 32}},
        {action: 'instrument_track_create', args: {instrument_id: instruments[0], changes: {name: 'Drums'}}},
        {action: 'pattern_create', args: {name: 'Pulse', duration: 4, events: [0, 1, 2, 3].map(beat => ({kind: 'trigger', beat, duration: .25, key: 36, velocity: 100}))}}]});
      const drums = built.project.tracks[0].id, pattern = built.project.patterns[0].id;
      await call('audio_track_create', {project_id: project, revision: (await inspect()).revision, name: 'Takes'});
      const takes = (await inspect()).project.audio_tracks[0].id;
      const tone = await importTone('Tone');

      await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
      await page.waitForSelector('#arrangement-scroll');
      await page.waitForSelector(`${item('sample', tone.id)}`, {state: 'attached', timeout: 20000});
      if (!(await page.isVisible('#resource-panel'))) await page.click('#resources-toggle');
      await page.waitForSelector(`${item('sample', tone.id)}`, {timeout: 10000});
      await settle();

      // ---- Resources on the left with every kind and the Library.
      const listed = await page.evaluate(() => ({sections: [...document.querySelectorAll('#resource-panel [data-resource-section]')].map(n => n.dataset.resourceSection),
        items: [...document.querySelectorAll('#resource-panel [data-resource]')].map(n => n.dataset.resource),
        shared: [...document.querySelectorAll('#resource-panel [data-action=resource-kind]')].map(n => n.dataset.value),
        redundant: document.querySelectorAll('#resource-panel [data-action=voices], #resource-panel [data-action=open-vocal-editor], #resource-panel [data-action=nav]').length}));
      check(`${label}: Resources lists Instruments, Samples, Patterns and the shared Library`, listed.sections.join() === 'instrument,sample,pattern,shared'
        && listed.items.filter(k => k === 'instrument').length === 2 && listed.items.includes('sample') && listed.items.includes('pattern')
        && listed.shared.join() === 'sound-object,instrument,sample,voice', JSON.stringify(listed));
      check(`${label}: the old Library, voices and vocal authoring buttons left Resources`, listed.redundant === 0, listed.redundant);
      let side = await sides();
      check(`${label}: Resources sit left of the Timeline without overlap`, side.resources && side.resources.right <= side.centre.left + 1 && apart(side.centre, side.inspector), JSON.stringify(side));
      await shot('resources');

      // ---- A wrong Track: marked, no ghost, a reason and no write.
      let mark = requests.length;
      let seen = await drag(item('pattern', pattern), lane(takes), .3, during);
      check(`${label}: dragging a Pattern marks the instrumental Track valid and the Audio Track invalid`, seen.dragging && seen.drop[drums] === 'valid' && seen.drop[takes] === 'invalid' && seen.ghost === null, JSON.stringify(seen));
      await settle();
      check(`${label}: dropping on a Track that cannot take it says why and writes nothing`, !writesSince(mark).length
        && /instrumental Track.*Nothing was changed/.test(await page.textContent('#notice')) && !(await page.evaluate(() => document.body.classList.contains('resource-dragging'))), await page.textContent('#notice'));

      // ---- Esc cancels a drag.
      mark = requests.length;
      await drag(item('pattern', pattern), lane(drums), .5, async () => { await page.keyboard.press('Escape'); return null; });
      await settle();
      check(`${label}: Esc cancels a drag and writes nothing`, !writesSince(mark).length);

      // ---- A Pattern onto its Track: ghost and one clip_place.
      let before = await revision();
      mark = requests.length;
      seen = await drag(item('pattern', pattern), lane(drums), .5, during);
      await waitRevision(before);
      let after = await inspect();
      check(`${label}: the ghost names the Pattern and the Track while dragging`, /Pulse on Drums at bar/.test(seen.ghost || ''), JSON.stringify(seen));
      check(`${label}: dropping a Pattern places one Clip as one revision`, writesSince(mark).join() === 'clip_place' && after.project.revision === before + 1
        && after.project.clips.filter(c => c.track === drums && c.pattern === pattern).length === 1, writesSince(mark).join());
      const placed = after.project.clips.find(c => c.pattern === pattern);
      check(`${label}: the Clip lands near where it was dropped`, placed.start >= 12 && placed.start <= 20, placed.start);

      // ---- A Sample onto the Audio Track.
      before = after.project.revision;
      mark = requests.length;
      seen = await drag(item('sample', tone.id), lane(takes), .25, during);
      await waitRevision(before);
      after = await inspect();
      check(`${label}: dragging a Sample marks only the Audio Track`, seen.drop[takes] === 'valid' && seen.drop[drums] === 'invalid' && /Tone on Takes/.test(seen.ghost || ''), JSON.stringify(seen));
      check(`${label}: dropping a Sample adds the whole recording as an Audio Clip`, writesSince(mark).join() === 'composition_apply' && (after.project.audio_clips || []).filter(c => c.track === takes && c.asset === tone.id && c.source_start === 0 && c.source_end === tone.frames).length === 1, JSON.stringify(after.project.audio_clips));

      // ---- An Instrument onto a Track plays it there.
      before = after.project.revision;
      mark = requests.length;
      seen = await drag(item('instrument', instruments[1]), lane(drums), .6, during);
      await waitRevision(before);
      after = await inspect();
      check(`${label}: dropping an Instrument on a Track assigns it`, writesSince(mark).join() === 'instrument_track_assign' && after.project.tracks.find(t => t.id === drums).instrument === instruments[1], writesSince(mark).join());

      // ---- Keyboard: the place buttons follow the selected Track and the insertion point.
      await page.click(`.track-head[data-command=track][data-value="${drums}"]`);
      await settle();
      const button = `${item('pattern', pattern)} [data-action=resource-place]`;
      check(`${label}: the place button names the Track and the bar`, /Place Pulse at bar \d+(\.\d+)? on Drums/.test(await page.getAttribute(button, 'aria-label')), await page.getAttribute(button, 'aria-label'));
      before = after.project.revision;
      mark = requests.length;
      await page.focus(button);
      await page.keyboard.press('Enter');
      await waitRevision(before);
      after = await inspect();
      check(`${label}: Enter on a Pattern's place button places it on the selected Track`, writesSince(mark).join() === 'clip_place' && after.project.clips.filter(c => c.pattern === pattern).length === 2, writesSince(mark).join());
      check(`${label}: the focus stays in Resources after placing`, await page.evaluate(() => Boolean(document.activeElement?.closest('#resource-panel'))));
      await page.click(`.track-head[data-command=track][data-value="${takes}"]`);
      await settle();
      check(`${label}: with an Audio Track selected the Pattern button explains instead of placing`, await page.getAttribute(button, 'aria-disabled') === 'true');
      mark = requests.length;
      await page.focus(button);
      await page.keyboard.press('Enter');
      await settle();
      check(`${label}: pressing it writes nothing`, !writesSince(mark).length && /instrumental Track/.test(await page.textContent('#notice')));
      before = after.project.revision;
      mark = requests.length;
      await page.click(`${item('instrument', instruments[0])} [data-action=resource-place]`);
      await waitRevision(before);
      after = await inspect();
      check(`${label}: an Instrument's New Track button adds a Track that plays it`, writesSince(mark).join() === 'instrument_track_create' && after.project.tracks.length === 2 && after.project.tracks[1].instrument === instruments[0], writesSince(mark).join());

      // ---- Undo takes back one placement at a time.
      before = after.project.revision;
      await call('composition_undo', {project_id: project, revision: (await inspect()).revision});
      check(`${label}: Undo takes back the last placement only`, (await inspect()).project.tracks.length === 1 && (await inspect()).project.clips.filter(c => c.pattern === pattern).length === 2);
      await page.goto('about:blank');
      await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
      await page.waitForSelector('#resource-panel [data-resource]');
      await settle();

      // ---- Selection and Review together in the Inspector; Render, Review and Credits with either side collapsed.
      const tabs = () => page.evaluate(() => [...document.querySelectorAll('#inspector [data-action=inspector-view]')].map(n => n.dataset.value + (n.getAttribute('aria-pressed') === 'true' ? '*' : '')));
      check(`${label}: the Inspector offers Selection and Review`, (await tabs()).map(v => v.replace('*', '')).join() === 'selection,review', JSON.stringify(await tabs()));
      if (!(await page.isVisible('#resource-panel'))) await page.click('#resources-toggle');
      if (await page.isVisible('#resource-panel')) await page.click('#resources-toggle');
      await settle();
      side = await sides();
      check(`${label}: with Resources collapsed Render and the Review toggle are reachable`, !side.resources && side.render && side.review && side.resourcesToggle, JSON.stringify(side));
      if (await page.isVisible('#inspector')) await page.click('#inspector-toggle');
      await settle();
      side = await sides();
      check(`${label}: with the Inspector collapsed too Render stays reachable`, !side.inspector && side.render && side.review, JSON.stringify(side));
      await page.click('#review-toggle');
      await page.waitForSelector('#inspector .review-inspector', {timeout: 20000});
      await settle();
      side = await sides();
      check(`${label}: Review opens the collapsed Inspector with Review and Credits`, side.inspector && await page.locator('#inspector [data-review-section=credits]').count() === 1 && side.render
        && (await tabs()).join() === 'selection,review*', JSON.stringify(await tabs()));
      await page.click('#resources-toggle');
      await settle();
      side = await sides();
      check(`${label}: Resources reopened beside Review: nothing overlaps and Render stays reachable`, side.render && apart(side.resources, side.centre) && apart(side.centre, side.inspector) && apart(side.resources, side.inspector), JSON.stringify(side));
      await page.click('#inspector [data-action=inspector-view][data-value=selection]');
      await settle();
      check(`${label}: Selection is one click from Review`, (await tabs()).join() === 'selection*,review');
      await shot('review');

      // ---- Sample Lab keeps Selection and Review beside its own view.
      await page.click('#tool-row [data-tool-tab=sample]');
      await page.waitForSelector('#inspector [data-lab-inspector]', {timeout: 30000});
      await settle(500);
      check(`${label}: while Sample Lab uses the Inspector, Selection and Review stay beside it`, (await tabs()).join() === 'selection,review,sample*', JSON.stringify(await tabs()));
      await page.click('#inspector [data-action=inspector-view][data-value=review]');
      await page.waitForSelector('#inspector .review-inspector', {timeout: 20000});
      check(`${label}: Review from Sample Lab's Inspector shows Review`, (await tabs()).join() === 'selection,review*');
      await page.click('#tool-row [data-tool-tab=sample]');
      await settle(400);
    }
    check('no page errors', !errors.length, errors.join(' | '));
  } finally {
    await browser.close();
    for (const result of results) console.log(`${result.ok ? 'ok  ' : 'FAIL'} ${result.name}${result.ok ? '' : ' ' + result.detail}`);
    const failed = results.filter(result => !result.ok).length;
    console.log(`${results.length - failed}/${results.length} checks passed`);
    process.exitCode = failed ? 1 : 0;
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
