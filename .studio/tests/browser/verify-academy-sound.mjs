// SPDX-License-Identifier: GPL-3.0-or-later
import {readFileSync} from 'node:fs';
import {CONTROLS, SCALES, DEFAULT_SKETCH, ROLES, sketchOf, validateSketch, positionOf, valueAt, formatValue, harmonicLevels, waveform, spectrum,
  spectralCentroid, envelopeAt, soundingSeconds, pitchAt, roleFit, roleOf, differences, matches} from '../../mia-ui/sound-sketch-model.js';
import {SOUND_KINDS, validateSoundLesson, startSoundLesson, currentSoundStep, currentTarget, picturesSeen, stepSound} from '../../mia-ui/academy-sound-model.js';
import {SOUND_LESSONS} from '../../mia-ui/academy-sound-lessons.js';
import {KEPT_FORMAT, KEPT_LIMITS, readKept, keepSound, removeKept} from '../../mia-ui/kept-sounds.js';
import {picture} from '../../mia-ui/sound-pictures.js';
import {readProgress, recordStep, recordComplete, resumeIndex} from '../../mia-ui/academy-model.js';

const json = process.argv.includes('--json');
const results = [];
const check = (name, ok, detail = '') => results.push({name, ok: Boolean(ok), detail: ok ? '' : String(typeof detail === 'string' ? detail : JSON.stringify(detail))});
const throws = (fn, pattern) => { try { fn(); return false; } catch (error) { return pattern.test(error.message); } };
const DAY = '2026-01-05';

for (const key of CONTROLS) {
  const s = SCALES[key];
  check(`${key}: the slider ends are the scale ends`, valueAt(key, 0) === s.min && valueAt(key, 1) === s.max, [valueAt(key, 0), valueAt(key, 1)]);
  check(`${key}: position and value are inverse`, [0.1, 0.5, 0.9].every(p => Math.abs(positionOf(key, valueAt(key, p)) - p) < (s.whole ? 0.05 : 1e-9)));
  check(`${key}: every slider value is a valid sketch`, [0, 0.25, 0.5, 0.75, 1].every(p => validateSketch(sketchOf({[key]: valueAt(key, p)}))));
  check(`${key}: the value is said in words`, typeof formatValue(key, valueAt(key, 0.5)) === 'string' && formatValue(key, valueAt(key, 0.5)).length > 0);
}
check('a sketch outside its scale is refused', throws(() => sketchOf({pitch: 5000}), /pitch/i) && throws(() => sketchOf({source: 'saw'}), /source/i));
check('one harmonic is a sine', harmonicLevels(sketchOf({harmonics: 1})).length === 1);
check('harmonics fall off, more steeply when darker', (() => {
  const bright = harmonicLevels(sketchOf({harmonics: 8, brightness: 1})), dark = harmonicLevels(sketchOf({harmonics: 8, brightness: 0}));
  return bright.every((l, i) => i === 0 || l < bright[i - 1]) && dark[7] < bright[7];
})());
check('brightness and harmonics both raise the centre of the spectrum', spectralCentroid(sketchOf({harmonics: 16, brightness: 1})) > spectralCentroid(sketchOf({harmonics: 16, brightness: 0}))
  && spectralCentroid(sketchOf({harmonics: 16})) > spectralCentroid(sketchOf({harmonics: 2})));
check('doubling the pitch doubles the peaks in the wave picture', (() => {
  const peaks = sketch => { const w = waveform(sketchOf({harmonics: 1, ...sketch})); let n = 0; for (let i = 1; i < w.length - 1; i++) if (w[i].y > w[i - 1].y && w[i].y >= w[i + 1].y) n++; return n; };
  const low = peaks({pitch: 220}), high = peaks({pitch: 440});
  return Math.abs(high - 2 * low) <= 1;
})());
check('the spectrum has one bar per harmonic below the ceiling', spectrum(sketchOf({pitch: 100, harmonics: 12})).partials.length === 12);
check('the envelope starts silent, peaks after the attack and ends silent', (() => {
  const s = sketchOf({attack: 0.1, length: 0.5});
  return envelopeAt(s, 0) === 0 && Math.abs(envelopeAt(s, 0.1) - 1) < 1e-9 && envelopeAt(s, soundingSeconds(s)) < 0.01 && envelopeAt(s, 0.05) > 0 && envelopeAt(s, 0.05) < 1;
})());
check('hold keeps the sound at full level before it fades', (() => { const s = sketchOf({attack: 0.01, length: 0.2, hold: true}); return envelopeAt(s, 0.3) === 1 && soundingSeconds(s) > soundingSeconds({...s, hold: false}); })());
check('a pitch drop starts high and lands on the pitch', (() => { const s = sketchOf({pitch: 50, drop: 12}); return Math.abs(pitchAt(s, 0) - 100) < 1e-9 && pitchAt(s, 1) === 50; })());
check('each role has a sound that is that role and no other', Object.keys(ROLES).length === 4 && (() => {
  const kit = {kick: {pitch: 50, harmonics: 1, attack: 0.002, length: 0.25, drop: 14}, hat: {pitch: 4000, attack: 0.001, length: 0.06, noise: 1}, bass: {pitch: 65, length: 0.45}, lead: {pitch: 523, harmonics: 10, length: 0.45}};
  return Object.entries(kit).every(([id, s]) => roleOf(sketchOf(s)) === id && Object.keys(ROLES).filter(other => roleFit(sketchOf(s), other).fits).length === 1);
})());
check('a sound that fits no role says what to change', roleOf(sketchOf({pitch: 220})) === null && roleFit(sketchOf({pitch: 220}), 'bass').missing.some(m => /lower/.test(m.advice))
  && roleFit(sketchOf({pitch: 220}), 'lead').missing.some(m => /raise/.test(m.advice)));
