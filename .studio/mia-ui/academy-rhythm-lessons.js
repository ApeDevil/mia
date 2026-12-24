// SPDX-License-Identifier: GPL-3.0-or-later
import {RHYTHM_LESSON_FORMAT} from './academy-rhythm-model.js';

const part = (sound, steps, hits, more = {}) => ({sound, steps, hits, ...more});
const every = (sound, steps, more = {}) => ({sound, steps, fill: true, ...more});
const spread = (sound, steps, strokes, turn = 0, more = {}) => ({sound, steps, spread: strokes, turn, ...more});
const play = (label, beat, rounds = 2) => ({label, beat, rounds});
const EDIT = {edit: true};

const PULSE = part('low', 4, [1, 2, 3], {accents: [0], ...EDIT});
const pulseAndTempo = {
  format: RHYTHM_LESSON_FORMAT, id: 'pulse-and-tempo', version: 1, title: 'Pulse and tempo',
  summary: 'Music has a steady pulse you can walk to. Tempo is how fast it goes. Hear it, watch it go round and set it by ear.',
  requires: ['drum-bass-or-melody'],
  start: {tempo: 90, parts: [PULSE]},
  texts: {
    hear: 'Four even strokes, again and again. The hand goes round the ring once for every four strokes. Listen to the same four strokes slow, medium and fast.',
    predict: 'The pulse will double its speed. The ring has four points and one hand. What will you see change on the ring?',
    reveal: 'Only the hand. The four points stay where they are, because the pattern is the same. On the time line below, the strokes move closer together, because each one now takes half the time.',
    move: 'Press Play, then drag Tempo while it runs. Nod or tap along. Find a brisk walking speed, somewhere around 120.',
    name: 'Three words for what you just heard.',
    pulse: 'The steady stroke you nod or walk to. Often nobody plays it on its own, and you feel it all the same.',
    tempo: 'How fast the pulse goes, counted in beats per minute. At 60 there is one beat every second, at 120 there are two.',
    bar: 'A group of beats that starts again and again. Here it is four beats: once round the ring, or once along the row.',
    match: 'Hear the target, then set Tempo until yours moves at the same speed. The first target stays visible, the second appears after you check, the third is for your ear alone. Close is good enough.',
    make: 'Set a speed that feels like you. Tap a point to take a stroke away or bring it back. Then keep your pulse.',
    complete: 'A pulse is a steady stroke, a bar is a group of them, and tempo is their speed.',
  },
  steps: [
    {id: 'steady-strokes', kind: 'hear', title: 'A steady stroke', explain: 'hear', pictures: ['ring', 'time'],
      play: [play('Slow, 60 beats per minute', {tempo: 60}, 1), play('Medium, 95 beats per minute', {tempo: 95}), play('Fast, 150 beats per minute', {tempo: 150})]},
    {id: 'twice-as-fast', kind: 'predict', title: 'What changes when it goes faster?', explain: 'predict', reveal: 'reveal', pictures: ['ring', 'time'],
      options: [{id: 'points', label: 'More points appear'}, {id: 'closer', label: 'The points move closer together'}, {id: 'hand', label: 'Only the hand goes faster'}], answer: 'hand',
      play: [play('80 beats per minute', {tempo: 80}), play('160 beats per minute', {tempo: 160}, 3)]},
    {id: 'change-the-speed', kind: 'move', title: 'Change the speed', explain: 'move', pictures: ['ring', 'time'], start: {tempo: 70}, controls: ['tempo'],
      goal: {key: 'tempo', range: [112, 128]}},
    {id: 'words', kind: 'name', title: 'Pulse, tempo, bar', explain: 'name', pictures: ['row', 'time'],
      terms: [{term: 'pulse', text: 'pulse'}, {term: 'tempo', text: 'tempo'}, {term: 'bar', text: 'bar'}]},
    {id: 'tempo-by-ear', kind: 'match', title: 'Set the tempo by ear', explain: 'match', pictures: ['ring', 'time'], start: {tempo: 100}, controls: ['tempo'],
      targets: [{name: 'fast pulse', see: 'shown', beat: {tempo: 150}}, {name: 'slow pulse', see: 'after', beat: {tempo: 66}}, {name: 'walking pulse', see: 'hidden', beat: {tempo: 118}}]},
    {id: 'your-pulse', kind: 'make', title: 'Your own pulse', explain: 'make', pictures: ['ring', 'time'], controls: ['tempo', 'strokes'], names: ['My pulse']},
  ],
};

