// SPDX-License-Identifier: GPL-3.0-or-later
// The capture editor of the Keyboard workspace (#52): what was just played, shown under one elapsed-time ruler as the
// audition audio of the original performance, the editable notes and, once they differ, the audition audio of the edited
// notes, with one playhead on the shared transport.
//
// The recorded events stay the immutable original; the notes are a page-local draft (keyboard-take.js) edited one
// undoable step per gesture. The waveforms are real PCM: the notes rendered offline with the audition sound
// (keyboard-audition.js renderPreview), never drawn from note geometry and never inferred back into notes. Playback is a
// Sample Lab deck (lab-monitor.js createLabDeck) on the shared transport: one clock, mute/solo for comparing original and
// edited, a passage played once or looped, and the transport's scrubbing. Editing, selection and listening make no
// request and write nothing; only the Keyboard panel's Prepare/Add path reaches the Composition.
import {escape, icon} from '/ui.js';
import * as take from '/keyboard-take.js';
import {renderPreview, referenceSound} from '/keyboard-audition.js';
import {createLabDeck, MONITOR} from '/lab-monitor.js';
import {peaks, range as peakRange} from '/audio-edit.js';
import {noteName} from '/keyboard-model.js';

export const VIEW = Object.freeze({ruler: 22, audio: 56, row: 9, minNotes: 108, maxNotes: 260, width: 24000, edge: 7, move: 4, debounce: 220});
const HEAR = [['original', 'Original'], ['edited', 'Edited'], ['both', 'Both']];
const clock = seconds => `${Math.floor(Math.max(0, seconds) / 60)}:${(Math.max(0, seconds) % 60).toFixed(2).padStart(5, '0')}`;
const fixed = (value, digits = 3) => Number(value).toFixed(digits);
const tool = (glyph, label, action, {title = '', disabled = false, pressed = null, text = true} = {}) =>
  `<button type="button" data-take="${action}" title="${escape(title || label)}" aria-label="${escape(label)}"${pressed == null ? '' : ` aria-pressed="${pressed}"`}${disabled ? ' disabled' : ''}${text ? '' : ' class="icon-only"'}>${icon(glyph)}${text ? `<span class="label-text">${escape(label)}</span>` : ''}</button>`;

// A take: the capture's recorded events (frozen), its performed notes, the draft history and page-local view state.
// `sound` is the identity of the sound the capture was played on ({kind, key, name, family}); its previews are
// rebuilt with that same sound, never silently with another.
export function createTake({id, events, length, performed, report, sound = {...referenceSound.identity, family: referenceSound.family}}) {
  const original = take.initial(performed, length);
  return {id, sound: Object.freeze({...sound}), events: Object.freeze(events.map(e => Object.freeze({...e}))), length, report, original, past: [], future: [], present: original,
    selection: [], range: null, hear: 'edited', zoom: 0, scroll: 0, follow: true, close: true,
    audio: {original: null, edited: null}, pending: {original: false, edited: false}, error: '', message: ''};
}
export const edited = t => Boolean(t) && !take.unchanged(t.present, t.original);

