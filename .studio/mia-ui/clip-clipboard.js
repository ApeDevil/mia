// SPDX-License-Identifier: GPL-3.0-or-later
// Copying, cutting, pasting and duplicating placed material, and choosing between linked reuse and an independent copy.
// Pure: the page's clipboard snapshot and the one exact-revision edit each command sends. Nothing here requests or
// writes; the Core validates every edit and refuses the whole edit when one step fails.
import {songReach, timeMap} from './musical-time.js';
import {keyOf} from './clip-selection.js';

export const MAX_BATCH_STEPS = 64;
export const MAX_ITEMS = MAX_BATCH_STEPS - 1;
export const MAX_LINKED = 128;

const round = beat => Number(beat.toFixed(6));
const AUDIO_PLACEMENT = ['asset', 'sha256', 'source_rate', 'source_start', 'source_end', 'anchor', 'repeats', 'gain_db', 'fade_in', 'fade_out'];
const pick = (value, keys) => Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]]));

function placementOf(kind, item) {
  if (kind === 'clip') return {pattern: item.pattern, pattern_revision: item.pattern_revision, source_start: item.source_start ?? 0, duration: item.duration};
  if (kind === 'audio') return pick(item, AUDIO_PLACEMENT);
  const {id, start, retained_take, ...phrase} = structuredClone(item);
  return phrase;
}

// What Copy keeps: each member's Track, its distance from the earliest member, its length and everything needed to place
// it again after a Cut. Members are {kind: 'clip'|'audio'|'phrase', item: {id, start, duration, ...}, track}. A group
// that two or more copied members belong to is kept as their positions, so the pasted copies form a group of their own.
export function copyOf(project, members, groups = {}) {
  if (!members.length) return null;
  const origin = Math.min(...members.map(({item}) => item.start));
  const end = Math.max(...members.map(({item}) => item.start + item.duration));
  const ordered = [...members].sort((a, b) => a.item.start - b.item.start);
  const items = ordered.map(({kind, item, track}) => ({kind, source: item.id, track, offset: round(item.start - origin),
    duration: item.duration, placement: placementOf(kind, item)}));
  const keys = items.map(item => keyOf(item.kind, item.source));
  const copiedGroups = Object.values(groups || {}).map(group => group.members.map(key => keys.indexOf(key)).filter(index => index >= 0))
    .filter(indices => indices.length > 1);
  return {project: project.id, revision: project.revision, origin: round(origin), span: round(end - origin), items, groups: copiedGroups};
}

const exists = {
  clip: (project, item) => (project.clips || []).some(clip => clip.id === item.source),
  audio: (project, item) => (project.audio_clips || []).some(clip => clip.id === item.source),
  phrase: (project, item) => (project.vocal_tracks || []).some(track => track.id === item.track && track.phrases.some(phrase => phrase.id === item.source)),
};

// One step that places a copy of `item` at `start`: a duplicate of the original while it is in the score (a linked
// Clip keeps its Pattern revision), otherwise a new placement from what Copy kept.
function placeStep(project, item, start) {
  const map = timeMap(project), source = exists[item.kind](project, item);
  if (item.kind === 'clip') {
    if (!(project.tracks || []).some(track => track.id === item.track)) return {refused: 'Its instrument Track is no longer in the song'};
    const {pattern, pattern_revision} = item.placement;
    if (!(project.patterns || []).some(version => version.id === pattern && version.revision === pattern_revision))
      return {refused: 'Its Pattern revision is no longer in the song'};
    return source ? {action: 'clip_duplicate', args: {clip_id: item.source, changes: {start, track: item.track}}, recreated: false}
      : {action: 'clip_place', args: {...item.placement, track: item.track, start}, recreated: true};
  }
  if (item.kind === 'audio') {
    if (!(project.audio_tracks || []).some(track => track.id === item.track)) return {refused: 'Its audio Track is no longer in the song'};
    const at = item.placement.anchor === 'time' ? {start_seconds: round(map.seconds(start))} : {start};
    return source ? {action: 'audio_clip_duplicate', args: {clip_id: item.source, ...at}, recreated: false}
      : {action: 'audio_clip_add', args: {...item.placement, track: item.track, ...at}, recreated: true};
  }
  if (!(project.vocal_tracks || []).some(track => track.id === item.track)) return {refused: 'Its vocal Track is no longer in the song'};
  return source ? {action: 'vocal_phrase_duplicate', args: {track_id: item.track, phrase_id: item.source, start}, recreated: false}
    : {action: 'vocal_phrase_add', args: {track_id: item.track, phrase: {...structuredClone(item.placement), start}}, recreated: true};
}

const single = (steps, extra) => steps.length === 1 ? {operation: steps[0].action, args: steps[0].args, ...extra}
  : {operation: 'composition_apply', args: {steps: steps.map(({action, args}) => ({action, args}))}, ...extra};