const KICK = part('kick', 4, [2], {accents: [0]});
const SNARE = part('snare', 4, [1, 3]);
const HAT = every('hat', 8);
const kickSnareHat = {
  format: RHYTHM_LESSON_FORMAT, id: 'kick-snare-and-hat', version: 1, title: 'Kick, snare and hat',
  summary: 'Three drums, three jobs. Put each one on its place in the bar and you have the beat behind countless songs.',
  requires: ['pulse-and-tempo'],
  start: {tempo: 92, parts: [KICK, SNARE, HAT]},
  texts: {
    hear: 'One drum at a time. The deep kick starts, the snare answers it, then the hi-hat fills the space. Each drum has its own ring and its own row.',
    predict: 'The kick plays on beats 1 and 3. Now the snare joins and answers it. Where will the snare play?',
    reveal: 'On beats 2 and 4, straight across the ring from each other and between the kicks. This answer on 2 and 4 is called the backbeat.',
    move: 'Press Play. Mute a drum and bring it back to hear what it does. Then tap the empty points of the hi-hat until it plays on all eight.',
    name: 'Four words you will hear in every studio.',
    kick: 'The bass drum. Low and short, it marks the strong beats and carries the weight.',
    snare: 'A drum with wires that rattle. Its noise cuts through, so it is good at answering.',
    hat: 'Two small cymbals. High and very short, the hi-hat keeps the time between the beats.',
    backbeat: 'The snare on beats 2 and 4. It is where a crowd usually claps along with a pop song.',
    match: 'The hi-hat is there already. Hear the target, then tap the points of the kick and the snare until yours sounds the same. The first target is visible, the second appears after you check, the third is for your ear alone.',
    make: 'Build your own beat. Tap any point, change the tempo, and if you kept a sound in the sound lessons, let it play one of the parts.',
    complete: 'The kick gives weight, the snare answers and the hi-hat keeps time.',
  },
  steps: [
    {id: 'one-at-a-time', kind: 'hear', title: 'Three drums join in', explain: 'hear', pictures: ['ring', 'row'],
      play: [play('Kick', {parts: [KICK]}), play('Kick and snare', {parts: [KICK, SNARE]}), play('Kick, snare and hi-hat', {}, 3)]},
    {id: 'where-is-the-snare', kind: 'predict', title: 'Where does the snare go?', explain: 'predict', reveal: 'reveal', pictures: ['ring', 'row'], start: {parts: [KICK]},
      options: [{id: 'with', label: 'On 1 and 3, with the kick'}, {id: 'between', label: 'On 2 and 4, between the kicks'}, {id: 'all', label: 'On every beat'}], answer: 'between',
      play: [play('Kick alone', {}, 1), play('Kick and snare', {parts: [KICK, SNARE]}, 3)]},
    {id: 'what-each-does', kind: 'move', title: 'What each drum does', explain: 'move', pictures: ['ring', 'row'], controls: ['strokes', 'mute'],
      start: {parts: [KICK, SNARE, part('hat', 8, [0, 2, 4, 6], EDIT)]}, goal: {key: 'strokes', part: 2, hits: [0, 1, 2, 3, 4, 5, 6, 7]}},
    {id: 'words', kind: 'name', title: 'Four studio words', explain: 'name', pictures: ['row'],
      terms: [{term: 'kick', text: 'kick'}, {term: 'snare', text: 'snare'}, {term: 'hi-hat', text: 'hat'}, {term: 'backbeat', text: 'backbeat'}]},
    {id: 'rebuild', kind: 'match', title: 'Rebuild the beat', explain: 'match', pictures: ['ring', 'row'], controls: ['strokes', 'mute'],
      start: {parts: [part('kick', 4, [], EDIT), part('snare', 4, [], EDIT), HAT]},
      targets: [
        {name: 'basic beat', see: 'shown', beat: {parts: [part('kick', 4, [0, 2], EDIT), part('snare', 4, [1, 3], EDIT), HAT]}},
        {name: 'dance beat', see: 'after', beat: {parts: [part('kick', 4, [0, 1, 2, 3], EDIT), part('snare', 4, [1, 3], EDIT), HAT]}},
        {name: 'half-time beat', see: 'hidden', beat: {parts: [part('kick', 4, [0], EDIT), part('snare', 4, [2], EDIT), HAT]}}]},
    {id: 'your-beat', kind: 'make', title: 'Your own beat', explain: 'make', pictures: ['ring', 'row'], controls: ['strokes', 'tempo', 'sound'],
      start: {parts: [part('kick', 8, [0, 4], EDIT), part('snare', 8, [2, 6], EDIT), part('hat', 8, [0, 2, 4, 6], EDIT)]}, names: ['My first beat']},
  ],
};

