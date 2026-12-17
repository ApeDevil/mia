// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab's track timeline (#39): the original audio, its edited sequence and every transformation lane under one
// elapsed-time ruler, with one zoom, one horizontal scroll and one playhead. It grew out of the Audio Editor (#33) and
// keeps its editing: the edited sequence is a page-local list of source regions (audio-edit.js) and the source PCM is
// never rewritten. Playback goes through the shared transport, so ordinary editing, selection and listening make no
// Core request and write nothing. Monitoring (#43) has two modes: the selected lane alone (switching lanes keeps the
// listening position, which is how lanes are compared) or all lanes together on one clock (lab-monitor.js), with
// temporary mute, solo and gain. A time range on the ruler selects a passage across lanes to play once or loop.
import {escape, icon} from "/ui.js";
import {matches} from "/shortcuts.js";
import {describeTake, encodeWav} from "/mic-capture.js";
import * as edit from "/audio-edit.js";
import {MONITOR, audibility, createLabDeck} from "/lab-monitor.js";
import {pageContext, reserve} from "/page-audio.js";

const RULER = 22;
export const HEIGHTS = Object.freeze({source: 88, sequence: 88, sound: 72, melody: 112, evidence: 96});
const MOVE = 3, EDGE = 6, SNAP = 6;                // pixels: drag threshold, trim handle reach, snapping reach
const MIN_FRAMES_PER_PIXEL = 4;
// Drafts survive switching source, project or workspace in this page; reloading or closing the page discards them.
const drafts = new Map();
let timelines = 0;

export const clock = seconds => {
  const value = Math.max(0, seconds || 0), minutes = Math.floor(value / 60);
  return `${minutes}:${(value - minutes * 60).toFixed(3).padStart(6, '0')}`;
};
export const hasUnsavedEdits = () => [...drafts.values()].some(draft => !draft.saved && !edit.unchanged(draft.history.present));
export const dropDraft = key => drafts.delete(key);
// The Audio Editor's edits of a source, read-only (#67: Arrangement shows and adds an edited take where it was
// captured): {sequence, fadeFrames, edited, key} or null when the source has no edits.
export function draftOf(key, sampleRate) {
  const draft = drafts.get(key);
  if (!draft || edit.unchanged(draft.history.present)) return null;
  const fade = edit.fadeFrames(draft.fadeMs / 1000, sampleRate);
  return {sequence: draft.history.present, fadeFrames: fade, edited: true, key: edit.key(draft.history.present, fade), saved: draft.saved};
}
export function moveDraft(from, to) {
  const draft = drafts.get(from);
  if (!draft) return;
  drafts.delete(from);
  drafts.set(to, draft);
}

const LAB_SHORTCUTS = Object.freeze({split: 'lab.split', duplicate: 'lab.duplicate', undo: 'lab.undo', redo: 'lab.redo', loop: 'lab.loop'});

