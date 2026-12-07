// SPDX-License-Identifier: GPL-3.0-or-later
// The Audio Editor in Sample Lab (#33): listen to, seek, scrub, cut and rearrange a microphone take or a short mono
// Recording without changing it. Edits are a page-local sequence of source regions (audio-edit.js); the source PCM is
// never rewritten. Playback goes through the shared transport, one source at a time, from page-local `blob:` WAV
// files, so ordinary editing makes no Core request. Saving a named derivative is an explicit action of Sample Lab
// that reproduces the same sequence in Core (recipe step `sequence`).
import {escape, icon} from "/ui.js";
import {describeTake, encodeWav, lightVariation} from "/mic-capture.js";
import * as edit from "/audio-edit.js";

const RULER = 20, HEIGHT = 132, LANE = [RULER + 4, HEIGHT - 4];
const MOVE = 3, EDGE = 6, SNAP = 6;                // pixels: drag threshold, trim handle reach, snapping reach
const MIN_FRAMES_PER_PIXEL = 4;
// Drafts survive switching source, project or workspace in this page; reloading or closing the page discards them.
const drafts = new Map();
let editors = 0;

const clock = seconds => {
  const value = Math.max(0, seconds || 0), minutes = Math.floor(value / 60);
  return `${minutes}:${(value - minutes * 60).toFixed(3).padStart(6, '0')}`;
};

export const hasUnsavedEdits = () => [...drafts.values()].some(draft => !draft.saved && !edit.unchanged(draft.history.present));
export const dropDraft = key => drafts.delete(key);
export function moveDraft(from, to) {
  const draft = drafts.get(from);
  if (!draft) return;
  drafts.delete(from);
  drafts.set(to, draft);
}