const FOUR = every('kick', 4);
const hatOf = steps => ({parts: [FOUR, every('hat', steps, EDIT)]});
const dividingTheBeat = {
  format: RHYTHM_LESSON_FORMAT, id: 'dividing-the-beat', version: 1, title: 'Dividing the beat',
  summary: 'Every beat can be cut into two, three or four equal pieces. The pulse stays and the music moves differently.',
  requires: ['kick-snare-and-hat'],
  start: {tempo: 80, ...hatOf(8)},
  texts: {
    hear: 'The kick keeps the beat and never changes. The hi-hat cuts each beat into two pieces, then three, then four.',
    predict: 'The hi-hat goes from two strokes a beat to four. What happens to the kick?',
    reveal: 'Nothing. The pulse is the same and so is the tempo. More strokes between the beats can feel faster, but the beat itself has not moved.',
    move: 'Press Play and choose how many steps the hi-hat has in one bar. Compare 8, 12 and 16, mute the kick once, and end on 12: three strokes to every beat.',
    name: 'The names count how many pieces fit into a bar of four beats.',
    eighths: 'Two pieces to a beat, eight in the bar. Counted “1 and 2 and”.',
    triplets: 'Three pieces to a beat, twelve in the bar. They roll, like “1 trip let 2 trip let”.',
    sixteenths: 'Four pieces to a beat, sixteen in the bar. Counted “1 e and a”.',
    match: 'Hear the target, then choose the number of steps that sounds the same. Count the hi-hat strokes from one kick to the next. The first target is visible, the second appears after you check, the third is for your ear alone.',
    make: 'Choose a division, then tap points away to leave gaps. Slow down if it gets crowded.',
    complete: 'Two, three or four pieces to a beat, all over the same pulse.',
  },
  steps: [
    {id: 'two-three-four', kind: 'hear', title: 'Two, three, four pieces', explain: 'hear', pictures: ['ring', 'row'],
      play: [play('Two to a beat', hatOf(8)), play('Three to a beat', hatOf(12)), play('Four to a beat', hatOf(16))]},
    {id: 'does-the-beat-move', kind: 'predict', title: 'Does the beat change?', explain: 'predict', reveal: 'reveal', pictures: ['ring', 'row'],
      options: [{id: 'faster', label: 'It gets twice as fast'}, {id: 'same', label: 'It stays the same'}, {id: 'slower', label: 'It gets slower'}], answer: 'same',
      play: [play('Two to a beat', hatOf(8)), play('Four to a beat', hatOf(16))]},
    {id: 'cut-the-beat', kind: 'move', title: 'Cut the beat yourself', explain: 'move', pictures: ['ring', 'row'], controls: ['steps', 'mute'], choices: [4, 8, 12, 16],
      goal: {key: 'steps', part: 1, value: 12}},
    {id: 'words', kind: 'name', title: 'Eighths, triplets, sixteenths', explain: 'name', pictures: ['row'], start: hatOf(16),
      terms: [{term: 'eighths', text: 'eighths'}, {term: 'triplets', text: 'triplets'}, {term: 'sixteenths', text: 'sixteenths'}]},
    {id: 'division-by-ear', kind: 'match', title: 'Which division?', explain: 'match', pictures: ['ring', 'row'], controls: ['steps'], choices: [4, 8, 12, 16], start: hatOf(4),
      targets: [{name: 'eighths', see: 'shown', beat: hatOf(8)}, {name: 'sixteenths', see: 'after', beat: hatOf(16)}, {name: 'triplets', see: 'hidden', beat: hatOf(12)}]},
    {id: 'your-division', kind: 'make', title: 'Your own division', explain: 'make', pictures: ['ring', 'row'], controls: ['steps', 'strokes', 'tempo'], choices: [4, 8, 12, 16],
      start: {parts: [FOUR, part('hat', 8, [0, 1, 2, 3, 4, 5, 6, 7], EDIT)]}, names: ['My division']},
  ],
};

