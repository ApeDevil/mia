# Academy

The Academy teaches music by ear on the artist's own keyboard ([program #106](https://github.com/ApeDevil/mia/issues/106)). It is a top-level destination beside Projects, Studio, Library, Lab and Masters, and it needs no project: it never opens, reads or edits one. The research, curriculum and decisions behind it are in the [A0 report](../roadmap/academy-a0.md); this page describes what is built. A1 ([#108](https://github.com/ApeDevil/mia/issues/108)) is the foundation: the destination, the lesson model and runner, the shared playable surface and one introductory lesson. A2 ([#109](https://github.com/ApeDevil/mia/issues/109)) adds the musical orientation lessons and the recognition, by-name and practise-again forms they need. A3 ([#110](https://github.com/ApeDevil/mia/issues/110)) adds the musical combinations (scales, intervals, chords and progressions) with steps in their own key, chord progressions as targets, explicit chord rules and recall from memory. A4 adds adaptive practice on the same model.

The first scope follows the A0 recommendations D1 to D9, which the owner had not yet answered when A1 was built: a sixth destination (D1), the LYNX v4 as the only keyboard with pointer and touch on the diagram as the generic input (D2), text explanations with reading aloud only through voices that run on this device (D3), progress in the browser (D4), lessons as app-owned data in the repository (D5), degree numbers first and letter names second (D6), Academy key settings separate from the Keyboard's (D7), Academy checks run by the implementing thread rather than in hosted CI (D8) and the lower row off in early lessons (D9).

## Modules

| Module | Role |
| --- | --- |
| `mia-ui/academy.js` | The Academy view: lesson list, lesson runner, the playable surface with its three key states, demonstrations, reading aloud, safety |
| `mia-ui/academy-model.js` | Pure model without imports: lesson validation, targets through the mapping, demonstration schedules, the hint ladder, the runner as one reducer, the progress record |
| `mia-ui/academy-lessons.js` | The lessons: versioned data in the `mia-academy-lesson/1` format, no code |
| `mia-ui/keyboard-surface.js` | The playable surface shared with Studio → Keyboard: binding, musical-mode key handling and the diagram |

The app loads `academy.js` with the first visit to the Academy, so opening Mia fetches none of these modules.

## Reuse, not a second keyboard

The Academy plays through the same layers as [Studio → Keyboard](keyboard-controller.md): the built-in LYNX v4 descriptor, this browser's binding and calibration of it (read, never written), `mapLayout()` for the effective LYNXtone mapping, `createNoteState()` for the note lifecycle, the musical-mode rules and the one audition host (`createAudition`, at most 16 voices, the −6 dBFS ceiling) on the page's one audio context. The binding, the key-event decision and the diagram are one module both workspaces mount (`keyboard-surface.js`). Each lesson sets its own root, scale, registers and lower row for the Academy's surface; the Keyboard workspace's saved settings are never read for a lesson or changed by one. The default sound is the reference tone; thumb controls (register, sustain, dynamics) are not used in lessons.

## Lessons

A lesson is versioned data. Its targets are musical: scale degrees 1 to 8 of the lesson's key, optionally the lowered degree of the lower key, in one hand. A note may name its own hand (`{"degree": 8, "hand": "left"}`), so one target can cross both hands and their registers; every hand a lesson names must be one of its `tonal.hands`. They are resolved through the effective mapping when the lesson runs, so a lesson never names a switch, a host key or a letter, and it follows the layout, root, scale and registers. A target the mapping cannot play (a lower key that is unassigned, a hand the layout does not have) makes the step say so and offer Skip; another key is never played in its place. Played notes are judged by pitch, so two switches that sound the same note are the same answer.

