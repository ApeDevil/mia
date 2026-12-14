// SPDX-License-Identifier: GPL-3.0-or-later
// Qualification of the Tonal Axis (issue 128) on synthetic material, without a browser:
//   node .studio/tests/browser/verify-tonal-axis.mjs [--json]
import {readFileSync} from 'node:fs';
import {DEFAULT_SETTINGS, FALLBACK_SCALES, mapLayout, noteName} from '../../mia-ui/keyboard-model.js';
import {LYNX_V4} from '../../mia-ui/lynx-v4-layout.js';
import {splitLayout} from './keyboard-fixtures.mjs';
import {LESSONS} from '../../mia-ui/academy-lessons.js';
import {validateLesson, lessonSettings, startLesson, step, expected, currentStep} from '../../mia-ui/academy-model.js';
import {tonalAxis, tonalAxisView, focusText, placeOnAxis, intervalName, scaleDegree, degreeLabel, scaleGaps, OCTAVE} from '../../mia-ui/tonal-axis.js';

const json = process.argv.includes('--json');
const results = [];
const check = (name, ok, detail = '') => results.push({name, ok: Boolean(ok), detail: ok ? '' : JSON.stringify(detail)});
const SCALES = [...FALLBACK_SCALES, {id: 'dorian', name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10]},
  {id: 'major-pentatonic', name: 'Major pentatonic', steps: [0, 2, 4, 7, 9]}, {id: 'harmonic-minor', name: 'Harmonic minor', steps: [0, 2, 3, 5, 7, 8, 11]},
  {id: 'chromatic', name: 'Chromatic', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]}];
const scale = id => SCALES.find(s => s.id === id);
const MAJOR = scale('major').steps;
const C4 = 60;
const axisIn = (steps, tonic, states = {}, extra = {}) => tonalAxis({steps, tonic, name: k => noteName(k, extra.flats), states, ...extra});
const scaleOffsets = axis => axis.positions.filter(p => p.inScale).map(p => p.offset);

{
  const axis = axisIn(MAJOR, C4);
  check('C major sits at offsets 0 2 4 5 7 9 11 12', scaleOffsets(axis).join() === '0,2,4,5,7,9,11,12', scaleOffsets(axis));
  check('C major is named C D E F G A B C from C4 to C5', axis.positions.filter(p => p.inScale).map(p => p.name).join(' ') === 'C4 D E F G A B C5');
  check('C major is numbered 1 to 8', axis.positions.filter(p => p.inScale).map(p => p.degree).join() === '1,2,3,4,5,6,7,8');
  check('the axis spans one octave of thirteen half-step positions', axis.positions.length === 13 && axis.top - axis.tonic === OCTAVE);
  check('the chromatic positions between scale steps are kept and unnamed', axis.positions.filter(p => !p.inScale).map(p => `${p.offset}${p.name}`).join() === '1,3,6,8,10');
  check('C major steps are W W H W W W H', axis.gaps.map(g => g.label).join(' ') === 'W W H W W W H', axis.gaps);
  check('half steps are E–F and B–C', axis.gaps.filter(g => g.kind === 'half').map(g => `${g.from}-${g.to}`).join() === '4-5,11-12');
  const html = tonalAxisView(axis);
  const left = offset => Number(new RegExp(`data-ta-offset="${offset}"`).test(html) && html.match(new RegExp(`left:([\\d.]+)%" data-ta-offset="${offset}"`))[1]);
  check('positions are spaced by semitone, not by scale step', Math.abs(left(5) - left(4) - (left(4) - left(2)) / 2) < 1e-3 && Math.abs(left(12) - 100) < 1e-3, [left(2), left(4), left(5)]);
  check('whole and half steps are drawn with distinct classes', /ta-gap half/.test(html) && /ta-gap whole/.test(html) && /<strong>H<\/strong> half step/.test(html));
}