const highOn = hits => ({parts: [FOUR, part('high', 16, hits, EDIT)]});
const countingABar = {
  format: RHYTHM_LESSON_FORMAT, id: 'counting-a-bar', version: 2, title: 'Counting a bar',
  summary: 'Every place in a bar has a name you can say aloud. Then you can tell anyone exactly where a sound belongs.',
  requires: ['dividing-the-beat'],
  start: {tempo: 66, ...highOn([4, 6])},
  texts: {
    hear: 'The kick plays the four beats. The high block visits the second beat and then the places after it, one by one. Count quietly along with the words above the row.',
    predict: 'Sixteen steps in the bar, four to each beat. Beat 2 is step 5. Which step is halfway between beat 2 and beat 3?',
    reveal: 'Step 7. You say “and” there, written &. Musicians say the word and not the number, because it tells you at once how it feels.',
    move: 'Press Play and count aloud: 1 e and a, 2 e and a. Then tap points until the high block plays on beat 2 and on the “and” of 2, and nowhere else.',
    name: 'Four syllables for four places. You count every beat the same way.',
    number: 'The beat itself: 1, 2, 3 or 4. When the bar is over, you start again at 1.',
    e: 'The first quarter of the beat has passed.',
    and: 'Halfway to the next beat, written &.',
    a: 'The last place before the next beat. It pulls towards it.',
    match: 'One high stroke hides in the bar. Hear the target, count along and put yours in the same place. The first target is visible, the second appears after you check, the third is for your ear alone.',
    make: 'Choose a few places, say them aloud, then play them. If you can say it, you can usually play it.',
    complete: 'Every step of a bar has a name: the number for the beat, then e, and, a. The Beat Maker uses the same words.',
  },
  steps: [
    {id: 'sixteen-steps', kind: 'hear', title: 'Places inside a beat', explain: 'hear', pictures: ['ring', 'counts'],
      play: [play('On beat 2', highOn([4])), play('On the e of 2', highOn([5])), play('On the and of 2', highOn([6])), play('On the a of 2', highOn([7]))]},
    {id: 'halfway', kind: 'predict', title: 'Where is halfway?', explain: 'predict', reveal: 'reveal', pictures: ['row'], start: highOn([4]),
      options: [{id: 'six', label: 'Step 6'}, {id: 'seven', label: 'Step 7'}, {id: 'eight', label: 'Step 8'}], answer: 'seven', play: [play('Beat 2 and halfway to 3', highOn([4, 6]))]},
    {id: 'put-it-there', kind: 'move', title: 'Put it there', explain: 'move', pictures: ['ring', 'counts'], controls: ['strokes'], start: highOn([]), goal: {key: 'strokes', part: 1, hits: [4, 6]}},
    {id: 'words', kind: 'name', title: 'Number, e, and, a', explain: 'name', pictures: ['counts'], start: highOn([4, 5, 6, 7]),
      terms: [{term: 'number', text: 'number'}, {term: 'e', text: 'e'}, {term: 'and', text: 'and'}, {term: 'a', text: 'a'}]},
    {id: 'which-count', kind: 'match', title: 'Where did it fall?', explain: 'match', pictures: ['ring', 'counts'], controls: ['strokes'], start: highOn([]),
      targets: [{name: 'first place', see: 'shown', beat: highOn([6])}, {name: 'second place', see: 'after', beat: highOn([12])}, {name: 'third place', see: 'hidden', beat: highOn([7])}]},
    {id: 'your-count', kind: 'make', title: 'Say it, play it', explain: 'make', pictures: ['ring', 'counts'], controls: ['strokes', 'tempo', 'sound'], names: ['Counted beat']},
  ],
};