// The one edit that pastes `clipboard` with its earliest member at `at`: every copy on its own Track at its own distance,
// after a Section that makes room when the last copy passes the song end (one revision, one Undo). Returns
// {refused} without an edit when the copy cannot land as a whole.
export function pasteEdit(project, clipboard, at, {name} = {}) {
  if (!clipboard?.items.length) return {refused: 'Copy or cut Clips first'};
  if (clipboard.project !== project.id) return {refused: 'The copied Clips belong to another song; paste them there'};
  if (clipboard.items.length > MAX_ITEMS) return {refused: `Paste at most ${MAX_ITEMS} items at once`};
  const start = round(Math.max(0, at));
  const steps = [];
  for (const item of clipboard.items) {
    const step = placeStep(project, item, round(start + item.offset));
    if (step.refused) return {refused: step.refused};
    steps.push(step);
  }
  const {extendBy, songEnd} = songReach(project, start + clipboard.span);
  if (extendBy) steps.unshift({action: 'section_append', args: {name: (name || 'Extension').slice(0, 100), duration: extendBy}});
  return single(steps, {extendBy, songEnd: extendBy ? songEnd : project.beats, at: start, first: extendBy ? 1 : 0,
    kinds: clipboard.items.map(item => item.kind), recreated: steps.filter(step => step.action !== 'section_append').map(step => step.recreated)});
}

// The keys of the copies a paste created, in the clipboard's order.
export function createdKeys(plan, result) {
  const changed = plan.operation === 'composition_apply' ? (result?.changed || []).slice(plan.first) : [result?.changed];
  return plan.kinds.map((kind, index) => changed[index]?.id ? keyOf(kind, changed[index].id) : null);
}

// After a paste re-created material that Cut removed, later pastes duplicate those copies, so every paste gives new
// identities (a vocal phrase's notes and syllables included).
export function afterPaste(clipboard, plan, keys) {
  return {...clipboard, items: clipboard.items.map((item, index) => plan.recreated[index] && keys[index]
    ? {...item, source: keys[index].slice(keys[index].indexOf(':') + 1)} : item)};
}

// The presentation edit that groups the copies of every copied group, or null.
export function pastedGroups(clipboard, keys, newId) {
  const entries = clipboard.groups.map(indices => indices.map(index => keys[index]).filter(Boolean)).filter(members => members.length > 1)
    .map(members => [newId(), {members}]);
  return entries.length ? Object.fromEntries(entries) : null;
}

// The one edit that removes every member (one revision, one Undo), or null.
export function removeEdit(members) {
  if (!members.length) return null;
  if (members.length > MAX_BATCH_STEPS) return {refused: `Remove at most ${MAX_BATCH_STEPS} items at once`};
  const steps = members.map(({kind, item, track}) => kind === 'clip' ? {action: 'clip_remove', args: {clip_id: item.id}}
    : kind === 'audio' ? {action: 'audio_clip_remove', args: {clip_id: item.id}}
    : {action: 'vocal_phrase_remove', args: {track_id: track, phrase_id: item.id}});
  return single(steps, {});
}

// Ctrl+D: a copy that starts where the selection ends.
export function duplicateEdit(project, members, groups, options) {
  const clipboard = copyOf(project, members, groups);
  if (!clipboard) return {refused: 'Select a Clip first'};
  return {...pasteEdit(project, clipboard, clipboard.origin + clipboard.span, options), clipboard};
}

// ---- Linked reuse ----------------------------------------------------------------------------------------------------
// Clips that place the same Pattern are linked: each plays its pinned revision, and an edit of the Pattern writes a new
// revision that no Clip takes until it is applied. Update all applies the newest revision to every linked Clip at once;
// Make independent gives a Clip its own copy of its Pattern, so later edits change that Clip alone.

export const latestRevision = (project, pattern) => Math.max(0, ...(project.patterns || []).filter(item => item.id === pattern).map(item => item.revision));
export const linkedClips = (project, clip) => (project.clips || []).filter(item => item.pattern === clip.pattern && item.id !== clip.id);

export function linkState(project, clip) {
  const others = linkedClips(project, clip), latest = latestRevision(project, clip.pattern);
  const behind = [clip, ...others].filter(item => item.pattern_revision !== latest);
  return {others: others.length, latest, behind: behind.length, total: others.length + 1};
}

export function updateAllEdit(project, clip) {
  const latest = latestRevision(project, clip.pattern);
  const clips = [clip, ...linkedClips(project, clip)].filter(item => item.pattern_revision !== latest);
  if (!clips.length) return null;
  if (clips.length > MAX_LINKED) return {refused: `Update at most ${MAX_LINKED} Clips at once`};
  return {operation: 'clip_update_many', args: {clip_ids: clips.map(item => item.id), pattern_revision: latest}, count: clips.length, revision: latest};
}

// Make independent for the Pattern Clips among `members` (Audio Clips and phrases are already their own material).
export function independentEdit(members) {
  const clips = members.filter(member => member.kind === 'clip');
  if (!clips.length) return null;
  if (clips.length > MAX_BATCH_STEPS) return {refused: `Make at most ${MAX_BATCH_STEPS} Clips independent at once`};
  return {...single(clips.map(({item}) => ({action: 'clip_unique', args: {clip_id: item.id}})), {}), count: clips.length};
}
