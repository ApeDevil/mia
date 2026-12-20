// SPDX-License-Identifier: GPL-3.0-or-later
// Qualification of the keyboard capture editor's pure edit model (#52), on original synthetic material.
//   node .studio/tests/browser/verify-keyboard-take.mjs [--json]
// A capture with a sustained chord, a rest, a melody, an equal-key re-strike and a key held at Stop: performed notes
// from the recorded events; moving, resizing (the sustained tail kept), precise values, velocity, removal, duplication
// with and without making room, cutting a passage with and without closing the gap (notes sounding into it shortened),
// cutting the take into pieces, selecting, moving and deleting pieces (the start and the end trimmed), drawing a note,
// limits, change counts, overlap reporting, the bounded voice plan, and the plan's input from edited
// notes. The recorded events are never changed.
import {performedNotes, placedNotes, captureNotes, buildCapturePlan, MAX_CAPTURE_NOTES, MAX_CAPTURE_SECONDS} from '../../mia-ui/keyboard-capture.js';
import * as take from '../../mia-ui/keyboard-take.js';

const json = process.argv.includes('--json');
const results = [];
const check = (name, ok, detail = '') => results.push({name, ok: Boolean(ok), detail: ok ? '' : String(detail)});
const throws = (fn, pattern) => { try { fn(); return false; } catch (error) { return pattern.test(error.message); } };
const near = (a, b, e = 1e-6) => Math.abs(a - b) < e;

// Recorded events in seconds (as the recorder stores them: t after the capture start).
const ev = (type, id, t, extra = {}) => ({type, id, t, ...extra});
const events = Object.freeze([
  ev('sustain', null, 0.05, {down: true}),
  ev('on', 'a', 0.10, {key: 60, velocity: 80}), ev('on', 'b', 0.102, {key: 64, velocity: 80}), ev('on', 'c', 0.104, {key: 67, velocity: 80}),
  ev('release', 'a', 0.40), ev('release', 'b', 0.40), ev('release', 'c', 0.41),
  ev('off', 'a', 0.90), ev('off', 'b', 0.90), ev('off', 'c', 0.90),            // the pedal lifted at 0.9: sound ends there
  ev('on', 'd', 1.20, {key: 72, velocity: 96}), ev('release', 'd', 1.40), ev('off', 'd', 1.40),
  ev('on', 'e', 1.50, {key: 74, velocity: 64}), ev('release', 'e', 1.70), ev('off', 'e', 1.70),
  ev('on', 'f', 1.65, {key: 74, velocity: 64}), ev('release', 'f', 1.80), ev('off', 'f', 1.80),   // re-struck while e still sounds
  ev('on', 'g', 2.10, {key: 76, velocity: 112}),                                                  // held at Stop
]);
const frozenCopy = JSON.stringify(events);
const length = 2.5;

// ---- Performed notes from the events -------------------------------------------------------------------------
const performed = performedNotes(events, length);
check('limits agree with the capture', take.TAKE.notes === MAX_CAPTURE_NOTES && take.TAKE.seconds === MAX_CAPTURE_SECONDS);
check('seven performed notes in onset order', performed.notes.map(n => n.id).join() === 'a,b,c,d,e,f,g', performed.notes.map(n => n.id));
check('sustain is explicit: key release 0.4, sound end 0.9', near(performed.notes[0].release, 0.4) && near(performed.notes[0].end, 0.9));
check('a key held at Stop ends there and is counted', near(performed.notes[6].end, length) && performed.heldAtStop === 1 && performed.pedal === 1);
check('placed notes: sounding lengths or key lengths', near(placedNotes(performed.notes)[0].offset, 0.9) && near(placedNotes(performed.notes, 'keys')[0].offset, 0.4));
const legacy = captureNotes(events, length);
check('captureNotes keeps its report', legacy.report.extended === 3 && legacy.report.pedal === 1 && legacy.notes.length === 7);

// ---- The draft and its edits ---------------------------------------------------------------------------------
const original = take.initial(performed.notes, length);
check('the first draft is the performance', take.unchanged(original, original) && original.rev === 0 && original.notes.length === 7 && near(original.length, 2.5));
check('a draft is immutable', Object.isFrozen(original) && Object.isFrozen(original.notes) && Object.isFrozen(original.notes[0]));

