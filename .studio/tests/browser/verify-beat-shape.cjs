// SPDX-License-Identifier: GPL-3.0-or-later
// Shaping a Part's sound in the Beat Maker, on a synthetic one-bar project: Shape shows the wave of the selected Part's
// sound; Length and Pitch change it on the running loop in that Part only; Original goes back; the Sound Object is
// untouched. Add places the beat, its kit holds exactly the audio the loop played, the song plays it live and the
// render sounds it, and a reopened beat has its shape again. The render needs the container's sfizz. Run:
//   MIA_UI_URL=http://127.0.0.1:8791/ node verify-beat-shape.cjs
// MIA_SKIP_RENDER=1 leaves out the live song and the render. It creates one project titled "Shape <time>".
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
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: screenshots ? 2 : 1, colorScheme: theme});
  await context.addInitScript(value => { try { localStorage.setItem('mia:theme', JSON.stringify(value)); localStorage.removeItem('mia:creative-dock'); } catch {} }, theme);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const B = '#creative-dock [data-beat-maker]', S = `${B} [data-beat-shape]`;
  const beats = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.beats[name](...args), [name, args]);
  // The audio a Part plays: its length and its strongest frequency, from the decoded buffer.
  const heard = index => page.evaluate(index => {
    const {buffer, heard, shape} = globalThis.miaDockProbe.beats.shape(index);
    if (!buffer) return null;
    const x = buffer.getChannelData(0), rate = buffer.sampleRate;
    let best = 0, hz = 0;
    for (let f = 25; f < 400; f += 1) {
      let re = 0, im = 0;
      for (let i = 0; i < x.length; i += 8) { const a = 2 * Math.PI * f * i / rate; re += x[i] * Math.cos(a); im += x[i] * Math.sin(a); }
      if (Math.hypot(re, im) > best) { best = Math.hypot(re, im); hz = f; }
    }
    return {seconds: buffer.duration, hz, heard, shape};
  }, index);
  const settle = (ms = 200) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#creative-dock').screenshot({path: path.join(screenshots, `beat-shape-${width}x${height}-${theme}-${name}.png`)});
  };
  const slide = async (field, value, code) => {
    await page.locator(`${S} [data-shape-field=${field}]`).fill(String(value));
    await page.waitForFunction(code => globalThis.miaDockProbe.beats.shape(0).heard?.endsWith(code), code, {timeout: 60000});
    await settle();
  };
  const pick = async (ring, sound) => {
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] .glyph-select-button`);
    await page.click(`${B} [data-glyph-select=beat-sound][data-ring="${ring}"] [role=option][data-value="${sound}"]`);
    await page.waitForFunction(id => globalThis.miaDockProbe.beats.sounds().some(s => s.id === id && s.state === 'ready'), sound, {timeout: 120000});
    await settle();
  };

  let project = '';
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    project = (await call('create', {title: `Shape ${new Date().toISOString().slice(11, 19)}`, kind: 'composition', schema_version: 2, tempo: 100})).project;
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${B} [data-glyph-select=beat-sound] [role=option][data-value="graph-low-punch"]`, {state: 'attached', timeout: 60000});

    await page.click(`${B} [data-beat=shape]`);
    check('the click has no wave: the panel offers a sound to shape', await page.isVisible(`${S} [data-beat=use-sound]`) && await page.locator(`${S} input`).count() === 0);
    await page.keyboard.press('Escape');
    check('Esc closes the panel and gives the focus back to Shape', !(await page.isVisible(S)) && await page.evaluate(() => document.activeElement?.dataset.beat === 'shape'));

    await pick(0, 'graph-low-punch');
    await page.click(`${B} [data-beat=add-ring]`);
    await pick(1, 'graph-low-punch');
    await page.click(`${B} [data-beat=ring][data-ring="0"]`);
    await page.click(`${B} [data-beat=shape]`);
    await page.waitForSelector(`${S} .beat-wave-now`);
    const original = await heard(0);
    check('Shape shows the wave of the sound and its controls, the circle still in view', await page.locator(`${S} input[type=range]`).count() === 4 && await page.isVisible(`${B} [data-beat-circle]`)
      && await page.isDisabled(`${S} [data-beat=shape-reset]`) && await page.locator(`${S} .beat-wave-original`).count() === 0, JSON.stringify(original));
    await shot('original');

    await slide('length', 12, 'l200p0a0f0');
    const demo = await beats('demo');
    check('with the loop stopped, a change plays the whole shaped sound once', demo?.strokes === 1 && demo.seconds > original.seconds * .5, JSON.stringify(demo));
    const longer = await heard(0), plain = await page.evaluate(() => document.querySelector('[data-beat-shape] .beat-wave').dataset.seconds);
    check('Length makes it longer at the same pitch', longer.seconds > 0 && Math.abs(longer.hz / original.hz - 1) < .2 && Math.abs(longer.seconds - Number(plain)) < .05, JSON.stringify({original, longer, plain}));
    check('the original stays drawn behind, and the part after the stroke is marked', await page.locator(`${S} .beat-wave-original`).count() === 1);

    await page.click(`${B} [data-beat=play]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.playing());
    const started = (await beats('player')).started, others = await heard(1);
    await slide('length', 0, 'graph-low-punch');
    await slide('pitch', 7, 'l100p7a0f0');
    const higher = await heard(0), player = await beats('player');
    check('Pitch is heard higher on the running loop, which does not restart or double', higher.hz / original.hz > 1.3 && player.started === started && player.doubled === 0 && await beats('playing'), JSON.stringify({original, higher, player}));
    check('the other Part with the same sound is unchanged', (await heard(1)).seconds === others.seconds && (await heard(1)).shape === null);
    for (const [field, value] of [['length', 6], ['fade', 40], ['attack', 10], ['attack', 0], ['length', 7]]) await page.locator(`${S} [data-shape-field=${field}]`).fill(String(value));
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.shape(0).heard?.endsWith('l150p7a0f40'), null, {timeout: 60000});
    await settle();
    check('quick changes end on the last one', (await beats('player')).started === started && (await beats('player')).doubled === 0);
    await shot('shaped');
    await page.click(`${B} [data-beat=stop]`);
    await page.click(`${S} [data-beat=shape-close]`);
    check('the Part inspector names the shape', /Length 1.5× · Pitch \+7 · Fade out 40%/.test(await page.textContent(`${B} [data-beat=shape]`)));

    const shape = {length: 150, pitch: 7, attack: 0, fade: 40};
    const auditioned = await call('graph_sound_preview', {project_id: null, sound_id: 'graph-low-punch', shape});
    const library = await call('graph_sound_preview', {project_id: null, sound_id: 'graph-low-punch'});
    check('the sound in the library is as it was', library.sha256 !== auditioned.sha256 && !library.shape);
    await page.click(`${B} [data-beat=add]`);
    await page.waitForSelector(`${B} [data-beat-state=placed]`, {timeout: 120000});
    const placed = await call('project', {project_id: project});
    const assets = placed.assets.filter(asset => asset.origin_kind === 'graph-sound');
    check('the beat’s kit keeps exactly the audio the loop played, beside the plain sound', assets.length === 2 && assets.some(a => a.sha256 === auditioned.sha256) && assets.some(a => a.sha256 === library.sha256), JSON.stringify(assets.map(a => [a.sha256, a.shape])));
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.shape(0).heard?.endsWith('l150p7a0f40'), null, {timeout: 60000});
    check('the placed beat opens with its shape on its own Part', JSON.stringify((await heard(0)).shape) === JSON.stringify(shape) && (await heard(1)).shape === null);

    await page.click(`${B} [data-beat=ring][data-ring="0"]`);
    await page.click(`${B} [data-beat=shape]`);
    await slide('pitch', -5, 'l150p-5a0f40');
    await page.click(`${B} [data-beat=update]`);
    await page.waitForFunction(() => /^Updated the beat/.test(globalThis.miaDockProbe.beats.added()?.text || ''), null, {timeout: 120000});
    check('Update writes a new shape into the placed beat', (await call('project', {project_id: project})).project.patterns.some(p => /shape l150p-5a0f40/.test(p.description || '')));
    await page.click(`${B} [data-beat=undo]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.beats.shape(0).heard?.endsWith('l150p7a0f40'), null, {timeout: 60000});
    check('Undo brings the earlier shape back', (await heard(0)).shape.pitch === 7);
    if (!process.env.MIA_SKIP_RENDER) {
      await page.waitForSelector(`${B} [name=beat-song]:not([disabled])`, {timeout: 60000});
      check('the song can play the shaped kit live', true);
      const job = await call('render', {project_id: project});
      let finished = null;
      for (let i = 0; i < 120; i++) {
        finished = (await call('jobs')).find(item => item.id === job.id) || finished;
        if (finished && !['queued', 'running', 'rendering', 'analysing', 'started'].includes(finished.state)) break;
        await settle(1000);
      }
      check('the project renders', Boolean(finished?.candidate), JSON.stringify({state: finished?.state, error: finished?.error}));
      // Step 2 of Part 1 sounds alone at 0.6 s: how alike the render there is to each sound, at the best offset.
      const alike = await page.evaluate(async ({candidate, original}) => {
        const query = {project: candidate.project, group: 'Masters', name: candidate.name, ...(candidate.run ? {archive: candidate.run} : {})};
        const {buffer} = globalThis.miaDockProbe.beats.shape(0);
        const decode = async url => new OfflineAudioContext(1, 1, 48000).decodeAudioData(await (await fetch(url)).arrayBuffer());
        const plain = await decode(`/audio?graph_preview=${original}`), rendered = await decode(`/audio?${new URLSearchParams(query)}`);
        const x = rendered.getChannelData(0), start = Math.round(.6 * rendered.sampleRate);
        const best = sound => {
          const y = sound.getChannelData(0).slice(0, 9600);
          let top = 0;
          for (let lag = -480; lag <= 2400; lag += 1) {
            let xy = 0, xx = 0, yy = 0;
            for (let i = 0; i < y.length; i += 4) { const a = x[start + lag + i] || 0; xy += a * y[i]; xx += a * a; yy += y[i] * y[i]; }
            top = Math.max(top, Math.abs(xy) / Math.sqrt(xx * yy + 1e-12));
          }
          return top;
        };
        return {shaped: best(buffer), original: best(plain)};
      }, {candidate: {...(await call('project', {project_id: project})).current_candidate, project}, original: library.key});
      check('the render sounds the shaped sound, not the original', alike.shaped > .9 && alike.original < alike.shaped - .1, JSON.stringify(alike));
    }
    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, viewport: `${width}x${height}`, theme, checks: results.length, project}, null, 1));
  } catch (error) {
    if (screenshots) await page.screenshot({path: path.join(screenshots, `beat-shape-${width}x${height}-${theme}-failure.png`)}).catch(() => {});
    console.log(JSON.stringify({ok: false, error: error.message, results, errors}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