const offHat = hits => ({parts: [FOUR, part('hat', 8, hits, EDIT)]});
const offTheBeat = {
  format: RHYTHM_LESSON_FORMAT, id: 'off-the-beat', version: 1, title: 'Off the beat',
  summary: 'Strokes can land on the beat or in the gaps between. The gaps are what makes you want to move.',
  requires: ['dividing-the-beat'],
  start: {tempo: 108, ...offHat([1, 3, 5, 7])},
  texts: {
    hear: 'The kick plays every beat. First the hi-hat plays with it, then exactly in the middle between two kicks. Same number of strokes, a different feeling.',
    predict: 'The hi-hat plays with the kick, on the beat. Now all its strokes move half a beat later. What will you hear?',
    reveal: 'Kick and hi-hat take turns. On the ring the hi-hat points sit exactly halfway between the kick points. Dance music is full of this.',
    move: 'Press Play and drag Turn by one step. The whole hi-hat pattern turns round the ring. Mute the kick for a moment: without it, can you still tell what is off the beat?',
    name: 'Three words about where a stroke lands.',
    on: 'Together with the pulse: 1, 2, 3 or 4.',
    off: 'Between two beats, on the “and”. You notice it because you feel the beat you did not hear.',
    syncopation: 'Strokes that land where you do not expect them and leave out some you do. It pulls against the pulse.',
    match: 'Hear the target, then tap the hi-hat points until yours sounds the same. Listen for one thing at a time: is this stroke with the kick or in a gap? The last target is for your ear alone.',
    make: 'Mix strokes on and off the beat. Leave some beats empty and listen to what your ear fills in.',
    complete: 'A stroke is on the beat or off it, and the pulse in your head makes the difference.',
  },
  steps: [
    {id: 'with-and-between', kind: 'hear', title: 'With the kick, then between', explain: 'hear', pictures: ['ring', 'row'],
      play: [play('On the beat', offHat([0, 2, 4, 6])), play('Off the beat', offHat([1, 3, 5, 7]), 3)]},
    {id: 'half-a-beat-later', kind: 'predict', title: 'Half a beat later', explain: 'predict', reveal: 'reveal', pictures: ['ring', 'row'], start: offHat([0, 2, 4, 6]),
      options: [{id: 'turns', label: 'Kick and hi-hat take turns'}, {id: 'faster', label: 'The hi-hat plays faster'}, {id: 'same', label: 'No difference'}], answer: 'turns',
      play: [play('On the beat', offHat([0, 2, 4, 6])), play('Half a beat later', offHat([1, 3, 5, 7]))]},
    {id: 'turn-the-pattern', kind: 'move', title: 'Turn the pattern', explain: 'move', pictures: ['shape', 'row'], controls: ['turn', 'mute'],
      start: {parts: [FOUR, spread('hat', 8, 4, 0, EDIT)]}, goal: {key: 'turn', part: 1, value: 1}},
    {id: 'words', kind: 'name', title: 'On, off, syncopation', explain: 'name', pictures: ['row'], start: offHat([0, 3, 5]),
      terms: [{term: 'on the beat', text: 'on'}, {term: 'off the beat', text: 'off'}, {term: 'syncopation', text: 'syncopation'}]},
    {id: 'gaps-by-ear', kind: 'match', title: 'Find the gaps', explain: 'match', pictures: ['ring', 'row'], controls: ['strokes', 'mute'], start: offHat([]),
      targets: [{name: 'off-beat hi-hat', see: 'shown', beat: offHat([1, 3, 5, 7])}, {name: 'one on, one off', see: 'after', beat: offHat([0, 3])},
        {name: 'syncopated hi-hat', see: 'hidden', beat: offHat([0, 3, 5])}]},
    {id: 'your-syncopation', kind: 'make', title: 'Your own syncopation', explain: 'make', pictures: ['ring', 'row'], controls: ['strokes', 'tempo', 'sound'],
      start: {parts: [FOUR, part('snare', 8, [2, 6], EDIT), part('hat', 8, [1, 5], EDIT)]}, names: ['Off-beat groove']},
  ],
};

