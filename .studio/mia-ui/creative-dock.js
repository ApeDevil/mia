// SPDX-License-Identifier: GPL-3.0-or-later
// Arrangement's creative dock (#65): the existing LYNXtone Keyboard and microphone take recorder in a collapsible,
// resizable lower panel, so an idea is played, captured and placed without leaving the arrangement.
//
// Reuse boundary. The dock owns only its frame (tool switch, insertion point, size, collapse) and the draft lane it
// draws in the arrangement. Playing, capture, the capture editor, the Instrument choice and the notes handoff are the
// Keyboard panel itself (keyboard-panel.js, mounted here with `dock: true`); recording is Sample Lab's take recorder
// (take-recorder.js), whose unkept take is the same page-local take Sample Lab opens; placing audio is the existing
// Recording import followed by one `audio_clip_add`. Nothing here writes on its own: a draft is page-local until an
// explicit Add, which goes through the same revision-checked Core operations as the full workspaces.
//
// Time. A free capture is recorded in elapsed seconds with playback stopped. Playing along and recording against the
// song (#66, overdub.js) run the song, the metronome and the live notes on the Keyboard's one audio clock, which the
// shared transport follows; a captured pass is placed at the passage start by what was audible. The insertion point
// is a quarter-note beat chosen in the arrangement; the draft lane shows the draft from there through the
// composition's Tempo Map (musical-time.js, display only). Adding converts through Core (`time_convert`) or places an
// Audio Clip at that beat, so tempo changes inside the passage are honoured.
import {escape, icon, preference, remember} from '/ui.js';
import {timeMap} from '/musical-time.js';
import {createTakeRecorder, dbfs, hasUnkeptTake} from '/take-recorder.js';
import {encodeWav} from '/mic-capture.js';
import {createOverdub} from '/overdub.js';

export const DOCK_TOOLS = Object.freeze([['keyboard', 'Keyboard', 'keys'], ['microphone', 'Microphone', 'voice']]);
export const DOCK_LIMITS = Object.freeze({min: 160, max: 760, default: 340});
const clock = seconds => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;
const round = value => Math.round(value * 1000) / 1000;
const stamp = () => new Date().toTimeString().slice(0, 5);
const short = sha => (sha || '').slice(0, 10);

// The arrangement position of a draft that lasts `seconds` from `anchor` (beats), through the project's Tempo Map.
export function draftSpan(project, anchor, seconds) {
  const map = timeMap(project);
  const start = Math.max(0, Number(anchor) || 0);
  return {start, end: map.beats(map.seconds(start) + Math.max(0, seconds)), map};
}

// The peaks of a take for its ghost waveform: `bins` maxima of |x|, computed once per take.
export function takePeaks(take, bins = 160) {
  const peaks = new Float32Array(bins), n = take?.samples?.length || 0;
  if (!n) return peaks;
  for (let b = 0; b < bins; b++) {
    let most = 0;
    for (let i = Math.floor(b * n / bins), end = Math.floor((b + 1) * n / bins); i < end; i++) { const v = Math.abs(take.samples[i]); if (v > most) most = v; }
    peaks[b] = most;
  }
  return peaks;
}