// host: the element the editor draws into. transport: the shared transport. onEdit(t) runs after every committed edit
// (the Keyboard panel invalidates prepared notes there). notice(text, error) reports failures.
// soundFor(identity) returns the prepared sound a capture was played on, or null when it is no longer prepared.
export function createTakeEditor({transport, onEdit = () => {}, notice = () => {}, soundFor = identity => identity?.kind === 'sampled' ? null : referenceSound}) {
  let host = null, t = null, frame = 0, gesture = null, deck = null, rendering = null, timer = 0;
  const stats = {renders: 0, renderMs: [], edits: 0, decks: 0};

  // ---- History: one entry per gesture or action.
  function commit(next, text, selection = null) {
    if (next === t.present) { say(text ? `${text}: nothing changed.` : ''); return false; }
    t.past.push(t.present);
    if (t.past.length > take.TAKE.history) t.past.shift();
    t.future = [];
    t.present = next;
    if (selection) t.selection = selection;
    t.selection = t.selection.filter(sid => next.notes.some(n => n.id === sid));
    stats.edits++;
    changed(text);
    return true;
  }
  function changed(text) {
    say(text);
    onEdit(t);
    schedulePreview();
    draw();
  }
  function undo() { if (!t.past.length) return; t.future.push(t.present); t.present = t.past.pop(); changed('Undone (local edit).'); }
  function redo() { if (!t.future.length) return; t.past.push(t.present); t.present = t.future.pop(); changed('Redone (local edit).'); }
  function attempt(fn) {
    try { fn(); } catch (error) { say(error.message); draw(); }
  }
  const say = text => { if (t) t.message = text || ''; };

  // ---- Preview audio: the original once, the edited notes after edits settle (coalesced, one render at a time).
  const sounding = notes => notes.map(n => ({key: n.key, velocity: n.velocity, onset: n.onset, end: n.end}));
  async function renderInto(target, notes, rev, length) {
    const started = performance.now();
    const sound = soundFor(target.sound);
    if (!sound) throw new Error(`${target.sound.name} is not prepared in this page any more: choose it again in the Instrument menu to rebuild the preview`);
    const result = await renderPreview(sounding(notes), {length, sound});
    stats.renders++;
    stats.renderMs.push(performance.now() - started);
    if (stats.renderMs.length > 50) stats.renderMs.shift();
    return {...result, rev, pyramid: peaks(result.channels[0], 64), ms: performance.now() - started};
  }
  function ensureOriginal(target) {
    if (target.audio.original || target.pending.original || !target.original.notes.length) return;
    target.pending.original = true;
    renderInto(target, target.original.notes, 0, target.original.length).then(audio => {
      target.audio.original = audio; target.error = '';
    }).catch(error => { target.error = `The audition preview could not be rendered: ${error.message}`; })
      .finally(() => { target.pending.original = false; if (target === t) { draw(); refreshDeck('original'); } });
  }
  function schedulePreview() {
    clearTimeout(timer);
    if (!edited(t)) { t.audio.edited = null; t.pending.edited = false; refreshDeck('edited'); return; }
    t.pending.edited = true;
    timer = setTimeout(renderEdited, VIEW.debounce);
  }
  async function renderEdited() {
    const target = t;
    if (!target || rendering) return;
    const draft = target.present;
    if (!edited(target) || target.audio.edited?.rev === draft.rev) { target.pending.edited = false; return; }
    rendering = draft.rev;
    try {
      const audio = await renderInto(target, draft.notes, draft.rev, draft.length);
      if (target.present === draft) { target.audio.edited = audio; target.pending.edited = false; }
    } catch (error) { target.error = `The edited preview could not be rendered: ${error.message}`; target.pending.edited = false; }
    rendering = null;
    if (target !== t) return;
    if (target.present !== draft && edited(target)) { renderEdited(); return; }
    draw();
    refreshDeck('edited');
  }
  // Which audio is current for the edited notes: the original when nothing changed, else the edited render of this rev.
  function editedAudio() {
    if (!edited(t)) return t.audio.original;
    return t.audio.edited?.rev === t.present.rev ? t.audio.edited : null;
  }
  const previewState = () => !edited(t) ? 'same' : t.pending.edited || t.audio.edited?.rev !== t.present.rev ? (t.audio.edited ? 'stale' : 'pending') : 'current';

  // ---- Playback on the shared transport.
  const ours = () => Boolean(deck) && transport.context()?.capture === t?.id && transport.context()?.deck === deck.serial;
  function controls() {
    const solo = t.hear === 'both' ? null : t.hear === 'edited' && edited(t) ? 'edited' : 'original';
    return {original: {solo: solo === 'original'}, edited: {solo: solo === 'edited'}};
  }
  // Loads the original and (when it differs and is current) the edited audio as one deck; range/loop/once as asked.
  function listen({at = null, autoplay = true, passage = false, loop = false} = {}) {
    if (!t.audio.original) { say(t.original.notes.length ? 'The preview audio is still being prepared…' : 'This capture has no notes to play.'); draw(); return false; }
    const lanes = [{id: 'original', name: 'Original', channels: t.audio.original.channels, sampleRate: t.audio.original.sampleRate, offset: 0}];
    const current = edited(t) ? editedAudio() : null;
    if (current) lanes.push({id: 'edited', name: 'Edited', channels: current.channels, sampleRate: current.sampleRate, offset: 0});
    const region = passage && t.range ? {...t.range} : null;
    let next;
    try { next = createLabDeck(lanes, {controls: controls(), range: region, loop: Boolean(region) && loop, once: Boolean(region) && !loop}); }
    catch (error) { say(error.message); draw(); return false; }
    next.serial = ++stats.decks;
    deck = next;
    const heard = t.hear === 'both' ? 'original and edited' : t.hear === 'edited' && current ? 'edited' : 'original';
    transport.loadDeck(next, {name: `Keyboard capture · ${heard}${region ? (loop ? ' · loop' : ' · passage') : ''}`, kind: 'Keyboard capture',
      identity: heard, capture: t.id, deck: next.serial, rev: t.present.rev, range: region, loop: Boolean(region) && loop});
    const start = at ?? (region ? region.start : 0);
    if (start) transport.jump(Math.max(0, Math.min(start, next.duration)));
    if (autoplay) transport.toggle();
    loopFrame();
    return true;
  }
  // A changed render or comparison choice reaches a running deck without restarting what is already right.
  function refreshDeck(which) {
    if (!ours()) return;
    const context = transport.context(), playing = transport.active(), at = transport.time();
    if (which === 'edited' && edited(t) && editedAudio() && deck.stems.some(s => s.id === 'edited')) {
      try { deck.replace('edited', editedAudio().channels, editedAudio().sampleRate); deck.controls(controls()); return; } catch { /* rebuild below */ }
    }
    if (which === 'hear' && (deck.stems.some(s => s.id === 'edited') || t.hear !== 'edited' || !edited(t))) { deck.controls(controls()); return; }
    listen({at, autoplay: playing, passage: Boolean(context.range), loop: context.loop});
  }
  function playPause() {
    if (ours()) { transport.toggle(); loopFrame(); return; }
    listen({at: t.cursor ?? null});
  }
  function stop() { if (ours()) { if (transport.active()) transport.toggle(); transport.jump(t.range?.start ?? 0); } t.cursor = t.range?.start ?? 0; paintPlayhead(); }
  function playPassage(loop) {
    if (!t.range) { say('Select a passage first: drag across the notes or Shift-drag on the ruler.'); draw(); return; }
    listen({passage: true, loop});
  }
  const position = () => ours() ? transport.time() : (t?.cursor ?? 0);

  // ---- Geometry.
  const viewport = () => Math.max(240, (host?.querySelector('[data-take-scroll]')?.clientWidth || 800) - 2);
  const extent = () => Math.max(1, t.original.length, t.present.length) + 0.3;
  function scale() {
    const fit = viewport() / extent();
    const pps = t.zoom ? fit * 1.5 ** t.zoom : fit;
    return Math.min(pps, VIEW.width / extent());
  }
  const toX = (seconds, pps = scale()) => seconds * pps;
  function pitchRange() {
    const keys = [...t.present.notes, ...t.original.notes].map(n => n.key);
    const low = keys.length ? Math.max(0, Math.min(...keys) - 2) : 58, high = keys.length ? Math.min(127, Math.max(...keys) + 2) : 70;
    const rows = high - low + 1, row = Math.max(5, Math.min(14, Math.floor(VIEW.maxNotes / rows)));
    return {low, high, row, height: Math.max(VIEW.minNotes, rows * row)};
  }

  // ---- Drawing.
  function wave(audio, width, height, cls) {
    if (!audio) return '';
    const samples = audio.channels[0], columns = Math.max(1, Math.min(4000, Math.round(width / 2))), per = samples.length / columns, mid = height / 2;
    // One scale for both lanes, so original and edited levels compare honestly.
    const gain = 0.92 / Math.max(0.05, audio.peak, t.audio.original?.peak || 0, t.audio.edited?.peak || 0);
    let top = '', bottom = '';
    for (let c = 0; c < columns; c++) {
      const [low, high] = peakRange(audio.pyramid, samples, Math.floor(c * per), Math.floor((c + 1) * per));
      const x = ((c + 0.5) * width / columns).toFixed(1);
      top += `${c ? 'L' : 'M'}${x} ${(mid - high * gain * mid).toFixed(1)}`;
      bottom = `L${x} ${(mid - low * gain * mid).toFixed(1)}` + bottom;
    }
    return `<path class="${cls}" d="${top}${bottom}Z"/>`;
  }
  function rulerMarks(width, pps) {
    const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120].find(s => s * pps >= 64) || 120;
    let out = '';
    for (let s = 0; s * pps <= width; s += step) {
      const x = (s * pps).toFixed(1);
      out += `<path class="take-tick" d="M${x} ${VIEW.ruler - 7}V${VIEW.ruler}"/><text x="${(s * pps + 3).toFixed(1)}" y="13">${s >= 60 ? clock(s) : `${Number(s.toFixed(2))} s`}</text>`;
    }
    return out;
  }
  function noteRects(draft, geometry, pps, {editable, cls}) {
    const {low, high, row} = geometry;
    const selected = new Set(editable ? t.selection : []);
    return draft.notes.map(n => {
      const y = (high - n.key) * row, x = toX(n.onset, pps), w = Math.max(2, toX(n.release - n.onset, pps)), tail = Math.max(0, toX(n.end - n.release, pps));
      const label = `${noteName(n.key)} · ${fixed(n.onset)} s · key ${fixed(n.release - n.onset)} s${tail > 0.5 ? ` + sustain ${fixed(n.end - n.release)} s` : ''} · velocity ${n.velocity}`;
      return `<g class="take-note ${cls} ${selected.has(n.id) ? 'selected' : ''}" data-note="${escape(n.id)}" ${editable ? 'role="button" tabindex="-1"' : ''} aria-label="${escape(label)}">
        <title>${escape(label)}</title>${tail > 0.5 ? `<rect class="take-tail" x="${(x + w).toFixed(1)}" y="${(y + row * 0.3).toFixed(1)}" width="${tail.toFixed(1)}" height="${(row * 0.4).toFixed(1)}"/>` : ''}
        <rect class="take-body" x="${x.toFixed(1)}" y="${(y + 0.5).toFixed(1)}" width="${w.toFixed(1)}" height="${(row - 1).toFixed(1)}" style="--velocity:${(n.velocity / 127 * 100).toFixed(0)}%"/>
        ${editable ? `<rect class="take-edge" data-edge="end" x="${(x + w - VIEW.edge / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${VIEW.edge}" height="${row}"/>` : ''}</g>`;
    }).join('');
  }
  function pitchRows(geometry, width) {
    const {low, high, row} = geometry;
    let out = '';
    for (let key = high; key >= low; key--) {
      const y = (high - key) * row;
      if ([1, 3, 6, 8, 10].includes(key % 12)) out += `<rect class="take-black" x="0" y="${y}" width="${width}" height="${row}"/>`;
      if (key % 12 === 0) out += `<path class="take-octave" d="M0 ${y + row}H${width}"/>`;
    }
    return out;
  }
  function laneLabels(geometry) {
    const {low, high, row} = geometry, labels = [];
    for (let key = high; key >= low; key--) if (key % 12 === 0 || key === high || key === low) labels.push(`<span style="top:${(high - key) * row}px;height:${row}px">${noteName(key)}</span>`);
    return labels.join('');
  }

  function header() {
    const draft = t.present, changes = take.changes(draft, t.original), diff = edited(t);
    const parts = Object.entries({moved: 'moved', resized: 'resized', pitch: 're-pitched', velocity: 'velocity', removed: 'removed', added: 'added'})
      .filter(([k]) => changes[k]).map(([k, word]) => `${changes[k]} ${word}`);
    const r = t.report;
    return `<div class="kb-take-head">
      <h2>Capture</h2>
      <span class="badge" data-kb-take-sound="${escape(t.sound.key)}" title="The sound this capture was played on; its previews use the same sound">${icon('instrument')} ${escape(t.sound.kind === 'reference' ? 'Reference tone' : t.sound.name)}</span>
      <span class="badge proposal" data-kb-take-status="${diff ? 'edited' : 'captured'}">${diff ? 'Edited draft · not added' : 'Captured · not added'}</span>
      <span data-kb-capture="${draft.notes.length}">${draft.notes.length} notes · ${fixed(draft.length, 2)} s${diff ? ` <span class="quiet">(original ${t.original.notes.length} notes · ${fixed(t.original.length, 2)} s${parts.length ? '; ' + parts.join(', ') : ''})</span>` : ''}</span>
      ${r.pedal ? `<span class="quiet">sustain pressed ${r.pedal}×</span>` : ''}${r.heldAtStop ? `<span class="quiet">${r.heldAtStop} still held at Stop (ended there)</span>` : ''}
      <span class="kb-take-spacer"></span>
      ${tool('delete', 'Discard capture', 'discard', {title: 'Discard this capture and its edits (asks first when edited)'})}</div>`;
  }
  function toolbar() {
    const sel = t.selection.length, playing = ours() && transport.active(), diff = edited(t);
    const context = ours() ? transport.context() : null;
    return `<div class="kb-take-tools" role="toolbar" aria-label="Capture editor">
      <span class="lab-group" role="group" aria-label="Playback">
        ${tool(playing ? 'pause' : 'play', playing ? 'Pause' : 'Play', 'play', {title: 'Play or pause the capture (Space when the timeline has focus)'})}
        ${tool('stop', 'Stop', 'stop', {text: false, title: 'Stop and return to the start'})}
        <span class="editor-mode" role="radiogroup" aria-label="Hear">${HEAR.map(([value, label]) =>
          `<label title="${value === 'both' ? 'Original and edited together, on one clock' : `Hear the ${label.toLowerCase()} performance`}"><input type="radio" name="take-hear" value="${value}" ${(diff ? t.hear : 'original') === value ? 'checked' : ''} ${value !== 'original' && !diff ? 'disabled' : ''}> ${label}</label>`).join('')}</span>
        ${tool('play-range', 'Passage', 'passage', {disabled: !t.range, title: 'Play the selected passage once'})}
        ${tool('loop', 'Loop', 'loop', {disabled: !t.range, pressed: Boolean(context?.loop), title: 'Loop the selected passage while you edit'})}
        <output class="editor-time" data-take-time>${clock(position())}</output></span>
      <span class="toolbar-divider"></span>
      <span class="lab-group" role="group" aria-label="Edit the notes">
        ${tool('undo', 'Undo', 'undo', {text: false, disabled: !t.past.length, title: 'Undo the last local edit (Ctrl+Z)'})}
        ${tool('redo', 'Redo', 'redo', {text: false, disabled: !t.future.length, title: 'Redo (Ctrl+Shift+Z)'})}
        ${tool('restart', 'Restore', 'restore', {disabled: !diff, title: 'Return to the notes as played (one undoable edit)'})}
        ${tool('delete', 'Remove', 'remove', {disabled: !sel, title: 'Remove the selected notes (Delete)'})}
        ${tool('duplicate', 'Duplicate', 'duplicate', {disabled: !sel, title: 'Copy the selected notes to just after them (Ctrl+D)'})}
        ${tool('split', 'Cut passage', 'cut', {disabled: !t.range, title: 'Remove the selected passage: notes starting in it go, notes sounding into it end at its start'})}
        <label class="choice" title="After a cut or a duplicate, move later notes so no gap or overlap is left"><input type="checkbox" name="take-close" ${t.close ? 'checked' : ''}> Close gap</label>
        ${tool('end', 'Trim silence', 'trim', {disabled: !t.present.notes.length, title: 'Remove the silence before the first note and after the last'})}</span>
      <span class="toolbar-divider"></span>
      <span class="editor-zoom" role="group" aria-label="Zoom">${tool('zoom-out', 'Zoom out', 'zoom', {text: false, disabled: t.zoom <= 0})}${tool('zoom-in', 'Zoom in', 'zoom-in', {text: false, disabled: scale() * 1.5 > VIEW.width / extent()})}${tool('fit', 'Fit', 'fit', {disabled: !t.zoom, title: 'Show the whole capture'})}</span>
      <label class="choice" title="Keep the playhead in view while playing"><input type="checkbox" name="take-follow" ${t.follow ? 'checked' : ''}> Follow</label></div>`;
  }
  const soundName = () => t.sound.kind === 'reference' ? 'the reference tone' : t.sound.name;
  function laneStatus(which) {
    if (which === 'original') return t.audio.original ? `<small class="lab-badge" data-take-sound="${escape(t.sound.key)}" title="Rendered from the recorded events with ${escape(soundName())}">${escape(t.sound.kind === 'reference' ? 'Reference tone' : t.sound.name)} preview</small>` : t.original.notes.length ? '<small class="lab-badge warning">Rendering…</small>' : '';
    const state = previewState();
    return {pending: '<small class="lab-badge warning">Rendering…</small>', stale: '<small class="lab-badge warning">Earlier edit · updating</small>',
      current: '<small class="lab-badge good" title="Rendered from the current edit with ${escape(soundName())}">Current edit</small>', same: ''}[state];
  }
  function lanes() {
    const pps = scale(), width = Math.max(viewport(), Math.ceil(toX(extent(), pps))), geometry = pitchRange();
    const diff = edited(t), editedLane = diff;
    const audioRow = (which, audio, name, hint) => `<div class="kb-take-lane audio ${which}" data-take-lane="${which}" style="height:${VIEW.audio}px">
      <svg width="${width}" height="${VIEW.audio}" role="img" aria-label="${escape(hint)}"><path class="take-mid" d="M0 ${VIEW.audio / 2}H${width}"/>${wave(audio, toX(audio ? audio.duration : 0, pps), VIEW.audio, `take-wave ${which}`)}</svg></div>`;
    const heads = `<div class="kb-take-heads"><div class="kb-take-head-ruler" style="height:${VIEW.ruler}px"></div>
      <div class="kb-take-lane-head" style="height:${VIEW.audio}px">${icon('waves')}<span><strong>Original audio</strong>${laneStatus('original')}</span></div>
      <div class="kb-take-lane-head notes" style="height:${geometry.height}px">${icon('keys')}<span><strong>Notes</strong><small>${diff ? 'edited · original outlined' : 'as played'}</small></span><div class="kb-take-keys">${laneLabels(geometry)}</div></div>
      ${editedLane ? `<div class="kb-take-lane-head" style="height:${VIEW.audio}px">${icon('waves')}<span><strong>Edited audio</strong>${laneStatus('edited')}</span></div>` : ''}</div>`;
    const span = t.range ? `<rect class="take-span" data-take-span x="${toX(t.range.start, pps).toFixed(1)}" y="0" width="${Math.max(1, toX(t.range.end - t.range.start, pps)).toFixed(1)}" height="100%"/>` : '';
    const scroll = `<div class="kb-take-scroll" data-take-scroll data-kb-timeline tabindex="0" aria-label="Capture timeline: arrows move the selected notes, Delete removes them">
      <div class="kb-take-canvas" style="width:${width}px">
        <svg class="kb-take-ruler" data-take-ruler width="${width}" height="${VIEW.ruler}" aria-label="Elapsed time: click to seek, drag to scrub, Shift-drag to select a passage"><rect class="take-ruler-bg" x="0" y="0" width="${width}" height="${VIEW.ruler}"/>${rulerMarks(width, pps)}${t.range ? `<rect class="take-span" x="${toX(t.range.start, pps).toFixed(1)}" y="0" width="${Math.max(1, toX(t.range.end - t.range.start, pps)).toFixed(1)}" height="${VIEW.ruler}"/>` : ''}</svg>
        ${audioRow('original', t.audio.original, 'Original audio', `The original performance rendered with ${soundName()}`)}
        <div class="kb-take-lane notes" data-take-lane="notes" style="height:${geometry.height}px">
          <svg width="${width}" height="${geometry.height}" data-take-notes>${pitchRows(geometry, width)}${span}
            ${diff ? noteRects(t.original, geometry, pps, {editable: false, cls: 'ghost'}) : ''}${noteRects(t.present, geometry, pps, {editable: true, cls: ''})}</svg></div>
        ${editedLane ? audioRow('edited', editedAudio() || t.audio.edited, 'Edited audio', `The edited notes rendered with ${soundName()}`) : ''}
        <div class="kb-take-playhead" data-take-playhead aria-hidden="true"></div>
      </div></div>`;
    return `<div class="kb-take-lanes">${heads}${scroll}</div>`;
  }
  function selectionBar() {
    const chosen = take.byIds(t.present, t.selection);
    const rangeText = t.range ? `<span class="lab-span-scope">Passage ${fixed(t.range.start)}–${fixed(t.range.end)} s</span>` : '';
    if (!chosen.length) return `<div class="kb-take-selection quiet" data-take-selection="0">${rangeText} ${t.range ? '' : 'Click a note to select it; drag across the notes to select a passage. Drag a note to move it, its right edge to change its length.'}</div>`;
    if (chosen.length === 1) {
      const n = chosen[0];
      return `<form class="kb-take-selection tools" data-take-form="note" data-take-selection="1">${rangeText}<strong>${escape(noteName(n.key))}</strong>
        <label>Start (s) <input name="onset" type="number" min="0" step="0.001" value="${fixed(n.onset)}"></label>
        <label>Key length (s) <input name="duration" type="number" min="${take.TAKE.minimum}" step="0.001" value="${fixed(n.release - n.onset)}"></label>
        <label>Key <input name="key" type="number" min="0" max="127" step="1" value="${n.key}"></label>
        <label>Velocity <input name="velocity" type="number" min="1" max="127" step="1" value="${n.velocity}"></label>
        ${n.end - n.release > 1e-3 ? `<span class="quiet" title="Sustain held this note after its key was released; resizing keeps this tail">+ sustain ${fixed(n.end - n.release)} s</span>` : ''}
        <button>${icon('apply')}<span class="label-text">Apply</span></button></form>`;
    }
    const velocities = [...new Set(chosen.map(n => n.velocity))];
    return `<form class="kb-take-selection tools" data-take-form="many" data-take-selection="${chosen.length}">${rangeText}<strong>${chosen.length} notes</strong>
      <label>Velocity <input name="velocity" type="number" min="1" max="127" step="1" value="${velocities.length === 1 ? velocities[0] : ''}" placeholder="mixed"></label>
      <button>${icon('apply')}<span class="label-text">Apply</span></button></form>`;
  }
  function draw() {
    if (!host) return;
    if (!t) { host.innerHTML = ''; return; }
    const scroller = host.querySelector('[data-take-scroll]');
    if (scroller) t.scroll = scroller.scrollLeft;
    const focus = host.contains(document.activeElement) ? document.activeElement.dataset?.take || document.activeElement.name || (document.activeElement.matches('[data-take-scroll]') ? 'scroll' : null) : null;
    if (!t.original.notes.length) {
      host.innerHTML = `<section class="surface kb-capture kb-take" aria-label="Capture" data-kb-take="empty">${header()}
        <p class="empty" data-kb-take-empty>No notes were played during this capture (${fixed(t.length, 2)} s). Nothing was written. Turn musical keys on and Capture again, or discard it.</p></section>`;
      return;
    }
    const issues = take.issues(t.present);
    const fidelity = t.sound.kind === 'reference'
      ? `Waveforms are the notes rendered offline with the reference tone, Mia's audition synthesizer (the same voices, ${16}-voice stealing and limiter as you heard; live timing jitter is not reproduced). It is a monitor, not an Instrument and not a recording of your device.`
      : `Waveforms are the notes rendered offline in this page with ${t.sound.name}, the sampled Instrument you played (its samples, key and velocity regions, envelopes, ${16}-voice stealing and limiter, as live; timing jitter is not reproduced). It is a monitor: the project's offline render through its engine stays the reference.`;
    host.innerHTML = `<section class="surface kb-capture kb-take" aria-label="Capture" data-kb-take="${t.id}">
      ${header()}${toolbar()}${lanes()}${selectionBar()}
      <p class="quiet kb-take-note">${issues.overlaps.length ? `${issues.overlaps.length === 1 ? 'A re-struck note overlaps' : `${issues.overlaps.length} re-struck notes overlap`} an earlier note of the same key; adding shortens the earlier one where the next starts. ` : ''}${escape(t.error || '')}
        <span title="${escape(fidelity)}" data-take-fidelity>Monitor: reconstructed preview on ${escape(t.sound.kind === 'reference' ? 'the reference tone' : t.sound.name)}.</span> The draft lives in this page only: reloading or closing the page loses it.</p>
      <p role="status" class="muted" data-take-message>${escape(t.message)}</p>
      ${t.confirm ? confirmView() : ''}</section>`;
    const next = host.querySelector('[data-take-scroll]');
    next.scrollLeft = t.scroll;
    if (focus === 'scroll') next.focus({preventScroll: true});
    else if (focus) host.querySelector(`[data-take="${CSS.escape(focus)}"],[name="${CSS.escape(focus)}"]`)?.focus({preventScroll: true});
    paintPlayhead();
  }
  function confirmView() {
    const c = t.confirm;
    return `<div class="kb-take-confirm take-warning" role="alertdialog" aria-label="Confirm" data-take-confirm="${c.kind}">${icon('warn')} ${escape(c.text)}
      <button type="button" class="primary" data-take="confirm-yes">${escape(c.yes)}</button><button type="button" data-take="confirm-no">${escape(c.no)}</button></div>`;
  }

  // ---- Playhead: drawn from the transport's time while the capture deck is the transport's source.
  function paintPlayhead() {
    const line = host?.querySelector('[data-take-playhead]');
    if (!line || !t) return;
    const seconds = position(), x = toX(seconds);
    line.style.transform = `translateX(${x.toFixed(1)}px)`;
    line.hidden = !ours() && t.cursor == null;
    const out = host.querySelector('[data-take-time]');
    if (out) out.value = clock(seconds);
    const scroller = host.querySelector('[data-take-scroll]');
    if (t.follow && ours() && transport.active() && scroller && !gesture) {
      const left = scroller.scrollLeft, w = scroller.clientWidth;
      if (x < left || x > left + w * 0.92) scroller.scrollLeft = Math.max(0, x - w * 0.08);
    }
  }
  let wasPlaying = false;
  function loopFrame() {
    cancelAnimationFrame(frame);
    if (!host || !t) return;
    paintPlayhead();
    const playing = ours() && transport.active();
    if (playing !== wasPlaying) {
      wasPlaying = playing;
      const button = host.querySelector('[data-take=play]');
      if (button) button.innerHTML = `${icon(playing ? 'pause' : 'play')}<span class="label-text">${playing ? 'Pause' : 'Play'}</span>`;
    }
    clearTimeout(idle);
    // Every frame while playing; a slow check while paused catches the transport's own Play button.
    if (playing) frame = requestAnimationFrame(loopFrame);
    else if (ours()) idle = setTimeout(loopFrame, 250);
  }
  let idle = 0;

  // ---- Pointer gestures. Previews move the drawn notes only; one edit is committed on release.
  const secondsAt = (event, scroller) => {
    const box = scroller.getBoundingClientRect();
    return Math.max(0, (event.clientX - box.left + scroller.scrollLeft) / scale());
  };
  function onPointerDown(event) {
    if (event.button !== 0 || !t) return;
    const scroller = event.target.closest('[data-take-scroll]');
    if (!scroller) return;
    const at = secondsAt(event, scroller), geometry = pitchRange();
    const ruler = event.target.closest('[data-take-ruler]');
    const note = event.target.closest('[data-note]:not(.ghost)');
    scroller.focus({preventScroll: true});
    if (ruler) gesture = {type: event.shiftKey ? 'span' : 'seek', origin: at, x: event.clientX, y: event.clientY, scroller};
    else if (note) {
      const id = note.dataset.note, additive = event.shiftKey || event.ctrlKey || event.metaKey;
      if (additive) t.selection = t.selection.includes(id) ? t.selection.filter(s => s !== id) : [...t.selection, id];
      else if (!t.selection.includes(id)) t.selection = [id];
      gesture = {type: event.target.closest('[data-edge]') ? 'resize' : 'move', id, origin: at, x: event.clientX, y: event.clientY, scroller, row: geometry.row, additive};
    } else gesture = {type: 'select', origin: at, x: event.clientX, y: event.clientY, scroller};
    gesture.pointer = event.pointerId;
    scroller.setPointerCapture?.(event.pointerId);
    event.preventDefault();
    if (note) { paintSelection(); }
  }
  function onPointerMove(event) {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    if (!gesture.moved && Math.abs(event.clientX - gesture.x) + Math.abs(event.clientY - gesture.y) < VIEW.move) return;
    gesture.moved = true;
    const at = secondsAt(event, gesture.scroller), pps = scale();
    if (gesture.type === 'seek') {
      gesture.type = 'scrub';
      if (!ours()) listen({at: gesture.origin, autoplay: false});
      gesture.scrubbing = ours() && transport.beginScrub();
    }
    if (gesture.type === 'scrub') { if (gesture.scrubbing) transport.scrubTo(at); t.cursor = at; paintPlayhead(); return; }
    if (gesture.type === 'span' || gesture.type === 'select') {
      gesture.range = {start: Math.min(gesture.origin, at), end: Math.max(gesture.origin, at)};
      const rect = host.querySelector('[data-take-notes] [data-take-span]') || (() => {
        const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        r.setAttribute('class', 'take-span'); r.dataset.takeSpan = ''; r.setAttribute('y', '0'); r.setAttribute('height', '100%');
        host.querySelector('[data-take-notes]')?.prepend(r);
        return r;
      })();
      rect.setAttribute('x', toX(gesture.range.start, pps).toFixed(1));
      rect.setAttribute('width', Math.max(1, toX(gesture.range.end - gesture.range.start, pps)).toFixed(1));
      return;
    }
    const dt = at - gesture.origin;
    if (gesture.type === 'move') {
      gesture.dt = dt;
      gesture.dk = -Math.round((event.clientY - gesture.y) / gesture.row);
      for (const sid of t.selection) {
        const node = host.querySelector(`[data-note="${CSS.escape(sid)}"]:not(.ghost)`);
        if (node) node.setAttribute('transform', `translate(${(dt * pps).toFixed(1)} ${(-gesture.dk * gesture.row).toFixed(1)})`);
      }
      say(`Move ${t.selection.length} note${t.selection.length === 1 ? '' : 's'} by ${dt >= 0 ? '+' : ''}${fixed(dt)} s${gesture.dk ? `, ${gesture.dk > 0 ? '+' : ''}${gesture.dk} semitones` : ''}`);
    } else if (gesture.type === 'resize') {
      const n = t.present.notes.find(x => x.id === gesture.id);
      gesture.release = Math.max(n.onset + take.TAKE.minimum, n.release + dt);
      const body = host.querySelector(`[data-note="${CSS.escape(gesture.id)}"]:not(.ghost) .take-body`);
      if (body) body.setAttribute('width', Math.max(2, toX(gesture.release - n.onset, pps)).toFixed(1));
      say(`Key length ${fixed(gesture.release - n.onset)} s`);
    }
    const message = host.querySelector('[data-take-message]');
    if (message) message.textContent = t.message;
  }
  function onPointerUp(event) {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    const g = gesture;
    gesture = null;
    if (event.type === 'pointercancel') { draw(); return; }
    const at = secondsAt(event, g.scroller);
    if (g.type === 'scrub') { if (g.scrubbing) transport.endScrub(true); paintPlayhead(); return; }
    if (g.type === 'seek' || (g.type === 'select' && !g.moved)) {
      if (g.type === 'select') { t.selection = []; t.range = null; }
      t.cursor = at;
      if (ours()) transport.jump(at);
      draw();
      return;
    }
    if (g.type === 'span' || g.type === 'select') {
      const r = g.range;
      if (!r || r.end - r.start < MONITOR.minRange) { t.range = null; draw(); return; }
      t.range = {start: Number(r.start.toFixed(6)), end: Number(r.end.toFixed(6))};
      t.selection = take.inRange(t.present, t.range.start, t.range.end);
      say(`Passage ${fixed(t.range.start)}–${fixed(t.range.end)} s: ${t.selection.length} notes start in it.`);
      if (ours() && transport.context().range) deck.setRange(t.range, transport.context().loop);
      draw();
      return;
    }
    if (!g.moved) {
      if (!g.additive) t.selection = [g.id];
      say('');
      draw();
      return;
    }
    if (g.type === 'move') attempt(() => commit(take.move(t.present, t.selection, {dt: g.dt || 0, dk: g.dk || 0}), `Moved ${t.selection.length} note${t.selection.length === 1 ? '' : 's'} (local edit).`));
    else if (g.type === 'resize') attempt(() => commit(take.resize(t.present, g.id, g.release), 'Changed the key length (local edit).'));
  }
  function paintSelection() {
    const chosen = new Set(t.selection);
    for (const node of host.querySelectorAll('[data-note]:not(.ghost)')) node.classList.toggle('selected', chosen.has(node.dataset.note));
  }

  // ---- Actions.
  function act(name, target) {
    if (name === 'play') return playPause();
    if (name === 'stop') return stop();
    if (name === 'passage') return playPassage(false);
    if (name === 'loop') {
      if (ours() && transport.context().loop) { listen({at: transport.time(), autoplay: transport.active()}); return draw(); }
      return playPassage(true);
    }
    if (name === 'undo') return undo();
    if (name === 'redo') return redo();
    if (name === 'restore') return attempt(() => commit(Object.freeze({...t.original, rev: t.present.rev + 1}), 'Restored the notes as played (one undoable edit).'));
    if (name === 'remove') return attempt(() => { const n = t.selection.length; commit(take.remove(t.present, t.selection), `Removed ${n} note${n === 1 ? '' : 's'} (local edit).`, []); });
    if (name === 'duplicate') return attempt(() => {
      const result = take.duplicate(t.present, t.selection, {room: t.close});
      commit(result.draft, `Duplicated ${result.ids.length} note${result.ids.length === 1 ? '' : 's'} after the selection${t.close ? ', moving later notes along' : ' (laid over what follows)'}.`, result.ids);
    });
    if (name === 'cut') return attempt(() => {
      const r = t.range, result = take.cut(t.present, r.start, r.end, {close: t.close});
      t.range = t.close ? null : r;
      commit(result.draft, `Cut ${fixed(r.end - r.start)} s: ${result.removed} notes removed, ${result.shortened} shortened at the cut${t.close ? `, ${result.moved} moved left to close the gap` : ', a silent gap kept'}.`, []);
    });
    if (name === 'trim') return attempt(() => { const result = take.trimSilence(t.present); t.range = null; commit(result.draft, `Trimmed ${fixed(result.lead)} s before and ${fixed(result.tail)} s after the notes.`); });
    if (name === 'zoom' || name === 'zoom-in' || name === 'fit') {
      const scroller = host.querySelector('[data-take-scroll]'), anchor = position(), before = toX(anchor) - (scroller?.scrollLeft || 0);
      t.zoom = name === 'fit' ? 0 : Math.max(0, t.zoom + (name === 'zoom-in' ? 1 : -1));
      t.scroll = Math.max(0, toX(anchor) - before);
      draw();
      return;
    }
    if (name === 'discard') return requestDiscard?.();
    if (name === 'confirm-yes') { const c = t.confirm; t.confirm = null; c.onYes(); return; }
    if (name === 'confirm-no') { const c = t.confirm; t.confirm = null; say(c.noText || ''); draw(); return; }
  }
  let requestDiscard = null;
  function onClick(event) {
    const target = event.target.closest('[data-take]');
    if (!target || !t) return;
    act(target.dataset.take, target);
  }
  function onChange(event) {
    if (!t) return;
    const {name, value, checked} = event.target;
    if (name === 'take-hear') { t.hear = value; refreshDeck('hear'); say(`Hearing ${value === 'both' ? 'the original and the edited notes together' : `the ${value} notes`}.`); draw(); }
    else if (name === 'take-close') t.close = checked;
    else if (name === 'take-follow') t.follow = checked;
  }
  function onSubmit(event) {
    const form = event.target.closest('[data-take-form]');
    if (!form || !t) return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    const number = key => values[key] === '' || values[key] == null ? null : Number(values[key]);
    if (form.dataset.takeForm === 'note') attempt(() => commit(take.setNote(t.present, t.selection[0], {onset: number('onset'), duration: number('duration'), key: number('key'), velocity: number('velocity')}), 'Changed the note (local edit).'));
    else attempt(() => { if (number('velocity') == null) throw new RangeError('Enter a velocity for the selected notes'); commit(take.setVelocity(t.present, t.selection, number('velocity')), `Set velocity ${number('velocity')} on ${t.selection.length} notes (local edit).`); });
  }
  // Keys while the timeline has focus (musical keys leave it alone): editing shortcuts and precise nudges.
  function onKeyDown(event) {
    if (!t || !event.target.closest?.('[data-take-scroll]')) return;
    const mod = event.ctrlKey || event.metaKey, key = event.key;
    let handled = true;
    if (mod && key.toLowerCase() === 'z') event.shiftKey ? redo() : undo();
    else if (mod && key.toLowerCase() === 'y') redo();
    else if (mod && key.toLowerCase() === 'd') act('duplicate');
    else if (mod && key.toLowerCase() === 'a') { t.selection = t.present.notes.map(n => n.id); draw(); }
    else if (key === 'Delete' || key === 'Backspace') { if (t.selection.length) act('remove'); else if (t.range) act('cut'); }
    else if (key === 'Escape') { t.selection = []; t.range = null; say(''); draw(); }
    else if (key === ' ' && !mod) playPause();
    else if (['ArrowLeft', 'ArrowRight'].includes(key) && t.selection.length) {
      const dt = (key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 0.1 : 0.01);
      attempt(() => commit(take.move(t.present, t.selection, {dt}), `Moved ${fixed(dt)} s (local edit).`));
    } else if (['ArrowUp', 'ArrowDown'].includes(key) && t.selection.length) {
      const dk = (key === 'ArrowDown' ? -1 : 1) * (event.shiftKey ? 12 : 1);
      attempt(() => commit(take.move(t.present, t.selection, {dk}), `Moved ${dk > 0 ? '+' : ''}${dk} semitones (local edit).`));
    } else handled = false;
    if (handled) { event.preventDefault(); event.stopPropagation(); }
  }

  return {
    // Shows `next` (a take from createTake, or null) in `element`.
    mount(element, next, {discard} = {}) {
      if (host !== element) {
        host?.removeEventListener('click', onClick); host?.removeEventListener('change', onChange); host?.removeEventListener('submit', onSubmit);
        host?.removeEventListener('pointerdown', onPointerDown); host?.removeEventListener('keydown', onKeyDown, true);
        host = element;
        host.addEventListener('click', onClick); host.addEventListener('change', onChange); host.addEventListener('submit', onSubmit);
        host.addEventListener('pointerdown', onPointerDown); host.addEventListener('keydown', onKeyDown, true);
        for (const type of ['pointermove']) host.addEventListener(type, onPointerMove);
        for (const type of ['pointerup', 'pointercancel']) host.addEventListener(type, onPointerUp);
      }
      requestDiscard = discard;
      if (t !== next) { clearTimeout(timer); t = next; gesture = null; }
      if (t) { ensureOriginal(t); if (edited(t) && previewState() !== 'current') schedulePreview(); }
      draw();
      loopFrame();
    },
    unmount() { cancelAnimationFrame(frame); clearTimeout(idle); clearTimeout(timer); host = null; t = null; gesture = null; },
    // Pauses capture playback that is on the transport (before capturing again or leaving).
    pause() { if (t && ours() && transport.active()) transport.toggle(); },
    confirm(spec) { if (!t) return; t.confirm = spec; draw(); host?.querySelector('[data-take=confirm-no]')?.focus(); },
    draw,
    ours,
    get take() { return t; },
    probe: () => t && {id: t.id, rev: t.present.rev, edited: edited(t), length: t.present.length, notes: t.present.notes.map(n => ({...n})),
      original: t.original.notes.map(n => ({...n})), events: t.events.length, selection: t.selection.slice(), range: t.range && {...t.range}, hear: t.hear,
      history: {undo: t.past.length, redo: t.future.length}, preview: previewState(), sound: {...t.sound}, error: t.error,
      // Goertzel level (linear) of each frequency in a rendered lane between two times: pitch evidence of the PCM.
      tones: (which, start, end, freqs) => { const audio = which === 'edited' ? editedAudio() : t.audio.original; if (!audio) return null;
        const data = audio.channels[0], rate = audio.sampleRate, a = Math.max(0, Math.floor(start * rate)), b = Math.min(data.length, Math.ceil(end * rate)), n = b - a;
        return freqs.map(f => { const w = 2 * Math.PI * f / rate, c = 2 * Math.cos(w); let s1 = 0, s2 = 0;
          for (let i = 0; i < n; i++) { const win = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); const s0 = data[a + i] * win + c * s1 - s2; s2 = s1; s1 = s0; }
          return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / (n / 4); }); },
      audio: Object.fromEntries(['original', 'edited'].map(k => [k, t.audio[k] && {rev: t.audio[k].rev, sound: t.audio[k].sound?.key, silent: t.audio[k].silent, duration: t.audio[k].duration, peak: t.audio[k].peak, stolen: t.audio[k].stolen, frames: t.audio[k].channels[0].length, sampleRate: t.audio[k].sampleRate, ms: t.audio[k].ms}])),
      ours: ours(), scale: host ? scale() : null,
      // RMS of a rendered lane between two times (s): evidence that the audio follows the notes.
      rms: (which, start, end) => { const audio = which === 'edited' ? editedAudio() : t.audio.original; if (!audio) return null;
        const data = audio.channels[0], a = Math.max(0, Math.floor(start * audio.sampleRate)), b = Math.min(data.length, Math.ceil(end * audio.sampleRate));
        let sum = 0; for (let i = a; i < b; i++) sum += data[i] * data[i]; return b > a ? Math.sqrt(sum / (b - a)) : 0; }, stats: {...stats, renderMs: stats.renderMs.slice()}},
  };
}
