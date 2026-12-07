// SPDX-License-Identifier: GPL-3.0-or-later
// The Audio Editor's edit model (#33), without a browser: frame-accurate regions and placements, gaps, boundaries,
// overlap refusal, undo/redo, the edited sequence's audio (the same reference case as tests/test_audio_editor.py,
// which checks Core's `sequence` recipe step), limits and the cost of repeated edits. Run:
//   node .studio/tests/browser/verify-audio-edit.mjs
import * as edit from '../../mia-ui/audio-edit.js';

const results = [], measurements = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const refuses = (name, run, pattern) => {
  try { run(); } catch (error) { check(name, pattern.test(error.message), error.message); return; }
  check(name, false, 'no refusal');
};
const plain = sequence => sequence.placements.map(({start, end, at}) => [start, end, at]);

try {
  // ---- Regions and placements.
  let s = edit.initial(48000);
  check('a new sequence plays the whole source once', edit.unchanged(s) && edit.length(s) === 48000, JSON.stringify(plain(s)));
  const original = JSON.stringify(s);
  s = edit.split(s, 12000);
  check('split divides one slice at the exact frame', JSON.stringify(plain(s)) === '[[0,12000,0],[12000,48000,12000]]', JSON.stringify(plain(s)));
  check('an edit never changes its input', JSON.stringify(edit.initial(48000)) === original);
  check('a split keeps the audio unchanged', !edit.unchanged(s) && edit.length(s) === 48000);
  refuses('a split on a slice edge is refused', () => edit.split(s, 12000), /inside a slice/);
  refuses('a split in a gap is refused', () => edit.split(edit.remove(s, [1]), 5000), /inside a slice/);
  s = edit.split(s, 24000);
  const [a, b, c] = s.placements;
  let removed = edit.remove(s, [b.id]);
  check('remove leaves silence where the slice was', JSON.stringify(plain(removed)) === '[[0,12000,0],[24000,48000,24000]]' && edit.length(removed) === 48000);
  let rippled = edit.remove(s, [b.id], {ripple: true});
  check('remove with ripple closes the gap', JSON.stringify(plain(rippled)) === '[[0,12000,0],[24000,48000,12000]]' && edit.length(rippled) === 36000, JSON.stringify(plain(rippled)));
  refuses('removing every slice is refused', () => edit.remove(edit.initial(10), [1]), /at least one slice/);
  let cut = edit.cut(edit.initial(48000), 10000, 14000);
  check('cutting a range removes exactly that range', JSON.stringify(plain(cut)) === '[[0,10000,0],[14000,48000,14000]]', JSON.stringify(plain(cut)));
  cut = edit.cut(edit.initial(48000), 10000, 14000, {ripple: true});
  check('cutting a range with ripple shortens the sequence by the range', JSON.stringify(plain(cut)) === '[[0,10000,0],[14000,48000,10000]]' && edit.length(cut) === 44000);
  refuses('a range inside a gap is refused', () => edit.cut(removed, 13000, 20000), /no audio/);
  let moved = edit.move(removed, c.id, 30000);
  check('move places a slice at a new sequence frame', JSON.stringify(plain(moved)) === '[[0,12000,0],[24000,48000,30000]]' && edit.length(moved) === 54000);
  refuses('an overlapping move is refused', () => edit.move(removed, c.id, 11999), /cannot overlap/);
  check('an adjacent move is allowed', edit.move(removed, c.id, 12000).placements[1].at === 12000);
  let trimmed = edit.trim(removed, c.id, {start: 30000});
  check('trimming a start keeps the rest in place', JSON.stringify(plain(trimmed)) === '[[0,12000,0],[30000,48000,30000]]', JSON.stringify(plain(trimmed)));
  trimmed = edit.trim(trimmed, c.id, {end: 40000});
  check('trimming an end shortens the slice', edit.length(trimmed) === 40000);
  refuses('a trim past the source is refused', () => edit.trim(trimmed, c.id, {end: 48001}), /past the end/);
  refuses('a trim to nothing is refused', () => edit.trim(trimmed, c.id, {end: 30000}), /at least one frame/);
  refuses('a trim into a neighbour is refused', () => edit.trim(edit.initial(100) && edit.split(edit.initial(100), 50), 2, {start: 40}), /cannot overlap/);
  let copied = edit.duplicate(removed, a.id);
  check('duplicate appends a copy at the end', JSON.stringify(plain(copied)) === '[[0,12000,0],[24000,48000,24000],[0,12000,48000]]' && copied.placements.length === 3);
  check('a duplicate is a new slice of the same source region', new Set(copied.placements.map(p => p.id)).size === 3);
  const packed = edit.closeGaps(moved);
  check('close gaps packs every slice in order', JSON.stringify(plain(packed)) === '[[0,12000,0],[24000,48000,12000]]');
  check('the source frame audible at a sequence frame', edit.sourceFrame(moved, 30010) === 24010 && edit.sourceFrame(moved, 20000) === null);
  check('snap finds a neighbouring edge within reach', edit.snap(moved, 12004, 10) === 12000 && edit.snap(moved, 12100, 10) === 12100);

  // ---- Undo and redo of edits only.
  const h = edit.history(edit.initial(1000));
  h.commit(edit.split(h.present, 500));
  h.commit(edit.remove(h.present, [2]));
  check('undo returns the previous sequence', h.undo() && h.present.placements.length === 2 && h.canRedo);
  check('undo reaches the unedited source', h.undo() && edit.unchanged(h.present) && !h.canUndo);
  check('redo reapplies the edits in order', h.redo() && h.redo() && h.present.placements.length === 1 && h.present.placements[0].end === 500);
  h.undo(); h.commit(edit.duplicate(h.present, 1));
  check('a new edit after undo drops the redo branch', !h.canRedo);

  // ---- The edited sequence's audio: the reference case shared with tests/test_audio_editor.py.
  const source = Float32Array.from({length: 16}, (_, i) => (i + 1) / 16);
  const reference = {frames: 16, next: 4, placements: [{id: 1, start: 2, end: 8, at: 0}, {id: 2, start: 8, end: 12, at: 6}, {id: 3, start: 0, end: 4, at: 13}]};
  const expected = [0, 2, 5, 6, 7, 8, 9, 10, 5.5, 0, 0, 0, 0, 0, 1, 1.5, 0].map(v => v / 16);
  const out = edit.assemble(source, reference, 2);
  check('assembly: gaps are silence, seamless joins are not faded, other edges fade linearly',
    out.length === expected.length && expected.every((v, i) => Math.abs(out[i] - v) < 1e-7), Array.from(out).map(v => v * 16).join(','));
  const part = edit.assemble(source, reference, 2, 5, 15);
  check('a range of the sequence equals the same frames of the whole', part.every((v, i) => v === out[i + 5]));
  check('without fades the sequence copies source samples exactly', edit.assemble(source, reference, 0).slice(0, 6).every((v, i) => v === source[i + 2]));
  check('the recipe step names exact frames in playback order', JSON.stringify(edit.recipeStep(reference, 2)) ===
    '{"op":"sequence","placements":[{"start":2,"end":8,"at":0},{"start":8,"end":12,"at":6},{"start":0,"end":4,"at":13}],"fade_frames":2}');
  check('the key changes with any placement or fade', new Set([edit.key(reference, 2), edit.key(reference, 3), edit.key(edit.move(reference, 3, 14), 2)]).size === 3);
  check('fade time converts to bounded frames', edit.fadeFrames(.005, 48000) === 240 && edit.fadeFrames(1, 48000) === edit.MAX_FADE_FRAMES);

  // ---- Limits.
  let many = edit.initial(65 * 100);
  for (let i = 1; i < 64; i++) many = edit.split(many, i * 100);
  check('64 slices are allowed', many.placements.length === 64);
  refuses('a 65th slice is refused', () => edit.split(many, 64 * 100 + 50), /limited to 64/);
  refuses('a sequence longer than 60 s is refused', () => edit.check(edit.move(edit.initial(48000), 1, 60 * 48000), {sampleRate: 48000}), /limited to 60 s/);
  refuses('a mismatched source is refused by assembly', () => edit.assemble(new Float32Array(10), edit.initial(11)), /does not match/);

  // ---- Waveform peaks.
  const noise = Float32Array.from({length: 48000}, (_, i) => Math.sin(i * .37) * (i % 7 === 0 ? 1 : .2));
  const pyramid = edit.peaks(noise);
  let low = 0, high = 0;
  for (let i = 6400; i < 19200; i++) { low = Math.min(low, noise[i]); high = Math.max(high, noise[i]); }
  const [rl, rh] = edit.range(pyramid, noise, 6400, 19200);
  check('peaks at block edges equal an exact scan', rl === low && rh === high, `${rl} ${low} ${rh} ${high}`);

  // ---- Cost of repeated edits and assembly at the qualified bounds (30 s take, 64 slices).
  const rate = 48000, take = Float32Array.from({length: 30 * rate}, (_, i) => Math.sin(i * .05) * .3);
  let sequence = edit.initial(take.length), t0 = performance.now();
  for (let i = 1; i < 64; i++) sequence = edit.split(sequence, Math.round(i * take.length / 64));
  for (let i = 0; i < 200; i++) sequence = edit.move(sequence, sequence.placements[63].id, take.length + (i % 2) * 4800);
  measurements.editMs = (performance.now() - t0) / 263;
  t0 = performance.now();
  for (let i = 0; i < 10; i++) edit.assemble(take, sequence, 240);
  measurements.assemble30sMs = (performance.now() - t0) / 10;
  t0 = performance.now();
  edit.peaks(take);
  measurements.peaks30sMs = performance.now() - t0;
  check('an edit takes well under a frame', measurements.editMs < 2, measurements.editMs);
  check('assembling 30 s of 64 slices stays interactive', measurements.assemble30sMs < 150, measurements.assemble30sMs);
} catch (error) {
  console.error(error.message);
}
const failed = results.filter(item => !item.ok).length;
console.log(JSON.stringify({passed: results.length - failed, failed, measurements, results}, null, 1));
process.exit(failed || !results.length ? 1 : 0);
