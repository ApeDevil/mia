// SPDX-License-Identifier: GPL-3.0-or-later
// Repeating placed material and trimming a Pattern Clip's boundaries.
// Pure: where a drag of a Clip's repeat handle, boundary handle or left trim handle lands, what it reads, and the one
// exact-revision edit that commits it. Nothing here requests or writes; the Core validates every edit.
import {songReach, timeMap} from './musical-time.js';
import {snapTo, timelineEnd} from './clip-movement.js';
import {MAX_BATCH_STEPS} from './clip-clipboard.js';

const EPSILON = 1e-6;
export const SHORTEST = .001;
const round = beat => Number(beat.toFixed(6));

export const patternOf = (project, clip) => (project.patterns || []).find(item => item.id === clip.pattern && item.revision === clip.pattern_revision);

// A Clip boundary may fall anywhere in its Pattern except strictly inside a sounding event: the Core never cuts a
// sustained note. Returns the allowed point at `at`, or the nearest one in `direction` (-1 earlier, +1 later, 0 nearer).
export function allowedCut(pattern, at, direction = 0) {
  let point = at, toward = direction;
  for (let guard = 0; guard <= pattern.events.length; guard += 1) {
    const inside = pattern.events.find(event => event.beat < point - EPSILON && point + EPSILON < event.beat + event.duration);
    if (!inside) return round(point);
    if (!toward) toward = point - inside.beat <= inside.beat + inside.duration - point ? -1 : 1;
    point = toward < 0 ? inside.beat : inside.beat + inside.duration;
  }
  return round(point);
}

// The window a Clip may show: from the Pattern's start (never before beat 0 of the song) to the Pattern's end.
export function trimLimits(project, clip) {
  const pattern = patternOf(project, clip);
  return {pattern, earliest: round(Math.max(0, clip.start - clip.source_start)), latest: round(clip.start - clip.source_start + pattern.duration)};
}

// Where the lower-right boundary handle lands for a pointer at beat `raw`: on the grid, inside the Pattern, after the
// Clip's start, never inside a sounding event and never past `limit` (the Timeline's end).
export function trimmedEnd(project, clip, raw, unit, limit = timelineEnd(project)) {
  const {pattern, latest} = trimLimits(project, clip);
  const offset = clip.start - clip.source_start;
  const ceiling = Math.min(latest, limit);
  const wanted = Math.min(ceiling, Math.max(clip.start + SHORTEST, snapTo(project, raw, unit)));
  let end = offset + allowedCut(pattern, wanted - offset);
  if (end > ceiling + EPSILON) end = offset + allowedCut(pattern, wanted - offset, -1);
  if (end < clip.start + SHORTEST) end = offset + allowedCut(pattern, clip.start + SHORTEST - offset, 1);
  return {start: clip.start, source_start: clip.source_start, duration: round(end - clip.start), adjusted: Math.abs(end - wanted) > EPSILON};
}

// Where the left trim handle lands: the Clip's end stays where it sounds; its start and source start move together.
export function trimmedStart(project, clip, raw, unit) {
  const {pattern, earliest} = trimLimits(project, clip);
  const offset = clip.start - clip.source_start, end = clip.start + clip.duration;
  const wanted = Math.max(earliest, Math.min(end - SHORTEST, snapTo(project, raw, unit)));
  let start = offset + allowedCut(pattern, wanted - offset);
  if (start < earliest - EPSILON) start = offset + allowedCut(pattern, wanted - offset, 1);
  if (start > end - SHORTEST) start = offset + allowedCut(pattern, end - SHORTEST - offset, -1);
  start = round(start);
  return {start, source_start: round(start - offset), duration: round(end - start), adjusted: Math.abs(start - wanted) > EPSILON};
}

// One grid step for the keyboard: a Snap unit, a bar for 'bar', a beat with Snap off.
function stepped(project, beat, direction, unit) {
  if (unit === 'bar') {
    const map = timeMap(project), here = map.barOf(Math.max(0, beat));
    const onLine = Math.abs(beat - here.start) < EPSILON;
    return direction > 0 ? here.start + here.length : onLine ? map.barOf(Math.max(0, here.start - EPSILON)).start : here.start;
  }
  const step = Number(unit) || 1;
  return direction > 0 ? (Math.floor(beat / step + EPSILON) + 1) * step : (Math.ceil(beat / step - EPSILON) - 1) * step;
}

