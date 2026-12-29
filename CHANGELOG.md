# Changelog

`main` is the evolving baseline; entries name bodies of work rather than tagged releases.

## Shape a sound in the Beat Maker

- **Shape** shows the wave of a Part's sound. Make it longer or shorter, higher or lower, soften its start or fade out its end, and hear it at once in the loop.
- Each Part has its own shape, the sound in the library stays as it is, and the beat sounds the same once it is in the Studio.

## Slide beats freely on the circle

- Each Part of the Beat Maker now has a **Snap** or **Free** choice. Snap keeps every beat exactly on its step. With Free you drag a beat to any place on its ring, and it sounds there, in the loop and in the Studio.
- **To step** puts one beat back exactly, Snap puts the whole Part back, and Undo takes any move back. A placed beat opens again with its beats where you left them.

## Chords on LYNXtone

- One key can now play a whole chord. On LYNXtone, **Chords** has three switches: Both for the whole keyboard, and Left and Right for one hand, for example chords on the left and a melody on the right.
- The chords come from the chosen root and scale, so they fit together. Each key shows its chord's name, and the other keys with the chord's notes light up while it sounds.

## The Tonal Axis on every LYNXtone keyboard (#140)

- The pitch line from the Academy now sits directly above the keys wherever LYNXtone appears: Studio → Keyboard, the LYNXtone keyboard in the Arrangement, and the Academy. It shows one octave of your current root and scale, the notes you hold as you play them, and the chord with its intervals; root, scale and register changes move it with the keys.

## Docs explanations open beside what you click

- In Docs mode the explanation now opens right next to the control you clicked, below it when there is room and otherwise above or beside it, instead of in the top-right corner. It never covers the control and stays inside the window; for a large area it opens at the pointer.

## sfizz Instruments played through Mia's Rust core (#124)

- SFZ Instruments are now driven by Mia's Rust core instead of Python. The audio is bit for bit the same, and renders take about as long as before.
- sfizz tracks render once more after the update, because their engine identity changed. `MIA_NATIVE_SFIZZ=off` switches back to the Python path. A `mia build` is needed once.

## Faust programs rendered by Mia's own libfaust host (#103)

- Native Graph Instruments and Faust Instruments now render inside Mia instead of in a separate DawDreamer worker, and each Faust program is compiled only once per Mia process: a repeated render of the same Instrument no longer pays its compile (about 0.03 to 0.12 s per program) or the worker start (about 80 ms).
- The audio is bit for bit what DawDreamer rendered, so songs sound exactly as before. Renders of Faust tracks are made once more after the update, because their engine identity changed.
- `MIA_NATIVE_FAUST=off` switches back to DawDreamer. A `mia build` is needed once.

## Moving Mia to a new machine (#122)

- `mia workspace export FILE` writes your whole workspace into one private file with a fingerprint of every file; `mia workspace import FILE DIR` unpacks it on another machine only if every file arrived intact, and `mia workspace verify FILE` checks a copy without unpacking. Stop Mia before exporting; keep the file off public storage.
- `mia status` works again (it failed with an error).
- On a laptop with four cores or fewer, Mia renders one song at a time and uses at most half the cores for one render, which keeps a 10-track, two-minute render under 1 GiB of memory at the same speed.
- `python3 .studio/tools/clean_install.py --out REPORT.json` checks a fresh installation from scratch for each image profile, including working without a network, and reports time, size and memory against Mia's laptop budgets.

## Smaller image, with voices as an add-on (#105)

- Mia's image is about a quarter smaller (1.74 GB instead of 2.31 GB): the voice engines are now an add-on, and an unused copy of FFmpeg is gone. Songs render and sound exactly as before.
- To keep spoken and sung vocals, set `MIA_PROFILE=vocal` in Mia's machine settings and run `mia update` once. Without it, Library → Voices and `vocal_capabilities` say that the vocal add-on is missing and how to add it. Retained takes still play back in every profile.
- `MIA_PROFILE=core` gives a headless image for scripts and automation; it is what hosted CI tests.

## Rust service front (#114)

- Mia's browser page and `./music mia …` now talk to a small Rust front that starts and supervises the Python server behind it. Results, refusals and exit statuses are unchanged; the interface files and the session come straight from the front.
- Other programs on this computer can use Mia through a private socket (`$XDG_RUNTIME_DIR/mia/mia.sock`) with their own token and only the rights they were given: `mia client add NAME read,edit,render`, `mia client list`, `mia client remove NAME`.
- `MIA_SERVICE_FRONT=0` in the machine settings runs the Python server alone, as before.
## Academy adaptive practice (#111)

- The Academy has a **Practice** panel above the lessons. Everything you play in a lesson comes back on later days as a short session: due items first, mixed with others from the same lessons and with older ones, never one lesson in a block.
- Practice is from memory: nothing is outlined, a slip brings one hint back, and **Hear it** / **Play it again** stay available. After a session you can go over the ones you missed at once with every key outlined.
- Progress is shown as three skills kept apart (finding keys, playing what you hear, naming what you hear) with plain counts: learned means done without help on two different days. Help in a lesson never counts as learned.
- Weaker items come back sooner; secure ones come back less often and are checked in a key you did not learn them in (G, D, B♭, A or F♯). A missed day or a long break loses nothing: the items simply wait.
- **Export progress**, **Import progress** and **Clear progress** (both replacing actions ask first). Everything stays in this browser unless you export it.