let d = take.move(original, ['a', 'b', 'c'], {dt: 0.2, dk: 2});
check('moving a chord shifts onset, release and end together and transposes it', near(d.notes[0].onset, 0.3) && near(d.notes[0].release, 0.6) && near(d.notes[0].end, 1.1)
  && d.notes.filter(n => ['a', 'b', 'c'].includes(n.id)).map(n => n.key).join() === '62,66,69', JSON.stringify(d.notes.slice(0, 3)));
check('an edit is a new revision; the original is untouched', d.rev === 1 && !take.unchanged(d, original) && near(original.notes[0].onset, 0.1));
check('moving before the start stops at 0 s', near(take.move(original, ['a'], {dt: -5}).notes.find(n => n.id === 'a').onset, 0));
check('moving beyond the MIDI range is bounded', take.move(original, ['g'], {dk: 100}).notes.find(n => n.id === 'g').key === 127);
check('a no-op move returns the same draft', take.move(original, ['a'], {dt: 0}) === original);

d = take.resize(original, 'a', 0.25);
const a = d.notes.find(n => n.id === 'a');
check('resizing changes the key length and keeps the sustained tail', near(a.release, 0.25) && near(a.end, 0.75));
check('a note keeps a minimum length', near(take.resize(original, 'a', 0).notes.find(n => n.id === 'a').release, 0.1 + take.TAKE.minimum));

d = take.setNote(original, 'd', {onset: 1.0, duration: 0.5, key: 71, velocity: 50});
const dn = d.notes.find(n => n.id === 'd');
check('precise values set onset, key length, key and velocity', near(dn.onset, 1.0) && near(dn.release, 1.5) && near(dn.end, 1.5) && dn.key === 71 && dn.velocity === 50);
check('precise values are validated', throws(() => take.setNote(original, 'd', {key: 130}), /0 to 127/) && throws(() => take.setNote(original, 'd', {duration: 0.001}), /at least/)
  && throws(() => take.setNote(original, 'd', {onset: -1}), /0 s or later/));
check('velocity for several notes', take.setVelocity(original, ['a', 'b'], 30).notes.filter(n => n.velocity === 30).length === 2);

d = take.remove(original, ['d']);
check('removing notes', d.notes.length === 6 && !d.notes.some(n => n.id === 'd') && throws(() => take.remove(original, []), /Select notes/));

let dup = take.duplicate(original, ['d', 'e']);
check('duplicating copies to just after the passage, with new ids naming their source', dup.ids.length === 2 && dup.draft.notes.length === 9
  && near(dup.draft.notes.find(n => n.id === dup.ids[0]).onset, 1.7) && dup.draft.notes.find(n => n.id === dup.ids[0]).from === 'd');
check('duplicating over material keeps what follows in place', near(dup.draft.notes.find(n => n.id === 'g').onset, 2.1));
dup = take.duplicate(original, ['d', 'e'], {room: true});
check('duplicating with room moves later notes by the passage length', near(dup.draft.notes.find(n => n.id === 'g').onset, 2.6) && near(dup.draft.length, 3.0));

let cut = take.cut(original, 0.5, 1.3);
check('cutting a passage removes notes starting in it and shortens notes sounding into it', cut.removed === 1 && cut.shortened === 3
  && near(cut.draft.notes.find(n => n.id === 'a').end, 0.5) && near(cut.draft.notes.find(n => n.id === 'a').release, 0.4) && !cut.draft.notes.some(n => n.id === 'd'));
check('without closing, a silent gap remains', near(cut.draft.notes.find(n => n.id === 'e').onset, 1.5) && near(cut.draft.length, 2.5));
cut = take.cut(original, 0.5, 1.3, {close: true});
check('closing the gap moves later notes left and shortens the take', near(cut.draft.notes.find(n => n.id === 'e').onset, 0.7) && cut.moved === 1 && near(cut.draft.length, 1.7));
check('a passage of under 20 ms is refused', throws(() => take.cut(original, 1, 1.01), /at least 20 ms/));

// ---- Pieces: one Cut action, then select, move or delete the parts -------------------------------------------------
check('a capture starts as one piece as long as the take', original.pieces.length === 1 && near(original.pieces[0].start, 0) && near(original.pieces[0].end, 2.5)
  && original.notes.every(n => n.piece === original.pieces[0].id));
