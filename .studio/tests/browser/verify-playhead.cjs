// SPDX-License-Identifier: GPL-3.0-or-later
// Interactive Playhead (0.15) browser check. Builds an original synthetic v2 project through typed Core operations,
// renders it, then verifies in the Studio Arrangement: the visible playhead when paused and playing, ruler seeking
// and cueing, varispeed scrubbing (forward, backward, slow, fast, stationary silence, release, resume, cancellation),
// Follow Playhead, the stem-monitor path, outdated renders with the same timing and with different timing, and the
// grain engine's actual audio direction and rate on a ramp signal whose sample values encode their time position.
// Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1280x720 MIA_THEME=dark node verify-playhead.cjs
// It creates the project PH-<width>-<theme>; use a fresh disposable checkout for each full run.
// Screenshots (MIA_SCREENSHOTS) are private review material: keep them under ignored reports.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x720').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const project = process.env.MIA_PROJECT_ID || `PH-${width}-${theme}`.toUpperCase();
const results = [], measurements = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .01, decay: .05, sustain: .8, release: .1}), node('vca', 'vca'), node('out', 'amplitude', {level: .25})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required', '--js-flags=--expose-gc']});
  const page = await browser.newPage({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await page.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('request', request => requests.push(request.url()));
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `playhead-${width}x${height}-${theme}-${name}.png`)});
  };
  const call = (operation, args) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const inspect = () => call('composition_inspect', {project_id: project});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  const probe = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaPlaybackProbe[name](...args), [name, args]);
  const status = () => page.locator('#playhead-status').innerText().catch(() => '');
  const ruler = async () => (await page.locator('#arrangement-ruler').boundingBox());
  const rulerX = async fraction => { const box = await ruler(); return box.x + box.width * fraction; };
  const rulerY = async () => { const box = await ruler(); return box.y + box.height / 2; };
  const lineFraction = () => page.evaluate(() => {
    const line = document.getElementById('arrangement-playhead');
    return line.hidden ? null : parseFloat(line.style.left) / 100;
  });
  const openArrangement = async () => {
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.reload();                      // a fresh page: nothing loaded in the transport
    await page.waitForSelector('#arrangement-ruler');
    await page.waitForFunction(() => globalThis.miaPlaybackProbe);
  };
  const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;
  // The song transport's Monitor loads the project's render (the ruler alone offers the live song), paused.
  const monitor = async () => {
    await page.waitForSelector('#song-monitor:not([disabled])');
    await page.click('#song-monitor');
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.context()?.kind === 'Arrangement' && globalThis.miaPlaybackProbe.active(), null, {timeout: 10000});
    await page.click('#play');
    await page.waitForFunction(() => !globalThis.miaPlaybackProbe.active());
  };
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));

    // ---- An original synthetic project: 32 beats at the draft tempo, a sine lead in four Clips. Rendered once.
    await call('create', {id: project, title: `Playhead ${width} ${theme}`, kind: 'composition', schema_version: 2});
    await act('section_append', {name: 'Body', duration: 28});
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;
    const notes = [0, 1, 2, 3, 4, 5, 6, 7].map(beat => ({kind: 'note', beat, duration: .8, key: 60 + 2 * beat, velocity: 90}));
    const pattern = (await act('pattern_create', {name: 'Scale', duration: 8, events: notes})).changed.id;
    for (const start of [0, 8, 16, 24]) await act('clip_place', {pattern, track, start});
    const state = await inspect();
    check('the synthetic arrangement is 32 beats at one tempo', state.project.beats === 32 && !state.project.time);
    const spb = 60 / state.project.tempo, total = 32 * spb, sec = beat => beat * spb;
    const rendered = await call('render', {project_id: project, wait: true});
    check('the synthetic project renders', rendered.state === 'passed', JSON.stringify(rendered).slice(0, 200));
    const jobsBefore = (await call('jobs', {})).length;

    // ---- Before anything plays: the playhead is not invented; the ruler offers the live song (issue 173).
    await openArrangement();
    check('no playhead before audio is cued', await lineFraction() === null);
    check('the status explains how to start', (await status()).includes('click the ruler to hear the song'), await status());
    await shot('idle');

    // ---- The Monitor cues the current render; paused, a click on the ruler places it at beat 8.
    await monitor();
    await page.mouse.click(await rulerX(.25), await rulerY());
    await page.waitForFunction(at => Math.abs(globalThis.miaPlaybackProbe.time() - at) < .05, sec(8), {timeout: 10000});
    check('the cue is paused', !(await probe('active')));
    check('the paused playhead is visible at beat 8', near(await lineFraction(), .25, .002), await lineFraction());
    check('the ruler marker is visible', await page.locator('#playhead-handle').isVisible());
    check('the status names the current render', (await status()).includes('Current render'), await status());
    check('the elapsed time agrees', (await page.evaluate(() => document.getElementById('current-time').value)) === `0:0${Math.floor(sec(8))}`, await page.evaluate(() => document.getElementById('current-time').value));
    const lineStyle = await page.evaluate(() => {
      const line = getComputedStyle(document.getElementById('arrangement-playhead'));
      const lane = document.querySelector('.lane-row .track-lane').getBoundingClientRect();
      const box = document.getElementById('arrangement-playhead').getBoundingClientRect();
      return {color: line.backgroundColor, spans: box.top <= lane.top && box.bottom >= lane.bottom, width: box.width};
    });
    check('the line spans the lanes in the playhead colour', lineStyle.spans && lineStyle.width >= 2 && lineStyle.color !== 'rgba(0, 0, 0, 0)', JSON.stringify(lineStyle));
    await shot('cued');

    // ---- Playback moves the playhead smoothly through the Tempo Map; pause keeps it.
    await page.click('#play');
    await page.waitForTimeout(900);
    const playing = await lineFraction();
    check('playback advances the playhead', playing > .25 && playing < .25 + 1.6 / total, playing);
    await page.click('#play');
    const paused = await probe('time');
    check('pause keeps the position', !(await probe('active')) && near((await lineFraction()) * total, paused, .05));

    // ---- A plain click seeks without sound; a click during playback keeps playing from there.
    const before = requests.length;
    await page.mouse.click(await rulerX(.5), await rulerY());
    check('a click seeks to beat 16', near(await probe('time'), sec(16), .05), await probe('time'));
    check('a click never scrubs', (await probe('grains')) === 0);
    await page.click('#play');
    await page.waitForTimeout(300);
    await page.mouse.click(await rulerX(.75), await rulerY());
    await page.waitForTimeout(300);
    check('a click during playback seeks and keeps playing', (await probe('active')) && (await probe('time')) > sec(24) && (await probe('time')) < sec(24) + .6, await probe('time'));
    await page.click('#play');

    // ---- Scrubbing while paused: slow forward, fast backward, stationary silence, release.
    await page.mouse.click(await rulerX(.25), await rulerY());           // beat 8
    const start = await rulerX(.25), y = await rulerY(), box = await ruler();
    const perSecond = box.width / total;                                  // ruler pixels per second of audio
    await page.mouse.move(start, y);
    await page.mouse.down();
    const scrubRequests = requests.length;
    // Slow forward: 1 s of audio over about 1 s of wall time (rate about 1).
    for (let i = 1; i <= 20; i++) { await page.mouse.move(start + perSecond * i / 20, y); await page.waitForTimeout(50); }
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.scrub()?.state === 'scrubbing', null, {timeout: 10000});
    await page.waitForTimeout(150);
    const slow = await probe('log');
    const slowRates = slow.filter(item => item.velocity > 0).map(item => item.velocity);
    check('a slow forward drag plays forward near rate 1', slowRates.length > 5 && slowRates.every(rate => rate <= 4)
      && near(slowRates.slice(-8).reduce((a, b) => a + b, 0) / Math.min(8, slowRates.length), 1, .6), slowRates.map(r => r.toFixed(2)).join(' '));
    // Stationary: no grains while the pointer holds still.
    await page.waitForTimeout(250);
    const held = await probe('grains');
    await page.waitForTimeout(400);
    check('a stationary drag is silent', (await probe('grains')) === held, `${held} -> ${await probe('grains')}`);
    // Fast backward: 3 s of audio in about 0.3 s, bounded at rate 4.
    const fastFrom = (await probe('log')).length;
    for (let i = 1; i <= 6; i++) { await page.mouse.move(start + perSecond * (1 - 3 * i / 6), y); await page.waitForTimeout(50); }
    await page.waitForTimeout(600);
    const fast = (await probe('log')).slice(fastFrom);
    check('a fast backward drag plays backward at the bounded rate', fast.some(item => item.velocity <= -3.9) && fast.every(item => item.velocity >= -4.0001),
      fast.map(item => item.velocity.toFixed(2)).join(' '));
    check('positions move backward', fast.at(-1).at < fast[0].at, `${fast[0].at} -> ${fast.at(-1).at}`);
    const live = (await probe('scrub')).stats;
    await page.mouse.up();
    check('release stops at the chosen position (2 s earlier)', near(await probe('time'), sec(8) - 2, .05) && !(await probe('active')), await probe('time'));
    check('release leaves no scheduled sound', (await probe('scrub')) === null);
    const scrubFetches = requests.slice(scrubRequests).filter(url => !url.includes('/api/operation') || true);
    check('scrubbing fetched the audio at most once', scrubFetches.filter(url => url.includes('/audio')).length <= 1, scrubFetches.join(' '));
    measurements.first_scrub = {grains: live.grains, max_live_nodes: live.maxLive, max_rate: live.maxRate,
      first_grain_latency_ms: live.firstLatency === null ? null : Math.round(live.firstLatency * 1000), decoded_bytes: await probe('decodedBytes')};
    // Playback after a scrub begins where the scrub ended.
    await page.click('#play');
    await page.waitForTimeout(400);
    const resumed = await probe('time');
    check('playback starts at the scrub position', resumed > sec(8) - 1.9 && resumed < sec(8) - 1.2, resumed);

    // ---- A drag during playback suspends playback for the gesture and resumes from the release point.
    const during = await rulerX(.5);
    await page.mouse.move(during, y);
    await page.mouse.down();
    await page.mouse.move(during + 20, y, {steps: 4});
    check('playback pauses while scrubbing', !(await probe('active')));
    await page.mouse.move(await rulerX(.625), y, {steps: 4});
    await page.mouse.up();
    await page.waitForTimeout(300);
    check('playback resumes from the release point', (await probe('active')) && near(await probe('time'), sec(20) + .3, .5), await probe('time'));
    await page.click('#play');

    // ---- Cancellation: a lost pointer or Escape stops the sound and returns to where the gesture began.
    await page.mouse.click(await rulerX(.25), y);
    await page.mouse.move(await rulerX(.25), y);
    await page.mouse.down();
    await page.mouse.move(await rulerX(.4), y, {steps: 5});
    await page.evaluate(() => document.dispatchEvent(new PointerEvent('pointercancel', {pointerId: 1, bubbles: true})));
    await page.mouse.up();
    check('a cancelled pointer returns to the origin silently', near(await probe('time'), sec(8), .05) && (await probe('scrub')) === null, await probe('time'));
    await page.mouse.move(await rulerX(.25), y);
    await page.mouse.down();
    await page.mouse.move(await rulerX(.4), y, {steps: 5});
    await page.keyboard.press('Escape');
    await page.mouse.up();
    check('Escape cancels the scrub', near(await probe('time'), sec(8), .05) && (await probe('scrub')) === null, await probe('time'));

    // ---- Sustained dragging: many direction changes over long movement; bounded nodes, no server work.
    const heapBefore = await page.evaluate(() => { globalThis.gc?.(); return performance.memory?.usedJSHeapSize ?? null; });
    const sustainedRequests = requests.length;
    await page.mouse.move(await rulerX(.25), y);
    await page.mouse.down();
    const t0 = Date.now();
    for (let i = 0; i < 120; i++) {
      const phase = Math.sin(i / 6);
      await page.mouse.move(await rulerX(.45 + .2 * phase), y);
      await page.waitForTimeout(25);
    }
    const sustained = (await probe('scrub')).stats;
    await page.mouse.up();
    const heapAfter = await page.evaluate(async () => { await new Promise(r => setTimeout(r, 300)); globalThis.gc?.(); return performance.memory?.usedJSHeapSize ?? null; });
    const sustainedTraffic = requests.slice(sustainedRequests);
    check('sustained scrubbing keeps scheduled nodes bounded', sustained.maxLive <= 24 && sustained.skipped === 0, JSON.stringify(sustained));
    check('sustained scrubbing changes direction', sustained.forward > 10 && sustained.backward > 10, JSON.stringify(sustained));
    check('scrubbing makes no server request', sustainedTraffic.length === 0, sustainedTraffic.join(' '));
    check('scrubbing starts no render job', (await call('jobs', {})).length === jobsBefore);
    measurements.sustained_scrub = {wall_seconds: (Date.now() - t0) / 1000, grains: sustained.grains, forward: sustained.forward,
      backward: sustained.backward, max_live_nodes: sustained.maxLive, copied_megabytes: +(sustained.frames * 4 / 1048576).toFixed(1),
      first_grain_latency_ms: sustained.firstLatency === null ? null : Math.round(sustained.firstLatency * 1000),
      heap_megabytes_before: heapBefore && +(heapBefore / 1048576).toFixed(1), heap_megabytes_after: heapAfter && +(heapAfter / 1048576).toFixed(1)};
    check('the JS heap does not grow with sustained scrubbing', heapBefore === null || heapAfter - heapBefore < 16 * 1048576,
      JSON.stringify(measurements.sustained_scrub));

    // ---- Keyboard: the marker is a slider; arrows step a beat.
    await page.mouse.click(await rulerX(.25), y);
    await page.focus('#playhead-handle');
    await page.keyboard.press('ArrowRight');
    check('ArrowRight on the marker steps one beat', near(await probe('time'), sec(9), .02), await probe('time'));

    // ---- Follow Playhead: zoomed in, playback page-turns the viewport; disabled, it never moves.
    for (let i = 0; i < 4; i++) { await page.click('[data-command=zoom_in]'); await page.waitForTimeout(150); }
    await page.waitForFunction(() => { const scroll = document.getElementById('arrangement-scroll'); return scroll && scroll.scrollWidth > scroll.clientWidth * 1.5; });
    const edge = await page.evaluate(() => {
      const scroll = document.getElementById('arrangement-scroll'), ruler = document.getElementById('arrangement-ruler');
      scroll.scrollLeft = 0;
      const head = ruler.getBoundingClientRect().left - scroll.getBoundingClientRect().left;
      return (scroll.clientWidth - head) / ruler.clientWidth;   // visible fraction of the arrangement
    });
    check('Follow Playhead is offered and on by default', (await page.getAttribute('#follow-playhead', 'aria-pressed')) === 'true');
    const seekNearEdge = async () => page.evaluate(seconds => {
      document.getElementById('seek').value = seconds;
      document.getElementById('seek').dispatchEvent(new Event('input'));
    }, Math.max(0, edge * total - .4));
    await seekNearEdge();
    await page.click('#play');
    await page.waitForTimeout(1200);
    const followed = await page.evaluate(() => document.getElementById('arrangement-scroll').scrollLeft);
    await page.click('#play');
    check('following page-turns the viewport during playback', followed > 0, followed);
    const handleVisible = await page.evaluate(() => {
      const scroll = document.getElementById('arrangement-scroll').getBoundingClientRect(), handle = document.getElementById('playhead-handle').getBoundingClientRect();
      return handle.left >= scroll.left && handle.right <= scroll.right;
    });
    check('the followed playhead is in view', handleVisible);
    await shot('followed');
    await page.click('#follow-playhead');
    check('Follow Playhead can be turned off', (await page.getAttribute('#follow-playhead', 'aria-pressed')) === 'false');
    await page.evaluate(() => { document.getElementById('arrangement-scroll').scrollLeft = 0; });
    await seekNearEdge();
    await page.click('#play');
    await page.waitForTimeout(1200);
    await page.click('#play');
    check('a disabled follow never moves the viewport', (await page.evaluate(() => document.getElementById('arrangement-scroll').scrollLeft)) === 0);
    await page.click('#follow-playhead');
    // Manual scrolling suspends following until the next Play.
    await page.evaluate(() => { document.getElementById('arrangement-scroll').scrollLeft = 0; });
    await seekNearEdge();
    await page.click('#play');
    await page.mouse.move(width / 2, height / 2);
    await page.locator('#arrangement-scroll').hover();
    await page.mouse.wheel(0, 40);
    await page.evaluate(() => { document.getElementById('arrangement-scroll').scrollLeft = 0; });
    await page.waitForTimeout(1200);
    await page.click('#play');
    check('manual scrolling suspends following', (await page.evaluate(() => document.getElementById('arrangement-scroll').scrollLeft)) === 0);
    await page.click('[data-command=fit]');

    // ---- Reaching the end: the position is the end of the render, past the last beat (the tail).
    await page.evaluate(() => { const seek = document.getElementById('seek'); seek.value = seek.max - .3; seek.dispatchEvent(new Event('input')); });
    await page.click('#play');
    await page.waitForTimeout(900);
    check('playback stops at the end', !(await probe('active')));
    check('past the last beat the playhead says it is in the tail', (await status()).includes('tail') && await lineFraction() === null, await status());

    // ---- The stem monitor: the same playhead and scrubbing through the temporary monitor strips.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Mixer');
    await page.waitForSelector('#monitor-prepare');
    await page.click('#monitor-prepare button');
    await page.waitForSelector('#monitor-load button.primary');
    await page.click('#monitor-load button.primary');
    await page.waitForSelector('[data-action=monitor-release]', {timeout: 20000});
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Arrangement');
    await page.waitForSelector('#arrangement-ruler');
    const deckFrom = (await probe('log')).length;
    const mixed = await rulerY();
    await page.mouse.click(await rulerX(.25), mixed);
    check('the stem monitor drives the playhead', near(await lineFraction(), .25, .003) && (await status()).includes('Current render'), await status());
    await page.mouse.move(await rulerX(.25), mixed);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) { await page.mouse.move(await rulerX(.25 + i * .01), mixed); await page.waitForTimeout(40); }
    await page.waitForTimeout(200);
    const deckGrains = (await probe('log')).length - deckFrom;
    await page.mouse.up();
    check('the stem monitor scrubs its loaded stems', deckGrains > 3, deckGrains);
    check('releasing seeks the stem deck', near(await probe('time'), sec(11.2), .25), await probe('time'));

    // ---- An outdated render with the same timing still places the playhead, marked as outdated.
    await act('section_append', {name: 'Coda', duration: 8});
    await openArrangement();
    await monitor();
    await page.mouse.click(await rulerX(.2), await rulerY());
    await page.waitForFunction(() => document.getElementById('playhead-status')?.textContent.includes('Outdated'), null, {timeout: 10000});
    check('an outdated render with the same timing is labelled', (await status()).includes('same timing'), await status());
    check('its playhead is shown at the open arrangement\'s beats', near(await lineFraction(), .2, .003), await lineFraction());
    check('the outdated playhead is visibly marked', await page.locator('#arrangement-playhead.outdated').count() === 1);
    await shot('outdated-compatible');

    // ---- A tempo change: the render's timing differs, so the playhead is withheld and the ruler does not seek.
    await act('tempo_point_set', {beat: 8, bpm: 90});
    await openArrangement();
    await monitor();
    await page.waitForFunction(() => document.getElementById('playhead-status')?.textContent.includes('different timing'), null, {timeout: 10000});
    check('a render with different timing hides the playhead', await lineFraction() === null && !(await page.locator('#playhead-handle').isVisible()));
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.time() > 0);   // the cue's seek after metadata
    const mismatchTime = await probe('time');
    await page.mouse.click(await rulerX(.6), await rulerY());
    check('the ruler does not seek audio of different timing', (await probe('time')) === mismatchTime);
    check('the reason is explained', /different Tempo and Meter Map/.test(await page.locator('#notice').innerText()), await page.locator('#notice').innerText());
    await shot('outdated-differs');
    // The transport's own seek bar still seeks (and scrubs) the audio on its own time axis.
    await page.evaluate(() => { const seek = document.getElementById('seek'); seek.value = 3; seek.dispatchEvent(new Event('input')); });
    check('the transport still seeks mismatched audio', near(await probe('time'), 3, .05));

    // ---- The grain engine's actual audio: a ramp whose sample value is its own time position.
    const audio = await page.evaluate(async () => {
      const {scheduleGrain, SCRUB} = await import('/scrub.js');
      const rate = 48000, seconds = 3;
      const analyse = async (velocity, from, channels) => {
        const context = new OfflineAudioContext(channels, rate * .6, rate);
        const ramp = context.createBuffer(channels, rate * seconds, rate);
        for (let c = 0; c < channels; c++) ramp.getChannelData(c).forEach((_, i, data) => { data[i] = i / rate / seconds; });
        let at = from;
        for (let k = 0; k < 12; k++) { scheduleGrain(context, [{buffer: ramp, destination: context.destination}], at, velocity, .01 + k * SCRUB.grain); at += velocity * SCRUB.grain; }
        const out = (await context.startRendering()).getChannelData(0);
        // Steady region: after the first fade-in, before the last fade-out.
        const a = Math.round((.01 + SCRUB.overlap + .01) * rate), b = Math.round((.01 + 11 * SCRUB.grain) * rate);
        const slope = (out[b] - out[a]) / ((b - a) / rate) * seconds;   // audio seconds per wall second
        let jump = 0;
        for (let i = a + 1; i <= b; i++) jump = Math.max(jump, Math.abs(out[i] - out[i - 1]));
        return {slope, start: out[a] * seconds, jump: jump * seconds * rate};   // jump in audio seconds per sample, x rate
      };
      return {forward: await analyse(1, .5, 2), backward: await analyse(-2, 2, 2), mono: await analyse(.5, 1, 1)};
    });
    check('forward grains play the source forward at rate 1', near(audio.forward.slope, 1, .02) && near(audio.forward.start, .52, .02), JSON.stringify(audio.forward));
    check('backward grains play the source backward at rate 2', near(audio.backward.slope, -2, .04) && near(audio.backward.start, 1.96, .03), JSON.stringify(audio.backward));
    check('mono audio scrubs at half speed', near(audio.mono.slope, .5, .02), JSON.stringify(audio.mono));
    check('grain boundaries are continuous (no clicks)', [audio.forward, audio.backward, audio.mono].every(item => Math.abs(item.jump) < 3), JSON.stringify(audio));
    measurements.engine = audio;
    // Cost on long audio: grains at the 4x bound, forward and backward, deep into five minutes of stereo PCM.
    measurements.long_audio = await page.evaluate(async () => {
      const {scheduleGrain, SCRUB} = await import('/scrub.js');
      const rate = 48000, minutes = 5, context = new OfflineAudioContext(2, rate, rate);
      const buffer = context.createBuffer(2, rate * 60 * minutes, rate);
      const voice = {buffer, destination: context.destination, channels: [buffer.getChannelData(0), buffer.getChannelData(1)]};
      const cost = velocity => {
        const started = performance.now();
        for (let k = 0; k < 200; k++) scheduleGrain(context, [voice], 290 - (velocity < 0 ? 0 : 10) + k * velocity * SCRUB.grain, velocity, k * SCRUB.grain);
        return (performance.now() - started) / 200;
      };
      return {decoded_megabytes: +(buffer.length * 2 * 4 / 1048576).toFixed(1), forward_ms_per_grain: +cost(4).toFixed(3),
        backward_ms_per_grain: +cost(-4).toFixed(3), grain_period_ms: SCRUB.grain * 1000};
    });
    check('a grain costs a small fraction of its period on long audio', measurements.long_audio.backward_ms_per_grain < 5 && measurements.long_audio.forward_ms_per_grain < 5,
      JSON.stringify(measurements.long_audio));

    // ---- Unchanged authored data: scrubbing and seeking never wrote the score.
    const finalState = await inspect();
    check('transport gestures wrote no composition revision', finalState.project.revision === state.project.revision + 2);
    check('no browser errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({viewport: `${width}x${height}`, theme, passed: results.length, measurements, results}, null, 1));
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(JSON.stringify({viewport: `${width}x${height}`, theme, error: error.message, results}, null, 1));
  process.exit(1);
});
