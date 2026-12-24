# Academy

The Academy teaches music by ear on the artist's own keyboard, sound itself through [sound lessons](#sound-lessons), rhythm through [rhythm lessons](#rhythm-lessons), and melody and whole pieces through [melody and piece lessons](#melody-and-piece-lessons). All of them stand on one numbered [path](#the-path) ([program #106](https://github.com/ApeDevil/mia/issues/106)). It is a top-level destination beside Projects, Studio, Library, Lab and Masters, and it needs no project: it never opens, reads or edits one. The research, curriculum and decisions behind it are in the [A0 report](../roadmap/academy-a0.md); this page describes what is built. A1 ([#108](https://github.com/ApeDevil/mia/issues/108)) is the foundation: the destination, the lesson model and runner, the shared playable surface and one introductory lesson. A2 ([#109](https://github.com/ApeDevil/mia/issues/109)) adds the musical orientation lessons and the recognition, by-name and practise-again forms they need. A3 ([#110](https://github.com/ApeDevil/mia/issues/110)) adds the musical combinations (scales, intervals, chords and progressions) with steps in their own key, chord progressions as targets, explicit chord rules and recall from memory. A4 ([#111](https://github.com/ApeDevil/mia/issues/111)) adds adaptive practice: a deterministic review scheduler over the lessons' own steps that keeps finding keys, playing what you hear and naming what you hear apart, separates guided success from independent recall over days, brings weaker items back sooner and checks secure ones in keys they were not learned in.

The first scope follows the A0 recommendations D1 to D9, which the owner had not yet answered when A1 was built: a sixth destination (D1), the LYNX v4 as the only keyboard with pointer and touch on the diagram as the generic input (D2), text explanations with reading aloud only through voices that run on this device (D3), progress in the browser (D4), lessons as app-owned data in the repository (D5), degree numbers first and letter names second (D6), Academy key settings separate from the Keyboard's (D7), Academy checks run by the implementing thread rather than in hosted CI (D8) and the lower row off in early lessons (D9).

## Modules