let pieces = take.split(original, 1.0);
check('a cut splits the piece in two and changes no note', pieces.pieces.length === 2 && near(pieces.pieces[0].end, 1.0) && near(pieces.pieces[1].start, 1.0)
  && pieces.notes.every((n, i) => near(n.onset, original.notes[i].onset) && near(n.end, original.notes[i].end)) && take.unchanged(pieces, original));
check('notes belong to the piece they start in', take.notesOf(pieces, [pieces.pieces[1].id]).join() === 'd,e,f,g' && take.pieceAt(pieces, 0.5).id === pieces.pieces[0].id);
check('a cut needs a piece around it', throws(() => take.split(pieces, 1.005), /inside a piece/) && throws(() => take.split(original, 3), /inside a piece/));
pieces = take.split(take.split(pieces, 0.08), 2.4);
const [lead, , , tail] = pieces.pieces;
let trimmed = take.removePieces(pieces, [lead.id], {close: true});
check('deleting the first piece trims the silence before the notes', near(trimmed.draft.notes[0].onset, 0.02) && near(trimmed.draft.length, 2.42) && trimmed.removed === 0);
trimmed = take.removePieces(trimmed.draft, [trimmed.draft.pieces[trimmed.draft.pieces.length - 1].id], {close: true});
check('deleting the last piece cuts off the end: a note sounding into it ends at the cut', near(trimmed.draft.length, 2.32)
  && near(trimmed.draft.notes.find(n => n.id === 'g').end, 2.32) && trimmed.shortened === 1, JSON.stringify(trimmed.draft.pieces));
check('the last piece cannot go: Discard removes the whole capture', throws(() => take.removePieces(original, [original.pieces[0].id]), /at least one piece/));
const middle = pieces.pieces[2];
let gap = take.removePieces(pieces, [pieces.pieces[1].id]);
check('deleting a piece without closing keeps a silent gap', gap.removed === 3 && near(gap.draft.notes.find(n => n.id === 'd').onset, 1.2) && gap.moved === 0);
gap = take.removePieces(pieces, [pieces.pieces[1].id], {close: true});
check('closing the gap moves the later pieces left', near(gap.draft.notes.find(n => n.id === 'd').onset, 0.28) && gap.moved === 2 && gap.draft.pieces.length === 3);
let moved = take.movePieces(pieces, [middle.id], 0.5);
check('moving a piece moves its notes with it', near(moved.notes.find(n => n.id === 'd').onset, 1.7) && near(moved.pieces.find(p => p.id === middle.id).start, 1.5)
  && near(moved.notes.find(n => n.id === 'a').onset, 0.1));
check('a piece never moves before the start', near(take.movePieces(pieces, [middle.id], -9).pieces.find(p => p.id === middle.id).start, 0));
moved = take.move(pieces, ['d'], {dt: -0.5});
check('a note moved into another piece joins it', moved.notes.find(n => n.id === 'd').piece === pieces.pieces[1].id);
const drawn = take.addNote(pieces, {onset: 1.9, key: 65});
check('a drawn note gets a new id, a default length and the piece it starts in', drawn.draft.notes.length === 8 && near(drawn.draft.notes.find(n => n.id === drawn.id).release, 2.15)
  && drawn.draft.notes.find(n => n.id === drawn.id).piece === middle.id && take.changes(drawn.draft, original).added === 1);
check('a drawn note is validated', throws(() => take.addNote(original, {onset: 1, key: 128}), /0 to 127/) && throws(() => take.addNote(original, {onset: -1, key: 60}), /0 s or later/));

const overlaps = take.issues(original).overlaps;
check('an equal-key re-strike while sounding is reported', overlaps.length === 1 && overlaps[0].join() === 'e,f');
const counted = take.changes(take.move(take.remove(original, ['d']), ['e'], {dt: 0.1}), original);
check('changes are counted', counted.removed === 1 && counted.moved === 1 && counted.added === 0);
check('ranges select notes by their start', take.inRange(original, 1.0, 1.6).join() === 'd,e');

// ---- Limits ---------------------------------------------------------------------------------------------------
const many = take.initial(Array.from({length: 399}, (_, i) => ({id: `m${i}`, key: 60, velocity: 80, onset: i * 0.01, release: i * 0.01 + 0.005, end: i * 0.01 + 0.005})), 5);
check('a take holds at most 400 notes', throws(() => take.duplicate(many, ['m0', 'm1']), /at most 400/));
check('a take lasts at most 600 s', throws(() => take.move(original, ['g'], {dt: 700}), /at most 600/));

