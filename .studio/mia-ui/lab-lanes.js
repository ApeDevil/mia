// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab's lanes (#39): the original audio, its edited sequence and the transformations derived from them, shown
// under one elapsed-time ruler. Pure functions without DOM, audio or storage.
//
// A lane is an experimental, page-local representation, never a Studio Track. Every derived lane names its parent lane
// and the parent's content key at the moment it was made, so a later edit of the parent marks it as tied to an earlier
// version instead of silently changing it. Saved results are ordinary immutable Samples made by existing Core
// operations; Lab lanes themselves are never persisted.

export const LIMITS = Object.freeze({results: 8, steps: 12, melodySeconds: 30});
// The two existing creative routes from audio.
export const ROUTES = Object.freeze({sound: 'Audio to Sound', melody: 'Audio to Melody'});
// Core recipe operations offered as Audio to Sound (tools/audio_recipes.py), with their default parameters.
export const RECIPES = Object.freeze({
  gain: {label: 'Gain', defaults: {db: -3}},
  'fade-in': {label: 'Fade in', defaults: {frames: 2400}},
  'fade-out': {label: 'Fade out', defaults: {frames: 2400}},
  reverse: {label: 'Reverse', defaults: {}},
  'pitch-shift': {label: 'Pitch shift', defaults: {semitones: 3}},
  'time-stretch': {label: 'Time stretch', defaults: {speed: .8}},
  repeat: {label: 'Repeat', defaults: {count: 2, crossfade_frames: 0}},
  trim: {label: 'Trim', defaults: {start: 0, end: 48000}},
  resample: {label: 'Resample', defaults: {rate: 48000}},
  channels: {label: 'Channels', defaults: {channels: 2}},
});

let counter = 0;
export const nextId = () => `r${++counter}`;

// The lanes in display order: the original, the edited sequence, then every derived lane directly under its parent
// (depth first, oldest first), so a result always sits below the material it came from.
export function ordered(lanes) {
  const byParent = new Map();
  for (const lane of lanes) {
    if (!lane.parent) continue;
    if (!byParent.has(lane.parent)) byParent.set(lane.parent, []);
    byParent.get(lane.parent).push(lane);
  }
  const out = [], seen = new Set();
  const visit = lane => {
    if (seen.has(lane.id)) return;
    seen.add(lane.id);
    out.push(lane);
    for (const child of byParent.get(lane.id) || []) visit(child);
  };
  for (const lane of lanes.filter(item => !item.parent)) visit(lane);
  // A lane whose parent was removed is still shown (at the end), never dropped.
  for (const lane of lanes) visit(lane);
  return out;
}

export const byId = (lanes, id) => lanes.find(lane => lane.id === id) || null;
export const children = (lanes, id) => lanes.filter(lane => lane.parent === id);

// Ancestors from the root to the lane itself.
export function lineage(lanes, id) {
  const chain = [];
  for (let lane = byId(lanes, id), guard = 0; lane && guard < 64; lane = lane.parent ? byId(lanes, lane.parent) : null, guard++) chain.unshift(lane);
  return chain;
}

// Derived from an earlier version of its parent: the parent's content changed (an edit) or the parent is gone.
// Such a lane stays a valid alternative of the version it was made from; it is never recomputed implicitly.
// Only derived lanes carry a parentKey; the original and the edited sequence are never stale.
export function stale(lanes, lane, keyOf) {
  if (!lane.parent || lane.parentKey === undefined) return false;
  const parent = byId(lanes, lane.parent);
  if (!parent) return true;
  return keyOf(parent) !== lane.parentKey;
}

