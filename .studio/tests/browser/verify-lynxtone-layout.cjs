// SPDX-License-Identifier: GPL-3.0-or-later
// LYNXtone layout browser check on synthetic projects, against a running Mia:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_OUT=/tmp/lynxtone-layout node verify-lynxtone-layout.cjs
// The Arrangement dock and Studio → Keyboard place capture and practice on the left, the keys with the Tonal Axis
// directly above them in the centre, and the sound and performance controls on the right; a narrow keyboard section
// folds the sides to their heads above the keys. At every size the lowest keys stay above the dock's edge and the transport,
// held notes and the chord stay readable, musical input plays and releases, and a capture records.
// MIA_SIZES lists parent (screen) sizes; MIA_CHROME is the browser chrome taken from their height (default 87).
// MIA_REPORT=1 measures and records the checks without failing (the before half of a before/after comparison).
// It creates the projects "Layout empty <time>" and "Layout song <time>" in the running workspace.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const out = process.env.MIA_OUT || '';
const chrome = Number(process.env.MIA_CHROME ?? 87);
const theme = process.env.MIA_THEME || 'dark';
const reportOnly = process.env.MIA_REPORT === '1';
const parents = (process.env.MIA_SIZES || '1366x768,1920x1080,2048x1152,3440x1440,1024x768').split(',').map(s => s.split('x').map(Number));
const results = [], measurements = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok && !reportOnly) throw new Error(`${name} failed ${detail}`);
};

const LEFT = ['[data-kb=toggle]', '[data-kb=capture-start]'];
const LEFT_DOCK = ['[name=overdub-metronome]', '[name=overdub-loop]', '[name=overdub-count]', '[data-overdub=record]'];
const RIGHT = ['[data-kb-sound-menu] > summary', '[name=dynamics]', '[data-kb=sustain-latch]', '[data-kb-register-control=left]', '[data-kb-register-control=right]', '[name=gain]'];

function layout(scope) {
  const host = document.querySelector(scope);
  const surface = host.querySelector('[data-kb-surface]'), diagram = surface?.querySelector('[data-kb-diagram]'), axis = surface?.querySelector('[data-kb-axis]');
  const play = host.querySelector('.kb-play');
  const r = el => { const b = el.getBoundingClientRect(); return {x: Math.round(b.left), y: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height)}; };
  const scroller = host.id === 'creative-dock' ? host.querySelector('.creative-dock-body') : host.closest('.studio-page') || document.getElementById('view');
  const transport = document.querySelector('.transport');
  const bottom = Math.min(scroller.getBoundingClientRect().bottom, transport ? transport.getBoundingClientRect().top : innerHeight, innerHeight);
  const keys = [...diagram.querySelectorAll('[data-kb-key]')];
  const lowest = Math.max(...keys.map(k => k.getBoundingClientRect().bottom));
  const where = selectors => selectors.map(sel => { const el = host.querySelector(sel); return el && el.getClientRects().length ? {sel, ...r(el)} : {sel, missing: true}; });
  return {play: r(play), surface: r(surface), diagram: r(diagram), axis: r(axis), bottom: Math.round(bottom), lowest: Math.round(lowest),
    cut: keys.filter(k => k.getBoundingClientRect().bottom > bottom + 1).length, keys: keys.length,
    scroll: scroller.scrollTop, overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth};
}

