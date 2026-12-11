// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab's microphone take recorder: the interface around mic-capture.js. A take lives only in this page until
// the artist keeps it; keeping hands a WAV to the existing recording import. Leaving Sample Lab, changing project,
// cancelling, stopping or a device failure always releases the microphone. Since #39 the recorder draws its controls
// (Record, the live level, Stop and Cancel) in Sample Lab's header; the finished take becomes the original lane, and
// the Keep form with its ownership declarations appears in the inspector when the artist chooses Keep.
import {escape, icon, preference, remember} from "/ui.js";
import {TAKE_LIMIT_SECONDS, captureMessage, encodeWav, listInputs, microphoneSupport, startCapture} from "/mic-capture.js";

// A finished take that was neither kept nor discarded survives leaving and reopening Sample Lab in this page.
let retained = null;
let takeCount = 0;
export const hasUnkeptTake = () => Boolean(retained);
// A take recorded elsewhere in this page (Arrangement's voice overdub, #67) becomes the unkept take, as if it had been
// recorded here: Sample Lab opens it, Keep keeps it. Returns the take with its page-local key.
export function retainTake(take) {
  take.key ||= `take:${++takeCount}`;
  retained = {take};
  return take;
}
export const retainedTake = () => retained?.take || null;

const seconds = value => `${value.toFixed(2)} s`;
export const dbfs = value => value > 0 ? `${(20 * Math.log10(value)).toFixed(1)} dBFS` : '−∞ dBFS';
const today = () => new Date().toLocaleDateString('en-CA');
const stamp = () => new Date().toTimeString().slice(0, 5);

