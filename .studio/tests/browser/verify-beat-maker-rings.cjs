// SPDX-License-Identifier: GPL-3.0-or-later
// One Ring to start and one panel for the selected Ring (issue 178, program 177), on a synthetic one-bar 4/4 project:
// a new Beat Maker opens on one playable Ring of four steps; Add Ring is in the Rings header, adds and selects; the last
// Ring cannot be deleted. A Ring is selected from its path or number in the circle, from the compact list or by keyboard,
// and every setting (sound, steps, straight or triplet, solo, mute, duplicate, delete) changes only the selected Ring,
// also when the selection changes quickly. Rings wear distinct colours on their path, points, chip, icon, list row and
// settings panel; added Rings colour their new Tracks in the presentation file and never recolour a Track that has one.
// A placed rhythm reopens with its Rings, and a fresh Beat Maker leaves it intact. No render is needed. Run:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1600x1000 node verify-beat-maker-rings.cjs
// It creates one project titled "Rings <time>".
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1600x1000').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 500)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => { try { localStorage.setItem('mia:theme', JSON.stringify(value)); localStorage.removeItem('mia:creative-dock'); } catch {} }, theme);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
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
  const rhythm = () => beats('rhythm');
  const settle = (ms = 150) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#creative-dock').screenshot({path: path.join(screenshots, `beat-rings-${width}x${height}-${theme}-${name}.png`)});
  };
  const inspect = async project => (await call('composition_inspect', {project_id: project})).project;
  const selected = async () => Number(await page.getAttribute(`${B} :is([data-beat-settings], [data-beat-step-inspector])`, 'data-ring'));
  const pickRow = async i => { await page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="${i}"]`); await settle(); };
  // A point on a Ring's path halfway between two steps, in page pixels.
  const onPath = (ring, fraction) => page.evaluate(([B, ring, fraction]) => {
    const svg = document.querySelector(`${B} [data-beat-circle]`), track = svg.querySelector(`.beat-ring[data-ring-index="${ring}"] .beat-track`);
    const r = Number(track.getAttribute('r')), point = svg.createSVGPoint();
    point.x = r * Math.sin(2 * Math.PI * fraction); point.y = -r * Math.cos(2 * Math.PI * fraction);
    // In the compact layout the dock body scrolls: bring the point into its view first.
    const body = svg.closest('.creative-dock-body'), view = body.getBoundingClientRect();
    const first = point.matrixTransform(svg.getScreenCTM());
    if (first.y < view.top + 20 || first.y > view.bottom - 20) body.scrollTop += first.y - (view.top + view.bottom) / 2;
    const at = point.matrixTransform(svg.getScreenCTM());
    return {x: at.x, y: at.y};
  }, [B, ring, fraction]);
  const clickPath = async (ring, fraction) => { const at = await onPath(ring, fraction); await page.mouse.click(at.x, at.y); await settle(); };
  const pick = async (ring, sound) => {
    await pickRow(ring);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] .glyph-select-button`);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] [role=option][data-value="${sound}"]`);
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.sounds().some(s => s.id === id && s.state !== 'loading'), sound, {timeout: 120000});
    await settle(300);
  };
  const colours = () => page.evaluate(B => {
    const css = (el, prop) => el ? getComputedStyle(el)[prop] : null;
    return [...document.querySelectorAll(`${B} .beat-ring`)].map(g => {
      const i = Number(g.dataset.ringIndex), row = document.querySelector(`${B} .beat-ring-row[data-ring-row="${i}"]`);
      const struck = g.querySelector('.beat-step:not([data-cell=rest]) .beat-dot');
      return {ring: i, name: g.dataset.ringColour, path: css(g.querySelector('.beat-track'), 'stroke'), point: css(struck, 'fill'),
        chip: css(g.querySelector('.beat-ring-chip circle'), g.classList.contains('current') ? 'fill' : 'stroke'), row: css(row?.querySelector('.beat-swatch'), 'backgroundColor'),
        rowIcon: css(row?.querySelector('.beat-ring-pick > svg'), 'color'), current: g.classList.contains('current'),
        width: Number.parseFloat(css(g.querySelector('.beat-track'), 'strokeWidth'))};
    }).sort((a, b) => a.ring - b.ring);
  }, B);
  const commit = async () => {
    const was = (await beats('added'))?.revision ?? null;
    await page.click(`${B} [data-beat=add], ${B} [data-beat=update]`);
    await page.waitForFunction(was => (globalThis.miaDockProbe.beats.added()?.revision ?? null) !== was
      || /not changed|registered/.test(document.querySelector('#creative-dock [data-beat-message]')?.textContent || ''), was, {timeout: 180000});
    await settle(600);
  };

  let project = '';
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Rings ${stamp}`, kind: 'composition', schema_version: 2, tempo: 100})).project;
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-beat-settings]`);
    await page.waitForSelector(`${B} [data-glyph-select=beat-sound] [role=option][data-value="graph-low-punch"]`, {state: 'attached', timeout: 60000});

    // ---- One playable Ring -----------------------------------------------------------------------------------------
    let value = await rhythm();
    check('a new Beat Maker opens on one Ring of four steps, accented on 1 and struck on every beat', value.rings.length === 1 && value.rings[0].steps === 4
      && same(value.rings[0].cells, ['accent', 'hit', 'hit', 'hit']) && value.bars === 1 && await page.locator(`${B} .beat-step`).count() === 4, JSON.stringify(value));
    check('one Ring row, its settings shown, and it cannot be deleted', await page.locator(`${B} .beat-ring-row`).count() === 1 && await selected() === 0
      && await page.isDisabled(`${B} [data-beat=remove]`));
    const addRing = await page.evaluate(B => {
      const button = document.querySelector(`${B} [data-beat=add-ring]`), box = button.getBoundingClientRect(), column = document.querySelector(`${B} [data-beat-rhythm]`).getBoundingClientRect();
      return {inRings: Boolean(button.closest('.beat-rings-head')), visible: box.top >= column.top - 1 && box.bottom <= column.bottom + 1 && box.height > 0,
        text: button.textContent.replace(/\s+/g, ' ').trim(), weight: Number(getComputedStyle(button).fontWeight), border: getComputedStyle(button).borderTopColor,
        plain: getComputedStyle(document.querySelector(`${B} [data-beat=preset]`)).borderTopColor};
    }, B);
    check('+ Add Ring stands out in the Rings header and is in view', addRing.inRings && addRing.visible && addRing.text.startsWith('Add Part') && addRing.weight >= 600 && addRing.border !== addRing.plain, JSON.stringify(addRing));
    await page.click(`${B} [data-beat=play]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing(), null, {timeout: 10000});
    check('Play sounds the opening Ring at once: four strokes a bar', (await beats('timing')).events.length === 4);
    await page.click(`${B} [data-beat=stop]`);
    await shot('one-ring');

    // ---- Add Ring selects the new Ring; colours ---------------------------------------------------------------------
    await page.click(`${B} [data-beat=add-ring]`);
    await settle();
    value = await rhythm();
    check('Add Ring adds a Ring and selects it', value.rings.length === 2 && await selected() === 1 && (await beats('cursor')).ring === 1
      && await page.getAttribute(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="1"]`, 'aria-pressed') === 'true'
      && (await page.textContent(`${B} [data-beat-settings-ring]`)).trim() === 'Part 2');
    let painted = await colours();
    check('each Ring has its own colour on its path, points, chip, list swatch and list icon', painted[0].name !== painted[1].name
      && painted.every(p => p.path === p.point && p.path === p.chip && p.path === p.row && p.path === p.rowIcon) && painted[0].path !== painted[1].path, JSON.stringify(painted));
    const panel = await page.evaluate(B => {
      const settings = document.querySelector(`${B} [data-beat-settings]`), ring = document.querySelector(`${B} .beat-ring.current .beat-track`);
      return {border: getComputedStyle(settings).borderTopColor, path: getComputedStyle(ring).stroke, identity: getComputedStyle(document.querySelector(`${B} .beat-identity-glyph`)).color,
        last: [...document.querySelectorAll(`${B} [data-beat-circle] .beat-ring`)].pop().dataset.ringIndex};
    }, B);
    check('the settings panel and the centre icon wear the selected Ring’s colour, and it is drawn on top', panel.border === panel.path && panel.identity === panel.path && panel.last === '1', JSON.stringify(panel));
    check('the selected Ring’s path is emphasised', painted.find(p => p.current).width > painted.find(p => !p.current).width, JSON.stringify(painted.map(p => p.width)));

    // ---- Selecting never edits the wrong Ring ------------------------------------------------------------------------
    await clickPath(0, 0.125);
    check('clicking a Ring’s path between steps selects it and strikes nothing', await selected() === 0 && same((await rhythm()).rings, value.rings));
    await page.click(`${B} [data-beat=steps][data-ring="0"][data-value="1"]`);
    await settle();
    let next = await rhythm();
    check('More steps changes only the selected Ring', next.rings[0].steps === 5 && same(next.rings[1], value.rings[1]), JSON.stringify(next.rings.map(r => r.steps)));
    await pickRow(1);
    await page.click(`${B} [data-beat=division][data-ring="1"][data-value=triplet]`);
    await settle();
    let after = await rhythm();
    check('a Ring picked in the list takes Triplet; the other Ring is untouched', after.rings[1].steps === 6 && same(after.rings[0], next.rings[0]), JSON.stringify(after.rings.map(r => r.steps)));
    await page.click(`${B} .beat-ring[data-ring-index="0"] .beat-ring-chip`);
    await settle();
    check('a Ring’s number chip selects it', await selected() === 0);
    await page.click(`${B} [data-beat=mute][data-ring="0"]`);
    await pickRow(1);
    await page.click(`${B} [data-beat=solo][data-ring="1"]`);
    await settle();
    after = await rhythm();
    check('Mute and Solo act on the Ring they were pressed for', after.rings[0].muted && !after.rings[0].soloed && after.rings[1].soloed && !after.rings[1].muted
      && (await beats('timing')).events.every(e => e.ring === 1), JSON.stringify(after.rings.map(r => [r.muted, r.soloed])));
    check('the list marks soloed and muted Rings', (await page.textContent(`${B} .beat-ring-row[data-ring-row="0"] .beat-ring-flags`)).trim() === 'M'
      && (await page.textContent(`${B} .beat-ring-row[data-ring-row="1"] .beat-ring-flags`)).trim() === 'S');
    await page.click(`${B} [data-beat=solo][data-ring="1"]`);
    await pickRow(0);
    await page.click(`${B} [data-beat=mute][data-ring="0"]`);
    await settle();
    // Rapid switching: alternate the selection and the step count; each change lands on the Ring shown.
    const counts = [(await rhythm()).rings[0].steps, (await rhythm()).rings[1].steps];
    for (let k = 0; k < 8; k++) {
      const ring = k % 2;
      if (k % 4 < 2) await page.click(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="${ring}"]`); else { const n = (await rhythm()).rings[ring].steps; await clickPath(ring, (Math.floor(n / 2) + 0.5) / n); }
      await page.click(`${B} [data-beat=steps][data-ring="${ring}"][data-value="1"]`);
      counts[ring]++;
    }
    await settle();
    after = await rhythm();
    check('switching quickly between Rings changes each one only while it is selected', after.rings[0].steps === counts[0] && after.rings[1].steps === counts[1], JSON.stringify({counts, now: after.rings.map(r => r.steps)}));
    await page.focus(`${B} [data-beat-rhythm] [data-beat=ring][data-ring="0"]`);
    await page.keyboard.press('Enter');
    await settle();
    check('a list row selects by keyboard and keeps the focus', await selected() === 0 && await page.evaluate(() => document.activeElement?.matches('[data-beat-rhythm] [data-beat=ring][data-ring="0"]')));
    await page.focus(`${B} .beat-step[data-ring="0"][data-step="0"]`);
    await page.keyboard.press('ArrowUp');
    await settle();
    check('moving into another Ring with the arrow keys selects it', await selected() === 1);

    // ---- Sound, duplicate and delete ------------------------------------------------------------------------------------
    await pick(1, 'graph-paper-snap');
    let choices = await beats('choices');
    check('a sound chosen in the panel belongs to the selected Ring only', choices.r2 === 'graph-paper-snap' && !choices.r1, JSON.stringify(choices));
    await pick(0, 'graph-low-punch');
    const before = await rhythm();
    await pickRow(1);
    await page.click(`${B} [data-beat=duplicate][data-ring="1"]`);
    await settle();
    after = await rhythm();
    choices = await beats('choices');
    check('Duplicate copies the selected Ring after it, with its steps and sound, in a new colour, and selects the copy', after.rings.length === 3 && await selected() === 2
      && same(after.rings[2].cells, before.rings[1].cells) && choices[after.rings[2].id] === 'graph-paper-snap' && new Set(after.rings.map(r => r.colour)).size === 3
      && same(after.rings[0], before.rings[0]) && same(after.rings[1], before.rings[1]), JSON.stringify(after.rings.map(r => [r.id, r.colour, r.steps])));
    await page.click(`${B} [data-beat=remove][data-ring="2"]`);
    await settle();
    after = await rhythm();
    check('Delete removes only the selected Ring and selects the one before it', same(after.rings, before.rings) && await selected() === 1);
    await shot('two-rings');

    // ---- Add: new Tracks take their Ring’s colour ----------------------------------------------------------------------
    const ringColours = after.rings.map(r => r.colour);
    await commit();
    let placed = await inspect(project), state = await call('presentation_inspect', {project_id: project});
    const tracks = placed.tracks.map(t => t.id);
    check('Add makes one Track per Ring, each coloured like its Ring in the presentation file', tracks.length === 2 && same(tracks.map(id => state.tracks[id]?.color), ringColours), JSON.stringify({tracks, state: state.tracks, ringColours}));
    await page.waitForSelector(`#arrangement-scroll .arrange-row.tag-${ringColours[0]}`);
    check('the arrangement shows each new Track in its Ring’s colour', await page.locator(`#arrangement-scroll .arrange-row.tag-${ringColours[0]}`).count() >= 1
      && await page.locator(`#arrangement-scroll .arrange-row.tag-${ringColours[1]}`).count() >= 1);
    const firstPatterns = JSON.stringify(placed.patterns);

    // A Track with a colour of its own keeps it when a new rhythm plays on it; the Ring takes the Track's colour.
    await call('presentation_edit', {project_id: project, revision: state.revision, tracks: {[tracks[1]]: {color: 'red'}}});
    await page.reload();
    await page.waitForSelector('#arrangement-scroll');
    if (!(await page.isVisible(`${B}`))) await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-beat-settings]`);
    await page.waitForSelector(`${B} [data-glyph-select=beat-sound] [role=option][data-value="graph-low-punch"]`, {state: 'attached', timeout: 60000});
    value = await rhythm();
    check('a fresh Beat Maker after a reload opens on one Ring again and leaves the placed Patterns as they are', value.rings.length === 1 && !(await beats('editing'))
      && JSON.stringify((await inspect(project)).patterns) === firstPatterns);
    // The second rhythm goes one bar later, so each placed rhythm reopens on its own.
    await page.fill('#creative-dock [name=dock-insert]', '4');
    await page.press('#creative-dock [name=dock-insert]', 'Tab');
    await settle();
    await page.click(`${B} [data-beat=add-ring]`);
    await settle();
    await pickRow(0);
    await page.click(`${B} [data-glyph-select=beat-track][data-ring="0"] .glyph-select-button`);
    await page.click(`${B} [data-glyph-select=beat-track][data-ring="0"] [role=option][data-value="${tracks[1]}"]`);
    await settle();
    check('a Ring placed on a coloured Track takes that colour', (await rhythm()).rings[0].colour === 'red' && (await colours())[0].name === 'red');
    await pick(1, 'graph-low-punch');
    await page.fill(`${B} [name=beat-repeats]`, '1');
    await page.press(`${B} [name=beat-repeats]`, 'Tab');
    await settle();
    await commit();
    placed = await inspect(project);
    state = await call('presentation_inspect', {project_id: project});
    const added = placed.tracks.map(t => t.id).filter(id => !tracks.includes(id));
    check('the coloured Track keeps its colour and the new Track takes its Ring’s', state.tracks[tracks[1]]?.color === 'red' && state.tracks[tracks[0]]?.color === ringColours[0]
      && added.length === 1 && state.tracks[added[0]]?.color === (await rhythm()).rings[1].colour, JSON.stringify(state.tracks));

    // ---- The first rhythm reopens with its Rings ------------------------------------------------------------------------
    await page.click(`${B} [data-beat=edit-stop]`);
    await page.click('[data-dock=close]');
    await settle(400);
    const firstClip = placed.clips.find(c => c.track === tracks[0] && c.start === 0);
    await page.dblclick(`#arrangement-scroll .music-block[data-command=clip][data-value="${firstClip.id}"]`);
    await page.waitForFunction(() => Boolean(globalThis.miaDockProbe.beats.editing()), null, {timeout: 20000});
    await settle(400);
    const reopened = await rhythm();
    check('the placed rhythm reopens with both Rings, their steps and their Tracks’ colours', reopened.rings.length === 2 && same(reopened.rings.map(r => r.steps), after.rings.map(r => r.steps))
      && same(reopened.rings.map(r => r.cells), after.rings.map(r => r.cells)) && same(reopened.rings.map(r => r.colour), [ringColours[0], 'red']), JSON.stringify(reopened.rings.map(r => [r.steps, r.colour])));
    await shot('reopened');
    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, viewport: `${width}x${height}`, theme, checks: results.length, project}, null, 1));
  } catch (error) {
    if (screenshots) await page.screenshot({path: path.join(screenshots, `beat-rings-${width}x${height}-${theme}-failure.png`)}).catch(() => {});
    console.log(JSON.stringify({ok: false, viewport: `${width}x${height}`, theme, error: error.message, results, errors}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
