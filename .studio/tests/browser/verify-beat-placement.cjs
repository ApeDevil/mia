// SPDX-License-Identifier: GPL-3.0-or-later
// Placing beats and extending the song (issue 172, program 171), end to end on a synthetic one-bar project at 96 BPM
// in 4/4: the Beat Maker marks its rhythm as a Draft until Add; Rings on the click say so and offer a percussion Sound
// Object; with two sounding Rings × 8 the panel and the Draft lane preview the song end growing by 28 beats to bar 9,
// and Add writes the Section, Tracks, Patterns and Clips in one composition_apply. The new Tracks are visible, one Undo
// takes back the extension and the rhythm together, the placed rhythm reopens after a reload, and shorter placements
// that fit leave the end unchanged. No render is needed. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-beat-placement.cjs
// It creates one project titled "Placement <time>".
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
const WRITES = /^(graph_instrument_|composition_(apply|undo|redo)|clip_|pattern_|event_|instrument_|track_|section_|tempo_|meter_)/;

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => { try { localStorage.setItem('mia:theme', JSON.stringify(value)); } catch {} }, theme);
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
    await page.screenshot({path: path.join(screenshots, `beat-placement-${width}x${height}-${theme}-${name}.png`)});
  };
  const inspect = async project => (await call('composition_inspect', {project_id: project})).project;
  const text = selector => page.textContent(selector);
  const times = async n => { await page.fill(`${B} [name=beat-repeats]`, String(n)); await page.press(`${B} [name=beat-repeats]`, 'Tab'); await settle(); };
  const add = async () => {
    await page.click(`${B} [data-beat=add]`);
    await page.waitForFunction(() => /Added|not changed|registered/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''), null, {timeout: 180000});
    await settle(500);
  };
  const reach = () => page.getAttribute(`${B} [data-beat-reach]`, 'data-beat-reach');
  // A lane is visible when it lies inside the arrangement's scrolled box.
  const visibleLanes = () => page.evaluate(() => {
    const box = document.getElementById('arrangement-scroll').getBoundingClientRect();
    return [...document.querySelectorAll('#arrangement-scroll .track-lane[data-track]')].map(lane => {
      const r = lane.getBoundingClientRect();
      return {track: lane.dataset.track, visible: r.height > 0 && r.bottom > box.top && r.top < box.bottom};
    });
  });

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => localStorage.removeItem('mia:creative-dock'));
    const stamp = new Date().toISOString().slice(11, 19);
    const project = (await call('create', {title: `Placement ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;
    const empty = await inspect(project);
    check('the parent example starts as one bar of 4/4 at 96 BPM', empty.beats === 4 && empty.tracks.length === 0, JSON.stringify({beats: empty.beats}));

    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll .create-row');
    await page.click('.create-row [data-action=arrangement-create]');
    await page.click('[data-create-tool=beats]');
    await page.waitForSelector(`${B} [data-beat-arrange]`);
    await page.click(`${B} [data-beat=preset][data-value=straight]`);
    await page.waitForSelector(`${B} [data-beat-missing] [data-beat=use-sound]`, {timeout: 60000});

    // ---- Draft, and Rings on the click ------------------------------------------------------------------------
    check('the rhythm is a Draft until it is added, in the panel and in the Draft lane', await page.getAttribute(`${B} [data-beat-state]`, 'data-beat-state') === 'draft'
      && (await text(`${B} [data-beat-state]`)).includes('only in this page') && (await text('#draft-lane')).includes('draft, not in the song')
      && await page.$eval('#draft-lane [data-draft=beats]', node => getComputedStyle(node).borderTopStyle) === 'dashed');
    check('each sounding Ring on the click says so and offers a matching percussion Sound Object; Add waits',
      await page.locator(`${B} [data-beat-missing]`).count() === 2 && await page.isDisabled(`${B} [data-beat=add]`)
      && await page.getAttribute(`${B} [data-beat-missing="0"] [data-beat=use-sound]`, 'data-value') === 'graph-low-punch'
      && (await text(`${B} [data-beat-blocked]`)).includes('Part 1 and Part 2'), await text(`${B} [data-beat-arrange]`));
    await shot('missing');
    await page.click(`${B} [data-beat-missing="1"] [data-beat=choose-sound]`);
    check('Choose a sound opens that Ring’s sound list', await page.getAttribute(`${B} [data-glyph-select=beat-sound][data-ring="1"] .glyph-select-button`, 'aria-expanded') === 'true');
    await page.keyboard.press('Escape');
    for (const ring of [0, 1]) {
      const offered = await page.getAttribute(`${B} [data-beat-missing="${ring}"] [data-beat=use-sound]`, 'data-value');
      await page.click(`${B} [data-beat-missing="${ring}"] [data-beat=use-sound]`);
      await page.waitForFunction(id => globalThis.miaDockProbe.beats.sounds().some(s => s.id === id && s.state === 'ready'), offered, {timeout: 120000});
      await settle();
    }
    const chosen = await beats('choices');
    check('Use gives each Ring a different graph Sound Object; nothing is missing and Add is ready', !(await page.$(`${B} [data-beat-missing]`)) && !(await page.$(`${B} [data-beat-blocked]`))
      && !(await page.isDisabled(`${B} [data-beat=add]`)) && new Set(Object.values(chosen)).size === 2 && Object.values(chosen).every(id => id.startsWith('graph-')), JSON.stringify(chosen));
    check('choosing sounds wrote nothing', (await inspect(project)).revision === empty.revision);

    // ---- Two Rings × 8: the new end, then one edit --------------------------------------------------------------
    await times(8);
    check('eight placements preview the song end growing by 28 beats to bar 9', await reach() === '28'
      && /bar 2(\.1)? → bar 9(\.1)?/.test(await text(`${B} [data-beat-reach]`)) && (await text(`${B} [data-beat-reach]`)).includes('+28 beats'), await text(`${B} [data-beat-reach]`));
    check('the Draft lane previews the extension too', (await text('#draft-lane')).includes('Add extends the song by 28 beats to bar 9'), await text('#draft-lane'));
    await shot('preview');
    const before = operations.length;
    await add();
    const placed = await inspect(project);
    const writes = operations.slice(before).filter(op => WRITES.test(op));
    check('Add writes the rhythm and the extension in one composition_apply after registering the Instruments',
      writes.filter(op => op === 'composition_apply').length === 1 && writes.at(-1) === 'composition_apply' && writes.filter(op => op === 'graph_instrument_create').length === 2, writes.join());
    check('the song is exactly 28 beats longer: 32 beats, a second Section of 28', placed.beats === 32 && placed.sections.length === 2
      && placed.sections[1].end - placed.sections[1].start === 28, JSON.stringify(placed.sections));
    check('two percussion Tracks with eight Clips each, one cycle apart', placed.tracks.length === 2 && placed.clips.length === 16
      && placed.tracks.every(track => placed.clips.filter(c => c.track === track.id).map(c => c.start).join() === '0,4,8,12,16,20,24,28'));
    const lanes = await visibleLanes();
    check('the new Tracks are drawn and visible in the arrangement', lanes.length === 2 && lanes.every(lane => lane.visible)
      && placed.tracks.every(track => lanes.some(lane => lane.track === track.id)), JSON.stringify(lanes));
    check('the panel now says the rhythm is placed, and the Draft lane no longer shows it', await page.getAttribute(`${B} [data-beat-state]`, 'data-beat-state') === 'placed'
      && !(await text('#draft-lane')).includes('Beat Maker loop') && (await text(`${B} [data-beat-message]`)).includes('extending the song by 28 beats to bar 9'), await text(`${B} [data-beat-message]`));
    check('the ruler reaches bar 8', (await page.$$eval('#arrangement-ruler span', nodes => nodes.map(n => n.textContent))).includes('8'));
    await shot('placed');

    // ---- One Undo takes back the extension and the rhythm ------------------------------------------------------
    await page.click(`${B} [data-beat=undo]`);
    await page.waitForFunction(() => /Undone/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''));
    const undone = await inspect(project);
    check('one Undo restores one bar, no Tracks and no Clips; the Instruments stay', undone.beats === 4 && undone.sections.length === 1 && undone.tracks.length === 0
      && undone.clips.length === 0 && undone.instruments.length === 2 && undone.revision === placed.revision + 1, JSON.stringify({beats: undone.beats, rev: undone.revision}));
    check('after Undo the Rings are a Draft again with the same preview', await page.getAttribute(`${B} [data-beat-state]`, 'data-beat-state') === 'draft' && await reach() === '28');

    // ---- Add again, reload and reopen --------------------------------------------------------------------------
    await add();
    const again = await inspect(project);
    check('adding again extends again and reuses the Instruments', again.beats === 32 && again.instruments.length === 2 && again.clips.length === 16);
    const rhythm = await beats('rhythm');
    await page.reload();
    await page.waitForSelector('#arrangement-scroll .track-lane[data-track]');
    const kick = again.clips.find(c => c.start === 16);
    await page.click(`.music-block[data-command=clip][data-value="${kick.id}"]`);
    await page.waitForSelector('[data-action=beat-edit]');
    await page.click('[data-action=beat-edit]');
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.editing()?.clip === id, kick.id);
    await settle(400);
    const reopened = await beats('rhythm');
    check('after a reload a placed Clip reopens the same Rings, marked as placed', await page.getAttribute(`${B} [data-beat-state]`, 'data-beat-state') === 'placed'
      && JSON.stringify(reopened.rings.map(r => r.cells)) === JSON.stringify(rhythm.rings.map(r => r.cells)), JSON.stringify(reopened.rings.map(r => r.cells)));
    check('reopening previews no extension and offers no Extend control', !(await page.$(`${B} [data-beat-reach]`)) && !(await page.$(`${B} [name=beat-extend]`)));
    check('the reloaded arrangement shows both Tracks', (await visibleLanes()).filter(lane => lane.visible).length === 2);

    // ---- Shorter placements that fit leave the end where it is -------------------------------------------------
    await page.click(`${B} [data-beat=edit-stop]`);
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(16));
    await times(4);
    check('four placements from bar 5 end exactly at the song end: no extension previewed', await reach() === '0' && (await text(`${B} [data-beat-reach]`)).includes('Fits in the song'), await text(`${B} [data-beat-reach]`));
    await add();
    const fits = await inspect(project);
    check('Add of a placement that fits does not extend the song', fits.beats === 32 && fits.sections.length === 2 && fits.clips.length === 24, JSON.stringify({beats: fits.beats, clips: fits.clips.length}));
    await page.click(`${B} [data-beat=undo]`);
    await page.waitForFunction(() => /Undone/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''));
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(0));
    await times(1);
    await add();
    const short = await inspect(project);
    check('one placement at bar 1 does not extend the song either', short.beats === 32 && short.sections.length === 2 && short.clips.length === 18);

    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, viewport: `${width}x${height}`, theme, checks: results.length, project}, null, 1));
  } catch (error) {
    await shot('failure').catch(() => {});
    console.log(JSON.stringify({ok: false, viewport: `${width}x${height}`, theme, error: error.message, results, errors}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
