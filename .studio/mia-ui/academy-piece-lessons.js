// SPDX-License-Identifier: GPL-3.0-or-later
import {PIECE_LESSON_FORMAT} from './academy-piece-model.js';

const _ = null;
const ALL = Object.freeze(['tune', 'chords', 'bass', 'beat']);
const only = (...layers) => ({muted: ALL.filter(layer => !layers.includes(layer))});
const play = (label, piece = {}, rounds = 1) => ({label, piece, rounds});

const insideAPiece = {
  format: PIECE_LESSON_FORMAT, id: 'inside-a-piece', version: 1, title: 'Inside a piece of music',
  summary: 'Most songs are a few simple layers playing together. Take one apart, hear what each layer does and put it back together.',
  start: {tempo: 116, bars: 4, grid: 8, layers: ALL, chords: [1, 5, 6, 4],
    tune: [4, _, _, 4, 2, _, 0, _, 2, _, _, _, 7, _, _, _, 9, _, _, 9, 7, _, 4, _, 5, _, 4, _, 0, _, _, _]},
  texts: {
    hear: 'You do not need to know anything yet. Hear a short piece once as a whole. Then its layers come in one after another, from the bottom to the top. Follow the moving line and watch the rows light up.',
    predict: 'The piece is playing with all its layers. Next, one layer drops out: the bass, the low notes. What will you notice?',
    reveal: 'The speed and the tune stay as they were, but the ground is gone and the music sounds thin. You often notice the bass only when it is missing.',
    move: 'Press Play, then switch layers off and on while it runs. Listen to one at a time. The second picture puts them by height: low notes below, high notes above. End with only the tune.',
    name: 'Four layers, four jobs. You will meet each of them again further down the path.',
    beat: 'Drums. They have no tune. They mark the time, so you know when to nod or step.',
    bass: 'Low notes, one at a time. The ground that everything else stands on.',
    chords: 'Several notes sounding together. They give the music its colour and mood.',
    tune: 'The notes you would sing along to, one after another. Musicians also call it the melody.',
    match: 'Hear the target and switch layers on or off until yours has the same ones. The first target is visible, the second appears after you check, the third is for your ear alone.',
    make: 'Make your own version. Choose the layers and the speed you like, then keep it.',
    complete: 'A piece of music is layers with different jobs: a beat, a bass, chords and a tune. Now we go down to the smallest part, a single sound, and build up from there.',
  },
  steps: [
    {id: 'one-by-one', kind: 'hear', title: 'One piece, four layers', explain: 'hear', pictures: ['lanes'],
      play: [play('Everything together'), play('Only the beat', only('beat')), play('Beat and bass', only('beat', 'bass')), play('Beat, bass and chords', only('beat', 'bass', 'chords')), play('The tune joins')]},
    {id: 'without-the-bass', kind: 'predict', title: 'What if the bass stops?', explain: 'predict', reveal: 'reveal', pictures: ['lanes'],
      options: [{id: 'slower', label: 'It gets slower'}, {id: 'thin', label: 'It sounds thin'}, {id: 'tune', label: 'The tune changes'}], answer: 'thin',
      play: [play('With the bass'), play('Without the bass', {muted: ['bass']})]},
    {id: 'take-it-apart', kind: 'move', title: 'Take it apart', explain: 'move', pictures: ['lanes', 'heights'], controls: ['layers'], goal: {key: 'layers', only: ['tune']}},
    {id: 'words', kind: 'name', title: 'Beat, bass, chords, tune', explain: 'name', pictures: ['lanes'],
      terms: [{term: 'beat', text: 'beat'}, {term: 'bass', text: 'bass'}, {term: 'chords', text: 'chords'}, {term: 'tune', text: 'tune'}]},
    {id: 'which-layers', kind: 'match', title: 'Which layers do you hear?', explain: 'match', pictures: ['lanes'], controls: ['layers'], start: only('beat'),
      targets: [{name: 'first mix', see: 'shown', piece: only('beat', 'bass')}, {name: 'second mix', see: 'after', piece: only('beat', 'tune')}, {name: 'third mix', see: 'hidden', piece: only('bass', 'chords', 'tune')}]},
    {id: 'your-mix', kind: 'make', title: 'Your own mix', explain: 'make', pictures: ['lanes'], controls: ['layers', 'tempo'], names: ['My first mix']},
  ],
};