// How a lane's horizontal position relates to the original's source time. Elapsed seconds are the ruler for every
// lane; this says whether those seconds still correspond to source seconds.
export function timeDomain(lanes, id) {
  const chain = lineage(lanes, id);
  let kind = 'source', factor = 1, reversed = false;
  for (const lane of chain) {
    if (lane.kind === 'sequence') kind = 'sequence';
    for (const step of lane.steps || []) {
      if (step.op === 'time-stretch') { factor /= step.speed; kind = kind === 'source' ? 'transformed' : kind; }
      if (step.op === 'reverse') { reversed = !reversed; kind = kind === 'source' ? 'transformed' : kind; }
      if (step.op === 'repeat' || step.op === 'trim') kind = kind === 'source' ? 'transformed' : kind;
    }
    if (lane.variation?.playbackRate && lane.variation.playbackRate !== 1) { factor /= lane.variation.playbackRate; kind = kind === 'source' ? 'transformed' : kind; }
  }
  const parts = [];
  if (kind === 'source') parts.push('Source time');
  else if (kind === 'sequence') parts.push('Sequence time: positions follow the edits, not the source');
  else parts.push('Transformed time: not aligned with the source');
  if (Math.abs(factor - 1) > 1e-9) parts.push(`length ×${factor.toFixed(3).replace(/\.?0+$/, '')}`);
  if (reversed) parts.push('reversed');
  return {kind, factor, reversed, aligned: kind === 'source' && Math.abs(factor - 1) < 1e-9 && !reversed, text: parts.join(' · ')};
}

// A short description of one step, for lane names and the inspector.
export function describeStep(step) {
  const value = {
    gain: () => `${step.db > 0 ? '+' : ''}${step.db} dB`, 'fade-in': () => `${step.frames} frames`, 'fade-out': () => `${step.frames} frames`,
    'pitch-shift': () => `${step.semitones > 0 ? '+' : ''}${step.semitones} st`, 'time-stretch': () => `speed ${step.speed}`,
    repeat: () => `×${step.count}`, trim: () => `${step.start}–${step.end}`, resample: () => `${step.rate} Hz`, channels: () => `${step.channels} ch`,
    reverse: () => '', sequence: () => `${step.placements.length} slices`,
  }[step.op]?.() ?? '';
  return `${RECIPES[step.op]?.label || step.op}${value ? ' ' + value : ''}`;
}

// The Core recipe that reproduces a lane, or null when the lane exists only in the page (an unkept take, its edits
// or a quick variation). A derived lane extends its parent's recipe; Core runs at most LIMITS.steps steps.
export function chain(parentSpec, steps) {
  if (!parentSpec) return null;
  const all = [...parentSpec.steps, ...steps];
  if (all.length > LIMITS.steps) throw new Error(`A recipe runs at most ${LIMITS.steps} steps; this chain would have ${all.length}.`);
  return {...parentSpec, steps: all};
}

// Validated recipe steps from form values: numbers only for the parameters each operation defines.
export function step(op, values = {}) {
  const recipe = RECIPES[op];
  if (!recipe) throw new Error(`Unknown transformation ${op}.`);
  const out = {op};
  for (const [key, fallback] of Object.entries(recipe.defaults)) {
    const value = values[key] === undefined || values[key] === '' ? fallback : Number(values[key]);
    if (!Number.isFinite(value)) throw new Error(`${recipe.label}: ${key.replaceAll('_', ' ')} must be a number.`);
    out[key] = value;
  }
  return out;
}

// Adds a derived lane, refusing more than LIMITS.results at once: alternatives stay bounded.
export function add(lanes, lane) {
  if (lanes.filter(item => item.parent).length >= LIMITS.results)
    throw new Error(`Sample Lab keeps up to ${LIMITS.results} transformation lanes at once. Remove one you no longer need.`);
  return [...lanes, lane];
}

// Removes a derived lane that has no derived lanes of its own; the original and the edited sequence stay.
export function remove(lanes, id) {
  const lane = byId(lanes, id);
  if (!lane || !lane.parent || lane.kind === 'sequence') throw new Error('Only transformation lanes can be removed.');
  if (children(lanes, id).length) throw new Error('Remove the lanes derived from this one first.');
  return lanes.filter(item => item.id !== id);
}
