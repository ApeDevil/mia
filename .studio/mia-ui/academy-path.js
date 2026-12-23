// SPDX-License-Identifier: GPL-3.0-or-later
const stage = (id, title, aim, lessons, planned = []) => Object.freeze({id, title, aim, lessons: Object.freeze(lessons), planned: Object.freeze(planned)});

export const STAGES = Object.freeze([
  stage('sound', 'Music and sound', 'What music is made of, down to a single sound',
    ['inside-a-piece', 'sound-is-movement', 'high-low-loud-soft', 'shape-of-a-sound', 'colour-of-a-sound', 'drum-bass-or-melody']),
  stage('rhythm', 'Rhythm', 'When sounds happen', ['pulse-and-tempo', 'kick-snare-and-hat', 'dividing-the-beat', 'counting-a-bar', 'off-the-beat']),
  stage('melody', 'Melody', 'Notes, home and your first tune', ['ladder-of-notes', 'home', 'your-first-scale', 'make-a-tune']),
  stage('hands', 'Ear and hands', 'The same notes under your fingers', ['sound-and-keys', 'higher-and-lower', 'steps-and-names', 'octaves-and-registers']),
  stage('intervals', 'Intervals and scales', 'The distances between notes', ['first-intervals', 'major-and-minor-scales', 'every-interval']),
  stage('chords', 'Chords', 'Notes that sound together', ['building-chords', 'major-and-minor-chords', 'chords-on-every-degree', 'chord-progressions']),
  stage('piece', 'A whole piece', 'Beat, bass, chords and tune together', ['bass-meets-chords', 'build-your-own-piece'], ['Verse and chorus', 'Build and release']),
  stage('deeper-rhythm', 'Deeper rhythm', 'Patterns that lean, cross and swing', ['even-and-uneven', 'two-against-each-other'], ['Swing', 'Clave', 'Bars of five and seven']),
  stage('moving-chords', 'Chords that move well', 'How one chord leads to the next', [], ['How fast chords change', 'Turning a chord over', 'Small steps between chords', 'Why low chords get muddy', 'Endings that close and endings that wait']),
  stage('minor', 'Minor and five-note worlds', 'Other scales, other moods', [], ['Is minor really sad?', 'The raised seventh', 'Minor pentatonic and blues']),
  stage('chord-colour', 'Chord colour', 'Chords with more than three notes', [], ['Sevenths', 'Suspended and added notes', 'Ninths and beyond']),
  stage('borrowed', 'Same home, borrowed light', 'New colours without leaving home', [], ['Modes', 'Borrowed chords']),
  stage('moving-home', 'Moving home', 'Changing the key', [], ['The circle of fifths', 'A chord that points elsewhere', 'Changing key', 'Distant keys']),
  stage('tuning', 'Tuning and harmony in the ear', 'Why notes fit or rub', [], ['Smooth and rough', 'Why twelve notes', 'Tunings that are not twelve']),
  stage('traditions', 'Other traditions', 'Music built on other ideas', [], ['Jazz harmony', 'Maqam', 'Raga', 'Gamelan']),
]);

export const LESSON_PATH = Object.freeze(STAGES.flatMap(({id: stageId, lessons}, s) =>
  lessons.map((id, l) => Object.freeze({id, stage: stageId, number: `${s + 1}.${l + 1}`}))));

export const placeOf = id => LESSON_PATH.find(place => place.id === id) || null;
export const lessonAfter = id => { const at = LESSON_PATH.findIndex(place => place.id === id); return at < 0 ? null : LESSON_PATH[at + 1] || null; };
export const firstUnfinished = finished => LESSON_PATH.find(place => !finished(place.id)) || null;