const CLIMB = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, _, _, _];
const ladderOfNotes = {
  format: PIECE_LESSON_FORMAT, id: 'ladder-of-notes', version: 1, title: 'The ladder of notes',
  summary: 'Pitch can slide anywhere, but most music climbs it in steps. Meet the ladder that every tune walks on.',
  requires: ['high-low-loud-soft', 'pulse-and-tempo'],
  start: {tempo: 100, rungs: 'twelve', grid: 8, tune: CLIMB},
  texts: {
    hear: 'First a slide from low to high, touching every pitch on the way. Then the same climb in twelve even steps. Then three rungs only: low, middle, high.',
    predict: 'The lowest and the highest rung of this ladder both say home. They take turns. How will they sound?',
    reveal: 'Like the same note, once low and once high. The upper one moves exactly twice as fast. You met this doubling as the octave, and it is why the ladder starts again from there.',
    move: 'Now you play. Up is higher, right is later. Press Play and tap a place on the ladder to put a note there; tap it again to take it away. Use both the lowest and the highest rung.',
    name: 'Three words for the ladder. The second picture is the same ladder lying on its side: a piano.',
    note: 'One rung of the ladder, played for some time. A tune is a row of notes.',
    half: 'From one rung to the very next. It is the smallest step on a piano, and also called a semitone.',
    octave: 'Twelve half steps, from one home to the next. The same note again, higher.',
    match: 'Hear the target, then put your notes on low, middle or high until yours sounds the same. Ask yourself for each note: did it go up, down or stay? The first target is visible, the second appears after you check, the third is for your ear alone.',
    make: 'Put notes wherever you like, and choose how many rungs the ladder has. There is no wrong note here. Then keep it.',
    complete: 'Notes are the rungs of a ladder. Twelve half steps make an octave, and then the ladder starts again.',
  },
  steps: [
    {id: 'slide-or-steps', kind: 'hear', title: 'Slide or steps', explain: 'hear', pictures: ['ladder'],
      play: [play('A slide', {slide: true}), play('Twelve even steps'), play('Low, middle, high', {rungs: 'three', grid: 4, tune: [0, _, 7, _, 12, _, _, _]})]},
    {id: 'home-and-home', kind: 'predict', title: 'Bottom and top', explain: 'predict', reveal: 'reveal', pictures: ['ladder'],
      start: {rungs: 'three', grid: 4, tune: [0, _, _, _, _, _, _, _]},
      options: [{id: 'alike', label: 'Alike, one low and one high'}, {id: 'strangers', label: 'Like two unrelated notes'}, {id: 'equal', label: 'Exactly equal'}], answer: 'alike',
      play: [play('Low and high in turn', {tune: [0, _, 12, _, 0, _, 12, _]})]},
    {id: 'place-notes', kind: 'move', title: 'Place your first notes', explain: 'move', pictures: ['ladder'], controls: ['tune'],
      start: {rungs: 'three', grid: 4, tune: [0, _, 7, _, 7, _, _, _]}, goal: {key: 'tune', does: 'uses', notes: [0, 12]}},
    {id: 'words', kind: 'name', title: 'Note, half step, octave', explain: 'name', pictures: ['ladder', 'keys'],
      terms: [{term: 'note', text: 'note'}, {term: 'half step', text: 'half'}, {term: 'octave', text: 'octave'}]},
    {id: 'up-down-same', kind: 'match', title: 'Up, down or the same?', explain: 'match', pictures: ['ladder'], controls: ['tune'],
      start: {rungs: 'three', bars: 1, grid: 4, tune: [0, _, _, _], open: [1, 2, 3]},
      targets: [{name: 'first tune', see: 'shown', piece: {tune: [0, 7, 12, _]}}, {name: 'second tune', see: 'after', piece: {tune: [0, 12, 7, _]}}, {name: 'third tune', see: 'hidden', piece: {tune: [0, 7, 7, 12]}}]},
    {id: 'your-notes', kind: 'make', title: 'Your own notes', explain: 'make', pictures: ['ladder'], controls: ['tune', 'rungs', 'tempo'],
      start: {rungs: 'five', grid: 4, tune: [0, 4, 7, _, 9, 7, _, _]}, names: ['My first notes']},
  ],
};