check('matching tolerates a semitone and names the direction beyond it', matches(sketchOf({pitch: 440}), sketchOf({pitch: 455}), ['pitch']) && !matches(sketchOf({pitch: 440}), sketchOf({pitch: 520}), ['pitch'])
  && differences(sketchOf({pitch: 440}), sketchOf({pitch: 520}), ['pitch'])[0].words.length > 0);
check('matching looks only at the named controls', matches(sketchOf({pitch: 440, level: 0.9}), sketchOf({pitch: 440, level: 0.1}), ['pitch']));

const lessons = SOUND_LESSONS.map(validateSoundLesson);
check('five sound lessons, each requiring the one before', lessons.length === 5 && lessons.every((l, i) => (i === 0 ? l.requires.length === 0 : l.requires.join() === lessons[i - 1].id)));
for (const lesson of lessons) {
  const kinds = lesson.steps.map(s => s.kind);
  check(`${lesson.id}: hear, predict, move, name, match and make in that order`, SOUND_KINDS.every(k => kinds.includes(k)) && kinds.join() === [...kinds].sort((a, b) => SOUND_KINDS.indexOf(a) - SOUND_KINDS.indexOf(b)).join(), kinds);
  check(`${lesson.id}: starts with listening and ends with making`, kinds[0] === 'hear' && kinds.at(-1) === 'make');
  check(`${lesson.id}: at most three controls before the make step`, lesson.steps.every(s => s.kind === 'make' || (s.controls || []).filter(k => k !== 'hold').length <= 3));
  check(`${lesson.id}: the last target of every lesson is found by ear alone or after a check`, lesson.steps.filter(s => s.kind === 'match').every(s => s.targets[0].see !== 'hidden' && s.targets.at(-1).see !== 'shown'));
  check(`${lesson.id}: every picture of every step draws`, lesson.steps.every(s => s.pictures.every(kind => /<svg/.test(picture(kind, s.start, {labels: s.labels})) && /sp-hidden/.test(picture(kind, s.start, {hidden: true})))));
  check(`${lesson.id}: texts are short enough to read beside a picture`, Object.values(lesson.texts).every(t => t.length <= 260), Object.values(lesson.texts).filter(t => t.length > 260));

  let state = startSoundLesson(lesson), progress = readProgress(null), keptEntries = [];
  const send = event => { const r = stepSound(state, event); state = r.state; for (const e of r.effects) { if (e.type === 'record') progress = recordStep(progress, lesson, e.index, e.result, DAY); if (e.type === 'complete') progress = recordComplete(progress, lesson, DAY); if (e.type === 'keep') keptEntries.push(e.entry); } return r.effects; };
  let safe = 0;
  while (!state.complete && safe++ < 200) {
    const step = currentSoundStep(state), index = state.index;
    if (step.kind !== 'name' && step.kind !== 'make') { send({type: 'continue'}); check(`${lesson.id}/${step.id}: Continue waits until the step is done`, state.index === index && !state.complete); }
    if (step.kind === 'hear') send({type: 'played'});
    if (step.kind === 'predict') { send({type: 'answer', answer: step.options.find(o => o.id !== step.answer).id}); check(`${lesson.id}/${step.id}: a wrong prediction still moves on, marked as a miss`, state.stepDone && state.right === false); }
    if (step.kind === 'move') for (const key of step.controls) send({type: 'set', key, value: key === 'hold' ? true : step.goal?.key === key ? (step.goal.range[0] + step.goal.range[1]) / 2 : valueAt(key, 0.8)});
    if (step.kind === 'match') {
      for (let n = 0; n < step.targets.length; n++) {
        const target = currentTarget(state);
        check(`${lesson.id}/${step.id} ${target.name}: seen as declared before a check`, picturesSeen(state) === (target.see === 'shown' ? 'shown' : 'hidden'));
        const said = send({type: 'check'}).find(e => e.type === 'feedback');
        check(`${lesson.id}/${step.id} ${target.name}: the start is not the answer and the miss is explained`, !state.solved && said?.tone === 'miss' && said.text.length > 10, said);
        check(`${lesson.id}/${step.id} ${target.name}: after a check the picture shows unless hidden`, picturesSeen(state) === (target.see === 'hidden' ? 'hidden' : 'shown'));
        if (n === 0) { send({type: 'reveal'}); check(`${lesson.id}/${step.id}: Show me sets the answer`, state.solved && state.revealed && picturesSeen(state) === 'shown'); }
        else { for (const key of step.controls) send({type: 'set', key, value: target.sketch[key]}); send({type: 'check'}); check(`${lesson.id}/${step.id} ${target.name}: the target's own values are accepted`, state.solved); }
        const frozen = state.sketch; send({type: 'set', key: step.controls[0], value: valueAt(step.controls[0], 0.5)});
        check(`${lesson.id}/${step.id} ${target.name}: a solved target is not changed`, state.sketch === frozen);
        if (n + 1 < step.targets.length) send({type: 'next'});
      }
    }
    if (step.kind === 'make') { send({type: 'keep', name: '  Mine  '}); check(`${lesson.id}/${step.id}: keeping yields the sound with its lesson and step`, keptEntries.length === 1 && keptEntries[0].lesson.id === lesson.id && keptEntries[0].step === step.id && state.kept.length === 1); }
    send({type: 'continue'});
  }
  check(`${lesson.id}: the lesson completes and is recorded`, state.complete && progress.lessons[lesson.id]?.completed === DAY, progress.lessons[lesson.id]);
  check(`${lesson.id}: a completed lesson resumes at its start`, resumeIndex(progress, lesson) === 0);
  let skipping = startSoundLesson(lesson, {index: 2});
  skipping = stepSound(skipping, {type: 'skip'}).state;
  check(`${lesson.id}: any step can be skipped`, skipping.index === 3);
}
check('a target the starting sound already matches is refused', throws(() => validateSoundLesson({...SOUND_LESSONS[4], steps: SOUND_LESSONS[4].steps.map(s => (s.id === 'build-low' ? {...s, start: {pitch: 65}} : s))}), /already matched/));
check('a lesson with an unknown control or picture is refused', throws(() => validateSoundLesson({...SOUND_LESSONS[0], steps: SOUND_LESSONS[0].steps.map((s, i) => (i === 2 ? {...s, controls: ['cutoff']} : s))}), /./)
  && throws(() => validateSoundLesson({...SOUND_LESSONS[0], steps: SOUND_LESSONS[0].steps.map((s, i) => (i === 0 ? {...s, pictures: ['scope']} : s))}), /./));