## Academy musical orientation (#109)

- Four new Academy lessons follow *Sound and keys*: **Higher and lower** (pitch is height, not loudness; which way a melody moves), **Steps and note names** (the eight-step ladder, its letter names, short tunes echoed back), **Octaves and both hands** (why an octave shares a name, the same note in each hand, two keys that sound one note) and **First intervals** (a step, a third, a fifth and an octave from home, one after the other and together).
- New kinds of practice: *Which one?* questions where you name what you heard (higher, lower, the same, or which interval) without touching a key, and *Find it by name* where Mia shows a note name such as E4 and you find it.
- Hearing an exercise again at the later hint levels plays it without lighting the keys, so your try still counts as your own. Mia counts tries made with no hint at all separately. Every exercise has **Practise again** once it is done.
- A key that sounds the same note as the one asked for counts as right, and Mia tells you why.

## Academy (#108)

- A new **Academy** destination teaches music by ear on your LYNX v4, without opening a project. The first lesson, *Sound and keys*, plays home and a short tune, has you find home, meet one note per finger, climb the home keys with hints that fade as you get it right, find notes by ear and then play freely.
- Keys show the scale step from home (1–8) first and the letter name second. What Mia demonstrates, what to play next and what you played are each drawn with their own mark, not only a colour. A wrong note gets a short plain hint.
- Progress stays in this browser. Lessons use their own key and registers and never change your Keyboard settings. Read aloud appears only if your browser has a voice that runs on your computer.
## Project model, TimeMap and operation validation in Rust (#104)

- Mia now reads and checks a project in its Rust core: parsing, the score model, the Tempo and Meter Map and the checks every edit runs. The Python models stay as the reference, and every accepted project gives exactly the same document and revision digest as before.
- Projects with sung parts, chord annotations or Productions are still checked in Python; they work as before.
- `MIA_NATIVE_PROJECT=off` switches back to Python only; `check` runs both and fails on any difference.

## Image recipe for ARM computers (#95)

- Mia's image can now be built for 64-bit ARM machines as well as x86-64, from the same recipe; on x86-64 nothing changes.
- On ARM, Surge XT is reported as unavailable (there is no ARM build of it), and a song that uses it says so when it is validated. Running Mia on ARM has not been tested on real ARM hardware yet.

## Identity primitives in Rust (#85)

- Mia now computes its content identities in its Rust core: project revision and resource digests (canonical JSON), SHA-256, the decoded PCM identity of audio, and WAV reading and writing for those identities. Every digest is byte for byte the one Python computed before, so existing projects, renders and caches keep their identities.
- `MIA_NATIVE_IDENTITY=off` switches back to the Python implementations, which stay as the reference the Rust code is tested against.

## Measuring loudness and true peak once (#84)

- A render's analysis is much faster: about 2 s instead of about 21 s for a 2-minute, 10-track song, because the master is measured once and stems no longer get a true-peak measurement.
- Stems now show their sample peak only; true peak is reported for the premaster and the master, the files that are delivered. The master's loudness in Review now comes from the same measurement as the master report (it can differ from the earlier FFmpeg figure by up to about 0.3 LU on very short songs).
- Masters sound exactly as before.

## Fast command line and a lean server (#94)

- `./music mia …` answers in about 40 ms instead of about 0.8 s while Mia is running, with the same output; without a running Mia it starts about a third faster and smaller.
- The running Mia stays small: previews, auditions and audio analysis run in a separate worker that ends when idle, so Mia holds about 50–60 MiB after a working session instead of about 230 MiB.

## Live graph DSP in Rust, compiled to WebAssembly (#92)

- Live synthesized Instruments on the Keyboard use less than half the CPU again (16 voices of a 32-node graph: 48 % → 20 % of the real-time budget on the cloud reference) and sound the same: the difference to before is about 300 dB below the signal.
- The synthesis code exists once, in Mia's Rust core, instead of a second copy in the browser. A `mia build` is needed once to get it.

## Rust workspace and build plumbing (#82)

- Mia's image now contains its first Rust code, the `mia_core` module, built from `.studio/engine` with a pinned toolchain and locked crates. Nothing uses it yet, so Mia behaves exactly as before; later engine work builds on it.
- The image grows by 0.1 % and carries no Rust toolchain. A cold `mia build` takes about 30 s longer. Changing the Rust sources asks for `mia build`, like a dependency change.

## Honest job states, job events and no global lock (#83)

- A render that waits for another one now says **queued** with its place in line (Production activity, the render badge and Mixer passage auditions) and can be cancelled before it starts; up to 8 renders can wait instead of the third being refused.
- Production activity and passage auditions follow job and chart state from a server event stream instead of polling every 1.8 s.
- A slow change, preview or render no longer holds up reads and other projects: the server keeps answering while one project is being edited, and many parallel requests get answers (or a clear `busy`) instead of 1 s stalls and resets.
## One page audio context and decode cache (#88)