check('A natural minor steps are W H W W H W W', scaleGaps(scale('natural-minor').steps).map(g => g.label).join(' ') === 'W H W W H W W');
check('harmonic minor shows the augmented second as a 3-half-step gap', scaleGaps(scale('harmonic-minor').steps).map(g => g.label).join(' ') === 'W H W W H 3 H');
{
  const penta = axisIn(scale('major-pentatonic').steps, C4);
  check('a pentatonic axis numbers 1 to 6 at its own offsets', scaleOffsets(penta).join() === '0,2,4,7,9,12' && penta.positions.filter(p => p.inScale).map(p => p.degree).join() === '1,2,3,4,5,6');
  const chromatic = axisIn(scale('chromatic').steps, C4);
  check('a chromatic axis has thirteen numbered positions and only half steps', chromatic.positions.every(p => p.inScale) && chromatic.gaps.every(g => g.kind === 'half'));
}

{
  const g = axisIn(MAJOR, 67, {}, {flats: false});
  check('G major is transposed: G A B C D E F♯ G from G4 to G5', g.positions.filter(p => p.inScale).map(p => p.name).join(' ') === 'G4 A B C D E F♯ G5');
  const bb = axisIn(MAJOR, 58, {}, {flats: true});
  check('B♭ major is spelled with flats', bb.positions.filter(p => p.inScale).map(p => p.name).join(' ') === 'B♭3 C D E♭ F G A B♭4');
}

check('the lower tonic is the left end', JSON.stringify(placeOnAxis(60, 60)) === '{"offset":0,"octaves":0}');
check('the upper tonic is the right end of the same octave', JSON.stringify(placeOnAxis(72, 60)) === '{"offset":12,"octaves":0}');
check('a tonic an octave below is the left end, marked one octave below', JSON.stringify(placeOnAxis(48, 60)) === '{"offset":0,"octaves":-1}');
check('a tonic two octaves up is the right end, marked one octave above', JSON.stringify(placeOnAxis(84, 60)) === '{"offset":12,"octaves":1}');
check('a note below the line keeps its pitch class position', JSON.stringify(placeOnAxis(55, 60)) === '{"offset":7,"octaves":-1}');