const spreadHat = (strokes, turn = 0, steps = 8) => ({parts: [FOUR, spread('high', steps, strokes, turn, EDIT)]});
const evenAndUneven = {
  format: RHYTHM_LESSON_FORMAT, id: 'even-and-uneven', version: 1, title: 'Even and uneven patterns',
  summary: 'Join the strokes on the ring and every rhythm has a shape. Some are regular, the interesting ones lean.',
  requires: ['off-the-beat'],
  start: {tempo: 100, ...spreadHat(4)},
  texts: {
    hear: 'The same eight steps with four strokes, then three, then five. Watch the shape that joins the strokes: a square, then two shapes that lean.',
    predict: 'Four strokes fit into eight steps as a perfect square. Now three strokes are spread over the eight steps as evenly as possible. What are the gaps between them?',
    reveal: 'Two gaps of three steps and one of two: 3 + 3 + 2. Eight cannot be split into three equal whole parts, so the pattern leans. You know it from Cuban music and from a great many pop songs.',
    move: 'Press Play. Change how many strokes are spread, on how many steps, and turn the shape. Try to reach five strokes. When does the shape become regular?',
    name: 'Three ideas you can now see and hear.',
    even: 'All gaps are the same, so the shape is regular. It feels steady, like a machine or a march.',
    uneven: 'Long and short gaps mixed. The rhythm gets a front and a back, and you can tell where it starts.',
    turning: 'The same gaps started from another stroke. The shape is the same, the feeling against the pulse is not.',
    match: 'Hear the target, then set Strokes and Turn until yours sounds the same. Count the strokes first, then find where the pattern starts. The last target is for your ear alone.',
    make: 'Look for a shape that keeps you moving. Odd numbers of steps are allowed: try 5 strokes on 13 steps, or 7 on 16.',
    complete: 'Even shapes feel steady and uneven shapes lean forward. Turning a shape changes how it sits on the pulse.',
  },
  steps: [
    {id: 'shapes', kind: 'hear', title: 'Rhythms have shapes', explain: 'hear', pictures: ['shape', 'row'],
      play: [play('Four strokes on eight steps', spreadHat(4)), play('Three strokes on eight steps', spreadHat(3)), play('Five strokes on eight steps', spreadHat(5))]},
    {id: 'three-into-eight', kind: 'predict', title: 'Three strokes into eight steps', explain: 'predict', reveal: 'reveal', pictures: ['shape', 'row'],
      options: [{id: 'equal', label: 'Three equal gaps'}, {id: 'lean', label: 'Two longer gaps and a shorter one'}, {id: 'bunch', label: 'Three strokes in a row, then a long gap'}], answer: 'lean',
      play: [play('Four strokes', spreadHat(4)), play('Three strokes', spreadHat(3), 3)]},
    {id: 'spread-and-turn', kind: 'move', title: 'Spread and turn', explain: 'move', pictures: ['shape', 'row'], controls: ['spread', 'steps', 'turn'],
      goal: {key: 'spread', part: 1, value: 5}},
    {id: 'words', kind: 'name', title: 'Even, uneven, turned', explain: 'name', pictures: ['shape', 'row'], start: spreadHat(3),
      terms: [{term: 'even', text: 'even'}, {term: 'uneven', text: 'uneven'}, {term: 'turning', text: 'turning'}]},
    {id: 'shape-by-ear', kind: 'match', title: 'Find the shape', explain: 'match', pictures: ['shape', 'row'], controls: ['spread', 'turn'],
      targets: [{name: 'three in eight', see: 'shown', beat: spreadHat(3)}, {name: 'five in eight', see: 'after', beat: spreadHat(5)}, {name: 'three in eight, turned', see: 'hidden', beat: spreadHat(3, 2)}]},
    {id: 'your-shape', kind: 'make', title: 'Your own shape', explain: 'make', pictures: ['shape', 'row'], controls: ['spread', 'steps', 'turn', 'tempo'], start: spreadHat(5, 0, 16), names: ['Leaning shape']},
  ],
};