- The whole page plays in one audio context: Keyboard, play-along, voice takes, stem monitor, Sample Lab, A/B and scrubbing share one clock and device stream (6 contexts → 1 in the measured scenario).
- A file is decoded once however many parts play it, at its own sample rate, and the page keeps at most 512 MiB of decoded audio, saying what is in use when it refuses more.
- The metronome and count-in run on the audio thread: a busy page no longer drops or shifts clicks (3 missed and 1 misplaced under 250 ms stalls → 0).

## Live graph cost and the Keyboard ceiling (#80)

- Live native Graph Instruments need less than half the CPU (16 voices of a 32-node graph: 109 % → 44 % of the real-time budget on the cloud reference), with bit-identical sound.
- Keyboard notes are no longer held back 6 ms by the output limiter: a zero-delay ceiling at −6 dBFS, the one the play-along song uses, which also no longer lets loud chords overshoot.

## Recording the voice against the song (#67)

- Arrangement → Microphone: **Record** against the song with the #66 accompaniment, loop, count-in and click; the microphone is opened only on Record, never monitored, and released on Stop, Cancel or leaving. Each take is placed on the song's clock from the browser-reported latencies plus a manual **Offset**; loops give separate passes of one original.
- The take shows in the Draft lane where it was recorded (Listen, With song); routes to the Sample Lab editor, **Audio to Melody** (notes where sung) and **Create Instrument** (then Play on Keyboard); **Keep as Audio** places one Audio Clip of the original or edited pass with Undo.

## Playing along and recording against the song (#66)

- Arrangement → Keyboard: **Play along**, **Record** and **Stop** with the current render, the current stem mix (Mute/Solo kept), a same-timing outdated render or the click; a bar **Loop**, **Count-in**, a **Click** on the Tempo Map and meter, and a placement **Offset**. Song, click and live notes share the Keyboard's audio clock, which the transport and playhead follow.
- Notes are placed by what was audible; loops give selectable passes (partial and boundary-crossing notes stated), shown at once in the Draft lane; **Preview with song**, edit, choose a pass, then the existing explicit Add and Undo. A Tempo Map edit now outdates a render.

## Keyboard and Microphone in the Arrangement (#65)

- Studio → Arrangement: **Keyboard** and **Microphone** open a resizable, collapsible lower dock with the existing Keyboard panel or Sample Lab's take recorder; the arrangement and inspector stay visible, Full Keyboard and Sample Lab continue the same drafts.
- An insertion point (number, bar steps, Playhead, Selection, a click in the lane) and a Draft lane show keyboard captures and microphone takes where they will go, through the Tempo Map. Add stays explicit and revision-checked: notes through the Keyboard's plan, a take through the Recording import and one `audio_clip_add`, each with Undo.

## Live Instruments in the Keyboard (#58)

- Studio → Keyboard: an Instrument menu in the toolbar plays actual sampled Instruments live (recorded and graph-derived samples, qualified multi-region SFZ maps), alongside the named reference tone; unavailable Instruments say why. Prepared once on choice with progress, Cancel, bounded memory and reuse; no request on key events.
- New read operations `live_instruments` and `live_instrument_prepare`, a checksum-checked `/audio?live_sample=` route, a shared sound provider contract (`live-instrument.js`), and capture previews rendered with the sound the capture was played on.

## LYNXtone tonal controls (#54)

- Studio → Keyboard: a stepped register ladder beside each LYNX v4 hand (0–8, direct choice, octave steps, arrow keys; compact − C4 + steppers above each half at narrow widths), and one shared Root and Scale/Mode choice below the keyboard with the twelve roots, the seven common modes, More scales (the rest of the knowledge collection and Chromatic), the active scale with its notes, and Use project key.
- Dynamics, sustain latch, lower keys and audition volume moved into the toolbar; the settings row is gone. Tonal changes redraw only the keyboard: held notes and the capture editor are untouched. No new mapping, scale, Core operation or dependency.

## UI consistency and spatial efficiency (#41)

- One **workspace bar** on every destination: the title at the upper left with icon-and-label view tabs on the same row, then context controls and actions. Lab shows Lab · Shape · Construct · Sample · Experiments on one line; Library's resource kinds share the title row and its views, search, sort and a Filters menu share one toolbar; Projects puts search, sort, layout and Continue on the title row.
- **Icons with labels** for primary functions, one glyph per meaning: Import (arrow in) differs from Export (arrow out), Add to Studio and Use in Studio share the placement glyph, Keep and Save share the keep glyph, Transform keeps the branch glyph. Library cards keep Audition labelled and Inspect as a named icon tool.
- The Sound Graph header uses two rows; zoom, undo and redo are named icon tools. Studio modes show icons; narrow widths keep the current view's label and show the other tabs as named icons.
- Conventions documented in the visual language (`workspaceBar`, `viewTabs`, `iconButton` in `ui.js`). New check `tests/browser/verify-ui-consistency.cjs`. No Core operation, schema or token value changed.

## Sample Lab workspace (#39)