// The boundary one grid step away; in the direction of travel when a sounding event is in the way.
export function steppedBoundary(project, clip, edge, direction, unit) {
  const {pattern} = trimLimits(project, clip);
  const offset = clip.start - clip.source_start;
  const from = edge === 'start' ? clip.start : clip.start + clip.duration;
  const target = offset + allowedCut(pattern, stepped(project, from, direction, unit) - offset, direction);
  return edge === 'start' ? trimmedStart(project, clip, target, 0) : trimmedEnd(project, clip, target, 0);
}

// The full Pattern again, when the Clip shows only part of it and the song allows its start.
export function fullWindow(project, clip) {
  const pattern = patternOf(project, clip);
  const start = clip.start - clip.source_start;
  if (start < -EPSILON || (clip.source_start < EPSILON && Math.abs(clip.duration - pattern.duration) < EPSILON)) return null;
  return {start: round(start), source_start: 0, duration: pattern.duration};
}

// The one edit that gives the Clip `clipWindow`, its new window: the resize alone or, when its end passes the song end, a Section appended
// up to the end of that bar and the resize (one revision, one Undo). Returns null when nothing changes.
export function boundaryEdit(project, clip, clipWindow, {name} = {}) {
  const changes = Object.fromEntries(['start', 'source_start', 'duration'].map(key => [key, clipWindow[key]]).filter(([key, value]) => Math.abs(value - clip[key]) > EPSILON));
  if (!Object.keys(changes).length) return null;
  const step = {action: 'clip_resize', args: {clip_id: clip.id, changes}};
  const {extendBy, songEnd} = songReach(project, clipWindow.start + clipWindow.duration);
  if (!extendBy) return {operation: step.action, args: step.args, extendBy: 0, songEnd: project.beats};
  return {operation: 'composition_apply', args: {steps: [{action: 'section_append', args: {name: (name || 'Extension').slice(0, 100), duration: extendBy}}, step]},
    extendBy, songEnd};
}

// "2 bars" when both ends are bar lines of the Meter Map, otherwise "6 beats"; and the clock time between them.
export function spanText(project, from, to) {
  const map = timeMap(project), lines = map.barLines(from - EPSILON, to + EPSILON);
  const onLine = beat => lines.some(line => Math.abs(line - beat) < EPSILON);
  const bars = lines.filter(line => line > from + EPSILON && line < to + EPSILON).length;
  const length = onLine(from) && onLine(to) ? `${bars} bar${bars === 1 ? '' : 's'}` : `${round(to - from)} beat${Math.abs(to - from - 1) < EPSILON ? '' : 's'}`;
  return `${length} · ${(map.seconds(to) - map.seconds(from)).toFixed(1)} s`;
}

// ---- Repetition --------------------------------------------------------------------------------------------------------
// Members are {kind: 'clip'|'audio'|'phrase', item: {id, start, duration, ...}, track}. A repetition is a copy of every
// member at its own distance from the earliest, one selection length later than the one before: the tempo and the
// spacing stay as authored. A last, shorter repetition keeps the members that fit; a Pattern Clip that reaches past the
// end is placed with a shorter window of the same Pattern revision, so its source material stays whole.

export function selectionSpan(members) {
  const origin = Math.min(...members.map(({item}) => item.start));
  const end = Math.max(...members.map(({item}) => item.start + item.duration));
  return {origin: round(origin), span: round(end - origin), end: round(end)};
}

function copyStep(project, {kind, item, track}, start) {
  if (kind === 'clip') return {action: 'clip_duplicate', args: {clip_id: item.id, changes: {start, track: item.track}}};
  if (kind === 'audio') return {action: 'audio_clip_duplicate', args: {clip_id: item.id, ...(item.anchor === 'time' ? {start_seconds: round(timeMap(project).seconds(start))} : {start})}};
  return {action: 'vocal_phrase_duplicate', args: {track_id: track, phrase_id: item.id, start}};
}

function partialStep(project, member, start, room) {
  if (member.item.duration <= room + EPSILON) return {step: copyStep(project, member, start), length: member.item.duration};
  if (member.kind !== 'clip') return null;
  const clip = member.item, pattern = patternOf(project, clip);
  const length = round(allowedCut(pattern, clip.source_start + room, -1) - clip.source_start);
  if (length < SHORTEST) return null;
  return {step: {action: 'clip_place', args: {pattern: clip.pattern, pattern_revision: clip.pattern_revision, track: clip.track,
    start, source_start: clip.source_start, duration: length}}, length};
}