```json
{"format": "mia-academy-lesson/1", "id": "sound-and-keys", "version": 1, "title": "Sound and keys",
 "tonal": {"root": 0, "scale": "major", "hands": ["right"], "lowerRow": "off", "left": 3, "right": 4}, "tempo": 84,
 "steps": [
   {"kind": "listen", "id": "home", "play": [{"notes": [1], "at": 0, "beats": 2}, "…"], "explain": "home.listen"},
   {"kind": "imitate", "id": "find-home", "target": {"notes": [1]}, "hint": "full", "repeat": 2, "explain": "home.imitate"},
   {"kind": "imitate", "id": "fingers-up", "target": {"sequence": [1, 3, 5, 7]}, "hint": "fade", "repeat": 4, "explain": "fingers.imitate"},
   {"kind": "by-ear", "id": "which-finger", "pool": [{"notes": [1]}, {"notes": [3]}, {"notes": [5]}], "count": 6, "explain": "fingers.by-ear"},
   {"kind": "explore", "id": "play-freely", "allow": {"degrees": [1, 2, 3, 4, 5, 6, 7, 8]}, "explain": "explore"}],
 "texts": {"home.listen": "This is home: …"}}
```

A target is `{"notes": [...]}` (sounding together: one note or a chord, complete when every note is held) or `{"sequence": [...]}` (one after another, each element a note or a chord `{"notes": [...]}`, so a chord progression is one target; a demonstration gives a note one beat and a chord two). A demonstration event may carry a `velocity` (1–127), used to play the same note soft and loud. A by-ear step may ask by `"cue": "name"` (the note name is shown, nothing is played) instead of by sound, and a by-ear step by sound may play a `context` (home) before each question. A `choose` step names `options` and a `pool` of `{play, answer}` items: Mia plays an item with nothing lit and the learner picks the answer, so recognising is practised apart from finding keys. An explore step may name `allow.hands`; it defaults to the lesson's hands. A by-ear or choose step whose pool has any item the mapping cannot play is unreachable as a whole: an item is never dropped in silence. A target's `match` is the explicit rule for what counts as the right notes:

| `match` | Counts | Used for |
| --- | --- | --- |
| `pitch` (default) | exactly these pitches; two keys that sound the same pitch are the same answer | notes, intervals, a chord in the shape being taught |
| `chord` | the same pitch classes in any octave, order, hand, inversion or doubling, each at least once; any other note is a slip | a chord played anywhere, chords found by ear, progressions |
| `root-position` | as `chord`, and the lowest held note of the chord is its root (the first note listed); with another note lowest the step says so and waits, without counting a slip | V with its root at the bottom across both hands |