- Sample Lab is one track-based workspace: the original, its edited sequence and every transformation are **lanes** under one time ruler with one zoom, scroll and playhead. A compact header holds the project and source and the primary actions (Record, Import, Transform, Keep take or Save, Add to Studio); one toolbar holds playback and editing; the selected lane's details and forms moved into the app inspector; playback stays on the shared transport.
- **Transform** creates a branch below the selected lane: **Audio to Sound** runs the existing Core recipe steps as a preview lane (chains up to 12 steps, saved as immutable Samples; quick page-local variations for unkept audio) and **Audio to Melody** runs the on-device transcriber as a notes lane aligned with its audio (the pYIN Core analysis is an optional evidence lane of a kept original).
- Lanes name their time domain (source, sequence or transformed time). Results of an earlier version of their parent are marked, stay valid alternatives and are only made again explicitly. Compare switches between a lane and its parent at the same position.
- **Add to Studio** places the Recording or a saved result as an Audio Clip, makes a sampled Instrument, or prepares and adds notes as one revision with undo. Lanes are page-local and never Studio Tracks.
- No Core operation, schema or recipe changed. `audio-editor.js` became `lab-timeline.js` (lanes and toolbar) with the pure lane model `lab-lanes.js`. New checks `tests/browser/verify-lab-lanes.mjs`, `tests/browser/verify-sample-lab.cjs` (replacing `verify-audio-editor.cjs`) and `tests/test_sample_lab.py`; the microphone-take, melody and extended browser checks follow the new layout, and `install_mi_synth.py` installs into the configured workspace.

## Musical keyboard and LYNXtone (#37)

- Studio → **Keyboard** plays notes and chords from the computer keyboard (piano rows or scale rows, by physical key position so QWERTY and QWERTZ agree), an imported or calibrated ergonomic layout, or the pointer, with an explicit musical mode, held-key and note-name display, octave/register, named dynamics, sustain and All notes off.
- **LYNXtone** maps finger roles harmonically: home keys play scale degrees 1/3/5/7, reach keys 2/4/6/8, lower keys a semitone below the home note; both hands, any scale from the knowledge collection or chromatic, thumbs for sustain, register and dynamics. Every diatonic triad takes one key per finger.
- Layout descriptors (`mia-keyboard-layout/1`) can be imported locally and calibrated key by key; duplicate, missing and reserved codes are diagnosed. Nothing is uploaded and no firmware is touched.
- A bounded Web Audio audition (16 voices, stealing, limiter) releases notes on repeat, missed keyup, blur, Escape, mapping and transport changes, and reports its latency.
- Captured ideas keep timing, chords, overlaps, rests, dynamics and sustain and are added through the TimeMap as one revision-checked, undoable `composition_apply`; a stale capture writes nothing. New read-only operation `knowledge_scales`.

## Application and workspace separation (#35)

- Mia now has three separate domains: the **application** (this checkout: `.studio`, `music`, Factory `Shared`), the artist's **creative workspace** (Projects, own Shared, Masters, all history; any folder outside the application, no Git needed) and **machine state** (`~/.local/state/mia`: `mia.env` settings, `state/`, disposable `cache/`). One contract, `tools/paths.py`, resolves them for Core, the CLI, the server and the launcher, independently of the working directory.
- `mia workspace init DIR`, `mia workspace use DIR` and `mia workspace` create, select and show the workspace (`MIA_WORKSPACE` overrides the setting). Missing, unmarked, relative or overlapping configurations are refused with the command that fixes them; creative writes never fall back to the software checkout. `mia info`, `mia doctor`, the version badge and the Projects page show the active workspace and layout.
- A checkout that already holds projects keeps working unchanged as the reported **legacy-combined** layout (same caches, settings, container identity and mounts) until it is migrated with the copy-first, reversible [procedure](.studio/docs/architecture/workspace-migration.md).
- Factory and custom Shared resources are layers: Factory files stay read-only with the application, new shared material goes to the workspace, identical copies are one resource, and a differing copy is refused instead of silently shadowing. Registries merge without duplicate IDs. Checksum keys keep their earlier spelling, so source checksums, stage identities and historical evidence still match.
- The container mounts the application read-only and only the workspace and state folder read-write; its identity binds the application and the workspace, so another workspace's server on the same port is a conflict, never attached to. `mia test` runs without the artist workspace in disposable state.
- `tools/source_audit.py` refuses tracked projects, masters, custom Shared resources, machine state and media outside test fixtures, reporting only categories and counts; `mia test` (and so hosted CI) runs it first. `.gitignore` now ignores `Projects/*`. The accidentally tracked test project was removed from the current tree (it remains in earlier public history).

## Audio Editor (#33)

