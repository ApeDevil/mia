# Musical keyboard controller

Studio → **Keyboard** lets the artist play notes and chords from an ordinary computer keyboard or a calibrated ergonomic keyboard, hear them at once, and turn a performed idea into ordinary editable notes ([issue #37](https://github.com/ApeDevil/mia/issues/37)). LYNXtone is one musical mapping on top of the general controller; nothing in the controller depends on owning particular hardware.

## Four separate layers

| Layer | What it is | Owner |
|---|---|---|
| Physical layout | A descriptor of switches: stable id, label, geometry, hand, finger, ergonomic role (`home`, `reach`, `lower`) and a thumb comfort rank | `keyboard-model.js` (built-in descriptors), or a descriptor the artist imports into this browser |
| Binding | The host input code each switch emits (`KeyboardEvent.code`), from the descriptor's defaults overridden by local calibration | Browser-local preference `keyboard-calibration` |
| Musical mapping | What a switch does: a note (key, scale degree) or a control (sustain, octave/register, dynamics) | `mapLayout()` from the descriptor's roles and the chosen root, scale, register and mode |
| Performance | Note on/off with the key and velocity fixed at the press, sustain, and the elapsed-time capture | `createNoteState()`, `keyboard-capture.js` |

`KeyboardEvent.code` is a host HID position, not a switch identity. Two switches that emit the same code cannot be told apart, and a switch that emits a modifier, a mouse button, a layer change or nothing cannot play a note. Diagnostics name duplicate, unreadable and reserved codes for the keys the current mapping uses; calibration assigns codes switch by switch (press the key, Skip, or "This key sends nothing").

Because codes are positions, the conventional profiles play the same notes from the same places on QWERTY, QWERTZ and AZERTY hosts; the diagram shows the host's own character where the browser reports it.

## Descriptor format

An imported layout is JSON in the format `mia-keyboard-layout/1`. It is validated, kept in browser storage and never uploaded:

```json
{"format": "mia-keyboard-layout/1", "id": "my-board", "name": "My board", "origin": "measured at home",
 "keys": [{"id": "L-i2", "label": "Li2", "x": 5.75, "y": 2, "w": 0.92, "h": 0.92, "r": 0,
           "hand": "left", "finger": "index", "role": "home", "code": "KeyA", "emits": "key"},
          {"id": "L-t1", "label": "T1", "x": 8.3, "y": 6.4, "hand": "left", "finger": "thumb", "comfort": 1, "code": "Space"}]}
```

`x`, `y`, `w`, `h` are in key widths with `y` down; `r` rotates a key in degrees. `role` is the finger's resting key (`home`), the easy key above it (`reach`) or the key below it (`lower`). `comfort` ranks thumb keys from 1 (most comfortable). `emits` documents what a switch sends when it has no `code` (`none`, `mouse`, `layer`, `modifier`, `modified`). The public repository ships only built-in, original descriptors: the computer keyboard and an original synthetic split layout. A real device's descriptor (for example one derived from private hardware sources) stays local until its owner approves publishing it.

## Mappings

* **Piano rows (chromatic)**: the tracker convention: the Z and A rows are the lower octave (Z = C), the Q and digit rows the upper. Space holds sustain, ←/→ change the octave and ↓/↑ the dynamics.
* **Scale rows**: consecutive scale degrees along the Z row (from degree 1), the A row (from 4) and the Q row (from 8).
* **LYNXtone harmonic fingers**: on any descriptor with finger roles. Home keys of index, middle, ring and pinky play scale degrees 1, 3, 5 and 7; the reach key above each plays the next degree (2, 4, 6 and 8); the lower key plays the home note a semitone lower (leading tone, ♭3, ♭5, ♭7), so out-of-scale colours are always reachable and can be switched off. Both hands use the same finger functions, each in its own register (left C3, right C4 by default). Thumbs, by comfort rank: left sustain, left register down and up; right register down and up, softer and louder. Further thumbs and the inner index column stay unassigned for testing.

Scales come from the knowledge collection `western-tonal-scales` through the read-only operation `knowledge_scales`; **Chromatic** (every semitone a degree) is the unrestricted mapping. Changing root or scale changes only the controller: "Use the project key" reads the project's authored key label and never writes it.

### Why this LYNXtone topology

Each finger owns two adjacent degrees, and chords are stacked thirds, which skip a degree. So every diatonic triad of a seven-step scale (C, Dm, Em, F, G, Am, B° in C major; their equivalents in any key, minor or mode) takes exactly one key per finger in one hand without moving: odd-degree triads lie on the home row, even-degree triads on the reach row, the others mix them. Seventh chords on degrees 1, 2, 3, 5 and 7 (Cmaj7, Dm7, Em7, G7, Bø7) also take one key per finger; G7 is ring and pinky home plus index and middle reach. A hand spans eight degrees, so IVmaj7 and vi7 put two tones on one finger and are played across both hands. Scale melodies alternate home and reach on one finger and move to the next finger every two steps. `tests/browser/verify-keyboard-model.mjs` checks this for C and G major, A minor, D harmonic minor and D dorian. It is a proposed starting mapping qualified by arithmetic, not a proven ergonomic optimum: finger reach, comfort and speed need the artist's hands on real hardware.

## Musical mode and safety

Musical keys are captured only while **musical mode** is on (an explicit toggle; the panel is outlined and the page says so). Even then:

* a focused text field, select or editable element keeps its keys;
* any key with Ctrl, Alt or Meta is a shortcut and never a note; pressing Meta while notes are held releases them, because a system shortcut can swallow key releases;
* only keys the mapping uses are taken; others keep their behaviour;
* Escape leaves musical mode and releases every note.

Auto-repeat never starts a note. A second press of a held key (a missed key-up) ends the earlier note first. A held note keeps its pitch through mapping, scale, register and profile changes; its release ends that same note. Losing window focus, hiding the page, leaving the Keyboard workspace, a transport source change and **All notes off** release every held and sustained note. Pointer and touch presses on the diagram are notes too, each released by its own pointer's up, cancel or capture loss.

## Audition

The audition is a small polyphonic Web Audio synthesizer on this device, explicitly not the assigned Instrument: Mia's Instruments (native graphs, sfizz, Surge XT, voices) render offline and are not claimed to run in real time. Each voice is a triangle and a sine an octave up through a 6 ms attack and 180 ms release. At most 16 voices sound; when another is needed, the voice that has been releasing longest, else the oldest held voice, is stolen with a 12 ms fade, and the count is shown. A master gain with headroom feeds a limiter so chords cannot clip. Dynamics are named steps (pp … ff → velocity 33 … 112) because a computer key is not velocity- or pressure-sensitive. No key press makes a request, renders a file or touches the Composition.

The status line reports the measured time from the key event to the scheduled sound and the audio buffer and output latency the browser reports. Device output latency and physical key latency are not measurable in the browser and remain the owner's check.

## Capture and adding notes

**Capture an idea** records, in elapsed time, each note's press, key release and sound end, its velocity, and the sustain pedal. Auditioning without capture records nothing, and capturing writes nothing. After Stop, the capture can be previewed with the audition sound, discarded, or prepared:

* **Play on** an existing pitched Track, or a new Track for an existing Instrument (the same choice as Melody to notes). A project without a suitable Instrument names the way to create one in Studio Editor.
* **Insert at beat**: performed seconds are converted through the Composition's TimeMap from that beat (`time_convert` at the exact revision); snapping through `time_snap` is optional.
* **Sustain**: "Lengthen notes as heard" ends each note where its sound ended; "Key lengths" keeps the key releases and reports the pedal as not written. The Composition has no pedal event, so sustain is never silently dropped or flattened.

Chords, overlaps and rests are kept; a re-struck equal key ends where the next starts. **Add notes** applies one `composition_apply` (an optional `section_append`, an optional `instrument_track_create`, `pattern_create`, `clip_place`) at the prepared revision: one revision and one undo step. A stale, cancelled or failed preparation writes nothing. After adding, **Render the project** plays the idea on the actual Instrument through the normal production render.

## Hardware notes for LYNX-style keyboards

Firmware defaults, a saved Vial layout and other tools' presets can differ. Typical defaults emit letters for most finger switches (enough for the full LYNXtone finger set) but give several switches the same code, modifiers, mouse buttons, layer keys or nothing, especially on the thumbs. A **dedicated musical layer** in the keyboard's own configuration that gives every used switch a unique, plain code (letters, digits, F13–F24 or the navigation block) makes the whole layout addressable; Mia never writes firmware or Vial settings. Without one, calibrate what the current layer sends and leave the rest unassigned.
