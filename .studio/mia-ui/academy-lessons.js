// SPDX-License-Identifier: GPL-3.0-or-later
// The Academy's lessons (issues 108 and 109): app-owned, versioned data in the mia-academy-lesson/1 format (academy-model.js
// validateLesson). Data only, no code: targets are scale degrees of the lesson's key, resolved through the configured
// keyboard mapping when the lesson runs, so a lesson never names a switch, a host key or a letter it assumes.
// Explanations are separate texts by id (plain language, at most two sentences, with the why), so they can be
// reviewed, read aloud and later translated. A changed exercise gets a new version. The small helpers below only
// shorten repeated event lists: LESSONS itself is plain JSON-compatible data.
//
// Original material written for Mia; GPL-3.0-or-later like the software.
//
// Musical orientation (issue 109) follows the introductory lesson: pitch as height apart from loudness, steps and the
// ladder with note names, octaves across both hands and their registers, and the first intervals heard apart and
// together. Each concept is heard first, then explained, then played with fading hints and finally found or
// recognised without them.
const up = (degrees, beats = 1, at = 0) => degrees.map((d, i) => ({notes: [d], at: at + i * beats, beats}));
const pair = (a, b, at = 0, velocity) => [{notes: [a], at, beats: 1, ...(velocity ? {velocity: velocity[0]} : {})},
  {notes: [b], at: at + 1.25, beats: 1.5, ...(velocity ? {velocity: velocity[1]} : {})}];