// container: the header slot for the record controls. keep({blob, filename, name, rights, take, sequenceName}) keeps a
// take; onTake(take|null) reports the finished take; onChange() asks Sample Lab to redraw what depends on the state.
export function createTakeRecorder(container, {keep, onTake = () => {}, onChange = () => {}}) {
  let project = null, session = null, take = retained?.take || null, state = take ? 'ready' : 'idle', message = '', devices = [];
  let device = preference('take-device', ''), liveClipped = 0, shown = 0;
  const support = microphoneSupport();

  const clear = () => { take = null; retained = null; };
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
    if (!project?.editable || state === 'requesting' || state === 'recording' || state === 'saving') return;
    message = '';
    state = 'requesting';
    liveClipped = 0;
    shown = 0;
    // A new recording replaces an unkept take, as Record always has: the previous take is discarded first.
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
    take.key ||= `take:${++takeCount}`;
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
  function discard(edited = false) {
    if (state === 'saving') return;
    clear();
    state = 'idle';
    message = edited ? 'Take and its edits discarded. Nothing was kept.' : 'Take discarded. Nothing was kept.';
    draw();
  }
  async function save(values, {edited = false} = {}) {
    if (!take || !project?.editable || state === 'saving') return;
    const kept = take, name = (values.name || '').trim() || `Take ${stamp()}`;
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
      throw error;
    }
  }

  // The Keep form for the inspector: the ownership declarations a self-recorded take carries. edited: a description
  // of the take's edits, which can be kept as a named edited sequence at the same time.
  // submit: the label of the keep button where keeping is the first half of another action (Arrangement's creative
  // dock keeps and then places the take, #65).
  function keepForm({edited = null, submit = ''} = {}) {
    if (!take || !project) return '';
    if (!project.editable) return `<p>${escape(project.reason || 'Keeping a take needs an editable project.')}</p>`;
    const busy = state === 'saving' ? 'disabled' : '';
    return `<form class="tools lab-form" data-take-form="keep" aria-label="Keep the take">
      <label>Take name <input name="name" maxlength="120" value="Take ${escape(stamp())}" required></label>
      <label>Creator <input name="creator" maxlength="180" value="${escape(preference('take-creator', ''))}" required></label>
      <label>Composition rights <input name="composition_rights" maxlength="300" value="Original material by the creator" required></label>
      <label class="choice"><input type="checkbox" name="commercial"> Allow commercial use</label>
      <label class="choice"><input type="checkbox" name="redistribute"> Allow redistribution</label>
      <label class="choice"><input type="checkbox" name="attest" required> I performed and recorded this take myself</label>
      ${edited ? `<fieldset class="take-sequence" data-take-sequence><legend>Edited sequence</legend>
        <label>Edited sequence name <input name="sequence_name" maxlength="120" value="Take ${escape(stamp())} · edited"></label>
        <span class="muted" data-take-sequence-summary>${escape(edited)}</span>
        <span class="muted">Leave the name empty to keep only the original take; the edits stay in the lanes.</span></fieldset>` : ''}
      <button class="primary" ${busy}>${state === 'saving' ? 'Keeping take…' : submit ? escape(submit) : edited ? 'Keep take and edited sequence' : 'Keep take in project'}</button>
      <button type="button" data-take="discard" ${busy}>Discard take</button></form>
      <p class="quiet">Keeping registers the complete take as a private project Recording (self-recorded, original); its audio never changes afterwards.</p>`;
  }

  function draw() {
    if (!container.isConnected && state !== 'idle') return;
    // The finished take, for the lanes and transformations; null when there is none.
    onTake(take && (state === 'ready' || state === 'saving') ? take : null);
    if (!project) { container.innerHTML = ''; onChange(); return; }
    let content;
    const disabled = !project.editable || !support.ok;
    const why = !project.editable ? project.reason || 'Recording needs an editable project.' : support.reason;
    if (state === 'requesting') content = `<span class="lab-live">Waiting for microphone access…</span>
        <button type="button" data-take="cancel">${icon('stop')}<span>Cancel</span></button>`;
    else if (state === 'recording') content = `<span class="take-live" role="status">● Recording</span>
        <span data-take-time class="lab-clock">${seconds(session?.seconds() || 0)} of ${TAKE_LIMIT_SECONDS} s</span>
        <meter data-take-level min="0" max="1" low=".5" high=".9" optimum=".3" value="0" aria-label="Input level" title="${escape(session?.device || 'Default microphone')}"></meter>
        <strong data-take-clip class="take-clip" ${liveClipped ? '' : 'hidden'}>Clipping</strong>
        <button type="button" class="primary" data-take="stop">${icon('stop')}<span>Stop</span></button>
        <button type="button" data-take="cancel"><span>Cancel</span></button>`;
    else content = `<button type="button" class="lab-record" data-take="start" ${disabled || state === 'saving' ? 'disabled' : ''}
          title="${escape(disabled ? why : `Record a take of up to ${TAKE_LIMIT_SECONDS} s from the microphone. The input is never played back.`)}">${icon('record')}<span>Record</span></button>
        ${support.ok && project.editable ? `<label class="lab-device"><span class="sr-only">Microphone</span><select name="take-device" title="Microphone input">
          <option value="">Mic</option>${devices.filter(item => item.id && item.id !== 'default').map(item =>
            `<option value="${escape(item.id)}" ${item.id === device ? 'selected' : ''}>${escape(item.label)}</option>`).join('')}</select></label>` : ''}`;
    container.innerHTML = content;
    onChange();
  }
  container.addEventListener('click', event => {
    const action = event.target.closest('[data-take]')?.dataset.take;
    if (action === 'start') void start();
    if (action === 'stop') void stop();
    if (action === 'cancel') cancel();
  });
  container.addEventListener('change', event => {
    if (event.target.name === 'take-device') { device = event.target.value; remember('take-device', device); }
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
    // Stops a running recording and keeps the take in this page, as the Stop button does (a host leaving or switching
    // tools without losing what was recorded). A pending permission request is cancelled instead.
    async finish() { if (state === 'requesting') cancel(); else if (session) await stop(); },
    keepForm,
    save,
    discard,
    // A take recorded against the song (#67) replaces the unkept take; the dock asked first when one existed.
    adopt(next, text = '') {
      if (state === 'recording' || state === 'requesting' || state === 'saving') return false;
      retainTake(next);
      ready(next, text);
      return true;
    },
    get take() { return take && (state === 'ready' || state === 'saving') ? take : null; },
    get state() { return state; },
    get message() { return message; },
    clearMessage() { message = ''; },
  };
}