// ---- The live audition's bounded voices, reconstructed ---------------------------------------------------------
const cluster = Array.from({length: 18}, (_, i) => ({key: 48 + i, velocity: 90, onset: i * 0.01, end: 2}));
const plan = take.voicePlan(cluster, {voices: 16});
check('a 17th and 18th voice steal the oldest held voices', plan.filter(p => p.cut != null).length === 2 && plan[0].cut != null && plan[1].cut != null && plan[2].cut == null);
const releasing = [{key: 60, velocity: 90, onset: 0, end: 0.05}, ...Array.from({length: 16}, (_, i) => ({key: 61 + i, velocity: 90, onset: 0.06 + i * 0.001, end: 1}))];
const relPlan = take.voicePlan(releasing, {voices: 16});
check('a releasing voice is stolen before a held one', relPlan[0].cut != null && relPlan.slice(1).every(p => p.cut == null));

// ---- The plan takes the edited notes ---------------------------------------------------------------------------
const editedDraft = take.move(take.remove(original, ['f']), ['d'], {dt: -0.1});
const chosen = placedNotes(editedDraft.notes);
const beats = chosen.map(n => [n.onset * 2, n.offset * 2]);         // 120 BPM: two beats a second
const built = buildCapturePlan({notes: chosen, beats, anchor: 0, target: {track: 'track-1'}, arrangement: 16});
check('the plan holds exactly the edited notes', built.events.length === 6 && built.events.some(e => e.key === 72 && near(e.beat, 2.2)) && !built.events.some((e, i, all) => all.filter(x => x.key === 74).length > 1));
check('the recorded events were never changed', JSON.stringify(events) === frozenCopy);

// ---- Instrument variations (#60): the same notes, realized with preview settings ----------------------------------
const notesBefore = JSON.stringify(editedDraft.notes);
const up = take.realized(editedDraft.notes, {octave: 1, velocity: 90});
check('a realization shifts whole octaves and fixes the velocity', up.notes.length === editedDraft.notes.length && up.notes.every((n, i) => n.key === editedDraft.notes[i].key + 12 && n.velocity === 90));
check('a realization keeps timing and ids', up.notes.every((n, i) => n.id === editedDraft.notes[i].id && n.onset === editedDraft.notes[i].onset && n.end === editedDraft.notes[i].end));
const performedVelocity = take.realized(editedDraft.notes, {octave: 0});
check('performed dynamics keep each velocity', performedVelocity.notes.every((n, i) => n.velocity === editedDraft.notes[i].velocity));
const high = take.realized([{id: 'x', key: 120, velocity: 64, onset: 0, release: 1, end: 1}, {id: 'y', key: 60, velocity: 64, onset: 0, release: 1, end: 1}], {octave: 1});
check('a note shifted outside the MIDI keys is left out and named, never folded', high.notes.length === 1 && high.outside[0] === 'x');
check('settings are bounded', throws(() => take.realized([], {octave: 3}), /octave/) && throws(() => take.realized([], {velocity: 0}), /velocity/i) && throws(() => take.realized([], {octave: 0.5}), /octave/));
check('a realization never changes the draft', JSON.stringify(editedDraft.notes) === notesBefore);
const key = rev => take.realizationKey({rev, mode: 'live', identity: 'abc', octave: 0, velocity: null});
check('the realization identity covers revision, mode, Instrument and settings', key(1) !== key(2)
  && key(1) !== take.realizationKey({rev: 1, mode: 'offline', identity: 'abc'}) && key(1) !== take.realizationKey({rev: 1, mode: 'live', identity: 'abd'})
  && key(1) !== take.realizationKey({rev: 1, mode: 'live', identity: 'abc', octave: 1}) && key(1) !== take.realizationKey({rev: 1, mode: 'live', identity: 'abc', velocity: 80}));
check('offline realization bounds are named', take.offlineFits([]) !== '' && take.offlineFits(editedDraft.notes) === ''
  && /75 s/.test(take.offlineFits([{key: 60, onset: 70, end: 80}])) && /400 notes/.test(take.offlineFits(Array.from({length: 401}, () => ({key: 60, onset: 0, end: 1})))));

const failed = results.filter(r => !r.ok);
if (json) console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results}, null, 2));
else { for (const r of failed) console.log(`FAIL ${r.name} ${r.detail}`); console.log(`${results.length - failed.length}/${results.length} checks passed`); }
process.exit(failed.length ? 1 : 0);
