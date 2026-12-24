// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, icon, preference, remember} from '/ui.js';
import {FALLBACK_SCALES, createNoteState, noteName, chordName, validateLayout, codeLabel} from '/keyboard-model.js';
import {LYNX_V4} from '/lynx-v4-layout.js';
import {bindLayout, musicalKey, keyDiagram, handTonic, playableKeys, paintTonalAxis} from '/keyboard-surface.js';
import {createAudition} from '/keyboard-audition.js';
import {validateLesson, lessonSettings, startLesson, remapLesson, step as advance, currentStep, expected, unreachable, demonstration,
  targetDemonstration, question, replayShows, pictureSeen, continues, nextName, PRACTISED, readProgress, recordStep, recordComplete, resumeIndex, today, placeText} from '/academy-model.js';
import {LESSONS} from '/academy-lessons.js';
import {STAGES, LESSON_PATH, placeOf, lessonAfter, firstUnfinished} from '/academy-path.js';
import {createSoundLessons} from '/academy-sound.js';
import {createRhythmLessons} from '/academy-rhythm.js';
import {createPieceLessons} from '/academy-piece.js';
import {controlOf, describe, soundingOf} from '/pitch-shape.js';
import {SHAPE_PICTURE_MARKUP, phrasePicture} from '/pitch-shape-pictures.js';
import {PHRASE_LIMITS, finishedPhrase, recordLift, recordPress, startRecording} from '/lesson-phrase.js';
import {KEPT_PHRASES} from '/kept-phrases.js';
import {SKILLS, SKILL_LABELS, catalogue, itemId, readSkills, recordGuided, recordCheck, outcomeOf, status, isDue, summary, weakest,
  planSession, helpSession, sessionLesson, exportProgress, importProgress, PRACTICE_ID} from '/academy-practice.js';

const KIND_LABELS = {listen: 'Listen', predict: 'Guess first', move: 'Try it', name: 'Words', imitate: 'Play it', 'by-ear': 'Find it by ear', 'by-name': 'Find it by name', choose: 'Which one?', make: 'Make your own'};
const BUTTON_CHOICES = 4;
const kindOf = step => (step.kind === 'by-ear' && step.cue === 'name' ? 'by-name' : step.kind);
const HANDS = hands => (hands.length > 1 ? 'both hands' : `${hands[0]} hand`);
const HINT_LABELS = {all: 'Hint: the keys to play are outlined.', first: 'Hint: only the first key is outlined.', hand: 'Hint: the finger is named, no key is outlined.', none: 'No hint: play it from memory.'};
const VELOCITY = 80;
// Free play without a lesson uses the first lesson's key (C major, both hands in their default registers).
const FREE_SETTINGS = Object.freeze({mapping: 'lynxtone', root: 0, scale: 'major', left: 3, right: 4, lowerRow: 'off', dynamics: 3});
const button = (glyph, label, action, {cls = '', disabled = false, title = '', value = ''} = {}) =>
  `<button type="button" class="${cls}" data-ac="${action}"${value ? ` data-value="${escape(value)}"` : ''}${disabled ? ' disabled' : ''}${title ? ` title="${escape(title)}"` : ''}>${icon(glyph)}<span class="label-text">${escape(label)}</span></button>`;