async function main() {
  if (out) fs.mkdirSync(out, {recursive: true});
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const setup = await browser.newPage();
  const errors = [];
  const call = (page, operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token}, body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  await setup.goto(appURL);
  await setup.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
  const stamp = new Date().toISOString().slice(11, 19);
  const empty = (await call(setup, 'create', {title: `Layout empty ${stamp}`, kind: 'composition', schema_version: 2})).project;
  const song = (await call(setup, 'create', {title: `Layout song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 104})).project;
  const act = async (operation, args) => call(setup, operation, {project_id: song, revision: (await call(setup, 'composition_inspect', {project_id: song})).revision, ...args});
  for (const name of ['Intro', 'Verse', 'Chorus', 'Outro']) await act('section_append', {name, duration: 16});
  await setup.close();

  try {
    for (const [pw, ph] of parents) {
      const width = pw, height = ph - chrome, size = `${pw}x${ph}`;
      const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
      await context.addInitScript(value => { localStorage.setItem('mia:theme', JSON.stringify(value)); }, theme);
      const page = await context.newPage();
      page.on('pageerror', e => errors.push(`${size}: ${e.message}`));
      const probe = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaKeyboardProbe[name](...args), [name, args]);
      const settle = ms => page.waitForTimeout(ms);
      await page.goto(appURL);
      await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
      await page.evaluate(() => { localStorage.removeItem('mia:keyboard-settings'); localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:studio-layout'); localStorage.removeItem('mia:keyboard-sides'); });

      for (const [state, project, scope] of [['dock-song', song, '#creative-dock'], ['dock-empty', empty, '#creative-dock'], ['full-keyboard', song, '#keyboard-panel']]) {
        const label = `${size} ${state}`;
        if (scope === '#creative-dock') {
          await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
          await page.waitForSelector('#arrangement-scroll');
          await settle(500);
          if (!(await page.isVisible('#creative-dock [data-kb-surface]'))) await page.click('[data-action=creative-dock][data-value=keyboard]');
        } else {
          await page.goto(`${appURL}#studio?view=Keyboard&project=${project}`);
        }
        await page.waitForSelector(`${scope} [data-kb-surface] [data-kb-axis] .ta`, {timeout: 20000});
        await settle(600);
        const at = await page.evaluate(layout, scope);
        const placeOf = selectors => page.evaluate(([scope, selectors]) => {
          const host = document.querySelector(scope), surface = host.querySelector('[data-kb-surface]').getBoundingClientRect();
          const place = sel => {
            const el = host.querySelector(sel);
            if (!el || !el.getClientRects().length) return 'missing';
            const b = el.getBoundingClientRect();
            if (b.right <= surface.left + 1) return 'left'; if (b.left >= surface.right - 1) return 'right';
            if (b.bottom <= surface.top + 1) return 'above'; if (b.top >= surface.bottom - 1) return 'below'; return 'over';
          };
          return Object.fromEntries(selectors.map(s => [s, place(s)]));
        }, [scope, selectors]);
        const dockSong = state === 'dock-song';
        const left = dockSong ? [...LEFT, ...LEFT_DOCK] : LEFT;
        const sides = {left: await placeOf(left), right: await placeOf(RIGHT)};
        const narrow = at.play.w < 900;
        measurements[label] = {...at, sides, narrow};
        if (out) await page.screenshot({path: path.join(out, `${size}-${state}.png`)});

        check(`${label}: all ${at.keys} keys clear the dock edge and the transport`, at.cut === 0 && at.keys === 64, JSON.stringify({cut: at.cut, lowest: at.lowest, bottom: at.bottom}));
        check(`${label}: the Tonal Axis sits directly above the keys`, at.axis.b <= at.diagram.y + 2 && at.diagram.y - at.axis.b < 24, JSON.stringify({axis: at.axis, diagram: at.diagram}));
        check(`${label}: no horizontal page overflow`, at.overflowX <= 1, at.overflowX);
        if (!narrow) {
          check(`${label}: capture${dockSong ? ', click, loop and count-in' : ''} sit left of the keys`, Object.values(sides.left).every(p => p === 'left'), JSON.stringify(sides.left));
          check(`${label}: Instrument, velocity, sustain, registers and volume sit right of the keys`, Object.values(sides.right).every(p => p === 'right'), JSON.stringify(sides.right));
          const share = at.surface.w / at.play.w;
          measurements[label].centreShare = Math.round(share * 100);
          check(`${label}: the keys take the central share (50–75 % of the keyboard section)`, share >= 0.5 && share <= 0.78, Math.round(share * 100));
        } else {
          const heads = {...await placeOf(LEFT), ...await placeOf(['[data-kb-sound-menu] > summary'])};
          const bodies = {...await placeOf(left.filter(s => !LEFT.includes(s))), ...await placeOf(RIGHT.filter(s => !s.includes('sound-menu')))};
          check(`${label}: collapsed sides keep Musical keys, Capture and the Instrument above the keys`, Object.values(heads).every(p => p === 'above'), JSON.stringify(heads));
          check(`${label}: and fold the rest away`, Object.values(bodies).every(p => p === 'missing'), JSON.stringify(bodies));
          for (const side of dockSong ? ['play', 'sound'] : ['sound']) await page.click(`${scope} [data-kb=side][data-value=${side}]`);
          const opened = {...await placeOf(left), ...await placeOf(RIGHT)};
          measurements[label].opened = opened;
          if (out) await page.screenshot({path: path.join(out, `${size}-${state}-open.png`)});
          check(`${label}: opened, the sides show every control above the keys`, Object.values(opened).every(p => p === 'above'), JSON.stringify(opened));
          for (const side of dockSong ? ['play', 'sound'] : ['sound']) await page.click(`${scope} [data-kb=side][data-value=${side}]`);
          check(`${label}: and fold again`, Object.values(await placeOf(RIGHT.filter(s => !s.includes('sound-menu')))).every(p => p === 'missing'));
        }

        await page.click(`${scope} [data-kb=toggle]`);
        await page.waitForSelector(`${scope} [data-kb-mode=on]`);
        const actions = await probe('actions');
        const codes = ['Ri2', 'Rm2', 'Rr2'].map(id => actions[id].code), triad = ['Ri2', 'Rm2', 'Rr2'].map(id => actions[id].key);
        for (const code of codes) await page.keyboard.down(code);
        const held = await page.evaluate(scope => {
          const host = document.querySelector(scope), chord = host.querySelector('[data-kb-chord]'), text = host.querySelector('[data-kb-held]');
          const scroller = host.id === 'creative-dock' ? host.querySelector('.creative-dock-body') : host.closest('.studio-page') || document.getElementById('view');
          const visible = el => { if (!el) return false; const b = el.getBoundingClientRect(), s = scroller.getBoundingClientRect(); return b.height > 0 && b.top >= s.top - 1 && b.bottom <= Math.min(s.bottom, innerHeight) + 1; };
          return {chord: chord?.textContent || '', chordVisible: visible(chord), heldText: text?.textContent || '', heldVisible: visible(text)};
        }, scope);
        const notes = (await probe('held')).map(n => n.key).join();
        check(`${label}: three keys hold the C major triad, its chord and held notes visible`, notes === '60,64,67' && triad.join() === notes && held.chord === 'C' && held.chordVisible && held.heldVisible, JSON.stringify({notes, ...held}));
        for (const code of codes) await page.keyboard.up(code);
        await settle(350);
        check(`${label}: releasing the keys ends every note`, (await probe('held')).length === 0 && await probe('sounding') === 0);

        await page.click(`${scope} [data-kb=capture-start]`);
        await page.waitForSelector(`${scope} [data-kb-recording]`);
        await page.keyboard.down(codes[0]); await settle(120); await page.keyboard.up(codes[0]);
        await settle(120);
        await page.click(`${scope} [data-kb=capture-stop]`);
        await page.waitForFunction(() => !globalThis.miaKeyboardProbe.recording());
        const captured = await probe('capture');
        check(`${label}: a capture records the played note`, captured?.notes.length === 1 && captured.notes[0].key === triad[0], JSON.stringify(captured?.notes));
        await page.keyboard.press('Escape');
        if (scope === '#creative-dock') await page.evaluate(() => document.querySelector('#creative-dock [data-dock=close]')?.click());
      }
      await context.close();
    }
  } finally {
    await browser.close();
    const failed = results.filter(r => !r.ok);
    const report = {reportOnly, chrome, theme, results, measurements, errors};
    if (out) fs.writeFileSync(path.join(out, 'lynxtone-layout.json'), JSON.stringify(report, null, 1));
    for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok ? '' : ` ${r.detail}`}`);
    console.log(`${results.length - failed.length}/${results.length} checks passed${errors.length ? `; page errors: ${errors.join(' | ')}` : ''}`);
    if (!reportOnly && (failed.length || errors.length)) process.exitCode = 1;
  }
}

main().catch(error => { console.error(error); process.exit(1); });