let kept = readKept(null);
check('an empty collection reads as empty', kept.format === KEPT_FORMAT && kept.sounds.length === 0);
const entry = n => ({name: `Sound ${n}`, sketch: sketchOf({pitch: 100 + n}), lesson: {id: 'sound-is-movement', title: 'Sound is movement'}, step: 'first-tone'});
kept = keepSound(keepSound(kept, entry(1), DAY), entry(2), DAY);
check('kept sounds carry name, day, sketch and origin, newest first, with distinct ids', kept.sounds.length === 2 && kept.sounds[0].name === 'Sound 2' && kept.sounds[0].origin.title === 'Sound is movement'
  && kept.sounds[0].day === DAY && kept.sounds[0].id !== kept.sounds[1].id && kept.sounds[0].sketch.pitch === 102);
check('a kept collection survives storage and drops damaged entries', (() => {
  const stored = JSON.parse(JSON.stringify(kept)); stored.sounds.push({id: 'x', name: 'Bad', day: DAY, sketch: {pitch: -1}, origin: {lesson: 'a', title: 'b', step: 'c'}});
  return readKept(stored).sounds.length === 2;
})());
check('removing a sound never reuses its id', (() => { const after = keepSound(removeKept(kept, kept.sounds[0].id), entry(3), DAY); return after.sounds.length === 2 && !kept.sounds.some(s => s.id === after.sounds[0].id); })());
check('a long name is cut and an empty one replaced', keepSound(readKept(null), {...entry(1), name: 'x'.repeat(90)}, DAY).sounds[0].name.length === KEPT_LIMITS.name && keepSound(readKept(null), {...entry(1), name: '  '}, DAY).sounds[0].name === 'Sound');
check('the collection is bounded', (() => { let full = readKept(null); for (let i = 0; i < KEPT_LIMITS.sounds; i++) full = keepSound(full, entry(i % 50), DAY); return throws(() => keepSound(full, entry(1), DAY), /remove one/); })());

for (const name of ['sound-sketch-model.js', 'academy-sound-model.js', 'academy-sound-lessons.js', 'kept-sounds.js', 'sound-pictures.js']) {
  const source = readFileSync(new URL(`../../mia-ui/${name}`, import.meta.url), 'utf8');
  check(`${name} is pure`, !/\b(fetch|XMLHttpRequest|WebSocket|localStorage|document\.|window\.|AudioContext|Date\.now|Math\.random)\b/.test(source));
}

const failed = results.filter(r => !r.ok);
if (json) console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results: failed}, null, 2));
else { for (const r of failed) console.log(`FAIL ${r.name} ${r.detail}`); console.log(`${results.length - failed.length} passed, ${failed.length} failed`); }
process.exit(failed.length ? 1 : 0);