- Sample Lab's take waveform and region fields became the **Audio Editor**: Play edited / Pause, Stop, Play original and Loop selection through the shared transport, a time ruler, a playhead that matches the audible source, ruler seeking and scrubbing, zoom, fit, scrolling and Follow. It edits a take before it is kept, or a kept mono Recording or Sample up to 60 s.
- Non-destructive edits on one lane of slices: split at the playhead, remove a slice or range (leaving silence, or closing the gap), move and trim by dragging with edge snapping, duplicate, close gaps, exact numeric slice editing, keyboard shortcuts and local undo/redo. Overlaps are refused; slice edges get a declared 5 ms fade except at seamless joins. A drag previews and commits once; Escape cancels.
- Edits are page-local and survive switching project, source or workspace; the browser asks before a reload loses an unkept take or unsaved edits. Keeping an edited take also saves the edited sequence as a named Sample, and a Recording's edits save as further Samples; Sample Lab checks each saved Sample against the preview (within PCM24).
- New recipe step `sequence` (`placements` of `start`, `end`, `at`; `fade_frames`) reproduces the edited sequence in Core through the existing `audio_transform`; method `mia-audio-recipe-v1/sequence-v1`. Existing recipes and assets are unchanged.
- Melody to notes offers the edited sequence as a source and marks a result stale after a further edit. The light gain/fade/rate variation moved into the editor.
- `tests/browser/verify-audio-edit.mjs` (edit model), `tests/test_audio_editor.py` (Core step and derivative) and `tests/browser/verify-audio-editor.cjs` (end to end on a synthetic take) cover it; the microphone-take and melody checks use the editor.

## Project-first workspace (#27)

- Projects is the starting workspace. Home is removed as a destination; the default route, the brand link and old `#home` links open Projects (the address is replaced, so Back never lands on a Home page). Its useful parts moved into Projects as a compact **Continue** shortcut in the heading and a collapsed **Production activity** list.
- One **New Project** dialog, opened from the application header on every destination (and from the empty Projects and Studio states). The title is the only required entry; collapsed **Project settings** offer tempo (96 BPM), kind, format (v2 by default) and an optional ID. A successful creation makes the project active and opens its empty Studio Arrangement. Cancel, Escape, refused input and double submission leave the route and data unchanged.
- Core `create` (and `project create`) allocates a safe unique ID from the title when no ID is given (`NIGHT-DRIVE`, `NIGHT-DRIVE-2`; titles need not be unique), accepts an initial `tempo`, and serializes concurrent creations. Explicit IDs and every existing check are unchanged.
- The left rail became a 40 px full-width header: brand, the five destinations, the active project, Studio's revision, render state and Render, New Project, local status, theme and inspector. At 1280 × 720 the workspace gains 168 px of width (814 → 982 px) at the same height. Up to 1180 px the destinations show icons with accessible names; up to 880 px they fold into a menu.
- `tests/browser/verify-project-entry.cjs` covers routes, the dialog, creation from Projects and Studio, switching, Back/Forward and header layout; `verify-workflow.cjs` uses the new dialog.

## Interactive Playhead (0.15)

- The Arrangement playhead is a line through the lanes with a draggable marker in the ruler, shown while paused as well as playing. It used to be hidden whenever the audio was not rendered from the exact open composition (any render made before the latest edit), had no follow scrolling and showed nothing before playback.
- New read operation `playback_timing`: resolves the composition digest a render was made from (the current manifest or a retained, checksum-verified History snapshot) and reports `exact`, `compatible` (outdated, same Tempo and Meter Map: shown in the warning state), `differs` or `unverified` (withheld, with the reason). The `project` result adds `newest_render` and `rendered_source`.
- Clicking the ruler seeks, or cues the current (else newest retained) render paused there. Dragging scrubs the already-rendered audio in either direction at the drag's speed (varispeed, up to 4×, silent when stationary) from one decoded copy within the 256 MiB PCM budget, or from the loaded stems through their monitor strips; release seeks once and resumes if the drag interrupted playback. Cancellation returns to the starting position. The transport's seek bar scrubs too.
- Optional Follow Playhead page-turns the arrangement during playback and scrubbing; manual scrolling suspends it until the next Play or seek.
- `tests/browser/verify-playhead.cjs` (58 checks) and `tests/test_playback_timing.py` cover the behaviour, including the actual direction and rate of scrub audio on a ramp signal.

## Render & Analysis Efficiency (0.14.1)

- A render job whose stages are all reused no longer repeats analysis, loudness normalization, delivery encoding or charts of unchanged audio: per-file measurements, the analysis loudness pass, the master measurement, the delivered master, FLAC and MP3, and the Review charts are kept as verified reusable evidence keyed by exact decoded PCM (or the master-stage request), method, code and runtime (`tools/evidence_store.py`). Delivered audio and measurements are identical with and without reuse; `render_project(..., reuse=False)` disables it.
- Render jobs report their result as soon as audio, analysis and the report are verified, then draw the charts; Review and the job list show charts as being drawn, available or failed, and `production_charts` (Review: **Draw charts**) draws them again. A changed mix redraws the overview and reuses the piano roll.
- Jobs record phase timings (`timings`), analysis records `analyzed_pcm` and `evidence_reuse`, and Proposal previews skip charts nobody reviews.
- `tests/render_efficiency_measure.py` measures cold, fully reused, partially changed and fresh jobs on an original synthetic project.

## Creative Workflow Integration (0.14)