const endingOn = last => ({tune: [4, 7, 4, 2, last, _, _, _]});
const home = {
  format: PIECE_LESSON_FORMAT, id: 'home', version: 1, title: 'Home',
  summary: 'One note feels like the end of the journey. Your ear knows it already; now you find it on the ladder.',
  requires: ['ladder-of-notes'],
  start: {tempo: 92, layers: ['tune', 'chords'], ...endingOn(0)},
  texts: {
    hear: 'The same short tune twice. The first time it stops before the last note. Notice what your ear does with the gap.',
    predict: 'The same tune gets three different last notes: step 2, step 3 and home. Which ending will sound most finished?',
    reveal: 'Home. Steps 2 and 3 leave the tune open, as if it wanted to go on. Listeners who grew up with Western music mostly agree on this, because they have heard tunes end this way all their lives.',
    move: 'Only the last note is yours. Press Play and try every rung as the ending. The bars show how well each note fitted home for ten trained listeners in a well-known study. Do you agree with them? Leave the tune on home.',
    name: 'Three words for what your ear just told you.',
    home: 'The note a tune seems to rest on. Musicians call it the tonic. Every other step is counted from it.',
    tension: 'The feeling that something must still follow. A tune that stops away from home leaves it hanging.',
    release: 'The feeling when it arrives. Much of music is a game of making you wait for it.',
    match: 'Hear the target and find its last note. First ask: is it finished or not? The first target is visible, the second appears after you check, the third is for your ear alone.',
    make: 'Make a tune that leaves home and comes back, or one that never does. Both are good, and now you know the difference. Then keep it.',
    complete: 'Home is the note where a tune can rest. Away from it there is tension, and coming back releases it.',
  },
  steps: [
    {id: 'one-note-short', kind: 'hear', title: 'One note short', explain: 'hear', pictures: ['ladder'], play: [play('It stops too early', endingOn(_)), play('It comes home', endingOn(0))]},
    {id: 'which-ending', kind: 'predict', title: 'Which ending is finished?', explain: 'predict', reveal: 'reveal', pictures: ['ladder'], start: endingOn(_),
      options: [{id: 'two', label: 'Step 2'}, {id: 'three', label: 'Step 3'}, {id: 'home', label: 'Home'}], answer: 'home',
      play: [play('Ending on step 2', endingOn(2)), play('Ending on step 3', endingOn(4)), play('Ending on home', endingOn(0))]},
    {id: 'move-the-ending', kind: 'move', title: 'Move the last note', explain: 'move', pictures: ['ladder', 'pull'], controls: ['tune'], start: {...endingOn(2), open: [4]},
      goal: {key: 'tune', does: 'home', from: 4, least: 1}},
    {id: 'words', kind: 'name', title: 'Home, tension, release', explain: 'name', pictures: ['ladder', 'pull'],
      terms: [{term: 'home', text: 'home'}, {term: 'tension', text: 'tension'}, {term: 'release', text: 'release'}]},
    {id: 'ending-by-ear', kind: 'match', title: 'Find the last note', explain: 'match', pictures: ['ladder'], controls: ['tune'], start: {...endingOn(_), open: [4]},
      targets: [{name: 'first ending', see: 'shown', piece: endingOn(7)}, {name: 'second ending', see: 'after', piece: endingOn(0)}, {name: 'third ending', see: 'hidden', piece: endingOn(4)}]},
    {id: 'your-way-home', kind: 'make', title: 'Your own way home', explain: 'make', pictures: ['ladder'], controls: ['tune', 'layers', 'tempo'], names: ['Coming home']},
  ],
};

