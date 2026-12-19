// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker's Input: the LYNXtone under the circle plays each Part from its finger (home key Hit, the key above
// Accent) and, with Record on while the loop plays, writes each hit on the nearest step of its Part. Run:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1600x1000 node verify-beat-input.cjs
// It creates one project titled "Input <time>". MIA_SCREENSHOTS=DIR saves the dock.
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

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => { try { localStorage.setItem('mia:theme', JSON.stringify(value)); localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:input-open:beats'); } catch {} }, theme);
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
  const I = '#creative-dock [data-tool-input=beats]';
  const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
  const input = () => beats('input');
  const settle = (ms = 150) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#creative-dock').screenshot({path: path.join(screenshots, `beat-input-${width}x${height}-${theme}-${name}.png`)});
  };
  const codeOf = async keyId => Object.entries((await input()).codes).find(([, id]) => id === keyId)?.[0];
  const struck = async () => (await input()).struck;

  let project = '';
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Input ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-beat-settings]`);
    await page.waitForSelector(`${I} [data-input-surface] [data-kb-diagram]`);

    const layout = await page.evaluate(([B, I]) => {
      const tool = document.querySelector(B).closest('[data-beat-body]').getBoundingClientRect(), panel = document.querySelector(I).getBoundingClientRect();
      const device = document.querySelector(`${I} [data-input-device]`);
      return {toolBottom: tool.bottom, inputTop: panel.top, inputHeight: panel.height, device: device?.dataset.inputDevice, label: device?.textContent.trim(),
        listen: document.querySelector(`${I} [data-input=listen]`).getAttribute('aria-pressed')};
    }, [B, I]);
    check('the Input sits under the Beat Maker and names its device, LYNXtone, with its keys off', layout.inputTop >= layout.toolBottom - 1 && layout.inputHeight > 60
      && layout.device === 'lynxtone' && layout.label === 'LYNXtone' && layout.listen === 'false', JSON.stringify(layout));

    let state = await input();
    check('one Part gives one finger on each hand: home Hit, above Accent', Object.keys(state.assigned).length === 4
      && state.assigned.Ri2?.part === 0 && state.assigned.Ri2.stroke === 'hit' && state.assigned.Ri1?.stroke === 'accent' && state.assigned.Li2?.part === 0, JSON.stringify(state.assigned));
    await page.click(`${B} [data-beat=add-ring]`);
    await page.click(`${B} [data-beat=add-ring]`);
    await settle();
    state = await input();
    const keyText = await page.evaluate(I => [...document.querySelectorAll(`${I} [data-kb-key].input`)].map(node => [node.dataset.kbKey, node.querySelector('.kb-note').textContent]), I);
    check('three Parts take index, middle and ring fingers, and each key shows its Part number', Object.keys(state.assigned).length === 12
      && state.assigned.Rm2?.part === 1 && state.assigned.Rr1?.part === 2 && keyText.length === 12 && keyText.find(([id]) => id === 'Rm2')?.[1] === '2', JSON.stringify(keyText));

    const pointerBefore = (await struck()).length;
    await page.click(`${I} [data-kb-key="Rm2"]`);
    await settle();
    let hits = await struck();
    check('a click on a key plays its Part at once and writes nothing', hits.length === pointerBefore + 1 && hits.at(-1).part === 1 && hits.at(-1).stroke === 'hit', JSON.stringify(hits));

    const draw = await codeOf('Rm1');
    await page.click(`${I} [data-input=listen]`);
    await settle();
    check('Keys on takes the keyboard', (await input()).listening === true);
    const before = JSON.stringify(await beats('rhythm'));
    await page.keyboard.press(draw);
    await page.keyboard.press(await codeOf('Ri2'));
    await settle();
    hits = await struck();
    check('with keys on, each key plays its Part and no Beat Maker shortcut fires', hits.at(-2).part === 1 && hits.at(-2).stroke === 'accent' && hits.at(-1).part === 0
      && await beats('tool') === 'select' && JSON.stringify(await beats('rhythm')) === before, JSON.stringify({draw, hits: hits.slice(-2), tool: await beats('tool')}));
    await shot('keys-on');

    await page.click(`${I} [data-input=record]`);
    await settle();
    check('Record without the loop writes nothing', (await input()).recording === true && (await page.keyboard.press(await codeOf('Rr2')), await settle(), JSON.stringify(await beats('rhythm')) === before));
    await page.click(`${I} [data-input=loop]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing());
    await settle(400);
    const middle = await codeOf('Rm2');
    const recorded = [];
    for (let n = 0; n < 3; n++) {
      await page.waitForTimeout(170 + 90 * n);
      const fraction = await page.evaluate(() => globalThis.miaDockProbe.beats.phase().fraction);
      await page.keyboard.press(middle);
      recorded.push(fraction);
      await settle(60);
    }
    await settle(200);
    const rhythm = await beats('rhythm'), part = rhythm.rings[1], steps = part.steps;
    const near = recorded.map(fraction => Math.round(fraction * steps) % steps);
    const struckSteps = part.cells.map((cell, i) => cell !== 'rest' ? i : -1).filter(i => i >= 0);
    check('Record writes each hit on the nearest step of its Part while the loop plays', near.every(step => struckSteps.some(s => Math.min(Math.abs(s - step), steps - Math.abs(s - step)) <= 1))
      && struckSteps.length >= 1, JSON.stringify({recorded, near, cells: part.cells}));
    const history = await beats('stepHistory');
    check('each recorded hit is one step edit that Undo takes back', history.undo.some(entry => entry.text.startsWith('Recorded Part 2')), JSON.stringify(history));
    const report = await beats('player');
    check('a hit never leaves the loop playing a step twice', report && report.doubled === 0, JSON.stringify(report));
    await shot('recording');
    await page.click(`${I} [data-input=loop]`);
    await page.waitForFunction(() => !globalThis.miaDockProbe.beats.playing());

    await page.keyboard.press('Escape');
    await settle();
    check('Esc leaves the keys', (await input()).listening === false);

    await page.click(`${I} [data-input=fold]`);
    await settle();
    const folded = await page.evaluate(I => ({surface: Boolean(document.querySelector(`${I} [data-input-surface]`)), stored: localStorage.getItem('mia:input-open:beats')}), I);
    check('folding hides the keys and is remembered', !folded.surface && folded.stored === 'false', JSON.stringify(folded));
    await page.click(`${I} [data-input=fold]`);

    check('no page errors', errors.length === 0, errors.join('\n'));
  } finally {
    await browser.close();
    console.log(JSON.stringify({ok: results.every(r => r.ok), checks: results.length, project, results}, null, 1));
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