// container: the timeline's element. transport: the shared transport. onChange(state) runs after every committed edit
// or source change; onSelect(state) after the selected lane, slice or range changes; onNote(lane, index) when a
// proposed note is clicked.
export function createLabTimeline(container, {transport, onChange = () => {}, onSelect = () => {}, onNote = () => {}}) {
  const id = ++timelines;
  let source = null, draft = null, pyramid = null, gesture = null, message = '', painted = '', lanes = [], layoutRows = [];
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
    // The previous source's lanes must not size the new view; Sample Lab sets the new source's lanes next.
    lanes = [];
    if (source) {
      draft = drafts.get(source.key);
      if (!draft || draft.history.present.frames !== source.samples.length) {
        draft = {history: edit.history(edit.initial(source.samples.length)), selection: null, lane: 'source', cursor: 0,
          fadeMs: edit.DEFAULT_FADE_SECONDS * 1000, scale: 0, scroll: 0, follow: true, saved: false, tool: 'move',
          // Listening state (#43): page-local, never part of a lane's recipe or the project.
          monitor: {mode: 'lane', controls: {}}, span: null};
        drafts.set(source.key, draft);
      }
      pyramid = edit.peaks(source.samples);
      message = '';
    }
    draw();
    changed();
  }
  const sequence = () => draft.history.present;
  const rate = () => source.sampleRate;
  const fadeFrames = () => edit.fadeFrames(draft.fadeMs / 1000, rate());
  const editKey = () => edit.key(sequence(), fadeFrames());
  const edited = () => !edit.unchanged(sequence());
  const shown = laneId => lanes.some(lane => lane.id === laneId);
  // The lane that edits apply to: the edited sequence once it is shown, otherwise the original itself (an edit there
  // creates the edited sequence). A source that cannot be edited has none.
  const editLane = () => !source?.editable ? null : shown('sequence') ? 'sequence' : 'source';
  function state() {
    if (!source) return null;
    const current = sequence();
    return {source, sequence: current, fadeFrames: fadeFrames(), fadeMs: draft.fadeMs, edited: edited(), key: editKey(),
      seconds: edit.length(current) / rate(), slices: current.placements.length, assembled, step: () => edit.recipeStep(current, fadeFrames()),
      region: sourceRegion(), lane: draft.lane, selection: draft.selection, slice: selectedSlice(), editLane: editLane(),
      canUndo: draft.history.canUndo, canRedo: draft.history.canRedo, cursor: draft.cursor / rate(), saved: draft.saved,
      span: draft.span ? {...draft.span} : null, monitor: {mode: draft.monitor.mode, controls: structuredClone(draft.monitor.controls)}};
  }
  const changed = () => onChange(state());
  const selected = () => onSelect(state());
  // The source frames the selection names: a range on the original, the selected slice's region, a range on the
  // still-unedited sequence, or null (the whole source).
  function sourceRegion() {
    const selection = draft.selection, item = selectedSlice();
    if (selection?.kind === 'range' && (selection.lane === 'source' || !edited())) return [selection.first, Math.min(selection.last, sequence().frames)];
    if (item) return [item.start, item.end];
    return null;
  }
  // The edited sequence as samples, cached for the current key (playback, transformations and save checks share it).
  function assembled() {
    const current = editKey();
    if (cache.key !== current) cache = {key: current, samples: edit.assemble(source.samples, sequence(), fadeFrames())};
    return cache.samples;
  }

  // ---- Edits: every commit is one undo step; selection, zoom, lanes and the playhead are not edits.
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
    draft.cursor = Math.min(draft.cursor, Math.max(edit.length(sequence()), source.samples.length));
    message = text;
    // An edit makes the edited sequence the lane being worked on.
    if (edited()) draft.lane = draft.lane === 'source' ? 'sequence' : draft.lane;
    // The audible edited sequence follows the edit at the same position, so what is heard is what is shown.
    const context = transport.context();
    if (isOurs() && before !== editKey() && deckMode(context)) refreshDeck(text);
    else if (isOurs() && before !== editKey() && (context.lane === 'sequence' || context.lane === 'source' && context.mode === 'loop')) {
      if (context.mode === 'loop') { pause(); message = (text ? text + ' ' : '') + 'The loop stopped because the sequence changed.'; }
      else { const playing = transport.active(); listen('sequence', {at: transport.time(), autoplay: playing}); }
    }
    changed();
    draw();
  }
  function undo() { const before = editKey(); if (draft.history.undo()) afterChange(before, 'Undone.'); else say('Nothing to undo.'); }
  function redo() { const before = editKey(); if (draft.history.redo()) afterChange(before, 'Redone.'); else say('Nothing to redo.'); }
  const selectedSlice = () => draft?.selection?.kind === 'slice' ? edit.byId(sequence(), draft.selection.id) : null;
  const span = item => [item.at, item.at + item.end - item.start];
  const onEditLane = selection => selection?.lane === 'edit';
  function removeSelection(ripple) {
    const selection = draft.selection;
    if (selection?.kind === 'range' && onEditLane(selection)) {
      if (commit(current => edit.cut(current, selection.first, selection.last, {ripple}), ripple ? 'Range removed and the gap closed.' : 'Range removed; silence remains in its place.')) draft.selection = null;
    } else if (selection?.kind === 'slice') {
      commit(current => edit.remove(current, [selection.id], {ripple}), ripple ? 'Slice removed and the gap closed.' : 'Slice removed; silence remains in its place.');
    } else say('Select a slice or drag a range on the edited lane to remove it.');
    draw();
  }
  function split() {
    const at = Math.round(playheadSeconds() * rate());
    if (commit(current => edit.split(current, at), 'Split at the playhead.')) {
      const right = edit.at(sequence(), at);
      if (right) draft.selection = {lane: 'edit', kind: 'slice', id: right.id};
      draw();
      selected();
    }
  }
  function duplicate() {
    const item = selectedSlice();
    if (!item) { say('Select a slice to duplicate.'); return; }
    if (commit(current => edit.duplicate(current, item.id), 'Slice duplicated at the end of the sequence.'))
      { draft.selection = {lane: 'edit', kind: 'slice', id: sequence().next - 1}; draw(); selected(); }
  }
  function nudge(seconds) {
    const item = selectedSlice();
    if (!item) return false;
    const target = Math.max(0, item.at + Math.round(seconds * rate()));
    commit(current => edit.move(current, item.id, target), `Slice moved to ${clock(target / rate())}.`);
    return true;
  }

  // ---- Playback through the shared transport: one lane at a time, from page-local audio or the Recording itself.
  const isOurs = () => transport.context()?.lab === id && transport.context()?.sourceKey === source?.key;
  const laneKey = laneId => laneId === 'sequence' ? editKey() : laneId === 'source' ? 'source' : lanes.find(lane => lane.id === laneId)?.key;
  // The transport's context when it is playing a lane of this source whose content is still the one loaded.
  const audible = () => {
    if (!source || !isOurs()) return null;
    const context = transport.context();
    if (deckMode(context)) return context.key === deckKey(context.only) ? context : null;
    if (context.mode === 'loop' || context.mode === 'variation') return context.key === editKey() || context.lane !== 'sequence' ? context : null;
    return context.key === laneKey(context.lane) ? context : null;
  };
  const deckMode = context => context?.mode === 'mix' || context?.mode === 'span';

  // ---- Combined and range playback (#43): a deck of lane audio on the shared transport.
  // Audio of a lane for the deck: {channels, sampleRate, offset} or null with a reason.
  function laneAudio(laneId) {
    if (laneId === 'source') return {channels: [source.samples], sampleRate: rate(), offset: 0};
    if (laneId === 'sequence') return {channels: [assembled()], sampleRate: rate(), offset: 0};
    const lane = laneById(laneId);
    return lane?.pcm?.() || null;
  }
  // Every lane with what it does in combined playback: audible, muted, silenced by a solo, or unavailable and why.
  function monitorRows() {
    const rows = lanes.map(lane => {
      if (lane.listenable === false) return {id: lane.id, name: lane.name, playable: false, reason: lane.monitorReason || 'analysis only: nothing to hear', silentLane: true};
      let audio = null, reason = '';
      try { audio = laneAudio(lane.id); } catch (error) { reason = error.message; }
      if (!audio && !reason) reason = lane.unavailable || 'nothing to play yet';
      return {id: lane.id, name: lane.name, playable: Boolean(audio), reason, audio};
    });
    const states = audibility(rows, draft.monitor.controls);
    return rows.map(row => ({...row, ...states.get(row.id)}));
  }
  // The content a deck was built from: a later edit, a new lane or a new realization makes it an earlier version.
  function deckKey(only = null) {
    const ids = only ? [only] : lanes.filter(lane => lane.listenable !== false).map(lane => lane.id);
    return ids.map(laneId => `${laneId}=${laneId === 'sequence' ? editKey() : laneId === 'source' ? 'source' : laneById(laneId)?.key ?? ''}`).join('|');
  }
  let deck = null;
  const ourDeck = () => deck && isOurs() && deckMode(transport.context()) ? deck : null;
  // Loads all lanes (mode 'mix') or one lane (mode 'span', `only`) as a deck, paused or playing, at ruler seconds `at`.
  function listenDeck({at = null, autoplay = true, range = null, loop = false, once = false, only = null} = {}) {
    if (!source) return false;
    const rows = monitorRows().filter(row => row.playable && (!only || row.id === only));
    if (!rows.length) { say(only ? `${laneName(only)} has nothing to play yet.` : 'No lane has audio to play yet.'); return false; }
    let next;
    try {
      next = createLabDeck(rows.map(row => ({id: row.id, name: row.name, channels: row.audio.channels, sampleRate: row.audio.sampleRate, offset: row.audio.offset || 0})),
        {controls: only ? {} : draft.monitor.controls, range, loop, once, context: pageContext(), reserve});
    } catch (error) { say(error.message); return false; }
    deck = next;
    const heard = only ? laneName(only) : `All lanes (${rows.filter(row => row.audible).length} audible)`;
    const identities = {lanes: rows.map(row => row.id), keys: Object.fromEntries(rows.map(row => [row.id, laneKey(row.id)])),
      offsets: Object.fromEntries(rows.map(row => [row.id, row.audio.offset || 0]))};
    const scope = range ? ` · ${loop ? 'loop' : 'selection'} ${clock(range.start)}–${clock(range.end)}` : '';
    transport.loadDeck(next, {name: `${source.label} · ${heard}${scope}`, kind: 'Sample Lab', identity: only ? 'range' : 'all lanes',
      lab: id, editor: id, sourceKey: source.key, lane: only || 'mix', only, mode: only ? 'span' : 'mix', key: deckKey(only), offset: 0,
      range, loop, once, ...identities});
    const start = at ?? (range ? range.start : 0);
    if (start) transport.jump(Math.max(0, Math.min(start, next.duration)));
    if (autoplay) transport.toggle();
    paintPlayhead();
    return true;
  }
  // After an edit or a new lane result, a playing deck is rebuilt at the same position: what is heard is what is shown.
  function refreshDeck(text = '') {
    const context = transport.context();
    if (!isOurs() || !deckMode(context) || context.key === deckKey(context.only)) return;
    // Only some lanes changed (a new realization, an adjusted variation): swap their audio in the running deck, so the
    // other lanes keep playing untouched. A lane that appeared, disappeared or moved rebuilds the deck.
    const running = ourDeck(), ids = context.lanes || [];
    const now = monitorRows().filter(row => row.playable && (!context.only || row.id === context.only));
    if (running && now.length === ids.length && now.every(row => ids.includes(row.id) && Math.abs((row.audio.offset || 0) - (context.offsets?.[row.id] || 0)) < 1e-9)) {
      try {
        for (const row of now) if (context.keys?.[row.id] !== laneKey(row.id)) running.replace(row.id, row.audio.channels, row.audio.sampleRate);
        context.key = deckKey(context.only);
        context.keys = Object.fromEntries(now.map(row => [row.id, laneKey(row.id)]));
        return;
      } catch (error) { message = error.message; }
    }
    const playing = transport.active(), at = transport.time();
    if (!listenDeck({at, autoplay: playing, range: context.range, loop: context.loop, once: context.once, only: context.only}))
      { pause(); message = (text ? text + ' ' : '') + 'Playback stopped: the lanes changed.'; }
  }
  // Temporary monitor controls of one lane: they reach the running deck without restarting any lane.
  function setMonitor(laneId, changes, {notify = true} = {}) {
    const current = draft.monitor.controls[laneId] || {};
    const next = {...current, ...changes};
    if ('db' in changes) next.db = Math.max(MONITOR.minDb, Math.min(MONITOR.maxDb, Number(changes.db) || 0));
    draft.monitor.controls = {...draft.monitor.controls, [laneId]: next};
    const running = ourDeck();
    if (running && transport.context().mode === 'mix') running.controls(draft.monitor.controls);
    updateHeads();
    paintPlayhead();
    if (notify) selected();
  }
  function clearMonitor() {
    draft.monitor.controls = Object.fromEntries(Object.entries(draft.monitor.controls).map(([key, value]) => [key, {db: value.db || 0}]));
    const running = ourDeck();
    if (running && transport.context().mode === 'mix') running.controls(draft.monitor.controls);
    updateHeads();
    paintPlayhead();
    selected();
    say('Solo and mute cleared: every available lane is heard in All lanes.');
  }
  function setMode(mode) {
    if (mode !== 'lane' && mode !== 'mix') return;
    if (draft.monitor.mode === mode) return;
    draft.monitor.mode = mode;
    // Switching mode keeps the position; whatever played continues in the other mode.
    const context = audible(), playing = Boolean(context) && transport.active(), at = playheadSeconds();
    if (context) {
      if (mode === 'mix') listenDeck({at, autoplay: playing, ...(draft.span && context.range ? {range: context.range, loop: context.loop, once: context.once} : {})});
      else if (context.range && draft.span) listenDeck({at, autoplay: playing, range: context.range, loop: context.loop, once: context.once, only: draft.lane});
      else listen(draft.lane, {at, autoplay: playing});
    }
    draw();
    selected();
    say(mode === 'mix' ? 'Monitor: all lanes together on one clock. Mute or solo lanes in their headers.' : `Monitor: ${laneName(draft.lane)} alone.`);
  }
  // Plays the selected time range once, or loops it: every audible lane (All lanes) or the selected lane alone.
  function playSpan({loop = false} = {}) {
    const span = draft.span;
    if (!span) { say('Drag on the ruler with Shift (or the Range tool) to select a time range first.'); return false; }
    const only = draft.monitor.mode === 'mix' ? null : draft.lane;
    return listenDeck({range: {start: span.start, end: span.end}, loop, once: !loop, only, at: span.start});
  }
  function setSpan(start, end, text = '') {
    const total = extent() / rate();
    start = Math.max(0, Math.min(total, Number(start))); end = Math.max(0, Math.min(total, Number(end)));
    if (!(Number.isFinite(start) && Number.isFinite(end))) { say('A range needs a start and an end in seconds.'); return; }
    if (end < start) [start, end] = [end, start];
    draft.span = end - start >= MONITOR.minRange ? {start: Math.round(start * 1e6) / 1e6, end: Math.round(end * 1e6) / 1e6} : null;
    const context = audible();
    // A playing range follows its new bounds without restarting any lane source it does not have to.
    if (context?.range && draft.span && ourDeck()) { ourDeck().setRange(draft.span, context.loop); context.range = {...draft.span}; }
    message = text || (draft.span ? `Time range ${clock(draft.span.start)}–${clock(draft.span.end)} selected across lanes.` : 'The range is shorter than 20 ms: nothing selected.');
    draw();
    selected();
  }
  function url(blob) {
    const next = URL.createObjectURL(blob);
    urls.push(next);
    while (urls.length > 4) URL.revokeObjectURL(urls.shift());
    return next;
  }
  const wav = (samples, sampleRate) => url(encodeWav(describeTake({sampleRate, samples})));
  function pause() { if (transport.active()) transport.toggle(); }
  const laneById = laneId => lanes.find(lane => lane.id === laneId) || null;
  const laneName = laneId => laneById(laneId)?.name || (laneId === 'sequence' ? 'Edited sequence' : 'Original');
  // Loads a lane, paused or playing, at elapsed seconds `at`.
  function listen(laneId, {at = null, autoplay = true, range = null} = {}) {
    if (!source) return false;
    performance.mark('mia-edit-audition-start');
    let media, offset = 0, loop = false, mode = 'lane';
    try {
      if (range) {
        [offset] = range;
        const samples = edit.assemble(source.samples, sequence(), fadeFrames(), range[0], range[1]);
        media = {url: wav(samples, rate()), frames: samples.length, rate: rate(), label: `loop ${clock(range[0] / rate())}–${clock(range[1] / rate())}`};
        loop = true; mode = 'loop';
      } else if (laneId === 'sequence') {
        const samples = assembled();
        media = {url: wav(samples, rate()), frames: samples.length, rate: rate(), label: 'edited sequence'};
      } else if (laneId === 'source') {
        media = {url: source.url || wav(source.samples, rate()), frames: source.samples.length, rate: rate(), label: 'original'};
      } else {
        const lane = laneById(laneId);
        media = lane?.media?.();
        if (!media) { say(lane?.unavailable || 'This lane has nothing to play yet.'); return false; }
        // A lane that starts later on the ruler (a range result, notes of a region) plays at its position.
        offset = Math.round((media.offset || 0) * rate());
      }
    } catch (error) { say(error.message); return false; }
    if (media.frames < 2) { say('There is nothing to hear in this selection.'); return false; }
    const total = media.frames / media.rate;
    const start = at == null ? 0 : Math.max(0, Math.min(at - offset / rate(), total - 1e-3));
    transport.load(`${source.label} · ${media.label}`, media.url, null,
      {kind: 'Sample Lab', identity: mode === 'loop' ? 'loop' : laneId === 'source' ? 'original' : laneId === 'sequence' ? 'edited' : laneName(laneId),
        lab: id, editor: id, sourceKey: source.key, lane: laneId, mode, key: range ? editKey() : laneKey(laneId), offset, frames: media.frames, rate: media.rate},
      false, {autoplay, at: start, loop});
    performance.mark('mia-edit-audition-loaded');
    paintPlayhead();
    return true;
  }
  // Plays or pauses a lane; switching lanes keeps the elapsed position, so two lanes compare at the same moment.
  function toggle(laneId = draft.lane) {
    if (draft.monitor.mode === 'mix' && laneId === draft.lane) return toggleMix();
    const context = audible();
    if (context?.lane === laneId && context.mode === 'lane') { transport.toggle(); paintPlayhead(); return; }
    const head = playheadSeconds(), end = laneSeconds(laneId);
    listen(laneId, {at: head >= end - 1e-3 ? 0 : head});
  }
  function toggleMix() {
    const context = audible();
    if (context?.mode === 'mix' && !context.range) { transport.toggle(); paintPlayhead(); return; }
    const head = playheadSeconds(), end = (extent() - 1) / rate();
    listenDeck({at: head >= end - 1e-3 ? 0 : head});
  }
  // Switches between the selected lane and the lane it came from at the same position. In All lanes the two are
  // soloed in turn on the running deck, so the comparison never restarts playback.
  function compare() {
    if (draft.monitor.mode === 'mix') {
      const laneId = draft.lane, parent = laneId === 'sequence' ? 'source' : laneById(laneId)?.parent;
      if (!parent) { say('Select an edited or transformed lane to compare it with its source.'); return; }
      const controls = draft.monitor.controls, onLane = controls[laneId]?.solo && !controls[parent]?.solo;
      const target = onLane ? parent : laneId, other = onLane ? laneId : parent;
      draft.monitor.controls = {...Object.fromEntries(Object.entries(controls).map(([key, value]) => [key, {...value, solo: false}])),
        [target]: {...controls[target], solo: true, mute: false}, [other]: {...controls[other], solo: false}};
      if (!ourDeck()) listenDeck({at: playheadSeconds()});
      else ourDeck().controls(draft.monitor.controls);
      updateHeads();
      const at = playheadSeconds(), length = laneSeconds(target);
      say(`Comparing at ${clock(at)} by solo: now ${laneName(target)}${at > length ? ` (it ends at ${clock(length)}: silence here)` : ''}.`);
      selected();
      return;
    }
    const laneId = draft.lane, parent = laneId === 'sequence' ? 'source' : laneById(laneId)?.parent;
    if (!parent) { say('Select an edited or transformed lane to compare it with its source.'); return; }
    const context = audible(), target = context?.lane === laneId ? parent : laneId;
    listen(target, {at: playheadSeconds(), autoplay: context ? transport.active() : true});
    say(`Comparing at the same position: now ${target === laneId ? laneName(laneId) : laneName(parent)}.`);
  }
  // Whether a lane's audio lies (partly) inside a time range on the ruler.
  const overlaps = (row, span) => Boolean(row.audio) && row.audio.offset < span.end
    && (row.audio.offset || 0) + row.audio.channels[0].length / row.audio.sampleRate > span.start;
  function laneSeconds(laneId) {
    if (laneId === 'source') return source.samples.length / rate();
    if (laneId === 'sequence') return edit.length(sequence()) / rate();
    return laneById(laneId)?.seconds || 0;
  }
  function loopSelection() {
    if (draft.span) { playSpan({loop: true}); return; }
    const selection = draft.selection, item = selectedSlice();
    if (editLane() && (onEditLane(selection) && selection.kind === 'range' || item)) {
      listen(editLane(), {range: selection?.kind === 'range' ? [selection.first, selection.last] : span(item)});
      return;
    }
    if (editLane() && (draft.lane === editLane())) { listen(editLane(), {range: [0, edit.length(sequence())]}); return; }
    const lane = laneById(draft.lane);
    const media = draft.lane === 'source' ? {url: source.url || wav(source.samples, rate()), frames: source.samples.length, rate: rate(), label: 'original'} : lane?.media?.();
    if (!media) { say('This lane has nothing to loop.'); return; }
    transport.load(`${source.label} · ${media.label} · loop`, media.url, null, {kind: 'Sample Lab', identity: 'loop', lab: id, editor: id,
      sourceKey: source.key, lane: draft.lane, mode: 'loop', key: laneKey(draft.lane), offset: 0, frames: media.frames, rate: media.rate}, false, {autoplay: true, loop: true});
  }
  function stop() {
    if (isOurs()) { pause(); transport.jump(audible()?.range?.start ?? 0); }
    draft.cursor = 0;
    paintPlayhead();
  }
  // Elapsed seconds of the playhead: the audible lane's position when one of our lanes plays, otherwise the cursor.
  function playheadSeconds() {
    const context = audible();
    if (context) return Math.max(0, transport.time() + (context.offset || 0) / rate());
    return draft.cursor / rate();
  }
  function seek(frame) {
    const context = audible();
    if (context) {
      if (context.mode === 'loop' && context.lane === editLane()) listen(editLane(), {at: frame / rate(), autoplay: transport.active()});
      else transport.jump(Math.max(0, frame / rate() - (context.offset || 0) / rate()));
    }
    draft.cursor = frame;
    paintPlayhead();
  }

  // ---- View: zoom, scrolling and painting.
  const viewport = () => container.querySelector('[data-edit-scroll]');
  const extent = () => Math.round(Math.max(source.samples.length, edit.length(sequence()), ...lanes.map(lane => Math.round((lane.seconds || 0) * rate()))) + rate());
  const width = () => Math.max(200, viewport()?.clientWidth || 600);
  function fit() { draft.scale = Math.max(MIN_FRAMES_PER_PIXEL, extent() / width()); draft.scroll = 0; }
  function zoom(factor, anchor = null) {
    const old = draft.scale || extent() / width();
    const focus = anchor ?? Math.round(playheadSeconds() * rate());
    const max = Math.max(MIN_FRAMES_PER_PIXEL, extent() / width());
    draft.scale = Math.max(MIN_FRAMES_PER_PIXEL, Math.min(max, old / factor));
    const pixel = focus / old - draft.scroll;
    draft.scroll = Math.max(0, focus / draft.scale - Math.max(0, Math.min(width(), pixel)));
    layout();
  }
  const toFrame = x => Math.round((draft.scroll + x) * draft.scale);
  const toX = value => value / draft.scale - draft.scroll;
  function layout() {
    const scroll = viewport();
    if (!scroll || !draft) return;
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
      marks += `<path d="M${x.toFixed(1)} ${RULER - 6}V${RULER}" class="editor-tick"/><text x="${(x + 3).toFixed(1)}" y="${RULER - 9}" class="editor-label">${t.toFixed(digits)} s</text>`;
    }
    return marks;
  }
  // Waveform of frames [item.start, item.end) of `samples` (rate `from`), placed at timeline frame item.at.
  function wavePath(item, view, top, bottom, {peaks = pyramid, samples = source.samples, from = rate()} = {}) {
    const middle = (top + bottom) / 2, half = (bottom - top) / 2 - 3, factor = from / rate();
    const length = (item.end - item.start) / factor;
    const startX = Math.max(0, Math.floor(toX(item.at))), endX = Math.min(view, Math.ceil(toX(item.at + length)));
    let path = '';
    for (let x = startX; x < endX; x++) {
      const first = Math.max(item.start, item.start + Math.floor((toFrame(x) - item.at) * factor));
      const last = Math.min(item.end, item.start + Math.ceil((toFrame(x + 1) - item.at) * factor));
      if (last <= first) continue;
      const [low, high] = edit.range(peaks, samples, first, last);
      const y1 = middle - half * Math.min(1, high), y2 = Math.max(y1 + 1, middle - half * Math.max(-1, low));
      path += `M${x + .5} ${y1.toFixed(1)}V${y2.toFixed(1)}`;
    }
    return path;
  }
  const rangeRect = (range, top, bottom) => {
    const x1 = toX(range.first), x2 = toX(range.last);
    return `<rect class="editor-range" data-edit-range x="${x1.toFixed(1)}" y="${top}" width="${Math.max(1, x2 - x1).toFixed(1)}" height="${bottom - top}"/>`;
  };
  function slicesMarkup(view, top, bottom) {
    const preview = gesture?.preview;
    let body = '';
    const items = sequence().placements.map(item => preview?.id === item.id ? {...item, ...preview.item} : item);
    for (const item of items) {
      const x1 = toX(item.at), x2 = toX(item.at + item.end - item.start);
      if (x2 < 0 || x1 > view) continue;
      const chosen = draft.selection?.kind === 'slice' && draft.selection.id === item.id;
      const refused = preview?.id === item.id && preview.refused;
      body += `<g class="editor-slice${chosen ? ' selected' : ''}${refused ? ' refused' : ''}" data-edit-slice="${item.id}">
        <rect x="${x1.toFixed(1)}" y="${top}" width="${Math.max(1, x2 - x1).toFixed(1)}" height="${bottom - top}" rx="3"/>
        <path class="editor-wave" d="${wavePath(item, view, top, bottom)}"/>
        ${x2 - x1 > 70 ? `<text class="editor-slice-label" x="${(Math.max(0, x1) + 5).toFixed(1)}" y="${top + 12}">${clock(item.start / rate())}–${clock(item.end / rate())}</text>` : ''}</g>`;
    }
    const range = preview?.range && gesture.target === 'edit' ? preview.range : draft.selection?.kind === 'range' && draft.selection.lane === 'edit' ? draft.selection : null;
    if (range) body += rangeRect(range, top, bottom);
    return body;
  }
  function sourceMarkup(view, top, bottom, lane) {
    let body = '';
    // Which source regions the edited sequence uses: its ancestry, drawn on the original.
    if (edited()) for (const item of sequence().placements) {
      const x1 = toX(item.start), x2 = toX(item.end);
      if (x2 >= 0 && x1 <= view) body += `<rect class="editor-used" x="${x1.toFixed(1)}" y="${top}" width="${Math.max(1, x2 - x1).toFixed(1)}" height="${bottom - top}"><title>Used by the edited sequence</title></rect>`;
    }
    body += `<path class="editor-wave original" d="${wavePath({start: 0, end: source.samples.length, at: 0}, view, top, bottom)}"/>`;
    for (const marker of lane.markers || []) {
      const x = toX(marker.frame * rate() / (lane.markerRate || rate()));
      if (x >= -2 && x <= view + 2) body += `<path class="lab-${marker.kind}" d="M${x.toFixed(1)} ${marker.kind === 'candidate' ? `${top + 2}V${top + 14}` : `${top}V${bottom}`}"><title>${escape(marker.title || '')}</title></path>`;
    }
    const preview = gesture?.preview;
    const range = preview?.range && gesture.target === 'source' ? preview.range : draft.selection?.kind === 'range' && draft.selection.lane === 'source' ? draft.selection : null;
    if (range) body += rangeRect(range, top, bottom);
    return body;
  }
  function audioMarkup(view, top, bottom, lane) {
    if (!lane.samples) return lane.busy ? `<text class="lab-lane-note" x="8" y="${(top + bottom) / 2 + 4}">${escape(lane.busy)}</text>` : '';
    const at = Math.round((lane.offset || 0) * rate());
    return `<path class="editor-wave${lane.stale ? ' stale' : ''}" d="${wavePath({start: 0, end: lane.samples.length, at}, view, top, bottom, {peaks: lane.peaks, samples: lane.samples, from: lane.sampleRate})}"/>`;
  }
  // Proposed notes on a pitch axis, at their actual start and length in the lane's elapsed time.
  function notesMarkup(view, top, bottom, lane) {
    const notes = lane.notes || [], contour = lane.contour || [], regions = lane.regions || [];
    let body = '';
    if (lane.busy) {
      const width = Math.max(0, Math.min(1, lane.progress || 0)) * Math.min(view, 240);
      body += `<rect class="lab-progress-track" x="8" y="${top + 8}" width="${Math.min(view, 240)}" height="4"/><rect class="lab-progress" x="8" y="${top + 8}" width="${width.toFixed(1)}" height="4"/>
        <text class="lab-lane-note" x="8" y="${top + 28}">${escape(lane.busy)}</text>`;
      return body;
    }
    if (lane.empty) return `<text class="lab-lane-note" x="8" y="${(top + bottom) / 2 + 4}">${escape(lane.empty)}</text>`;
    const keys = [...notes.map(n => n.key), ...contour.map(p => p[1]).filter(k => k !== null)];
    if (!keys.length && !regions.length) return '';
    const low = Math.floor(Math.min(...keys, 127)) - 2, high = Math.max(Math.ceil(Math.max(...keys, 0)) + 2, low + 12);
    const offset = lane.offset || 0, x = s => toX((offset + s) * rate());
    const y = k => bottom - 4 - (bottom - top - 8) * (k - low) / (high - low);
    const row = Math.max(3, (bottom - top - 8) / (high - low) - 1);
    for (let k = Math.ceil(low); k <= high; k++) if (k % 12 === 0) body += `<path class="melody-grid" d="M0 ${y(k).toFixed(1)}H${view}"/><text class="melody-label" x="2" y="${(y(k) - 2).toFixed(1)}">C${k / 12 - 1}</text>`;
    for (const r of regions) {
      const x1 = x(r.start), x2 = x(r.end);
      if (x2 >= 0 && x1 <= view) body += `<rect class="melody-region" data-melody-region="${escape(r.kind)}" x="${x1.toFixed(1)}" y="${top}" width="${Math.max(1.5, x2 - x1).toFixed(1)}" height="${bottom - top}"><title>${escape(r.reason || 'Uncertain')} (${r.start.toFixed(2)}–${r.end.toFixed(2)} s)</title></rect>`;
    }
    let path = '', open = false;
    for (const [t, k] of contour) {
      if (k === null) { open = false; continue; }
      path += `${open ? 'L' : 'M'}${x(t).toFixed(1)} ${y(k).toFixed(1)}`;
      open = true;
    }
    if (path) body += `<path class="melody-contour" d="${path}"><title>Measured pitch</title></path>`;
    for (const n of notes) {
      const x1 = x(n.onset), x2 = x(n.offset);
      if (x2 < 0 || x1 > view) continue;
      const excluded = lane.include && !lane.include.has(n.index);
      body += `<rect class="${lane.kind === 'evidence' ? 'acoustic-note' : 'melody-note'}${excluded ? ' excluded' : ''}${n.flags?.length ? ' flagged' : ''}" ${lane.kind === 'melody' ? `data-melody-note="${n.index}"` : ''}
        x="${x1.toFixed(1)}" y="${(y(n.key) - row / 2).toFixed(1)}" width="${Math.max(2, x2 - x1).toFixed(1)}" height="${row.toFixed(1)}">
        <title>${escape(n.name || '')} · ${n.onset.toFixed(2)}–${n.offset.toFixed(2)} s${n.flags?.length ? ' · ' + escape(n.flags.join(', ')) : ''}${excluded ? ' · excluded' : ''}${lane.kind === 'evidence' ? ' (estimated)' : ''}</title></rect>`;
    }
    for (const onset of lane.onsets || []) {
      const at = x(onset);
      if (at >= 0 && at <= view) body += `<path class="acoustic-onset" d="M${at.toFixed(1)} ${bottom - 10}V${bottom}"/>`;
    }
    return body;
  }
  function rows() {
    let y = RULER;
    return lanes.map(lane => { const height = HEIGHTS[lane.kind] || 80, row = {lane, top: y, bottom: y + height}; y += height; return row; });
  }
  function paint() {
    const svg = container.querySelector('[data-edit-svg]');
    if (!svg || !source) return;
    const view = width();
    layoutRows = rows();
    const height = (layoutRows.at(-1)?.bottom || RULER) + 2;
    svg.setAttribute('viewBox', `0 0 ${view} ${height}`);
    svg.setAttribute('width', view);
    svg.setAttribute('height', height);
    // The view's mapping, for assistive tools and checks: frame = (scroll + x) × scale.
    svg.dataset.scale = draft.scale;
    svg.dataset.scroll = draft.scroll;
    svg.dataset.rate = rate();
    let body = `<rect class="editor-ruler" x="0" y="0" width="${view}" height="${RULER}" data-edit-ruler/>${rulerMarks(view)}`;
    for (const {lane, top, bottom} of layoutRows) {
      const chosen = lane.id === draft.lane;
      body += `<g class="lab-lane-body ${lane.family || 'f-audio'}${chosen ? ' selected' : ''}${lane.stale ? ' stale' : ''}" data-lane="${escape(lane.id)}" data-top="${top}" data-bottom="${bottom}">
        <rect class="editor-lane" x="0" y="${top}" width="${view}" height="${bottom - top}"/>`;
      if (lane.id === editLane()) body += slicesMarkup(view, top + 4, bottom - 4);
      else if (lane.id === 'source') body += sourceMarkup(view, top + 4, bottom - 4, lane);
      else if (lane.kind === 'melody' || lane.kind === 'evidence') body += notesMarkup(view, top + 4, bottom - 4, lane);
      else if (lane.id === 'sequence') body += slicesMarkup(view, top + 4, bottom - 4);
      else body += audioMarkup(view, top + 4, bottom - 4, lane);
      body += `<path class="lab-lane-rule" d="M0 ${bottom - .5}H${view}"/></g>`;
    }
    const span = gesture?.type === 'span' && gesture.preview ? gesture.preview : draft.span;
    if (span) {
      const x1 = toX(span.start * rate()), x2 = toX(span.end * rate());
      if (x2 >= 0 && x1 <= view) body += `<rect class="lab-span" data-lab-span x="${x1.toFixed(1)}" y="0" width="${Math.max(1, x2 - x1).toFixed(1)}" height="${height}"><title>Time range ${clock(span.start)}–${clock(span.end)} across lanes</title></rect>
        <path class="lab-span-edge" d="M${x1.toFixed(1)} 0V${height}M${x2.toFixed(1)} 0V${height}"/>`;
    }
    body += `<path class="lab-source-position" data-source-position d="M0 0V0" style="display:none"><title>Source position of the audible edited sequence</title></path>`;
    body += `<g data-edit-playhead class="editor-playhead"><path d="M0 0V${height}"/><path class="editor-playhead-handle" d="M-6 0H6L0 9Z"/></g>`;
    if (body !== painted) { svg.innerHTML = body; painted = body; }
    paintPlayhead();
  }
  function paintPlayhead() {
    if (!source || !container.isConnected) return;
    const head = container.querySelector('[data-edit-playhead]');
    const context = audible(), playing = Boolean(context) && transport.active();
    const seconds = playheadSeconds(), position = seconds * rate();
    if (head) {
      const x = toX(position);
      head.setAttribute('transform', `translate(${x.toFixed(1)} 0)`);
      head.style.display = x >= -1 && x <= width() + 1 ? '' : 'none';
    }
    // While the edited sequence plays, the original marks the source frame that is audible: the ancestry of sound.
    const marker = container.querySelector('[data-source-position]'), row = layoutRows.find(item => item.lane.id === 'source');
    if (marker && row) {
      const frame = context?.lane === 'sequence' && context.mode === 'lane' ? edit.sourceFrame(sequence(), Math.round(position)) : null;
      if (frame == null) marker.style.display = 'none';
      else { marker.style.display = ''; marker.setAttribute('d', `M${toX(frame).toFixed(1)} ${row.top}V${row.bottom}`); }
    }
    const total = deckMode(context) ? (context.only ? laneSeconds(context.only) : extent() / rate() - 1) : draft.monitor.mode === 'mix' ? extent() / rate() - 1 : laneSeconds(context?.lane || draft.lane);
    const time = container.querySelector('[data-edit-time]');
    const text = `${clock(seconds)} / ${clock(total)}`;
    if (time && time.textContent !== text) time.textContent = text;
    const badge = container.querySelector('[data-edit-audible]');
    const heard = () => context.mode === 'mix' ? `All lanes · ${monitorRows().filter(row => row.audible).length} audible` : laneName(context.only || context.lane);
    const label = !isOurs() ? 'Not loaded' : !context ? 'Earlier version loaded' :
      `${playing ? 'Playing' : 'Paused'} · ${context.mode === 'loop' ? 'loop' : context.mode === 'variation' ? 'variation' : heard()}${context.range ? ` · ${context.loop ? 'loop' : 'once'} ${clock(context.range.start)}–${clock(context.range.end)}` : ''}`;
    if (badge && badge.textContent !== label) badge.textContent = label;
    const play = container.querySelector('[data-edit=play]');
    if (play) {
      const mix = draft.monitor.mode === 'mix';
      const pausing = playing && (mix ? context.mode === 'mix' && !context.range : context.lane === draft.lane && context.mode === 'lane');
      const next = pausing ? 'Pause' : 'Play';
      const title = `${pausing ? 'Pause' : 'Play'} ${mix ? 'all audible lanes' : laneName(draft.lane)} from the playhead`;
      if (play.dataset.label !== next) { play.dataset.label = next; play.innerHTML = `${icon(pausing ? 'pause' : 'play')}<span>${escape(next)}</span>`; }
      if (play.title !== title) play.title = title;
    }
    for (const button of container.querySelectorAll('[data-lab-listen]')) {
      const on = playing && context.lane === button.dataset.labListen && (context.mode === 'lane' || context.mode === 'span');
      if (button.dataset.on !== String(on)) {
        button.dataset.on = String(on);
        button.innerHTML = icon(on ? 'pause' : 'play');
        button.setAttribute('aria-pressed', String(on));
      }
    }
    const running = ourDeck();
    if (running && performance.now() - meterAt > 60) {
      meterAt = performance.now();
      const levels = new Map(playing ? running.meters().tracks : []);
      for (const meter of container.querySelectorAll('[data-lab-meter]')) {
        const value = levels.get(meter.dataset.labMeter) || 0;
        if (Math.abs(meter.value - value) > .002) meter.value = value;
      }
    }
    // Follow: page-turn when the audible playhead leaves the visible part.
    if (draft.follow && playing && !gesture) {
      const x = toX(position), view = width();
      if (x < 0 || x > view * .92) { draft.scroll = Math.max(0, position / draft.scale - view * .08); layout(); }
    }
  }
  let frameRequest = 0, meterAt = 0;
  function animate() {
    cancelAnimationFrame(frameRequest);
    if (!container.isConnected || !source) return;
    paintPlayhead();
    frameRequest = requestAnimationFrame(animate);
  }

  // ---- Drawing the toolbar, the lane headers and the view.
  function say(text) {
    message = text;
    const box = container.querySelector('[data-edit-message]');
    if (box) box.textContent = text;
  }
  // Mute, solo and what the lane does in combined playback, in its header.
  function monitorMarkup(row) {
    if (row.silentLane) return `<span class="lab-monitor" data-lab-state="${escape(row.id)}"><small class="lab-audible none" title="${escape(row.reason)}">Not audio</small></span>`;
    const text = {audible: 'In mix', muted: 'Muted', silenced: 'Silenced by solo', unavailable: 'Not in mix'}[row.state];
    return `<span class="lab-monitor" data-lab-state="${escape(row.id)}">
      <button type="button" class="lab-toggle" data-lab-mute="${escape(row.id)}" aria-pressed="${row.mute}" title="Mute ${escape(row.name)} in All lanes" aria-label="Mute ${escape(row.name)}">M</button>
      <button type="button" class="lab-toggle" data-lab-solo="${escape(row.id)}" aria-pressed="${row.solo}" title="Solo ${escape(row.name)} in All lanes (several solos are all heard)" aria-label="Solo ${escape(row.name)}">S</button>
      <small class="lab-audible ${row.state}" title="${escape(row.state === 'audible' ? `Heard in All lanes${row.db ? `, monitor gain ${row.db > 0 ? '+' : ''}${row.db} dB` : ''}` : row.reason)}">${text}${row.db && row.state === 'audible' ? ` ${row.db > 0 ? '+' : ''}${row.db} dB` : ''}</small>
      <meter class="lab-meter" data-lab-meter="${escape(row.id)}" min="0" max="1" value="0" aria-label="${escape(row.name)} level"></meter></span>`;
  }
  function header(lane, height, row) {
    const chosen = lane.id === draft.lane;
    return `<div class="lab-head ${lane.family || 'f-audio'}${chosen ? ' selected' : ''}${lane.stale ? ' stale' : ''}${row && !row.silentLane && !row.audible ? ' inaudible' : ''}" style="height:${height}px" data-lane-head="${escape(lane.id)}">
      <button type="button" class="track-head" data-lab-lane="${escape(lane.id)}" aria-pressed="${chosen}" title="${escape(lane.title || lane.name)}">
        <span class="stripe"></span>${icon(lane.glyph || 'audio')}<span class="name"><strong>${escape(lane.name)}</strong><small>${escape(lane.relation || '')}</small>
        ${lane.badge ? `<small class="lab-badge ${escape(lane.badgeTone || '')}">${escape(lane.badge)}</small>` : ''}</span></button>
      ${lane.listenable === false ? '' : `<button type="button" class="lab-listen" data-lab-listen="${escape(lane.id)}" aria-pressed="false" aria-label="Listen to ${escape(lane.name)} alone" title="Listen to ${escape(lane.name)} alone from the playhead (switching lanes keeps the position)">${icon('play')}</button>`}
      ${row ? monitorMarkup(row) : ''}</div>`;
  }
  function draw() {
    if (!source) { container.hidden = true; container.innerHTML = ''; painted = ''; cancelAnimationFrame(frameRequest); return; }
    container.hidden = false;
    const current = sequence(), item = selectedSlice(), selection = draft.selection, editing = editLane();
    const total = edit.length(current), gaps = total - current.placements.reduce((sum, p) => sum + p.end - p.start, 0);
    const canEdit = Boolean(editing), onLane = onEditLane(selection) || Boolean(item);
    const tool = (action, label, iconName, hint, disabled = false) =>
      `<button type="button" data-edit="${action}"${LAB_SHORTCUTS[action] ? ` data-shortcut="${LAB_SHORTCUTS[action]}"` : ''} title="${escape(hint)}" aria-label="${escape(label || hint)}" ${disabled ? 'disabled' : ''}>${iconName ? icon(iconName) : ''}<span>${label}</span></button>`;
    // Redrawing must not take keyboard focus away from the timeline or the control that was used.
    const active = container.contains(document.activeElement) ? document.activeElement : null;
    const refocus = !active ? null : active.dataset?.edit ? `[data-edit="${active.dataset.edit}"]` : active.dataset?.labLane ? `[data-lab-lane="${active.dataset.labLane}"]`
      : active.dataset?.labListen ? `[data-lab-listen="${active.dataset.labListen}"]` : '[data-edit-scroll]';
    const heights = rows(), monitorState = new Map(monitorRows().map(row => [row.id, row]));
    const mix = draft.monitor.mode === 'mix', span = draft.span;
    const anyControl = Object.values(draft.monitor.controls).some(value => value.mute || value.solo);
    container.innerHTML = `<div class="tools lab-toolbar" role="toolbar" aria-label="Playback and editing">
        <span class="lab-group" role="group" aria-label="Playback">
          <span class="editor-mode lab-monitor-mode" role="radiogroup" aria-label="Monitor">
            <label title="Play the selected lane alone (switching lanes keeps the position)"><input type="radio" name="lab-monitor" value="lane" ${mix ? '' : 'checked'}> Selected lane</label>
            <label title="Play every audible lane together on one clock; mute and solo in the lane headers (A)"><input type="radio" name="lab-monitor" value="mix" ${mix ? 'checked' : ''}> All lanes</label></span>
          <button type="button" data-edit="play" data-shortcut="lab.play" class="primary" title="Play or pause from the playhead"></button>
          ${tool('stop', '', 'stop', 'Stop and return to the start')}
          ${tool('original', 'Original', '', 'Play the original alone from the playhead')}
          ${tool('compare', 'Compare', 'compare', mix ? 'Solo the selected lane and the lane it came from in turn, at the same position (C)' : 'Switch between the selected lane and the lane it came from at the same position (C)', draft.lane === 'source')}
          ${tool('play-span', '', 'play-range', `Play the time range once (P): ${mix ? 'every audible lane' : 'the selected lane'}`, !span)}
          ${tool('loop', '', 'loop', 'Loop the time range, the selected range or slice, or the selected lane')}
          ${anyControl ? tool('clear-monitor', 'Clear solo/mute', '', 'Clear every solo and mute so all available lanes are heard') : ''}
          <output data-edit-time class="editor-time"></output><span class="badge" data-edit-audible></span>
          <label class="choice" title="Keep the playhead in view while playing"><input type="checkbox" data-edit-follow ${draft.follow ? 'checked' : ''}> Follow</label></span>
        <span class="toolbar-divider"></span>
        <span class="lab-group" role="group" aria-label="Edit the sequence">
          <span class="editor-mode" role="radiogroup" aria-label="Pointer tool">
            <label title="Drag a slice to move it, drag its edge to trim (V)"><input type="radio" name="edit-tool" value="move" ${draft.tool === 'move' ? 'checked' : ''} ${canEdit ? '' : 'disabled'}> Move</label>
            <label title="Drag to select a range; Shift-drag selects with either tool (R)"><input type="radio" name="edit-tool" value="range" ${draft.tool === 'range' ? 'checked' : ''} ${canEdit ? '' : 'disabled'}> Range</label></span>
          ${tool('split', '', 'split', 'Split the slice at the playhead', !canEdit)}
          ${tool('remove', '', 'delete', 'Remove the selected slice or range, leaving silence (Delete)', !canEdit || !onLane)}
          ${tool('remove-close', 'Close up', '', 'Remove the selection and move later audio earlier (Shift+Delete)', !canEdit || !onLane)}
          ${tool('duplicate', '', 'duplicate', 'Copy the selected slice to the end of the sequence', !canEdit || !item)}
          ${tool('close-gaps', 'Close gaps', '', 'Move every slice against the previous one', !canEdit || gaps === 0 && current.placements[0]?.at === 0)}
          ${tool('undo', '', 'undo', 'Undo the last edit', !draft.history.canUndo)}
          ${tool('redo', '', 'redo', 'Redo', !draft.history.canRedo)}
          ${tool('restore', 'Restore', '', 'Start again from the unedited source (one undoable edit)', !canEdit || !edited())}</span>
        <span class="toolbar-divider"></span>
        <span class="editor-zoom" role="group" aria-label="Zoom">${tool('zoom-out', '', 'zoom-out', 'Zoom out (−)')}${tool('zoom-in', '', 'zoom-in', 'Zoom in (+)')}${tool('fit', 'Fit', '', 'Show everything (0)')}</span></div>
      ${span ? `<form class="tools lab-span-bar" data-lab-span-form aria-label="Time range">
        <span class="lab-span-scope">Time range</span>
        <label>Start (s) <input name="span-start" type="number" step="0.001" min="0" value="${span.start.toFixed(3)}" required></label>
        <label>End (s) <input name="span-end" type="number" step="0.001" min="0" value="${span.end.toFixed(3)}" required></label>
        <button type="submit">Set</button>
        <small data-lab-span-info>${(span.end - span.start).toFixed(3)} s · ${mix ? `${[...monitorState.values()].filter(row => row.audible && overlaps(row, span)).length} audible lanes in range` : `${escape(laneName(draft.lane))} alone`}</small>
        <button type="button" data-edit="clear-span" title="Clear the time range (Esc)">Clear</button></form>` : ''}
      <div class="lab-timeline-grid">
        <div class="lab-heads" role="group" aria-label="Lanes"><div class="lab-ruler-head" style="height:${RULER}px">Time</div>${heights.map(({lane, top, bottom}) => header(lane, bottom - top, monitorState.get(lane.id))).join('')}</div>
        <div class="editor-view lab-view" data-edit-scroll tabindex="0" role="application"
          aria-label="Lanes on one time ruler. Click to place the playhead, drag the ruler to scrub, Shift-drag the ruler to select a time range across lanes, drag a slice of the edited lane to move it, drag its edge to trim, drag empty space to select a range. Up and Down select another lane.">
          <div data-edit-spacer class="editor-spacer"><svg data-edit-svg class="editor-svg" role="presentation"></svg></div></div></div>
      <p class="muted lab-summary" data-edit-summary>${current.placements.length} ${current.placements.length === 1 ? 'slice' : 'slices'} · ${clock(total / rate())} edited${gaps > 0 ? ` · ${(gaps / rate()).toFixed(3)} s of silence in gaps` : ''} · edge fades ${draft.fadeMs} ms${edit.unchanged(current) ? ' · unedited' : ''}${selection?.kind === 'range' ? ` · range ${clock(selection.first / rate())}–${clock(selection.last / rate())} selected on the ${selection.lane === 'source' ? 'original' : 'edited lane'}` : ''}${span ? ` · selection: time range ${clock(span.start)}–${clock(span.end)} across lanes (displayed positions, not necessarily the same source events)` : item ? ' · selection: one slice' : selection?.kind === 'range' ? '' : ` · selection: the whole ${escape(laneName(draft.lane))} lane`}${canEdit ? '' : ' · this source opens for listening and transformation only'}</p>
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
  const rowAt = y => layoutRows.find(row => y >= row.top && y < row.bottom) || null;
  function hit(x, y, shift = false) {
    if (y < RULER) {
      const span = draft.span;
      if (span) {
        if (Math.abs(x - toX(span.start * rate())) <= EDGE) return {type: 'span', edge: 'start'};
        if (Math.abs(x - toX(span.end * rate())) <= EDGE) return {type: 'span', edge: 'end'};
      }
      return shift || draft.tool === 'range' ? {type: 'span'} : {type: 'ruler'};
    }
    const row = rowAt(y);
    if (!row) return {type: 'none'};
    const lane = row.lane.id;
    if (lane === editLane()) {
      if (draft.tool === 'range' || shift) return {type: 'range', lane, target: 'edit'};
      for (const item of [...sequence().placements].reverse()) {
        const x1 = toX(item.at), x2 = toX(item.at + item.end - item.start);
        if (x >= x1 - EDGE && x <= x2 + EDGE) {
          if (Math.abs(x - x1) <= EDGE && x2 - x1 > EDGE * 3) return {type: 'trim-start', item, lane, target: 'edit'};
          if (Math.abs(x - x2) <= EDGE && x2 - x1 > EDGE * 3) return {type: 'trim-end', item, lane, target: 'edit'};
          if (x >= x1 && x <= x2) return {type: 'move', item, lane, target: 'edit'};
        }
      }
      return {type: 'range', lane, target: 'edit'};
    }
    if (lane === 'source') return {type: 'range', lane, target: 'source', readOnly: true};
    return {type: 'lane', lane};
  }
  function cancelGesture() {
    const current = gesture;
    gesture = null;
    if (current?.scrubbing) transport.endScrub(false);
    if (source) paint();
  }
  function chooseLane(laneId, quiet = false) {
    if (!laneId || draft.lane === laneId) return;
    draft.lane = laneId;
    if (!quiet) { draw(); selected(); }
  }
  container.addEventListener('pointerdown', event => {
    const svg = event.target.closest('[data-edit-svg]');
    if (!svg || !source || event.button !== 0) return;
    event.preventDefault();
    viewport()?.focus({preventScroll: true});
    const box = svg.getBoundingClientRect(), x = event.clientX - box.left, y = event.clientY - box.top;
    const found = hit(x, y, event.shiftKey);
    if (found.type === 'none') return;
    const note = event.target.closest('[data-melody-note]');
    gesture = {...found, pointer: event.pointerId, x0: x, frame0: toFrame(x), moved: false, preview: null, note: note ? Number(note.dataset.melodyNote) : null};
    if (found.lane) chooseLane(found.lane, true);
    if (found.type === 'move') draft.selection = {lane: 'edit', kind: 'slice', id: found.item.id};
    svg.setPointerCapture(event.pointerId);
    paint();
    updateHeads();
  });
  function updateHeads() {
    const states = new Map(monitorRows().map(row => [row.id, row]));
    for (const head of container.querySelectorAll('[data-lane-head]')) {
      const chosen = head.dataset.laneHead === draft.lane, row = states.get(head.dataset.laneHead);
      head.classList.toggle('selected', chosen);
      head.querySelector('[data-lab-lane]')?.setAttribute('aria-pressed', String(chosen));
      const slot = head.querySelector('[data-lab-state]');
      if (row && slot) {
        head.classList.toggle('inaudible', !row.silentLane && !row.audible);
        const focused = slot.contains(document.activeElement) ? document.activeElement.dataset.labMute !== undefined ? 'mute' : 'solo' : null;
        slot.outerHTML = monitorMarkup(row);
        if (focused) head.querySelector(`[data-lab-${focused}]`)?.focus({preventScroll: true});
      }
    }
    const clearButton = container.querySelector('[data-edit=clear-monitor]'), any = Object.values(draft.monitor.controls).some(value => value.mute || value.solo);
    if (Boolean(clearButton) !== any) draw();
  }
  container.addEventListener('pointermove', event => {
    if (gesture?.pointer !== event.pointerId) {
      const svg = event.target.closest?.('[data-edit-svg]');
      if (svg && source && !gesture) {
        const box = svg.getBoundingClientRect(), found = hit(event.clientX - box.left, event.clientY - box.top, event.shiftKey);
        svg.style.cursor = found.type.startsWith('trim') || found.edge ? 'ew-resize' : found.type === 'move' ? 'grab' : found.type === 'ruler' ? 'col-resize' : found.type === 'span' ? 'text'
          : found.type === 'range' ? 'text' : event.target.closest('[data-melody-note]') ? 'pointer' : 'default';
      }
      return;
    }
    const x = pointerX(event), dx = x - gesture.x0;
    if (!gesture.moved && Math.abs(dx) < MOVE) return;
    gesture.moved = true;
    const target = Math.max(0, toFrame(x)), reach = SNAP * draft.scale, delta = target - gesture.frame0;
    if (gesture.type === 'ruler') return scrub(target);
    if (gesture.type === 'span') {
      const seconds = target / rate(), span = draft.span;
      if (gesture.edge === 'start') gesture.preview = {start: Math.min(seconds, span.end), end: Math.max(seconds, span.end)};
      else if (gesture.edge === 'end') gesture.preview = {start: Math.min(span.start, seconds), end: Math.max(span.start, seconds)};
      else gesture.preview = {start: Math.min(gesture.frame0, target) / rate(), end: Math.max(gesture.frame0, target) / rate()};
      paint();
      return;
    }
    if (gesture.type === 'lane') return;
    if (gesture.type === 'range') {
      const limit = gesture.readOnly ? source.samples.length : Infinity;
      const a = gesture.readOnly ? Math.min(limit, gesture.frame0) : edit.snap(sequence(), gesture.frame0, reach);
      const b = gesture.readOnly ? Math.min(limit, target) : edit.snap(sequence(), target, reach);
      gesture.preview = {range: {first: Math.min(a, b), last: Math.max(a, b)}};
    } else {
      const item = gesture.item;
      let changes;
      if (gesture.type === 'move') {
        changes = {at: edit.snap(sequence(), Math.max(0, item.at + delta), reach, {exclude: item.id, extra: []})};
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
      const context = audible();
      if (!context || context.mode === 'loop') {
        if (draft.monitor.mode === 'mix') listenDeck({at: seconds, autoplay: false});
        else listen(context?.lane || draft.lane, {at: seconds, autoplay: false});
      }
      gesture.scrubbing = transport.beginScrub();
    }
    const context = audible();
    if (gesture.scrubbing) transport.scrubTo(Math.max(0, seconds - (context?.offset || 0) / rate()));
    draft.cursor = target;
    paintPlayhead();
  }
  container.addEventListener('pointerup', event => {
    if (gesture?.pointer !== event.pointerId) return;
    const current = gesture;
    gesture = null;
    const x = pointerX(event), target = Math.max(0, toFrame(x));
    let changedSelection = true;
    if (current.scrubbing) { transport.endScrub(true); draft.cursor = target; changedSelection = false; }
    else if (current.type === 'span') {
      if (current.moved && current.preview) { setSpan(current.preview.start, current.preview.end); return; }
      seek(Math.min(target, extent()));
      changedSelection = false;
    }
    else if (!current.moved) {
      if (current.note !== null && current.lane) { onNote(current.lane, current.note); draw(); return; }
      if (current.type === 'range' && !current.readOnly) {
        const under = edit.at(sequence(), target);
        draft.selection = under ? {lane: 'edit', kind: 'slice', id: under.id} : null;
      } else if (current.type === 'range') draft.selection = draft.selection?.lane === 'source' ? null : draft.selection;
      seek(Math.min(target, extent()));
      if (current.type.startsWith('trim')) draft.selection = {lane: 'edit', kind: 'slice', id: current.item.id};
    } else if (current.type === 'range' && current.preview) {
      const {first, last} = current.preview.range;
      draft.selection = last > first ? {lane: current.target, kind: 'range', first, last} : null;
      message = last > first ? (current.readOnly ? 'Source range selected: transform it, transcribe it or use it in Studio.' : 'Range selected. Remove it, loop it, or drag again.') : '';
    } else if (current.preview?.item) {
      const {item} = current;
      const labels = {move: 'Slice moved.', 'trim-start': 'Slice start trimmed.', 'trim-end': 'Slice end trimmed.'};
      if (current.preview.refused) say('Slices cannot overlap or extend past the source: the change was not applied.');
      else commit(sequenceNow => edit.update(sequenceNow, item.id, current.preview.item), labels[current.type]);
      draft.selection = {lane: 'edit', kind: 'slice', id: item.id};
    }
    draw();
    if (changedSelection) selected();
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

  // ---- Buttons and keys.
  const actions = {
    play: () => toggle(draft.lane), original: () => toggle('source'), compare, stop, loop: loopSelection, split,
    remove: () => removeSelection(false), 'remove-close': () => removeSelection(true), duplicate,
    'close-gaps': () => commit(current => edit.closeGaps(current), 'Gaps closed: every slice follows the previous one.'),
    undo, redo,
    restore: () => { if (commit(current => edit.initial(current.frames), 'Restored the original. Undo returns to the edits.')) draft.selection = null; draw(); },
    'zoom-in': () => zoom(2), 'zoom-out': () => zoom(.5), fit: () => { fit(); layout(); },
    'play-span': () => playSpan(), 'clear-span': () => { draft.span = null; draw(); selected(); say('Time range cleared.'); },
    'clear-monitor': clearMonitor,
  };
  container.addEventListener('click', event => {
    if (!source) return;
    const action = event.target.closest('[data-edit]')?.dataset.edit;
    if (action) { actions[action]?.(); return; }
    const mute = event.target.closest('[data-lab-mute]')?.dataset.labMute, solo = event.target.closest('[data-lab-solo]')?.dataset.labSolo;
    if (mute) { const on = !draft.monitor.controls[mute]?.mute; setMonitor(mute, {mute: on}); say(`${laneName(mute)} ${on ? 'muted' : 'unmuted'} in All lanes.`); return; }
    if (solo) { const on = !draft.monitor.controls[solo]?.solo; setMonitor(solo, {solo: on}); say(`${laneName(solo)} ${on ? 'soloed' : 'no longer soloed'} in All lanes.`); return; }
    const listenTo = event.target.closest('[data-lab-listen]')?.dataset.labListen;
    if (listenTo) {
      chooseLane(listenTo, true); updateHeads(); selected();
      // The lane's own play button always plays that lane alone, whatever the monitor mode.
      const context = audible();
      if (context?.lane === listenTo && context.mode === 'lane') { transport.toggle(); paintPlayhead(); return; }
      const head = playheadSeconds(), end = laneSeconds(listenTo);
      listen(listenTo, {at: head >= end - 1e-3 ? 0 : head});
      return;
    }
    const laneId = event.target.closest('[data-lab-lane]')?.dataset.labLane;
    if (laneId) chooseLane(laneId);
  });
  container.addEventListener('change', event => {
    if (!source) return;
    if (event.target.matches('[data-edit-follow]')) draft.follow = event.target.checked;
    if (event.target.name === 'edit-tool') { draft.tool = event.target.value; viewport()?.focus({preventScroll: true}); }
    if (event.target.name === 'lab-monitor') setMode(event.target.value);
  });
  container.addEventListener('submit', event => {
    if (!source || !event.target.matches('[data-lab-span-form]')) return;
    event.preventDefault();
    const values = new FormData(event.target);
    setSpan(values.get('span-start'), values.get('span-end'));
  });
  container.addEventListener('keydown', event => {
    if (!source || event.target.closest('input, select, textarea')) return;
    const command = event.ctrlKey || event.metaKey, key = event.key;
    const run = name => { event.preventDefault(); actions[name](); };
    if (key === 'Escape') {
      if (gesture) { event.preventDefault(); cancelGesture(); return; }
      if (draft.selection || draft.span) { event.preventDefault(); draft.selection = null; draft.span = null; draw(); selected(); }
      return;
    }
    if (matches(event, 'lab.undo')) return run('undo');
    if (matches(event, 'lab.redo')) return run('redo');
    if (matches(event, 'lab.duplicate')) return run('duplicate');
    if (command) return;
    if (!event.target.closest('[data-edit-scroll]')) return;
    if (matches(event, 'lab.play')) return run('play');
    if (matches(event, 'lab.split')) return run('split');
    if (matches(event, 'lab.loop')) return run('loop');
    if (key === 'c' || key === 'C') return run('compare');
    if (key === 'p' || key === 'P') return run('play-span');
    if (key === 'a' || key === 'A') { event.preventDefault(); setMode(draft.monitor.mode === 'mix' ? 'lane' : 'mix'); return; }
    if (key === 'Delete' || key === 'Backspace') return run(event.shiftKey ? 'remove-close' : 'remove');
    if (key === '+' || key === '=') return run('zoom-in');
    if (key === '-') return run('zoom-out');
    if (key === '0') return run('fit');
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      event.preventDefault();
      const index = lanes.findIndex(lane => lane.id === draft.lane), next = lanes[Math.max(0, Math.min(lanes.length - 1, index + (key === 'ArrowUp' ? -1 : 1)))];
      if (next) { chooseLane(next.id, true); updateHeads(); paint(); selected(); say(`${next.name} selected.`); }
      return;
    }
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
      if (!nudge(step)) seek(Math.max(0, Math.round((playheadSeconds() + step) * rate())));
    }
  });
  const resize = new ResizeObserver(() => { if (source && draft) layout(); });
  resize.observe(container);

  return {
    // source: {key, kind: 'take'|'recording', label, name?, samples: mono Float32Array, sampleRate, editable, url?, asset?}.
    setSource,
    // The lanes to show, in order: {id, kind, name, relation, family, glyph, seconds, ...content}. 'source' and
    // 'sequence' are drawn from the source and its draft.
    setLanes(next) {
      // Progress and note inclusion only repaint the lanes; a different set of lanes rebuilds the headers too.
      const signature = lanes => lanes.map(lane => [lane.id, lane.kind, lane.name, lane.relation, lane.badge, lane.stale, lane.listenable].join('|')).join('\n');
      const same = signature(next) === signature(lanes);
      lanes = next;
      if (draft && !lanes.some(lane => lane.id === draft.lane)) draft.lane = lanes.some(lane => lane.id === 'sequence') && edited() ? 'sequence' : 'source';
      if (same && container.querySelector('[data-edit-svg]')) { painted = ''; layout(); updateHeads(); }
      else draw();
      refreshDeck();
    },
    // Repaints lane content (progress, included notes) without rebuilding the controls.
    repaint() { if (source) { painted = ''; paint(); } },
    select(laneId) { chooseLane(laneId); },
    // Selects a range by exact frames: on the original ('source') or on the lane that edits apply to ('edit').
    setRange(target, first, last) {
      first = Math.max(0, Math.round(first)); last = Math.round(last);
      if (target === 'source') last = Math.min(last, source.samples.length);
      draft.selection = last > first ? {lane: target, kind: 'range', first, last} : null;
      draw();
      selected();
    },
    listen,
    // Monitoring (#43): mode, temporary lane controls, the time range and combined or range playback.
    setMode, setMonitor, clearMonitor, setSpan, playSpan, listenDeck, monitorRows: () => source ? monitorRows() : [],
    deckProbe: () => ourDeck()?.probe() || null,
    state,
    say,
    // Exact numeric edits of the selected slice (seconds), and the edge fade (milliseconds).
    updateSlice(values) {
      const item = selectedSlice(), frames = value => Math.round(Number(value) * rate());
      if (item) commit(current => edit.update(current, item.id, {start: frames(values.start), end: frames(values.end), at: frames(values.at)}), 'Slice updated.');
    },
    setFade(value) {
      if (!(value >= 0 && value <= 50)) throw new Error('Edge fades are between 0 and 50 ms.');
      const before = editKey();
      draft.fadeMs = value;
      draft.saved = false;
      afterChange(before, `Edge fades set to ${value} ms.`);
    },
    // Plays page-local audio derived from this source (a quick variation preview) through the transport.
    audition(label, samples, sampleRate) {
      transport.load(`${source.label} · ${label}`, wav(samples, sampleRate), null, {kind: 'Sample Lab', identity: 'variation',
        lab: id, editor: id, sourceKey: source.key, lane: draft.lane, mode: 'variation', key: '', offset: 0, frames: samples.length, rate: sampleRate}, false, {autoplay: true});
    },
    get source() { return source; },
    get audibleLane() { return audible()?.lane || null; },
    markSaved() { if (draft) draft.saved = true; },
    dispose() {
      cancelAnimationFrame(frameRequest);
      resize.disconnect();
      if (isOurs()) pause();
      source = null;
    },
  };
}