- Exercised three synthetic end-to-end workflows from an empty v2 draft through typed Core operations and the browser: composition to a delivery candidate, a recording through a transcription Proposal into the score, and a spoken phrase with retained takes under a Performance. `tests/test_creative_workflow.py` and `tests/browser/verify-workflow.cjs` keep them working.
- A legato native Instrument no longer refuses a melody whose release outlasts the gap between notes: the next note ends the release tail (reported as a steal of a released voice); only two held notes are refused.
- Refusals read in words in every client: score and argument validation name the field and reason without pydantic framing, missing or unexpected arguments are named, unexpected editing fields list the accepted ones, and material placed past the end of the arrangement names the end beat and the remedy. A score with nothing placed says so.
- `stem_monitor_manifest`, `production_master_report` and `production_passage` without `run` use the newest current job run when the project render folder holds none, and report the run they used.
- Studio: the navigation returns to Studio's last view (the route no longer carries an invalid view), a finished render job refreshes the render state with a notice, the Render action reads "Render again" when a current render exists, the stem monitor offers the current render first, and the project inspector says when tempo and meter are only the first points of a map and counts Audio Tracks.

## Musical Time (0.12)

- Added an optional Tempo Map and Meter Map to v2 compositions (`time`): tempo points with a reference unit and step or linear transitions (linear in musical position, closed-form elapsed time), meter points on bar lines with accent groupings, and a pickup bar. Compositions without `time` serialize nothing new and render bit-identically.
- `TimeMap` (version 2) is the one temporal projection for Faust, Surge and sfizz scheduling, vocal phrases, Audio Clips, automation, Performance timing, MIDI, Ardour markers, analysis and transcription.
- Added `time_describe`, `time_convert`, `time_grid`, `time_snap`, `time_preview`, `tempo_point_set`, `tempo_point_remove`, `meter_point_set`, `meter_point_remove` and `pickup_set`; edits are exact-revision transactions with undo and redo, position-preserving by default and an explicit time-preserving ripple.
- Audio Clips gain `anchor: "time"` with `start_seconds`; historical Clips stay beat-anchored and unstretched.
- Sung phrases bind to their own tempo slice (USTX step tempos); takes in a region of constant tempo stay valid.
- MIDI exports tempo steps within 1 ms of a ramp (measured and reported) and time signatures, including a pickup bar.
- Realization identities include a tempo-map digest only for non-constant maps; meter-only edits reuse every stage.
- Studio shows Tempo and Meter lanes, bar numbers and clock time from the map, edits points in the inspector, and snaps to bars of the Meter Map and to triplet divisions; the playhead follows the map.

## Acoustic robustness (after 0.11)

- `note-candidates` and `pitch-contour` (version 2): fast notes keep their own attacks (held-out F1 0.44-0.61 to 0.97), low-register material uses a longer analysis window and a voicing gate over sounding notes, near-silent residue is never voiced, and notes with an absent fundamental are marked `octave_uncertain` instead of reported silently an octave low.
- `tempo-candidates` (version 2): a chance-corrected consistency rule calibrated on random onset times; composed parts with rests are no longer certain to abstain, the synthetic 2:3 false lead is gone (a dotted-quarter pulse can still lead on some material, flagged only as metrical ambiguity), and competing unrelated pulses give `ambiguous`.
- Transcription Proposals list notes whose octave is uncertain; Sample Lab shows them and competing pulses.
- Added original synthetic development and qualification fixtures and a report script for acoustic methods.

## Extended Intelligence (0.11)

- Added audio subjects for analysis (registered assets, retained vocal takes and render files, verified by checksum, with currency that follows the audio) and five acoustic methods: `pitch-contour`, `note-candidates`, `onsets`, `tempo-candidates` and `tonal-candidates`, using only the already locked librosa, NumPy and SciPy.
- Added transcription Proposals (`transcription_proposal_generate`): measured, quantized and quantized-with-Performance alternatives; the project tempo never changes and out-of-bound timing is listed, not clamped.
- Added `harmonic-function`, `cadence-candidates`, `voice-leading`, `voice-leading-inferred`, `motif-development` and `section-contrast`; `chord-candidates` (version 3) gains an extended vocabulary and inversions.
- Added harmonization and bass-line Proposals (`harmonization_proposal_generate`, `bass_line_proposal_generate`, `creative_proposal_styles`), the shared creative constraint contract with named, bounded preferences, and the annotation provenance `proposal`.
- Added seven Knowledge collections (intervals, extended chord qualities, harmonic functions, cadence patterns, progression preferences, voice-leading conventions, instrument ranges) with stated claim kinds and dependencies.
- Added `operation_search` with common aliases, and resources and failure kinds in `operation_describe`.
- Studio: Understanding shows functional harmony, cadences and voice leading; the Editor offers Harmonize… and Bass line…; Sample Lab analyses the selection and offers Transcribe…. Production Intelligence measures and proposes from the Mixer's own render run.
- Fixed: Proposal sections no longer style their badges as blocks; transcription alternative ids are valid identifiers.
- After workstation qualification: a render records the files it wrote (`written`), and render subjects refuse files left over from earlier renders; transcription lists notes after the end of the arrangement instead of excluding every alternative; the performed alternative of long phrases uses the new batch action `directives_add`; `harmonic-function` and `cadence-candidates` (version 2) mark readings of chords without a sounding third as `third: absent` instead of asserting a quality.