// container: the editor's section. transport: the shared transport (load, toggle, jump, time, active, context,
// beginScrub, scrubTo, endScrub). onChange(state) runs after every committed edit or source change.
export function createAudioEditor(container, {transport, onChange = () => {}, save = null}) {
  const id = ++editors;
  let source = null, draft = null, pyramid = null, gesture = null, message = '', frame = 0, painted = '';
  let urls = [], cache = {key: '', samples: null};

  // ---- Sources and drafts.
  function setSource(next) {
    if (gesture) cancelGesture();
    if (source && next?.key === source.key && next.samples === source.samples) { source = next; draw(); return; }
    if (isOurs()) pause();
    source = next;
    cache = {key: '', samples: null};
    pyramid = null;
    draft = null;
    if (source) {
      if (source.samples.length > edit.LIMITS.seconds * source.sampleRate) {
        message = `The Audio Editor opens up to ${edit.LIMITS.seconds} s of audio.`;
        source = null;
      } else {
        draft = drafts.get(source.key);
        if (!draft || draft.history.present.frames !== source.samples.length) {
          draft = {history: edit.history(edit.initial(source.samples.length)), selection: null, cursor: 0, view: 'edited',
            fadeMs: edit.DEFAULT_FADE_SECONDS * 1000, scale: 0, scroll: 0, follow: true, saved: false, tool: 'move'};
          drafts.set(source.key, draft);
        }
        pyramid = edit.peaks(source.samples);
        message = '';
      }
    }
    draw();
    changed();
  }
  const sequence = () => draft.history.present;
  const rate = () => source.sampleRate;
  const fadeFrames = () => edit.fadeFrames(draft.fadeMs / 1000, rate());
  const editKey = () => edit.key(sequence(), fadeFrames());
  function state() {
    if (!source) return null;
    const current = sequence();
    return {source, sequence: current, fadeFrames: fadeFrames(), edited: !edit.unchanged(current), key: editKey(),
      seconds: edit.length(current) / rate(), slices: current.placements.length, assembled: assembled, step: () => edit.recipeStep(current, fadeFrames()),
      region: sourceRegion()};
  }
  const changed = () => onChange(state());
  // The source frames of the selection: a selected slice's region, or a range while the sequence is unedited.
  function sourceRegion() {
    const selection = draft.selection, item = selectedSlice();
    if (item) return [item.start, item.end];
    if (selection?.kind === 'range' && edit.unchanged(sequence())) return [selection.first, Math.min(selection.last, sequence().frames)];
    return null;
  }
  // The edited sequence as samples, cached for the current key (playback, transcription and save checks share it).
  function assembled() {
    const current = editKey();
    if (cache.key !== current) cache = {key: current, samples: edit.assemble(source.samples, sequence(), fadeFrames())};
    return cache.samples;
  }

  // ---- Edits: every commit is one undo step; selection, zoom and the playhead are not edits.
  function commit(make, text = '') {
    let next;
    try { next = make(sequence()); edit.check(next, {sampleRate: rate()}); } catch (error) { say(error.message); return false; }
    const before = editKey();
    draft.history.commit(next);
    draft.saved = false;
    afterChange(before, text);
    return true;
  }
  function afterChange(before, text) {
    if (draft.selection?.kind === 'slice' && !edit.byId(sequence(), draft.selection.id)) draft.selection = null;
    draft.cursor = Math.min(draft.cursor, edit.length(sequence()));
    message = text;
    // The audible edited sequence follows the edit at the same position, so what is heard is what is shown.
    const context = transport.context();
    if (isOurs() && before !== editKey()) {
      if (context.mode === 'edited') { const playing = transport.active(); listen('edited', {at: transport.time(), autoplay: playing}); }
      else if (context.mode === 'loop') { pause(); message = (text ? text + ' ' : '') + 'The loop stopped because the sequence changed.'; }
    }
    draw();
    changed();
  }
  function undo() { const before = editKey(); if (draft.history.undo()) afterChange(before, 'Undone.'); else say('Nothing to undo.'); }
  function redo() { const before = editKey(); if (draft.history.redo()) afterChange(before, 'Redone.'); else say('Nothing to redo.'); }
  const selectedSlice = () => draft.selection?.kind === 'slice' ? edit.byId(sequence(), draft.selection.id) : null;
  const span = item => [item.at, item.at + item.end - item.start];
  function removeSelection(ripple) {
    const selection = draft.selection;
    if (selection?.kind === 'range') {
      if (commit(current => edit.cut(current, selection.first, selection.last, {ripple}), ripple ? 'Range removed and the gap closed.' : 'Range removed; silence remains in its place.')) draft.selection = null;
    } else if (selection?.kind === 'slice') {
      commit(current => edit.remove(current, [selection.id], {ripple}), ripple ? 'Slice removed and the gap closed.' : 'Slice removed; silence remains in its place.');
    } else say('Select a slice or drag a range to remove.');
    draw();
  }
  function split() {
    const at = playheadFrame('edited');
    if (commit(current => edit.split(current, at), 'Split at the playhead.')) {
      const right = edit.at(sequence(), at);
      if (right) draft.selection = {kind: 'slice', id: right.id};
      draw();
    }
  }
  function duplicate() {
    const item = selectedSlice();
    if (!item) { say('Select a slice to duplicate.'); return; }
    if (commit(current => edit.duplicate(current, item.id), 'Slice duplicated at the end of the sequence.'))
      { draft.selection = {kind: 'slice', id: sequence().next - 1}; draw(); }
  }
  function nudge(seconds) {
    const item = selectedSlice();
    if (!item) return false;
    const target = Math.max(0, item.at + Math.round(seconds * rate()));
    commit(current => edit.move(current, item.id, target), `Slice moved to ${clock(target / rate())}.`);
    return true;
  }

  // ---- Playback through the shared transport. Modes: edited, original and loop (of a sequence range).
  const isOurs = () => transport.context()?.editor === id && transport.context()?.sourceKey === source?.key;
  const audible = () => {
    if (!source || !isOurs()) return null;
    const context = transport.context();
    if (context.mode === 'original' || context.key === editKey()) return context;
    return null;
  };
  function url(blob) {
    const next = URL.createObjectURL(blob);
    urls.push(next);
    while (urls.length > 3) URL.revokeObjectURL(urls.shift());
    return next;
  }
  function pause() { if (transport.active()) transport.toggle(); }
  function listen(mode, {at = null, autoplay = true, range = null} = {}) {
    if (!source) return;
    performance.mark('mia-edit-audition-start');
    let samples, name, offset = 0, loop = false;
    try {
      if (mode === 'original') { samples = source.samples; name = `${source.label} · original`; }
      else if (mode === 'edited') { samples = assembled(); name = `${source.label} · edited sequence`; }
      else {
        [offset] = range;
        samples = edit.assemble(source.samples, sequence(), fadeFrames(), range[0], range[1]);
        name = `${source.label} · loop ${clock(range[0] / rate())}–${clock(range[1] / rate())}`;
        loop = true;
      }
    } catch (error) { say(error.message); return; }
    if (samples.length < 2) { say('There is nothing to hear in this selection.'); return; }
    const total = samples.length / rate();
    const start = at == null ? 0 : Math.max(0, Math.min(at, total - 1e-3));
    transport.load(name, url(encodeWav(describeTake({sampleRate: rate(), samples}))), null,
      {kind: 'Audio editor', identity: mode === 'original' ? 'original' : mode === 'edited' ? 'edited' : 'loop',
        editor: id, sourceKey: source.key, mode, key: editKey(), offset, frames: samples.length},
      false, {autoplay, at: start, loop});
    performance.mark('mia-edit-audition-loaded');
    if (mode !== 'loop') draft.view = mode;
    draw();
  }
  function toggle(mode) {
    const context = audible();
    if (context?.mode === mode) { transport.toggle(); draw(); return; }
    const head = mode === 'original' ? originalCursor() : draft.cursor;
    const end = mode === 'original' ? source.samples.length : edit.length(sequence());
    listen(mode, {at: (head >= end - 1 ? 0 : head) / rate()});
  }
  function originalCursor() {
    if (draft.view === 'original') return draft.cursor;
    return edit.sourceFrame(sequence(), draft.cursor) ?? 0;
  }
  function loopSelection() {
    const selection = draft.selection, item = selectedSlice();
    const range = selection?.kind === 'range' ? [selection.first, selection.last] : item ? span(item) : [0, edit.length(sequence())];
    listen('loop', {range});
  }
  function stop() {
    if (isOurs()) { pause(); transport.jump(0); }
    draft.cursor = 0;
    paintPlayhead();
  }
  // The playhead in the coordinates of a view: the audible position when this editor's audio for that view is
  // playing, otherwise the cursor.
  function playheadFrame(view = draft.view) {
    const context = audible();
    if (context) {
      const mapped = context.mode === 'original' ? 'original' : 'edited';
      if (mapped === view) return Math.max(0, Math.round(transport.time() * rate()) + (context.offset || 0));
    }
    return view === draft.view ? draft.cursor : 0;
  }
  function seek(target) {
    const context = audible();
    const mapped = context && (context.mode === 'original' ? 'original' : 'edited');
    if (context && mapped === draft.view) {
      if (context.mode === 'loop') listen('edited', {at: target / rate(), autoplay: transport.active()});
      else transport.jump(target / rate());
    }
    draft.cursor = target;
    paintPlayhead();
  }

  // ---- View: zoom, scrolling and painting.
  const viewport = () => container.querySelector('[data-edit-scroll]');
  const extent = () => draft.view === 'original' ? source.samples.length
    : Math.max(edit.length(sequence()), source.samples.length) + Math.round(rate());
  const width = () => Math.max(200, viewport()?.clientWidth || 600);
  function fit() { draft.scale = Math.max(MIN_FRAMES_PER_PIXEL, extent() / width()); draft.scroll = 0; }
  function zoom(factor, anchor = null) {
    const old = draft.scale || extent() / width();
    const focus = anchor ?? playheadFrame();
    const max = Math.max(MIN_FRAMES_PER_PIXEL, extent() / width());
    draft.scale = Math.max(MIN_FRAMES_PER_PIXEL, Math.min(max, old / factor));
    const pixel = (focus / old) - draft.scroll / 1;
    draft.scroll = Math.max(0, focus / draft.scale - Math.max(0, Math.min(width(), pixel)));
    layout();
  }
  const toFrame = x => Math.round((draft.scroll + x) * draft.scale);
  const toX = value => value / draft.scale - draft.scroll;
  function layout() {
    const scroll = viewport();
    if (!scroll) return;
    if (!draft.scale) fit();
    const total = Math.ceil(extent() / draft.scale);
    scroll.querySelector('[data-edit-spacer]').style.width = `${Math.max(total, width())}px`;
    draft.scroll = Math.max(0, Math.min(draft.scroll, Math.max(0, total - width())));
    if (Math.abs(scroll.scrollLeft - draft.scroll) > .5) scroll.scrollLeft = draft.scroll;
    paint();
  }
  function rulerMarks(view) {
    const steps = [.001, .002, .005, .01, .02, .05, .1, .2, .5, 1, 2, 5, 10, 20];
    const step = steps.find(value => value * rate() / draft.scale >= 72) ?? 30;
    const first = Math.floor(toFrame(0) / rate() / step) * step, last = toFrame(view) / rate();
    const digits = step >= 1 ? 0 : step >= .1 ? 1 : step >= .01 ? 2 : 3;
    let marks = '';
    for (let t = first; t <= last + step; t += step) {
      const x = toX(t * rate());
      if (x < -40 || x > view + 40) continue;
      marks += `<path d="M${x.toFixed(1)} ${RULER - 6}V${RULER}" class="editor-tick"/><text x="${(x + 3).toFixed(1)}" y="${RULER - 8}" class="editor-label">${t.toFixed(digits)} s</text>`;
    }
    return marks;
  }
  function wavePath(item, view, shift = 0) {
    const [top, bottom] = LANE, middle = (top + bottom) / 2, half = (bottom - top) / 2 - 2;
    const startX = Math.max(0, Math.floor(toX(item.at + shift))), endX = Math.min(view, Math.ceil(toX(item.at + shift + item.end - item.start)));
    let path = '';
    for (let x = startX; x < endX; x++) {
      const first = Math.max(item.start, item.start + toFrame(x) - item.at - shift);
      const last = Math.min(item.end, item.start + toFrame(x + 1) - item.at - shift);
      if (last <= first) continue;
      const [low, high] = edit.range(pyramid, source.samples, first, last);
      const y1 = middle - half * Math.min(1, high), y2 = Math.max(y1 + 1, middle - half * Math.max(-1, low));
      path += `M${x + .5} ${y1.toFixed(1)}V${y2.toFixed(1)}`;
    }
    return path;
  }
  function paint() {
    const svg = container.querySelector('[data-edit-svg]');
    if (!svg || !source) return;
    const view = width(), [top, bottom] = LANE;
    svg.setAttribute('viewBox', `0 0 ${view} ${HEIGHT}`);
    svg.setAttribute('width', view);
    // The view's mapping, for assistive tools and checks: frame = (scroll + x) × scale.
    svg.dataset.scale = draft.scale;
    svg.dataset.scroll = draft.scroll;
    svg.dataset.rate = rate();
    svg.dataset.view = draft.view;
    const preview = gesture?.preview;
    let body = `<rect class="editor-ruler" x="0" y="0" width="${view}" height="${RULER}" data-edit-ruler/>${rulerMarks(view)}
      <rect class="editor-lane" x="0" y="${top}" width="${view}" height="${bottom - top}"/>`;
    if (draft.view === 'original') {
      const whole = {id: 0, start: 0, end: source.samples.length, at: 0};
      for (const item of sequence().placements) {
        const x1 = toX(item.start), x2 = toX(item.end);
        if (x2 >= 0 && x1 <= view) body += `<rect class="editor-used" x="${x1.toFixed(1)}" y="${top}" width="${Math.max(1, x2 - x1).toFixed(1)}" height="${bottom - top}"><title>Used in the edited sequence</title></rect>`;
      }
      body += `<path class="editor-wave original" d="${wavePath(whole, view)}"/>`;
    } else {
      const items = sequence().placements.map(item => preview?.id === item.id ? {...item, ...preview.item} : item);
      for (const item of items) {
        const x1 = toX(item.at), x2 = toX(item.at + item.end - item.start);
        if (x2 < 0 || x1 > view) continue;
        const selected = draft.selection?.kind === 'slice' && draft.selection.id === item.id;
        const refused = preview?.id === item.id && preview.refused;
        body += `<g class="editor-slice${selected ? ' selected' : ''}${refused ? ' refused' : ''}" data-edit-slice="${item.id}">
          <rect x="${x1.toFixed(1)}" y="${top}" width="${Math.max(1, x2 - x1).toFixed(1)}" height="${bottom - top}" rx="3"/>
          <path class="editor-wave" d="${wavePath(item, view)}"/>
          ${x2 - x1 > 70 ? `<text class="editor-slice-label" x="${(Math.max(0, x1) + 5).toFixed(1)}" y="${top + 12}">${clock(item.start / rate())}–${clock(item.end / rate())}</text>` : ''}</g>`;
      }
      const range = preview?.range || (draft.selection?.kind === 'range' ? draft.selection : null);
      if (range) {
        const x1 = toX(range.first), x2 = toX(range.last);
        body += `<rect class="editor-range" data-edit-range x="${x1.toFixed(1)}" y="${top}" width="${Math.max(1, x2 - x1).toFixed(1)}" height="${bottom - top}"/>`;
      }
    }
    body += `<g data-edit-playhead class="editor-playhead"><path d="M0 0V${HEIGHT}"/><path class="editor-playhead-handle" d="M-6 0H6L0 9Z"/></g>`;
    if (body !== painted) { svg.innerHTML = body; painted = body; }
    paintPlayhead();
  }
  function paintPlayhead() {
    if (!source || !container.isConnected) return;
    const head = container.querySelector('[data-edit-playhead]');
    const context = audible(), mapped = context && (context.mode === 'original' ? 'original' : 'edited');
    const position = playheadFrame();
    const shown = !context || mapped === draft.view;
    if (head) {
      const x = toX(position);
      head.setAttribute('transform', `translate(${x.toFixed(1)} 0)`);
      head.style.display = shown && x >= -1 && x <= width() + 1 ? '' : 'none';
    }
    const total = draft.view === 'original' ? source.samples.length : edit.length(sequence());
    const time = container.querySelector('[data-edit-time]');
    const text = `${clock(position / rate())} / ${clock(total / rate())}`;
    if (time && time.textContent !== text) time.textContent = text;
    const badge = container.querySelector('[data-edit-audible]');
    const playing = context && transport.active();
    const label = !isOurs() ? 'Not loaded' : !context ? 'Earlier version loaded' :
      `${playing ? 'Playing' : 'Paused'} · ${context.mode === 'original' ? 'original' : context.mode === 'loop' ? 'loop of the selection' : 'edited sequence'}`;
    if (badge && badge.textContent !== label) badge.textContent = label;
    const play = container.querySelector('[data-edit=play]');
    if (play) {
      const pausing = playing && context.mode === 'edited';
      const next = pausing ? 'Pause' : 'Play edited';
      if (play.dataset.label !== next) { play.dataset.label = next; play.innerHTML = `${icon(pausing ? 'pause' : 'play')}<span>${next}</span>`; }
    }
    const original = container.querySelector('[data-edit=original]');
    if (original) {
      const pausing = playing && context.mode === 'original', next = pausing ? 'Pause original' : 'Play original';
      if (original.dataset.label !== next) { original.dataset.label = next; original.textContent = next; }
    }
    // Follow: page-turn when the audible playhead leaves the visible part.
    if (draft.follow && playing && shown && !gesture) {
      const x = toX(position), view = width();
      if (x < 0 || x > view * .92) { draft.scroll = Math.max(0, position / draft.scale - view * .08); layout(); }
    }
  }
  let frameRequest = 0;
  function animate() {
    cancelAnimationFrame(frameRequest);
    if (!container.isConnected || !source) return;
    paintPlayhead();
    frameRequest = requestAnimationFrame(animate);
  }

  // ---- Drawing the controls.
  function say(text) {
    message = text;
    const box = container.querySelector('[data-edit-message]');
    if (box) box.textContent = text;
  }
  function draw() {
    if (!source) { container.hidden = true; container.innerHTML = ''; painted = ''; cancelAnimationFrame(frameRequest); return; }
    container.hidden = false;
    const current = sequence(), total = edit.length(current), item = selectedSlice(), selection = draft.selection;
    const gaps = total - current.placements.reduce((sum, p) => sum + p.end - p.start, 0);
    const tool = (action, label, iconName, hint, disabled = false) =>
      `<button type="button" data-edit="${action}" title="${escape(hint)}" ${disabled ? 'disabled' : ''}>${iconName ? icon(iconName) : ''}<span>${label}</span></button>`;
    const seconds = value => (value / rate()).toFixed(3);
    // Redrawing must not take keyboard focus away from the waveform or the control that was used.
    const active = container.contains(document.activeElement) ? document.activeElement : null;
    const refocus = !active ? null : active.dataset?.edit ? `[data-edit="${active.dataset.edit}"]` : '[data-edit-scroll]';
    container.innerHTML = `<h2>Audio Editor</h2>
      <p class="muted">${escape(source.label)} · ${clock(source.samples.length / rate())} · ${rate()} Hz mono. Cut, split, move and repeat parts by ear; the ${source.kind === 'take' ? 'take' : 'Recording'} itself never changes.
        Edits stay in this page until you save them${source.kind === 'take' ? ' with the take' : ''}: they survive switching project, source or workspace, but reloading or closing the page discards them.</p>
      <div class="tools editor-transport" role="group" aria-label="Audio Editor playback">
        <button type="button" data-edit="play" class="primary" title="Play or pause the edited sequence (Space)"></button>
        ${tool('stop', 'Stop', 'stop', 'Stop and return to the start')}
        <button type="button" data-edit="original" title="Play or pause the unedited source"></button>
        ${tool('loop', 'Loop selection', 'restart', 'Loop the selected range or slice, or the whole sequence (L)')}
        <output data-edit-time class="editor-time"></output><span class="badge" data-edit-audible></span>
        <label><input type="checkbox" data-edit-follow ${draft.follow ? 'checked' : ''}> Follow</label></div>
      <div class="tools editor-tools" role="toolbar" aria-label="Edit tools">
        <span class="editor-mode" role="radiogroup" aria-label="Pointer tool">
          <label title="Drag a slice to move it, drag its edge to trim (V)"><input type="radio" name="edit-tool" value="move" ${draft.tool === 'move' ? 'checked' : ''}> Move / trim</label>
          <label title="Drag to select a range; Shift-drag selects with either tool (R)"><input type="radio" name="edit-tool" value="range" ${draft.tool === 'range' ? 'checked' : ''}> Select range</label></span>
        ${tool('split', 'Split', 'split', 'Split the slice at the playhead (S)', draft.view !== 'edited')}
        ${tool('remove', 'Remove', 'delete', 'Remove the selected slice or range, leaving silence (Delete)', !selection || draft.view !== 'edited')}
        ${tool('remove-close', 'Remove & close gap', '', 'Remove the selection and move later audio earlier (Shift+Delete)', !selection || draft.view !== 'edited')}
        ${tool('duplicate', 'Duplicate', 'duplicate', 'Copy the selected slice to the end of the sequence (Ctrl+D)', !item || draft.view !== 'edited')}
        ${tool('close-gaps', 'Close gaps', '', 'Move every slice against the previous one', draft.view !== 'edited' || gaps === 0 && current.placements[0]?.at === 0)}
        ${tool('undo', 'Undo', 'undo', 'Undo the last edit (Ctrl+Z)', !draft.history.canUndo)}
        ${tool('redo', 'Redo', 'redo', 'Redo (Ctrl+Shift+Z)', !draft.history.canRedo)}
        ${tool('restore', 'Restore original', '', 'Start again from the unedited source (one undoable edit)', edit.unchanged(current))}
        <span class="editor-zoom">${tool('zoom-out', '', 'zoom-out', 'Zoom out (−)')}${tool('zoom-in', '', 'zoom-in', 'Zoom in (+)')}${tool('fit', 'Fit', '', 'Show everything (0)')}</span>
        <label>Show <select data-edit-view><option value="edited" ${draft.view === 'edited' ? 'selected' : ''}>Edited sequence</option>
          <option value="original" ${draft.view === 'original' ? 'selected' : ''}>Original</option></select></label></div>
      <div class="editor-view" data-edit-scroll tabindex="0" role="application"
        aria-label="${draft.view === 'edited' ? 'Edited sequence' : 'Original'} waveform. Click to place the playhead, drag the ruler to scrub, drag a slice to move it, drag its edge to trim, drag empty space to select a range.">
        <div data-edit-spacer class="editor-spacer"><svg data-edit-svg class="editor-svg" height="${HEIGHT}" role="presentation"></svg></div></div>
      <p class="muted" data-edit-summary>${current.placements.length} ${current.placements.length === 1 ? 'slice' : 'slices'} · ${clock(total / rate())} edited${gaps > 0 ? ` · ${(gaps / rate()).toFixed(3)} s of silence in gaps` : ''} · edge fades ${draft.fadeMs} ms${edit.unchanged(current) ? ' · unedited' : ''}${selection?.kind === 'range' ? ` · range ${clock(selection.first / rate())}–${clock(selection.last / rate())} selected` : ''}</p>
      ${item ? `<form class="tools" data-edit-form="slice" aria-label="Selected slice">
        <span>Selected slice</span>
        <label>Source start (s) <input name="start" type="number" step="0.001" min="0" max="${seconds(current.frames)}" value="${seconds(item.start)}" required></label>
        <label>Source end (s) <input name="end" type="number" step="0.001" min="0" max="${seconds(current.frames)}" value="${seconds(item.end)}" required></label>
        <label>Position (s) <input name="at" type="number" step="0.001" min="0" value="${seconds(item.at)}" required></label>
        <button>Apply</button></form>` : ''}
      <details class="editor-details"><summary>Edge fades and light variation</summary>
        <form class="tools" data-edit-form="fade"><label>Edge fade (ms) <input name="fade" type="number" min="0" max="50" step="0.5" value="${draft.fadeMs}" required></label>
          <button>Set fades</button></form>
        <p class="muted">Each slice edge that is not a seamless continuation fades over this time to avoid clicks. The source regions stay exact; the fade belongs to the edited sequence.</p>
        <form class="tools" data-edit-form="variation">
          <label>Gain (dB) <input name="gainDb" type="number" step="0.5" min="-24" max="24" value="0" required></label>
          <label>Fade in (s) <input name="fadeIn" type="number" step="0.01" min="0" max="5" value="0" required></label>
          <label>Fade out (s) <input name="fadeOut" type="number" step="0.01" min="0" max="5" value="0" required></label>
          <label>Playback rate <input name="playbackRate" type="number" step="0.01" min="0.25" max="4" value="1" required></label>
          <button>Audition variation</button></form>
        <p class="muted">The variation plays the selection (or the whole edited sequence) and is not saved. Playback rate changes pitch and length together; use the Recipe for pitch shift or time stretch.</p></details>
      ${save && source.kind === 'recording' ? `<form class="tools" data-edit-form="save">
        <label>Sample name <input name="name" maxlength="120" required value="${escape(source.name || 'Edited')} · edited"></label>
        <button ${edit.unchanged(current) ? 'disabled' : ''}>Save edited sequence as Sample</button></form>
        <p class="muted">Saving makes a new immutable Sample from this Recording and the exact slice order, gaps and fades; the Recording stays unchanged and these edits stay editable here.</p>` : ''}
      ${source.kind === 'take' ? '<p class="muted">To keep the edited sequence, keep the take: name the edited sequence in the Keep form and Mia saves the original take and a Sample made from these edits.</p>' : ''}
      <p role="status" class="muted" data-edit-message>${escape(message)}</p>`;
    painted = '';
    if (refocus) { const target = container.querySelector(refocus); (target && !target.disabled ? target : viewport())?.focus({preventScroll: true}); }
    requestAnimationFrame(() => { if (source && container.isConnected) layout(); });
    layout();
    animate();
  }

  // ---- Pointer gestures. A gesture previews locally and commits once on release; Escape or a cancelled pointer
  // restores the state before it.
  const pointerX = event => event.clientX - container.querySelector('[data-edit-svg]').getBoundingClientRect().left;
  function hit(x, y, shift = false) {
    if (y < RULER) return {type: 'ruler'};
    if (draft.view !== 'edited') return {type: 'lane'};
    if (draft.tool === 'range' || shift) return {type: 'range'};
    for (const item of [...sequence().placements].reverse()) {
      const x1 = toX(item.at), x2 = toX(item.at + item.end - item.start);
      if (x >= x1 - EDGE && x <= x2 + EDGE) {
        if (Math.abs(x - x1) <= EDGE && x2 - x1 > EDGE * 3) return {type: 'trim-start', item};
        if (Math.abs(x - x2) <= EDGE && x2 - x1 > EDGE * 3) return {type: 'trim-end', item};
        if (x >= x1 && x <= x2) return {type: 'move', item};
      }
    }
    return {type: 'range'};
  }
  function cancelGesture() {
    const current = gesture;
    gesture = null;
    if (current?.scrubbing) transport.endScrub(false);
    if (source) paint();
  }
  container.addEventListener('pointerdown', event => {
    const svg = event.target.closest('[data-edit-svg]');
    if (!svg || !source || event.button !== 0) return;
    event.preventDefault();
    viewport()?.focus({preventScroll: true});
    const box = svg.getBoundingClientRect(), x = event.clientX - box.left, y = event.clientY - box.top;
    const found = hit(x, y, event.shiftKey);
    gesture = {...found, pointer: event.pointerId, x0: x, frame0: toFrame(x), moved: false, preview: null};
    if (found.type === 'move') { draft.selection = {kind: 'slice', id: found.item.id}; }
    svg.setPointerCapture(event.pointerId);
    paint();
  });
  container.addEventListener('pointermove', event => {
    if (gesture?.pointer !== event.pointerId) {
      const svg = event.target.closest?.('[data-edit-svg]');
      if (svg && source && !gesture) {
        const box = svg.getBoundingClientRect(), found = hit(event.clientX - box.left, event.clientY - box.top, event.shiftKey);
        svg.style.cursor = found.type.startsWith('trim') ? 'ew-resize' : found.type === 'move' ? 'grab' : found.type === 'ruler' ? 'col-resize' : found.type === 'range' ? 'text' : 'default';
      }
      return;
    }
    const x = pointerX(event), dx = x - gesture.x0;
    if (!gesture.moved && Math.abs(dx) < MOVE) return;
    gesture.moved = true;
    const target = Math.max(0, toFrame(x)), reach = SNAP * draft.scale, delta = target - gesture.frame0;
    if (gesture.type === 'ruler' || gesture.type === 'lane') return scrub(target);
    if (gesture.type === 'range') {
      const a = edit.snap(sequence(), gesture.frame0, reach), b = edit.snap(sequence(), target, reach);
      gesture.preview = {range: {first: Math.min(a, b), last: Math.max(a, b)}};
    } else {
      const item = gesture.item;
      let changes;
      if (gesture.type === 'move') changes = {at: edit.snap(sequence(), Math.max(0, item.at + delta), reach, {exclude: item.id, extra: []})};
      if (gesture.type === 'move') {
        // Snap the slice's end as well as its start to neighbouring edges.
        const length = item.end - item.start, endSnap = edit.snap(sequence(), changes.at + length, reach, {exclude: item.id});
        if (endSnap !== changes.at + length && changes.at === Math.max(0, item.at + delta)) changes.at = Math.max(0, endSnap - length);
      }
      if (gesture.type === 'trim-start') {
        const position = Math.min(item.at + item.end - item.start - 1, Math.max(item.at - item.start, item.at + delta));
        const snapped = edit.snap(sequence(), position, reach, {exclude: item.id});
        changes = {start: item.start + (snapped - item.at), at: snapped};
      }
      if (gesture.type === 'trim-end') {
        const end = Math.max(item.start + 1, Math.min(sequence().frames, item.end + delta));
        const snapped = edit.snap(sequence(), item.at + end - item.start, reach, {exclude: item.id}) - item.at + item.start;
        changes = {end: Math.max(item.start + 1, Math.min(sequence().frames, snapped))};
      }
      let refused = false;
      try { edit.update(sequence(), item.id, changes); } catch { refused = true; }
      gesture.preview = {id: item.id, item: changes, refused};
    }
    paint();
  });
  function scrub(target) {
    const seconds = target / rate();
    if (!gesture.scrubbing) {
      const context = audible(), mapped = context && (context.mode === 'original' ? 'original' : 'edited');
      if (!context || mapped !== draft.view || context.mode === 'loop') listen(draft.view, {at: seconds, autoplay: false});
      gesture.scrubbing = transport.beginScrub();
    }
    if (gesture.scrubbing) transport.scrubTo(seconds);
    draft.cursor = target;
    paintPlayhead();
  }
  container.addEventListener('pointerup', event => {
    if (gesture?.pointer !== event.pointerId) return;
    const current = gesture;
    gesture = null;
    const x = pointerX(event), target = Math.max(0, toFrame(x));
    if (current.scrubbing) { transport.endScrub(true); draft.cursor = target; }
    else if (!current.moved) {
      if (current.type === 'range') {
        const under = draft.view === 'edited' ? edit.at(sequence(), target) : null;
        draft.selection = under ? {kind: 'slice', id: under.id} : null;
      }
      const limit = draft.view === 'original' ? source.samples.length : extent();
      seek(Math.min(target, limit));
      if (current.type.startsWith('trim')) draft.selection = {kind: 'slice', id: current.item.id};
    } else if (current.type === 'range' && current.preview) {
      const {first, last} = current.preview.range;
      draft.selection = last > first ? {kind: 'range', first, last} : null;
      message = last > first ? 'Range selected. Remove it, loop it, or drag again.' : '';
    } else if (current.preview?.item) {
      const {item} = current;
      const labels = {move: 'Slice moved.', 'trim-start': 'Slice start trimmed.', 'trim-end': 'Slice end trimmed.'};
      if (current.preview.refused) say('Slices cannot overlap or extend past the source: the change was not applied.');
      else commit(sequenceNow => edit.update(sequenceNow, item.id, current.preview.item), labels[current.type]);
      draft.selection = {kind: 'slice', id: item.id};
    }
    draw();
  });
  container.addEventListener('pointercancel', event => { if (gesture?.pointer === event.pointerId) cancelGesture(); });
  container.addEventListener('lostpointercapture', event => { if (gesture?.pointer === event.pointerId) cancelGesture(); });
  container.addEventListener('scroll', event => {
    if (!event.target.matches?.('[data-edit-scroll]') || !draft) return;
    draft.scroll = event.target.scrollLeft;
    paint();
  }, true);
  container.addEventListener('wheel', event => {
    if (!event.target.closest('[data-edit-svg]') || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    zoom(event.deltaY < 0 ? 1.25 : .8, toFrame(pointerX(event)));
  }, {passive: false});

  // ---- Buttons, forms and keys.
  const actions = {
    play: () => toggle('edited'), original: () => toggle('original'), stop, loop: loopSelection, split,
    remove: () => removeSelection(false), 'remove-close': () => removeSelection(true), duplicate,
    'close-gaps': () => commit(current => edit.closeGaps(current), 'Gaps closed: every slice follows the previous one.'),
    undo, redo,
    restore: () => { if (commit(current => edit.initial(current.frames), 'Restored the original. Undo returns to the edits.')) draft.selection = null; draw(); },
    'zoom-in': () => zoom(2), 'zoom-out': () => zoom(.5), fit: () => { fit(); layout(); },
  };
  container.addEventListener('click', event => {
    const action = event.target.closest('[data-edit]')?.dataset.edit;
    if (action && source) actions[action]?.();
  });
  container.addEventListener('change', event => {
    if (!source) return;
    if (event.target.matches('[data-edit-follow]')) draft.follow = event.target.checked;
    if (event.target.name === 'edit-tool') { draft.tool = event.target.value; viewport()?.focus({preventScroll: true}); }
    if (event.target.matches('[data-edit-view]')) { draft.view = event.target.value; draft.cursor = 0; draft.scale = 0; draw(); }
  });
  container.addEventListener('submit', event => {
    const form = event.target.dataset.editForm;
    if (!form || !source) return;
    event.preventDefault();
    event.stopPropagation();
    const values = Object.fromEntries(new FormData(event.target));
    const frames = value => Math.round(Number(value) * rate());
    if (form === 'slice') {
      const item = selectedSlice();
      if (item) commit(current => edit.update(current, item.id, {start: frames(values.start), end: frames(values.end), at: frames(values.at)}), 'Slice updated.');
    }
    if (form === 'fade') {
      const value = Number(values.fade);
      if (!(value >= 0 && value <= 50)) { say('Edge fades are between 0 and 50 ms.'); return; }
      const before = editKey();
      draft.fadeMs = value;
      draft.saved = false;
      afterChange(before, `Edge fades set to ${value} ms.`);
    }
    if (form === 'variation') {
      try {
        const selection = draft.selection, item = selectedSlice();
        const range = selection?.kind === 'range' ? [selection.first, selection.last] : item ? span(item) : [0, edit.length(sequence())];
        const samples = edit.assemble(source.samples, sequence(), fadeFrames(), range[0], range[1]);
        const varied = lightVariation(describeTake({sampleRate: rate(), samples}), {gainDb: Number(values.gainDb), fadeIn: Number(values.fadeIn),
          fadeOut: Number(values.fadeOut), playbackRate: Number(values.playbackRate)});
        transport.load(`${source.label} · variation preview`, url(encodeWav(varied)), null, {kind: 'Audio editor', identity: 'variation',
          editor: id, sourceKey: source.key, mode: 'variation', key: ''}, false, {autoplay: true});
        say('');
      } catch (error) { say(error.message); }
    }
    if (form === 'save' && save) {
      const button = event.target.querySelector('button');
      button.disabled = true;
      say('Saving the edited sequence…');
      save({name: values.name.trim(), state: state()}).then(text => {
        if (draft) draft.saved = true;
        say(text || 'Saved.');
      }).catch(error => say(`Nothing was saved: ${error.message}`)).finally(() => { if (button.isConnected) button.disabled = false; });
    }
  });
  container.addEventListener('keydown', event => {
    if (!source || event.target.closest('input, select, textarea')) return;
    const command = event.ctrlKey || event.metaKey, key = event.key;
    const run = name => { event.preventDefault(); actions[name](); };
    if (key === 'Escape') {
      if (gesture) { event.preventDefault(); cancelGesture(); return; }
      if (draft.selection) { event.preventDefault(); draft.selection = null; draw(); }
      return;
    }
    if (command && (key === 'z' || key === 'Z')) return run(event.shiftKey ? 'redo' : 'undo');
    if (command && (key === 'y' || key === 'Y')) return run('redo');
    if (command && (key === 'd' || key === 'D')) return run('duplicate');
    if (command) return;
    if (!event.target.closest('[data-edit-scroll]')) return;
    if (key === ' ') return run('play');
    if (key === 's' || key === 'S') return run('split');
    if (key === 'l' || key === 'L') return run('loop');
    if (key === 'Delete' || key === 'Backspace') return run(event.shiftKey ? 'remove-close' : 'remove');
    if (key === '+' || key === '=') return run('zoom-in');
    if (key === '-') return run('zoom-out');
    if (key === '0') return run('fit');
    if (key === 'r' || key === 'R' || key === 'v' || key === 'V') {
      event.preventDefault();
      draft.tool = key.toLowerCase() === 'r' ? 'range' : 'move';
      for (const input of container.querySelectorAll('[name=edit-tool]')) input.checked = input.value === draft.tool;
      return;
    }
    if (key === 'Home') { event.preventDefault(); seek(0); return; }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      event.preventDefault();
      const step = (event.shiftKey ? .1 : .01) * (key === 'ArrowLeft' ? -1 : 1);
      if (!nudge(step)) seek(Math.max(0, playheadFrame() + Math.round(step * rate())));
    }
  });
  const resize = new ResizeObserver(() => { if (source && draft) layout(); });
  resize.observe(container);

  return {
    // source: {key, kind: 'take'|'recording', label, name?, samples: mono Float32Array, sampleRate, asset?} or null.
    setSource,
    state,
    get source() { return source; },
    markSaved() { if (draft) draft.saved = true; },
    dispose() {
      cancelAnimationFrame(frameRequest);
      resize.disconnect();
      if (isOurs()) pause();
      source = null;
    },
  };
}