const both = (a, b, at = 0) => [{notes: [a, b], at, beats: 2}];
const left = degree => ({degree, hand: 'left'});
const right = degree => ({degree, hand: 'right'});
export const LESSONS = Object.freeze([
  {
    format: 'mia-academy-lesson/1', id: 'sound-and-keys', version: 1, title: 'Sound and keys', concept: 'sound-and-keys', requires: [],
    summary: 'Hear home, find it under your right index finger, meet one note per finger and find a note by ear.',
    tonal: {root: 0, scale: 'major', hands: ['right'], lowerRow: 'off', left: 3, right: 4},
    tempo: 84,
    steps: [
      {kind: 'listen', id: 'home', title: 'Home',
        play: [{notes: [1], at: 0, beats: 2}, {notes: [1], at: 3, beats: 1}, {notes: [2], at: 4, beats: 1}, {notes: [3], at: 5, beats: 1},
          {notes: [2], at: 6, beats: 1}, {notes: [1], at: 7, beats: 2}],
        explain: 'home.listen'},
      {kind: 'imitate', id: 'find-home', title: 'Find home', target: {notes: [1]}, hint: 'full', repeat: 2, explain: 'home.imitate'},
      {kind: 'listen', id: 'four-fingers', title: 'One note per finger',
        play: [{notes: [1], at: 0, beats: 1}, {notes: [3], at: 1, beats: 1}, {notes: [5], at: 2, beats: 1}, {notes: [7], at: 3, beats: 1},
          {notes: [1], at: 5, beats: 2}],
        explain: 'fingers.listen'},
      {kind: 'imitate', id: 'fingers-up', title: 'Climb the home keys', target: {sequence: [1, 3, 5, 7]}, hint: 'fade', repeat: 4, explain: 'fingers.imitate'},
      {kind: 'by-ear', id: 'which-finger', title: 'Find it by ear', pool: [{notes: [1]}, {notes: [3]}, {notes: [5]}], count: 6, explain: 'fingers.by-ear'},
      {kind: 'explore', id: 'play-freely', title: 'Play freely', allow: {degrees: [1, 2, 3, 4, 5, 6, 7, 8]}, explain: 'explore'},
    ],
    texts: {
      'home.listen': 'This is home: the note under your right index finger. Music in this key sounds finished when it lands here, which is why the little tune comes back to it.',
      'home.imitate': 'Rest your right index finger on the outlined key and play home. Hearing it right after the demonstration lets your ear and your finger learn the same note.',
      'fingers.listen': 'Each finger has its own home key, and the notes climb from index to pinky. The short bar under a key marks a home key, so you can find them without reading letters.',
      'fingers.imitate': 'Play the four home keys from index to pinky. The outlines fade as you get it right, and one hint comes back after a slip.',
      'fingers.by-ear': 'Now nothing is outlined: listen to the note and find it with your index, middle or ring finger. Trying a few keys is part of learning; only a find on the first try counts as found by ear.',
      'explore': 'Play freely with your right hand on the home keys and the keys just above them; held notes are named as you play. Escape or All notes off silences everything at once.',
      'complete': 'You heard home, found it, played one note per finger and found notes by ear. Come back to it on another day: finding it again after a break is what makes it stay.',
    },
  },
  {
    format: 'mia-academy-lesson/1', id: 'higher-and-lower', version: 1, title: 'Higher and lower', concept: 'pitch-direction', requires: ['sound-and-keys'],
    summary: 'Tell pitch from loudness, hear whether a note goes up or down, and echo two notes back.',
    tonal: {root: 0, scale: 'major', hands: ['right'], lowerRow: 'off', left: 3, right: 4},
    tempo: 84,
    steps: [
      {kind: 'listen', id: 'louder-or-higher', title: 'Louder is not higher',
        play: [{notes: [1], at: 0, beats: 2, velocity: 40}, {notes: [1], at: 2.5, beats: 2, velocity: 115}, {notes: [1], at: 5.5, beats: 1.5}, {notes: [5], at: 7.25, beats: 2}],
        explain: 'pitch.listen'},
      {kind: 'choose', id: 'which-way', title: 'Higher, lower or the same?',
        options: [{id: 'higher', label: 'Higher'}, {id: 'lower', label: 'Lower'}, {id: 'same', label: 'The same note'}],
        pool: [{play: pair(1, 5), answer: 'higher'}, {play: pair(5, 1), answer: 'lower'}, {play: pair(3, 3, 0, [45, 115]), answer: 'same'},
          {play: pair(2, 4), answer: 'higher'}, {play: pair(6, 3), answer: 'lower'}, {play: pair(5, 5, 0, [115, 45]), answer: 'same'},
          {play: pair(1, 2), answer: 'higher'}, {play: pair(8, 7), answer: 'lower'}],
        count: 8, explain: 'pitch.choose'},
      {kind: 'listen', id: 'where-is-higher', title: 'Where higher is', play: [...up([1, 2, 3, 4, 5]), ...up([5, 4, 3, 2, 1], 1, 6)], explain: 'direction.listen'},
      {kind: 'imitate', id: 'climb-up', title: 'Three steps up', target: {sequence: [1, 2, 3]}, hint: 'fade', repeat: 4, explain: 'direction.up'},
      {kind: 'imitate', id: 'climb-down', title: 'Three steps down', target: {sequence: [5, 4, 3]}, hint: 'fade', repeat: 4, explain: 'direction.down'},
      {kind: 'by-ear', id: 'echo-two', title: 'Echo two notes', pool: [{sequence: [1, 3]}, {sequence: [3, 1]}, {sequence: [1, 5]}, {sequence: [5, 3]}, {sequence: [3, 4]}],
        count: 6, explain: 'direction.echo'},
      {kind: 'explore', id: 'play-freely', title: 'Play freely', allow: {degrees: [1, 2, 3, 4, 5, 6, 7, 8]}, explain: 'explore'},
    ],
    texts: {
      'pitch.listen': 'The same note twice, soft and then loud: it got louder but not higher. Then home and a note above it: that one is higher, and that height is what musicians call pitch.',
      'pitch.choose': 'Mia plays two notes, one after the other: is the second higher, lower or the very same note? Only the height counts, not the loudness.',
      'direction.listen': 'Watch the lit keys: notes climb from your index finger towards your pinky, and each upper key is one step above the home key below it. Coming back down walks towards the index finger again.',
      'direction.up': 'Climb three steps from home: index home, index upper, middle home. A step is the smallest move in the ladder, so each note is just a little higher.',
      'direction.down': 'Now come down three steps from the ring finger: ring home, middle upper, middle home. Listen to the pitch fall as your hand moves towards the index finger.',
      'direction.echo': 'Mia plays two notes; play them back in the same order. First hear whether the second goes up or down, then find how far.',
      'explore': 'Play pairs of notes and listen for up and down: the higher one is always closer to your pinky. Escape or All notes off silences everything at once.',
      'complete': 'You can now tell pitch from loudness and hear which way a melody moves. Come back on another day: hearing it again after a break is what makes it stay.',
    },
  },
  {
    format: 'mia-academy-lesson/1', id: 'steps-and-names', version: 1, title: 'Steps and note names', concept: 'scale-ladder', requires: ['higher-and-lower'],
    summary: 'Climb the eight-step ladder from home to home, learn the letter names on it, and echo short tunes.',
    tonal: {root: 0, scale: 'major', hands: ['right'], lowerRow: 'off', left: 3, right: 4},
    tempo: 84,
    steps: [
      {kind: 'listen', id: 'the-ladder', title: 'The ladder', play: [...up([1, 2, 3, 4, 5, 6, 7, 8]), {notes: [8], at: 9, beats: 1}, ...up([7, 6, 5, 4, 3, 2, 1], 1, 10)],
        explain: 'ladder.listen'},
      {kind: 'imitate', id: 'ladder-up', title: 'Climb the ladder', target: {sequence: [1, 2, 3, 4, 5, 6, 7, 8]}, hint: 'fade', repeat: 4, explain: 'ladder.imitate'},
      {kind: 'listen', id: 'names', title: 'Letter names', play: up([1, 2, 3, 4, 5, 6, 7, 8], 1.5), explain: 'names.listen'},
      {kind: 'by-ear', id: 'find-by-name', title: 'Find it by name', cue: 'name',
        pool: [{notes: [2]}, {notes: [3]}, {notes: [4]}, {notes: [5]}, {notes: [6]}, {notes: [7]}, {notes: [8]}], count: 7, explain: 'names.find'},
      {kind: 'imitate', id: 'short-tune', title: 'A short tune', target: {sequence: [3, 2, 1, 2, 3, 3, 3]}, hint: 'fade', repeat: 4, explain: 'tune.imitate'},
      {kind: 'by-ear', id: 'echo-three', title: 'Echo three notes',
        pool: [{sequence: [1, 2, 3]}, {sequence: [3, 2, 1]}, {sequence: [1, 3, 5]}, {sequence: [5, 4, 3]}, {sequence: [3, 4, 5]}, {sequence: [5, 3, 1]}],
        count: 6, explain: 'echo.three'},
      {kind: 'explore', id: 'play-freely', title: 'Play freely', allow: {degrees: [1, 2, 3, 4, 5, 6, 7, 8]}, explain: 'explore'},
    ],
    texts: {
      'ladder.listen': 'Eight notes climb in steps from home to the next home and back: that ladder is the scale of this key. Each finger plays two neighbours, first its home key and then the key above it.',
      'ladder.imitate': 'Climb all eight steps, index finger to pinky, home key then upper key each time. The outlines fade as you get it right, and one comes back after a slip.',
      'names.listen': 'Notes have letter names from A to G, and after G the letters start again; in this key home is C, so the ladder reads C D E F G A B C. The number after a letter says which octave it is in, so C4 is home and C5 the home above it.',
      'names.find': 'Find each note by its letter name, written under the step number on the keys. It sounds when you find it, so your ear learns the name with your finger.',
      'tune.imitate': 'A short tune of steps and repeated notes: 3 2 1 2 3 3 3. A tune is just a path along the ladder, so knowing the steps lets you play it.',
      'echo.three': 'Mia plays three notes; play them back. Listen for up and down first, then for steps or skips.',
      'explore': 'Make up your own short tunes along the ladder and say the letter names as you play. Escape or All notes off silences everything at once.',
      'complete': 'You climbed the scale, met its letter names and echoed short tunes. Come back on another day: finding it again after a break is what makes it stay.',
    },
  },
  {
    format: 'mia-academy-lesson/1', id: 'octaves-and-registers', version: 1, title: 'Octaves and both hands', concept: 'octave', requires: ['steps-and-names'],
    summary: 'Hear why notes an octave apart share a name, find the same note in both hands, and meet two keys that sound one note.',
    tonal: {root: 0, scale: 'major', hands: ['right', 'left'], lowerRow: 'off', left: 3, right: 4},
    tempo: 84,
    steps: [
      {kind: 'listen', id: 'octave', title: 'The octave', play: [{notes: [1], at: 0, beats: 2}, {notes: [8], at: 2.5, beats: 2}, {notes: [1, 8], at: 5, beats: 3}],
        explain: 'octave.listen'},
      {kind: 'imitate', id: 'octave-together', title: 'Play an octave', target: {notes: [1, 8]}, hint: 'fade', repeat: 3, explain: 'octave.imitate'},
      {kind: 'listen', id: 'left-hand', title: 'The left hand', play: [...up([left(1), left(3), left(5), left(8)]), {notes: [left(1)], at: 5, beats: 1.5}, {notes: [right(1)], at: 6.75, beats: 1.5}, {notes: [right(8)], at: 8.5, beats: 2}],
        explain: 'left.listen'},
      {kind: 'imitate', id: 'three-homes', title: 'Home, low to high', target: {sequence: [left(1), right(1), right(8)]}, hint: 'fade', repeat: 4, explain: 'left.imitate'},
      {kind: 'listen', id: 'two-keys', title: 'Two keys, one note', play: [{notes: [left(8)], at: 0, beats: 2}, {notes: [right(1)], at: 2.5, beats: 2}, {notes: [left(8), right(1)], at: 5, beats: 2}],
        explain: 'same.listen'},
      {kind: 'by-ear', id: 'find-the-height', title: 'Find it by name, both hands', cue: 'name',
        pool: [{notes: [left(1)]}, {notes: [right(1)]}, {notes: [right(8)]}, {notes: [left(5)]}, {notes: [right(5)]}, {notes: [left(3)]}, {notes: [right(3)]}], count: 7, explain: 'height.find'},
      {kind: 'by-ear', id: 'which-home', title: 'Which home?', pool: [{notes: [left(1)]}, {notes: [right(1)]}, {notes: [right(8)]}], count: 6, explain: 'height.ear'},
      {kind: 'explore', id: 'play-freely', title: 'Play freely', allow: {degrees: [1, 2, 3, 4, 5, 6, 7, 8]}, explain: 'explore'},
    ],
    texts: {
      'octave.listen': 'Home, then the note eight steps up, then both together: they share the letter name and blend almost into one sound. That distance is an octave, and the higher note vibrates exactly twice as fast as the lower one.',
      'octave.imitate': 'Hold home and the pinky\'s upper key together. The two notes melt into one, which is why they share a letter.',
      'left.listen': 'Your left hand plays the same ladder one octave lower, climbing from its index finger towards its pinky. So the same finger plays the same letter in both hands, only lower on the left.',
      'left.imitate': 'Play the three Cs from low to high: left index home, right index home, right pinky upper key. Each is an octave above the last.',
      'same.listen': 'The left pinky\'s upper key and your right index home key sound the very same note, C4. Wherever C4 is asked, either key is right, because Mia listens to the pitch, not to which key you pressed.',
      'height.find': 'Find each note at its exact height: C3, C4 and C5 share a letter but live in different places. The number tells you which: 3 is the left hand, 5 the top of the right.',
      'height.ear': 'Now by ear: Mia plays a C, low, middle or high; find the one at that height. Compare it with the homes you know if you are unsure.',
      'explore': 'Play the same letter in both hands and in both places of a hand, and hear how octaves blend. Escape or All notes off silences everything at once.',
      'complete': 'You know why octaves share a name and where each C lives on your keyboard. Come back on another day: finding it again after a break is what makes it stay.',
    },
  },
  {
    format: 'mia-academy-lesson/1', id: 'first-intervals', version: 1, title: 'First intervals', concept: 'intervals-from-home', requires: ['octaves-and-registers'],
    summary: 'Hear a step, a third, a fifth and an octave from home, one after the other and together, then name and play them.',
    tonal: {root: 0, scale: 'major', hands: ['right'], lowerRow: 'off', left: 3, right: 4},
    tempo: 80,
    steps: [
      {kind: 'listen', id: 'apart', title: 'One after the other', play: [...pair(1, 2), ...pair(1, 3, 3.5), ...pair(1, 5, 7), ...pair(1, 8, 10.5)], explain: 'apart.listen'},
      {kind: 'imitate', id: 'third-apart', title: 'Home and the third', target: {sequence: [1, 3]}, hint: 'fade', repeat: 4, explain: 'third.imitate'},
      {kind: 'imitate', id: 'fifth-apart', title: 'Home and the fifth', target: {sequence: [1, 5]}, hint: 'fade', repeat: 4, explain: 'fifth.imitate'},
      {kind: 'listen', id: 'together', title: 'Together', play: [...both(1, 2), ...both(1, 3, 2.5), ...both(1, 5, 5), ...both(1, 8, 7.5)], explain: 'together.listen'},
      {kind: 'imitate', id: 'third-together', title: 'Third together', target: {notes: [1, 3]}, hint: 'fade', repeat: 3, explain: 'together.third'},
      {kind: 'imitate', id: 'fifth-together', title: 'Fifth together', target: {notes: [1, 5]}, hint: 'fade', repeat: 3, explain: 'together.fifth'},
      {kind: 'choose', id: 'name-it', title: 'Which interval?',
        options: [{id: 'step', label: 'A step'}, {id: 'third', label: 'A third'}, {id: 'fifth', label: 'A fifth'}, {id: 'octave', label: 'An octave'}],
        pool: [{play: pair(1, 2), answer: 'step'}, {play: pair(1, 3), answer: 'third'}, {play: pair(1, 5), answer: 'fifth'}, {play: pair(1, 8), answer: 'octave'},
          {play: both(1, 2), answer: 'step'}, {play: both(1, 3), answer: 'third'}, {play: both(1, 5), answer: 'fifth'}, {play: both(1, 8), answer: 'octave'}],
        count: 8, explain: 'name.choose'},
      {kind: 'by-ear', id: 'play-the-second', title: 'Play the second note', context: [1], pool: [{notes: [2]}, {notes: [3]}, {notes: [5]}, {notes: [8]}], count: 8, explain: 'second.ear'},
      {kind: 'by-ear', id: 'play-both', title: 'Play both together', pool: [{notes: [1, 3]}, {notes: [1, 5]}, {notes: [1, 8]}], count: 6, explain: 'both.ear'},
      {kind: 'explore', id: 'play-freely', title: 'Play freely', allow: {degrees: [1, 2, 3, 4, 5, 6, 7, 8]}, explain: 'explore'},
    ],
    texts: {
      'apart.listen': 'Four distances from home, one note after the other: a step, a third, a fifth and an octave. Count the ladder from home, starting at 1, and the number you land on names the interval.',
      'third.imitate': 'Play home, then the third: skip one step and land on the middle finger\'s home key. Two notes one after the other make a melodic interval.',
      'fifth.imitate': 'Play home, then the fifth on the ring finger\'s home key. The fifth sounds open and steady, which is why so many tunes leap to it.',
      'together.listen': 'The same four intervals with both notes at once. The octave and the fifth blend because their notes share many overtones; the step rubs because they share few.',
      'together.third': 'Hold home and the third together: index and middle home keys. A third sounds warm and full, the start of most chords.',
      'together.fifth': 'Hold home and the fifth together: index and ring home keys. Listen to how hollow and stable it sounds compared with the third.',
      'name.choose': 'Mia plays an interval from home, apart or together: which one is it? If you are unsure, play home and count up the ladder on your keyboard.',
      'second.ear': 'Mia plays home and then another note: play that second note. Sing or hum the distance first if it helps.',
      'both.ear': 'Now both notes sound together: find and hold the two keys you heard. Home is always one of them.',
      'explore': 'Hold two keys and listen to how well they blend; try every distance from home. Escape or All notes off silences everything at once.',
      'complete': 'You heard and played steps, thirds, fifths and octaves, apart and together, and named them by ear. Come back on another day: recognising them again after a break is what makes it stay.',
    },
  },
]);
