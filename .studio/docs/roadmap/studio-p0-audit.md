# Unified Studio P0: workflow and viewport audit

Audit for [issue #143](https://github.com/ApeDevil/mia/issues/143), piece P0 of the Unified Studio program [#142](https://github.com/ApeDevil/mia/issues/142). It measures and maps; it changes no interface. Pieces P1 to P13 ([#144](https://github.com/ApeDevil/mia/issues/144) to [#156](https://github.com/ApeDevil/mia/issues/156)) decide the new layout.

Reviewed on main `6acaea7` (2026-12-16) in the Claude cloud container: headless Chromium, studio image env-ca0adabec0aa, dark theme, device pixel ratio 1, a disposable workspace. Every number below comes from `tests/browser/audit-studio-workspace.cjs` on synthetic projects, unless a line says it was read from the source. The full control inventory, with each control's future location and parity checks, is in [studio-p0-inventory.md](studio-p0-inventory.md). Screenshots stay private and outside the repository.

## 1. Summary

* **The creative dock hides the LYNXtone keys at every size.** At 1366×768, 1920×1080, 2048×1152 and 3440×1440 the dock opens with 0 of 64 LYNX v4 keys visible: its body is 259 to 300 px high, the keys start 299 to 390 px below its top, and the player must scroll 445 to 552 px inside the dock to reach them. From 1920×1080 up only the Tonal Axis (139 px) remains in view; at 1366×768 not even the axis.
* **The Beat Maker circle is a fixed 220 px disc in the left corner** of a dock 1068 to 3142 px wide (7 to 21 % of its width, centre 414 to 1451 px left of the dock's centre), while the Ring rows and **+ Ring** stretch to 812 to 2886 px.
* **Tool selectors are duplicated**: with the dock open, Keyboard, Microphone and Beat Maker each appear twice (the Arrangement action row and the dock bar) at every size.
* **Notices stack above the music**: in the dock on an empty project three text rows (67 to 86 px) and a *Render the project* button sit between the dock bar and the keys; on a rendered song two rows (37 px).
* **At 1366×768 the Studio header breaks down**: the switcher row wraps to four rows (71 px instead of 44), Review drops to a second line, *Beat Maker* wraps inside its button, Resources and Detail editor lose their labels, the project title in the application header shrinks to *Audi…*, and the arrangement toolbar takes two rows (72 px instead of 39). With the dock open 120 px remain for the arrangement (its minimum): 4 lane rows of 16.
* **Space goes to the inspector and to fixed-size tools, not to music.** The inspector opens 298 px wide at every size (22 % of the width at 1366, 9 % at 3440). The full Keyboard view's diagram stays 229 to 288 px high, so it covers 33.5 % of the window at 1366 and 9.3 % at 3440×1440. The arrangement alone covers 48 % (1366) to 78 % (3440) of the window; with the detail editor open 18 % to 60 %; with the dock 14 % to 57 %.
* **Nothing scrolls the page itself**: document and `#view` scroll was 0 in every measured state, and no control was hidden under the transport or the inspector. Controls out of view are reachable by scrolling their own panel (the dock: 96 to 161 controls).
* **Actions are mostly words.** 471 distinct Studio controls were found; 75 carry a glyph, 101 a tooltip, none declares a shortcut (`aria-keyshortcuts`), and 27 are smaller than 24 px. 333 have their own Docs entry; the other 138, mostly in states that `verify-docs-coverage` does not open (the dock, the detail editor, a selected Clip's inspector, the stem monitor), fall back to their area or destination.
* **One shortcut conflict is real today**: Docs mode's Ctrl+D (window, capture phase, stops propagation) pre-empts the Ctrl+D *duplicate* that the Sample Lab sequence editor and the Keyboard capture editor promise in their tooltips. LYNXtone musical mode takes every key its mapping binds (window, capture phase); the built-in LYNX v4 mapping binds 24 letter keys and leaves the thumb switches (Space, Delete, Backspace, Tab, Enter, Home, End, the arrows) unassigned, so Studio's own keys keep working unless a player binds a thumb, for example to sustain.

## 2. Method and limits

* **Parent sizes and chrome.** Parents are 1366×768, 1920×1080, 2048×1152 and 3440×1440 screens. The browser window is maximized with a Chromium tab strip and toolbar and no bookmarks bar or OS panel, modelled as 87 CSS px of chrome (`MIA_CHROME`), so the measured inner viewports are 1366×681, 1920×993, 2048×1065 and 3440×1353 at device pixel ratio 1. A bookmarks bar (about 30 px), an OS panel or display scaling make the inner height smaller; rerun with `MIA_CHROME` and `MIA_SIZES` to match a real desktop. Headless Chromium has no real chrome, so the inner size is set directly.
* **Songs.** *Empty*: a new v2 project (one 4-beat Draft section, no Tracks). *Song*: an original synthetic v2 project at 112 BPM with seven Sections over 100 beats, ten Tracks on one native sine Graph Instrument, ten Patterns placed 3 times each, rendered once (`render` passed). Both are created through Core operations by the script.
* **States.** Arrangement; with a Clip selected; with the detail editor open; the dock with Keyboard, Microphone and Beat Maker; Editor (with and without a selected Clip); Keyboard; Mixer, and Mixer with the stem set inspected and loading; Review. Each state is opened from a fresh route in a fresh browser context per size, so panel sizes are the defaults.
* **What is measured.** Region boxes; *musical share*: the visible area of the arrangement, piano roll, LYNXtone diagram and axis, Beat Maker circle and waveforms as a share of the window; lane rows fully visible (Sections, Tempo, Meter and Track rows); page and workspace scroll; visible controls that are clipped by a non-scrolling ancestor, out of view inside a scrolling one, or under the transport or inspector; text rows above a tool's musical surface; every visible control's region, data action, accessible name, glyph, visible label, tooltip, declared shortcut, Docs entry and size.
* **Read from the source, not exercised.** Shortcut scopes and conflicts (section 6), routes (section 7), glyph and token counts (section 8). The Ctrl+D conflict follows from the event order (window capture listeners run before element listeners); it was not pressed in a browser.
* **Not done.** No real browser chrome, no Brave, no display scaling, no light theme measurement, no physical LYNX v4, no listening and no owner visual judgement. The owner's screenshots of 16 December were not available to this run; the four reported defects were reproduced from their description.

## 3. Viewport measurements

Inner viewport after chrome; heights in CSS px. *Rows* is the number of lines the Studio switcher row occupies; *Lanes* counts lane rows fully visible of all lane rows.

| Parent → inner | Header | Switcher (rows) | Arrangement toolbar | Inspector width | Transport |
|---|---|---|---|---|---|
| 1366×768 → 1366×681 | 40 | 71 (4) | 72 (2 rows) | 298 | 52 |
| 1920×1080 → 1920×993 | 40 | 44 (1) | 39 | 298 | 52 |
| 2048×1152 → 2048×1065 | 40 | 44 (1) | 39 | 298 | 52 |
| 3440×1440 → 3440×1353 | 40 | 44 (1) | 39 | 298 | 52 |

Song, Arrangement surface:

| Inner | Arrangement only | + Clip and detail editor (260 px) | + dock Keyboard (dock 299–340 px) | + dock Microphone | + dock Beat Maker |
|---|---|---|---|---|---|
| 1366×681 | 419 px · 48.1 % · 10/15 rows | 159 px · 18.2 % · 5/15 | 120 px · 16.3 % · 4/16 | 13.8 % · 4/16 | 18.9 % · 4/16 |
| 1920×993 | 791 px · 67.3 % · 15/15 | 531 px · 45.2 % · 12/15 | 451 px · 44.0 % · 10/16 | 38.4 % · 10/16 | 40.9 % · 10/16 |
| 2048×1065 | 863 px · 69.2 % · 15/15 | 603 px · 48.4 % · 13/15 | 523 px · 46.8 % · 12/16 | 42.0 % · 12/16 | 44.2 % · 12/16 |
| 3440×1353 | 1151 px · 77.7 % · 15/15 | 891 px · 60.2 % · 15/15 | 811 px · 57.0 % · 16/16 | 54.8 % · 16/16 | 55.8 % · 16/16 |

The dock adds a 16th row, the hatched Draft lane. The empty project shows the same frame with 5 rows (the Add row included).

Other Studio views, song:

| Inner | Keyboard view: diagram height · share | Editor with a Clip: piano share | Mixer, Review |
|---|---|---|---|
| 1366×681 | 229 px · 33.5 % | 19.6 % | no musical surface; Mixer strips wrap in rows of five, 34 controls below the fold |
| 1920×993 | 288 px · 22.6 % | 14.4 % | 2 controls below the fold |
| 2048×1065 | 288 px · 19.8 % | 13.6 % | none below the fold |
| 3440×1353 | 288 px · 9.3 % | 11.7 % | none below the fold |

In every state at every size the document and `#view` scroll by 0 px, no control overlaps the transport or the inspector, and no control is clipped by a non-scrolling ancestor once closed `<details>` are excluded. Out-of-view controls are all inside a scrolling panel.

## 4. Reported defects, reproduced

| Defect | Reproduction | Measurement | Owner piece |
|---|---|---|---|
| **Clipped lower LYNX rows** | Arrangement → Keyboard in the dock, any size, empty or song | 0 of 64 keys visible at all four sizes. Dock body 259 px (1366) or 300 px; the diagram starts 299 to 390 px below the body's top, after the dock bar, the play-along row, its status, the controls and the 139 px Tonal Axis; inner scroll needed 445 to 552 px. In the full Keyboard view all 64 keys are visible, but the diagram never grows past 288 px | P8, P5 |
| **Stacked notices** | Same, on an empty project | 3 text rows, 67 px (86 px at 1366): *Ready to load*, *The project has no render yet. Render the project to hear the song while you play, practise against the click, or use Capture…*, *Musical keys are off…*, plus a *Render the project* button, all above the keys. Song: 2 rows, 37 px. The arrangement toolbar adds *No current render to follow* or *Click the ruler to cue the current render* (truncated at 1366) | P4, P8, P10 |
| **Duplicated tool selectors** | Open any dock tool | Keyboard, Microphone and Beat Maker each shown twice, in the Arrangement action row and in the dock bar, at every size | P1, P6 |
| **Small left-aligned rings with stretched controls** | Arrangement → Beat Maker | Circle 220 px at every size, 10 px from the dock's left edge; 21 % (1366), 14 %, 13 % and 7 % (3440) of the dock's width; the widest Ring row is 812, 1366, 1494 and 2886 px; three controls stretch beyond 60 % of the dock's width | P9 |

Further layout facts found on the way: the inspector keeps the selected Clip's forms (Move Clip, Duplicate Clip) in Mixer and Review; the Mixer repeats an *Apply mix* button on each of the ten Track strips; the Editor view and the Arrangement's detail editor show 68 of the same controls (Pattern forms, piano roll tools, Instruments), so one musical task has two homes.

## 5. Gap matrix

What each Studio capability does today, where the program places it, what is missing for that, and which existing checks must keep passing. Piece numbers are those of #142. The control-level mapping is in the [inventory](studio-p0-inventory.md).

| Capability (today) | Future location | Gap to close | Parity checks |
|---|---|---|---|
| Studio views Arrangement, Editor, Keyboard, Mixer, Review (`#studio?view=`) | Arrangement-centred Studio; secondary tabs retired after parity (P13) | Every action below must have its Arrangement home first; deep links to the retired views need redirects that keep the project | verify-ui-consistency, all checks below |
| Tool launch: Keyboard, Microphone, Beat Maker in the action row and the dock bar; **+** and Add row | One chooser at the selected lane or position (P1, P6) | Two selectors for one state; no route or selection binding for the open tool | verify-creative-dock, verify-arrangement-create, verify-beat-maker |
| Panels: Resources, Detail editor, dock, inspector, each resizable or collapsible | One panel frame with shared size rules (P5) | Fixed 340 px dock default and 120 px arrangement minimum; inspector opens at 298 px at every size; no size rule relative to the window; preferences stored per panel | audit-studio-workspace, verify-ui-consistency |
| Arrangement toolbar: Fit, zoom, start/end, follow, playhead status, Time, Analysis overlay, Undo/Redo, Snap, Performance, append Section, Production | Consolidated control row and track headers (P6) | Two rows at 1366; status text truncated; mix of icon-only and labelled buttons | verify-playhead, verify-arrangement-create, verify-understanding |
| Track headers: family stripe, glyph, name, source | Track headers with mixing (P6, P11) | No gain, pan, mute or solo in the header; Mixer strips are a separate view | verify-production, verify-performance |
| Clip select, move, copy, edges, delete; keyboard focus between Clips | Unchanged in lanes (P6) | None found; Clip selection persists into Mixer and Review inspector | verify-playhead, verify-composition* |
| Pattern editing: detail editor (Arrangement) and Editor view (Pattern library, piano roll, event list, Instruments, vocal authoring) | Edit clips in place (P7) | 68 controls duplicated across two homes; 54 detail-editor controls, none with a glyph, 1 with a tooltip; Editor shows nothing musical without a selection | verify-composition*, verify-workflow |
| LYNXtone Keyboard: musical keys, registers, root and scale, Instrument, capture, capture editor, Realizations, Add | LYNXtone and Tonal Axis fitted together in the tool panel (P8) | Keys below the dock's fold at every size; fixed 229–288 px diagram that does not grow in the full view; Keyboard inspector (calibration, keymap import, legend) only in the full view | verify-keyboard, verify-tonal-axis-surfaces, verify-keyboard-variations, verify-live-instrument |
| Play along, Record, Loop, Count-in, Click, Offset (Keyboard and Microphone) | Shared play-along row of the tool panel (P8, P10) | Status and render prompt stack above the instrument | verify-overdub, verify-voice-overdub |
| Beat Maker: Rings, strokes, presets, With the song, Add or Update | Centred Beat Maker with visual sound identity (P9) | 220 px circle, left-aligned; sound chosen by name in a select | verify-beat-maker, verify-beat-maker-arrangement |
| Microphone take: record, listen, edit in Sample Lab, keep and add | Voice centred on waveform and takes (P10) | Take card is text-first; Sample Lab is a separate destination | verify-creative-dock, verify-voice-overdub, verify-microphone-take |
| Mixer: stem monitor, Production or Track mix, effects, Apply mix | Track mixing in headers; full Mixer as a panel (P11) | One *Apply mix* per Track strip; strips wrap at 1366 | verify-production, verify-performance, verify-workflow |
| Review: renders, jobs, A/B, charts, Understanding, takes | Review panel in Studio (P12) | Separate view; Render is also in the header | verify-production, verify-understanding, verify-extended, verify-job-events |
| Docs mode: 182 entries, 172 selector targets, 10 areas | Shortcut-aware tooltips linked to Docs (P4) | 138 of 471 controls only by area or destination, mostly in the dock, detail editor and inspector; tooltips on 101; shortcuts named in 28 tooltips across the whole UI (Sample Lab, capture editor, Undo/Redo, Docs) | verify-docs-mode, verify-docs-coverage, verify-docs-catalog |
| Shortcut sheet `?` | One action registry for keys, tooltips and Docs (P4) | The sheet omits the dock, **+**, Beat Maker, capture editor, Sample Lab and playhead keys | verify-docs-mode |
| Glyphs (`ui.js`, 84 paths) | Unified SVG icons and musical glyphs (P3) | See section 8 | label-parity, verify-ui-consistency |
| Tokens (`tokens.css`, 115 custom properties) | Subtle workspace colours and spacing (P2) | See section 8 | `test_design_tokens.py` |

\* `verify-composition.cjs` needs an external Chromium on a DevTools port and the legacy MIA-FIXTURE score; it could not run here (section 9).

## 6. Keyboard shortcuts and conflicts

Read from the source on `6acaea7`.

| Key | Owners today (scope) | Conflict |
|---|---|---|
| Space | transport play/pause (document, not on buttons); capture editor play (its timeline); Sample Lab play (its editor); Beat Maker stroke (focused step); in musical mode any key the mapping binds | Built-in LYNX v4 mapping leaves Space (thumb Lt23) unassigned; binding it would take Space from the transport |
| ← → ↑ ↓ | Clip focus (Arrangement); note nudge (piano roll); playhead marker; **+** position; Beat Maker steps; capture editor; Sample Lab lanes; LYNX thumbs Rt11, Rt12, Rt21, Rt22 send them (unassigned by default) | Scope is by focus; a bound thumb would take them |
| Home, End | Clip focus; playhead marker; **+**; Beat Maker; capture editor; LYNX thumbs Lt12, Lt22 (unassigned by default) | as above |
| Delete, Backspace | remove Clip or Event (app); capture editor; Beat Maker rest; Sample Lab; LYNX thumbs Lt11, Lt33 (unassigned by default) | as above; inside the dock the app deliberately ignores Delete |
| Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y | composition undo/redo (app, outside the dock); capture editor (its timeline); Sample Lab | Same keys, three histories; correct only because focus decides |
| **Ctrl+D** | Docs mode toggle (window, capture phase, stops propagation); Sample Lab *Duplicate* and capture editor *Copy* (their tooltips say Ctrl+D) | **Conflict: Docs mode wins, the duplicate actions are unreachable by keyboard** |
| Ctrl+A | capture editor select all | browser select-all elsewhere |
| Enter, Tab | activate, focus; LYNX thumbs Rt14 (Enter), Rt24 (Tab), unassigned by default | A thumb bound in musical mode would take focus movement |
| Esc | cancel drag, close sheets and menus, clear selection, leave musical mode, leave Docs mode | Several layers; the order is not written down |
| Letters and punctuation | Sample Lab editor S, L, C, P, A, R, +, −, 0; LYNXtone musical mode the 24 mapped key codes (A B C E G I J K O U X Z left, D F H L M N P R S T V W right) | Single-letter Studio shortcuts would collide with musical mode once the Keyboard sits beside the arrangement; one registry must decide by focus or mode |
| ? | shortcut sheet | — |

No control declares `aria-keyshortcuts`.

## 7. Deep links and states

Routes: `#projects`, `#studio?view=Arrangement|Editor|Keyboard|Mixer|Review&project=`, `#library?kind=&layout=&view=Atlas|Matrix`, `#lab?view=Construct|Sample|Experiments&asset=`, `#academy`, `#masters`; the retired `#home` and unknown names resolve to Projects. Not in any route: the open dock tool, its insertion point and target Track, the selected Clip or Section, whether the detail editor is open, the stem monitor's loaded render, Docs mode. Browser-local preferences: theme, recent projects, monitor volume, snap, panel sizes (`resources-width`, `inspector-width`, `editor-height`, `creative-dock-height`), the dock's open tool, Keyboard settings and calibration, play-along offset. Docs mode is page-local.

## 8. Glyphs and tokens

**Glyphs** (`ui.js`): 84 paths on one 24-unit grid. The object literal defines `export` twice (line 20: arrow into the tray, the same path as `import`; line 64 wins with the arrow out), so the source carries a dead definition that contradicts the visual-language table. `sung` and `phrase` are the same path. `icon()` silently draws `clip` for an unknown name and no test checks names. 75 of 471 Studio controls carry a glyph; the detail editor has none on 54 controls and the inspector 2 of 37.

**Tokens** (`tokens.css`): 115 custom properties (13 `--ref-*`). Spacing tokens exist for 4, 8, 12, 16, 24 and 32 px, but `style.css` has 448 padding, margin or gap declarations with pixel literals against 61 using `--space-*`; 6 px appears 139 times and 10 px 44 times, both off the documented 4-8-12-16 scale. 16 font sizes and 14 radii are literals (9, 10 and 30 px fonts are outside the type scale). `--space-6` and `--space-8` are defined and unused. Panels share `--surface-panel`; the resource pane, detail editor, dock and inspector are separated by borders only.

## 9. Baseline checks on unchanged main

Run on this branch, whose only interface-relevant change is the new audit script, against the running Mia at 1280×900 dark (each check's default) in the same workspace:

| Check | Result | Cause |
|---|---|---|
| verify-project-entry | passed (48) | |
| verify-docs-mode | passed (82) | |
| verify-docs-coverage | Studio views 100 %, Projects 94 % (3 undocumented) | Projects below 100 % on a workspace with many projects |
| verify-creative-dock | passed (48) | |
| verify-arrangement-create | passed (40) | |
| verify-beat-maker | failed once at check 8 (*element is not attached*), passed (49) when run again | timing-sensitive |
| verify-beat-maker-arrangement | passed (51) | |
| verify-tonal-axis-surfaces | passed (42) | |
| verify-live-instrument | passed (43) | |
| verify-page-audio | passed | |
| verify-ui-consistency | failed | waits for the Sample Lab header's take-recorder button; also failing on main in the earlier #130 run |
| verify-keyboard | 135 passed, then failed: *renders on its Instrument* | render ended in `review` (below) |
| verify-keyboard-variations | 31 passed, then failed: *renders with the chosen Instrument* | same |
| verify-playhead, verify-overdub, verify-voice-overdub, verify-workflow, verify-job-events | failed at their first render | same |

The render failures share one cause, found while recording this baseline and **not** a Studio layout matter: the bus stage request key (`tools/studio.py`, `recorder.request('bus', parameters, members)`) has no length when a bus has no inputs, so an empty bus rendered for one project is reused for another project of a different length. In this workspace the audit song's empty 61.6 s `bus-classical.wav` (hard-linked from the output pool) was reused by the checks' 28 s projects; analysis then reports the file as not aligned, `passed` is false and the job ends in `review` instead of `passed`. Evidence: the `PH-1280-DARK` job `mia-13d9d9a9ed324575`, whose `bus-classical.wav` holds 2 955 429 frames against 1 344 000 expected. In a workspace where no earlier project had the same empty bus at another length these checks passed in earlier goals. It is reported as its own candidate goal (section 10).

Not run here: `verify-production`, `verify-performance`, `verify-understanding` and `verify-extended` need a workspace holding only MI-SYNTH; `verify-live-graph-cache.mjs` and `verify-live-graph-dsp.mjs` need a host WASM build and a reference directory; `verify-composition.cjs` needs an external Chromium DevTools session and the MIA-FIXTURE score. Pure module checks passed: `label-parity`, `verify-academy-*` (.mjs), `verify-audio-edit`, `verify-beat-maker-model`, `verify-docs-catalog` (182 entries, 172 targets, 10 areas), `verify-docs-placement`, `verify-keyboard-model` 101, `verify-keyboard-take` 44, `verify-lab-lanes`, `verify-lab-monitor`, `verify-melody-transcriber` 24, `verify-overdub-model` 41, `verify-tonal-axis` 49.

## 10. Candidate goals outside P0

Reported, not changed here:

* The Ctrl+D conflict (section 6) is a defect in shipped behaviour; it belongs to P4 or its own goal.
* The duplicate `export` glyph key in `ui.js` (section 8) is a small self-expression fix for P3.
* **Render defect**: an empty bus is reused across projects of different lengths (section 9). It marks correct renders as `review` and serves a stem of the wrong length; it needs its own goal with a test.
* `verify-composition.cjs` cannot run in the container without an external DevTools browser and the legacy fixture; P13's parity gate needs a runnable replacement.

## 11. Rerunning

```
mia start      # a disposable workspace
cd .studio/tests/browser
MIA_UI_URL=http://127.0.0.1:8791/ MIA_AUDIT_OUT=/tmp/studio-audit node audit-studio-workspace.cjs
```

`MIA_SIZES=1366x768,1920x1080` and `MIA_CHROME=120` change the parents and chrome, `MIA_THEME=light` the theme, `MIA_SCREENSHOTS=0` skips screenshots. The JSON report holds every region box, control and defect measurement for before/after comparison by later pieces.
