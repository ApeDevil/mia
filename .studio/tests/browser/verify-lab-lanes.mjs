// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab's lane model (#39), without a browser: display order (each result below the material it came from),
// lineage, staleness after a parent edit, time domains (source, sequence and transformed time), Core recipe chains and
// their 12-step limit, validated steps, the bounded number of result lanes and safe removal. Run:
//   node .studio/tests/browser/verify-lab-lanes.mjs
import * as lanes from '../../mia-ui/lab-lanes.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const refuses = (name, run, pattern) => {
  try { run(); } catch (error) { check(name, pattern.test(error.message), error.message); return; }
  check(name, false, 'no refusal');
};

try {
  const base = [{id: 'source', kind: 'source'}, {id: 'sequence', kind: 'sequence', parent: 'source'}];
  let list = [...base];
  const a = {id: 'a', kind: 'sound', parent: 'source', parentKey: 'source', steps: [{op: 'pitch-shift', semitones: 3}]};
  const b = {id: 'b', kind: 'melody', parent: 'sequence', parentKey: 'edit-1'};
  const c = {id: 'c', kind: 'sound', parent: 'a', parentKey: 'a', steps: [{op: 'time-stretch', speed: .5}]};
  const d = {id: 'd', kind: 'sound', parent: 'sequence', parentKey: 'edit-1', variation: {playbackRate: 1.25}};
  for (const lane of [a, b, c, d]) list = lanes.add(list, lane);

  // ---- Order and lineage.
  const order = lanes.ordered(list).map(lane => lane.id).join(' ');
  check('every result sits directly below the material it came from', order === 'source sequence b d a c', order);
  check('lineage runs from the original to the lane', lanes.lineage(list, 'c').map(lane => lane.id).join('>') === 'source>a>c');
  check('children of a lane', lanes.children(list, 'sequence').map(lane => lane.id).join() === 'b,d');
  const orphan = [...base, {id: 'x', kind: 'sound', parent: 'gone', parentKey: 'k'}];
  check('a lane whose parent is gone is still shown', lanes.ordered(orphan).some(lane => lane.id === 'x'));

  // ---- Staleness: a parent's content key changing marks results as from an earlier version, never recomputed.
  const keys = {source: 'source', sequence: 'edit-1'};
  const keyOf = lane => keys[lane.id] ?? lane.id;
  check('results of the current version are current', [a, b, c, d].every(lane => !lanes.stale(list, lane, keyOf)));
  keys.sequence = 'edit-2';
  check('an edit marks results of the edited lane as an earlier version', lanes.stale(list, b, keyOf) && lanes.stale(list, d, keyOf));
  check('results of other lanes stay current', !lanes.stale(list, a, keyOf) && !lanes.stale(list, c, keyOf));
  check('the original and the sequence are never stale', !lanes.stale(list, base[0], keyOf) && !lanes.stale(list, base[1], keyOf));
  check('a lane whose parent is gone is an earlier version', lanes.stale(orphan, orphan[2], keyOf));

  // ---- Time domains.
  const domain = id => lanes.timeDomain(list, id);
  check('the original is in source time', domain('source').aligned && domain('source').text === 'Source time');
  check('a pitch shift keeps source time', domain('a').aligned, domain('a').text);
  check('a time stretch is transformed time with its length factor', domain('c').kind === 'transformed' && Math.abs(domain('c').factor - 2) < 1e-9
    && !domain('c').aligned && /length ×2/.test(domain('c').text), domain('c').text);
  check('results of the edited sequence are in sequence time', domain('b').kind === 'sequence' && !domain('b').aligned, domain('b').text);
  check('a playback rate changes the length factor', Math.abs(domain('d').factor - .8) < 1e-9 && /length ×0\.8/.test(domain('d').text), domain('d').text);
  const reversed = lanes.add(list, {id: 'r', kind: 'sound', parent: 'source', parentKey: 'source', steps: [{op: 'reverse'}]});
  check('a reversal is named', lanes.timeDomain(reversed, 'r').reversed && /reversed/.test(lanes.timeDomain(reversed, 'r').text));

  // ---- Recipe chains and steps.
  const spec = {source: 'asset', start: 0, end: 48000, steps: [{op: 'gain', db: -3}]};
  const chained = lanes.chain(spec, [{op: 'reverse'}]);
  check('a derived lane extends its parent\'s recipe', chained.steps.length === 2 && chained.start === 0 && chained.end === 48000 && spec.steps.length === 1);
  check('page-local audio has no recipe', lanes.chain(null, [{op: 'reverse'}]) === null);
  refuses('a chain of more than 12 steps is refused', () => lanes.chain({...spec, steps: Array(11).fill({op: 'reverse'})}, [{op: 'gain', db: 1}, {op: 'gain', db: 2}]), /at most 12 steps/);
  check('a step takes its defaults', JSON.stringify(lanes.step('pitch-shift')) === '{"op":"pitch-shift","semitones":3}');
  check('a step takes form values as numbers', lanes.step('time-stretch', {speed: '0.5'}).speed === .5);
  refuses('a non-numeric parameter is refused', () => lanes.step('gain', {db: 'loud'}), /must be a number/);
  refuses('an unknown operation is refused', () => lanes.step('chorus'), /Unknown transformation/);
  check('steps are described for lane names', lanes.describeStep({op: 'pitch-shift', semitones: -2}) === 'Pitch shift -2 st'
    && lanes.describeStep({op: 'reverse'}) === 'Reverse');

  // ---- Bounded alternatives and removal.
  let full = [base[0]];
  for (let i = 0; i < lanes.LIMITS.results; i++) full = lanes.add(full, {id: `n${i}`, kind: 'sound', parent: 'source', parentKey: 'source', steps: []});
  refuses('more than 8 result lanes are refused', () => lanes.add(full, {id: 'extra', kind: 'sound', parent: 'source'}), /up to 8/);
  refuses('a lane with results of its own cannot be removed', () => lanes.remove(list, 'a'), /derived from this one first/);
  refuses('the original cannot be removed', () => lanes.remove(list, 'source'), /Only transformation lanes/);
  refuses('the edited sequence cannot be removed', () => lanes.remove(list, 'sequence'), /Only transformation lanes/);
  const removed = lanes.remove(list, 'c');
  check('a leaf result is removed alone', removed.length === list.length - 1 && !removed.some(lane => lane.id === 'c'));
  check('ids are unique', new Set(Array.from({length: 50}, lanes.nextId)).size === 50);
  check('the lane model is frozen data', Object.isFrozen(lanes.LIMITS) && Object.isFrozen(lanes.RECIPES) && Object.isFrozen(lanes.ROUTES));
} catch (error) {
  console.error(error.message);
}
const failed = results.filter(item => !item.ok).length;
console.log(JSON.stringify({passed: results.length - failed, failed, results: results.filter(item => !item.ok)}, null, 1));
process.exit(failed || !results.length ? 1 : 0);
