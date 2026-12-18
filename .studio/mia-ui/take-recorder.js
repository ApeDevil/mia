// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab's microphone take recorder: the interface around mic-capture.js. A take lives only in this page until
// the artist keeps it; keeping hands a WAV to the existing recording import. Leaving Sample Lab, changing project,
// cancelling, stopping or a device failure always releases the microphone. Since #39 the recorder draws its controls
// (Record, the live level, Stop and Cancel) in Sample Lab's header; the finished take becomes the original lane, and
// the keep form appears in the inspector when the artist chooses Keep. Keeping asks for no declarations.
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
  takeName(take);
  retained = {take};
  return take;
}
export const retainedTake = () => retained?.take || null;

const seconds = value => `${value.toFixed(2)} s`;
export const dbfs = value => value > 0 ? `${(20 * Math.log10(value)).toFixed(1)} dBFS` : '−∞ dBFS';
const today = () => new Date().toLocaleDateString('en-CA');
const clockTime = (date = new Date()) => date.toTimeString().slice(0, 5);

// A take's generated name: when it finished recording, to the minute. Given once; renaming is optional.
export const takeName = take => (take.name ||= `Take ${clockTime()}`);

// What keeping a microphone take records about it: where and when it was recorded, nothing more. It claims no
// creator, performance, ownership or permission beyond use in its own project; its credits and permissions stay
// unresolved until the person settles them (docs/architecture/attribution.md). external: the take contains material
// the person did not create, so creator defaults never apply to it.
export function takeRights({device = '', date, attribution = '', external = false}) {
  const label = (device || 'the default microphone').slice(0, 200);
  return {review_status: 'deferred', creator: '', source: `Microphone take recorded in Mia from ${label}`, acquired: date,
    method: external ? 'external' : 'original',
    evidence: `Recorded in Mia on ${date}. No authorship, performance, ownership or permission was declared when it was kept.`,
    license: 'Not declared', recording_rights: 'Not declared', composition_rights: 'Not declared',
    attribution: String(attribution || '').trim().slice(0, 300), use: true, modify: true, commercial: false, redistribute: false};
}

// container: the header slot for the record controls. keep({blob, filename, name, rights, take, sequenceName}) keeps a
// take; onTake(take|null) reports the finished take; onChange() asks Sample Lab to redraw what depends on the state;
// onLevel({peak, seconds}) follows the input level while recording.
export function createTakeRecorder(container, {keep, onTake = () => {}, onChange = () => {}, onLevel = () => {}}) {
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
    onLevel({peak: shown, seconds: elapsed});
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
    takeName(take);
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
  // The optional keep inputs live on the take, so a repaint or a failed keep never loses what was typed.
  function note(values) {
    if (!take) return;
    if (values.name !== undefined) { take.name = String(values.name).trim().slice(0, 120); take.renamed = true; }
    if (values.attribution !== undefined) take.attribution = String(values.attribution).slice(0, 300);
    if (values.external !== undefined) take.external = values.external === true || values.external === 'on';
  }
  async function save(values, {edited = false} = {}) {
    if (!take || !project?.editable || state === 'saving') return;
    note({...values, external: values.external === 'on'});
    const kept = take, name = (values.name || '').trim() || takeName(kept);
    const sequenceName = edited && values.sequence_name !== undefined ? values.sequence_name.trim() : '';
    const rights = takeRights({device: kept.device, date: today(), attribution: values.attribution, external: values.external === 'on'});
    const date = rights.acquired;
    const filename = `take-${date}-${clockTime().replace(':', '')}.wav`;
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

  // The keep form: one button, with the take's name, attribution and the external flag optional and folded away.
  // Keeping declares nothing about authorship, performance, ownership or permissions (takeRights). edited: a
  // description of the take's edits, which can be kept as a named edited sequence at the same time. submit: the label
  // of the keep button where keeping is the first half of another action (Add to Arrangement).
  function keepForm({edited = null, submit = '', discard = true} = {}) {
    if (!take || !project) return '';
    if (!project.editable) return `<p>${escape(project.reason || 'Keeping a take needs an editable project.')}</p>`;
    const busy = state === 'saving' ? 'disabled' : '';
    return `<form class="tools lab-form" data-take-form="keep" aria-label="Keep the take">
      <button class="primary" data-take-add ${busy}>${state === 'saving' ? 'Keeping take…' : submit ? escape(submit) : edited ? 'Keep take and edited sequence' : 'Keep take in project'}</button>
      ${discard ? `<button type="button" data-take="discard" ${busy}>Discard take</button>` : ''}
      <details class="take-options" data-take-options ${take.renamed || take.attribution || take.external ? 'open' : ''}><summary>Name and credits <span class="quiet">optional</span></summary>
        <label>Take name <input name="name" maxlength="120" value="${escape(takeName(take))}"></label>
        <label>Attribution <input name="attribution" maxlength="300" value="${escape(take.attribution || '')}" placeholder="Who or what is heard, if you want to note it"></label>
        <label class="choice"><input type="checkbox" name="external" ${take.external ? 'checked' : ''}> Contains material I did not create</label>
        <span class="muted">Credits and permissions stay open until you settle them, also later.</span></details>
      ${edited ? `<fieldset class="take-sequence" data-take-sequence><legend>Edited sequence</legend>
        <label>Edited sequence name <input name="sequence_name" maxlength="120" value="${escape(takeName(take))} · edited"></label>
        <span class="muted" data-take-sequence-summary>${escape(edited)}</span>
        <span class="muted">Leave the name empty to keep only the original take; the edits stay in the lanes.</span></fieldset>` : ''}</form>`;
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
    note,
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
