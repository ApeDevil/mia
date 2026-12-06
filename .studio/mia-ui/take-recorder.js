// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab's microphone take recorder: the interface around mic-capture.js. A take lives only in this page until
// the artist keeps it; keeping hands a WAV to the existing recording import. Leaving the recorder, changing project,
// cancelling, stopping or a device failure always releases the microphone.
import {escape, preference, remember} from "/ui.js";
import {TAKE_LIMIT_SECONDS, captureMessage, encodeWav, lightVariation, listInputs, microphoneSupport,
  startCapture, waveformBuckets} from "/mic-capture.js";

const seconds = value => `${value.toFixed(2)} s`;
const dbfs = value => value > 0 ? `${(20 * Math.log10(value)).toFixed(1)} dBFS` : '−∞ dBFS';
const today = () => new Date().toLocaleDateString('en-CA');
const stamp = () => new Date().toTimeString().slice(0, 5);

export function createTakeRecorder(container, {audition, keep, onTake = () => {}}) {
  let project = null, session = null, take = null, selection = null, state = 'idle', message = '', devices = [];
  let device = preference('take-device', ''), urls = [], gesture = null, liveClipped = 0, shown = 0;
  let variation = {gainDb: 0, fadeIn: 0, fadeOut: 0, playbackRate: 1};
  const support = microphoneSupport();

  const url = blob => {
    const next = URL.createObjectURL(blob);
    urls.push(next);
    // The transport may still hold the previous preview: keep the two most recent.
    while (urls.length > 2) URL.revokeObjectURL(urls.shift());
    return next;
  };
  const clear = () => {
    for (const item of urls) URL.revokeObjectURL(item);
    urls = [];
    take = null;
    selection = null;
  };
  const abandon = (text = '') => {
    if (session) { session.cancel(); session = null; }
    if (state === 'requesting' || state === 'recording') state = 'idle';
    if (text) message = text;
  };
  const connected = () => {
    if (container.isConnected) return true;
    abandon();
    detach();
    return false;
  };

  async function refreshDevices() {
    try { devices = await listInputs(); } catch { devices = []; }
    if (device && !devices.some(item => item.id === device)) device = '';
  }

  async function start() {
    if (!project?.editable) return;
    message = '';
    state = 'requesting';
    liveClipped = 0;
    shown = 0;
    clear();
    draw();
    let opened;
    try {
      opened = await startCapture({deviceId: device, limitSeconds: TAKE_LIMIT_SECONDS, onLevel: level, onEnd: ended});
    } catch (error) {
      if (state !== 'requesting') return;
      state = 'idle';
      message = captureMessage(error);
      draw();
      return;
    }
    // Cancelled, project changed or navigated away while the browser asked for permission.
    if (state !== 'requesting' || !connected()) { opened.cancel(); return; }
    session = opened;
    state = 'recording';
    await refreshDevices();
    if (state === 'recording') draw();
  }
  function level({peak, clipped, seconds: elapsed}) {
    if (!connected()) return;
    liveClipped = clipped;
    const meter = container.querySelector('[data-take-level]');
    // Peak hold with a short decay keeps brief sounds visible on the meter.
    shown = Math.max(Math.min(1, peak), shown * .85);
    if (meter) meter.value = shown;
    const clip = container.querySelector('[data-take-clip]');
    if (clip) clip.hidden = !clipped;
    const status = container.querySelector('[data-take-time]');
    if (status) status.textContent = `${seconds(elapsed)} of ${TAKE_LIMIT_SECONDS} s`;
  }
  function ended({reason, take: finished, error}) {
    session = null;
    if (!container.isConnected) { state = 'idle'; return; }
    if (reason === 'limit') {
      ready(finished, `Stopped at the ${TAKE_LIMIT_SECONDS} s take limit.`);
    } else {
      state = 'idle';
      message = error?.message || 'The microphone stopped. The take was discarded.';
      draw();
    }
  }
  function ready(finished, text = '') {
    take = finished;
    selection = [0, take.frames];
    state = 'ready';
    message = text;
    draw();
  }
  async function stop() {
    if (!session) return;
    performance.mark('mia-take-stop');
    const current = session;
    session = null;
    try { ready(await current.stop()); } catch (error) { state = 'idle'; message = error.message; draw(); }
  }
  function cancel() {
    abandon('Recording cancelled. Nothing was kept.');
    draw();
  }
  function discard() {
    clear();
    state = 'idle';
    message = 'Take discarded. Nothing was kept.';
    draw();
  }
  function play(useVariation) {
    if (!take) return;
    const source = useVariation ? lightVariation(take, {start: selection[0], end: selection[1], ...variation})
      : lightVariation(take, {start: selection[0], end: selection[1]});
    audition(useVariation ? 'Take · variation preview' : 'Take · selection', url(encodeWav(source)));
    message = source.frames < 2 ? 'The selection is too short to hear.' : '';
    const status = container.querySelector('[data-take-message]');
    if (status) status.textContent = message;
  }
  async function save(values) {
    if (!take || !project?.editable || state === 'saving') return;
    const kept = take, region = selection.slice(), name = values.name.trim() || `Take ${stamp()}`;
    remember('take-creator', values.creator);
    const label = (kept.device || 'the default microphone').slice(0, 200);
    const date = today();
    const rights = {creator: values.creator.trim(), source: `Microphone take recorded in Mia from ${label}`, acquired: date,
      method: 'original', evidence: `Self-recorded in Mia on ${date}; the creator attests that they performed and recorded this take.`,
      license: 'Self-recorded; all rights reserved by the creator', recording_rights: 'Owned by the creator (self-recorded)',
      composition_rights: values.composition_rights.trim(), attribution: '', use: true, modify: true,
      commercial: values.commercial === 'on', redistribute: values.redistribute === 'on'};
    const filename = `take-${date}-${stamp().replace(':', '')}.wav`;
    state = 'saving';
    draw();
    try {
      await keep({blob: encodeWav(kept), filename, name, rights, selection: region});
      if (take === kept) clear();
      state = 'idle';
      message = '';
      if (container.isConnected) draw();
    } catch (error) {
      state = 'ready';
      message = `The take was not kept: ${error.message}`;
      draw();
    }
  }

  function waveform() {
    const buckets = waveformBuckets(take, 300), x = frame => frame * 600 / take.frames;
    return `<svg class="chart" data-take-wave viewBox="0 0 600 78" role="img" aria-label="Recorded take waveform">
      <rect data-take-selection x="${x(selection[0])}" width="${x(selection[1]) - x(selection[0])}" y="0" height="78" class="wave-selection"/>
      <path d="M0 39H600" stroke="currentColor" opacity=".3"/>
      <path d="${buckets.map(([min, max], i) => `M${(i + .5) * 2} ${39 - 37 * Math.max(-1, min)}V${39 - 37 * Math.min(1, max)}`).join('')}" class="wave-trace" stroke-width="2"/></svg>`;
  }
  function draw() {
    if (!container.isConnected && state !== 'idle') return;
    // The finished take and its selection, for page-local consumers such as Melody to notes; null when there is none.
    onTake(take && (state === 'ready' || state === 'saving') ? {take, selection: selection.slice()} : null);
    if (!project) { container.hidden = true; container.innerHTML = ''; return; }
    container.hidden = false;
    const intro = `<p class="muted">Record a short whistle or hum from a microphone. Mia asks the browser for access when you start, records up to ${TAKE_LIMIT_SECONDS} s, never plays the input back while recording, and keeps nothing until you choose Keep.</p>`;
    let content;
    if (!project.editable) content = `<p>${escape(project.reason || 'Recording needs an editable project.')}</p>`;
    else if (!support.ok) content = `<p>${escape(support.reason)}</p>`;
    else if (state === 'idle') content = `<div class="tools"><label>Microphone <select name="take-device">
        <option value="">Default microphone</option>${devices.filter(item => item.id && item.id !== 'default').map(item =>
          `<option value="${escape(item.id)}" ${item.id === device ? 'selected' : ''}>${escape(item.label)}</option>`).join('')}</select></label>
        <button type="button" data-take="start">Start recording</button></div>`;
    else if (state === 'requesting') content = `<div class="tools"><span>Waiting for microphone access…</span>
        <button type="button" data-take="cancel">Cancel</button></div>`;
    else if (state === 'recording') content = `<div class="tools take-recording"><span class="take-live">● Recording</span>
        <span data-take-time>${seconds(session?.seconds() || 0)} of ${TAKE_LIMIT_SECONDS} s</span>
        <label>Input level <meter data-take-level min="0" max="1" low=".5" high=".9" optimum=".3" value="0"></meter></label>
        <strong data-take-clip class="take-clip" ${liveClipped ? '' : 'hidden'}>Clipping</strong>
        <button type="button" data-take="stop">Stop</button><button type="button" data-take="cancel">Cancel</button></div>
        <p class="muted">${escape(session?.device || 'Default microphone')}</p>`;
    else {
      const rate = take.sampleRate, warnings = [];
      if (take.silent) warnings.push('This take is silent. Check the microphone input or level, then record again.');
      if (take.clipped) warnings.push(`${take.clipped} samples reached full scale (clipping). Move away from the microphone or lower its input level.`);
      const field = (name, label, value, step, min, max) =>
        `<label>${label} <input name="${name}" type="number" step="${step}" min="${min}" max="${max}" value="${value}" required></label>`;
      const busy = state === 'saving' ? 'disabled' : '';
      content = `<p>${seconds(take.frames / rate)} · ${rate} Hz · mono · peak ${dbfs(take.peak)} · ${escape(take.device || 'default microphone')}</p>
        ${warnings.map(text => `<p class="take-warning" role="alert">${escape(text)}</p>`).join('')}
        ${waveform()}
        <form class="tools" data-take-form="variation">
          ${field('start', 'Start (s)', (selection[0] / rate).toFixed(3), '0.001', 0, (take.frames / rate).toFixed(3))}
          ${field('end', 'End (s)', (selection[1] / rate).toFixed(3), '0.001', 0, (take.frames / rate).toFixed(3))}
          ${field('gainDb', 'Gain (dB)', variation.gainDb, '0.5', -24, 24)}
          ${field('fadeIn', 'Fade in (s)', variation.fadeIn, '0.01', 0, 5)}
          ${field('fadeOut', 'Fade out (s)', variation.fadeOut, '0.01', 0, 5)}
          ${field('playbackRate', 'Playback rate', variation.playbackRate, '0.01', 0.25, 4)}
          <button type="button" data-take="play" ${busy}>Audition selection</button>
          <button type="submit" ${busy}>Audition variation</button></form>
        <p class="muted">Playback rate changes pitch and length together. For pitch shift or time stretch that preserves the other, keep the take and use the Recipe in Sample Lab.</p>
        <form class="tools" data-take-form="keep">
          <label>Take name <input name="name" maxlength="120" value="Take ${escape(stamp())}" required></label>
          <label>Creator <input name="creator" maxlength="180" value="${escape(preference('take-creator', ''))}" required></label>
          <label>Composition rights <input name="composition_rights" maxlength="300" value="Original material by the creator" required></label>
          <label><input type="checkbox" name="commercial"> Allow commercial use</label>
          <label><input type="checkbox" name="redistribute"> Allow redistribution</label>
          <label><input type="checkbox" name="attest" required> I performed and recorded this take myself</label>
          <button ${busy}>${state === 'saving' ? 'Keeping take…' : 'Keep take in project'}</button>
          <button type="button" data-take="discard" ${busy}>Discard take</button></form>`;
    }
    container.innerHTML = `<h2>Record a take</h2>${intro}${content}<p role="status" class="muted" data-take-message>${escape(message)}</p>`;
  }
  const frameAt = (svg, event) => {
    const box = svg.getBoundingClientRect();
    return Math.round(Math.min(1, Math.max(0, (event.clientX - box.x) / box.width)) * take.frames);
  };
  const highlight = ([first, last]) => {
    const rect = container.querySelector('[data-take-selection]');
    if (!rect) return;
    rect.setAttribute('x', first * 600 / take.frames);
    rect.setAttribute('width', (last - first) * 600 / take.frames);
  };
  container.addEventListener('click', event => {
    const action = event.target.closest('[data-take]')?.dataset.take;
    if (action === 'start') void start();
    if (action === 'stop') void stop();
    if (action === 'cancel') cancel();
    if (action === 'discard') discard();
    if (action === 'play') {
      try { play(false); } catch (error) { message = error.message; container.querySelector('[data-take-message]').textContent = message; }
    }
  });
  container.addEventListener('change', event => {
    if (event.target.name === 'take-device') { device = event.target.value; remember('take-device', device); }
    const form = event.target.closest('[data-take-form=variation]');
    if (form && take) {
      const values = Object.fromEntries(new FormData(form));
      const first = Math.round(Number(values.start) * take.sampleRate), last = Math.round(Number(values.end) * take.sampleRate);
      if (Number.isFinite(first) && Number.isFinite(last) && last > first) {
        selection = [Math.max(0, first), Math.min(take.frames, last)];
        highlight(selection);
        onTake({take, selection: selection.slice()});
      }
      for (const key of Object.keys(variation)) if (Number.isFinite(Number(values[key]))) variation[key] = Number(values[key]);
    }
  });
  container.addEventListener('submit', event => {
    const action = event.target.dataset.takeForm;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === 'keep') void save(Object.fromEntries(new FormData(event.target)));
    if (action === 'variation') {
      try { play(true); } catch (error) { message = error.message; container.querySelector('[data-take-message]').textContent = message; }
    }
  });
  container.addEventListener('pointerdown', event => {
    const svg = event.target.closest('[data-take-wave]');
    if (!svg || !take || event.button !== 0) return;
    const frame = frameAt(svg, event);
    gesture = {id: event.pointerId, svg, start: frame};
    svg.setPointerCapture(event.pointerId);
  });
  container.addEventListener('pointermove', event => {
    if (gesture?.id !== event.pointerId) return;
    const frame = frameAt(gesture.svg, event);
    highlight([Math.min(gesture.start, frame), Math.max(gesture.start, frame)]);
  });
  container.addEventListener('pointerup', event => {
    if (gesture?.id !== event.pointerId) return;
    const frames = [gesture.start, frameAt(gesture.svg, event)].sort((a, b) => a - b);
    gesture = null;
    if (frames[1] > frames[0]) { selection = frames; draw(); } else highlight(selection);
  });
  container.addEventListener('pointercancel', () => { gesture = null; if (take) highlight(selection); });
  // Navigation replaces the workspace; any later level report or permission answer then releases the microphone.
  const leave = () => queueMicrotask(connected);
  const unload = () => abandon();
  window.addEventListener('hashchange', leave);
  window.addEventListener('pagehide', unload);
  function detach() { window.removeEventListener('hashchange', leave); window.removeEventListener('pagehide', unload); }

  if (support.ok) void refreshDevices().then(() => { if (state === 'idle' && container.isConnected) draw(); });
  return {
    // project: {id, editable, reason}. A different project cancels an open recording; a finished take stays local.
    setProject(next) {
      if (project?.id !== next?.id && (state === 'recording' || state === 'requesting')) abandon('Recording cancelled because the project changed. Nothing was kept.');
      else if (project && next && project.id === next.id && project.editable === next.editable) return;
      project = next;
      draw();
    },
    dispose() { abandon(); clear(); detach(); },
    get state() { return state; },
  };
}