{
  const axis = axisIn(MAJOR, C4, {miss: [63], expect: [64]}, {flats: true});
  const flat = axis.notes.find(n => n.key === 63);
  check('a note outside the scale sits on its chromatic position, named and marked', flat.offset === 3 && !flat.inScale && degreeLabel(flat) === '♭3' && flat.name === 'E♭4' && flat.states.join() === 'miss');
  const html = tonalAxisView(axis);
  check('an incorrect note is drawn as a miss, not as the expected note', /ta-note ta-miss outside"[^>]*data-ta-note="63"/.test(html) && /ta-note ta-expect"[^>]*data-ta-note="64"/.test(html), html.match(/ta-note [^"]*/g));
  check('the outside note carries its own label', /↓|E♭/.test(html) && html.includes('>E♭</span>'));
}
check('a note just below the upper tonic is ♭1, as the keyboard names it', degreeLabel(scaleDegree(11, [0, 2, 3, 5, 7, 8, 10])) === '♭1');
check('scale degrees adapt: ♯ where no step lies above', degreeLabel(scaleDegree(1, [0, 2, 4, 7, 9])) === '♭2' && degreeLabel(scaleDegree(5, [0, 2, 4, 7, 9])) === '♯3');

{
  const chord = axisIn(MAJOR, C4, {expect: [60, 64, 67]});
  check('a C major chord highlights C E G together', chord.notes.filter(n => n.states.includes('expect')).map(n => n.name).join(' ') === 'C4 E4 G4');
  check('the chord is degrees 1 3 5', chord.focus.degrees.map(degreeLabel).join(' ') === '1 3 5');
  check('its intervals are a major third and a minor third, bracketed on the axis', chord.focus.intervals.map(i => `${i.short}:${i.span}`).join(' ') === 'M3:0,4 m3:4,7', chord.focus.intervals);
  check('the caption names notes, chord, degrees and interval sizes', focusText(chord, 'C') === 'C4 E4 G4 · C · degrees 1 3 5 · C–E major third (4 half steps), E–G minor third (3 half steps)', focusText(chord, 'C'));
  const inversion = axisIn(MAJOR, C4, {demo: [55, 60, 64]});
  check('an inversion reaching below the line names the sounding intervals and draws no false brackets',
    inversion.focus.intervals.map(i => i.short).join() === 'P4,M3' && !inversion.focus.onAxis && inversion.focus.intervals.every(i => i.span === null));
  check('the lowered note is marked as below the line', /↓G3/.test(tonalAxisView(inversion)));
  const minor = axisIn(MAJOR, C4, {played: [60, 63, 67]}, {flats: true});
  check('C minor played shows minor third then major third', minor.focus.intervals.map(i => i.short).join() === 'm3,M3' && minor.focus.source === 'played');
  check('the diminished chord on 7 is two minor thirds', axisIn(MAJOR, C4, {demo: [71, 74, 77]}).focus.intervals.map(i => i.short).join() === 'm3,m3');
  check('a demonstration takes priority over held notes', axisIn(MAJOR, C4, {demo: [60, 67], played: [62]}).focus.source === 'demo');
}
check('interval names follow semitone sizes', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(n => intervalName(n).short).join() === 'P1,m2,M2,m3,M3,P4,TT,P5,m6,M6,m7,M7,P8');
check('compound intervals add the octave', intervalName(16).short === 'M10' && intervalName(19).short === 'P12' && intervalName(24).short === 'P15' && intervalName(18).short === 'TT+8ve');

{
  const hidden = axisIn(MAJOR, C4, {match: [60], miss: [67]}, {cues: false});
  check('without answer cues held notes still show but their intervals stay hidden', hidden.notes.length === 2 && !hidden.focus.intervals.length && hidden.focus.hidden && !/data-ta-interval=/.test(tonalAxisView(hidden)));
  check('one held note without cues needs no hidden notice', !axisIn(MAJOR, C4, {match: [60]}, {cues: false}).focus.hidden);
  const same = axisIn(MAJOR, C4, {expect: [60], match: [60]});
  check('two keys with one pitch are one point on the axis', same.notes.length === 1 && same.notes[0].states.join() === 'expect,match');
}

const mapper = (layout, extra = {}) => settings => mapLayout(layout, {...DEFAULT_SETTINGS, ...settings, ...extra}, SCALES);
for (const [layoutName, layout] of [['LYNX v4', LYNX_V4], ['split', splitLayout()]]) {
  for (const scaleId of ['major', 'natural-minor', 'dorian', 'major-pentatonic', 'harmonic-minor']) for (const root of [0, 7, 10, 2, 9, 6]) for (const [left, right] of [[3, 4], [2, 5]]) {
    const settings = {...DEFAULT_SETTINGS, root, scale: scaleId, left, right, lowerRow: 'flat'};
    const mapped = mapLayout(layout, settings, SCALES);
    const steps = mapped.scale.steps, n = steps.length;
    const tonic = 12 * (right + 1) + root;
    const notes = [...mapped.actions.values()].filter(a => a.type === 'note');
    const axis = tonalAxis({steps, tonic, states: {played: notes.map(a => a.key)}});
    const at = key => axis.notes.find(x => x.key === key);
    const bad = notes.filter(a => {
      const p = at(a.key);
      if (!p || p.key - 12 * p.octaves - p.offset !== tonic) return true;
      if (!a.altered) return !p.inScale || (p.degree - 1) % n !== (a.degree - 1) % n;
      return !p.inScale && degreeLabel(p) !== `♭${((a.degree - 1) % n) + 1}`;
    });
    if (bad.length) check(`${layoutName} ${scaleId} root ${root} registers ${left}/${right}: every played key lands on the axis at its mapped degree`, false, bad);
  }
  check(`${layoutName}: every mapped key lands on the axis at the degree the keyboard shows, in six keys, five scales and two register settings`, true);
}

{
  const byId = Object.fromEntries(LESSONS.map(l => [l.id, validateLesson(l)]));
  const mapFor = mapper(LYNX_V4);
  let compared = 0;
  const wrong = [];
  for (const lesson of Object.values(byId)) {
    let state = startLesson(lesson, mapFor(lessonSettings(lesson)), {seed: 5, mapFor});
    for (let guard = 0; guard < 80 && !state.complete; guard++) {
      const want = expected(state);
      const keys = want.switches.map(id => state.mapped.actions.get(id).key);
      const s = currentStep(state);
      const hand = s.hand || s.target?.hand || (lesson.tonal.hands.includes('right') ? 'right' : lesson.tonal.hands[0]);
      const axis = tonalAxis({steps: state.mapped.scale.steps, tonic: 12 * (state.settings[hand] + 1) + state.settings.root, states: {expect: keys}});
      const shown = axis.notes.filter(x => x.states.includes('expect')).map(x => x.key).sort((a, b) => a - b);
      compared++;
      if (shown.join() !== [...new Set(keys)].sort((a, b) => a - b).join()) wrong.push([lesson.id, s.id]);
      if (state.kind === 'imitate' && state.target && !state.target.unreachable.length) {
        const part = state.target.keys[state.pos];
        state = step(state, {type: 'press', key: part[0], held: part}).state;
        if (!state.stepDone) continue;
      }
      state = step(state, {type: state.stepDone || ['listen', 'explore'].includes(state.kind) ? 'continue' : 'skip'}).state;
      if (!state.stepDone && ['by-ear', 'choose'].includes(state.kind)) state = {...state, stepDone: true};
    }
  }
  check(`the axis outlines exactly the keys the keyboard outlines, across every lesson (${compared} states)`, !wrong.length && compared > 40, wrong);
  const axisOf = state => tonalAxis({steps: state.mapped.scale.steps, tonic: 12 * (state.settings.right + 1) + state.settings.root,
    states: {expect: expected(state).switches.map(id => state.mapped.actions.get(id).key)}});
  const recallLesson = Object.values(byId).find(l => l.steps.some(s => s.hint === 'recall'));
  const recall = startLesson(recallLesson, mapFor(lessonSettings(recallLesson)), {seed: 5, mapFor, index: recallLesson.steps.findIndex(s => s.hint === 'recall')});
  check('a recall step outlines nothing on the axis', expected(recall).hint === 'none' && !axisOf(recall).notes.length && !axisOf(recall).focus.keys.length);
  const earLesson = Object.values(byId).find(l => l.steps.some(s => s.kind === 'by-ear' && s.cue !== 'name'));
  let ear = startLesson(earLesson, mapFor(lessonSettings(earLesson)), {seed: 5, mapFor, index: earLesson.steps.findIndex(s => s.kind === 'by-ear' && s.cue !== 'name')});
  ear = step(ear, {type: 'ask'}).state;
  check('a by-ear question shows no answer on the axis', !axisOf(ear).notes.length);
  ear = step(ear, {type: 'reveal'}).state;
  check('a revealed answer appears on the axis as the expected notes', axisOf(ear).notes.map(x => x.key).join() === ear.target.keys[0].join(), [axisOf(ear).notes, ear.target.keys]);
  const fading = Object.values(byId).flatMap(l => l.steps.map((s, index) => ({l, s, index}))).find(({s}) => s.kind === 'imitate' && s.hint === 'fade' && s.target.sequence);
  let fade = startLesson(fading.l, mapFor(lessonSettings(fading.l)), {seed: 5, mapFor, index: fading.index});
  const levels = [];
  for (let pass = 0; pass < fading.s.repeat && !fade.stepDone; pass++) {
    levels.push(`${expected(fade).hint}:${axisOf(fade).notes.length}`);
    for (const part of fade.target.keys) fade = step(fade, {type: 'press', key: part[0], held: part}).state;
  }
  check('fading hints remove axis outlines in step with the keyboard (all, first, none)', levels[0] === 'all:1' && levels[1] === 'first:1' && levels.slice(2).every(l => l.endsWith(':0')), levels);
}

{
  const source = readFileSync(new URL('../../mia-ui/tonal-axis.js', import.meta.url), 'utf8');
  check('the Tonal Axis is pure: no imports, requests, storage or document access',
    !/^\s*import\b/m.test(source) && !/\b(fetch|XMLHttpRequest|localStorage|document|window|AudioContext)\b/.test(source));
  const view = tonalAxisView(axisIn(MAJOR, C4, {expect: [60]}));
  check('the view uses Mia\'s mark classes and no colour literals', /ac-mark-expect/.test(view) && !/#[0-9a-f]{3,8}\b|rgb\(/i.test(view));
  check('the view has an accessible name and a text summary', /role="group" aria-label="Where|role="group" aria-label="Tonal axis/.test(view) && /data-ta-summary>C4, degree 1: play this now/.test(view));
}

const failed = results.filter(r => !r.ok);
if (json) console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results}, null, 1));
else for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.detail ? ` ${r.detail}` : ''}`);
if (!json) console.log(`${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