## Containerization (0.10.1)

- Mia now runs in one canonical rootless Podman container built from `.studio/container/Containerfile`, tagged by the environment digest and carrying its runtime identity; host-side environments (`environment/local`, `environment/cloud`) are removed and `fallback-setup.sh` provisions a reported fallback from the same definition.
- Added the host launcher in the repository (`mia start/stop/restart/status/logs/build/update/test/shell/doctor/info/help`, `./music` in the container, optional interactive Ardour) and the Start Mia source.
- Voice runtimes and test oracles are in the image; voice models are mounted read-only from persistent storage configured in `.studio/state/container.env`.
- Render manifests, `doctor` and the browser report the execution environment; hosted CI builds, caches and tests the same image.
- `pattern_create` accepts an optional array of initial Events (the workstation addition, now in main).

## Production Architecture (0.10)

- Added named, complete Productions beside Composition and Performance, with Legacy as the frozen 0.9 Production and Legacy-derived Productions sample-identical at every stage.
- Added intent-keyed expressive vocal takes, stage identities with decoded-PCM artifacts, verified stage reuse with realization dependency identity, and explicit storage classes and pruning.
- Added the qualified processor registry, group and aux routing with pre/post-fader sends, and explicit loudness modes (none, gain, loudnorm-dynamic, legacy-loudnorm).
- Added master and delivery measurement: integrated, momentary and short-term loudness, loudness range, true peak, PLR, correlation, separate signal-integrity conditions, feasibility and compliance.
- Added Production automation lanes, a shared graphical curve editor, compact Mixer strips with measured meters, comparison-oriented Review and passage audition of an edited Production.
- Added a one-way Ardour projection of a Production (`session export --production`) that never applies fader gain or effects twice and checks its routing against the Mia mix.
- Added Production Intelligence: the `production-mix` Observation and bounded Production Proposals (`production_proposal_generate`, `production_proposal_kinds`, `production_proposal_verify`) with measured, verified consequences.

## Musical Expression (0.9)

- Added named Performances to v2 (`performances`, `selected_performance`) with typed, sparse directives, a versioned parameter registry, deterministic resolution order and realization outcomes; Neutral reproduces the written score and earlier renders exactly.
- Added separate composition, production, instrumentation, context and per-Performance digests, `render_dependency`, and `project_identity`; inactive Performance edits keep renders current.
- Added the shared TimeMap with explicit rounding per boundary, beat offsets before and millisecond offsets after the seconds conversion.
- Added Instrument and Voice capability reports (keyswitches, velocity laws, high-resolution velocity, sung expression) and capability-gated execution lanes for equal-key overlap on sfizz and Faust, with lane-aware MIDI export.
- Added the Faust first-frame voice-steal guard and a raw-output guard that refuses rather than clips.
- Added level curves (`dynamics.curve`) applied as gain before Track effects.
- Added sung expression for DiffSinger: dyn, breath, tension, vibrato and timing on the 480-tick grid, with retained takes kept for the written phrase.
- Added performed facets and three Performance analysis methods to Musical Intelligence.
- Added Performance Proposals (`performance_proposal_generate`, `performance_proposal_styles`) through the existing Proposal loop.
- Added `section_append`.
- Added the Studio Performance selector, contextual authoring, performed comparison, expression lanes, curve point editing and Proposal suggestions.
- Moved workstation reference checks into an explicit `--workstation` suite that runs on disposable copies.

## Creative Experience (0.8)

- Added design tokens with dark and light themes, a DTCG mirror and tests for stray colour values, contrast and colour-vision separation.
- Separated entity identity (Composition, Sound, Voice, Recorded audio, Intent, Structure) from operational state; selection, focus, preview, proposal, historical and outdated states use outline, icon and wording.
- Added the project presentation file with `presentation_inspect` and `presentation_edit` for organizational Track colours that never change the composition digest, history, renders or analysis.
- Compacted the Studio header and arrangement toolbar; Track headers and Clips show family glyphs, linked and outdated placements and musical lengths.
- Added Library type and owner chips, Mixer identity stripes, Sound Graph node shapes and signal line styles, and neutral Sample Lab candidate and marker styles.
- Applied the neutral epistemic scale and historical wording to Understanding, evidence and annotations.
- Added Clip focus traversal, Ctrl+Y redo, an Escape chain and a keyboard shortcut sheet.

## 0.7.0-alpha · Musical Intelligence

