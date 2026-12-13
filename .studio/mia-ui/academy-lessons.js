// SPDX-License-Identifier: GPL-3.0-or-later
// The Academy's lessons (issue 108): app-owned, versioned data in the mia-academy-lesson/1 format (academy-model.js
// validateLesson). Data only, no code: targets are scale degrees of the lesson's key, resolved through the configured
// keyboard mapping when the lesson runs, so a lesson never names a switch, a host key or a letter it assumes.
// Explanations are separate texts by id (plain language, at most two sentences, with the why), so they can be
// reviewed, read aloud and later translated. A changed lesson gets a new version.
//
// Original material written for Mia; GPL-3.0-or-later like the software.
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
    },
  },
]);
