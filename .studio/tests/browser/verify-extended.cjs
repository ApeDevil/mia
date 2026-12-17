// SPDX-License-Identifier: GPL-3.0-or-later
// Extended Intelligence (0.11) browser check: Harmonize and Bass line Proposals in the Editor, the new
// Understanding readings, and acoustic evidence plus Transcribe in Sample Lab. Run against a disposable
// workspace whose only project is the synthetic MI-SYNTH fixture (tests/browser/install_mi_synth.py):
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1280x720 node verify-extended.cjs
// The check imports a synthetic recording and applies one transcription, so reinstall the fixture before each run.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x720').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

// A synthetic, original phrase: five sine notes (C4 E4 G4 E4 C4), 0.4 s each with short gaps, 44.1 kHz mono PCM.
function phrase() {
  const rate = 44100, keys = [60, 64, 67, 64, 60], note = 0.4, gap = 0.1;
  const frames = Math.round(rate * (keys.length * (note + gap) + 0.3));
  const data = Buffer.alloc(frames * 2);
  keys.forEach((key, i) => {
    const hz = 440 * 2 ** ((key - 69) / 12), start = Math.round(rate * i * (note + gap));
    for (let n = 0; n < rate * note; n++) {
      const envelope = Math.min(1, n / 220, (rate * note - n) / 2200);
      data.writeInt16LE(Math.round(12000 * envelope * Math.sin(2 * Math.PI * hz * n / rate)), 2 * (start + n));
    }
  });
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mia-phrase-')), 'synthetic-phrase.wav');
  fs.writeFileSync(file, Buffer.concat([header, data]));
  return file;
}

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await page.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `${width}x${height}-${theme}-${name}.png`), fullPage: false});
  };
  const noHorizontalOverflow = async label => {
    const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    check(`${label}: no horizontal page overflow`, scroll <= inner, `${scroll} > ${inner}`);
  };
  const failNotice = async () => (await page.locator('#notice .error, [data-message]').allTextContents()).join(' ');
  const open = async key => {
    const details = page.locator(`details[data-disclosure="${key}"]`).first();
    if (!(await details.evaluate(node => node.open))) await details.locator('summary').click();
  };
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));

    // ---- Understanding: functional harmony, cadences and voice leading sit beside the 0.7 readings.
    await page.click('#nav [data-value=Studio]');
    await page.waitForSelector('.music-block[data-command=clip][data-value=c-motif-1]');
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Arrangement');
    await page.click('.music-block[data-command=clip][data-value=c-motif-1]');
    await open('understanding');
    await page.click('#understanding-body [data-action=understanding][data-value=analyse]');
    await page.waitForSelector('#understanding-body .observation[data-method=voice-leading]', {timeout: 120000});
    const understanding = await page.locator('#understanding-body').innerText();
    for (const method of ['harmonic-function', 'cadence-candidates', 'voice-leading'])
      check(`Understanding shows ${method}`, understanding.includes(method));
    check('harmonic function is labelled as an estimate', /harmonic-function\s*Estimated/.test(understanding), understanding.slice(0, 800));
    check('voice leading never calls a difference an error', !/voice-leading[\s\S]{0,200}\berrors?\b(?! \))/.test(understanding.replace('(not errors)', '')));
    await noHorizontalOverflow('Understanding');
    await shot('understanding-harmony');

    // ---- Editor: Harmonize the selected placed melody, then a bass line from that Proposal.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Editor');
    await page.waitForSelector('details[data-disclosure=creative]');
    await open('creative');
    const before = await page.locator('.understanding-source').first().textContent().catch(() => '');
    await page.selectOption('form[data-understanding-form=harmonize] [name=complexity]', 'triads');
    await page.click('form[data-understanding-form=harmonize] button');
    await page.waitForSelector('details[data-disclosure=creative] section.proposal .alternative', {timeout: 120000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    const harmony = await page.locator('details[data-disclosure=creative] section.proposal').first().innerText();
    check('harmonization shows a progression of numerals', /\b(I|i)\b/.test(harmony) && harmony.includes('Harmonization Proposal'), harmony.slice(0, 400));
    check('harmonization says it is a Proposal, not applied', harmony.includes('Proposal · not applied'));
    check('harmonization makes no improvement claim', /not .*better|not ranked|no claim/i.test(harmony));
    check('harmonization lists constraints', /Meets|No constraints requested/.test(harmony));
    const unchanged = await page.locator('.understanding-source').first().textContent().catch(() => '');
    check('generating leaves the project revision unchanged', before === unchanged, `${before} / ${unchanged}`);
    await noHorizontalOverflow('Editor harmonize');
    await shot('editor-harmonize');

    await page.waitForSelector('form[data-understanding-form=bass]');
    await page.click('form[data-understanding-form=bass] button');
    await page.waitForFunction(() => [...document.querySelectorAll('details[data-disclosure=creative] section.proposal')]
      .some(s => s.innerText.includes('Bass line Proposal')), null, {timeout: 120000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    const bass = await page.locator('details[data-disclosure=creative] section.proposal', {hasText: 'Bass line Proposal'}).innerText();
    for (const style of ['sustained-root', 'root-fifth', 'approach', 'pedal'])
      check(`bass line offers ${style}`, bass.includes(style));
    check('bass line reports the instrument range', /Range MIDI \d+–\d+/.test(bass), bass.slice(0, 400));
    await noHorizontalOverflow('Editor bass line');
    await shot('editor-bass-line');

    // ---- Sample Lab: import a synthetic recording, analyse the selection, transcribe and apply one alternative.
    await page.click('#nav [data-value=Lab]');
    await page.click('[data-action=nav][data-value=Sample]');
    await page.waitForSelector('#sample-lab [name=owner]');
    await page.selectOption('#sample-lab [name=owner]', 'MI-SYNTH');
    // Import from the header: the form opens in the inspector; the registered audio becomes the original lane.
    await page.click('#sample-lab [data-lab=import]');
    const form = '#inspector form[data-sample-form=import]';
    await page.waitForSelector(form);
    await page.setInputFiles(`${form} [name=file]`, phrase());
    for (const [name, value] of Object.entries({creator: 'Browser verification', source: 'Synthesized by the check',
      evidence: 'Generated sine phrase', license: 'CC0-1.0', recording_rights: 'Owned', composition_rights: 'Owned'}))
      await page.fill(`${form} [name=${name}]`, value);
    await page.fill(`${form} [name=acquired]`, '2026-01-01');
    for (const name of ['use', 'modify']) await page.check(`${form} [name=${name}]`);
    await page.click(`${form} button`);
    await page.waitForSelector('#sample-lab [data-lab-lane=source]', {timeout: 60000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    // Detailed acoustic analysis (pYIN) is the Core option of Audio to Melody for a registered original.
    await page.click('#sample-lab [data-lab-lane=source]');
    await page.click('#sample-lab [data-lab=transform]');
    await page.check('#inspector [name=route][value=melody]');
    await page.locator('#inspector details:has([data-lab=run-evidence]) summary').click();
    await page.click('#inspector [data-lab=run-evidence]');
    await page.waitForSelector('#inspector .acoustic-plot', {timeout: 180000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    const evidence = await page.locator('#inspector .acoustic-evidence').innerText();
    for (const method of ['pitch-contour', 'note-candidates', 'onsets', 'tempo-candidates', 'tonal-candidates'])
      check(`Sample Lab shows ${method}`, evidence.includes(method));
    check('measured and estimated are distinguished', evidence.includes('Measured') && evidence.includes('Estimated'));
    check('tempo candidates are not the project tempo', /(not|never) the project tempo/.test(evidence));
    check('note candidates are drawn hollow in the evidence lane', await page.locator('#sample-lab .acoustic-note').count() >= 4);
    const style = await page.locator('#sample-lab .acoustic-note').first().evaluate(n => [getComputedStyle(n).fill, getComputedStyle(n).strokeDasharray]);
    check('estimated notes are hollow and dashed', style[0] === 'none' && style[1] !== 'none', JSON.stringify(style));
    await noHorizontalOverflow('Sample Lab analysis');
    await shot('sample-lab-analysis');

    await page.click('#inspector form[data-sample-form=transcribe] button');
    await page.waitForSelector('#inspector section.proposal.transcription', {timeout: 120000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    const transcription = await page.locator('#inspector section.proposal.transcription').innerText();
    check('transcription offers measured, quantized and performed alternatives',
      ['measured', 'quantized-1-16', 'performed-1-16'].every(id => transcription.includes(id)), transcription.slice(0, 600));
    check('transcription keeps the project tempo', /project tempo .* is unchanged/.test(transcription));
    await shot('sample-lab-transcription');
    const decide = '#inspector form[data-sample-form=transcribe-decide]';
    await page.selectOption(`${decide} [name=alternative]`, 'quantized-1-16');
    await page.fill(`${decide} [name=decided_by]`, 'Browser verification');
    await page.click(`${decide} button`);
    check('apply without confirmation is refused', /Confirm/.test(await page.locator('#sample-lab [data-message]').innerText()));
    await page.check(`${decide} [name=confirm]`);
    await page.click(`${decide} button`);
    await page.waitForFunction(() => document.querySelector('#sample-lab [data-message]')?.textContent.includes('Applied as one revision'), null, {timeout: 60000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    const after = await page.locator('#inspector section.proposal.transcription').innerText();
    check('the Proposal records the decision', /Applied|applied/.test(after));
    await noHorizontalOverflow('Sample Lab after apply');

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    console.log(JSON.stringify({viewport: `${width}x${height}`, theme, results}, null, 2));
    await browser.close();
  }
}

main().catch(error => { console.error(error.message); process.exit(1); });
