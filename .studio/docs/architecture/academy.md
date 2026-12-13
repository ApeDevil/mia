# Academy

The Academy teaches music by ear on the artist's own keyboard ([program #106](https://github.com/ApeDevil/mia/issues/106)). It is a top-level destination beside Projects, Studio, Library, Lab and Masters, and it needs no project: it never opens, reads or edits one. The research, curriculum and decisions behind it are in the [A0 report](../roadmap/academy-a0.md); this page describes what is built. A1 ([#108](https://github.com/ApeDevil/mia/issues/108)) is the foundation: the destination, the lesson model and runner, the shared playable surface and one introductory lesson. A2 to A4 add lessons and adaptive practice on the same model.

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

A lesson is versioned data. Its targets are musical: scale degrees 1 to 8 of the lesson's key, optionally the lowered degree of the lower key, in one hand. They are resolved through the effective mapping when the lesson runs, so a lesson never names a switch, a host key or a letter, and it follows the layout, root, scale and registers. A target the mapping cannot play (a lower key that is unassigned, a hand the layout does not have) makes the step say so and offer Skip; another key is never played in its place. Played notes are judged by pitch, so two switches that sound the same note are the same answer.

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

A target is `{"notes": [...]}` (sounding together: one note or a chord, complete when every note is held) or `{"sequence": [...]}` (one note after another). Explanations are separate texts by id, at most two plain sentences with the why, so they can be reviewed, read aloud and later translated. `validateLesson()` refuses an unknown format, kind or text id, degrees outside 1 to 8, duplicate step ids and out-of-range counts, and returns a frozen copy.

### The introductory lesson

**Sound and keys** (A1) runs the whole loop in C major, right hand, lower row off: listen to home and a short tune that returns to it; find home with the key outlined (twice); listen to one note per finger (index, middle, ring and pinky home keys); climb the four home keys four times with fading hints; find home, the third or the fifth by ear six times; then play freely on the home and upper keys with held chords named.

## The runner

Each step is one stage of the [sound-first loop](../roadmap/academy-a0.md#5-the-sound-first-teaching-loop). The runner is one reducer, `step(state, event) → {state, effects}`, tested in Node.

* **Listen**: a demonstration plays with its keys lit as demonstrated; nothing is asked and Continue is always available.
* **Imitate**: the expected keys are outlined at the current hint level and the learner plays them `repeat` times. With `"hint": "fade"` a clean pass removes one hint layer (all keys → the first key only → finger and hand named in words → nothing) and a slip brings one back and restarts the pattern. Continue waits until the step is done. **Hear it** plays the target again.
* **By ear**: **Play the note** plays one item of the pool with nothing lit; the learner finds it. A round deals every item before repeating one and never asks the same item twice in a row. A wrong note asks to listen again; after two, **Show the answer** outlines it and plays it, and that question no longer counts as found by ear. The next question plays itself after a short pause. Only unrevealed first tries count.
* **Explore**: free play; keys outside the step's degrees are dimmed (they still sound) and a held chord is named with the Keyboard's `chordName()`.

Nothing is timed: a step waits for the learner. A press during a demonstration stops it. Wrong-note feedback is one plain sentence in a live status line.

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

One browser-local record, `mia:academy-progress` (format `mia-academy-progress/1`, a few hundred bytes per lesson): per lesson its version, the first unfinished step, when it was completed, and per step its attempts, misses, first tries and day. No audio, keys or key log. Continue resumes at the first unfinished step; a completed lesson starts again from the beginning; a new lesson version keeps the earlier record marked as from that version. Review scheduling, mastery over days, separate keys, ear and concept skills and export belong to A4.

## Checks

* `node .studio/tests/browser/verify-academy-model.mjs`: lesson validation, targets on the LYNX v4 and the synthetic split layout in several roots, scales and registers, unreachable targets, demonstration schedules, the hint ladder, the by-ear round, the runner from listening to free play, progress, and that the model stays pure.
* `node .studio/tests/browser/verify-academy.cjs` against a running Mia: the whole lesson by keyboard codes and by pointer, lights against the audio clock and the signal, the three states, wrong-note feedback, safety, no request per key press, progress across a reload, the Keyboard's settings untouched, a synthetic layout and an unreachable target, in both themes and at desktop, tablet and phone widths.
* `tests/test_academy.py` (in `mia test`): the modules are served, the model and lessons have no imports, nothing in the Academy makes a request besides the app's one scale read, and the app loads the Academy lazily.

Hosted CI runs `mia test` only; the Node and browser checks are run by the implementing thread (D8).