const SEVEN_UP = [0, 2, 4, 5, 7, 9, 11, 12];
const firstScale = {
  format: PIECE_LESSON_FORMAT, id: 'your-first-scale', version: 1, title: 'Your first scale',
  summary: 'Twelve rungs are too many for one tune. A scale picks a few of them, and suddenly everything fits together.',
  requires: ['home'],
  start: {tempo: 100, rungs: 'seven', tune: SEVEN_UP},
  texts: {
    hear: 'From home to home three times. First on all twelve rungs, then on seven of them, then on five. Listen for the moment it starts to sound like music you know.',
    predict: 'Here are the seven chosen notes on the full ladder of twelve. You will hear them climb. How big are the steps between them?',
    reveal: 'Two sizes. Most steps skip a rung, but from 3 to 4 and from 7 to home there is no rung between. This uneven pattern is what lets your ear tell where home is.',
    move: 'Press Play and switch the ladder from 12 rungs to 7 to 5. A note that loses its rung moves to the nearest one. Change some notes yourself, then end on 5 notes.',
    name: 'Four words. The second picture shows the same notes on a piano: these seven are the white keys.',
    scale: 'The rungs a piece of music chooses to use, counted from home.',
    major: 'The seven-note scale you just heard: whole, whole, half, whole, whole, whole, half.',
    pentatonic: 'A scale of five notes. It leaves out the two half steps, so nothing rubs. Many cultures have scales like it.',
    key: 'Which note is home. The same pattern can start on any rung; the tune sounds the same, only higher or lower.',
    match: 'The first note is given. Hear the target and find the others on the five-note ladder. The first target is visible, the second appears after you check, the third is for your ear alone.',
    make: 'Five or seven notes, a beat below, and your own tune on top. Then keep it.',
    complete: 'A scale is a choice of rungs. Seven notes make the major scale, five the pentatonic, and home gives the key its name.',
  },
  steps: [
    {id: 'twelve-seven-five', kind: 'hear', title: 'Twelve, seven, five', explain: 'hear', pictures: ['ladder'],
      play: [play('All twelve', {rungs: 'twelve', grid: 8, tune: CLIMB}), play('Seven of them'), play('Five of them', {rungs: 'five', tune: [0, 2, 4, 7, 9, 12, _, _]})]},
    {id: 'even-steps', kind: 'predict', title: 'Are the steps even?', explain: 'predict', reveal: 'reveal', pictures: ['ladder'], start: {rungs: 'twelve', tune: [0, _, _, _, _, _, _, _]},
      options: [{id: 'same', label: 'All the same size'}, {id: 'two', label: 'Two different sizes'}, {id: 'growing', label: 'Growing towards the top'}], answer: 'two',
      play: [play('The seven notes', {tune: SEVEN_UP})]},
    {id: 'fewer-rungs', kind: 'move', title: 'Fewer rungs', explain: 'move', pictures: ['ladder', 'keys'], controls: ['rungs', 'tune'],
      start: {rungs: 'twelve', tune: [0, 3, 6, 7, 10, 8, 1, 0]}, goal: {key: 'rungs', rungs: 'five'}},
    {id: 'words', kind: 'name', title: 'Scale and key', explain: 'name', pictures: ['ladder', 'keys'],
      terms: [{term: 'scale', text: 'scale'}, {term: 'major scale', text: 'major'}, {term: 'pentatonic', text: 'pentatonic'}, {term: 'key', text: 'key'}]},
    {id: 'tune-by-ear', kind: 'match', title: 'Find the tune', explain: 'match', pictures: ['ladder'], controls: ['tune'],
      start: {rungs: 'five', bars: 1, tune: [0, _, _, _], open: [1, 2, 3]},
      targets: [{name: 'first tune', see: 'shown', piece: {tune: [0, 2, 4, _]}}, {name: 'second tune', see: 'after', piece: {tune: [0, 4, 7, _]}}, {name: 'third tune', see: 'hidden', piece: {tune: [0, 7, 4, 0]}}]},
    {id: 'your-scale-tune', kind: 'make', title: 'Your own five notes', explain: 'make', pictures: ['ladder'], controls: ['tune', 'rungs', 'layers', 'tempo'],
      start: {rungs: 'five', layers: ['tune', 'beat'], tune: [0, 2, 4, _, 7, 4, 2, _]}, names: ['My five notes']},
  ],
};

