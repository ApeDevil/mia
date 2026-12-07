// SPDX-License-Identifier: GPL-3.0-or-later
// The Audio Editor's edit model (#33): a non-destructive, single-lane sequence of regions of one immutable source.
//
// Pure functions without DOM, audio graph or storage. Positions are integer frames: `start`/`end` are a half-open
// interval of the source, `at` is the placement's first frame in the edited sequence. Every edit returns a new
// sequence or throws an Error whose message explains the refusal; the input is never changed. Gaps between
// placements are silence; overlaps are refused. The sequence ends with its last placement.
//
// `assemble` mirrors the Core recipe step `sequence` (tools/audio_recipes.py, `arrange`) sample for sample, so the
// page-local preview and a saved derivative agree within the PCM24 working encoding.

export const LIMITS = Object.freeze({placements: 64, seconds: 60, history: 200});
export const DEFAULT_FADE_SECONDS = 0.005;
export const MAX_FADE_FRAMES = 9600;

const ordered = placements => placements.slice().sort((a, b) => a.at - b.at || a.start - b.start);
const size = item => item.end - item.start;
const integer = (value, label) => {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${label} must be a whole, non-negative frame.`);
  return value;
};

// A new sequence that plays the whole source once.
export function initial(frames) {
  integer(frames, 'The source length');
  if (frames < 1) throw new Error('The source is empty.');
  return {frames, next: 2, placements: [{id: 1, start: 0, end: frames, at: 0}]};
}

export const length = sequence => sequence.placements.reduce((most, item) => Math.max(most, item.at + size(item)), 0);
export const byId = (sequence, id) => sequence.placements.find(item => item.id === id) || null;
export const at = (sequence, frame) => ordered(sequence.placements).find(item => frame >= item.at && frame < item.at + size(item)) || null;

// True when the sequence plays the source unchanged (one placement of the whole source at 0).
export function unchanged(sequence) {
  const [only, ...rest] = sequence.placements;
  return !rest.length && only.start === 0 && only.end === sequence.frames && only.at === 0;
}

// Validates and returns `sequence` with placements in playback order.
export function check(sequence, {sampleRate = 0} = {}) {
  const items = ordered(sequence.placements);
  if (!items.length) throw new Error('The edited sequence needs at least one slice. Undo, or restore the original.');
  if (items.length > LIMITS.placements) throw new Error(`The edited sequence is limited to ${LIMITS.placements} slices.`);
  for (const item of items) {
    integer(item.start, 'A slice start'); integer(item.end, 'A slice end'); integer(item.at, 'A slice position');
    if (item.end <= item.start || item.end > sequence.frames) throw new Error('A slice must cover at least one frame of the source.');
  }
  for (let i = 1; i < items.length; i++)
    if (items[i].at < items[i - 1].at + size(items[i - 1])) throw new Error('Slices cannot overlap. Move the slice to a free place, or close the gap first.');
  if (sampleRate && length({placements: items}) > LIMITS.seconds * sampleRate)
    throw new Error(`The edited sequence is limited to ${LIMITS.seconds} s.`);
  return {...sequence, placements: items};
}

const replace = (sequence, placements, next = sequence.next) => ({frames: sequence.frames, next, placements});

// Splits the placement under sequence frame `frame`. A frame on a boundary or in a gap is refused.
export function split(sequence, frame) {
  integer(frame, 'The split position');
  const item = at(sequence, frame);
  if (!item || frame === item.at) throw new Error('Place the playhead inside a slice to split it (not on its edge or in a gap).');
  const offset = frame - item.at;
  const first = {...item, end: item.start + offset}, second = {id: sequence.next, start: item.start + offset, end: item.end, at: frame};
  return check(replace(sequence, sequence.placements.flatMap(other => other.id === item.id ? [first, second] : [other]), sequence.next + 1));
}

// Removes placements, leaving silence; `ripple` closes the gap they leave by moving every later placement earlier.
export function remove(sequence, ids, {ripple = false} = {}) {
  const gone = new Set(ids);
  const removed = sequence.placements.filter(item => gone.has(item.id));
  if (!removed.length) throw new Error('Select a slice to remove.');
  let kept = sequence.placements.filter(item => !gone.has(item.id));
  if (!kept.length) throw new Error('The edited sequence needs at least one slice. Use Discard take to drop the whole take.');
  if (ripple) {
    kept = kept.map(item => {
      const shift = removed.filter(other => other.at < item.at).reduce((sum, other) => sum + size(other), 0);
      return {...item, at: item.at - shift};
    });
    // Removing a placement that sat after a gap closes that much; the gap before it remains.
  }
  return check(replace(sequence, kept));
}

// Removes the sequence range [first, last): splits at both ends and removes what lies between, leaving silence or,
// with `ripple`, closing the range.
export function cut(sequence, first, last, {ripple = false} = {}) {
  integer(first, 'The range start'); integer(last, 'The range end');
  if (last <= first) throw new Error('Select a range to remove.');
  let next = sequence;
  for (const frame of [first, last]) { const item = at(next, frame); if (item && frame > item.at) next = split(next, frame); }
  const inside = next.placements.filter(item => item.at >= first && item.at + size(item) <= last).map(item => item.id);
  if (!inside.length) throw new Error('The selected range contains no audio to remove.');
  if (inside.length === next.placements.length) throw new Error('The edited sequence needs at least one slice.');
  next = remove(next, inside);
  if (ripple) next = check(replace(next, next.placements.map(item => item.at >= last ? {...item, at: item.at - (last - first)} : item)));
  return next;
}

// Moves a placement to a new sequence position. Overlap is refused.
export function move(sequence, id, position) {
  integer(position, 'The new position');
  if (!byId(sequence, id)) throw new Error('Select a slice to move.');
  return check(replace(sequence, sequence.placements.map(item => item.id === id ? {...item, at: position} : item)));
}

// Sets a placement's source interval and position at once (precise numeric editing).
export function update(sequence, id, {start, end, at: position}) {
  const item = byId(sequence, id);
  if (!item) throw new Error('Select a slice to edit.');
  const next = {...item, start: start ?? item.start, end: end ?? item.end, at: position ?? item.at};
  integer(next.start, 'The slice start'); integer(next.end, 'The slice end'); integer(next.at, 'The slice position');
  if (next.end <= next.start) throw new Error('A slice must keep at least one frame.');
  if (next.end > sequence.frames) throw new Error('A slice cannot extend past the end of the source.');
  return check(replace(sequence, sequence.placements.map(other => other.id === id ? next : other)));
}

// Changes a placement's source interval. Trimming the start keeps the remaining audio where it was.
export function trim(sequence, id, {start, end}) {
  const item = byId(sequence, id);
  if (!item) throw new Error('Select a slice to trim.');
  const nextStart = start ?? item.start, nextEnd = end ?? item.end;
  integer(nextStart, 'The slice start'); integer(nextEnd, 'The slice end');
  if (nextEnd <= nextStart) throw new Error('A slice must keep at least one frame.');
  if (nextEnd > sequence.frames) throw new Error('A slice cannot extend past the end of the source.');
  const position = item.at + (nextStart - item.start);
  if (position < 0) throw new Error('A slice cannot start before the beginning of the sequence.');
  return check(replace(sequence, sequence.placements.map(other => other.id === id ? {...other, start: nextStart, end: nextEnd, at: position} : other)));
}

// Copies a placement to `position`, by default right after the end of the sequence.
export function duplicate(sequence, id, position = length(sequence)) {
  const item = byId(sequence, id);
  if (!item) throw new Error('Select a slice to duplicate.');
  integer(position, 'The copy position');
  return check(replace(sequence, [...sequence.placements, {id: sequence.next, start: item.start, end: item.end, at: position}], sequence.next + 1));
}

// Packs every placement, in order, against the previous one from frame 0: all gaps closed.
export function closeGaps(sequence) {
  let cursor = 0;
  const packed = ordered(sequence.placements).map(item => { const placed = {...item, at: cursor}; cursor += size(item); return placed; });
  return check(replace(sequence, packed));
}

// The nearest boundary (0, a placement edge or `extra` frames) within `reach` frames of `frame`, or `frame`.
export function snap(sequence, frame, reach, {exclude = null, extra = []} = {}) {
  let best = frame, distance = reach + 1;
  const edges = [0, ...extra, ...sequence.placements.filter(item => item.id !== exclude).flatMap(item => [item.at, item.at + size(item)])];
  for (const edge of edges) { const d = Math.abs(edge - frame); if (d < distance) { distance = d; best = edge; } }
  return distance <= reach ? best : frame;
}

// The recipe step that reproduces this sequence in Core (tools/audio_recipes.py).
export function recipeStep(sequence, fadeFrames) {
  const items = check(sequence).placements;
  return {op: 'sequence', placements: items.map(({start, end, at: position}) => ({start, end, at: position})), fade_frames: fadeFrames};
}

// A short stable key of the sequence and fade, for caches and stale-analysis checks.
export function key(sequence, fadeFrames = 0) {
  let hash = 2166136261;
  const text = `${sequence.frames}|${fadeFrames}|` + ordered(sequence.placements).map(item => `${item.start},${item.end},${item.at}`).join(';');
  for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 16777619) >>> 0; }
  return hash.toString(16).padStart(8, '0') + text.length.toString(36);
}

export const fadeFrames = (seconds, sampleRate) => Math.max(0, Math.min(MAX_FADE_FRAMES, Math.round(seconds * sampleRate)));

// Renders sequence frames [from, to) of the edited sequence from `samples` (mono Float32Array of the source).
// The same placements, gaps and edge fades as Core's `sequence` step.
export function assemble(samples, sequence, fadeFrames = 0, from = 0, to = length(sequence)) {
  const items = check(sequence).placements;
  if (samples.length !== sequence.frames) throw new Error('The audio does not match the edited source.');
  from = Math.max(0, Math.min(from, to));
  const out = new Float32Array(Math.max(0, to - from));
  items.forEach((item, index) => {
    const frames = size(item), fade = Math.min(fadeFrames, Math.floor(frames / 2));
    const before = items[index - 1], after = items[index + 1];
    const joinedBefore = before && before.at + size(before) === item.at && before.end === item.start;
    const joinedAfter = after && item.at + frames === after.at && item.end === after.start;
    const first = Math.max(0, from - item.at), last = Math.min(frames, to - item.at);
    for (let i = first; i < last; i++) {
      let gain = 1;
      if (fade && !joinedBefore && i < fade) gain = i / fade;
      if (fade && !joinedAfter && i >= frames - fade) gain = (frames - 1 - i) / fade;
      out[item.at + i - from] = samples[item.start + i] * gain;
    }
  });
  return out;
}

// Maps a sequence frame to the source frame audible there, or null in a gap.
export function sourceFrame(sequence, frame) {
  const item = at(sequence, frame);
  return item ? item.start + frame - item.at : null;
}

// Local undo history of sequences. Selection, zoom and playhead are not part of it.
export function history(start) {
  let past = [], future = [], present = start;
  return {
    get present() { return present; },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    get depth() { return past.length; },
    commit(next) {
      if (next === present) return present;
      past.push(present);
      if (past.length > LIMITS.history) past.shift();
      future = [];
      present = next;
      return present;
    },
    undo() { if (!past.length) return null; future.push(present); present = past.pop(); return present; },
    redo() { if (!future.length) return null; past.push(present); present = future.pop(); return present; },
  };
}

// Min/max peaks per `block` source frames: a small pyramid the waveform view reads at any zoom without rescanning.
export function peaks(samples, block = 64) {
  const count = Math.ceil(samples.length / block), min = new Float32Array(count), max = new Float32Array(count);
  for (let b = 0; b < count; b++) {
    let low = 0, high = 0;
    const last = Math.min(samples.length, (b + 1) * block);
    for (let i = b * block; i < last; i++) { const v = samples[i]; if (v < low) low = v; if (v > high) high = v; }
    min[b] = low; max[b] = high;
  }
  return {block, min, max};
}

// Min/max of source frames [first, last) from the pyramid (exact at block edges, conservative inside).
export function range(pyramid, samples, first, last) {
  let low = 0, high = 0;
  if (last - first <= pyramid.block * 2) {
    for (let i = Math.max(0, first); i < Math.min(samples.length, last); i++) { const v = samples[i]; if (v < low) low = v; if (v > high) high = v; }
    return [low, high];
  }
  const a = Math.floor(first / pyramid.block), b = Math.min(pyramid.min.length, Math.ceil(last / pyramid.block));
  for (let i = a; i < b; i++) { if (pyramid.min[i] < low) low = pyramid.min[i]; if (pyramid.max[i] > high) high = pyramid.max[i]; }
  return [low, high];
}