| Module | Role |
| --- | --- |
| `mia-ui/academy.js` | The Academy view: lesson list, lesson runner, the playable surface with its three key states, demonstrations, reading aloud, safety |
| `mia-ui/academy-model.js` | Pure model that imports only the pitch shapes: lesson validation, targets through the mapping, demonstration schedules, the hint ladder, the runner as one reducer, the progress record |
| `mia-ui/academy-lessons.js` | The lessons: versioned data in the `mia-academy-lesson/1` format, no code |
| `mia-ui/pitch-shape.js`, `mia-ui/pitch-shape-pictures.js` | The pitch shapes of the keyboard lessons (note, distance, triad, scale, chord row) with their controls, sound and words; the ladder, wave and phrase pictures drawn from them. Pure |
| `mia-ui/lesson-phrase.js`, `mia-ui/kept-phrases.js`, `mia-ui/phrase-player.js` | A phrase the learner plays, the collection of kept phrases, and its player in the Lab |
| `mia-ui/academy-practice.js` | Pure adaptive practice without imports, clock or randomness: practice items and their skills, the skill record, the schedule, session plans, a session as a lesson, export and import |
| `mia-ui/keyboard-surface.js` | The playable surface shared with LYNXtone in Studio: binding, musical-mode key handling and the diagram |
| `mia-ui/tonal-axis.js` | The Tonal Axis: one octave of pitch as a line, pure and without imports, with its HTML view; drawn above the keys of every LYNXtone surface through `keyboard-surface.js` ([#140](https://github.com/ApeDevil/mia/issues/140)) |

The app loads `academy.js` with the first visit to the Academy, so opening Mia fetches none of these modules.

## The path

The Academy page is one path read from top to bottom (owner request of 2026-12-23, no issue). `mia-ui/academy-path.js` is its only owner: fifteen stages in order, the lessons of each, and the titles of lessons that are planned. Numbers (1.1, 1.2, 2.1) follow from the order and are written nowhere else.

| Stage | Lessons |
| --- | --- |
| 1 Music and sound | Inside a piece of music, then the five sound lessons |
| 2 Rhythm | Pulse and tempo, Kick, snare and hat, Dividing the beat, Counting a bar, Off the beat |
| 3 Melody | The ladder of notes, Home, Your first scale, Make a tune |
| 4 Ear and hands | Sound and keys, Higher and lower, Steps and note names, Octaves |
| 5 Intervals and scales | First intervals, Major and minor scales, Every interval |
| 6 Chords | Building chords, Major and minor chords, Chords on every degree, Chords in a row |
| 7 A whole piece | Bass meets the chords, Build your own piece |
| 8 Deeper rhythm | Even and uneven patterns, Two patterns against each other |
| 9 to 15 | Titles only, marked *Not written yet*: chords that move well, minor and five-note worlds, chord colour, modes and borrowed chords, moving home, tuning, other traditions |

Reasons for this order:

* It opens with a whole piece and not with a single wave, because a beginner already hears beat, tune and ending and lacks only the names. The first lesson gives the names and every later stage opens up one of the layers.
* A tune and the feeling of home come before note names and keys, which are labels for something already heard. *Every interval* comes late for the same reason.
* The ladder (pitch upwards, time to the right) is the one picture of pitch. The piano is shown as the same ladder on its side. Circles stay with rhythm, so that one shape never means two things.
* Nothing is locked. One lesson is marked as the next: the first unfinished one from the top.

No study compares complete orders of music theory for adults. The order is a synthesis, and it is one file to change. Every lesson comes after the lessons in its `requires`; `verify-academy-piece.mjs` holds that rule. Practice stands below the path, and items that are due add a button at the top.

## Reuse, not a second keyboard

The Academy plays through the same layers as [LYNXtone in Studio](keyboard-controller.md): the built-in LYNX v4 descriptor, this browser's binding and calibration of it (read, never written), `mapLayout()` for the effective LYNXtone mapping, `createNoteState()` for the note lifecycle, the musical-mode rules and the one audition host (`createAudition`, at most 16 voices, the −6 dBFS ceiling) on the page's one audio context. The binding, the key-event decision and the diagram are one module both workspaces mount (`keyboard-surface.js`). Each lesson sets its own root, scale, registers and lower row for the Academy's surface; the Keyboard workspace's saved settings are never read for a lesson or changed by one. The default sound is the reference tone; thumb controls (register, sustain, dynamics) are not used in lessons.

## Lessons

A lesson is versioned data. Its targets are musical: scale degrees 1 to 8 of the lesson's key, optionally the lowered degree of the lower key, in one hand. A note may name its own hand (`{"degree": 8, "hand": "left"}`), so one target can cross both hands and their registers; every hand a lesson names must be one of its `tonal.hands`. They are resolved through the effective mapping when the lesson runs, so a lesson never names a switch, a host key or a letter, and it follows the layout, root, scale and registers. A target the mapping cannot play (a lower key that is unassigned, a hand the layout does not have) makes the step say so and offer Skip; another key is never played in its place. Played notes are judged by pitch, so two switches that sound the same note are the same answer.

```json
{"format": "mia-academy-lesson/1", "id": "sound-and-keys", "version": 2, "title": "Sound and keys",
 "tonal": {"root": 0, "scale": "major", "hands": ["right"], "lowerRow": "off", "left": 3, "right": 4}, "tempo": 84,
 "steps": [
   {"kind": "listen", "id": "home", "picture": {"shape": {"kind": "note"}}, "play": [{"notes": [1], "at": 0, "beats": 2}, "…"], "explain": "hear"},
   {"kind": "predict", "id": "next-finger", "picture": {"shape": {"kind": "scale"}}, "options": [{"id": "skip", "label": "Step 3, one step skipped"}, "…"], "answer": "skip", "play": ["…"], "explain": "predict", "reveal": "reveal"},
   {"kind": "move", "id": "walk-the-ladder", "picture": {"shape": {"kind": "note"}}, "controls": ["degree"], "goal": {"degree": 8}, "explain": "move"},
   {"kind": "name", "id": "words", "picture": {"shape": {"kind": "scale"}}, "terms": [{"term": "step", "text": "step"}, "…"], "explain": "name"},
   {"kind": "imitate", "id": "fingers-up", "target": {"sequence": [1, 3, 5, 7]}, "hint": "fade", "repeat": 4, "explain": "climb"},
   {"kind": "by-ear", "id": "which-finger", "pool": [{"notes": [1]}, {"notes": [3]}, {"notes": [5]}], "count": 6, "explain": "ear"},
   {"kind": "make", "id": "your-phrase", "names": ["My first phrase"], "explain": "make"}],
 "texts": {"hear": "You know this feeling: …"}}
```

A `picture` names a pitch shape and how it is drawn: as the `ladder` (pitch upwards, one row for each half step, home highlighted, distances as brackets) or as `waves` over the same short time. Only listen, predict, move and name steps show one: a step that tests the ear or the hand never does. A `move` step names up to three controls of its shape and an optional goal the start does not already meet.

A target is `{"notes": [...]}` (sounding together: one note or a chord, complete when every note is held) or `{"sequence": [...]}` (one after another, each element a note or a chord `{"notes": [...]}`, so a chord progression is one target; a demonstration gives a note one beat and a chord two). A demonstration event may carry a `velocity` (1–127), used to play the same note soft and loud. A by-ear step may ask by `"cue": "name"` (the note name is shown, nothing is played) instead of by sound, and a by-ear step by sound may play a `context` (home) before each question. A `choose` step names `options` and a `pool` of `{play, answer}` items: Mia plays an item with nothing lit and the learner picks the answer, so recognising is practised apart from finding keys. A `make` step may name `allow.hands`; it defaults to the lesson's hands. A by-ear or choose step whose pool has any item the mapping cannot play is unreachable as a whole: an item is never dropped in silence. A target's `match` is the explicit rule for what counts as the right notes:

| `match` | Counts | Used for |
| --- | --- | --- |
| `pitch` (default) | exactly these pitches; two keys that sound the same pitch are the same answer | notes, intervals, a chord in the shape being taught |
| `chord` | the same pitch classes in any octave, order, hand, inversion or doubling, each at least once; any other note is a slip | a chord played anywhere, chords found by ear, progressions |
| `root-position` | as `chord`, and the lowest held note of the chord is its root (the first note listed); with another note lowest the step says so and waits, without counting a slip | V with its root at the bottom across both hands |

A step may name its own key, `"tonal": {"root", "scale", "lowerRow"}` (each optional; registers stay the lesson's), so a lesson can play the minor scale with the same fingers or a progression from another home. An imitate step's `hint` is `full`, `fade` or `recall`: recall starts from memory with nothing outlined, brings one hint layer back after a slip and fades it again. A `make` step's `allow.lower` offers the lower keys too. Explanations are separate short texts by id, in plain sentences, so they can be reviewed, read aloud and later translated. `validateLesson()` refuses an unknown format, kind or text id, degrees outside 1 to 8, duplicate step ids and out-of-range counts, and returns a frozen copy.

### The lessons

All lessons play from C with the default registers (left 3, right 4); each builds on the one before it. The lower row is off (A0 D9) except in major-key steps that play a lowered degree (the minor third); a minor-key step never uses it. The lessons follow the same teaching method as the sound, rhythm and piece lessons: hear it, guess, change it yourself, learn the words, then play and recognise it with fading help, and make something of your own. A word appears after the experience it names and stands on the picture where the picture can show it. Version 2 (2026-12-24) added the guess, move, words and make steps; practice items kept their ids where the exercise is unchanged. Calling minor sad is described as a habit, not as a rule.

| Lesson | Concept | What the learner does |
| --- | --- | --- |
| **Sound and keys** (A1) | Home and one note per finger | Listen to a tune that leaves home and returns; find home; guess what the next finger plays; move a note up the ladder; learn step, home key and upper key; climb the four home keys with fading hints; find home, the third or the fifth by ear; keep a first phrase |
| **Higher and lower** (A2) | Pitch as height, apart from loudness; direction | Hear one note soft, then loud, and guess what changes on the ladder; move pitch and loudness apart; name eight pairs as higher, lower or the same (two differ only in loudness); climb three steps up and down to unaided; echo two-note figures by ear; keep a phrase |
| **Steps and note names** (A2) | The ladder, letter names, short tunes | Hear and climb all eight steps to unaided; guess which letter follows G; move a note and read its letter; find seven notes by name; play a short tune; echo three-note figures by ear; keep a tune |
| **Octaves and both hands** (A2) | Octave repetition, the same note in both registers, two keys with one pitch | Hear low C and high C; guess how much faster the high one swings; widen a distance until the waves fit; hold the octave; hear the left hand an octave lower; play the three Cs; guess how many notes the left pinky's upper key and the right index home key make (one); find C3 to C5, G3, G4, E3 and E4 by name; keep a phrase for both hands |
| **First intervals** (A2) | Step, third, fifth and octave from home, apart and together | Hear four distances; guess what stays the same when a pair moves; stretch and slide a distance; play the third and the fifth apart and together; name eight intervals; play the second note after home by ear; find two notes heard together; keep a phrase of pairs |
| **Major and minor scales** (A3) | What a scale is, whole and half steps, the minor scale, the third that decides the colour, a scale from another home | Hear five notes twice and guess which one moved; switch the scale and slide its home on the ladder; tell whole from half steps; hear and climb C minor on the same keys (a step in its own key); recognise major and minor; climb G major with the same fingers, then play it from memory; keep a tune in C minor |
| **Every interval from home** (A3) | Intervals named by counting steps, the fourth, sixth and seventh, the two sizes of third | Hear every interval from home; stretch a distance through all of them; play the fourth, sixth and seventh; name six intervals; play the second note after home by ear; guess whether both thirds are the same size and learn major and minor third; keep a phrase of leaps |
| **Building chords** (A3) | A triad as two stacked thirds, the three-finger shape on both rows, a chord in any octave and order | Hear thirds stack into C E G; hold it; stack one, two and three notes on any step; learn chord, triad and root; hold the triad on 2; guess whether C, E and G in other octaves are still a C chord; play a C chord anywhere under the chord rule; find chords by ear in any position; keep chords of your own |
| **Major and minor chords** (A3) | Major and minor triads, one finger apart; which chords of the key are which | Hear C, C minor, C and guess which note moved; move the middle note; hold C minor; switch major, minor, major moving only the middle finger; hear the triads on 1 to 4; recognise major and minor chords (never a gate: the answer can always be shown); find C or C minor by ear; keep a phrase |
| **Chords on every degree** (A3) | The triad on every degree, inversions, the diminished chord on 7 | Hear and climb the chords on 1 to 4; guess what the chord on 7 is; build a chord on every step and turn it over; hear and play the chord on 5 inverted in one hand and in root position across both hands; recognise major, minor and diminished; find I, IV, V and vi by ear in any position; keep a phrase of chords |
| **Chords in a row** (A3) | I IV V I and I vi IV V with the shapes that move least, endings, the same progression in a second key | Hear I IV V I and guess how many fingers move; choose the ending and how far the notes move; play I IV V I (a shared note may stay held); tell finished from unfinished endings; hear and play I vi IV V I; play I IV V I in G with the same shapes, then I vi IV V I in G from memory; find a chord after home by ear; keep a progression in G |

The A3 claims are checked with every lesson transposed to C, G, D, B♭, A and F♯ and with other registers: whole and half steps (the major scale W W H W W W H, the minor W H W W H W W on the same switches), every interval's size, the two thirds, chord qualities major, minor, minor, major, major, minor, diminished on 1 to 7 with 1 to 4 in root position and 5 to 7 inverted in one hand, V in root position across both hands, major to minor by one finger (the middle finger's lower key), finished endings returning to the home chord, and the progression in G on the same switches as in C. The orientation claims are checked in every key the checks use: a "higher" item is higher and a "fifth" is seven semitones on the notes the mapping actually plays, in C, G and B♭ major, A minor, D dorian and with other registers. The statement that the left pinky's upper key and the right index home key are the same note holds for the lesson's default registers, which the lesson sets for itself.

### Counting a bar

The lesson **Counting a bar** ([issue 192](https://github.com/ApeDevil/mia/issues/192), program 189) teaches musical position with the same words as the Beat Maker: a **Beat** is the counted pulse of the meter, a **Bar** one measure of it, and **Steps** divide the bar evenly. Since version 2 it is a [rhythm lesson](#rhythm-lessons) on the ring. Its `counts` picture is the row with the count of every step above it (`1 e & a 2 e & a …`). Every count comes from `mia-ui/musical-time.js`, the module the Beat Maker's Step inspector reads, so both name the same step identically: in one straight 16-step bar of 4/4 step 5 is beat 2 and step 7 the & of 2.

## The runner

A step in its own key is mapped when it is entered: the view gives the runner `mapFor` (settings → mapping through the same `bindLayout`), so the model needs no keyboard mapping of its own, the surface, its labels and the demonstrations follow the step, and the mapping is made once per change of key, not per step. Notes held when the key changes are released first. Notes outside the step's scale (the lower keys) are spelled with flats (E♭4, not D♯4). Each step is one stage of the [sound-first loop](../roadmap/academy-a0.md#5-the-sound-first-teaching-loop). The runner is one reducer, `step(state, event) → {state, effects}`, tested in Node.

* **Listen**: a demonstration plays with its keys lit as demonstrated; nothing is asked and Continue is always available.
* **Guess first** (`predict`): the learner answers before anything is explained. Any answer reveals the explanation and the picture, plays the example and lets them go on.
* **Try it** (`move`): sliders and buttons change a pitch shape. The picture, the words under the controls and the sound follow each change, and the keys and rungs that sound light together. Continue waits until every control was tried and the goal is reached.
* **Words** (`name`): term cards, with the words on the picture where it can show them.
* **Imitate**: the expected keys are outlined at the current hint level and the learner plays them `repeat` times. With `"hint": "fade"` a clean pass removes one hint layer (all keys → the first key only → finger and hand named in words → nothing) and a slip brings one back and restarts the pattern. Continue waits until the step is done. **Hear it** plays the target again; while keys are still outlined it lights them, from the finger-name level on it is only heard, so a replay never turns an unaided try into a guided one. A clean pass at the last level counts as **unaided**, apart from first tries; replays are counted too, as information.
* **By ear**: **Play the note** plays one item of the pool with nothing lit (after the step's context, when it has one); the learner finds it. **By name** shows the note's letter and octave (E4) instead and plays nothing; **Show the answer** appears after a first wrong key. A round deals every item before repeating one and never asks the same item twice in a row. A wrong note asks to listen again; after two, **Show the answer** outlines it and plays it, and that question no longer counts as found by ear. The next question plays itself after a short pause. Only unrevealed first tries count.
* **Which one?** (`choose`): **Play it** plays an item with nothing lit and the answers become available; a wrong answer is crossed out, after a miss **Show the answer** outlines the right one with a dashed border and plays the item lit, and that question no longer counts as recognised. The next question plays itself.
* **Practise again**: a finished imitate, by-ear or choose step can be repeated from its start (a new round for questions, every hint back for imitation) as often as the learner likes; the result already recorded stays.
* Under a `chord` or `root-position` rule the hint line says what counts, the outline shows the demonstrated shape, and a note in another octave or order is accepted with a word on why. Keys of a chord can arrive in any order (a chord pressed at once arrives as separate key events); the chord is complete when all its notes are held. In a progression a note shared with the previous chord may stay held.
* **Make your own** (`make`): the learner plays freely; keys outside the step's degrees are dimmed (they still sound) and a held chord is named with the Keyboard's `chordName()`. What they play is written on a phrase picture (up to 64 notes or 60 seconds; a long pause is shortened to two seconds). They can play it back, start over, or keep it under a name. Kept phrases are stored in this browser (`mia:kept-phrases`) and listed in the Lab under **From lessons**. Keeping is never required.
* Any unfinished step can be skipped and is recorded as skipped, as in the other lessons.

Nothing is timed: a step waits for the learner. A press during a demonstration stops it. Played notes are judged by pitch: where two keys sound the same note (with the default registers the left pinky's upper key and the right index home key are both C4) either is right, and when the learner uses the one not outlined the feedback says it sounds the same pitch. A changed mapping (a layout, a binding, the scale collection arriving) restarts the current step through the new mapping, so nothing is judged against keys that moved. Wrong-note feedback is one plain sentence in a live status line.

## Three key states

| State | Drawn as | Source |
| --- | --- | --- |
| Demonstrated | A filled dot and a filled key in the Sound colour | The demonstration schedule |
| Expected | A dashed outline in the Intent colour | The resolved target at the current hint level |
| Played | A tick (matched) or a cross (another note) while the key is held, beside the Keyboard's held fill | The learner's presses, judged by the runner |

Each state has a shape as well as a colour (tokens only, per the [visual language](visual-language.md)), and a legend under the diagram names them. Keys show the scale degree on top and the letter name below. State changes toggle classes on the drawn keys and never redraw a key a pointer is holding.

A demonstration is one schedule (`demonstration()`: notes, switches, start and end in seconds at the lesson's tempo). For each event the notes start through the audition and the keys light in the same callback, and they end together, so sound and lights cannot drift; the check measures the audio clock at each start against the audition's own start time.

## Tonal Axis

The Tonal Axis ([#128](https://github.com/ApeDevil/mia/issues/128)) is drawn directly above the keys, inside the same keyboard frame (`playableKeys`, shared with Studio → Keyboard since [#140](https://github.com/ApeDevil/mia/issues/140)). The keyboard shows which switch to press; the axis shows where that note sits in pitch, independent of the instrument. It is one octave from the step's home to the next home (C4 to C5 by default), with every position spaced by its distance in half steps, not by scale step: in C major the eight notes sit at 0, 2, 4, 5, 7, 9, 11 and 12, so E–F and B–C are visibly half as wide as the other steps. Scale positions carry their degree (1 to 8 for a seven-note scale; 1 to 6 for a pentatonic scale, every position for the chromatic one) and their letter name, with the octave at both ends; the other half-step positions are short unnamed ticks. Under the line each step between scale notes is labelled W (whole step, two half steps), H (half step) or, for a wider gap such as harmonic minor's augmented second, its size in half steps, and a legend says what they mean.

The axis has no state of its own. It is redrawn with the keyboard's marks from the same sources: the step's mapping (`mapped.scale` and the step's root, so a step in its own key, a transposed lesson or another scale redraws it), the keys a demonstration is sounding (the audition's own notes, only when the demonstration is shown), `expected(run)` for the outlined keys, and the held notes with the runner's judgement (right note, another note, or just held). The marks have the keyboard's shapes and colours: a filled dot while sounding, a dashed ring for "play this now", a tick or a cross for a held note. So a hint level that outlines nothing on the keyboard outlines nothing on the axis, a by-ear question played with nothing lit shows nothing, and a revealed answer appears on both.

Notes are placed by pitch, never by switch. The axis's octave is the register of the step's hand (the right hand when a lesson uses it), so the home keys of that hand fill it exactly. A note in another octave is placed at its pitch class and labelled with its full name and an arrow (↓C3 for the left hand's home); the lower octave's home is drawn at the left end and the upper's at the right end. Two switches that sound the same pitch are one point. A note outside the scale (a lower key) sits on its half-step position, named as the view spells it (E♭) and numbered like the keyboard (♭3, and ♭1 for the half step below the upper home). A lower key that sounds a note of the scale is shown at that note's degree: in C major the key below home sounds B, so the keyboard labels it ♭1 and the axis places it at 7, where it sounds.

When two or more notes sound together (a demonstration, then held notes, then the outlined target), the caption names them, the chord (`chordName()`), their degrees and each interval between neighbours with its size in half steps (C major: C4 E4 G4 · C · degrees 1 3 5 · C–E major third (4 half steps), E–G minor third (3 half steps)); when all of them lie in the drawn octave the intervals are bracketed above the line (M3, m3). Interval names follow the sounding semitone distance, so a chord reaching below the line (an inversion with G3) is described by the intervals that actually sound, without brackets that would suggest another order. Where an answer must come from memory (a by-ear or choose question not yet revealed, an imitation at the finger-name or no-hint level) the held notes still show, but their intervals stay hidden until the step is done.

The axis is HTML positioned in percent of its width, so it stays readable from phone to desktop; colours are the visual-language tokens of the three key states. It is a group with an accessible name (scale, home and end), each mark has a title, and a text summary lists every marked note with its degree, octave and state.

## Reading aloud

The browser's speech synthesis sends text to a cloud service for voices it does not mark `localService`, so the Academy offers **Read aloud** only when a voice on this device exists (English preferred), off until pressed, stopped by a demonstration, a step change, Escape or leaving. Without such a voice the step says that reading aloud is not available and that the text is the whole explanation. Headless Chromium in the checks has no local voice, so reading aloud itself is unverified there; eSpeak rendering through a Core operation (A0 section 8) was not added.

## Safety and cost

Musical keys follow the Keyboard's rules: off until a lesson starts or the toggle is pressed, Escape leaves and releases everything, text fields and Ctrl/Alt/Meta shortcuts keep their keys, and only keys the mapping uses are taken. Losing focus, hiding the page, All notes off and leaving the Academy release every note and stop a demonstration and reading aloud. A key press makes no request, writes no file and starts no server work: the scale collection is read once (`knowledge_scales`) on the first visit, and progress is written at the end of a step.

## Progress

One browser-local record, `mia:academy-progress` (format `mia-academy-progress/1`, a few hundred bytes per lesson): per lesson its version, the first unfinished step, when it was completed, and per step its attempts, misses, first tries, unaided passes and replays where they apply, and day. No audio, keys or key log. Continue resumes at the first unfinished step; a completed lesson starts again from the beginning; a new lesson version keeps the earlier record marked as from that version. The same record holds adaptive practice's skill record under `skills` (below); a record from before A4 reads as before. **Export progress** saves both to a JSON file (`mia-academy-progress-export/1`) through the browser's own download, **Import progress** reads such a file and asks before replacing this browser's record, and **Clear progress** asks first. Nothing is sent anywhere.

## Adaptive practice

Practice ([#111](https://github.com/ApeDevil/mia/issues/111), `academy-practice.js`) needs no content of its own: every imitate, by-ear and choose step of a lesson is one **item** of one of three skills, tracked apart (A0 section 9):

| Skill | Items | Asks |
| --- | --- | --- |
| Finding keys | imitate, by-ear by name | play a pattern or a named note |
| Playing what you hear | by-ear by sound | play what was heard, nothing lit |
| Naming what you hear | choose | name what was heard (higher or lower, which interval, major or minor…) |

**Guided and independent.** A step finished in a lesson is *guided* practice: the hints were there a moment ago, so in-lesson success shows practised and never counts as learned. Only a practice check is *independent*, and only without help: an imitation's **first pass played cleanly from memory** (the runner reports `first` for this; later passes have had a chance to learn from the first), or a round with at least four in five questions right on the first try and nothing revealed. An item is **learned** when independent checks succeeded on two different days and the latest succeeded; **slipping** when it was learned and the latest did not; **learning** with some independent evidence; **with help only** with lesson practice alone. Items not met yet are not counted at all, so a missing measurement is never shown as "not learned". Counts and dates only: no score, accuracy, probability, streak or badge.

**The schedule** is a stated heuristic, not a fitted memory model. A lesson step makes a new item due the next day. An independent success on a due item moves it one gap on (1, 3, 7, 14, then 30 days), once a day; an early success (practising anyway) counts as evidence and moves nothing. A miss moves it two gaps back and makes it due the next day. Due dates are absolute days, so a missed day or a long break deletes and downgrades nothing: the items are simply due, a session takes six at a time, and the rest wait.

**A session** (`planSession`) takes the due items, the recently missed first and then the most overdue relative to their gap; fills free places with not-yet-learned **neighbours** from the same lessons (choose pools already mix confusable answers) and then with the items seen longest ago, learned ones first, so older concepts come back; and **interleaves** them so one lesson never runs twice in a row and the skill changes where it can. An item's first independent check is in the key it was learned in; once it has succeeded on an earlier day it is checked in **a new key** it has not succeeded in, from C, G, D, B♭, A and F♯ (the keys every lesson's targets and answers are qualified in). The plan is deterministic for a record and a day.

**Assistance is removed gradually.** A practice imitation starts from memory (`recall`: nothing outlined, a slip brings one hint layer back, one pass). Right after a missed check it is asked once with every key outlined, fading (`fade`, four passes), and from memory again after that. Rounds ask three or four questions; **Play it again** and **Show the answer** stay available, and feedback stays in the live status line.

**Running it.** `sessionLesson()` turns a plan into a `mia-academy-lesson/1` lesson, validated and run by the same runner: each item is one step in its own lesson's key, scale and lower row (with the check's key), with its explanation copied. The step shows why it is there (due, mixed in, coming back), its skill, and the new key when there is one. Each check is recorded once at the end of its step (Practise again afterwards is extra practice, not a second check). The summary lists every item with its result and next day; **Go over the missed ones with help** runs them again at once with every key outlined, recorded as help, never as independent. The Practice panel above the lessons says what is due, when the next item is due otherwise, and shows the three skills as counts (learned, learning, with help only, slipping, due, succeeded in a new key) and the items that come back more often.

The day is the learner's calendar day in this browser; the checks set it through the probe (`setDay`, never stored).

## Sound lessons

The sound lessons teach from zero what sound is, before any keyboard: owner request of 2026-12-23, no issue. They need no keyboard and no project; the controls are sliders and buttons on the screen. Each lesson teaches one idea through the same six kinds of step, in this order:

| Kind | What the learner does |
| --- | --- |
| `hear` | Listens to two or three sounds; the picture follows the sound that plays. Continue waits for it. |
| `predict` | Says what will change before hearing it. The answer is explained either way and a miss never blocks. |
| `move` | Moves one to three controls and watches the picture change with the sound. A step may name a goal range to find. |
| `name` | Reads the terms, each a few words, after the experience. |
| `match` | Rebuilds target sounds by ear. The first target shows its picture, the second shows it after the first check, the last stays hidden until matched. A miss says the direction; Show me sets the answer. |
| `make` | Makes an own sound and keeps it under a name. |

Every step can be skipped. There are no points, streaks or rewards: the kept sounds are the progress.

| Module | Role |
| --- | --- |
| `mia-ui/sound-sketch-model.js` | Pure: the Sound Sketch (`mia-sound-sketch/1`), a small parametric sound of source, speed, pitch, level, attack, length, hold, harmonics, brightness, noise and pitch drop; its scales; the waveform, spectrum and envelope computed from it; the four roles (kick, hi-hat, bass, lead) as ranges; matching tolerances |
| `mia-ui/sound-sketch-voice.js` | The sketch as Web Audio nodes on the page's one audio context: a sustained sound whose values change while it sounds, and one-shot strikes |
| `mia-ui/sound-pictures.js` | Pure: the pictures as SVG text (air, wave, spectrum, shape, pitch ladder, roles map) and the hidden placeholder |
| `mia-ui/academy-loop-model.js` | Pure: the lesson steps shared by sound and rhythm lessons: validation and the runner as one reducer over a surface (its material, controls, pictures and comparison). A target the start already matches is refused |
| `mia-ui/academy-loop.js` | The shared view of one strand: steps, answers, progress, keeping |
| `mia-ui/academy-sound-model.js` | Pure: the sound surface and the `mia-sound-lesson/1` format |
| `mia-ui/academy-sound-lessons.js` | The five lessons as data |
| `mia-ui/academy-sound.js` | What the learner hears, sees and moves in a sound lesson |
| `mia-ui/kept-sounds.js` | Pure: the collection of kept sounds (`mia-kept-sounds/1`), each with its name, day, sketch and the lesson and step it came from; the collection rules are `mia-ui/kept-collection.js` |
| `mia-ui/kept-sounds-view.js` | The Lab's **From lessons** list: picture, name, origin, Play, Remove |

Picture and sound come from the same sketch values, so what is seen is what is heard. The pictures are computed, not measured from the audio. The lessons share the keyboard lessons' progress record (`mia:academy-progress`); kept sounds live in this browser under `mia:kept-sounds` and are not yet Sound Objects. The owner decided on 2026-12-23 that they stay in the browser for now, so the lessons work on a machine without the workspace.

The five lessons are *Sound is movement* (clicks become a tone), *High and low, loud and soft* (pitch, octave, loudness), *The shape of a sound* (attack, length, hold), *The colour of a sound* (harmonics, brightness, noise) and *Drum, bass or melody* (register, length, noise and pitch drop decide the role).

## Rhythm lessons

The rhythm lessons follow the sound lessons and use the same six kinds of step (owner request of 2026-12-23, no issue). The learner's material is a beat: one bar of 4/4 with a tempo and one to four parts. The ring is the Beat Maker's own circle, drawn by one module for both; beside it the same bar runs from left to right, or six seconds of time show how tempo moves the strokes apart.

| Module | Role |
| --- | --- |
| `mia-ui/rhythm-surface.js` | The circle shared by the Beat Maker and the Academy: its markup, the turning hand and count, and the step under a point. It draws state and reports steps; it knows no project |
| `mia-ui/rhythm-pictures.js` | Pure: the bar as a row, the time line, and the shape that joins the strokes of a ring |
| `mia-ui/lesson-beat.js` | Pure: the lesson beat, its five drums as Sound Sketches, its edits, evenly spread strokes, and what differs between two beats |
| `mia-ui/sketch-loop-player.js` | Anything made of Sound Sketches on the Beat Maker's loop player and the page's one audio context; each voice is rendered once |
| `mia-ui/lesson-beat-player.js` | A lesson beat on that player |
| `mia-ui/lesson-playback.js` | What plays in a looping lesson: a sequence, the target or the learner's own |
| `mia-ui/academy-rhythm-model.js` | Pure: the rhythm surface and the `mia-rhythm-lesson/1` format |
| `mia-ui/academy-rhythm-lessons.js` | The six lessons as data |
| `mia-ui/academy-rhythm.js` | What the learner hears, sees and moves in a rhythm lesson |
| `mia-ui/kept-beats.js` | Pure: the collection of kept beats (`mia-kept-beats/1`, `mia:kept-beats` in this browser), listed in the Lab with the kept sounds |

A step is changed by a tap on the ring or the row, or from the keyboard with the arrows and Enter or Space. The beat keeps running through every change; a tempo change keeps the hand where it is in the bar. Drums ring to their own end, where the Beat Maker ends a stroke with its step.

In the `match` step the learner's own beat stays visible, because it is what they work on, and only the target fades: shown, shown after the first check, by ear until found. The own hand stands still while a target sounds, so a covered tempo cannot be read from it. The first miss counts the missing and extra strokes, the next names their places. A tempo within 6 percent is a match.

The seven lessons are *Pulse and tempo*, *Kick, snare and hat*, *Dividing the beat*, *Counting a bar*, *Off the beat*, *Even and uneven patterns* (strokes spread as evenly as the steps allow, as shapes that can be turned) and *Two patterns against each other* (three against four). Swing has no lesson, because neither the lesson beat nor the Beat Maker can place a step between two equal divisions. In two of the `make` steps a part can play a sound kept from a sound lesson.

## Melody and piece lessons

Seven lessons use the same six kinds of step with a piece as material: one, two or four bars of 4/4 in C with up to four layers (beat, bass, chords, tune).

| Module | Role |
| --- | --- |
| `mia-ui/lesson-piece.js` | Pure: the piece, its ladders of 12, 7, 5 and 3 rungs, its notes and voices, its edits, and what differs between two pieces |
| `mia-ui/piece-pictures.js` | Pure: lanes, ladder, heights, the bars of how well each note fits home, and the piano |
| `mia-ui/lesson-piece-player.js` | A piece on the shared loop player |
| `mia-ui/academy-piece-model.js` | Pure: the piece surface, its goals and judgements, and the `mia-piece-lesson/1` format |
| `mia-ui/academy-piece-lessons.js` | The seven lessons as data |
| `mia-ui/academy-piece.js` | What the learner hears, sees and changes |
| `mia-ui/kept-pieces.js` | Pure: the collection of kept pieces (`mia-kept-pieces/1`, `mia:kept-pieces` in this browser), listed in the Lab |

A place on the ladder holds one note; a tap puts it there and another takes it away, and arrows with Enter or Space do the same. A lesson can leave only some columns open. A note lasts until the next one, two beats at most. A ladder with fewer rungs moves each note to the nearest rung that is left. The bass strikes with the kick, and a bass that plays the root of its chord follows when the chord changes. The first miss says how much is off, the next one where.

The bars in *Home* are the average ratings that ten trained listeners gave to single notes after a key had been set up (Krumhansl and Kessler, 1982). They show how well a note fits the key, not where it wants to go. The picture says whose ratings they are, and the lesson asks whether the learner agrees.

## Checks

* `node .studio/tests/browser/verify-academy-model.mjs`: lesson validation, targets on the LYNX v4 and the synthetic split layout in several roots, scales and registers, unreachable targets, demonstration schedules, the hint ladder, the by-ear round, the runner from listening to a kept phrase, guesses, controls and goals, progress, and that the model stays pure.
* `node .studio/tests/browser/verify-academy.cjs` against a running Mia: the whole lesson by keyboard codes and by pointer, lights against the audio clock and the signal, the three states, wrong-note feedback, safety, no request per key press, progress across a reload, the Keyboard's settings untouched, a synthetic layout and an unreachable target, in both themes and at desktop, tablet and phone widths.
* `node .studio/tests/browser/verify-academy-keys.mjs`: the pitch shapes against the scales, triads and intervals they claim, every position of every control drawn, said and heard, every goal reachable, words on a picture never covering each other, phrases and the kept collection.
* `node .studio/tests/browser/verify-academy-keys.cjs` against a running Mia: all eleven keyboard lessons to the end by keyboard codes, clicks and sliders, no picture or answer before a guess, picture and sound following each control, kept phrases and the Lab list.
* `node .studio/tests/browser/verify-academy-orientation.mjs`: the orientation path (sound first, guided before unaided, explanations, fading to unaided), the new forms' validation, every target playable on the LYNX v4 in six keys and register settings with the same switches, every recognition answer true of what sounds in each of them, octaves and the shared C4 (and its absence with the left hand a register lower), the duplicate key judged by pitch, questions by name, replays and unaided passes, recognition rounds, context questions, intervals held together, practise again, steps blocked by a missing hand or finger, and a changed mapping.
* `node .studio/tests/browser/verify-academy-orientation.cjs` against a running Mia: the lessons listed in order with their numbers, soft and loud demonstrated at their velocities, a recognition round with nothing lit, a crossed-out wrong answer, a revealed answer and the next question asked by itself, practise again, a replay heard without lights at the finger-name level and the unaided pass recorded, a question by name, the two-hand octave lesson with the duplicate C4, a context question, an interval held together without a request per press, and a layout without a left hand.
* `node .studio/tests/browser/verify-academy-combinations.mjs`: the combinations path and its forms' validation, every target playable on the LYNX v4 in six keys and three register settings, every recognition answer true of what sounds, scales, triads, inversions, the one-finger major/minor change, V in root position, progressions in two keys on the same switches, steps in their own key mapped once per change, the chord rules (any octave and order, a slip outside the chord, root at the bottom), chords completing in any arrival order, recall, polyphony at most four notes in any demonstration, and steps blocked by a missing hand or missing lower keys.
* `node .studio/tests/browser/verify-academy-combinations.cjs` against a running Mia: the lessons listed in order, the minor scale step mapping the surface and its sound and back, flat spelling, a C chord in the left hand and an inversion accepted with the rule shown, major to minor by one finger with the chord named, root position asked for and completed across both hands, a progression with a shared note held over, the progression demonstrated in G, a recall step without outlines, a chord found by ear an octave lower, voices within the audition's bound, no request per key press.
* `node .studio/tests/browser/verify-academy-practice.mjs`: items and skills from every lesson, guided lesson practice never counting as learned, two independent days, the gaps, early successes and misses, help that never counts, the runner's first-pass flag, assistance returning after a miss and leaving after help, deterministic plans, a 40-day break (nothing deleted or downgraded, the backlog cleared a session at a time), reset, a simulated month where a weak item recurs more than any secure one while most items become learned and are checked in new keys, interleaving and neighbours, every item playable as a practice step in its key and every transfer key on the LYNX v4 and the split layout, export and import, and purity.
* `node .studio/tests/browser/verify-academy-practice.cjs` against a running Mia: the complete beginner path from an empty browser (nothing to practise, the first lesson played by keyboard codes, items due the next day and counted per skill, the record across a reload, a session from memory with nothing outlined and the replay unlit, a slip gone over with help, the missed item first the next day, items checked in a new key with the surface following it, learned after two days), export, clearing and import each asked first, no request per key press.
* `node .studio/tests/browser/verify-tonal-axis.mjs`: offsets, degrees, names and whole and half steps for major, minor, harmonic minor, pentatonic and chromatic scales and transposed keys, proportional spacing, octave endpoints and notes outside the octave, notes outside the scale, chord highlights and interval names (root position, inversion, minor, diminished, compound), hidden answer cues, one point for one pitch, every mapped key of the LYNX v4 and the split layout landing at the degree the keyboard shows in six keys, five scales and two register settings, the axis outlining exactly what the keyboard outlines through every lesson, recall, by-ear and fading steps, and purity.
* `node .studio/tests/browser/verify-tonal-axis.cjs` against a running Mia: the axis above the keyboard within the page width, C major spacing measured in pixels, a demonstration marked on the axis exactly when the keyboard lights it, the minor and G major steps redrawing it, a recall step outlining nothing, hidden intervals without cues, a chord highlighted with its intervals, right and wrong held notes on both views, notes an octave below, a by-ear question showing nothing until revealed, two switches as one point, a lowered note spelled E♭, a pointer press, no request per key press.
* `node .studio/tests/browser/verify-musical-position.mjs`: bar, beat, subdivision and spoken count for straight, triplet, multi-bar, coarse, compound and uneven grids, the counting lesson's texts and answers against the model, and the Step inspector and lesson reading every step identically.
* `node .studio/tests/browser/verify-beat-maker-position.cjs` against a running Mia: the Step inspector and the counting lesson showing the same counts.
* `tests/test_academy.py` (in `mia test`): the modules are served, the model imports only the pure pitch shapes and the lessons nothing, nothing in the Academy makes a request besides the app's one scale read, and the app loads the Academy lazily.
* `node .studio/tests/browser/verify-academy-sound.mjs`: the sketch scales and their slider ends, harmonics, spectrum, envelope, pitch drop, the four roles and their advice, matching tolerances, the five lessons' order and limits, every picture of every step, each lesson run to completion through the reducer with misses, Show me and skipping, a target equal to its start refused, the kept collection, purity.
* `node .studio/tests/browser/verify-academy-sound.cjs` against a running Mia: all five lessons by real clicks and slider input, the signal of 110 clicks a second as a harmonic series on 110 Hz, a sustained sound changed without restarting, pictures hidden and shown as declared, silence on leaving, progress and kept sounds, no request from a lesson, the Lab list after a reload with Play and Remove.
* `node .studio/tests/browser/verify-academy-rhythm.mjs`: evenly spread and turned strokes, the lesson beat and its edits, places as counted, pattern and tempo comparison, the seven lessons' order, limits and texts, each run to completion with misses, Show me and skipping, the words of a miss, refused lessons, the ring, row, time line and shapes, the kept collection.
* `node .studio/tests/browser/verify-academy-rhythm.cjs` against a running Mia: all seven lessons by real clicks and slider input, the hand on ring and row, targets shown and covered as declared, the beat running through every change without a doubled stroke, a tempo change that keeps the hand's place, the level of three drums, steps from the row and the keyboard, a kept sound as a drum, silence on leaving, and the Lab list after a reload with Play and Remove.
* `node .studio/tests/browser/verify-academy-piece.mjs`: the path (every lesson once, after what it needs, numbered by stage, one next lesson), the piece, its notes and edits, the seven lessons run to completion with misses, every goal and target reachable, every picture, the kept collection.
* `node .studio/tests/browser/verify-academy-piece.cjs` against a running Mia: the path page from top to bottom, the mark on the next lesson, all seven lessons by real clicks, targets shown and covered as declared, the piece running through every change without a doubled note, the ladder from the keyboard, the level of four layers, the Lab list with Play and Remove.

Hosted CI runs `mia test` only; the Node and browser checks are run by the implementing thread (D8).