A step may name its own key, `"tonal": {"root", "scale", "lowerRow"}` (each optional; registers stay the lesson's), so a lesson can play the minor scale with the same fingers or a progression from another home. An imitate step's `hint` is `full`, `fade` or `recall`: recall starts from memory with nothing outlined, brings one hint layer back after a slip and fades it again. An explore step's `allow.lower` offers the lower keys too. Explanations are separate texts by id, at most two plain sentences with the why, so they can be reviewed, read aloud and later translated. `validateLesson()` refuses an unknown format, kind or text id, degrees outside 1 to 8, duplicate step ids and out-of-range counts, and returns a frozen copy.

### The lessons

All lessons play from C with the default registers (left 3, right 4); each builds on the one before it, and the card says which. The lower row is off (A0 D9) except in major-key steps that play a lowered degree (the minor third); a minor-key step never uses it. Every lesson starts by listening, reproduces with guidance before it asks for anything unaided, and ends in free play.

| Lesson | Concept | What the learner does |
| --- | --- | --- |
| **Sound and keys** (A1) | Home and one note per finger | Listen to home and a tune that returns to it; find home; climb the four home keys with fading hints; find home, the third or the fifth by ear; play freely |
| **Higher and lower** (A2) | Pitch as height, apart from loudness; direction | Hear one note soft then loud, then a higher note; name eight pairs as higher, lower or the same (two differ only in loudness); see that notes climb from index to pinky and each upper key is one step up; climb three steps up and down to unaided; echo two-note figures by ear |
| **Steps and note names** (A2) | The ladder, letter names, short tunes | Climb all eight steps to unaided; hear the ladder with its names (C D E F G A B C, the number naming the octave); find seven notes by name; play a short tune; echo three-note figures by ear |
| **Octaves and both hands** (A2) | Octave repetition, the same note in both registers, two keys with one pitch | Hear and hold home with the octave above; hear the left hand's ladder an octave lower; play the three Cs from left index to right pinky; hear the left pinky's upper key and the right index home key as one note C4; find C3 to C5, G3, G4, E3 and E4 by name; find which C sounded by ear; play freely in both hands |
| **First intervals** (A2) | Step, third, fifth and octave from home, apart and together | Hear each apart, play the third and the fifth apart; hear each together, hold the third and the fifth; name eight intervals apart or together; play the second note after home by ear; find two notes heard together |
| **Major and minor scales** (A3) | What a scale is, whole and half steps, the minor scale, the third that decides the colour, a scale from another home | Hear where the half steps fall and tell whole from half steps; hear and climb C minor on the same keys (a step in its own key); hear five notes major and minor, the middle finger's lower key making the difference, and recognise them; climb G major with the same fingers, then play it up and down from memory; play freely in C minor |
| **Every interval from home** (A3) | Intervals named by counting steps, the fourth, sixth and seventh, the two sizes of third | Hear every interval from home; play the fourth, sixth and seventh; name six intervals apart and together; play the second note after home by ear; hear and recognise major and minor thirds (four and three half steps) |
| **Building chords** (A3) | A triad as two stacked thirds, the three-finger shape on both rows, a chord in any octave and order | Hear thirds stack into C E G; hold the triads on 1 and 2; hear C in the left hand, across both hands and with E lowest; play a C chord anywhere under the chord rule; find chords by ear in any position |
| **Major and minor chords** (A3) | Major and minor triads, one finger apart; which chords of the key are which | Hear C, C minor, C; hold each; switch major, minor, major moving only the middle finger; hear the triads on 1 to 4; recognise major and minor chords (never a gate: the answer can always be shown); find C or C minor by ear |
| **Chords on every degree** (A3) | The triad on every degree, inversions, the diminished chord on 7 | Climb the chords on 1 to 4; hear the chord on 5 inverted in one hand and in root position across both hands; play both, the second under the root-position rule; hear the chords on 6 and 7; recognise major, minor and diminished; find I, IV, V and vi by ear in any position |
| **Chords in a row** (A3) | I IV V I and I vi IV V with the shapes that move least, endings, the same progression in a second key | Hear and play I IV V I (a shared note may stay held); tell finished from unfinished endings; hear and play I vi IV V I; hear and play I IV V I in G with the same shapes, then I vi IV V I in G from memory; find a chord after home by ear; play freely in G |

The A3 claims are checked with every lesson transposed to C, G, D, B♭, A and F♯ and with other registers: whole and half steps (the major scale W W H W W W H, the minor W H W W H W W on the same switches), every interval's size, the two thirds, chord qualities major, minor, minor, major, major, minor, diminished on 1 to 7 with 1 to 4 in root position and 5 to 7 inverted in one hand, V in root position across both hands, major to minor by one finger (the middle finger's lower key), finished endings returning to the home chord, and the progression in G on the same switches as in C. The orientation claims are checked in every key the checks use: a "higher" item is higher and a "fifth" is seven semitones on the notes the mapping actually plays, in C, G and B♭ major, A minor, D dorian and with other registers. The statement that the left pinky's upper key and the right index home key are the same note holds for the lesson's default registers, which the lesson sets for itself.

## The runner

A step in its own key is mapped when it is entered: the view gives the runner `mapFor` (settings → mapping through the same `bindLayout`), so the model stays free of imports, the surface, its labels and the demonstrations follow the step, and the mapping is made once per change of key, not per step. Notes held when the key changes are released first. Notes outside the step's scale (the lower keys) are spelled with flats (E♭4, not D♯4). Each step is one stage of the [sound-first loop](../roadmap/academy-a0.md#5-the-sound-first-teaching-loop). The runner is one reducer, `step(state, event) → {state, effects}`, tested in Node.

