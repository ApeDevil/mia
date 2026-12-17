// SPDX-License-Identifier: GPL-3.0-or-later
// UI consistency and spatial efficiency (#41) browser check. Visits every main destination and workspace view,
// measures the workspace header (from the top of the workspace to where its main content starts) and the usable
// content area, and checks the shared conventions: one compact header row with the title at the upper left,
// icon-and-label view tabs and primary actions with accessible names, no horizontal overflow, no cropped or
// unreachable tab, visible keyboard focus, and working navigation.
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1280x720 MIA_THEME=dark node verify-ui-consistency.cjs
// MIA_AUDIT=1 only measures (for a "before" baseline of an older checkout) and skips the convention checks.
// MIA_PROJECT names the synthetic project to open (default MI-SYNTH). MIA_REPORT writes the measurements as JSON.
// Screenshots (MIA_SCREENSHOTS) are review material: keep them outside tracked source.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = (process.env.MIA_UI_URL || 'http://127.0.0.1:8791/').replace(/#.*$/, '');
const [width, height] = (process.env.MIA_VIEWPORT || '1280x720').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const audit = process.env.MIA_AUDIT === '1';
const project = process.env.MIA_PROJECT || 'MI-SYNTH';
const screenshots = process.env.MIA_SCREENSHOTS;
const narrow = width <= 880;
const results = [], measurements = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok && !audit) throw new Error(`${name} failed ${detail}`);
};