const IDEA = [0, 2, 4, _], ANSWER = [7, 9, 7, 4], ENDING = [4, 2, 0, _], SILENT = [_, _, _, _];
const makeATune = {
  format: PIECE_LESSON_FORMAT, id: 'make-a-tune', version: 1, title: 'Make a tune',
  summary: 'A tune is a small idea, said again, changed and brought home. With that recipe you write your first one.',
  requires: ['your-first-scale'],
  start: {tempo: 112, bars: 4, rungs: 'five', layers: ['tune', 'beat'], tune: [...IDEA, ...IDEA, ...ANSWER, ...ENDING]},
  texts: {
    hear: 'A tiny idea of three notes. First it is only repeated. Then the same idea grows into a tune: say it, say it again, say something new, come home.',
    predict: 'You hear the idea twice, then something new. The last bar is still empty. What would most songs do there?',
    reveal: 'Come home. Repeating builds an expectation, the new bar breaks it, and home settles it. It is a habit of many songs, not a law.',
    move: 'The first two bars are fixed. The last two are yours. Fill them with at least four notes and let the last one land on home.',
    name: 'Four words for how tunes are built.',
    motif: 'The smallest idea you can recognise again. Three notes can be enough.',
    repetition: 'Saying it again. The second time, the listener knows it and enjoys knowing.',
    variation: 'Saying it again with a change: another ending, another height, another rhythm.',
    phrase: 'A stretch of tune that feels complete, like a sentence. You could sing it in one breath.',
    match: 'The idea is given. Hear the target and find the answer in the second bar. The first target is visible, the second appears after you check, the third is for your ear alone.',
    make: 'Now all four bars are yours. Try the recipe: an idea, the idea again, something new, home. Then keep your tune.',
    complete: 'You wrote a tune. An idea, repeated, changed and brought home: that recipe is inside thousands of songs.',
  },
  steps: [
    {id: 'an-idea-grows', kind: 'hear', title: 'An idea grows', explain: 'hear', pictures: ['ladder'], play: [play('Only repeated', {tune: [...IDEA, ...IDEA, ...IDEA, ...IDEA]}), play('Repeated, changed, brought home')]},
    {id: 'the-last-bar', kind: 'predict', title: 'What comes last?', explain: 'predict', reveal: 'reveal', pictures: ['ladder'], start: {tune: [...IDEA, ...IDEA, ...ANSWER, ...SILENT]},
      options: [{id: 'again', label: 'Repeat the new part'}, {id: 'higher', label: 'Climb as high as possible'}, {id: 'home', label: 'Come home'}], answer: 'home',
      play: [play('Without the last bar'), play('With it', {tune: [...IDEA, ...IDEA, ...ANSWER, ...ENDING]})]},
    {id: 'finish-it', kind: 'move', title: 'Finish the tune', explain: 'move', pictures: ['ladder'], controls: ['tune'],
      start: {tune: [...IDEA, ...IDEA, ...SILENT, ...SILENT], open: [8, 9, 10, 11, 12, 13, 14, 15]}, goal: {key: 'tune', does: 'home', from: 8, least: 4}},
    {id: 'words', kind: 'name', title: 'Motif, repetition, variation, phrase', explain: 'name', pictures: ['ladder'],
      terms: [{term: 'motif', text: 'motif'}, {term: 'repetition', text: 'repetition'}, {term: 'variation', text: 'variation'}, {term: 'phrase', text: 'phrase'}]},
    {id: 'answer-by-ear', kind: 'match', title: 'Find the answer', explain: 'match', pictures: ['ladder'], controls: ['tune'], start: {bars: 2, tune: [...IDEA, ...SILENT], open: [4, 5, 6, 7]},
      targets: [{name: 'first answer', see: 'shown', piece: {tune: [...IDEA, 4, 2, 0, _]}}, {name: 'second answer', see: 'after', piece: {tune: [...IDEA, 7, 4, 0, _]}}, {name: 'third answer', see: 'hidden', piece: {tune: [...IDEA, 2, 4, 2, 0]}}]},
    {id: 'your-tune', kind: 'make', title: 'Your own tune', explain: 'make', pictures: ['ladder'], controls: ['tune', 'rungs', 'layers', 'tempo'], start: {tune: [...IDEA, ...IDEA, ...SILENT, ...SILENT]}, names: ['My first tune']},
  ],
};