* **Listen**: a demonstration plays with its keys lit as demonstrated; nothing is asked and Continue is always available.
* **Imitate**: the expected keys are outlined at the current hint level and the learner plays them `repeat` times. With `"hint": "fade"` a clean pass removes one hint layer (all keys → the first key only → finger and hand named in words → nothing) and a slip brings one back and restarts the pattern. Continue waits until the step is done. **Hear it** plays the target again; while keys are still outlined it lights them, from the finger-name level on it is only heard, so a replay never turns an unaided try into a guided one. A clean pass at the last level counts as **unaided**, apart from first tries; replays are counted too, as information.
* **By ear**: **Play the note** plays one item of the pool with nothing lit (after the step's context, when it has one); the learner finds it. **By name** shows the note's letter and octave (E4) instead and plays nothing; **Show the answer** appears after a first wrong key. A round deals every item before repeating one and never asks the same item twice in a row. A wrong note asks to listen again; after two, **Show the answer** outlines it and plays it, and that question no longer counts as found by ear. The next question plays itself after a short pause. Only unrevealed first tries count.
* **Which one?** (`choose`): **Play it** plays an item with nothing lit and the answers become available; a wrong answer is crossed out, after a miss **Show the answer** outlines the right one with a dashed border and plays the item lit, and that question no longer counts as recognised. The next question plays itself.
* **Practise again**: a finished imitate, by-ear or choose step can be repeated from its start (a new round for questions, every hint back for imitation) as often as the learner likes; the result already recorded stays.
* Under a `chord` or `root-position` rule the hint line says what counts, the outline shows the demonstrated shape, and a note in another octave or order is accepted with a word on why. Keys of a chord can arrive in any order (a chord pressed at once arrives as separate key events); the chord is complete when all its notes are held. In a progression a note shared with the previous chord may stay held.
* **Explore**: free play; keys outside the step's degrees are dimmed (they still sound) and a held chord is named with the Keyboard's `chordName()`.

Nothing is timed: a step waits for the learner. A press during a demonstration stops it. Played notes are judged by pitch: where two keys sound the same note (with the default registers the left pinky's upper key and the right index home key are both C4) either is right, and when the learner uses the one not outlined the feedback says it sounds the same pitch. A changed mapping (a layout, a binding, the scale collection arriving) restarts the current step through the new mapping, so nothing is judged against keys that moved. Wrong-note feedback is one plain sentence in a live status line.

## Three key states

| State | Drawn as | Source |
| --- | --- | --- |
| Demonstrated | A filled dot and a filled key in the Sound colour | The demonstration schedule |
| Expected | A dashed outline in the Intent colour | The resolved target at the current hint level |
| Played | A tick (matched) or a cross (another note) while the key is held, beside the Keyboard's held fill | The learner's presses, judged by the runner |

Each state has a shape as well as a colour (tokens only, per the [visual language](visual-language.md)), and a legend under the diagram names them. Keys show the scale degree on top and the letter name below. State changes toggle classes on the drawn keys and never redraw a key a pointer is holding.

A demonstration is one schedule (`demonstration()`: notes, switches, start and end in seconds at the lesson's tempo). For each event the notes start through the audition and the keys light in the same callback, and they end together, so sound and lights cannot drift; the check measures the audio clock at each start against the audition's own start time.

## Reading aloud

The browser's speech synthesis sends text to a cloud service for voices it does not mark `localService`, so the Academy offers **Read aloud** only when a voice on this device exists (English preferred), off until pressed, stopped by a demonstration, a step change, Escape or leaving. Without such a voice the step says that reading aloud is not available and that the text is the whole explanation. Headless Chromium in the checks has no local voice, so reading aloud itself is unverified there; eSpeak rendering through a Core operation (A0 section 8) was not added.

## Safety and cost

Musical keys follow the Keyboard's rules: off until a lesson starts or the toggle is pressed, Escape leaves and releases everything, text fields and Ctrl/Alt/Meta shortcuts keep their keys, and only keys the mapping uses are taken. Losing focus, hiding the page, All notes off and leaving the Academy release every note and stop a demonstration and reading aloud. A key press makes no request, writes no file and starts no server work: the scale collection is read once (`knowledge_scales`) on the first visit, and progress is written at the end of a step.

## Progress

One browser-local record, `mia:academy-progress` (format `mia-academy-progress/1`, a few hundred bytes per lesson): per lesson its version, the first unfinished step, when it was completed, and per step its attempts, misses, first tries, unaided passes and replays where they apply, and day. No audio, keys or key log. Continue resumes at the first unfinished step; a completed lesson starts again from the beginning; a new lesson version keeps the earlier record marked as from that version. Review scheduling, mastery over days, separate keys, ear and concept skills and export belong to A4.

## Checks

* `node .studio/tests/browser/verify-academy-model.mjs`: lesson validation, targets on the LYNX v4 and the synthetic split layout in several roots, scales and registers, unreachable targets, demonstration schedules, the hint ladder, the by-ear round, the runner from listening to free play, progress, and that the model stays pure.
* `node .studio/tests/browser/verify-academy.cjs` against a running Mia: the whole lesson by keyboard codes and by pointer, lights against the audio clock and the signal, the three states, wrong-note feedback, safety, no request per key press, progress across a reload, the Keyboard's settings untouched, a synthetic layout and an unreachable target, in both themes and at desktop, tablet and phone widths.
* `node .studio/tests/browser/verify-academy-orientation.mjs`: the orientation path (sound first, guided before unaided, explanations, fading to unaided), the new forms' validation, every target playable on the LYNX v4 in six keys and register settings with the same switches, every recognition answer true of what sounds in each of them, octaves and the shared C4 (and its absence with the left hand a register lower), the duplicate key judged by pitch, questions by name, replays and unaided passes, recognition rounds, context questions, intervals held together, practise again, steps blocked by a missing hand or finger, and a changed mapping.
* `node .studio/tests/browser/verify-academy-orientation.cjs` against a running Mia: the lessons listed with what they build on, soft and loud demonstrated at their velocities, a recognition round with nothing lit, a crossed-out wrong answer, a revealed answer and the next question asked by itself, practise again, a replay heard without lights at the finger-name level and the unaided pass recorded, a question by name, the two-hand octave lesson with the duplicate C4, a context question, an interval held together without a request per press, and a layout without a left hand.
* `node .studio/tests/browser/verify-academy-combinations.mjs`: the combinations path and its forms' validation, every target playable on the LYNX v4 in six keys and three register settings, every recognition answer true of what sounds, scales, triads, inversions, the one-finger major/minor change, V in root position, progressions in two keys on the same switches, steps in their own key mapped once per change, the chord rules (any octave and order, a slip outside the chord, root at the bottom), chords completing in any arrival order, recall, polyphony at most four notes in any demonstration, and steps blocked by a missing hand or missing lower keys.
* `node .studio/tests/browser/verify-academy-combinations.cjs` against a running Mia: the lessons listed in order, the minor scale step mapping the surface and its sound and back, flat spelling, a C chord in the left hand and an inversion accepted with the rule shown, major to minor by one finger with the chord named, root position asked for and completed across both hands, a progression with a shared note held over, the progression demonstrated in G, a recall step without outlines, a chord found by ear an octave lower, voices within the audition's bound, no request per key press.
* `tests/test_academy.py` (in `mia test`): the modules are served, the model and lessons have no imports, nothing in the Academy makes a request besides the app's one scale read, and the app loads the Academy lazily.

Hosted CI runs `mia test` only; the Node and browser checks are run by the implementing thread (D8).