const against = (steps, more = {}) => ({parts: [every('low', 4), every('high', steps, {...EDIT, ...more})]});
const twoAgainstEachOther = {
  format: RHYTHM_LESSON_FORMAT, id: 'two-against-each-other', version: 1, title: 'Two patterns against each other',
  summary: 'Three even strokes in the time of four. Two steady pulses that agree once in every round.',
  requires: ['even-and-uneven'],
  start: {tempo: 84, ...against(3)},
  texts: {
    hear: 'First four even strokes, then three even strokes in the same time, then both together. Each one is perfectly steady on its own.',
    predict: 'Four strokes on one ring, three on the other, both spread evenly over the same bar. How often will they strike at the same moment in one round?',
    reveal: 'Once, at the top, where both begin. After that they drift apart and meet again when the bar is over. The square and the triangle share just one corner.',
    move: 'Press Play and choose how many strokes the high block has. Mute one block, follow the other, then bring it back. End on 3 against 4.',
    name: 'Three words for two pulses at once.',
    polyrhythm: 'Two or more steady patterns with different numbers of strokes in the same time.',
    against: 'Musicians say “three against four”: three even strokes over four even strokes.',
    meeting: 'The moment when both strike together. It marks the start of the round, even with no accent.',
    match: 'The low block always plays four. Hear the target and choose how many strokes the high block has. Count the high strokes in one round of four low ones. The last target is for your ear alone.',
    make: 'Two rings, both yours. Choose the numbers, find a tempo and keep the pair you like best.',
    complete: 'Two steady pulses can share a bar and meet only at its start. You have finished the rhythm lessons: pulse, drums, division, off-beat, shape and polyrhythm.',
  },
  steps: [
    {id: 'four-then-three', kind: 'hear', title: 'Four, three, both', explain: 'hear', pictures: ['shape', 'row'],
      play: [play('Four even strokes', {parts: [every('low', 4)]}), play('Three even strokes', {parts: [every('high', 3)]}), play('Both together', against(3), 3)]},
    {id: 'how-often', kind: 'predict', title: 'How often do they meet?', explain: 'predict', reveal: 'reveal', pictures: ['shape', 'row'], start: {parts: [every('low', 4)]},
      options: [{id: 'never', label: 'Never'}, {id: 'once', label: 'Once'}, {id: 'three', label: 'Three times'}], answer: 'once',
      play: [play('Three against four', against(3), 3)]},
    {id: 'change-the-number', kind: 'move', title: 'Change the number', explain: 'move', pictures: ['shape', 'row'], controls: ['steps', 'mute'], choices: [2, 3, 5, 6, 8], start: against(8),
      goal: {key: 'steps', part: 1, value: 3}},
    {id: 'words', kind: 'name', title: 'Polyrhythm', explain: 'name', pictures: ['shape', 'row'],
      terms: [{term: 'polyrhythm', text: 'polyrhythm'}, {term: 'against', text: 'against'}, {term: 'meeting point', text: 'meeting'}]},
    {id: 'numbers-by-ear', kind: 'match', title: 'Which numbers?', explain: 'match', pictures: ['shape', 'row'], controls: ['steps', 'mute'], choices: [2, 3, 5, 6, 8], start: against(2),
      targets: [{name: 'three against four', see: 'shown', beat: against(3)}, {name: 'six against four', see: 'after', beat: against(6)}, {name: 'five against four', see: 'hidden', beat: against(5)}]},
    {id: 'your-pair', kind: 'make', title: 'Your own pair', explain: 'make', pictures: ['shape', 'row'], controls: ['steps', 'tempo', 'mute'],
      start: {parts: [every('low', 4, EDIT), every('high', 3, EDIT)]}, names: ['My polyrhythm']},
  ],
};

export const RHYTHM_LESSONS = Object.freeze([pulseAndTempo, kickSnareHat, dividingTheBeat, countingABar, offTheBeat, evenAndUneven, twoAgainstEachOther]);