const JOURNEY = [1, 5, 6, 4];
const bassMeetsChords = {
  format: PIECE_LESSON_FORMAT, id: 'bass-meets-chords', version: 1, title: 'Bass meets the chords',
  summary: 'The bass listens in two directions: to the chords for its note and to the kick for its moment. Join them up.',
  requires: ['chord-progressions', 'kick-snare-and-hat'],
  start: {tempo: 100, bars: 4, layers: ['chords', 'bass', 'beat'], chords: JOURNEY, bass: JOURNEY},
  texts: {
    hear: 'The same chords three times: without a bass, with a bass that stays on home, and with a bass that follows the chords.',
    predict: 'The chords go silent, so only bass and drums are left. With which drum does the bass play?',
    reveal: 'With the kick. The two are the lowest sounds in the piece, and hitting together they sound like one big instrument. Many styles work this way, and some set them apart on purpose.',
    move: 'The bass is stuck on home. Give each bar the bass note with the same number as its chord. Switch the chords off once to hear bass and drums alone.',
    name: 'Three words from the bottom of the music.',
    root: 'The note a chord is built on and named after. With the root in the bass, a chord sounds at its most settled.',
    line: 'The bass notes one after another. It can be as good a tune as the melody.',
    groove: 'The feel that comes from bass and drums fitting together. It is what makes people move.',
    match: 'Only bass and drums. Hear the target and find the bass note of each bar. The first target is visible, the second appears after you check, the third is for your ear alone.',
    make: 'Choose the chords, then a bass below them. Follow the roots or try another number and hear what it does to the chord. Then keep it.',
    complete: 'The bass takes its note from the chord and its moment from the kick. That ties harmony and rhythm together.',
  },
  steps: [
    {id: 'three-basses', kind: 'hear', title: 'With and without', explain: 'hear', pictures: ['heights'],
      play: [play('No bass', {muted: ['bass']}), play('The bass stays on home', {bass: [1, 1, 1, 1]}), play('The bass follows the chords')]},
    {id: 'with-which-drum', kind: 'predict', title: 'Who does the bass follow?', explain: 'predict', reveal: 'reveal', pictures: ['lanes'], start: {bars: 1, chords: [1], bass: [1]},
      options: [{id: 'kick', label: 'The kick'}, {id: 'snare', label: 'The snare'}, {id: 'hat', label: 'The hi-hat'}], answer: 'kick', play: [play('Bass and drums', {muted: ['chords']}, 4)]},
    {id: 'follow-the-chords', kind: 'move', title: 'Follow the chords', explain: 'move', pictures: ['heights'], controls: ['bass', 'layers'], start: {bass: [1, 1, 1, 1]}, goal: {key: 'bass', follows: 'chords'}},
    {id: 'words', kind: 'name', title: 'Root, bass line, groove', explain: 'name', pictures: ['lanes'], terms: [{term: 'root', text: 'root'}, {term: 'bass line', text: 'line'}, {term: 'groove', text: 'groove'}]},
    {id: 'bass-by-ear', kind: 'match', title: 'Find the bass', explain: 'match', pictures: ['heights'], controls: ['bass'], start: {bars: 2, layers: ['bass', 'beat'], chords: [1, 1], bass: [1, 1]},
      targets: [{name: 'first bass line', see: 'shown', piece: {bass: [1, 4]}}, {name: 'second bass line', see: 'after', piece: {bass: [1, 6]}}, {name: 'third bass line', see: 'hidden', piece: {bass: [5, 4]}}]},
    {id: 'your-ground', kind: 'make', title: 'Your own ground', explain: 'make', pictures: ['heights', 'lanes'], controls: ['chords', 'bass', 'layers', 'tempo'], names: ['My ground']},
  ],
};