- Added an operation registry with purpose, effect and contract coverage for every Core operation, plus `operations` and `operation_describe` (130 operations; 47 with complete contracts, 1 with arguments only, 82 legacy operations untyped).
- Added versioned, sourced Knowledge collections for scales, chord qualities and key profiles.
- Added an identity-preserving musical view and typed Observations with semantic categories, explicit statuses, documented scores and layered currency, including a declared implementation digest so corrected code never serves an earlier result. Retained Observations stay as historical evidence and `analysis_evidence` lists them; records without a digest are reported as unverified.
- Added 14 analysis methods (13 symbolic, 1 acoustic) at micro, meso, macro and acoustic levels, including point-set motif recurrence and discovery and render realization.
- Added optional v2 `annotations` and `track_context`, annotation status with a historical state for unplaced Pattern revisions, explicit attribution including an `agent` source, and a previewed legacy key and harmony migration.
- Added `pattern_derive` and atomic `composition_apply`.
- Added inert Proposals for bounded motif variation with constraints, predicted diffs, detached preview, explicit attested decisions, recovery and duplicate protection, and a bounded preview cache with inspection and confirmed pruning.
- Added Understanding, related material, Alternatives, an optional arrangement overlay, and Review panels for Realization, retained evidence, annotations and preview storage to Studio.

## 0.6.0-alpha · Sampling & Remixing

- Added authorized project-local recording import with exact original bytes, channel-preserving PCM and rights records.
- Added source-frame markers, transient candidates, retained slices, loop audition and immutable offline recipes.
- Added native v2 Audio Clips and Audio Tracks with pinned PCM, exact arrangement placement and the shared production pipeline.
- Added named recording-derived Instruments, direct v2 assignment and revision-checked source replacement.
- Kept the latest 32 undo positions available across further score edits while retaining historical snapshots and dependencies.
- Added a mandatory recorded-audio CPU fixture. Ardour export uses aligned track stems.

## 0.5.0-alpha · Parametric Sound Architecture

- Added typed, revisioned mono Sound Graphs with bounded offline Faust execution and measured profiles.
- Added Construct and Shape in Sound Lab, pinned Sound Objects, compatible Presets, retained sweeps, and 12 measured graph references alongside the 44 legacy sounds.
- Added direct v2 sample Instrument registration, track assignment and explicit shared or independent replacement. Undo and redo retain the exact historical sample dependency.
- Kept Shape previews and A/B audition on the exact Sound Graph revision opened from Studio.
- Added graph render, repeatability and sampler integration checks to the mandatory CPU fixture gate.

## 0.4.0-alpha · Interactive Creative Studio

- Reworked navigation around Home, Projects, Library, Lab, Studio and Masters, with an arrangement-first Studio and contextual editors.
- Added revision-checked graphical Clip and Pattern Event editing with keyboard controls and bounded undo and redo.
- Added native spoken and sung phrase authoring, alignment inspection, audition and checksum-verified retained performance selection.
- Added synchronized playback of selected track stems with mute, solo, temporary gain and balance, level meters and a 256 MiB decoded-audio cap. Production adjustments use a separate revision-checked action.
- Preserved loopback session identity for compatibility with the workstation launcher.

## 0.3.0-alpha

- Added native vocal tracks, voices and phrase windows in the v2 manifest.
- Integrated optional headless German and English formant speech into the stem pipeline with cache and provenance.
- Added optional pinned German Piper voices and a headless Chiaki DiffSinger profile.
- Added syllable-to-note alignment, IPA overrides, rests and melismas through the existing vocal stem pipeline.
- Added shared vocal lyrics, multi-part ensembles, group routing, per-note vibrato and checksum-pinned retained takes.
- Added a shared Voice Library with local auditions and independent availability and rights evidence.
- Made CPU sfizz renders preload offline samples in RAM to prevent note dropout under loader contention.

## 0.2.0-alpha

- Added versioned Pattern and Clip authority, stable Event identities, and a pure projection into the existing production path.
- Added explicit migration, locked editing operations, semantic differences, and persistent bounded undo and redo.
- Added Studio arrangement controls, project-local Pattern Library, event editor and revision-aware rendering.
- Required the CC0 fixture and persisted v2 MIDI and decoded-audio equivalence checks in CPU CI.

## 0.1.2-alpha

- Added an original 11-second procedural CPU reference fixture with MIDI, timing, pitch, integrity and repeatability checks. The three original fixture inputs are dedicated under CC0-1.0 and the fixture is required in CPU CI.
- Documented the current composition model and proposed a Pattern-to-Clip projection for Mia 0.2.0.

## 0.1.1-alpha

- Reconciled current status with the published source-only baseline.
- Added explicit sampler root keys, cent correction and native-speed playback.
- Added CPU-only public-checkout validation with a separate local sfizz gate.
- Fixed draft creation when the project ID input shadowed the browser form identifier.

## 0.1.0-alpha

The first accepted Mia application baseline, published as [v0.1.0-alpha](https://github.com/ApeDevil/mia/tree/v0.1.0-alpha).

- Organized the workspace into Projects, Shared, Masters and .studio.
- Added the sound ontology, primitive definitions, acoustic characterization and procedural reference library.
- Added the loopback browser UI, shared CLI operations, Library, Sound Atlas, Matrix, Sound Lab and sweep comparisons.
- Added a project timeline, sampler-track assignment and isolated production jobs.
- Verified the preserved MP-001 production and created a separate 30-second MP-002 reference study.

The application version comes from .studio/pyproject.toml. Project, sound and production revisions identify creative state independently. Master acceptance and engine dependency versions use their own records.