// Where the upper-right repeat handle lands for a pointer at beat `raw`: on the grid, no earlier than the selection's
// end and no later than `limit` (the Timeline's end).
export function repeatTarget(project, members, raw, unit, limit = timelineEnd(project)) {
  const {end} = selectionSpan(members);
  return round(Math.min(limit, Math.max(end, snapTo(project, raw, unit))));
}

// The one edit that repeats `members` up to beat `until`: whole repetitions, then the members of a shorter last one,
// after a Section that makes room when they pass the song end (one revision, one Undo). Returns null when nothing
// would be placed, or {refused} when the edit would exceed one batch.
export function repeatEdit(project, members, until, {name} = {}) {
  if (!members.length) return null;
  const {origin, span} = selectionSpan(members);
  if (span < SHORTEST) return null;
  const ordered = [...members].sort((a, b) => a.item.start - b.item.start);
  const whole = Math.max(0, Math.floor((until - origin) / span + EPSILON) - 1);
  const room = round(until - origin - (whole + 1) * span);
  const steps = [];
  let reach = origin + span;
  for (let repetition = 1; repetition <= whole; repetition += 1)
    for (const member of ordered) steps.push(copyStep(project, member, round(member.item.start + repetition * span)));
  if (whole) reach = origin + (whole + 1) * span;
  let partial = 0;
  if (room > EPSILON) for (const member of ordered) {
    const offset = member.item.start - origin;
    if (offset >= room - EPSILON) continue;
    const placed = partialStep(project, member, round(member.item.start + (whole + 1) * span), room - offset);
    if (!placed) continue;
    steps.push(placed.step);
    partial += 1;
    reach = Math.max(reach, origin + (whole + 1) * span + offset + placed.length);
  }
  if (!steps.length) return null;
  const {extendBy, songEnd} = songReach(project, reach);
  if (steps.length + (extendBy ? 1 : 0) > MAX_BATCH_STEPS) return {refused: `Repeat at most ${MAX_BATCH_STEPS - 1} copies at once`};
  if (extendBy) steps.unshift({action: 'section_append', args: {name: (name || 'Extension').slice(0, 100), duration: extendBy}});
  const plan = {extendBy, songEnd: extendBy ? songEnd : project.beats, whole, partial, copies: steps.length - (extendBy ? 1 : 0),
    first: extendBy ? 1 : 0, kinds: steps.slice(extendBy ? 1 : 0).map(step => step.action.startsWith('clip_') ? 'clip' : step.action.startsWith('audio_') ? 'audio' : 'phrase'),
    origin, span, reach: round(reach)};
  return steps.length === 1 ? {operation: steps[0].action, args: steps[0].args, ...plan} : {operation: 'composition_apply', args: {steps}, ...plan};
}

// What the ghost says while the handle is dragged: how many times the selection plays, its length and the clock time,
// and how the song end changes.
export function repeatText(project, plan) {
  if (!plan) return 'Repeat: drag past the end';
  if (plan.refused) return plan.refused;
  const map = timeMap(project), times = plan.whole + 1;
  const last = plan.partial ? ` + part of one` : '';
  const grows = plan.extendBy ? ` · song end bar ${map.label(project.beats)} → ${map.label(plan.songEnd)}` : '';
  return `Repeat: ${times} time${times === 1 ? '' : 's'}${last} · ${spanText(project, plan.origin, plan.reach)}${grows}`;
}

// The Clips of `clip`'s run: copies of the same Pattern revision and window on its Track that follow it end to start.
export function repetitionRun(project, clip) {
  const same = item => item.track === clip.track && item.pattern === clip.pattern && item.pattern_revision === clip.pattern_revision
    && Math.abs(item.source_start - clip.source_start) < EPSILON && Math.abs(item.duration - clip.duration) < EPSILON;
  const run = [clip];
  for (;;) {
    const last = run.at(-1), next = (project.clips || []).find(item => item.id !== last.id && same(item) && Math.abs(item.start - (last.start + last.duration)) < EPSILON);
    if (!next || run.includes(next)) return run;
    run.push(next);
  }
}

// One repetition fewer: the last Clip of the run removed, or null when the Clip has no repetition after it.
export function fewerEdit(project, clip) {
  const run = repetitionRun(project, clip);
  if (run.length < 2) return null;
  return {operation: 'clip_remove', args: {clip_id: run.at(-1).id}, removed: run.at(-1), left: run.length - 1};
}