const SONG_TUNE = [4, 4, 7, _, 7, 4, 2, _, 4, 4, 7, _, 9, 7, 4, _];
const buildYourOwnPiece = {
  format: PIECE_LESSON_FORMAT, id: 'build-your-own-piece', version: 1, title: 'Build your own piece',
  summary: 'Everything so far in one place: beat, bass, chords and a tune. At the end you have a piece that is yours.',
  requires: ['bass-meets-chords', 'make-a-tune'],
  start: {tempo: 104, bars: 4, rungs: 'five', layers: ALL, chords: JOURNEY, tune: SONG_TUNE},
  texts: {
    hear: 'One tune, three times. Its notes never change. Listen to what the chords below do to it.',
    predict: 'The tune stays and the chords change from 1 5 6 4 to 6 4 1 5. What will happen to the tune?',
    reveal: 'Its notes are the same, yet it feels different. A note takes its colour from the chord under it. That is why one good tune can live over many chords.',
    move: 'Choose a chord for every bar while it plays, and switch layers off and on to hear what each choice does. Let the last bar be chord 1, so the piece comes to rest.',
    name: 'Three words for putting a piece together.',
    loop: 'A few bars that go round and round. Yours is four bars long. A lot of music starts as one loop.',
    arrangement: 'Deciding which layers play when. The same loop can be a quiet beginning or a big ending.',
    build: 'Bringing layers in one after another. Each one that joins raises the energy, as in the first lesson.',
    match: 'Two bars of chords with their bass. Hear the target and find the chord of each bar. The first target is visible, the second appears after you check, the third is for your ear alone.',
    make: 'Your piece. Start with the chords or the tune, whichever you hear first in your head. Take things away when it gets crowded. Then keep it.',
    complete: 'You have built a whole piece from its layers, and you know what each one does. From here on, the path goes deeper into each of them.',
  },
  steps: [
    {id: 'same-tune', kind: 'hear', title: 'One tune, three grounds', explain: 'hear', pictures: ['heights'],
      play: [play('Over one chord', {chords: [1, 1, 1, 1]}), play('Over 1 5 6 4'), play('Over 4 5 6 1', {chords: [4, 5, 6, 1]})]},
    {id: 'other-chords', kind: 'predict', title: 'New chords, same tune', explain: 'predict', reveal: 'reveal', pictures: ['heights'],
      options: [{id: 'notes', label: 'Its notes move'}, {id: 'feeling', label: 'Same notes, new feeling'}, {id: 'nothing', label: 'It sounds just the same'}], answer: 'feeling',
      play: [play('Over 1 5 6 4'), play('Over 6 4 1 5', {chords: [6, 4, 1, 5]})]},
    {id: 'choose-the-chords', kind: 'move', title: 'Choose the chords', explain: 'move', pictures: ['heights'], controls: ['chords', 'layers'], goal: {key: 'chords', last: 1}},
    {id: 'words', kind: 'name', title: 'Loop, arrangement, build', explain: 'name', pictures: ['lanes'], terms: [{term: 'loop', text: 'loop'}, {term: 'arrangement', text: 'arrangement'}, {term: 'build', text: 'build'}]},
    {id: 'chords-by-ear', kind: 'match', title: 'Find the chords', explain: 'match', pictures: ['heights'], controls: ['chords'], start: {bars: 2, layers: ['chords', 'bass'], chords: [1, 1]},
      targets: [{name: 'first pair', see: 'shown', piece: {chords: [1, 4]}}, {name: 'second pair', see: 'after', piece: {chords: [1, 6]}}, {name: 'third pair', see: 'hidden', piece: {chords: [5, 1]}}]},
    {id: 'your-piece', kind: 'make', title: 'Your own piece', explain: 'make', pictures: ['ladder', 'lanes'], controls: ['tune', 'chords', 'layers', 'tempo'], names: ['My first piece']},
  ],
};

export const PIECE_LESSONS = Object.freeze([insideAPiece, ladderOfNotes, home, firstScale, makeATune, bassMeetsChords, buildYourOwnPiece]);