// op: Core operations. token: the session promise ({token}). keyboard: the Keyboard panel. transport: the shared
// transport (listening to a take is an Audition on it). playheadBeat(detail): the arrangement beat of the audible,
// timing-verified render, or undefined. selectionStart(detail): {beat, label} of the arrangement selection, or null.
// refresh(): repaints Studio after an edit. expand(tool): opens the full workspace of a tool. onLayout(): the dock
// opened, closed or collapsed. closeEditor(): makes room by closing the detail editor when the dock opens.
// stems: the stem monitor's loaded set for playing along (overdub.js).
export function createCreativeDock({op, token, keyboard, transport, playheadBeat = () => undefined, selectionStart = () => null,
  refresh = async () => {}, expand = () => {}, onLayout = () => {}, closeEditor = () => {}, stems}) {
  const saved = preference('creative-dock', {}) || {};
  let open = Boolean(saved.open), collapsed = Boolean(saved.collapsed);
  let tool = DOCK_TOOLS.some(([id]) => id === saved.tool) ? saved.tool : 'keyboard';
  let detail = null, attachedProject = null, attached = false, keyboardHeld = false, message = '';
  const insertion = new Map();                 // project → beat (page-local, never written)
  // The microphone: Sample Lab's recorder in this dock's slot, created when the tool is shown and disposed on leaving.
  let recorder = null, take = null, takeProject = null, peaks = null, listenUrl = null, replaceAsked = false;
  let added = null, unplaced = null, placing = false, micTrack = '';

  const root = document.createElement('section');
  root.className = 'creative-dock';
  root.id = 'creative-dock';
  root.setAttribute('aria-label', 'Creative dock');
  // While Studio repaints, the dock waits here: still connected, so a running capture or recording is never cut.
  const park = document.createElement('div');
  park.hidden = true;
  park.id = 'creative-dock-park';
  const parkDock = () => { if (!park.isConnected) document.body.append(park); if (root.parentElement !== park) park.append(root); };

  const save = () => remember('creative-dock', {open, collapsed, tool});
  const projectId = () => detail?.project.id ?? null;
  const anchor = () => insertion.get(projectId()) ?? 0;
  const writable = () => Boolean(detail && !detail.protected && detail.project.schema_version === 2);
  const holdsKeyboard = () => open && !collapsed && tool === 'keyboard';
  // Playing along and recording against the song (#66), above the Keyboard.
  const overdub = createOverdub({op, keyboard, transport, stems, anchor: () => anchor(), onChange: () => paintLane()});

  // ---- The insertion point ----------------------------------------------------------------------------------
  function setAnchor(beat, {from = ''} = {}) {
    if (!detail) return;
    const value = round(Math.max(0, Number(beat) || 0));
    insertion.set(projectId(), value);
    keyboard.setAnchor(value);
    if (from) message = `Insertion point set ${from}: ${where(value)}.`;
    paintBar(); paintLane(); paintMicrophone();
  }
  function where(beat) {
    const map = timeMap(detail.project);
    return `bar ${map.label(beat)} (beat ${round(beat)}, ${clock(map.seconds(beat))})`;
  }
  function barStep(direction) {
    const map = timeMap(detail.project), beat = anchor();
    const here = map.barOf(beat);
    if (direction < 0) return Math.max(0, here.offset > 1e-9 ? here.start : map.barOf(Math.max(0, here.start - 1e-6)).start);
    return here.start + here.length;
  }

  // ---- Drafts -----------------------------------------------------------------------------------------------
  // The keyboard draft from the panel (its own lifetime rules: one per project, kept while the page is open).
  function keyboardDraft() {
    const draft = keyboard.draft();
    return draft && draft.project === projectId() ? draft : null;
  }
  // The microphone take belongs to the project it was recorded in: another project never shows or adds it.
  const micDraft = () => take && takeProject === projectId() ? take : null;

  function blockMarkup({kind, start, end, label, detailText, inner = '', active, state}) {
    const p = detail.project, total = Math.max(p.beats, 1e-9);
    const left = Math.min(100, 100 * start / total), width = Math.max(0.4, Math.min(100 - left, 100 * (end - start) / total));
    const beyond = end - p.beats;
    return `<button type="button" class="music-block draft-block ${kind === 'keyboard' ? 'f-intent' : 'f-audio'}${active ? '' : ' inactive'}" data-draft="${kind}" data-draft-state="${state}"
      aria-label="${escape(`${label}: ${detailText}. Arrow keys move the insertion point.`)}" title="${escape(`${label} · ${detailText}${beyond > 1e-6 ? ` · passes the arrangement end by ${round(beyond)} beats` : ''}`)}"
      style="--at:${left}%;--length:${width}%;grid-row:${kind === 'keyboard' ? 1 : 2}">
      <span>${icon(kind === 'keyboard' ? 'keys' : 'voice')}${escape(label)}</span>${inner}<small>${escape(detailText)}${beyond > 1e-6 ? ' · past the end' : ''}</small></button>`;
  }
  function keyboardBlock() {
    const live = overdub.live();
    if (live) {
      const map = timeMap(detail.project), from = map.seconds(live.start);
      const notes = live.notes.map(n => {
        const span = Math.max(1e-9, live.end - live.start);
        const a = map.beats(from + n.onset) - live.start, b = map.beats(from + n.offset) - live.start;
        return `<i style="left:${(100 * a / span).toFixed(3)}%;width:${Math.max(0.3, 100 * (b - a) / span).toFixed(3)}%;bottom:${(40 + (n.key % 12) * 4).toFixed(1)}%"></i>`;
      }).join('');
      return blockMarkup({kind: 'keyboard', start: live.start, end: Math.max(live.end, live.start + 0.25), label: live.state === 'count-in' ? 'Counting in' : 'Recording',
        detailText: live.state === 'count-in' ? 'against the song' : `${live.loop ? `pass ${live.pass} · ` : ''}${live.seconds.toFixed(1)} s · ${live.notes.length} notes · against the song`,
        inner: `<span class="draft-notes" aria-hidden="true">${notes}</span>`, active: tool === 'keyboard', state: 'recording'});
    }
    const draft = keyboardDraft();
    if (!draft || draft.state === 'added') return '';
    const p = detail.project, active = tool === 'keyboard';
    if (draft.state === 'recording') {
      const {start, end} = draftSpan(p, draft.anchor, draft.seconds);
      return blockMarkup({kind: 'keyboard', start, end: Math.max(end, start + 0.25), label: 'Capturing', detailText: `${draft.seconds.toFixed(1)} s · ${draft.count} notes · free capture`, active, state: 'recording'});
    }
    if (draft.state === 'empty') return '';
    // A prepared plan carries the exact beats Core converted; before that the lane shows the Tempo Map projection.
    const plan = draft.plan;
    const last = Math.max(...draft.notes.map(n => n.offset), 0);
    const {start, end, map} = draftSpan(p, draft.anchor, Math.max(last, draft.seconds || 0));
    const low = Math.min(...draft.notes.map(n => n.key)), high = Math.max(...draft.notes.map(n => n.key)), range = Math.max(1, high - low);
    const span = Math.max(1e-9, end - start);
    const notes = draft.notes.map(n => {
      const a = map.beats(map.seconds(start) + n.onset) - start, b = map.beats(map.seconds(start) + n.offset) - start;
      return `<i style="left:${(100 * a / span).toFixed(3)}%;width:${Math.max(0.3, 100 * (b - a) / span).toFixed(3)}%;bottom:${(100 * (n.key - low) / range * 0.8).toFixed(1)}%"></i>`;
    }).join('');
    const text = plan ? `prepared for ${plan.target} · beats ${round(plan.first)}–${round(plan.last)}` : `${draft.count} ${draft.edited && draft.source !== 'original' ? 'edited ' : ''}notes · ${draft.sound}${draft.sync ? ` · ${draft.sync.loop ? `pass ${draft.sync.pass}` : 'take'} with the song` : ''} · not added`;
    return blockMarkup({kind: 'keyboard', start, end, label: 'Keyboard draft', detailText: text, inner: `<span class="draft-notes" aria-hidden="true">${notes}</span>`, active, state: plan ? 'prepared' : 'ready'});
  }
  function micBlock() {
    const current = micDraft();
    if (!current) return '';
    const seconds = current.frames / current.sampleRate;
    const {start, end} = draftSpan(detail.project, anchor(), seconds);
    peaks ??= takePeaks(current);
    const top = Math.max(...peaks, 1e-9);
    const path = Array.from(peaks, (v, i) => `M${i + 0.5} ${12 - 11 * v / top}V${12 + 11 * v / top}`).join('');
    return blockMarkup({kind: 'microphone', start, end, label: 'Microphone take', active: tool === 'microphone', state: 'ready',
      detailText: `${seconds.toFixed(2)} s · peak ${dbfs(current.peak)} · not kept`,
      inner: `<svg class="draft-wave" viewBox="0 0 ${peaks.length} 24" preserveAspectRatio="none" aria-hidden="true"><path d="${path}"/></svg>`});
  }

  // ---- The arrangement's draft lane (composition.js asks for it while the dock is open) -----------------------
  function laneMarkup(current, percent) {
    if (!open || !current) return '';
    // Studio paints the arrangement before it attaches the dock: the lane already belongs to the project shown.
    if (current.project.id !== projectId()) { detail = current; if (!insertion.has(current.project.id)) insertion.set(current.project.id, 0); }
    return `<div class="arrange-row lane-row draft-row f-intent" id="draft-row">
      <div class="track-head draft-head"><i class="stripe" aria-hidden="true"></i>${icon('pin')}<span class="name"><strong>Draft</strong><small>Not in the project</small></span></div>
      <div class="track-lane draft-lane" id="draft-lane" data-draft-lane title="Click to set the insertion point">${keyboardBlock()}${micBlock()}</div></div>
      <div class="insertion-layer" aria-hidden="true"><i id="insertion-marker" style="left:${percent(Math.min(anchor(), current.project.beats))}%"></i></div>`;
  }
  function paintLane() {
    const lane = document.getElementById('draft-lane');
    if (!lane || !detail) return;
    const focused = lane.contains(document.activeElement) ? document.activeElement.dataset.draft : null;
    lane.innerHTML = keyboardBlock() + micBlock();
    if (focused) lane.querySelector(`[data-draft="${focused}"]`)?.focus({preventScroll: true});
    const marker = document.getElementById('insertion-marker');
    if (marker) marker.style.left = `${100 * Math.min(anchor(), detail.project.beats) / Math.max(detail.project.beats, 1e-9)}%`;
  }

  // ---- The dock's own bar -----------------------------------------------------------------------------------
  function barMarkup() {
    const tabs = DOCK_TOOLS.map(([id, label, glyph]) => `<button type="button" data-dock="tool" data-value="${id}" aria-pressed="${id === tool}" title="${escape(label)}">${icon(glyph)}<span class="label-text">${escape(label)}</span></button>`).join('');
    const beat = anchor(), head = playheadBeat(detail), chosen = selectionStart(detail);
    const map = timeMap(detail.project);
    const expandLabel = tool === 'keyboard' ? 'Full Keyboard' : 'Sample Lab';
    return `<div class="resize-handle" data-resize="creative" title="Drag to resize the creative dock"></div>
      <div class="creative-dock-bar" role="toolbar" aria-label="Creative dock">
        <div class="workspace-tabs" role="group" aria-label="Creative tools">${tabs}</div>
        <span class="toolbar-divider"></span>
        <div class="dock-insert" role="group" aria-label="Insertion point">
          <label title="Where a draft starts in the arrangement, in quarter-note beats">${icon('pin')}<span class="label-text">Insert at</span>
            <input type="number" name="dock-insert" min="0" step="any" value="${beat}" aria-label="Insertion point in beats"></label>
          <output data-dock-insert-label title="Bar, beat and time of the insertion point through the Tempo Map">bar ${escape(map.label(beat))} · ${clock(map.seconds(beat))}</output>
          <button type="button" class="icon-only" data-dock="insert-step" data-value="-1" aria-label="Insertion point one bar earlier" title="One bar earlier" ${beat <= 0 ? 'disabled' : ''}>−</button>
          <button type="button" class="icon-only" data-dock="insert-step" data-value="1" aria-label="Insertion point one bar later" title="One bar later">+</button>
          <button type="button" data-dock="insert-playhead" ${head === undefined ? 'disabled title="The playhead follows only a render whose timing matches this composition"' : 'title="Insert where the arrangement playhead is"'}>${icon('play')}<span class="label-text">Playhead</span></button>
          <button type="button" data-dock="insert-selection" ${chosen ? `title="${escape(`Insert at the start of ${chosen.label}`)}"` : 'disabled title="Select a Clip, Audio Clip or Section first"'}>${icon('clip')}<span class="label-text">Selection</span></button>
        </div>
        <span class="dock-spacer"></span>
        <button type="button" data-dock="expand" title="${escape(tool === 'keyboard' ? 'Open the full Keyboard workspace' : 'Open Sample Lab')}; the draft stays">${icon('fit')}<span class="label-text">${escape(expandLabel)}</span></button>
        <button type="button" class="icon-only" data-dock="collapse" aria-expanded="${!collapsed}" aria-label="${collapsed ? 'Expand the dock' : 'Collapse the dock'}" title="${collapsed ? 'Expand' : 'Collapse'}">${icon(collapsed ? 'expand-up' : 'collapse')}</button>
        <button type="button" class="icon-only" data-dock="close" aria-label="Close the creative dock" title="Close (drafts stay in this page)">${icon('close')}</button>
      </div>
      <p class="dock-message muted" role="status" data-dock-message>${escape(message)}</p>`;
  }
  function paintBar() {
    const bar = root.querySelector('[data-dock-bar]');
    if (!bar || !detail) return;
    const focus = bar.contains(document.activeElement) ? {dock: document.activeElement.dataset.dock, value: document.activeElement.dataset.value, name: document.activeElement.name} : null;
    bar.innerHTML = barMarkup();
    if (focus) (focus.name ? bar.querySelector(`[name="${focus.name}"]`) : bar.querySelector(`[data-dock="${focus.dock}"]${focus.value ? `[data-value="${focus.value}"]` : ''}:not([disabled])`))?.focus({preventScroll: true});
  }

  // ---- The microphone tool ----------------------------------------------------------------------------------
  function micMarkup() {
    const current = micDraft();
    let body = '';
    if (take && !current) {
      body = `<div class="dock-take surface" data-dock-take="other"><p>An unkept take of ${(take.frames / take.sampleRate).toFixed(2)} s was recorded while another project was open. It is kept in this page for that project.</p>
        <div class="tools"><button type="button" data-dock="mic-discard">${icon('delete')}<span class="label-text">Discard that take</span></button></div></div>`;
    } else if (current) {
      const seconds = current.frames / current.sampleRate, span = draftSpan(detail.project, anchor(), seconds);
      const p = detail.project, beyond = span.end - p.beats;
      const tracks = p.audio_tracks || [];
      if (micTrack && !tracks.some(t => t.id === micTrack)) micTrack = '';
      const target = micTrack ? `Audio Track ${tracks.find(t => t.id === micTrack)?.name}` : 'a new Audio Track';
      body = `<div class="dock-take surface" data-dock-take="ready">
        <dl class="kb-facts dock-take-facts"><dt>Take</dt><dd>${seconds.toFixed(2)} s · mono · ${current.sampleRate} Hz · peak ${escape(dbfs(current.peak))}${current.clipped ? ` · <strong class="take-clip">${current.clipped} clipped samples</strong>` : ''}${current.silent ? ' · <span class="take-warning">silent</span>' : ''}</dd>
          <dt>From</dt><dd>${escape(current.device || 'the default microphone')} · page-local, not kept</dd>
          <dt>Draft</dt><dd data-dock-mic-span>from ${escape(where(span.start))}, ${round(span.end - span.start)} beats${beyond > 1e-6 ? ` · passes the arrangement end by ${round(beyond)} beats; the arrangement is not extended` : ''}</dd></dl>
        <div class="tools">
          <button type="button" data-dock="mic-listen">${icon('play')}<span class="label-text">Listen</span></button>
          <button type="button" data-dock="expand" title="Trim, edit, turn into notes (Audio to Melody) or a sampled Instrument in Sample Lab; the take stays">${icon('audio')}<span class="label-text">Edit in Sample Lab</span></button>
          <button type="button" data-dock="mic-discard">${icon('delete')}<span class="label-text">Discard</span></button></div>
        <p class="quiet">Listen plays the take alone on the transport, not with the arrangement.</p>
        ${writable() ? `<h3>Add to the arrangement</h3>
          <label class="dock-field">Place on <select name="dock-mic-track"><option value="">New Audio Track</option>${tracks.map(t => `<option value="${escape(t.id)}" ${t.id === micTrack ? 'selected' : ''}>${escape(t.name)}</option>`).join('')}</select></label>
          <p class="quiet" data-dock-mic-plan>Keeping registers the complete take as a private project Recording (self-recorded, original) with the rights below. Then one Audio Clip of the whole take is placed on ${escape(target)} at ${escape(where(span.start))}, as one composition revision that Undo removes; the Recording stays registered.</p>
          ${recorder?.keepForm({submit: 'Keep and add to the arrangement'}) || ''}`
          : `<p class="quiet">${detail.protected ? 'This reference project is protected: the take can be heard and edited, not added.' : 'Use a v2 composition to add the take.'}</p>`}</div>`;
    } else if (!recorder || recorder.state === 'idle') {
      body = `<p class="quiet dock-empty">Record a take of up to 30 s. The microphone is never played back while recording; use headphones when you later record with the song. The take appears in the Draft lane at the insertion point.</p>`;
    }
    if (unplaced) body += `<div class="dock-take surface take-warning" data-dock-unplaced><p>The take was kept as Recording ${escape(unplaced.name)} but not placed: ${escape(unplaced.error)}</p>
      <div class="tools"><button type="button" data-dock="mic-place-again">${icon('send')}<span class="label-text">Place it at ${escape(where(anchor()))}</span></button></div></div>`;
    if (added) body += `<div class="kb-added surface" data-dock-added><p>Added the take as one Audio Clip on ${escape(added.track)} at ${escape(where(added.beat))} (revision ${escape(short(added.revision))}). Recording ${escape(added.name)} stays registered.</p>
      <div class="tools"><button type="button" data-dock="mic-undo">${icon('undo')}<span class="label-text">Undo adding the take</span></button></div></div>`;
    return `<div class="dock-mic-bar tools"><span class="lab-record-slot" data-dock-recorder></span></div>
      ${replaceAsked ? `<div class="take-confirm surface" role="alertdialog" aria-label="Replace the take"><p>Record again replaces the unkept take. It was not added and cannot be recovered.</p>
        <div class="tools"><button type="button" data-dock="mic-replace">Replace and record</button><button type="button" data-dock="mic-keep">Keep the take</button></div></div>` : ''}
      <div data-dock-mic-body>${body}</div>`;
  }
  function paintMicrophone() {
    const host = root.querySelector('[data-dock-microphone]');
    if (!host || tool !== 'microphone' || !detail) return;
    const body = host.querySelector('[data-dock-mic-body]');
    if (!body) { mountMicrophone(); return; }
    // The keep form keeps what the artist typed: only redraw the body when no field of it is being edited.
    if (body.contains(document.activeElement) && document.activeElement.matches('input,select,textarea')) {
      const plan = body.querySelector('[data-dock-mic-plan]'), spanBox = body.querySelector('[data-dock-mic-span]');
      if (plan || spanBox) { const fresh = document.createElement('div'); fresh.innerHTML = micMarkup(); const p2 = fresh.querySelector('[data-dock-mic-plan]'), s2 = fresh.querySelector('[data-dock-mic-span]'); if (plan && p2) plan.innerHTML = p2.innerHTML; if (spanBox && s2) spanBox.innerHTML = s2.innerHTML; }
      return;
    }
    const fresh = document.createElement('div');
    fresh.innerHTML = micMarkup();
    body.replaceWith(fresh.querySelector('[data-dock-mic-body]'));
    const confirm = host.querySelector('.take-confirm');
    if (replaceAsked && !confirm) mountMicrophone();
    else if (!replaceAsked && confirm) confirm.remove();
  }
  function mountMicrophone() {
    const host = root.querySelector('[data-dock-microphone]');
    if (!host) return;
    host.innerHTML = micMarkup();
    const slot = host.querySelector('[data-dock-recorder]');
    recorder?.dispose();
    recorder = createTakeRecorder(slot, {keep: keepTake, onTake: next => {
      if (next !== take) {
        // A take the dock has not seen was just recorded here (or in Sample Lab while this project was open).
        if (next) takeProject = projectId();
        take = next; peaks = null;
        if (!next) { takeProject = null; releaseListening(); }
        else { added = null; unplaced = null; }
      }
    }, onChange: () => {
      if (recorder?.message) { message = recorder.message; recorder.clearMessage(); const box = root.querySelector('[data-dock-message]'); if (box) box.textContent = message; }
      paintMicrophone(); paintLane();
    }});
    recorder.setProject({id: projectId(), editable: !detail.protected, reason: 'This reference project is protected: choose another project to record a take.'});
    take = recorder.take;
    if (take && takeProject == null) takeProject = projectId();
    paintMicrophone();
  }
  function releaseListening() { if (listenUrl) { URL.revokeObjectURL(listenUrl); listenUrl = null; } }
  function listen() {
    const current = micDraft();
    if (!current) return;
    releaseListening();
    listenUrl = URL.createObjectURL(encodeWav(current));
    transport.load('Microphone take (not kept)', listenUrl, null, {kind: 'Audition', project: projectId()});
  }
  // Keeping (the existing Recording import) and placing (one audio_clip_add at the insertion point).
  async function upload(blob, filename, rights, name) {
    const response = await fetch('/api/audio-import?' + new URLSearchParams({project: projectId()}), {
      method: 'POST', headers: {'Content-Type': 'application/octet-stream', 'X-Mia-Token': (await token).token,
        'X-Mia-Audio-Metadata': encodeURIComponent(JSON.stringify({filename, rights, ...(name ? {name} : {})}))}, body: blob});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data.result;
  }
  async function keepTake({blob, filename, name, rights}) {
    if (takeProject !== projectId()) throw new Error('The take belongs to another project.');
    const beat = anchor(), track = micTrack;
    const record = await upload(blob, filename, rights, name);
    await place(record, beat, track);
  }
  async function place(record, beat, track) {
    placing = true;
    try {
      const current = await op('composition_inspect', {project_id: projectId()});
      const p = current.project;
      if (track && !(p.audio_tracks || []).some(t => t.id === track)) throw new Error('the chosen Audio Track no longer exists');
      const trackName = track ? p.audio_tracks.find(t => t.id === track).name : (record.name || `Take ${stamp()}`);
      const result = await op('audio_clip_add', {project_id: projectId(), revision: current.revision, ...(track ? {track} : {new_track: trackName}),
        asset: record.id, sha256: record.sha256, source_rate: record.sample_rate, source_start: 0, source_end: record.frames, start: beat, repeats: 1});
      added = {revision: result.revision, beat, track: track ? `Audio Track ${trackName}` : `the new Audio Track ${trackName}`, name: record.name, project: projectId()};
      unplaced = null;
      message = `Added the take at ${where(beat)} as one revision.`;
      await refresh();
    } catch (error) {
      unplaced = {record, name: record.name, error: `${error.message}. The project was not changed.`, project: projectId()};
      message = `The take was kept but not placed: ${error.message}`;
    } finally { placing = false; paintMicrophone(); paintBar(); }
  }
  async function undoMic() {
    if (!added) return;
    const current = await op('composition_inspect', {project_id: added.project});
    if (current.revision !== added.revision) { added = null; message = 'The project changed after the take was added; use Undo in Studio.'; paintMicrophone(); paintBar(); return; }
    await op('composition_undo', {project_id: added.project, revision: added.revision});
    added = null;
    message = 'Undone: the previous revision was restored as a new revision. The Recording stays registered.';
    await refresh();
    paintMicrophone(); paintBar();
  }

  // ---- Frame ------------------------------------------------------------------------------------------------
  function frame() {
    root.classList.toggle('collapsed', collapsed);
    root.innerHTML = `<div data-dock-bar></div><div class="creative-dock-body" data-dock-body ${collapsed ? 'hidden' : ''}>
      <div data-dock-overdub class="overdub" ${tool === 'keyboard' ? '' : 'hidden'}></div><div data-dock-keyboard ${tool === 'keyboard' ? '' : 'hidden'}></div><div data-dock-microphone ${tool === 'microphone' ? '' : 'hidden'}></div></div>`;
    keyboardHost = root.querySelector('[data-dock-keyboard]');
    paintBar();
  }
  let keyboardHost = null;
  async function showTool() {
    if (!detail || !attached) return;
    if (!root.querySelector('[data-dock-bar]')) frame();
    root.classList.toggle('collapsed', collapsed);
    root.querySelector('[data-dock-body]').hidden = collapsed;
    root.querySelector('[data-dock-keyboard]').hidden = tool !== 'keyboard';
    root.querySelector('[data-dock-overdub]').hidden = tool !== 'keyboard';
    root.querySelector('[data-dock-microphone]').hidden = tool !== 'microphone';
    paintBar();
    if (holdsKeyboard()) {
      keyboardHeld = true;
      await keyboard.mount(keyboardHost, detail, {dock: true});
      keyboard.setAnchor(anchor());
      overdub.setDetail(detail);
      overdub.mount(root.querySelector('[data-dock-overdub]'));
    } else if (keyboardHeld) { keyboardHeld = false; overdub.release(); overdub.unmount(); keyboard.unmount(); }
    if (!collapsed && tool === 'microphone') { if (!recorder) mountMicrophone(); else { recorder.setProject({id: projectId(), editable: !detail.protected, reason: 'This reference project is protected: choose another project to record a take.'}); paintMicrophone(); } }
    else if (recorder) { await recorder.finish(); }
    paintLane();
  }
  async function setTool(next) {
    if (next === tool && open && !collapsed) return;
    // Switching never loses material: a running keyboard capture or microphone recording stops and is kept.
    if (recorder && tool === 'microphone' && next !== 'microphone') await recorder.finish();
    tool = next; open = true; collapsed = false; save();
    // Studio repaints with the dock in its new state (attach shows the tool).
    await onLayout();
  }

  keyboard.observe(() => { if (attached) { paintLane(); syncAnchorFromKeyboard(); } });
  // The placement form's beat field and the dock's insertion point are one value.
  function syncAnchorFromKeyboard() {
    const draft = keyboard.draft();
    if (!draft || draft.project !== projectId() || Math.abs(draft.anchor - anchor()) < 1e-9 || !holdsKeyboard()) return;
    insertion.set(projectId(), round(draft.anchor));
    paintBar();
  }

  root.addEventListener('click', event => {
    const target = event.target.closest('[data-dock]');
    if (!target || !root.contains(target)) return;
    const action = target.dataset.dock;
    if (action === 'tool') { void setTool(target.dataset.value); return; }
    if (action === 'insert-step') { setAnchor(barStep(Number(target.dataset.value)), {from: Number(target.dataset.value) < 0 ? 'one bar earlier' : 'one bar later'}); return; }
    if (action === 'insert-playhead') { const beat = playheadBeat(detail); if (beat !== undefined) setAnchor(beat, {from: 'at the playhead'}); return; }
    if (action === 'insert-selection') { const chosen = selectionStart(detail); if (chosen) setAnchor(chosen.beat, {from: `at the start of ${chosen.label}`}); return; }
    if (action === 'expand') { void (async () => { if (recorder && tool === 'microphone') await recorder.finish(); expand(tool); })(); return; }
    if (action === 'collapse') { void (async () => { if (recorder && !collapsed) await recorder.finish(); collapsed = !collapsed; save(); await onLayout(); })(); return; }
    if (action === 'close') { void api.close(); return; }
    if (action === 'mic-listen') { listen(); return; }
    if (action === 'mic-discard') { replaceAsked = false; releaseListening(); if (recorder) recorder.discard(); else { take = null; takeProject = null; } message = 'Take discarded. Nothing was kept.'; paintMicrophone(); paintLane(); paintBar(); return; }
    if (action === 'mic-replace') { replaceAsked = false; recorder?.discard(); paintMicrophone(); root.querySelector('[data-dock-recorder] [data-take=start]')?.click(); return; }
    if (action === 'mic-keep') { replaceAsked = false; message = 'The take is kept in this page.'; paintMicrophone(); paintBar(); return; }
    if (action === 'mic-place-again') { if (unplaced && !placing) void place(unplaced.record, anchor(), micTrack); return; }
    if (action === 'mic-undo') { void undoMic().catch(error => { message = error.message; paintBar(); }); }
  });
  // Record again never silently replaces an unkept take: the dock asks first (Sample Lab's recorder replaces it).
  root.addEventListener('click', event => {
    const start = event.target.closest('[data-dock-recorder] [data-take=start]');
    if (!start || !root.contains(start) || !micDraft() || replaceAsked) return;
    event.stopImmediatePropagation(); event.preventDefault();
    replaceAsked = true;
    mountMicrophone();
  }, true);
  root.addEventListener('change', event => {
    if (event.target.name === 'dock-insert') { setAnchor(event.target.value, {from: 'by its beat'}); return; }
    if (event.target.name === 'dock-mic-track') { micTrack = event.target.value; paintMicrophone(); }
  });
  root.addEventListener('submit', event => {
    const form = event.target.closest('[data-take-form=keep]');
    if (!form || !root.contains(form) || !recorder) return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    void recorder.save(values).catch(() => {});
  });
  window.addEventListener('beforeunload', event => {
    if (micDraft() || (recorder && ['recording', 'requesting'].includes(recorder.state)) || keyboard.unsaved()) { event.preventDefault(); event.returnValue = ''; }
  });

  // Arrangement-side gestures on the draft lane: a click on the lane sets the insertion point (to the nearest beat;
  // Shift keeps the exact position); a draft block opens its tool; arrows on a block move the insertion point by a beat
  // (Shift: a bar).
  function onLaneClick(event) {
    const lane = event.target.closest?.('[data-draft-lane]');
    if (!lane || !detail) return false;
    const block = event.target.closest('[data-draft]');
    if (block) { void setTool(block.dataset.draft); return true; }
    const box = lane.getBoundingClientRect();
    const raw = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * detail.project.beats;
    setAnchor(event.shiftKey ? raw : Math.round(raw), {from: 'in the Draft lane'});
    return true;
  }
  function onLaneKey(event) {
    const block = event.target.closest?.('[data-draft]');
    if (!block || !detail || !['ArrowLeft', 'ArrowRight'].includes(event.key) || event.ctrlKey || event.metaKey || event.altKey) return false;
    event.preventDefault();
    const direction = event.key === 'ArrowLeft' ? -1 : 1;
    setAnchor(event.shiftKey ? barStep(direction) : Math.max(0, Math.round(anchor()) + direction), {from: direction < 0 ? 'earlier' : 'later'});
    return true;
  }

  const api = {
    element: root,
    get open() { return open; },
    get collapsed() { return collapsed; },
    get tool() { return tool; },
    holdsKeyboard,
    laneMarkup,
    onLaneClick,
    onLaneKey,
    // Arrangement's action buttons: open the dock on a tool, or close it when that tool is already showing.
    actions: () => DOCK_TOOLS.map(([id, label, glyph]) => `<button type="button" class="dock-action" data-action="creative-dock" data-value="${id}" aria-pressed="${open && tool === id}"
      title="${escape(open && tool === id ? `Close ${label}` : `${label} in the Arrangement`)}">${icon(glyph)}<span class="label-text">${escape(label)}</span></button>`).join(''),
    async toggle(next) {
      if (open && tool === next && !collapsed) return api.close();
      if (!open) closeEditor();
      return setTool(next);
    },
    async close() {
      if (recorder) await recorder.finish();
      open = false; save();
      overdub.release(); overdub.unmount();
      if (keyboardHeld) { keyboardHeld = false; keyboard.unmount(); }
      recorder?.dispose(); recorder = null;
      releaseListening();
      root.remove();
      await onLayout();
    },
    // Before Studio repaints: wait in the parking place, still connected.
    park() { if (root.isConnected || recorder) parkDock(); },
    // Studio Arrangement painted: move into its slot and show the tool for this project.
    async attach(slot, next) {
      const changed = attachedProject !== next.project.id;
      attachedProject = next.project.id;
      detail = next; attached = true;
      if (!open || !slot) { root.remove(); return; }
      if (changed) { message = ''; replaceAsked = false; if (recorder) recorder.setProject({id: next.project.id, editable: !next.protected, reason: 'This reference project is protected: choose another project to record a take.'}); }
      if (!insertion.has(next.project.id)) insertion.set(next.project.id, 0);
      // Sample Lab may have kept or discarded the shared take meanwhile.
      if (!recorder && take && !hasUnkeptTake()) { take = null; takeProject = null; peaks = null; }
      if (!root.querySelector('[data-dock-bar]')) frame();
      slot.replaceWith(root);
      await showTool();
    },
    // Studio left Arrangement: a running microphone recording stops and is kept; the microphone is released. The
    // keyboard follows the app's own rule (it stays mounted when the full Keyboard takes it over).
    async leave() {
      attached = false; keyboardHeld = false;
      // The song plays only beside the arrangement: leaving releases it (a capture is kept).
      overdub.release(); overdub.unmount();
      if (recorder) { await recorder.finish(); recorder.dispose(); recorder = null; }
      releaseListening();
      replaceAsked = false;
      root.remove();
    },
    // The detail changed without a repaint of the dock (for example a refresh of the same project).
    update(next) { if (detail && next.project.id === detail.project.id) { detail = next; overdub.setDetail(next); paintBar(); paintLane(); paintMicrophone(); } },
    probe: Object.freeze({
      state: () => ({open, collapsed, tool, attached, anchor: anchor(), project: projectId(), message,
        keyboard: keyboardDraft(), microphone: micDraft() && {seconds: micDraft().frames / micDraft().sampleRate, project: takeProject},
        recorder: recorder?.state || null, added: added && {...added}, unplaced: unplaced && {name: unplaced.name, error: unplaced.error}, unkept: hasUnkeptTake()}),
      setAnchor: beat => setAnchor(beat),
      overdub: overdub.probe,
    }),
  };
  return api;
}
