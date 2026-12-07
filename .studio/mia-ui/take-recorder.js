// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab's microphone take recorder: the interface around mic-capture.js. A take lives only in this page until
// the artist keeps it; keeping hands a WAV to the existing recording import. Leaving the recorder, changing project,
// cancelling, stopping or a device failure always releases the microphone. Listening to and editing a finished take
// is the Audio Editor's work (audio-editor.js); this module records, keeps and discards.
import {escape, preference, remember} from "/ui.js";
import {TAKE_LIMIT_SECONDS, captureMessage, encodeWav, listInputs, microphoneSupport, startCapture} from "/mic-capture.js";

// A finished take that was neither kept nor discarded survives leaving and reopening Sample Lab in this page.
let retained = null;
let takeCount = 0;
export const hasUnkeptTake = () => Boolean(retained);

const seconds = value => `${value.toFixed(2)} s`;
const dbfs = value => value > 0 ? `${(20 * Math.log10(value)).toFixed(1)} dBFS` : '−∞ dBFS';
const today = () => new Date().toLocaleDateString('en-CA');
const stamp = () => new Date().toTimeString().slice(0, 5);

export function createTakeRecorder(container, {keep, onTake = () => {}, onEdit = () => {}}) {
  let project = null, session = null, take = retained?.take || null, state = take ? 'ready' : 'idle', message = '', devices = [];
  let device = preference('take-device', ''), liveClipped = 0, shown = 0, edited = null;
  const support = microphoneSupport();

  const clear = () => {
    take = null;
    retained = null;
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
    take.key = `take:${++takeCount}`;
    retained = {take};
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
    message = edited ? 'Take and its edits discarded. Nothing was kept.' : 'Take discarded. Nothing was kept.';
    edited = null;
    draw();
  }
  async function save(values) {
    if (!take || !project?.editable || state === 'saving') return;
    const kept = take, name = values.name.trim() || `Take ${stamp()}`;
    const sequenceName = edited && values.sequence_name !== undefined ? values.sequence_name.trim() : '';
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
      await keep({blob: encodeWav(kept), filename, name, rights, take: kept, sequenceName});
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

  function draw() {
    if (!container.isConnected && state !== 'idle') return;
    // The finished take, for page-local consumers (the Audio Editor, Melody to notes); null when there is none.
    onTake(take && (state === 'ready' || state === 'saving') ? take : null);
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
      const busy = state === 'saving' ? 'disabled' : '';
      content = `<p>${seconds(take.frames / rate)} · ${rate} Hz · mono · peak ${dbfs(take.peak)} · ${escape(take.device || 'default microphone')}</p>
        ${warnings.map(text => `<p class="take-warning" role="alert">${escape(text)}</p>`).join('')}
        <div class="tools"><button type="button" data-take="edit" ${busy}>Edit the take in the Audio Editor</button></div>
        <form class="tools" data-take-form="keep">
          <label>Take name <input name="name" maxlength="120" value="Take ${escape(stamp())}" required></label>
          <label>Creator <input name="creator" maxlength="180" value="${escape(preference('take-creator', ''))}" required></label>
          <label>Composition rights <input name="composition_rights" maxlength="300" value="Original material by the creator" required></label>
          <label><input type="checkbox" name="commercial"> Allow commercial use</label>
          <label><input type="checkbox" name="redistribute"> Allow redistribution</label>
          <label><input type="checkbox" name="attest" required> I performed and recorded this take myself</label>
          <fieldset class="take-sequence" data-take-sequence ${edited ? '' : 'hidden'}><legend>Edited sequence</legend>
            <label>Edited sequence name <input name="sequence_name" maxlength="120" value="Take ${escape(stamp())} · edited"></label>
            <span class="muted" data-take-sequence-summary>${edited ? escape(edited.text) : ''}</span>
            <span class="muted">Leave the name empty to keep only the original take; the edits stay in the editor.</span></fieldset>
          <button ${busy}>${state === 'saving' ? 'Keeping take…' : edited ? 'Keep take and edited sequence' : 'Keep take in project'}</button>
          <button type="button" data-take="discard" ${busy}>Discard take</button></form>`;
    }
    container.innerHTML = `<h2>Record a take</h2>${intro}${content}<p role="status" class="muted" data-take-message>${escape(message)}</p>`;
  }
  container.addEventListener('click', event => {
    const action = event.target.closest('[data-take]')?.dataset.take;
    if (action === 'start') void start();
    if (action === 'stop') void stop();
    if (action === 'cancel') cancel();
    if (action === 'discard') discard();
    if (action === 'edit' && take) onEdit(take);
  });
  container.addEventListener('change', event => {
    if (event.target.name === 'take-device') { device = event.target.value; remember('take-device', device); }
  });
  container.addEventListener('submit', event => {
    const action = event.target.dataset.takeForm;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === 'keep') void save(Object.fromEntries(new FormData(event.target)));
  });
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
    dispose() { abandon(); detach(); },
    // edited: {text} describing the Audio Editor's edits of this take, or null when it plays the take unchanged.
    setEdited(next) {
      edited = next;
      const box = container.querySelector('[data-take-sequence]');
      if (!box) return;
      box.hidden = !edited;
      const summary = box.querySelector('[data-take-sequence-summary]');
      if (summary) summary.textContent = edited?.text || '';
      const button = container.querySelector('[data-take-form=keep] > button:not([type])');
      if (button && state === 'ready') button.textContent = edited ? 'Keep take and edited sequence' : 'Keep take in project';
    },
    get state() { return state; },
  };
}
