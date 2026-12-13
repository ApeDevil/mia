// SPDX-License-Identifier: GPL-3.0-or-later
// Project-first workspace (#27) browser check: Projects as the starting workspace, the retired #home route,
// the one title-first New Project dialog from Projects and Studio, cancellation, invalid and conflicting input,
// double submission, switching between projects, Back/Forward, and the compact full-width header (no horizontal
// overflow, every required control inside the viewport, the narrow navigation menu).
// Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1280x720 MIA_THEME=dark node verify-project-entry.cjs
// It creates projects titled "Entry <width> <theme> …"; use a disposable checkout. Prints the usable workspace size.
// Screenshots (MIA_SCREENSHOTS) are private review material: keep them under ignored reports.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x720').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const label = `Entry ${width} ${theme}`;
const results = [], measurements = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await page.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of 400/.test(message.text())) errors.push(message.text()); });
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `entry-${width}x${height}-${theme}-${name}.png`)});
  };
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const projects = () => call('projects');
  const hash = () => page.evaluate(() => location.hash);
  const activeId = () => page.evaluate(() => new URLSearchParams(location.hash.split('?')[1]).get('project'));
  const narrow = width <= 880;
  const dialogOpen = () => page.evaluate(() => document.getElementById('new-project-dialog').open);
  const focused = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.name || document.activeElement?.tagName);
  const visibleInViewport = selector => page.evaluate(([selector, width]) => {
    const node = document.querySelector(selector);
    if (!node) return false;
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= width + .5;
  }, [selector, width]);
  const noOverflow = () => page.evaluate(() => {
    const header = document.querySelector('.app-header');
    return document.documentElement.scrollWidth <= innerWidth && header.scrollWidth <= header.clientWidth + 1;
  });
  const go = async destination => {
    if (narrow) { await page.click('#nav-toggle'); await page.waitForSelector('#nav button', {state: 'visible'}); }
    await page.click(`#nav [data-value=${destination}]`);
  };
  const createThrough = async (title, settings = {}) => {
    await page.click('#new-project');
    await page.waitForFunction(() => document.getElementById('new-project-dialog').open);
    await page.fill('#new-project-name', title);
    if (Object.keys(settings).length) await page.click('#new-project-form .project-settings summary');
    for (const [name, value] of Object.entries(settings)) {
      const field = page.locator(`#new-project-form [name=${name}]`);
      if (await field.evaluate(node => node.tagName === 'SELECT')) await field.selectOption(value); else await field.fill(value);
    }
  };
  try {
    // ---- Default entry: Projects, under its own address, without a Home destination.
    await page.goto(appURL);
    await page.waitForSelector('#project-search, .projects-empty');
    check('the default route opens Projects', await hash() === '#projects', await hash());
    check('Projects is the current destination', await page.locator('#nav [aria-current=page]').getAttribute('data-value') === 'Projects');
    const destinations = await page.locator('#nav button').evaluateAll(nodes => nodes.map(node => node.dataset.value));
    check('the destinations are Projects, Studio, Library, Lab, Academy and Masters', destinations.join() === 'Projects,Studio,Library,Lab,Academy,Masters', destinations);
    check('every destination has an accessible name', await page.locator('#nav button').evaluateAll(nodes =>
      nodes.every(node => node.textContent.trim() === node.dataset.value)));
    check('the brand links to Projects', await page.locator('.brand').getAttribute('href') === '#projects');
    check('the header is compact', (await page.locator('.app-header').boundingBox()).height <= 41);
    check('the shell does not overflow horizontally', await noOverflow());
    for (const control of ['#new-project', '#theme-toggle', '.brand'])
      check(`${control} is inside the viewport`, await visibleInViewport(control));
    check(narrow ? 'the menu button is shown' : 'the menu button is hidden on wide viewports',
      await page.locator('#nav-toggle').isVisible() === narrow);
    check(narrow ? 'the closed menu hides the destinations' : 'the destinations are visible in the header',
      await page.locator('#nav [data-value=Studio]').isVisible() === !narrow);
    const box = await page.locator('#view').boundingBox();
    measurements.projects_workspace = {width: Math.round(box.width), height: Math.round(box.height)};
    await shot('projects');

    // ---- The retired #home route resolves to Projects; Back does not land on a Home page.
    await page.goto(`${appURL}#home`);
    await page.waitForFunction(() => location.hash === '#projects');
    check('#home resolves to Projects', await page.locator('#nav [aria-current=page]').getAttribute('data-value') === 'Projects');
    check('no Home heading remains', await page.locator('h1', {hasText: /^Home$/}).count() === 0);

    // ---- Narrow menu: opens, navigates, closes, and Escape returns focus.
    if (narrow) {
      await page.click('#nav-toggle');
      check('the menu opens', await page.locator('#nav-toggle').getAttribute('aria-expanded') === 'true' && await page.locator('#nav [data-value=Library]').isVisible());
      await page.keyboard.press('Escape');
      check('Escape closes the menu and returns focus', await page.locator('#nav-toggle').getAttribute('aria-expanded') === 'false' && await focused() === 'nav-toggle');
      await go('Library');
      await page.waitForFunction(() => location.hash.startsWith('#library'));
      check('a menu choice navigates and closes the menu', !await page.locator('#nav [data-value=Library]').isVisible());
      await go('Projects');
      await page.waitForSelector('#project-search, .projects-empty');
    }

    // ---- Dialog from Projects: focus, Escape, Cancel; nothing changes.
    const before = await projects();
    const route = await hash();
    await page.click('#new-project');
    check('the dialog opens', await dialogOpen());
    check('the title is focused', await focused() === 'new-project-name');
    check('settings start collapsed', !await page.locator('#new-project-form .project-settings').evaluate(node => node.open));
    check('the defaults are v2 at 96 BPM', await page.locator('#new-project-form [name=schema_version]').inputValue() === '2' &&
      await page.locator('#new-project-form [name=tempo]').inputValue() === '96');
    await shot('dialog');
    await page.fill('#new-project-name', 'Should not exist');
    await page.keyboard.press('Escape');
    check('Escape closes the dialog', !await dialogOpen());
    check('focus returns to New Project', await focused() === 'new-project');
    await page.click('#new-project');
    check('the dialog opens empty again', await page.locator('#new-project-name').inputValue() === '');
    await page.fill('#new-project-name', 'Should not exist');
    await page.click('#new-project-cancel');
    check('Cancel closes the dialog', !await dialogOpen());
    check('cancelling leaves route and projects unchanged', await hash() === route && (await projects()).length === before.length);

    // ---- Invalid and conflicting input keep the dialog open and change nothing.
    await page.click('#new-project');
    await page.keyboard.press('Enter');
    check('an empty title is refused in the dialog', await dialogOpen() && /title/i.test(await page.locator('#new-project-error').innerText()));
    await page.click('#new-project-cancel');
    await createThrough(`${label} invalid`, {tempo: '10'});
    await page.click('#new-project-submit');
    check('an out-of-range tempo is refused', await dialogOpen() && /tempo/i.test(await page.locator('#new-project-error').innerText()) && await focused() === 'tempo');
    await page.click('#new-project-cancel');
    if (before.length) {
      await createThrough(`${label} conflict`, {id: before[0].id});
      await page.click('#new-project-submit');
      await page.waitForFunction(() => document.getElementById('new-project-error').textContent);
      check('an existing project ID is refused by Core', await dialogOpen() && /duplicate/i.test(await page.locator('#new-project-error').innerText()),
        await page.locator('#new-project-error').innerText());
      await page.click('#new-project-cancel');
    }
    check('refused input created nothing', (await projects()).length === before.length && await hash() === route);

    // ---- Title-only creation with Enter opens the new project's empty Arrangement.
    const titleOnly = `${label} first`;
    await page.click('#new-project');
    await page.fill('#new-project-name', titleOnly);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => location.hash.startsWith('#studio?view=Arrangement'));
    await page.waitForSelector('#arrangement-scroll, .arrangement-grid, .studio-center');
    const first = (await projects()).find(p => !before.some(old => old.id === p.id));
    check('a title-only project was created', Boolean(first), JSON.stringify(await projects()));
    check('the new project is active in Studio', (await hash()).includes(`project=${encodeURIComponent(first.id)}`) &&
      (await page.locator('#context strong').innerText()) === titleOnly, await hash());
    const firstDetail = await call('project', {project_id: first.id});
    check('the draft is an empty v2 score at 96 BPM', firstDetail.project.schema_version === 2 && firstDetail.project.tempo === 96 &&
      firstDetail.project.tracks.length === 0 && firstDetail.project.revision === 1);
    check('the dialog is closed after creation', !await dialogOpen());
    check('the shell does not overflow in Studio', await noOverflow());
    for (const control of ['#new-project', '#theme-toggle', '#inspector-toggle', '#resources-toggle', '#editor-toggle', '#project'])
      check(`${control} is reachable in Studio`, await visibleInViewport(control));
    const studioBox = await page.locator('#view').boundingBox();
    measurements.studio_workspace = {width: Math.round(studioBox.width), height: Math.round(studioBox.height)};
    await shot('studio-new');

    // ---- From Studio, with settings; a double submission creates one project.
    const fromStudio = `${label} second`;
    await createThrough(fromStudio, {tempo: '120'});
    await page.evaluate(() => { const form = document.getElementById('new-project-form'); form.requestSubmit(); form.requestSubmit(); });
    await page.waitForFunction(id => location.hash.includes('project=') && !location.hash.includes(`project=${id}`), encodeURIComponent(first.id));
    await page.waitForSelector('.studio-center');
    const created = (await projects()).filter(p => !before.some(old => old.id === p.id));
    const second = created.find(p => p.id !== first.id);
    check('a double submission created exactly one project', created.length === 2, created.map(p => p.id));
    check('the Studio-created project uses its settings', (await call('project', {project_id: second.id})).project.tempo === 120);
    check('the previous project is intact', (await call('project', {project_id: first.id})).project.revision === 1);

    // ---- Equal titles are allowed and receive distinct IDs.
    await go('Projects');
    await page.waitForSelector('#project-search');
    const sameTitle = (await projects()).filter(p => p.title === titleOnly).length;
    await createThrough(titleOnly);
    await page.click('#new-project-submit');
    await page.waitForFunction(() => location.hash.startsWith('#studio'));
    const all = await projects();
    check('an equal title gets its own project', all.filter(p => p.title === titleOnly).length === sameTitle + 1 && new Set(all.map(p => p.id)).size === all.length);

    // ---- Switching between old and new projects, and Back/Forward.
    await page.selectOption('#project', first.id);
    await page.waitForFunction(id => location.hash.includes(`project=${id}`), encodeURIComponent(first.id));
    check('the project selector switches to the earlier project', (await page.locator('#context strong').innerText()) === titleOnly);
    const afterSwitch = await hash();
    await page.goBack();
    await page.waitForFunction(value => location.hash !== value, afterSwitch);
    check('Back returns to the previous project', await activeId() !== first.id && Boolean(await activeId()), await hash());
    await page.goForward();
    await page.waitForFunction(value => location.hash === value, afterSwitch);
    await page.waitForSelector('.studio-center');
    check('Forward restores the switched project', (await page.locator('#context strong').innerText()) === titleOnly);
    await go('Projects');
    await page.waitForSelector('#project-search');
    check('Projects offers to continue the active project', (await page.locator('.continue-strip strong').innerText()) === titleOnly);
    await go('Studio');
    await page.waitForSelector('.studio-center');
    check('Studio returns to the same project', await activeId() === first.id, await hash());

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    console.log(JSON.stringify({viewport: `${width}x${height}`, theme, measurements, results}, null, 1));
    await browser.close();
  }
  if (results.some(r => !r.ok)) process.exit(1);
}
main().catch(error => { console.error(error.message); console.log(JSON.stringify({results}, null, 1)); process.exit(1); });
