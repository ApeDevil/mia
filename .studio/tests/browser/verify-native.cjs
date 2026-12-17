// SPDX-License-Identifier: GPL-3.0-or-later
// Native Graph Instruments (0.13) browser check: construct a version-2 graph in Lab with typed signal lines and
// scope outlines, render its offline preview, save it, create a native Instrument, then assign, inspect and audition
// it offline in Studio. Run against a disposable workspace whose only project is the synthetic MI-SYNTH fixture
// (tests/browser/install_mi_synth.py):
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1280x720 MIA_THEME=light node verify-native.cjs
// The check saves a graph and an Instrument, so reinstall the fixture before each run.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x720').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const graphId = process.env.MIA_GRAPH_ID || `native-${width}-${theme}`;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await page.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const errors = [];
  let expectedRefusal = false;   // the deliberate stereo refusal answers 400 with its reason
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && !(expectedRefusal && message.text().includes('status of 400'))) errors.push(message.text());
  });
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `native-${width}x${height}-${theme}-${name}.png`)});
  };
  const noHorizontalOverflow = async label => {
    const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    check(`${label}: no horizontal page overflow`, scroll <= inner, `${scroll} > ${inner}`);
  };
  const waitNotice = async text => page.waitForFunction(value => value.split('|').some(part =>
    document.getElementById('notice')?.textContent.includes(part)),
    text, {timeout: 120000}).catch(async error => {
    throw new Error(`waiting for "${text}": ${await page.locator('#notice').innerText().catch(() => '')} ${error.message}`);
  });
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));

    // ---- Lab: a native graph with typed lines and scope outlines.
    await page.click('#nav [data-value=Lab]');
    await page.click('[data-action=nav][data-value=Construct]');
    const lab = page.locator('#sound-graph-lab');
    await lab.locator('select[name=owner]').selectOption('MI-SYNTH');
    await lab.locator('select[name=saved]').waitFor();        // the project's graphs have loaded
    await lab.locator('select[name=contract]').selectOption('2');
    await lab.locator('.graph-node.input').first().waitFor();
    check('native starter shows musical inputs', await lab.locator('.graph-node.input').count() === 2);
    check('legend names the signal line patterns', (await lab.locator('.graph-legend').innerText()).includes('dotted gate'));
    await lab.locator('[data-graph-action=validate]').click();
    await waitNotice('playable');
    check('validated nodes show their scope', await lab.locator('.graph-node.scope-voice').count() >= 4);
    check('scope outlines are explained', (await lab.locator('.graph-legend').innerText()).includes('per voice'));
    await lab.locator('select[name=channels]').selectOption('2');
    expectedRefusal = true;
    await lab.locator('[data-graph-action=validate]').click();
    await waitNotice('needs stereo');
    expectedRefusal = false;
    check('a mono output in a stereo graph is refused with a reason', true);
    await lab.locator('[data-graph-action=undo]').click();
    await lab.locator('[data-graph-action=render]').click();
    await waitNotice('Graph preview ready');
    const preview = await lab.locator('.graph-preview').innerText();
    check('preview is labelled offline, not real-time', preview.includes('not real-time'));
    check('preview reports a measured peak', /Peak 0\.\d{3}/.test(preview), preview.slice(0, 300));
    await noHorizontalOverflow('Lab Construct');
    await shot('lab');
    await lab.locator('input[name=graph_id]').fill(graphId);
    await lab.locator('input[name=name]').fill('Native lead');
    await lab.locator('form[data-graph-form=save] button').click();
    await waitNotice('Saved graph revision');
    await lab.locator('.graph-resources summary').click();
    await lab.locator('input[name=instrument_name]').fill(`Instrument ${graphId}`);
    await lab.locator('form[data-graph-form=native-instrument] button').click();
    await waitNotice('Native Instrument created');

    // ---- Studio: the native Instrument's inspector, assignment and an offline audition.
    await page.click('#nav [data-value=Studio]');
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Editor');
    const panel = page.locator('details.graph-instruments');
    await panel.waitFor();
    if (!(await panel.evaluate(node => node.open))) await panel.locator('summary').first().click();
    const picker = panel.locator('select[name=graph_instrument_picker]');
    const option = await picker.locator('option', {hasText: `Instrument ${graphId}`}).getAttribute('value');
    await picker.selectOption(option);
    const native = page.locator('details.native-instrument');
    await native.waitFor();
    const facts = await native.innerText();
    check('inspector shows the exact graph pin', facts.includes(graphId) && facts.includes('MI-SYNTH'));
    check('inspector states the voice policy', facts.includes('refuses at capacity'));
    check('audition is labelled offline', facts.includes('not real-time'));
    const assign = page.locator('form[data-instrument-form=assign]');
    const track = await assign.locator('select[name=track_id] option').nth(1).getAttribute('value');
    await assign.locator('select[name=track_id]').selectOption(track);
    await assign.locator('button').click();
    await waitNotice('Updated tracks|Instrument change saved');
    await page.locator('details.native-instrument select[name=audition_kind]').selectOption('chord');
    await page.locator('details.native-instrument [aria-label="Audition C4"]').click();
    await waitNotice('Offline audition ready');
    const summary = await page.locator('details.native-instrument').innerText();
    check('audition reports voices and measured level', /3 notes in 3 voice slots/.test(summary) && summary.includes('identical left and right'),
      summary.slice(-300));
    await noHorizontalOverflow('Studio native Instrument');
    await shot('studio');
    check('no browser errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    console.log(JSON.stringify({viewport: `${width}x${height}`, theme, checks: results.length,
      failed: results.filter(item => !item.ok)}, null, 1));
  }
}

main().catch(error => { console.error(error.message); process.exit(1); });
