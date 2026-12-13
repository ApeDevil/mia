# Mia Academy A0: educational research and architecture

Research report for [issue #107](https://github.com/ApeDevil/mia/issues/107), piece A0 of the Academy program [#106](https://github.com/ApeDevil/mia/issues/106). It proposes; it changes no source. Pieces A1 to A4 ([#108](https://github.com/ApeDevil/mia/issues/108) to [#111](https://github.com/ApeDevil/mia/issues/111)) implement it once the decisions in [section 12](#12-decisions-for-the-owner) are made.

Reviewed on main `d209041` (2026-12-13). Evidence and hypothesis are kept apart throughout: **Evidence** names what a cited study found, **Applies** says how far it carries to an adult beginner on a LYNX v4, and **Mia** is this report's design proposal, which no study has tested.

## 1. Summary

* LYNXtone is a **scale-degree instrument**, not a piano. Each finger owns two neighbouring degrees of the chosen scale, the same in every key. The Academy should therefore teach **relative pitch and scale degrees first** (what a note does in its key), with letter names and absolute octaves as a second layer. That is also where the evidence points: relative pitch is the code untrained adults already use and can train, absolute pitch is not a realistic target.
* The sound-first loop is **hear → see where → explain → imitate with full hints → imitate with fading hints → find it by ear → explore → meet it again later**. Each step rests on a body of evidence (auditory-motor coupling, worked examples and fading, feedback frequency, retrieval and spacing, interleaving), most of it from outside music or from small music studies.
* The keyboard already gives clean, verifiable shapes for every first concept: a step is one finger from home to reach, a third is the next finger's home key, a triad is three neighbouring fingers on one row, major becomes minor when the middle finger drops to its lower key, and an octave is the same finger on the other hand (with the default registers one octave apart). Section 6 lists the actual keys, computed from `lynx-v4-layout.js` and `mapLayout()`.
* Lessons should be **data that names musical targets** (degrees, intervals, chord qualities relative to a tonic), resolved to switches at run time through the existing mapping, so they follow the configured layout, calibration, root and register and never hard-code a key.
* Progress stays **in the browser**, keyed by concept and content version, and separates three skills: finding keys (keyboard fluency), recognising by ear, and knowing the concept. Mastery counts only first, unhinted answers on a later day.
* No Engine #71 piece open today (#103, #104, #105) touches the Keyboard, audition or UI files. A1 is the only piece that changes shared Keyboard code and must re-check #71 before it starts.

## 2. Method and limitations

* Literature: targeted searches of peer-reviewed sources on the topics the issue names, preferring primary experiments and meta-analyses. This is **not a systematic review**: no database was searched exhaustively, no study was quality-scored, and several music studies are small. Each source in [section 13](#13-sources) is marked **read** (its abstract or text was read during this goal) or **record** (its bibliographic record was found; its finding is stated from established knowledge of the paper and was not re-read here). Treat record-level findings as to be checked before they justify a costly choice.
* Mia: read-only review of `keyboard-controller.md`, `keyboard-model.js`, `keyboard-audition.js`, `keyboard-panel.js`, `live-instrument.js`, `page-audio.js`, `lynx-v4-layout.js`, `Shared/Knowledge/collections`, `visual-language.md` conventions and the test layout. The LYNXtone examples were computed by running `mapLayout()` on the built-in LYNX v4 descriptor in Node, not on hardware.
* LYNXware Range: read-only review of the private LYNXware repository (Range curriculum, engine and its practice notes) at `1054b32`. Only patterns are described here, in Mia's words; no source, word list, image or character asset was copied, and nothing private is needed to build on them.
* Not done: no learner was tested, no hardware was used, no spoken-audio quality was judged. Ergonomic comfort of LYNXtone on the owner's hands remains the owner's check ([#37](https://github.com/ApeDevil/mia/issues/37), [#50](https://github.com/ApeDevil/mia/issues/50)).

## 3. Evidence

| Topic | Evidence | Strength | Applies to adult beginners on LYNX | Mia consequence |
|---|---|---|---|---|
| **Implicit musical knowledge** | Untrained listeners already have implicit knowledge of tonal structure, tension, expectancy and resolution through exposure alone (Bigand & Poulin-Charronnat 2006, review, *read*). Key profiles describe how strongly each degree "belongs" in a key (Krumhansl & Kessler 1982, *record*). | Strong, many converging studies | Yes: adults hear "home", "unfinished" and "resolved" before they can name them | Start from what they hear and give it a name; never start from notation or theory vocabulary |
| **Relative versus absolute pitch** | Relative pitch is the normal code for melody. Absolute pitch can be learned by **some** adults after intensive training, a minority (Van Hedger, Heald & Nusbaum 2019, *record*) | Moderate | Absolute note naming is a poor first goal; degree and interval hearing is attainable | Teach degrees and intervals in a tonal context; letter names are labels, not an ear goal |
| **Major/minor by ear** | In unselected listeners, discrimination of major from minor is bimodal: a large share perform near chance, a smaller share near perfect (Chubb et al. 2013, *record*) | Moderate, replicated pattern | Expect many learners to struggle; this is not a sign of failure | Teach major/minor as sound and shape, but never gate progress on recognising it by ear; report it as a separate ear skill |
| **Auditory-motor coupling** | Non-musicians who learned a short piano piece over five days showed motor-area activity when hearing that piece but not other pieces of the same notes (Lahav, Saltzman & Schlaug 2007, *record*). Auditory and sensorimotor co-activation in novices emerged within weeks of piano practice (Bangert & Altenmüller 2003, *record*). Two weeks of learning to **play** a piano sequence enlarged the auditory mismatch response more than two weeks of only **listening** to the same music (Lappe et al. 2008, *read*) | Moderate (neuroimaging, small samples, piano) | Plausible for any instrument where a finger reliably makes a pitch; LYNXtone keeps that mapping stable per key | Always pair sound with the learner's own key press; show what sounded where; keep one finger ↔ one degree stable inside a lesson |
| **Exposure plus practice** | Interval identification improved only when short task practice was combined with extra periods of hearing the same intervals without a task (68.9 % → 88.2 %; practice alone did not improve; 28 adults, 3 days; Little, Cheng & Wright 2019, *read*) | One controlled study, small groups | Directly relevant: adults, intervals, short training | Pair each practice block with passive listening (demonstrations, "listen again"), not only drills |
| **Worked examples and fading** | Novices learn more from studying worked examples than from solving problems at once; fading the example step by step into independent problem solving helps transfer (Sweller, van Merriënboer & Paas 1998, *record*; Renkl & Atkinson 2003, *record*) | Strong outside music | Yes for concepts; the "example" here is a demonstration heard and shown on the keys | Demonstrate first, then imitate with full guidance, then remove guidance one layer at a time |
| **Cognitive load in music** | In music instruction, presenting related sources simultaneously and integrated beat presenting them one after another; notation added nothing for the task studied (Owens & Sweller 2008, *read*, abstract only) | Small set of experiments | Yes: explanation, sound and highlight belong together on one surface | Show the explanation next to the keys it is about; one new element per step; no notation in the first scope |
| **Feedback frequency** | Constant, immediate knowledge of results improves practice performance but can reduce retention compared with reduced or faded feedback (Salmoni, Schmidt & Walter 1984; Winstein & Schmidt 1990, *record*). Feedback is most useful when it says what to do next (Hattie & Timperley 2007, *record*) | Strong in motor learning; less clear for perceptual skills | Yes for key finding; for ear training immediate correct-answer feedback is standard | Immediate right/wrong per press while learning; fade the visual guidance (not the right/wrong signal) as accuracy rises; summaries over rounds |
| **Retrieval and spacing** | Testing yourself beats restudying for delayed retention (Roediger & Karpicke 2006, *record*). Spaced review beats massed review (Cepeda et al. 2006 meta-analysis, *record*), also for songs: 87 adults remembered a song better after 3 weeks when reviews were 2 days or a week apart than 10 minutes apart (Katz, Ando & Wiseheart 2021, *read*). Repeated retrieval to a criterion across sessions ("successive relearning") gives durable learning (Rawson, Dunlosky & Sciartelli 2013, *record*) | Strong outside music; one solid music study | Yes | Each concept returns on later days as an unhinted question; a pass needs success on two different days |
| **Interleaving** | Mixing interval types in practice beat practising them in blocks when no reference songs were used; learners believed blocking was better (Wong, Chen & Lim 2021, *read*, abstract only). Interleaving helps most when the categories are similar and easily confused (Brunmair & Richter 2019 meta-analysis, *record*). Advanced clarinettists showed a weak, rater-dependent advantage for interleaved practice (Carter & Grahn 2016, *read*, n = 10) | Moderate | Yes for discrimination (intervals, chord qualities); blocking still helps when a concept is brand new | Introduce each new item in a short block, then mix it with its confusable neighbours in review; tell the learner why mixed practice feels harder |
| **Learning versus performance** | Performance during practice is an unreliable index of learning; delayed and transfer tests measure it (Soderstrom & Bjork 2015, *record*). Desirable difficulties slow practice but improve retention (Bjork 1994, *record*) | Strong | Yes | Do not award mastery for in-lesson success; measure on later days and in new keys |
| **Rewards** | Expected tangible rewards tied to doing a task undermine intrinsic motivation; informative feedback does not (Deci, Koestner & Ryan 1999 meta-analysis, *record*) | Strong | Yes | Show understanding and retention ("you found the fifth by ear in a new key"), not points, streaks or badges for completion |
| **Why intervals sound blended** | Preference for consonant intervals tracks their harmonicity (partials lining up), more than beating (McDermott, Lehr & Oxenham 2010, *record*) | Moderate | Gives an honest, simple "why" | Explain consonance as "the two notes share many overtones", with the octave and fifth as the clearest cases |

**What the evidence does not settle.** Movable degree numbers versus movable-do solfège versus letter names for beginners has no strong comparative evidence; the choice below follows the instrument's own design. How much an on-screen highlight helps or hinders recall later (a guidance effect) on a split keyboard is untested. Spoken explanations are supported only indirectly (modality effect), and speech while music sounds would compete for the same channel.

## 4. Pedagogical sequence

Three sequences were compared:

| Sequence | Order | For | Against |
|---|---|---|---|
| A. Piano-theory first | Note names, staff, intervals by semitone count, scales by formula, chords | Familiar from textbooks | Symbol before sound; LYNXtone has no fixed note per key, so absolute names change with the key |
| B. Sound-first, absolute | Hear and play named notes C D E…, then intervals and chords in C, then other keys | Matches piano-oriented material | Transposition looks like a new instrument; asks the ear to name absolute pitch, which few adults learn |
| C. **Sound-first, relative (recommended)** | Home note and its pull, steps and the degree ladder, octaves and registers, intervals from home, triads by finger shape, major/minor colour, chord relations, then other keys and names | Matches the tonal knowledge adults already have, LYNXtone's degree layout and the relative-pitch evidence; transposition becomes a demonstration of a principle | Letter names arrive later, so the learner needs an explicit bridge to note names used elsewhere in Mia (Studio shows letter names) |

**Mia:** sequence C, with letter names always visible as a secondary label so that nothing in Studio looks foreign.

### Concept dependency graph

```mermaid
graph TD
  S[Sound and keys: one key, one sound; louder/softer; release] --> P[Pitch direction: higher and lower]
  P --> H[Home note: degree 1 and its pull]
  H --> ST[Steps: home to reach on one finger]
  ST --> L[The ladder: degrees 1 to 8 across four fingers]
  L --> O[Octave: same note name, higher; same finger, other hand]
  O --> R[Registers: move a hand up or down an octave]
  L --> I3[Thirds: next finger's home key]
  I3 --> I5[Fifths and fourths]
  I5 --> I8[All intervals from home 2 to 8]
  I8 --> HI[Harmonic intervals: two keys together, blend]
  HI --> T[Triads: three neighbouring fingers on one row]
  T --> MM[Major and minor colour: middle finger down]
  T --> F[Chords on every degree; inverted shapes]
  F --> CR[Chord relations: I IV V I, I vi IV V]
  MM --> CR
  R --> K[Other keys: same shapes, new home]
  CR --> K
  K --> N[Note names and letter spelling]
  N --> M[Modes and the lower row as colours]
```

A node becomes available when its parents are **learned** (section 9), not merely completed. Free exploration is always open with everything already met.

### Units by piece

| Piece | Units | Learner can, at the end |
|---|---|---|
| A1 foundation | Sound and keys (one lesson) | Sit, find the home keys, hear one key per finger, stop all sound; the Academy works end to end with one real lesson |
| A2 musical orientation | Pitch direction, home note, steps, the ladder, octave, registers | Play the scale ladder in one hand, return home by ear, find degree 1, 3, 5 and 8 from a heard example, move a hand an octave |
| A3 musical combinations | Intervals 2 to 8, harmonic intervals, triads, major/minor, chords on every degree, I IV V I and I vi IV V, other keys | Find an interval heard from home, build any diatonic triad, hear and play the major/minor change, play two progressions in a second key |
| A4 adaptive practice | Review scheduling, interleaved review, transfer probes, hint fading by mastery, progress view, note names and modes as later units | Keep what was learned; see which skills are secure and which are fading |

## 5. The sound-first teaching loop

Every new concept passes through the same loop; a lesson is a sequence of these steps.

1. **Listen.** Mia plays the concept in a short tonal context (a home note or a I–V–I in the reference tone) and then the concept itself. The keys that sound are lit as **demonstrated** in time with the sound. Nothing is asked.
2. **Explain.** One or two plain sentences of what was heard and why it works, placed next to the keys. Replayable; optionally spoken (decision D3), but never while a demonstration sounds.
3. **Imitate, full hint.** The **expected** keys are lit with their finger; the learner plays; each press shows **played** and whether it matched.
4. **Imitate, fading hint.** Hints fall one layer at a time: all keys → first key only → finger and hand only → none. A miss restores one layer for the next try (the inverse of fading).
5. **Find it by ear.** Mia plays it, nothing is lit, the learner finds it. This is the retrieval step that counts towards learning.
6. **Explore.** A free surface limited to what was met so far, with the held chord or interval named live (the existing `chordName()` and an interval name from the knowledge collection).
7. **Meet it again later.** The concept returns in later sessions as an unhinted question mixed with its neighbours (section 9).

A step waits for the learner; nothing is timed. Reaction time is recorded as information only.

## 6. Concrete examples on the LYNX v4

Computed with `mapLayout(LYNX_V4, DEFAULT_SETTINGS)`: C major, left register 3, right register 4. Keys are named by the descriptor's switch ids (`Ri2` = right index home); the Academy shows them on the diagram, never as ids. In another root or register every key keeps its degree, so every example below holds in every key with other letter names.

| Finger | Reach (top) | Home | Lower (♭ of home) |
|---|---|---|---|
| Index | D4 · 2 (`Ri1`) | C4 · 1 (`Ri2`) | B3 (`Ri3`) |
| Middle | F4 · 4 (`Rm1`) | E4 · 3 (`Rm2`) | E♭4 (`Rm3`) |
| Ring | A4 · 6 (`Rr1`) | G4 · 5 (`Rr2`) | G♭4 (`Rr3`) |
| Pinky | C5 · 8 (`Rp1`) | B4 · 7 (`Rp2`) | B♭4 (`Rp3`) |

Right hand; the left hand is identical an octave lower (`Li2` = C3 … `Lp1` = C4).

**Notes: the home note.** *Listen:* C4 sounds alone, then a short melody that wanders and comes back to C4. *Explain:* "This is home. Music in this key feels finished when it lands here. On your keyboard, home is always your index finger resting on its home key." *Imitate:* `Ri2` lit; play it. *Fade:* only the hand lit, then nothing. *By ear:* Mia plays a short phrase ending on 1, 3 or 5; the learner plays the last note. *Why:* degree 1 is the most stable note of the key (key profiles).

**Notes: the octave.** *Listen:* C3 (`Li2`) then C4 (`Ri2`), then together. *Explain:* "The same note, higher. They blend so well they almost sound like one: the higher one fits exactly twice into the lower one's vibration. Same finger, other hand." Also inside one hand: the pinky's reach key (`Rp1`, C5) is the octave of your index home key. *Note:* with default registers the left pinky reach (`Lp1`) and the right index home (`Ri2`) are the **same** pitch, C4: worth showing as "two keys, one note" rather than letting it confuse.

**Intervals: the third and the fifth.** Finger arithmetic holds on the home row: the next finger's home key is a third, two fingers over a fifth, three fingers over a seventh; the reach key adds one degree. *Listen:* C4 then E4 (`Ri2` → `Rm2`), then C4 then G4 (`Ri2` → `Rr2`), then each pair together. *Explain:* "Skipping one finger's step gives a third, a sweet and warm interval; two fingers over gives a fifth, open and stable." *By ear:* from a heard home note, play the note Mia played next; review mixes 3rd, 5th and the easily confused 4th (`Rm1`) and 6th (`Rr1`).

**Scales: the ladder.** *Listen:* C4 D4 E4 F4 G4 A4 B4 C5, each key lit as it sounds: index home, index reach, middle home, middle reach, ring home, ring reach, pinky home, pinky reach. *Explain:* "A scale is the set of notes a key uses, in order. Each finger plays two neighbours: rest, then reach." *Imitate* up, then down, then from home to 5 and back. *Transfer:* the same finger pattern in G major or D minor plays a new scale; the sound changes height and colour, the movement does not.

**Chords: major and minor.** *Listen:* C E G together (`Ri2`, `Rm2`, `Rr2`: three neighbouring fingers on the home row), then C E♭ G (`Ri2`, `Rm3`, `Rr2`). *Explain:* "A chord is notes stacked a third apart: one finger, skip, next finger. Drop the middle note by one semitone and the same chord turns from major (bright) to minor (darker)." *Imitate* each, then switch between them by moving only the middle finger. Then the reach row: D F A (`Ri1`, `Rm1`, `Rr1`) is D minor without any lower key, because the key's own notes make it minor. *Note:* many adults cannot reliably tell major from minor by ear at first (Chubb et al. 2013); the lesson accepts playing the shape correctly and tracks the ear skill separately.

**Chords on every degree.** Measured from the mapping: I (C), ii (Dm), iii (Em) and IV (F) are root-position shapes on one row; V, vi and vii° come out inverted in one hand (G/D on `Rr2 Rp2 Ri1`, Am/E on `Rr1 Rp1 Rm2`, B°/D on `Rp2 Ri1 Rm1`), because a hand holds eight degrees. That is a teaching opportunity ("same chord, different lowest note") and the reason A3 introduces V in root position across two hands (`Lr2` G3, `Lp2` B3, `Ri1` D4).

**Lower row.** In major the lower keys give the leading tone below home, ♭3, ♭5 and ♭7. In natural minor the middle finger's lower key duplicates degree 2 (D in C minor) and the pinky's lower key gives the raised 6th (A in C minor), so the "♭ of home" description no longer holds there. **Mia:** lessons before A3's major/minor unit set the lower row to *Unassigned* (an existing setting), and minor-key lessons do not use it until modes are taught.

## 7. Lesson content model

Lessons are versioned JSON data with no code. Targets are **musical**, not physical, and are resolved to switches through `mapLayout()` at run time.

```json
{
  "format": "mia-academy-lesson/1",
  "id": "triads-major-minor",
  "version": 1,
  "title": "Major and minor",
  "concept": "triad-quality",
  "requires": ["triads-home-row"],
  "tonal": {"root": "any", "scale": "major", "hands": ["right"], "lowerRow": "flat"},
  "steps": [
    {"kind": "listen", "context": "tonic", "play": [{"chord": [1, 3, 5], "at": 0, "beats": 2}, {"chord": [1, {"degree": 3, "altered": -1}, 5], "at": 2, "beats": 2}],
     "explain": "explain/triads-major-minor.listen"},
    {"kind": "imitate", "target": {"chord": [1, 3, 5]}, "hint": "full"},
    {"kind": "imitate", "target": {"chord": [1, {"degree": 3, "altered": -1}, 5]}, "hint": "fade"},
    {"kind": "by-ear", "pool": [{"chord": [1, 3, 5]}, {"chord": [1, {"degree": 3, "altered": -1}, 5]}], "count": 6},
    {"kind": "explore", "allow": {"degrees": [1, 2, 3, 4, 5, 6, 7, 8], "lowerRow": true}}
  ],
  "skills": {"keys": "triad-quality.keys", "ear": "triad-quality.ear", "concept": "triad-quality.concept"}
}
```

* **Targets:** a degree (`3`), an altered degree (`{"degree": 3, "altered": -1}`), an interval from a degree, or a chord as degrees. Hand and register are optional constraints. A target the current mapping cannot reach (a thumb control without a comfort rank, a degree outside the hand) makes the lesson say so and offer the diagram as input; it never silently substitutes another key.
* **Root:** `"any"` lets review pick keys for transfer; a fixed root is allowed for the first exposure.
* **Text:** explanations are separate strings by id so they can be reviewed, spoken and later translated; plain language, at most two sentences per step, with the "why".
* **Validation:** a pure `validateLesson()` with a synthetic test suite, in the style of `validateLayout()`.
* **Location:** decision D5.

## 8. Input, audio and highlight integration

**Reuse, don't fork.** The Academy plays through the same layers as Studio → Keyboard ([keyboard-controller.md](../architecture/keyboard-controller.md)): the LYNX v4 descriptor, the browser's binding and calibration, `mapLayout()`, `createNoteState()`, musical-mode safety and the one audition host (`createAudition`, at most 16 voices, the −6 dBFS ceiling) on the page's one AudioContext (`page-audio.js`).

**A1 refactor (the one shared-code change).** `keyboard-panel.js` (about 1,300 lines) mixes the playable surface (diagram drawing, key and pointer input, musical mode, safety, audition) with capture, the capture editor and Add to the project. A1 extracts the playable surface into one module that both the Keyboard workspace and the Academy mount, with the Keyboard's behaviour unchanged and its browser checks (`verify-keyboard.cjs`, `verify-keyboard-model.mjs`, `verify-creative-dock.cjs`, `verify-live-instrument.cjs`) passing before and after.

**Three highlight channels**, drawn on the diagram as separate, simultaneous states, each with a shape as well as a colour (outline, fill, mark) so colour is never the only signal, and with colours only from `tokens.css` per [visual-language.md](../architecture/visual-language.md):

| Channel | Meaning | Source |
|---|---|---|
| Demonstrated | Sounding now in a demonstration | The lesson's scheduled events on the audio clock |
| Expected | What the learner should play now (at the current hint level) | The resolved target |
| Played | What the learner actually pressed, and whether it matched | `createNoteState()` events |

**Synchronised demonstrations.** A demonstration is scheduled once on the page AudioContext through the audition host, and its highlights are driven from the same schedule (context time), so lit keys and sound cannot drift. Starting a demonstration releases held notes; a key press during a demonstration stops it.

**Settings scope.** The Academy applies a lesson's root, scale, registers and lower-row setting to its own surface and does not overwrite the Keyboard workspace's saved preferences (decision D7). Calibration and keymap imports are shared, because they describe the hardware.

**Safety and cost.** Musical mode, the Ctrl/Alt/Meta shortcut rule, Escape, focus loss and page hide behave as in the Keyboard. A key press makes no request, writes no file and runs no server work: lessons load once when the Academy opens, progress is written at the end of a step, not per press. The default sound is the reference tone (no preparation, no fetch); a live Instrument can be chosen through the existing menu and its bounds.

**Spoken explanations** (decision D3): none of the three options is free. The browser's speech synthesis is local only for voices it marks `localService`; others send the text to a cloud service, so only local voices may be offered. eSpeak NG is in the image and could render each explanation once into a cached WAV on request, through a Core operation (no per-key work). Piper needs mounted models and stays optional.

## 9. Local progress, mastery and measurement

**Store.** One browser-local record (`mia:academy-progress`, through `preference()`/`remember()`), versioned, a few kilobytes: per skill item its attempts, first-try unhinted results by day, the current hint level, the last review and the next due day; per concept its state. No audio, no keystroke log. Optional export and import as a JSON file. Content is identified by lesson id and version; a new version keeps earlier evidence but marks it as from the earlier version.

**Three skills, kept apart.**

| Skill | Question | Counts when |
|---|---|---|
| Keys (keyboard fluency) | "Play degree 5" with the target named, no highlight | Correct key, first try |
| Ear | "Play what you hear" with nothing lit | Correct key(s), first try |
| Concept | "Which of these is a fifth?" or "Why does this sound finished?" as a choice | Correct choice |

**Mastery.** An item is **learned** when its unhinted first try succeeded on two different days, with at least one day between (successive relearning), at a level of 9 in 10 within the round, which echoes Range's accuracy criterion. In-lesson success alone shows "practised", never "learned".

**Review scheduling (A4).** Due items return at expanding gaps (1, 3, 7, 14 days, falling back after a miss); a session mixes due items with their confusable neighbours (3rd/4th, 5th/6th, major/minor) and one transfer probe. The schedule is a heuristic, stated as such, not a fitted memory model.

**Retention and transfer.** Retention: the same unhinted item after one day and after a week. Transfer: the item in a root not used while learning, in the other hand, in another register, and with another sound (a live Instrument). The progress view shows these as separate lines, so keyboard fluency is never presented as ear or theory skill.

**Honesty rules.** The progress view never claims a skill the measures above do not show, and never turns a missing measurement into "not learned". Scores are counts, not probabilities.

## 10. LYNXware Range: what to reuse

Range is the owner's typing trainer for the same keyboard. Its patterns, read at `1054b32` and described here without copying any of it:

| Pattern | Reuse in the Academy |
|---|---|
| Keys open from the home keys outwards, a couple at a time, easier fingers before harder ones | Introduce degrees home row first (1 3 5 7), then the reach row, index and middle before ring and pinky |
| One pure reducer judges each press on the key event's own timestamp | A pure lesson reducer (`step(state, event) → {state, effects}`), testable in Node like `keyboard-take.js` |
| Items wait for the player; a level passes by accuracy over two rounds, not by a timer | No timers; a 9 in 10 criterion, but on two days |
| Every level stays playable; the campaign is the first not yet passed | Every lesson replayable; "Continue" opens the first concept not learned |
| Passes are kept by what the level practises, so a changed layout does not carry a false pass | Progress keyed by concept and content version, independent of switch ids; fluency per switch kept separately |
| Each pass deals every item and repeats the weakest twice | Rounds deal every item once and the two weakest again |
| The next key is lit, more strongly after a miss | The fading hint ladder, one layer back after a miss |
| One local record; nothing leaves the browser | Same |

Not reused: weapons, characters, scenery and other game rewards (out of scope by #106 and against the reward evidence), language frequency tables (typing-specific), and every asset (private).

## 11. Compatibility, ownership, resources and sequencing

**Ownership.**

| What | Owner |
|---|---|
| Academy UI, lesson runner, highlight channels | `mia-ui` (new modules; one shared surface module extracted in A1) |
| Lesson data and explanation texts | Decision D5 (app-owned, versioned, GPL-3.0-or-later like the software) |
| Scales, intervals, chord qualities | Existing `Shared/Knowledge` collections, read through existing read-only operations; no new collection unless an operation uses it |
| Progress | The learner's browser |
| Layout, binding, mapping, audition | Unchanged owners ([keyboard-controller.md](../architecture/keyboard-controller.md)) |

**No project, no Composition.** The Academy needs no open project and never edits one. Capturing an Academy exploration into a project is out of first scope; the Keyboard's capture already does it.

**Resources.** No new dependency, no network, no paid service. Content is a few hundred kilobytes of JSON and text at most. Audio is the reference tone by default (zero fetch). A1 must state measured costs: Academy open (lessons loaded once), key-to-sound latency unchanged from the Keyboard, demonstration scheduling within one context, memory unchanged when idle.

**Verification.** Pure model checks in Node (`verify-academy-model.mjs`: lesson validation, target resolution in several roots, scales and registers, the reducer, mastery and scheduling) and a Playwright check (`verify-academy.cjs`) with synthetic layouts from `keyboard-fixtures.mjs` and the built-in LYNX v4, as existing Keyboard checks do. Hosted CI does not run these browser checks today (Node is not in the container); adding them to `validate.yml` touches a protected path (decision D8).

**Engine #71 overlap.** Open #71 pieces: #103 (render pipeline, Rust core, natives build), #104 (Rust project model) and #105 (container, CI, protected). None touches `mia-ui` Keyboard, audition or page-audio files, so A1 to A4 can run without waiting for them. Before A1 starts it re-reads open #71 issues' `Area:` lines; if a live-audio or Keyboard piece is open, A1 waits (it is the only Academy piece that edits shared Keyboard code). A2 to A4 add Academy-owned files and lessons only. #105 changes `validate.yml`; D8 must not be done concurrently with it.

**Acceptance scenarios.**

* **A1:** The Academy opens without a project; the "Sound and keys" lesson runs on the built-in LYNX v4 and on a synthetic split layout; demonstrated, expected and played keys are distinguishable without colour; Escape, focus loss and leaving the Academy release every note; Studio → Keyboard behaves and tests exactly as before the extraction; a lesson with an unreachable target says so; no request per key press (counted in the browser check); progress survives reload.
* **A2:** The ladder plays and is lit in sync (highlight onset within one render quantum of the scheduled sound); every orientation lesson resolves correctly in C major, G major, A minor and D dorian and with registers changed; hints fade after correct tries and return after a miss; the home-note by-ear item counts only unhinted first tries.
* **A3:** Each diatonic triad and each interval 2 to 8 resolves to the keys `mapLayout()` gives; the major/minor change is one finger; V in root position uses two hands; the lower row is off where it would duplicate scale notes; a progression lesson plays in a second key with the same shapes.
* **A4:** An item is "learned" only after two successful days; due items come back mixed with confusable neighbours; transfer probes use an unpractised root; the progress view separates keys, ear and concept; export and import round-trip; clearing progress asks first.
* **Human acceptance (all pieces):** the owner works through the path on the LYNX v4. Tests show the software behaves as specified; only the owner can judge whether it teaches.

## 12. Decisions for the owner

| # | Decision | Recommendation |
|---|---|---|
| D1 | Where the Academy lives | A sixth top-level destination, **Academy**, beside Projects, Studio, Library, Lab and Masters: it needs no project, and learning is not a Studio task |
| D2 | "Generic supported keyboard" in #106 versus the 2026-12-08 decision that the LYNX v4 is the only keyboard | Keep LYNX v4 only. The Academy runs on whatever descriptor the workspace offers (so tests use synthetic layouts) and accepts pointer and touch on the diagram; no computer-keyboard profile returns |
| D3 | Spoken explanations | Text first in A1–A3. If wanted, the browser's speech limited to local voices, off by default, never during a demonstration. eSpeak rendering only if local voices are missing on the workstation |
| D4 | Where progress lives | Browser-local with export/import, like the Keyboard's preferences |
| D5 | Where lessons live | App-owned data in the repository (for example `.studio/mia-ui/academy/`), GPL-3.0-or-later with the software; not in a workspace |
| D6 | Primary labels | Degree numbers (1–8) on keys and in text, with letter names always shown as the second label; no solfège in the first scope |
| D7 | Academy key settings | Separate from the Keyboard workspace's saved settings; calibration and imported keymaps shared |
| D8 | CI for the Academy's model checks | Run them as existing Keyboard checks are run (by the implementing thread); adding Node checks to `validate.yml` is a separate, authorized change after #105 lands |
| D9 | Lower row in early lessons | Off until A3's major/minor unit; never used in minor-key lessons |

## 13. Sources

Marked **read** where the abstract or text was read for this report, **record** where only the bibliographic record was checked.

* Bangert, M., & Altenmüller, E. O. (2003). Mapping perception to action in piano practice: a longitudinal DC-EEG study. *BMC Neuroscience*, 4, 26. https://doi.org/10.1186/1471-2202-4-26 (record)
* Bigand, E., & Poulin-Charronnat, B. (2006). Are we "experienced listeners"? A review of the musical capacities that do not depend on formal musical training. *Cognition*, 100(1), 100–130. https://doi.org/10.1016/j.cognition.2005.11.007 (read, abstract)
* Bjork, R. A. (1994). Memory and metamemory considerations in the training of human beings. In J. Metcalfe & A. Shimamura (Eds.), *Metacognition: Knowing about knowing* (pp. 185–205). MIT Press. (record)
* Brunmair, M., & Richter, T. (2019). Similarity matters: A meta-analysis of interleaved learning and its moderators. *Psychological Bulletin*, 145(11), 1029–1052. https://pubmed.ncbi.nlm.nih.gov/31556629/ (record)
* Carter, C. E., & Grahn, J. A. (2016). Optimizing music learning: Exploring how blocked and interleaved practice schedules affect advanced performance. *Frontiers in Psychology*, 7, 1251. https://doi.org/10.3389/fpsyg.2016.01251 (read)
* Cepeda, N. J., Pashler, H., Vul, E., Wixted, J. T., & Rohrer, D. (2006). Distributed practice in verbal recall tasks: A review and quantitative synthesis. *Psychological Bulletin*, 132(3), 354–380. (record)
* Chubb, C., Dickson, C. A., Dean, T., et al. (2013). Bimodal distribution of performance in discriminating major/minor modes. *Journal of the Acoustical Society of America*, 134(4), 3067–3078. https://cwlab.ss.uci.edu/files/2014/01/ChubbEtAl2013.pdf (record)
* Deci, E. L., Koestner, R., & Ryan, R. M. (1999). A meta-analytic review of experiments examining the effects of extrinsic rewards on intrinsic motivation. *Psychological Bulletin*, 125(6), 627–668. (record)
* Hattie, J., & Timperley, H. (2007). The power of feedback. *Review of Educational Research*, 77(1), 81–112. (record)
* Katz, J. J., Ando, M., & Wiseheart, M. (2021). Optimizing song retention through the spacing effect. *Cognitive Research: Principles and Implications*, 6, 79. https://doi.org/10.1186/s41235-021-00345-7 (read)
* Krumhansl, C. L., & Kessler, E. J. (1982). Tracing the dynamic changes in perceived tonal organization in a spatial representation of musical keys. *Psychological Review*, 89(4), 334–368. (record)
* Lahav, A., Saltzman, E., & Schlaug, G. (2007). Action representation of sound: audiomotor recognition network while listening to newly acquired actions. *Journal of Neuroscience*, 27(2), 308–314. https://pmc.ncbi.nlm.nih.gov/articles/PMC6672064 (record)
* Lappe, C., Herholz, S. C., Trainor, L. J., & Pantev, C. (2008). Cortical plasticity induced by short-term unimodal and multimodal musical training. *Journal of Neuroscience*, 28(39), 9632–9639. https://trainorlab.mcmaster.ca/publications/LappeEtAl2008 (read, abstract)
* Little, D. F., Cheng, H. H., & Wright, B. A. (2019). Inducing musical-interval learning by combining task practice with periods of stimulus exposure alone. *Attention, Perception, & Psychophysics*, 81(1), 344–357. https://pmc.ncbi.nlm.nih.gov/articles/PMC6384134 (read)
* McDermott, J. H., Lehr, A. J., & Oxenham, A. J. (2010). Individual differences reveal the basis of consonance. *Current Biology*, 20(11), 1035–1041. https://pmc.ncbi.nlm.nih.gov/articles/PMC2885564 (record)
* Owens, P., & Sweller, J. (2008). Cognitive load theory and music instruction. *Educational Psychology*, 28(1), 29–45. https://doi.org/10.1080/01443410701369146 (read, abstract)
* Rawson, K. A., Dunlosky, J., & Sciartelli, S. M. (2013). The power of successive relearning: Improving performance on course exams and long-term retention. *Educational Psychology Review*, 25(4), 523–548. (record)
* Renkl, A., & Atkinson, R. K. (2003). Structuring the transition from example study to problem solving in cognitive skill acquisition: A cognitive load perspective. *Educational Psychologist*, 38(1), 15–22. (record)
* Roediger, H. L., & Karpicke, J. D. (2006). Test-enhanced learning: Taking memory tests improves long-term retention. *Psychological Science*, 17(3), 249–255. (record)
* Salmoni, A. W., Schmidt, R. A., & Walter, C. B. (1984). Knowledge of results and motor learning: A review and critical reappraisal. *Psychological Bulletin*, 95(3), 355–386. (record)
* Soderstrom, N. C., & Bjork, R. A. (2015). Learning versus performance: An integrative review. *Perspectives on Psychological Science*, 10(2), 176–199. https://doi.org/10.1177/1745691615569000 (record)
* Sweller, J., van Merriënboer, J. J. G., & Paas, F. G. W. C. (1998). Cognitive architecture and instructional design. *Educational Psychology Review*, 10(3), 251–296. (record)
* Van Hedger, S. C., Heald, S. L. M., & Nusbaum, H. C. (2019). Absolute pitch can be learned by some adults. *PLOS ONE*, 14(9), e0223047. https://pubmed.ncbi.nlm.nih.gov/31550277/ (record)
* Winstein, C. J., & Schmidt, R. A. (1990). Reduced frequency of knowledge of results enhances motor skill learning. *Journal of Experimental Psychology: Learning, Memory, and Cognition*, 16(4), 677–691. (record)
* Wong, S. S. H., Chen, S., & Lim, S. W. H. (2021). Learning melodic musical intervals: To block or to interleave? *Psychology of Music*, 49(4), 1027–1046. https://doi.org/10.1177/0305735620922595 (read, abstract)