export function createAcademy({op}) {
  let container = null, enabled = false, scales = FALLBACK_SCALES, scaleSource = 'fallback', loading = null;
  let layout = LYNX_V4;
  // Lessons are validated once; a lesson that does not validate is listed with its problem and cannot start.
  const lessons = LESSONS.map(raw => { try { return {lesson: validateLesson(raw)}; } catch (error) { return {id: raw?.id || '?', title: raw?.title || raw?.id || 'Lesson', error: error.message}; } });
  let progress = readProgress(preference('academy-progress', null));
  let skills = readSkills(progress.skills);
  const items = catalogue(lessons.filter(e => e.lesson).map(e => e.lesson));
  const itemOf = (lessonId, stepId) => items.find(i => i.id === itemId(lessonId, stepId));
  // The practice session running (its plan, the outcome recorded for each step, a step recorded only once), an inline
  // confirmation waiting (clear or import), and the day: the learner's calendar day, or one a check sets.
  let practice = null, confirming = null, dayOverride = null;
  const day = () => dayOverride || today();
  const save = () => { progress = {...progress, skills}; remember('academy-progress', progress); };
  const labelOf = id => { const entry = entryOf(id), title = entry?.lesson?.title || entry?.title || id, place = placeOf(id); return place ? `${place.number} ${title}` : title; };
  const strandHost = {readProgress: () => progress, writeProgress: next => { progress = next; save(); }, day, labelOf, lessonAfter: id => lessonAfter(id)?.id || null, openLesson,
    redraw: () => { if (openStrand()) { if (enabled) disable(); else release(); } draw(); }};
  const soundLessons = createSoundLessons(strandHost), rhythmLessons = createRhythmLessons(strandHost), pieceLessons = createPieceLessons(strandHost);
  const strands = [soundLessons, rhythmLessons, pieceLessons];
  const pathEntries = new Map([...lessons.map(entry => ({entry, note: entry.lesson && HANDS(entry.lesson.tonal.hands)})),
    ...strands.flatMap(strand => strand.entries.map(entry => ({entry, note: strand.cardNote, strand})))].map(item => [item.entry.lesson?.id || item.entry.id, item]));
  function entryOf(id) { return pathEntries.get(id)?.entry || null; }
  const openStrand = () => strands.find(strand => strand.active) || null;
  let lesson = null, run = null, feedback = {tone: 'info', text: ''}, message = '';
  let settings = {...FREE_SETTINGS}, mapped = null, bound = new Map(), codeToKey = new Map();
  const pressed = new Map();                  // source → switch id
  const marks = new Map();                    // switch id → 'match' | 'miss' | 'played' while held
  const audition = createAudition({gain: preference('keyboard-gain', 0.5)});
  const notes = createNoteState({on: note => audition.on(note, note.at), off: note => audition.off(note)});
  // The running demonstration: its timers, the notes it sounds and the switches it lights; demoLog keeps the last
  // schedule as played (context time at each start) for checks.
  let demo = null, demoLog = [], demoCount = 0, askTimer = null;
  let speaking = false, lastAxis = null, recording = startRecording();
  const now = () => performance.now();

  const calibration = () => (preference('keyboard-calibration', {}) || {})[layout.id] || {};
  // The surface always plays in the current step's settings: a step can name its own key (root, scale, lower row), so
  // the lesson runner maps it through mapFor and the surface follows run.settings.
  function remap() {
    if (run) settings = {...run.settings, dynamics: 3};
    ({mapped, bound, codeToKey} = bindLayout(layout, settings, scales, calibration()));
  }
  const mapFor = value => bindLayout(layout, {...value, dynamics: 3}, scales, calibration()).mapped;
  const begin = (index, seed) => startLesson(lesson, mapped, {seed, index, mapFor});
  // Notes outside the step's scale are the lower keys (a lowered degree): they are spelled with flats (E♭, not D♯),
  // the scale's own notes as the key spells them.
  const pitchClass = key => ((key % 12) + 12) % 12;
  const outOfKey = key => !mapped.scale.steps.includes(pitchClass(key - settings.root));
  const spell = key => noteName(key, mapped.flats || outOfKey(key));

  // ---- Musical keys --------------------------------------------------------------------------------------------
  function enable() {
    if (enabled) return;
    enabled = true;
    document.body.classList.add('musical-keys');
    message = 'Musical keys are on. Press Esc to leave; text fields and shortcuts keep working.';
    paintSurface();
    container?.querySelector('[data-ac-surface]')?.focus({preventScroll: true});
  }
  function disable(text = 'Musical keys are off. All notes were released.') {
    release();
    enabled = false;
    document.body.classList.remove('musical-keys');
    message = text;
    paintSurface();
  }
  // Everything that sounds ends now: held notes, a demonstration and a reading aloud.
  function release() {
    stopDemo();
    stopSpeech();
    for (const note of notes.held) recording = recordLift(recording, {key: note.key, at: now() / 1000});
    const count = notes.panic(now());
    pressed.clear(); marks.clear();
    audition.allOff();
    paintKeys();
    return count;
  }
  function onKeyDown(event) {
    if (!container?.isConnected || !enabled) return;
    const key = musicalKey(event, {codeToKey, mapped});
    if (key.kind === 'escape') { event.preventDefault(); event.stopImmediatePropagation(); disable(); return; }
    if (key.kind === 'meta') { if (notes.held.length) { release(); message = 'Notes released: the Meta key can hide key releases.'; paintStatus(); } return; }
    if (key.kind !== 'key') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (key.repeat) return;
    press(`k:${event.code}`, key.id, key.action, event.timeStamp || now());
  }
  function onKeyUp(event) {
    if (!enabled) return;
    const source = `k:${event.code}`;
    if (!pressed.has(source)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    lift(source, event.timeStamp || now());
  }
  function press(source, id, action, at) {
    // Controls (register, sustain, dynamics) stay with the Keyboard workspace: a lesson keeps its own key and registers.
    if (action.type !== 'note') { message = 'Thumb controls are not used in lessons: the lesson keeps its own key and registers.'; paintStatus(); return; }
    if (demo) stopDemo();                         // playing interrupts a demonstration
    notes.press(source, action.key, VELOCITY, at);
    pressed.set(source, id);
    if (run?.kind === 'make' && !run.complete) record(action.key, at);
    if (run && !run.complete) {
      const held = [...notes.held, ...notes.sustained].map(n => n.key);
      dispatch({type: 'press', key: action.key, held, switch: id});
      marks.set(id, run.judged || 'played');
      run = {...run, judged: null};
    } else marks.set(id, 'played');
    paintKeys();
  }
  function lift(source, at) {
    const id = pressed.get(source), key = mapped.actions.get(id)?.key;
    notes.release(source, at);
    pressed.delete(source);
    if (![...pressed.values()].includes(id)) marks.delete(id);
    if (run?.kind === 'make' && !run.complete) { recording = recordLift(recording, {key, at: at / 1000}); paintPhrase(); }
    paintKeys();
  }
  function record(key, at) {
    const before = recording;
    recording = recordPress(recording, {key, at: at / 1000, velocity: VELOCITY});
    if (recording === before) message = `A phrase holds ${PHRASE_LIMITS.notes} notes or ${PHRASE_LIMITS.seconds} seconds. Keep it or start over.`;
  }
  const onBlur = () => { if (notes.held.length || demo || speaking) { release(); message = 'Focus left the page: all notes were released.'; paintStatus(); } };
  const onVisibility = () => { if (document.hidden) onBlur(); };
  function onPointerDown(event) {
    const node = event.target.closest('[data-kb-key]');
    if (!node || event.button > 0) return;
    const id = node.dataset.kbKey, action = mapped.actions.get(id);
    if (!action) return;
    event.preventDefault();
    node.setPointerCapture?.(event.pointerId);
    press(`p:${event.pointerId}`, id, action, event.timeStamp || now());
  }
  function onPointerUp(event) { const source = `p:${event.pointerId}`; if (pressed.has(source)) lift(source, event.timeStamp || now()); }

  // ---- Demonstrations ------------------------------------------------------------------------------------------
  // Plays a schedule ({at, end, keys, switches} in seconds) through the audition. Each event's notes start and its keys
  // light in the same callback; they end together too. `show: false` plays without lights (a by-ear question).
  function playDemo(schedule, {show = true, onEnd = null} = {}) {
    stopDemo(); stopSpeech();
    notes.panic(now()); pressed.clear(); marks.clear();
    const context = audition.open();
    if (context.state === 'suspended') void context.resume();
    const lead = 0.06, current = {timers: [], sounding: new Map(), lit: new Map(), log: [], show};
    demo = current;
    demoLog = current.log;
    schedule.forEach(event => {
      current.timers.push(setTimeout(() => {
        if (demo !== current) return;
        const started = event.keys.map(key => ({id: `demo${++demoCount}`, key, velocity: event.velocity || VELOCITY}));
        for (const note of started) { audition.on(note); current.sounding.set(note.id, note); }
        if (show) for (const id of event.switches) current.lit.set(id, (current.lit.get(id) || 0) + 1);
        current.log.push({at: audition.context.currentTime, keys: event.keys, switches: show ? event.switches : [], lit: show ? [...current.lit.keys()] : []});
        paintKeys();
        current.timers.push(setTimeout(() => {
          if (demo !== current) return;
          for (const note of started) { audition.off(note); current.sounding.delete(note.id); }
          if (show) for (const id of event.switches) { const n = (current.lit.get(id) || 1) - 1; if (n) current.lit.set(id, n); else current.lit.delete(id); }
          paintKeys();
        }, Math.max(0, (event.end - event.at) * 1000 - 30)));
      }, (event.at + lead) * 1000));
    });
    const length = Math.max(...schedule.map(e => e.end));
    current.timers.push(setTimeout(() => { if (demo !== current) return; stopDemo(); onEnd?.(); }, (length + lead) * 1000 + 60));
    paintStatus();
  }
  function stopDemo() {
    if (!demo) return;
    const current = demo;
    demo = null;
    for (const timer of current.timers) clearTimeout(timer);
    for (const note of current.sounding.values()) audition.off(note);
    current.lit.clear();
    if (container) paintKeys();
  }

  // ---- Reading aloud: only voices that run on this device ------------------------------------------------------
  // The browser's speech synthesis sends text to a cloud service for voices it does not mark localService, so only
  // local voices are offered; without one, the text stays the explanation and the Academy says so.
  const localVoice = () => (globalThis.speechSynthesis?.getVoices?.() || []).find(v => v.localService && /^en/i.test(v.lang))
    || (globalThis.speechSynthesis?.getVoices?.() || []).find(v => v.localService) || null;
  function speak(text) {
    const voice = localVoice();
    if (!voice) return;
    stopDemo(); stopSpeech();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice; utterance.lang = voice.lang; utterance.rate = 0.95;
    utterance.onend = utterance.onerror = () => { speaking = false; paintRunner(); };
    speaking = true;
    globalThis.speechSynthesis.speak(utterance);
    paintRunner();
  }
  function stopSpeech() {
    if (!speaking) return;
    speaking = false;
    globalThis.speechSynthesis?.cancel();
    paintRunner();
  }

  // ---- The pitch picture ---------------------------------------------------------------------------------------
  const homeKey = picture => 12 * (settings[picture.from] + 1) + settings.root;
  function switchOf(key, hand) {
    const found = [...mapped.actions].filter(([, action]) => action.type === 'note' && action.key === key);
    return (found.find(([, action]) => action.hand === hand) || found[0])?.[0];
  }
  function playPicture() {
    const picture = pictureSeen(run), home = homeKey(picture), beat = 60 / lesson.tempo;
    playDemo(soundingOf(picture.shape).map(({tones, at, beats, velocity}) => {
      const keys = tones.map(tone => home + tone).filter(key => key < 128);
      return {at: at * beat, end: (at + beats) * beat, keys, switches: keys.map(key => switchOf(key, picture.from)).filter(Boolean), velocity};
    }));
  }
  function picturesMarkup() {
    const picture = run && pictureSeen(run);
    if (!picture) return '';
    const labels = (currentStep(run).terms || []).map(t => t.term);
    return picture.kinds.map(kind => `<div class="as-picture" data-ac-picture="${kind}">${SHAPE_PICTURE_MARKUP[kind](picture.shape, {root: settings.root, labels})}</div>`).join('');
  }
  function paintPictures() {
    const host = container?.querySelector('[data-ac-pictures]');
    if (host && run) { host.innerHTML = picturesMarkup(); paintSounding(); }
  }
  function paintSounding() {
    const host = container?.querySelector('[data-ac-pictures]'), picture = host && run && !run.complete ? pictureSeen(run) : null;
    if (!picture) return;
    const home = homeKey(picture), keys = [...(demo?.show ? demo.sounding.values() : []), ...notes.held].map(note => note.key - home);
    for (const node of host.querySelectorAll('[data-ps-tone], [data-ps-rung], [data-ps-wave]')) node.classList.toggle('now', keys.includes(Number(node.dataset.psTone ?? node.dataset.psRung ?? node.dataset.psWave)));
  }
  function controlMarkup(key) {
    const {label, values, format} = controlOf(run.shape, key), value = run.shape[key], text = value === null ? '' : format(value);
    if (values.length <= BUTTON_CHOICES) return `<div class="as-choice" role="group" aria-label="${escape(label)}"><span class="as-control-name">${escape(label)}</span>
      ${values.map((v, i) => `<button type="button" data-ac="shape" data-control="${key}" data-value="${i}" aria-pressed="${v === value}">${escape(format(v))}</button>`).join('')}</div>`;
    return `<label class="as-control"><span class="as-control-name">${escape(label)}</span>
      <input type="range" min="0" max="${values.length - 1}" step="1" value="${values.indexOf(value)}" data-ac-control="${key}" aria-valuetext="${escape(text)}"><output>${escape(text)}</output></label>`;
  }
  function setShape(key, index) {
    const {values, format} = controlOf(run.shape, key), before = run;
    const result = advance(run, {type: 'set', key, value: values[index]});
    run = result.state;
    if (run.shape === before.shape) return;
    for (const effect of result.effects) feedback = {tone: effect.tone, text: effect.text};
    const input = container.querySelector(`[data-ac-control="${key}"]`);
    if (input) { input.setAttribute('aria-valuetext', format(run.shape[key])); input.parentElement.querySelector('output').textContent = format(run.shape[key]); }
    for (const node of container.querySelectorAll(`[data-ac=shape][data-control="${key}"]`)) node.setAttribute('aria-pressed', String(Number(node.dataset.value) === index));
    container.querySelector('[data-ac-shape-words]').textContent = describe(run.shape);
    paintPictures(); paintFeedback();
    if (run.stepDone !== before.stepDone) container.querySelector('[data-ac-actions]').innerHTML = actionsMarkup();
    playPicture();
  }

  // ---- The learner's own phrase --------------------------------------------------------------------------------
  const phrase = () => finishedPhrase(recording);
  const phraseMarkup = () => (phrase().notes.length ? phrasePicture(phrase()) : '<p class="quiet" data-ac-phrase-empty>Play something: it appears here</p>');
  function paintPhrase() {
    const host = container?.querySelector('[data-ac-phrase]');
    if (!host) return;
    host.innerHTML = phraseMarkup();
    for (const node of container.querySelectorAll('[data-ac=play-phrase], [data-ac=clear-phrase], [data-ac=keep]')) node.disabled = !phrase().notes.length;
  }
  const playPhrase = () => playDemo(phrase().notes.map(({key, at, seconds, velocity}) => ({at, end: at + seconds, keys: [key], switches: [switchOf(key, 'right')].filter(Boolean), velocity})));
  const keptPhrases = () => KEPT_PHRASES.read(preference(KEPT_PHRASES.preference, null));
  function keepPhrase(entry) {
    try { remember(KEPT_PHRASES.preference, KEPT_PHRASES.keep(keptPhrases(), entry, day())); }
    catch (error) { feedback = {tone: 'miss', text: error.message}; }
  }

  // ---- Lessons -------------------------------------------------------------------------------------------------
  function openLesson(id, options) {
    const {strand} = pathEntries.get(id) || {}, leaving = openStrand();
    if (leaving && leaving !== strand) leaving.leave();
    if (!strand) { open(id, options); return; }
    if (run) leave();
    strand.open(id, options);
    container?.querySelector('[data-as-step] h2')?.focus({preventScroll: true});
  }
  function open(id, {restart = false} = {}) {
    const entry = lessons.find(l => l.lesson?.id === id);
    if (!entry) return;
    practice = null;
    startRun(entry.lesson, restart ? 0 : resumeIndex(progress, entry.lesson));
  }
  function startRun(value, index) {
    release();
    lesson = value; run = null; confirming = null;
    settings = {...lessonSettings(lesson), dynamics: 3};
    remap();
    run = begin(index, Date.now() >>> 0);
    recording = startRecording();
    remap();
    feedback = {tone: 'info', text: run.index ? `Continuing at step ${run.index + 1} of ${lesson.steps.length}.` : ''};
    if (!enabled) enable();
    draw();
    container?.querySelector('[data-ac-step] h2')?.focus({preventScroll: true});
  }
  // A practice session: the plan becomes a lesson run by the same runner. `planned` defaults to today's plan.
  function startPractice(planned = planSession(skills, items, day())) {
    if (!planned.length) return;
    let value;
    try { value = validateLesson(sessionLesson(planned, {title: planned[0].mode === 'help' ? 'Going over the missed ones' : 'Practice'})); }
    catch (error) { message = `Practice cannot start: ${error.message}`; paintStatus(); return; }
    practice = {planned, outcomes: new Array(planned.length).fill(null)};
    startRun(value, 0);
  }
  function leave() {
    release();
    lesson = null; run = null; practice = null; feedback = {tone: 'info', text: ''};
    settings = {...FREE_SETTINGS};
    remap();
    draw();
  }
  function dispatch(event) {
    if (!run) return;
    const before = run.index;
    const result = advance(run, event);
    run = result.state;
    for (const effect of result.effects) {
      if (effect.type === 'feedback') feedback = {tone: effect.tone, text: effect.text};
      if (effect.type === 'keep') keepPhrase(effect.entry);
      if (effect.type === 'step-done' && practice) {
        // A practice check is recorded once: practising a step again afterwards is extra practice, not a second check.
        const planned = practice.planned[before];
        if (planned && !practice.outcomes[before]) {
          const outcome = outcomeOf(planned, effect.result);
          practice.outcomes[before] = outcome || {skipped: true};
          if (outcome) { skills = recordCheck(skills, planned.item, outcome, day(), planned.root); save(); }
        }
      } else if (effect.type === 'step-done') {
        progress = recordStep(progress, lesson, before, effect.result, day());
        const item = itemOf(lesson.id, effect.result.step);
        if (item && !effect.result.skipped) skills = recordGuided(skills, item, day());
        save();
      }
      if (effect.type === 'complete' && practice) feedback = {tone: 'good', text: 'Practice done.'};
      else if (effect.type === 'complete') { progress = recordComplete(progress, lesson, day()); save(); feedback = {tone: 'good', text: `Lesson complete: ${lesson.title}.`}; }
    }
    if (run.index !== before) {
      // A step in another key: every note ends before the surface plays in the new mapping.
      if (run.settings.root !== settings.root || run.settings.scale !== settings.scale || run.settings.lowerRow !== settings.lowerRow) release();
      stopDemo(); stopSpeech(); marks.clear(); recording = startRecording(); feedback = {tone: 'info', text: ''}; draw();
      container?.querySelector('[data-ac-step] h2')?.focus({preventScroll: true});
      return;
    }
    // An answer that moved to the next question plays it after a short pause (the last press is still heard). A
    // question by name needs no playing: its name is shown at once.
    if (['press', 'answer'].includes(event.type) && ['by-ear', 'choose'].includes(run.kind) && !run.stepDone && !run.asked && run.question > 0 && run.results.length === run.question) {
      clearTimeout(askTimer);
      askTimer = setTimeout(() => { if (['by-ear', 'choose'].includes(run?.kind) && !run.asked && !run.stepDone && container) ask(); }, 900);
    }
    paintRunner();
  }
  // Plays the current question of a by-ear or choose step: nothing is lit unless its answer was revealed.
  function ask() {
    const events = run && question(run);
    if (!events || unreachable(run).length) return;
    playDemo(demonstration(events, run.mapped, run.hand, lesson.tempo).schedule, {show: run.revealed});
    run = advance(run, {type: 'ask'}).state;
    paintRunner();
  }
  function listen() {
    if (!run) return;
    const s = currentStep(run);
    if (run.demo) { playDemo(run.demo.schedule, {onEnd: () => dispatch({type: 'demo-played'})}); return; }
    if (run.kind === 'imitate') {
      // Hearing the target again lights its keys only while the hint still shows keys (replayShows).
      const show = replayShows(run);
      run = advance(run, {type: 'replay'}).state;
      playDemo(demonstration(targetDemonstration(s.target), run.mapped, run.hand, lesson.tempo).schedule, {show});
    }
  }
  // The notes a by-name question asks for, by letter and octave ("C4", or "C4 E4 G4" for a sequence or chord).
  const targetNames = target => target.keys.map(part => part.map(spell).join(' + ')).join(' ');
  // What a target's match rule accepts, in words (shown with the hint), or ''.
  const MATCH_TEXT = {chord: 'Any octave, order or hand of these notes counts.', 'root-position': 'Any octave or order counts, with the chord\'s root as the lowest note.'};
  const targetWhat = target => (target?.kind === 'sequence' ? (target.parts.some(p => p.length > 1) ? 'chords' : 'notes') : target?.parts[0].length > 1 ? 'chord' : 'note');

  // ---- Drawing -------------------------------------------------------------------------------------------------
  const degreeText = action => `${action.altered ? '♭' : ''}${action.degree}`;
  const keyOf = id => layout.keys.find(k => k.id === id);
  const hostKey = id => { const code = bound.get(id); return code ? codeLabel(code) : 'no readable key'; };
  function diagram() {
    return keyDiagram({layout, mapped, bound,
      labels: (k, action) => action?.type === 'note' ? [degreeText(action), spell(action.key)] : ['', ''],
      name: (k, action) => `${action?.type === 'note' ? `Degree ${degreeText(action)}, ${spell(action.key)}` : action ? 'Thumb control (not used in lessons)' : 'Unassigned'}; ${placeText(k) || `switch ${k.label}`}; key ${hostKey(k.id)}`,
      // Every key carries the three state marks; only the state classes show them, so a state change repaints classes
      // and never replaces a key a pointer is holding.
      marks: (k, {x, y, w, h}) => `<rect class="ac-mark-expect" x="${x - 3}" y="${y - 3}" width="${w + 6}" height="${h + 6}" rx="8"/>
        <circle class="ac-mark-demo" cx="${x + w - 8}" cy="${y + 9}" r="4.5"/>
        <path class="ac-mark-match" d="M${x + 5} ${y + 10}l3 3 6-6"/><path class="ac-mark-miss" d="M${x + 5} ${y + 5}l7 7m0-7-7 7"/>`,
      handLabel: hand => ` · home ${handTonic(settings, mapped, hand)}`,
      label: `${layout.name} for lessons`});
  }
  function paintKeys() {
    if (!container) return;
    const want = run ? expected(run) : {switches: []};
    const shown = new Set(want.switches), lit = demo?.lit || new Map();
    const allowed = run?.kind === 'make' ? new Set(run.allowed) : null;
    for (const node of container.querySelectorAll('[data-ac-surface] [data-kb-key]')) {
      const id = node.dataset.kbKey, mark = marks.get(id);
      node.classList.toggle('ac-demo', lit.has(id));
      node.classList.toggle('ac-expect', shown.has(id));
      node.classList.toggle('held', [...pressed.values()].includes(id));
      node.classList.toggle('ac-match', mark === 'match');
      node.classList.toggle('ac-miss', mark === 'miss');
      node.classList.toggle('ac-quiet', Boolean(allowed && mapped.actions.get(id)?.type === 'note' && !allowed.has(id)));
    }
    paintAxis(want.switches);
    paintSounding();
    paintStatus();
  }
  const axisHand = () => {
    const s = run && !run.complete ? currentStep(run) : null;
    const hands = lesson?.tonal.hands || ['left', 'right'];
    return s?.hand || s?.target?.hand || (hands.includes('right') ? 'right' : hands[0]);
  };
  const answerCuesShown = () => !run || run.complete || run.stepDone
    || (['by-ear', 'choose'].includes(run.kind) ? run.revealed : run.kind === 'predict' ? run.chosen !== null : run.kind !== 'imitate' || run.hint < 2);
  function axisStates(expectedSwitches) {
    const played = {match: [], miss: [], played: []};
    for (const note of notes.held) played[marks.get(pressed.get(note.source)) || 'played'].push(note.key);
    return {demo: demo?.show ? [...demo.sounding.values()].map(n => n.key) : [],
      expect: expectedSwitches.map(id => mapped.actions.get(id)?.key).filter(Number.isInteger), ...played};
  }
  function paintAxis(expectedSwitches) {
    const host = container?.querySelector('[data-ac-axis]');
    if (!host) return;
    lastAxis = paintTonalAxis(host, {mapped, settings, hand: axisHand(), name: spell, states: axisStates(expectedSwitches), cues: answerCuesShown(),
      chord: keys => chordName(keys, mapped.flats || keys.some(outOfKey)), label: 'Where the notes sit in pitch'});
  }
  function paintStatus() {
    const box = container?.querySelector('[data-ac-status]');
    if (!box) return;
    const keys = [...notes.held, ...notes.sustained].map(n => n.key).sort((a, b) => a - b);
    const names = [...new Set(keys)].map(spell), chord = chordName(keys, mapped.flats || keys.some(outOfKey));
    box.innerHTML = `<span class="kb-held" data-ac-held>${escape(names.length ? names.join(' ') : 'No notes held')}${chord ? ` · <strong data-ac-chord>${escape(chord)}</strong>` : ''}</span>
      ${demo ? `<span class="badge" data-ac-demo-badge>${icon('play')} ${demo.show ? 'Demonstration' : 'Listen'}</span>` : ''}`;
    const note = container.querySelector('[data-ac-message]');
    if (note) note.textContent = message;
  }
  function surfaceView() {
    return `<section class="surface ac-surface ${enabled ? 'enabled' : ''}" aria-label="Your keyboard">
      <div class="kb-toolbar" role="toolbar" aria-label="Keyboard">
        ${button('keys', enabled ? 'Musical keys on' : 'Musical keys', 'toggle', {cls: enabled ? 'primary' : '', title: enabled ? 'Esc leaves musical keys' : 'Play notes from your keyboard'})}
        ${button('silence', 'All notes off', 'panic', {title: 'Stop every note, the demonstration and reading aloud'})}
        <span class="toolbar-divider"></span>
        <span class="kb-device" title="${escape(layout.origin || '')}">${icon('keys')}<span class="label-text" data-ac-layout>LYNXtone · ${escape(layout.name)}</span></span>
        <span class="quiet">${escape(mapped.scale.name)} from ${escape(noteName(12 * (settings.right + 1) + settings.root, mapped.flats).replace(/\d+$/, ''))} · reference tone</span>
      </div>
      ${playableKeys({diagram: diagram(), classes: 'ac-keys', attrs: `tabindex="0" data-ac-surface aria-label="Musical keyboard: ${escape(layout.name)}"`, axisAttrs: 'data-ac-axis'})}
      <ul class="ac-legend" aria-label="What the marks mean">
        <li><svg viewBox="0 0 14 14" aria-hidden="true"><circle class="ac-mark-demo" cx="7" cy="7" r="4.5"/></svg>Sounding in a demonstration</li>
        <li><svg viewBox="0 0 14 14" aria-hidden="true"><rect class="ac-mark-expect" x="1.5" y="1.5" width="11" height="11" rx="3"/></svg>Play this now</li>
        <li><svg viewBox="0 0 14 14" aria-hidden="true"><path class="ac-mark-match" d="M2 7l3 3 7-7"/></svg>You played the right note</li>
        <li><svg viewBox="0 0 14 14" aria-hidden="true"><path class="ac-mark-miss" d="M3 3l8 8m0-8-8 8"/></svg>Another note</li>
        <li><span class="ac-legend-text">1–8</span>Scale step from home; the letter name is below it</li>
      </ul>
      <div class="kb-foot"><div class="kb-status tools" data-ac-status></div></div>
      <p role="status" class="muted" data-ac-message></p></section>`;
  }
  function paintSurface() {
    const host = container?.querySelector('[data-ac-surface-host]');
    if (!host) return;
    host.innerHTML = surfaceView();
    paintKeys();
  }

  const recordOf = lesson => { const record = progress.lessons[lesson.id]; return record?.version === lesson.version ? record : null; };
  const finished = id => { const value = entryOf(id)?.lesson; return !value || Boolean(recordOf(value)?.completed); };
  function lessonRow({id, number}, next) {
    const {entry, note} = pathEntries.get(id);
    const heading = value => `<span class="ac-number">${number}</span><div class="ac-lesson-text"><h4>${escape(value.title)}</h4>`;
    if (entry.error) return `<li class="ac-lesson" data-ac-lesson="${escape(id)}">${heading(entry)}<p class="take-warning">This lesson cannot be used: ${escape(entry.error)}</p></div></li>`;
    const l = entry.lesson, record = recordOf(l), earlier = progress.lessons[l.id], cls = id === next ? 'primary' : '';
    const state = record?.completed ? `Completed ${record.completed}` : record?.reached ? `At step ${record.reached + 1} of ${l.steps.length}` : 'Not started';
    const action = record?.completed ? button('restart', 'Start again', 'restart', {value: id}) : record?.reached
      ? `${button('play', 'Continue', 'start', {value: id, cls})}${button('restart', 'Start again', 'restart', {value: id})}` : button('play', 'Start', 'start', {value: id, cls});
    return `<li class="ac-lesson" data-ac-lesson="${escape(id)}"${id === next ? ' aria-current="step"' : ''}>${heading(l)}<p>${escape(l.summary)}</p>
      <p class="quiet"><span class="badge ${record?.completed ? 'good' : ''}" data-ac-lesson-state>${escape(state)}</span> ${l.steps.length} steps · ${escape(note)}${earlier && !record ? ` · earlier progress is from version ${earlier.version}` : ''}</p></div>
      <div class="tools">${action}</div></li>`;
  }
  const STAGE_DOCS = {sound: 'academy.sound', rhythm: 'academy.rhythm', melody: 'academy.piece', hands: 'academy.keys', intervals: 'academy.keys', chords: 'academy.keys', piece: 'academy.piece', 'deeper-rhythm': 'academy.rhythm'};
  const plannedView = titles => (titles.length ? `<p class="ac-planned quiet" data-ac-planned><span class="badge">Not written yet</span> ${titles.map(escape).join(' · ')}</p>` : '');
  function stageView(stage, index, next) {
    const rows = LESSON_PATH.filter(place => place.stage === stage.id);
    const done = rows.length ? `<span class="quiet" data-ac-stage-done>${rows.filter(({id}) => finished(id)).length} of ${rows.length}</span>` : '';
    return `<section class="surface ac-stage${rows.length ? '' : ' later'}" data-ac-stage="${stage.id}" aria-label="${index + 1} ${escape(stage.title)}">
      <h3 data-doc="${STAGE_DOCS[stage.id] || 'academy.path'}"><span class="ac-number">${index + 1}</span> <span>${escape(stage.title)} <span class="quiet ac-aim">${escape(stage.aim)}</span></span> ${done}</h3>
      ${rows.length ? `<ol class="ac-path">${rows.map(place => lessonRow(place, next)).join('')}</ol>` : ''}${plannedView(stage.planned)}</section>`;
  }
  // ---- Practice and progress ------------------------------------------------------------------------------------
  const ROOT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  const REASONS = {due: 'Due today', review: 'Coming back to it', neighbour: 'Mixed in from the same lesson', again: 'Again, with help'};
  const longDay = value => new Date(`${value}T12:00:00`).toLocaleDateString(undefined, {weekday: 'short', day: 'numeric', month: 'short'});
  function practiceLine(planned) {
    if (!planned) return '';
    const away = planned.root !== planned.item.root;
    const how = planned.mode === 'recall' ? 'From memory: a slip brings one hint back.' : planned.mode === 'fade' || planned.mode === 'help'
      ? 'With help: every key outlined at first, then fewer.' : 'Answer on the first try; replay as often as you like.';
    return `<p class="quiet ac-practice-line" data-ac-practice-reason="${escape(planned.reason)}" data-ac-practice-root="${planned.root}">
      <span class="badge">${escape(REASONS[planned.reason] || '')}</span> <span class="badge">${escape(SKILL_LABELS[planned.item.skill])}</span>
      ${away ? `<span class="badge" data-ac-transfer>In a new key: ${escape(ROOT_NAMES[planned.root])}</span>` : ''} ${escape(how)}</p>`;
  }
  function practiceDoneView() {
    const rows = practice.planned.map((p, n) => {
      const o = practice.outcomes[n], r = skills[p.item.id];
      const result = !o ? 'Not done' : o.skipped ? 'Skipped' : o.help ? 'Done with help'
        : o.ok ? (o.of ? `Done: ${o.got} of ${o.of} on the first try` : 'Done from memory') : (o.of ? `Not yet: ${o.got} of ${o.of} on the first try` : 'Not yet from memory');
      return `<li data-ac-practice-result="${escape(p.item.id)}" data-ok="${o?.ok ? 'yes' : 'no'}"><strong>${escape(p.item.step.title || p.item.lesson.title)}</strong>
        <span class="quiet">${escape(p.item.lesson.title)} · ${escape(SKILL_LABELS[p.item.skill])}${p.root !== p.item.root ? ` · in ${escape(ROOT_NAMES[p.root])}` : ''}</span>
        <span class="${o?.ok ? 'good' : ''}">${escape(result)}${r?.due ? ` · next ${escape(longDay(r.due))}` : ''}</span></li>`;
    }).join('');
    const missed = practice.planned.filter((p, n) => practice.outcomes[n] && !practice.outcomes[n].ok && !practice.outcomes[n].help && !practice.outcomes[n].skipped);
    return `<section class="surface ac-step" data-ac-step="complete" data-ac-practice-done aria-label="Practice done"><p class="eyebrow">${escape(lesson.title)}</p><h2 tabindex="-1">Practice done</h2>
      <p>Each item comes back on its own day: sooner when it needed help, later each time it comes from memory. A missed day changes nothing; the items simply wait.</p>
      <ul class="ac-results">${rows}</ul>
      <div class="tools">${missed.length && practice.planned[0].mode !== 'help' ? button('restart', `Go over the ${missed.length === 1 ? 'missed one' : `${missed.length} missed ones`} with help`, 'practise-help', {cls: 'primary'}) : ''}
        ${button('close', 'Back to lessons', 'leave', {cls: missed.length ? '' : 'primary'})}</div>
      <p role="status" class="ac-feedback good" data-ac-feedback>${escape(feedback.text)}</p></section>`;
  }
  function practicePanel() {
    const today_ = day(), plan = planSession(skills, items, today_);
    const met = items.filter(i => skills[i.id]);
    const due = met.filter(i => isDue(skills[i.id], today_));
    const next = met.map(i => skills[i.id].due).filter(d => d && d > today_).sort()[0];
    const lines = summary(skills, items, today_);
    const first = lessons.find(e => e.lesson)?.lesson;
    const head = !met.length ? `<p data-ac-due="0">Nothing to practise yet. Finish a step of <strong>${escape(first ? labelOf(first.id) : 'a lesson')}</strong> and it comes back here the next day.</p>`
      : due.length ? `<p data-ac-due="${due.length}"><strong>${due.length} due today.</strong> A session takes up to ${plan.length}, mixed with neighbours and older ones; the rest wait for the next.</p>`
      : `<p data-ac-due="0">Nothing due today${next ? `; next on ${escape(longDay(next))}` : ''}. You can practise anyway: it counts, without moving anything sooner.</p>`;
    const table = met.length ? `<div class="ac-skills-wrap" tabindex="0" role="region" aria-label="Practice progress by skill"><table class="ac-skills" data-ac-skills><caption class="quiet">Learned: played or named without help on two different days. Counts, not scores.</caption>
      <thead><tr><th scope="col">Skill</th><th scope="col">Learned</th><th scope="col">Learning</th><th scope="col">With help only</th><th scope="col">Slipping</th><th scope="col">Due</th><th scope="col">In a new key</th></tr></thead>
      <tbody>${SKILLS.map(k => { const l = lines[k]; return `<tr data-ac-skill="${k}"><th scope="row">${escape(SKILL_LABELS[k])}</th><td>${l.learned}</td><td>${l.learning}</td><td>${l.guided}</td><td>${l.slipping}</td><td>${l.due}</td><td>${l.transferred}</td></tr>`; }).join('')}</tbody></table></div>
      <p class="quiet">Of ${items.length} items in the lessons, ${met.length} met so far. An item not met yet is not counted as unknown.</p>` : '';
    const weak = weakest(skills, items);
    const weakList = weak.length ? `<p class="quiet" data-ac-weak>Comes back more often: ${weak.map(i => `${escape(i.step.title || i.step.id)} (${escape(i.lesson.title)}${status(skills[i.id]) === 'slipping' ? ', slipping' : ''})`).join(', ')}.</p>` : '';
    const confirm = confirming === 'clear' ? `<div class="take-warning" role="alert" data-ac-confirm="clear">Clear all Academy progress in this browser? Lessons start from the beginning and practice from nothing.
        <div class="tools">${button('delete', 'Clear progress', 'confirm', {cls: 'danger'})}${button('close', 'Keep it', 'cancel')}</div></div>`
      : confirming?.kind === 'import' ? `<div class="take-warning" role="alert" data-ac-confirm="import">Replace this browser's Academy progress with the file's (${Object.keys(confirming.progress.lessons).length} lessons, ${Object.keys(confirming.progress.skills).length} practice items, exported ${escape(confirming.exported || 'on an unknown day')})?
        <div class="tools">${button('import', 'Replace progress', 'confirm', {cls: 'primary'})}${button('close', 'Keep mine', 'cancel')}</div></div>` : '';
    return `<section class="surface ac-practice" data-ac-practice aria-label="Practice"><h3>Practice</h3>${head}
      <div class="tools">${button('play', due.length ? 'Practise now' : 'Practise anyway', 'practise', {cls: due.length ? 'primary' : '', disabled: !met.length})}</div>
      ${table}${weakList}
      <div class="tools ac-progress-tools">${button('export', 'Export progress', 'export', {title: 'Save this browser\'s Academy progress to a file'})}
        ${button('import', 'Import progress', 'import', {title: 'Replace this browser\'s Academy progress with an exported file (asked first)'})}
        <input type="file" accept="application/json,.json" hidden data-ac-import-file aria-label="Exported Academy progress file">
        ${button('delete', 'Clear progress', 'clear', {disabled: !met.length && !Object.keys(progress.lessons).length})}</div>${confirm}</section>`;
  }
  function overview() {
    const next = firstUnfinished(finished)?.id || null, due = items.filter(i => skills[i.id] && isDue(skills[i.id], day())).length;
    const resume = next && Object.keys(progress.lessons).length ? button('play', `Continue with ${labelOf(next)}`, 'continue-path', {value: next, cls: 'primary'}) : '';
    const practise = due ? button('restart', `Practise ${due} due`, 'practise-due') : '';
    return `<section class="ac-overview" aria-label="Lessons"><div class="ac-intro"><h2 data-doc="academy.method">Learn by ear, eye and hand</h2>
      ${resume || practise ? `<div class="tools">${resume}${practise}</div>` : ''}</div>
      ${STAGES.map((stage, index) => stageView(stage, index, next)).join('')}
      ${practicePanel()}</section>`;
  }
  const optionsMarkup = (s, stateOf, disabled) => `<div class="tools ac-options" role="group" aria-label="Your answer">${s.options.map(o =>
    `<button type="button" class="ac-option ${stateOf(o)}" data-ac="answer" data-value="${escape(o.id)}"${disabled ? ' disabled' : ''} aria-pressed="${run.chosen === o.id}">${escape(o.label)}</button>`).join('')}</div>`;
  const PLAIN_BODIES = {
    predict: s => `${optionsMarkup(s, o => (run.chosen === null ? '' : o.id === s.answer ? 'good' : o.id === run.chosen ? 'miss' : ''), run.chosen !== null)}
      ${run.chosen === null ? '' : `<p class="ac-explain" data-ac-reveal>${escape(lesson.texts[s.reveal])}</p>`}`,
    name: s => `<dl class="as-terms" data-ac-terms>${s.terms.map(t => `<div><dt>${escape(t.term)}</dt><dd>${escape(lesson.texts[t.text])}</dd></div>`).join('')}</dl>`,
    move: s => `<div class="as-controls" data-ac-controls>${s.controls.map(controlMarkup).join('')}</div><p class="quiet" aria-live="polite" data-ac-shape-words>${escape(describe(run.shape))}</p>`,
    make: () => `<div class="ac-phrase" data-ac-phrase>${phraseMarkup()}</div>
      <div class="tools as-keep"><label>Name <input type="text" maxlength="40" data-ac-keep-name value="${escape(nextName(run))}"></label>
      ${button('keep', 'Keep this phrase', 'keep', {cls: 'primary', disabled: !phrase().notes.length})}<span class="quiet" data-ac-kept>${run.kept.length ? `Kept: ${escape(run.kept.join(', '))}` : ''}</span></div>`,
  };
  const PLAIN_ACTIONS = {
    listen: blocked => button('play', run.heard ? 'Listen again' : 'Listen', 'listen', {cls: run.heard ? '' : 'primary', disabled: blocked}),
    predict: blocked => (run.chosen === null ? '' : button('play', 'Listen again', 'listen', {disabled: blocked})),
    name: () => (pictureSeen(run) ? button('play', 'Hear it', 'play-picture') : ''),
    move: () => button('play', 'Hear it', 'play-picture'),
    make: () => `${button('play', 'Play it back', 'play-phrase', {disabled: !phrase().notes.length})}${button('restart', 'Start over', 'clear-phrase', {disabled: !phrase().notes.length})}`,
  };
  function actionsMarkup(actions = PLAIN_ACTIONS[run.kind](Boolean(unreachable(run).length))) {
    const voice = localVoice(), blocked = unreachable(run).length, ready = continues(run) && !(blocked && !run.stepDone), last = run.index + 1 >= lesson.steps.length;
    return `${actions}
        ${voice ? button(speaking ? 'stop' : 'spoken', speaking ? 'Stop reading' : 'Read aloud', speaking ? 'stop-speech' : 'speak', {title: `Read the explanation with ${voice.name}, a voice on this device`}) : ''}
        ${button('end', last ? 'Finish lesson' : 'Continue', 'continue', {cls: ready ? 'primary' : '', disabled: !ready})}
        ${ready ? '' : button('end', 'Skip this step', 'skip')}
        ${button('close', 'Leave lesson', 'leave')}`;
  }
  function completeView() {
    const after = lessonAfter(lesson.id)?.id, kept = KEPT_PHRASES.itemsOf(keptPhrases()).filter(item => item.origin.lesson === lesson.id);
    return `<section class="surface ac-step" data-ac-step="complete" aria-label="Lesson complete"><p class="eyebrow">${escape(labelOf(lesson.id))}</p><h2 tabindex="-1">Lesson complete</h2>
        <p class="ac-explain" data-ac-complete-text>${escape(lesson.texts.complete || '')}</p>
        ${kept.length ? `<p data-ac-complete-kept>Kept from this lesson: ${kept.map(item => escape(item.name)).join(', ')}. You will find it in the Lab, under From lessons.</p>` : ''}
        <p class="quiet">The playing and listening steps come back in Practice from tomorrow.</p>
        <div class="tools">${after ? button('end', `Next: ${labelOf(after)}`, 'next-lesson', {value: after, cls: 'primary'}) : ''}${button('restart', 'Start again', 'restart', {value: lesson.id})}${button('close', 'Back to lessons', 'leave', {cls: after ? '' : 'primary'})}</div>
        <p role="status" class="ac-feedback good" data-ac-feedback>${escape(feedback.text)}</p></section>`;
  }
  function runnerView() {
    if (run.complete) return practice ? practiceDoneView() : completeView();
    const s = currentStep(run), total = lesson.steps.length, blocked = unreachable(run);
    const want = expected(run);
    const nextKey = keyOf(want.next[0]);
    const unbound = want.switches.filter(id => !bound.has(id));
    const text = lesson.texts[s.explain];
    let actions = '', status = '';
    const again = run.stepDone && PRACTISED.includes(run.kind) ? button('restart', 'Practise again', 'again', {title: 'Repeat this step from its start; the lesson waits'}) : '';
    if (run.kind === 'imitate') {
      actions = `${button('play', 'Hear it', 'listen', {disabled: Boolean(blocked.length), title: replayShows(run) ? 'Play it again with its keys lit' : 'Play it again; no key is lit at this hint level'})}${again}`;
      status = `<p class="ac-hint" data-ac-hint="${escape(want.hint || '')}">${escape(HINT_LABELS[want.hint] || '')}${want.hint === 'hand' && nextKey ? ` Next: <strong>${escape(placeText(nextKey))}</strong>.` : ''}</p>
        ${MATCH_TEXT[run.target.match] ? `<p class="quiet" data-ac-match="${escape(run.target.match)}">${escape(MATCH_TEXT[run.target.match])}</p>` : ''}
        <p class="quiet" data-ac-reps>${run.reps} of ${s.repeat} done${s.repeat > 1 ? `${run.firstTries ? ` · ${run.firstTries} without a slip` : ''}` : ''}</p>`;
    }
    if (run.kind === 'by-ear' && s.cue === 'name') {
      actions = `${run.stepDone ? '' : button('preview', 'Show the answer', 'reveal', {disabled: run.tries < 1 || run.revealed || Boolean(blocked.length)})}${again}`;
      status = `${run.stepDone || blocked.length ? '' : `<p class="ac-prompt" data-ac-prompt>Find <strong>${escape(targetNames(run.target))}</strong></p>`}
        <p class="quiet" data-ac-question>${run.stepDone ? `${s.count} of ${s.count}` : `Note ${run.question + 1} of ${s.count}`} · ${run.firstTries} found by name on the first try</p>`;
    } else if (run.kind === 'by-ear') {
      const what = targetWhat(run.target);
      actions = `${button('play', run.asked || run.question ? 'Play it again' : `Play the ${what}`, 'ask', {cls: run.asked ? '' : 'primary', disabled: run.stepDone || Boolean(blocked.length)})}
        ${run.stepDone ? '' : button('preview', 'Show the answer', 'reveal', {disabled: !run.asked || run.revealed})}${again}`;
      status = `<p class="quiet" data-ac-question>${run.stepDone ? `${s.count} of ${s.count}` : `Question ${run.question + 1} of ${s.count}`} · ${run.firstTries} found on the first try by ear</p>
        ${MATCH_TEXT[run.target?.match] ? `<p class="quiet" data-ac-match="${escape(run.target.match)}">${escape(MATCH_TEXT[run.target.match])}</p>` : ''}`;
    }
    if (run.kind === 'choose') {
      const options = run.stepDone ? '' : optionsMarkup(s, o => (run.chosen === o.id ? (o.id === run.answer ? 'good' : 'miss') : run.revealed && o.id === run.answer ? 'answer' : ''), !run.asked || blocked.length);
      actions = `${button('play', run.asked || run.question ? 'Play it again' : 'Play it', 'ask', {cls: run.asked ? '' : 'primary', disabled: run.stepDone || Boolean(blocked.length)})}
        ${run.stepDone ? '' : button('preview', 'Show the answer', 'reveal', {disabled: !run.asked || run.revealed || run.tries < 1})}${again}`;
      status = `${options}<p class="quiet" data-ac-question>${run.stepDone ? `${s.count} of ${s.count}` : `Question ${run.question + 1} of ${s.count}`} · ${run.firstTries} recognised on the first try</p>`;
    }
    if (PLAIN_BODIES[run.kind]) status = PLAIN_BODIES[run.kind](s);
    const pictures = picturesMarkup();
    return `<section class="surface ac-step" data-ac-step="${escape(s.id)}" data-ac-kind="${escape(s.kind)}" aria-label="Lesson step">
      <p class="eyebrow">${escape(practice ? lesson.title : labelOf(lesson.id))} · step ${run.index + 1} of ${total} · ${escape(KIND_LABELS[kindOf(s)])}</p>
      <ol class="ac-steps" aria-hidden="true">${lesson.steps.map((x, i) => `<li class="${i < run.index ? 'done' : i === run.index ? 'current' : ''}"></li>`).join('')}</ol>
      <h2 tabindex="-1">${escape(s.title || KIND_LABELS[kindOf(s)])}</h2>
      ${practice ? practiceLine(practice.planned[run.index]) : ''}
      ${s.tonal ? `<p class="quiet" data-ac-key>${icon('keys')} This step plays in ${escape(mapped.scale.name)} from ${escape(noteName(12 + settings.root, mapped.flats).replace(/\d+$/, ''))}.</p>` : ''}
      <p class="ac-explain" data-ac-explain>${escape(text)}</p>
      ${blocked.length ? `<p class="take-warning" data-ac-unreachable>${icon('warn')} This step cannot be played on this keyboard: ${escape(blocked.join('; '))}. Nothing else is played in its place.</p>` : ''}
      ${unbound.length ? `<p class="take-warning" data-ac-unbound>The outlined key sends no key this browser can read: click it in the diagram, or calibrate it in Studio → Keyboard.</p>` : ''}
      ${status}
      <div class="as-pictures" data-ac-pictures>${pictures}</div>
      <div class="tools ac-actions" data-ac-actions>${actionsMarkup(PRACTISED.includes(run.kind) ? actions : undefined)}</div>
      ${localVoice() ? '' : '<p class="quiet" data-ac-speech="unavailable">Reading aloud is not available: this browser offers no voice that runs on this device, and Mia does not send text elsewhere. The text above is the whole explanation.</p>'}
      <p role="status" aria-live="polite" class="ac-feedback ${escape(feedback.tone)}" data-ac-feedback>${escape(feedback.text)}</p></section>`;
  }
  function paintFeedback() { const host = container?.querySelector('[data-ac-feedback]'); if (host) { host.className = `ac-feedback ${feedback.tone}`; host.textContent = feedback.text; } }
  function paintRunner() {
    const host = container?.querySelector('[data-ac-runner]');
    if (!host) return;
    const focus = host.contains(document.activeElement) ? document.activeElement.dataset?.ac : null;
    host.innerHTML = run ? runnerView() : overview();
    if (focus) host.querySelector(`[data-ac="${CSS.escape(focus)}"]:not([disabled])`)?.focus({preventScroll: true});
    paintKeys();
  }
  function draw() {
    if (!container) return;
    const strand = openStrand();
    for (const other of strands) if (other !== strand) other.unmount();
    if (strand) {
      container.innerHTML = '<div class="ac-layout"><div data-ac-strand></div></div>';
      strand.mount(container.querySelector('[data-ac-strand]'));
      return;
    }
    remap();
    container.innerHTML = `<div class="ac-layout"><div data-ac-runner></div><div data-ac-surface-host></div></div>`;
    paintSurface();
    paintRunner();
  }

  // ---- Events --------------------------------------------------------------------------------------------------
  function onClick(event) {
    const target = event.target.closest('[data-ac]');
    if (!target) return;
    const action = target.dataset.ac;
    if (action === 'toggle') { enabled ? disable() : enable(); return; }
    if (action === 'panic') { const n = release(); message = `All notes off${n ? ` (${n} released)` : ''}.`; paintStatus(); return; }
    if (['start', 'continue-path', 'next-lesson'].includes(action)) { openLesson(target.dataset.value); return; }
    if (action === 'restart') { openLesson(target.dataset.value, {restart: true}); return; }
    if (action === 'leave') { leave(); return; }
    if (action === 'listen') { listen(); return; }
    if (action === 'ask') { ask(); return; }
    if (action === 'reveal') { const events = question(run); dispatch({type: 'reveal'}); if (events) playDemo(demonstration(events, run.mapped, run.hand, lesson.tempo).schedule); return; }
    if (action === 'answer') { if (demo) stopDemo(); dispatch({type: 'answer', answer: target.dataset.value}); if (run.kind === 'predict') listen(); return; }
    if (action === 'shape') { setShape(target.dataset.control, Number(target.dataset.value)); return; }
    if (action === 'play-picture') { playPicture(); return; }
    if (action === 'play-phrase') { playPhrase(); return; }
    if (action === 'clear-phrase') { release(); recording = startRecording(); paintPhrase(); return; }
    if (action === 'keep') { dispatch({type: 'keep', name: container.querySelector('[data-ac-keep-name]')?.value, phrase: phrase()}); return; }
    if (action === 'again') { clearTimeout(askTimer); stopDemo(); dispatch({type: 'again'}); return; }
    if (action === 'continue' || action === 'skip') { dispatch({type: action}); return; }
    if (action === 'speak') { speak(lesson.texts[currentStep(run).explain]); return; }
    if (action === 'stop-speech') { stopSpeech(); paintRunner(); return; }
    if (action === 'practise' || action === 'practise-due') { startPractice(); return; }
    if (action === 'practise-help') {
      const missed = practice.planned.filter((p, n) => practice.outcomes[n] && !practice.outcomes[n].ok && !practice.outcomes[n].help && !practice.outcomes[n].skipped);
      startPractice(helpSession(missed)); return;
    }
    if (action === 'export') { exportFile(); return; }
    if (action === 'import') { container.querySelector('[data-ac-import-file]')?.click(); return; }
    if (action === 'clear') { confirming = 'clear'; paintRunner(); return; }
    if (action === 'cancel') { confirming = null; paintRunner(); return; }
    if (action === 'confirm') {
      if (confirming === 'clear') { progress = readProgress(null); skills = {}; save(); message = 'Academy progress cleared in this browser.'; }
      else if (confirming?.kind === 'import') { progress = confirming.progress; skills = readSkills(progress.skills); save(); message = 'Academy progress imported.'; }
      confirming = null; paintRunner(); paintStatus();
    }
  }
  // Export writes a file through the browser's own download (no request); import reads a chosen file and asks first.
  function exportFile() {
    const blob = new Blob([JSON.stringify(exportProgress({...progress, skills}, day()), null, 1)], {type: 'application/json'});
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `mia-academy-progress-${day()}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    message = 'Progress exported to a file.'; paintStatus();
  }
  function onInput(event) {
    const input = event.target.closest('[data-ac-control]');
    if (input && run?.kind === 'move') setShape(input.dataset.acControl, Number(input.value));
  }
  async function onChange(event) {
    const input = event.target.closest('[data-ac-import-file]');
    if (!input?.files?.length) return;
    const file = input.files[0];
    input.value = '';
    try {
      if (file.size > 2 * 1024 * 1024) throw new TypeError('the file is larger than an Academy progress file can be');
      const value = JSON.parse(await file.text());
      confirming = {kind: 'import', progress: importProgress(value, readProgress), exported: value.exported};
    } catch (error) { confirming = null; message = `Not imported: ${error.message}.`; }
    paintRunner(); paintStatus();
  }
  const onVoices = () => { if (run && container) paintRunner(); };

  async function loadScales() {
    try {
      const result = await op('knowledge_scales', {});
      if (result?.scales?.length) { scales = result.scales; scaleSource = 'knowledge'; }
    } catch { scaleSource = 'fallback'; }
  }

  const api = {
    async mount(element) {
      if (container === element) return;
      if (container) api.unmount();
      container = element;
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('keyup', onKeyUp, true);
      window.addEventListener('blur', onBlur);
      document.addEventListener('visibilitychange', onVisibility);
      globalThis.speechSynthesis?.addEventListener?.('voiceschanged', onVoices);
      container.addEventListener('click', onClick);
      container.addEventListener('change', onChange);
      container.addEventListener('input', onInput);
      container.addEventListener('pointerdown', onPointerDown);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) container.addEventListener(type, onPointerUp);
      remap();
      draw();
      loading ??= loadScales();
      await loading;
      // The scale collection may differ from the built-in fallback: the current step is resolved again through it.
      if (container === element) { remap(); if (run) run = remapLesson(run, mapped, {mapFor}); draw(); }
    },
    // Leaving the Academy: musical keys end, every note, demonstration and reading stops. The lesson in progress is
    // kept for this page; its finished steps are already recorded.
    unmount() {
      if (!container) return;
      if (enabled) disable(); else release();
      clearTimeout(askTimer);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      globalThis.speechSynthesis?.removeEventListener?.('voiceschanged', onVoices);
      container.removeEventListener('click', onClick);
      container.removeEventListener('change', onChange);
      container.removeEventListener('input', onInput);
      container.removeEventListener('pointerdown', onPointerDown);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) container.removeEventListener(type, onPointerUp);
      for (const strand of strands) strand.unmount();
      container = null;
      void audition.dispose();
    },
    get enabled() { return enabled; },
    probe: Object.freeze({
      sound: soundLessons.probe,
      rhythm: rhythmLessons.probe,
      piece: pieceLessons.probe,
      lessons: () => lessons.map(e => e.lesson ? {id: e.lesson.id, version: e.lesson.version, steps: e.lesson.steps.length} : {id: e.id, error: e.error}),
      run: () => run && {lesson: lesson.id, index: run.index, step: run.step, kind: run.kind, hint: run.hint ?? null, reps: run.reps ?? null, pos: run.pos ?? null,
        stepDone: run.stepDone, complete: run.complete, heard: run.heard ?? null, question: run.question ?? null, order: run.order ?? null,
        firstTries: run.firstTries ?? null, asked: run.asked ?? null, revealed: run.revealed ?? null, target: run.target ? run.target.keys : null,
        tries: run.tries ?? null, unaided: run.unaided ?? null, replays: run.replays, answer: run.answer ?? null, chosen: run.chosen ?? null,
        shape: run.shape ?? null, reached: run.reached ?? null, right: run.right ?? null, kept: run.kept ?? null, allowed: run.allowed ?? null, picture: pictureSeen(run),
        blocked: unreachable(run), same: run.target ? run.target.parts.map(p => p.flatMap(r => r.same || [])) : null},
      expected: () => (run ? expected(run) : {switches: []}),
      axis: () => lastAxis && JSON.parse(JSON.stringify(lastAxis)),
      demo: () => ({running: Boolean(demo), lit: demo ? [...demo.lit.keys()] : [], log: demoLog.map(e => ({...e}))}),
      marks: () => Object.fromEntries(marks),
      phrase: () => phrase(), keptPhrases,
      set: (key, value) => setShape(key, controlOf(run.shape, key).values.indexOf(value)),
      held: () => notes.held.map(n => n.key),
      voices: () => audition.voices, sounding: () => audition.sounding,
      stats: () => ({...audition.stats, scheduling: audition.stats.scheduling.slice(), log: audition.stats.log.slice()}),
      analyser: () => audition.analyser,
      actions: () => Object.fromEntries([...mapped.actions].map(([id, a]) => [id, {...a, code: bound.get(id) || null}])),
      settings: () => ({...settings}), scales: () => scaleSource,
      progress: () => JSON.parse(JSON.stringify(progress)),
      speaking: () => speaking,
      // Adaptive practice: the checks set the day (never stored), read the skill record, the plan and the session.
      setDay: value => { dayOverride = value || null; if (!run) paintRunner(); return day(); },
      day: () => day(),
      skills: () => JSON.parse(JSON.stringify(skills)),
      plan: () => planSession(skills, items, day()).map(p => ({id: p.item.id, reason: p.reason, root: p.root, mode: p.mode, skill: p.item.skill})),
      practice: () => practice && {planned: practice.planned.map(p => ({id: p.item.id, reason: p.reason, root: p.root, mode: p.mode})), outcomes: practice.outcomes.slice()},
      // Checks run lessons on synthetic layouts too: a validated mia-keyboard-layout/1 descriptor replaces the built-in
      // LYNX v4 for this page (never stored).
      useLayout: value => { release(); layout = value ? validateLayout(value) : LYNX_V4; remap(); if (run) run = begin(run.index, 7); draw(); return layout.id; },
      seed: value => { if (run) { run = begin(run.index, value); draw(); } },
      // Checks start a step directly (the steps before it are exercised by their own checks).
      goto: id => { if (!run) return; const index = lesson.steps.findIndex(s => s.id === id); if (index < 0) return; release(); run = begin(index, 7); recording = startRecording(); feedback = {tone: 'info', text: ''}; draw(); },
    }),
  };
  return api;
}
