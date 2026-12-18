// SPDX-License-Identifier: GPL-3.0-or-later
// Moving placed material along its Track and growing the Timeline past the song end.
// Pure: the Timeline's visible end, a move's snapped start, a nudge, its position text and the one exact-revision
// edit that commits it. Nothing here requests or writes; the Core validates every edit.
import {songReach, timeMap} from './musical-time.js';

export const EMPTY_BARS = 8;

// The beat the Timeline draws to: the song end, then empty bars after it (at least EMPTY_BARS, and at least a quarter
// of the song), ending on a bar line of the Meter Map. Showing them never changes the song's duration.
export function timelineEnd(project) {
  const map = timeMap(project), end = project.beats;
  const lines = map.barLines(end + 1e-9, end + Math.max(end * .25, 64) + 64).filter(line => line > end + 1e-9);
  const enough = lines.findIndex((line, index) => index + 1 >= EMPTY_BARS && line >= end * 1.25 - 1e-9);
  return lines[enough] ?? lines.at(-1) ?? end + 4 * EMPTY_BARS;
}

export const EDGE_PIXELS = 48;
// How far one drag frame scrolls a view when the pointer is `x` pixels from its edge region [left, right]: faster nearer
// and beyond the edge, at most `fastest` pixels.
export function edgeScroll(x, left, right, fastest=24) {
  const inside = Math.min(EDGE_PIXELS, (right - left) / 4);
  if (x < left + inside) return -Math.ceil(fastest * Math.min(1, (left + inside - x) / inside));
  if (x > right - inside) return Math.ceil(fastest * Math.min(1, (x - right + inside) / inside));
  return 0;
}

const round = beat => Number(beat.toFixed(6));

// A unit in quarter notes, 'bar' for the Meter Map's bar lines, or 0 (Snap off).
export function snapTo(project, beat, unit) {
  if (unit === 'bar') {
    const map = timeMap(project), here = map.barOf(Math.max(0, beat));
    return round(beat - here.start < here.length / 2 ? here.start : here.start + here.length);
  }
  return round(unit ? Math.round(beat / unit) * unit : beat);
}

// Where a moved item starts: the snapped start, kept inside [0, the Timeline's end] for its whole length.
export function movedStart(project, {start, duration}, delta, unit, end = timelineEnd(project)) {
  const latest = Math.max(0, end - duration);
  return Math.min(latest, Math.max(0, snapTo(project, start + delta, unit)));
}

// One grid step earlier or later: a Snap unit, a bar for 'bar', a beat with Snap off.
export function nudgedStart(project, {start, duration}, direction, unit, end = timelineEnd(project)) {
  let next;
  if (unit === 'bar') {
    const map = timeMap(project), here = map.barOf(Math.max(0, start));
    const onLine = Math.abs(start - here.start) < 1e-6;
    next = direction > 0 ? here.start + here.length : onLine ? map.barOf(Math.max(0, here.start - 1e-6)).start : here.start;
  } else {
    const step = Number(unit) || 1;
    next = direction > 0 ? (Math.floor(start / step + 1e-6) + 1) * step : (Math.ceil(start / step - 1e-6) - 1) * step;
  }
  return Math.min(Math.max(0, end - duration), Math.max(0, round(next)));
}

// "bar 3.1" (beat 1 of bar 3), and how the song end changes when the item would pass it.
export function movePlace(project, start, duration) {
  const map = timeMap(project), reach = songReach(project, start + duration);
  const at = `bar ${map.label(start)}`;
  if (!reach.extendBy) return {at, reach, text: at};
  return {at, reach, text: `${at} · song end bar ${map.label(project.beats)} → ${map.label(reach.songEnd)}`};
}

const KINDS = {
  clip: {action: 'clip_move', args: (project, item, start) => ({clip_id: item.id, changes: {start}})},
  audio: {action: 'audio_clip_edit', args: (project, item, start) => ({clip_id: item.id,
    changes: item.anchor === 'time' ? {start_seconds: round(timeMap(project).seconds(start))} : {start}})},
  phrase: {action: 'vocal_phrase_edit', args: (project, item, start, track) => ({track_id: track, phrase_id: item.id, changes: {start}})},
};

// The one edit for moving `item` of `kind` (clip, audio, phrase) to `start` on its own Track: the move alone, or,
// when it passes the song end, a Section appended up to the end of that bar and the move, as one composition_apply
// (one revision, one Undo). Returns null when nothing changes.
export function moveEdit(project, kind, item, start, {duration, track, name}) {
  if (Math.abs(start - item.start) < 1e-9) return null;
  const step = moveStep(project, kind, item, start, track);
  const {extendBy, songEnd} = songReach(project, start + duration);
  if (!extendBy) return {operation: step.action, args: step.args, extendBy: 0, songEnd: project.beats};
  const section = {action: 'section_append', args: {name: (name || 'Extension').slice(0, 100), duration: extendBy}};
  return {operation: 'composition_apply', args: {steps: [section, step]}, extendBy, songEnd};
}

function moveStep(project, kind, item, start, track) {
  const spec = KINDS[kind];
  if (!spec) throw new Error(`Cannot move ${kind}`);
  return {action: spec.action, args: spec.args(project, item, start, track)};
}

// How far a selection moves when its lead item is dragged or nudged by `delta`: the same distance for every member,
// limited so that all of them stay inside [0, the Timeline's end]. Members are {kind, item: {start, duration}, track}.
export function selectionDelta(members, delta, end) {
  const earliest = Math.min(...members.map(({item}) => item.start));
  const latest = Math.max(...members.map(({item}) => item.start + item.duration));
  return round(Math.min(end - latest, Math.max(-earliest, delta)));
}

// The one edit that moves every member by `delta`, keeping their Tracks and the distances between them: a
// composition_apply of the moves, after a Section that makes room when the last member passes the song end (one
// revision, one Undo). Returns null when nothing moves.
export function selectionMoveEdit(project, members, delta, {name} = {}) {
  if (!members.length || Math.abs(delta) < 1e-9) return null;
  const steps = members.map(({kind, item, track}) => moveStep(project, kind, item, round(item.start + delta), track));
  const {extendBy, songEnd} = songReach(project, Math.max(...members.map(({item}) => item.start + item.duration + delta)));
  if (extendBy) steps.unshift({action: 'section_append', args: {name: (name || 'Extension').slice(0, 100), duration: extendBy}});
  return {operation: 'composition_apply', args: {steps}, extendBy, songEnd: extendBy ? songEnd : project.beats};
}