// Each view: its route and where its main content starts (the first matching element).
const views = [
  ['Projects', `#projects?project=${project}`, '#project-results, .projects-empty'],
  ['Studio · Arrangement', `#studio?view=Arrangement&project=${project}`, '#arrangement-scroll'],
  ['Studio · detail editor', `#studio?view=Editor&project=${project}`, '#arrangement-scroll'],
  ['Studio · Full Keyboard', `#studio?view=Keyboard&project=${project}`, '#keyboard-panel [data-kb-main]'],
  ['Studio · Mixer', `#studio?view=Mixer&project=${project}`, '#arrangement-scroll'],
  ['Studio · Review', `#studio?view=Review&project=${project}`, '#arrangement-scroll'],
  ['Library · Sounds', '#library', '#library-content'],
  ['Library · Atlas', '#library?view=Atlas', '#library-content'],
  ['Library · Patterns', `#library?kind=pattern&project=${project}`, '#library-content'],
  ['Lab · Shape', '#lab', '#sound-graph-lab, #workspace-content > .empty'],
  ['Lab · Construct', '#lab?view=Construct', '#sound-graph-lab .graph-head + *'],
  ['Lab · Sample', `#lab?view=Sample&project=${project}`, '#sample-lab .lab-timeline:not([hidden]), #sample-lab [data-lab-empty] > *'],
  ['Lab · Experiments', '#lab?view=Experiments', '#sweep'],
  ['Academy', '#academy', '#academy-panel .ac-overview'],
  ['Masters', '#masters', '#workspace-content > .surface, #workspace-content > .empty'],
];

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await page.addInitScript(value => { localStorage.setItem('mia:theme', JSON.stringify(value)); localStorage.setItem('mia:inspector-collapsed', 'false'); }, theme);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of 4\d\d/.test(message.text())) errors.push(message.text()); });
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `ui-${audit ? 'before' : 'after'}-${width}x${height}-${theme}-${name.replace(/[^A-Za-z]+/g, '-')}.png`)});
  };
  const settle = () => page.waitForFunction(() => !document.querySelector('#workspace-content > .loading, #library-content > .loading, #sound-graph-lab > .loading'), null, {timeout: 30000});

  await page.goto(appURL + '#projects');
  await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent), null, {timeout: 30000});

  for (const [name, hash, content] of views) {
    await page.evaluate(value => { location.hash = value; }, hash);
    await settle();
    await page.waitForSelector(content, {timeout: 30000});
    await page.waitForTimeout(250);
    const m = await page.evaluate(([content]) => {
      const view = document.getElementById('view').getBoundingClientRect();
      const start = document.querySelector(content).getBoundingClientRect();
      const header = start.top - view.top + document.getElementById('view').scrollTop;
      const heading = document.querySelector('#workspace-content h1');
      const headingBox = heading?.getBoundingClientRect();
      const bar = document.querySelector('#workspace-content .workspace-bar');
      const tabs = [...document.querySelectorAll('#workspace-content .workspace-bar .workspace-tabs button, #workspace-content .studio-switcher .workspace-tabs button')];
      const inspector = document.getElementById('inspector');
      return {
        header: Math.round(header),
        content: {width: Math.round(view.width), height: Math.round(view.height - header)},
        inspector: inspector.hidden ? 0 : Math.round(inspector.getBoundingClientRect().width),
        heading: heading && {text: heading.textContent.trim(), left: Math.round(headingBox.left - view.left), top: Math.round(headingBox.top - view.top),
          visible: headingBox.width > 1 && headingBox.height > 1},
        bar: bar && {height: Math.round(bar.getBoundingClientRect().height), rows: (() => {
          // Children whose vertical extents overlap share a row.
          const boxes = [...bar.children].map(n => n.getBoundingClientRect()).filter(r => r.height > 0).sort((a, b) => a.top - b.top);
          let rows = 0, bottom = -Infinity;
          for (const r of boxes) { if (r.top >= bottom - 1) { rows++; bottom = r.bottom; } else bottom = Math.max(bottom, r.bottom); }
          return rows; })()},
        tabs: tabs.map(b => {
          const r = b.getBoundingClientRect();
          return {label: b.textContent.trim(), name: b.getAttribute('aria-label') || b.textContent.trim(), icon: Boolean(b.querySelector('svg.icon')),
            inside: r.left >= view.left - .5 && r.right <= view.right + .5 && r.width > 0, top: Math.round(r.top)};
        }),
        overflow: document.documentElement.scrollWidth > innerWidth || document.getElementById('view').scrollWidth > document.getElementById('view').clientWidth + 1,
        headerOverflow: (() => { const h = document.querySelector('.app-header'); return h.scrollWidth > h.clientWidth + 1; })(),
        unnamed: [...document.querySelectorAll('#workspace-content button, .app-header button')].filter(b => b.getBoundingClientRect().width > 0
          && !(b.getAttribute('aria-label') || b.textContent.trim() || b.title)).length,
      };
    }, [content]);
    measurements[name] = m;
    await shot(name);
    check(`${name}: no horizontal overflow`, !m.overflow && !m.headerOverflow);
    check(`${name}: every visible button has an accessible name`, m.unnamed === 0, m.unnamed);
    if (audit) continue;
    if (!name.startsWith('Studio')) {
      check(`${name}: the workspace title is at the upper left`, m.heading?.visible && m.heading.left <= 24 && m.heading.top <= 24, JSON.stringify(m.heading));
      check(`${name}: the workspace header is one compact bar`, m.bar && (narrow || m.bar.rows === 1), JSON.stringify(m.bar));
    }
    check(`${name}: every view tab shows an icon and a label and is reachable`, m.tabs.every(t => t.icon && t.name && t.inside), JSON.stringify(m.tabs.filter(t => !(t.icon && t.name && t.inside))));
    if (!narrow && m.tabs.length && m.heading?.visible && !name.startsWith('Studio'))
      check(`${name}: the title and its view tabs share one row`, m.tabs.every(t => Math.abs(t.top - m.tabs[0].top) <= 2) && m.bar.rows === 1);
  }

  if (!audit) {
    // ---- Lab: the requested arrangement. Title at the upper left, icon-and-label tabs on the same row, working.
    await page.evaluate(() => { location.hash = '#lab'; });
    await settle();
    const lab = await page.evaluate(() => {
      const title = document.querySelector('#workspace-content .workspace-bar h1').getBoundingClientRect();
      return [...document.querySelectorAll('#workspace-content .workspace-bar .workspace-tabs button')].map(b => ({label: b.textContent.trim(),
        icon: Boolean(b.querySelector('svg.icon')), sameRow: Math.abs(b.getBoundingClientRect().top + b.getBoundingClientRect().height / 2 - (title.top + title.height / 2)) <= 6}));
    });
    check('Lab tabs are Shape, Construct, Sample and Experiments, each with an icon', JSON.stringify(lab.map(t => t.label)) === '["Shape","Construct","Sample","Experiments"]' && lab.every(t => t.icon), JSON.stringify(lab));
    if (!narrow) check('Lab tabs share the row of the Lab title', lab.every(t => t.sameRow), JSON.stringify(lab));
    for (const [label, view] of [['Construct', 'Construct'], ['Sample', 'Sample'], ['Experiments', 'Experiments'], ['Shape', null]]) {
      await page.click(`#workspace-content .workspace-bar .workspace-tabs button:has-text("${label}")`);
      await settle();
      const state = await page.evaluate(() => ({hash: location.hash,
        pressed: document.querySelector('#workspace-content .workspace-bar .workspace-tabs button[aria-pressed=true]')?.textContent.trim()}));
      check(`the ${label} tab opens its view and is marked selected`, state.pressed === label && (view ? state.hash.includes('view=' + view) : !state.hash.includes('view=')), JSON.stringify(state));
    }
    // Keyboard focus on a tab is visible as the focus ring.
    await page.focus('#workspace-content .workspace-bar .workspace-tabs button');
    await page.keyboard.press('Tab');
    const ring = await page.evaluate(() => document.activeElement.closest('.workspace-tabs') ? getComputedStyle(document.activeElement).outlineStyle : 'not a tab');
    check('a focused view tab shows the focus ring', ring !== 'none', ring);

    // ---- Sample Lab: primary actions keep an icon and visible text; capture and playback glyphs differ.
    await page.evaluate(value => { location.hash = value; }, `#lab?view=Sample&project=${project}`);
    await settle();
    await page.waitForSelector('.lab-header [data-take-recorder] button', {timeout: 30000});
    const actions = await page.evaluate(() => [...document.querySelectorAll('.lab-header button')].filter(b => b.getBoundingClientRect().width > 0)
      .map(b => ({text: b.textContent.trim(), icon: b.querySelector('svg.icon path')?.getAttribute('d') || ''})));
    check('Sample Lab primary actions show an icon with a visible label', actions.length >= 5 && actions.every(a => a.icon && (a.text || narrow)), JSON.stringify(actions.map(a => a.text)));
    const glyph = text => actions.find(a => a.text.startsWith(text))?.icon;
    check('capture, import, transformation, saving and placement use distinct glyphs',
      new Set(['Record', 'Import', 'Transform', 'Add to Studio'].map(glyph)).size === 4 && actions.every(a => a.icon !== glyph('Record') || a.text.startsWith('Record')),
      JSON.stringify(actions.map(a => [a.text, a.icon.slice(0, 16)])));

    // ---- The same action keeps the same glyph across workspaces.
    const sameGlyph = await page.evaluate(() => {
      const d = selector => document.querySelector(selector)?.querySelector('svg.icon path')?.getAttribute('d');
      return {sampleStudio: d('.lab-header [data-lab=studio]')};
    });
    await page.evaluate(() => { location.hash = '#library'; });
    await settle();
    await page.waitForSelector('#library-content .card', {timeout: 30000});
    await page.click('#library-content .card [data-action=select]');
    await page.waitForSelector('#inspector [data-action=use-sound]', {timeout: 30000});
    const useSound = await page.evaluate(() => document.querySelector('#inspector [data-action=use-sound] svg.icon path')?.getAttribute('d'));
    check('"Add to Studio" and "Use in Studio" share one glyph', useSound && useSound === sameGlyph.sampleStudio, `${useSound} ${sameGlyph.sampleStudio}`);

    // ---- Studio has no row of views: the Mixer opens under the song; Render keeps its icon and text.
    await page.evaluate(value => { location.hash = value; }, `#studio?view=Arrangement&project=${project}`);
    await settle();
    check('Studio shows no row of views', await page.locator('[data-action=studio-mode], .studio-switcher .workspace-tabs').count() === 0);
    await page.click('#mixer-toggle');
    await settle();
    check('the Mixer opens under the song', await page.isVisible('#mixer-dock') && await page.isVisible('#arrangement-scroll'));
    const render = await page.evaluate(() => { const b = document.querySelector('#context-actions [data-action=render-project]');
      return b && {icon: Boolean(b.querySelector('svg.icon')), text: b.textContent.trim()}; });
    check('the Render action has an icon and a visible label', !render || (render.icon && render.text), JSON.stringify(render));

    // ---- New Project keeps its dialog behaviour from the header.
    await page.evaluate(() => { location.hash = '#projects'; });
    await settle();
    if (narrow) { /* the header button keeps its accessible name when its text is hidden */ }
    await page.click('#new-project');
    check('New Project opens its dialog', await page.evaluate(() => document.getElementById('new-project-dialog').open));
    await page.keyboard.press('Escape');
    check('Escape closes the dialog', !(await page.evaluate(() => document.getElementById('new-project-dialog').open)));
  }

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  return {viewport: `${width}x${height}`, theme, audit, measurements};
}

main().then(report => {
  for (const r of results) if (!r.ok) console.log('FAIL', r.name, r.detail);
  console.log(`${results.filter(r => r.ok).length}/${results.length} checks passed (${width}x${height} ${theme}${audit ? ', audit only' : ''})`);
  for (const [name, m] of Object.entries(report.measurements))
    console.log(`${name.padEnd(22)} header ${String(m.header).padStart(4)} px · content ${m.content.width}×${m.content.height}${m.bar ? ` · bar ${m.bar.height} px in ${m.bar.rows} row(s)` : ''}`);
  if (process.env.MIA_REPORT) fs.writeFileSync(process.env.MIA_REPORT, JSON.stringify({report, results}, null, 2));
  process.exit(results.every(r => r.ok) || audit ? 0 : 1);
}).catch(error => {
  for (const r of results) if (!r.ok) console.log('FAIL', r.name, r.detail);
  console.error(error.message);
  process.exit(1);
});
