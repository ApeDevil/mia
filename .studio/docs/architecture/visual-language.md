# Visual language

Mia uses a single visual language across Studio, Library, Lab, Review and Masters. **Colour tells you what something is. Outline, icon and wording tell you what is happening.** The interface stays usable without colour: every family also has a glyph and a name, and every state also has a line style, icon or word.

## Tokens and themes

[`mia-ui/tokens.css`](../../mia-ui/tokens.css) is the only file that holds colour values. It has three layers:

- `--ref-*` contains raw values. Components never use these.
- The semantic tokens (`--surface-*`, `--text-*`, `--border-*`, `--{family}-*`, `--state-*`, `--docs-*`, `--select`, `--focus`, `--tag-*`) are redefined by each theme. `--docs-mark`, `--docs-fill` and `--docs-ink` belong to Docs mode only and are never used for an entity or a state.
- Component rules in `style.css` use only semantic tokens.

Dark is the default and light is the alternative. The theme toggle sits in the context bar. The chosen appearance is a personal preference stored in this browser and is applied before first paint by `theme.js`. Canvas drawings read their tokens at draw time and redraw when the theme changes. [`docs/design/tokens.json`](../design/tokens.json) is a DTCG 2025.10 mirror for design tools; the stylesheet is authoritative.

`tests/test_design_tokens.py` checks the following:

- No colour literal appears outside `tokens.css`.
- Both themes share one vocabulary.
- WCAG contrast holds for text, block labels, marks, state words, selection, focus and Track colours.
- Entity marks stay distinguishable (OKLab ΔE ≥ 8) under deutan, protan and tritan simulation.
- The JSON mirror matches the stylesheet.

The colour-vision simulation is a qualification tool and not an interface feature.

## Workspace areas

A subtle tone says where you are; it never says what something is or what is happening ([#145](https://github.com/ApeDevil/mia/issues/145)). The tone sits behind everything else: entity families, Track colours, selection, focus and state cues keep their own colours and their non-colour cues on every area. An area is also always named by a heading, a title, a pressed view tab or a landmark label, so the tone is never the only cue.

| Area | Where | Dark base | Light base |
| --- | --- | --- | --- |
| `nav` | application header | `#111315` | `#f3f3f0` |
| `arrangement` | Studio Arrangement (bar, toolbar, lanes) | `#181e26` | `#eef2f7` |
| `notes` | the detail editor | `#1c1b29` | `#f2f1f9` |
| `lynxtone` | the Keyboard tool and its profile in the inspector | `#142322` | `#edf6f4` |
| `voice` | the Microphone tool | `#261b20` | `#f9f1f4` |
| `beats` | the Beat Maker tool | `#221c2b` | `#f7eff8` |
| `mixer` | the Mixer panel | `#20231b` | `#f2f4ec` |
| `resources` | resource panel and inspector | `#1c1e21` | `#f2f3f4` |
| `monitor` | transport | `#101214` | `#efefeb` |
| `review` | Review in the inspector, a muted warm tone of its own | `#28201b` | `#f7ecdf` |

An element joins an area with `data-area`: the header, inspector and transport in `index.html`, the Studio workspace by its view (`VIEW_AREAS` in `studio-model.js`), the creative dock by its tool (`TOOL_AREAS`), the resource panel and the detail editor by their markup. Elsewhere the shell stays neutral. Within an area, `tokens.css` derives four levels from the base and points the shell surface tokens at them, so components keep using `--surface-*`:

- **Base** (`--area-base`): the area itself, its lanes and bars (`--surface-lane`).
- **Grouped** (`--area-group`): cards, track headers and grouped toolbars (`--surface-panel`, `--surface-header`).
- **Raised** (`--area-raised`) and **hover** (`--area-hover`): controls and their hover (`--surface-raised`, `--surface-hover`).
- **Pressed** (`--area-press`): a pressed control (`--surface-canvas`).

In the dark theme the levels lift towards white; in the light theme cards lift towards white and controls step towards black, as the neutral light surfaces do. `tests/test_design_tokens.py` checks every area and level in both themes: text, quiet text, state words, focus, selection, Docs marks, entity marks and Track colours keep their contrast; disabled text stays readable yet quieter than quiet text; tones stay tints (OKLab chroma below 0.035); areas shown side by side differ; Review differs from every other area. `tests/browser/verify-workspace-areas.cjs` checks the running Studio: each area's tone, name and text contrast against what is actually behind it, the focus ring, the selected Clip's outline and disabled controls.

## Entity families

| Family | Material | Glyph |
| --- | --- | --- |
| Composition (blue) | Patterns, Events, instrumental Clips and Tracks | note grid, trigger grid |
| Sound (teal) | Sound Objects, Instruments, synthesis graphs | waves, keyboard, graph |
| Voice (amber) | lyrics, spoken and sung phrases, Voices, ensembles | note, speech bubble |
| Recorded audio (rose) | recordings, samples, slices, Audio Clips | waveform, recording |
| Intent (violet) | Proposals, alternatives, Decisions | branch, seal |
| Structure (neutral sand) | song sections | — |

Each family defines `mark` (for the stripe, glyph and outline), `fill` (for the block), `fill-hi` (for a selected block) and `ink` (for text on the fill). A component chooses its family with the class `.f-composition`, `.f-sound`, `.f-voice`, `.f-audio` or `.f-intent`. In JavaScript, `familyClass(kind)` from `ui.js` maps entity kinds to these classes. Shell surfaces and controls are neutral. Mint is reserved for the logo, which is drawn inline with the theme tokens `--brand`, `--brand-mid` and `--brand-end` (light ink in the dark theme, dark ink in the light theme, no backing tile), and primary actions use neutral high contrast. Rose is never an error, and amber is never a warning.

## States

| State | Cue |
| --- | --- |
| Selected | inset ivory outline in dark, near-black in light; the fill brightens within its family |
| Keyboard focus | an outer ring with a contrasting halo, always distinct from selection; both can show together |
| Linked placement | the word `linked` on the Clip label |
| Outdated pin | a dashed border and `r1 of r3` on the label |
| Preview, not yet applied | a dashed outline (`.musical-ghost`) |
| Proposal | a violet dashed outline and `Proposal · not applied` |
| Historical | a dashed neutral chip that begins with `Historical` |
| Unverified | a neutral chip reading `Unverified (unknown)`, never a negative result |
| Warning or error | an operational condition only, shown with an icon or the word `Error` |
| Running | a pulsing dot, static when reduced motion is requested |
| Documented (Docs mode only) | a dashed outline in `--docs-mark`, solid on hover and focus, with a help cursor; the open element gets a heavier solid outline |

## Epistemic scale

Musical Intelligence shows evidence in neutral analysis ink. The category word is always shown, so you never need to remember the line styles:

- **Authored** uses a solid, stronger border.
- **Measured** uses a solid, thin border.
- **Derived** uses a left-weighted border.
- **Estimated** uses a dashed border.
- **Interpretation** uses a dotted border and italics.
- **Proposal** uses a violet dashed border.
- **Decision** uses a violet solid border.

An estimate never looks more authoritative than an authored fact. The related-material overlay uses the Derived style. In Sample Lab, machine transient candidates are short, dashed and neutral, while authored markers are solid full-height lines.

## Track presentation file

Organizational Track colours and Clip groups ([Selecting and grouping Clips](creative-workspace.md#selecting-and-grouping-clips)) live in `Projects/<project>/Presentation/presentation.json` (`mia.presentation/1`). This file sits beside Composition and travels with the project. It is read and written only through `presentation_inspect` and `presentation_edit`, whose effect is `presentation`. The file has the following properties:

- It is keyed by stable Track identity; groups name their members by stable material identity (`clip:`, `audio:` or `phrase:` and the id).
- It holds named swatches (`red` … `grey`) that each theme resolves, not raw colours.
- Optimistic concurrency uses its own revision counter.
- An unknown Track or material identity is rejected on edit. A stored identity whose Track or material no longer exists is kept and reported as `unresolved` (`unresolved_members` for groups), never retargeted.
- MP-001 and MP-002 are read-only.

Writing the file never changes the composition bytes or digest. It also never adds an undo entry or changes render inputs or the musical view, which `tests/test_presentation.py` verifies. A custom colour replaces only the Track stripe and the top stripe of its Clips. The family fill, glyph and wording stay, so identity is never lost.

Personal preferences stay in the browser. These are the theme, zoom, panel sizes and inspector visibility.

## Typography, spacing and icons

- **Type:** system UI type at 11, 12, 13, 14, 15, 18 and 22 px. Numbers in rulers, revisions, facts and meters use tabular numerals. Roles: `--type-panel-title` (13 px semibold: panel and dock titles), `--type-control` (13 px: compact bar controls), `--type-label` (12 px), `--type-caption` (11 px semibold: small capitals such as MONITOR) and `--type-figure` (11 px monospace: ruler and position figures).
- **Spacing:** 4, 8, 12 and 16 px. Compact Studio density: bars pad `--bar-pad` (4 × 8 px) with `--bar-gap` (4 px), their controls are `--control-compact` (28 px) high with `--pad-compact` (2 × 8 px), and panels pad `--panel-pad` (8 × 12 px) with `--panel-gap` (8 px).
- **Radius:** 3, 5 and 7 px.
- **Icons:** Mia's original glyphs, one registry in `glyphs.js` ([#146](https://github.com/ApeDevil/mia/issues/146)): drawn on a 24-unit grid inside the 1–23 live area, with round caps and joins. A line glyph keeps one optical stroke at every size (`--icon-stroke`, non-scaling); a glyph may add a solid part where the surface it names is solid (a struck step). Sizes come from `--icon-size` (16 px), `--icon-size-compact` (14 px, tabs, chips, small headers), `--icon-size-small` (12 px, inside badges and blocks) and `--icon-size-large` (22 px, empty states). An unknown name is an error, not a fallback. Glyphs are decorative (`aria-hidden`); the control around them carries the name. No third-party icon set is bundled: a licensed set such as Lucide would need its notice in the protected licence records first.

## Workspace layout and actions

Every destination follows one layout so primary functions are found in the same places and the musical content keeps the space ([#41](https://github.com/ApeDevil/mia/issues/41)). The shared primitives live in `ui.js`; do not build parallel ones.

- **Workspace bar** (`workspaceBar`): one row at the top of the workspace. The workspace title sits at the upper left, its view tabs follow on the same row, then context controls (search, sort, a project or layout choice) and, at the end, the workspace's own actions. It wraps only when the width runs out. The title is not repeated below it, and the project named in the application header is not repeated as a heading. Studio is the exception: its title is for assistive technology only, because the application header already names the project, and its mode tabs open the same row as its panel toggles and project choice.
- **View tabs** (`viewTabs`): a segmented group of icon-and-label buttons; the current view is pressed (`aria-pressed`) and underlined. Lab: Shape, Construct, Sample, Experiments. Studio: Arrangement, Editor, Keyboard, Mixer, Review. Library: the resource kinds in the bar, and Grid, List, Atlas, Matrix in its toolbar.
- **Toolbar**: one row directly below the bar for the current view's tools and filters (Sample Lab's source and capture actions, Library's views, search and filters). Secondary filters that do not fit share a menu (Library Filters) that names how many are active.
- **Primary actions** (`iconButton`): an icon beside a visible label. The emphasized `primary` style marks the one action the view is for. Secondary actions are neutral buttons. Destructive removal uses the delete glyph and is never the default.
- **Compact tools**: icon-only buttons are kept for established conventions where space matters (transport, zoom, undo and redo, panel toggles, Inspect on a Library card). Each has an accessible name and a tooltip.
- **Information and status**: badges and quiet text, never buttons. Status keeps its word or icon besides colour. Detailed technical information sits in the inspector or a disclosure; actionable warnings, rights, provenance and validation stay visible where they apply.
- **Inspector**: contextual properties and the forms of the chosen action; the workspace does not repeat them.
- **Responsive behaviour**: up to 1180 px the Studio modes, and up to 880 px every workspace's view tabs, keep the label of the current view and show the others as icons with their name in the tooltip and accessible name. Toolbars wrap rather than overflow; nothing is cropped or scrolls the shell sideways.

One glyph means one action everywhere:

| Action | Glyph |
| --- | --- |
| Record (capture) | `record` |
| Play, Audition, Play A/B | `play` |
| Import (bring a file in) | `import` |
| Export (take a file out) | `export` |
| Transform, Fork (derive something new) | `branch` |
| Keep, Save, Save as Sample, Save graph (lasting copy) | `keep` |
| Add to Studio, Use in Studio (place material) | `send` |
| Render, Render preview, Draw charts | `render` |
| New Project, Add (create) | `add` |
| Open Studio, Open Review, Open in Editor, Open in Sample Lab | the glyph of the destination or view it opens |
| Inspect, Details | `inspect` |
| Remove, Delete | `delete` |
| Run sweep | `sweep` |
| Musical keys (Studio Keyboard) | `keys` |
| All notes off | `silence` |
| Calibrate keys | `calibrate` |
| Fit to width | `fit` |
| Fewer, More (one step down or up) | `minus`, `add` |

Studio's places and tools have their own glyphs: Arrangement `arrangement` (lanes), the detail editor `notes` (a piano roll), LYNXtone `lynx` (the split board), Voice `microphone`, Beat Maker `beats` (concentric rings), Mixer `mixer` (faders), Review `review` (measured levels with a check), Time and Bars `timeline`, Library `library`, Academy `academy`. Musical glyphs mirror what they set: `hit`, `accent`, `hold` and `rest` draw the Beat Maker step they apply (a solid dot, a ringed dot, a dot held on, a hollow dot), `subdivision` marks a step count, `quantize` the snap and timing grids, `sustain` the pedal, `velocity` the strike strength of notes.

**Glyph with words or glyph alone.** Unfamiliar controls and every choice that sets how later input behaves (stroke, snap, timing, sustain, velocity, Time or Bars) show the glyph beside the word. Familiar actions (transport, zoom, fit, pitch scroll, undo and redo, fewer or more, collapse and close) may be compact: the glyph alone, made with `iconOnly` from `ui.js`, whose label is both the accessible name and the tooltip; Docs mode explains each one through its own entry or its toolbar's.

Static information, minor form controls and plain links carry no icon.

**Controls and states, not explanations.** A panel shows controls, values and states, never prose that explains them. What a control does, why it is disabled and what will happen lives in the Docs catalog (`docs-catalog.js`) and is read in Docs mode. A tool tab names its tool once: the dock heading stays only for assistive technology. Passing feedback after an action and short notes such as "Not in the project" carry the `ui-note` class: assistive technology reads them, and they appear on screen only while Docs mode is on. A refusal or failure the person must act on is said with `say(text, true)` (class `alert`) and stays visible.

## Keyboard

Press `?` for the shortcut sheet.

- **Arrow keys:** move focus between Clips in a Track; Up and Down move to the nearest Clip in the adjacent Track.
- **Home and End:** go to the first or last Clip.
- **Enter:** selects.
- **Escape:** cancels a drag, closes the sheet, or clears the selection.
- **Ctrl+Z:** undo. **Ctrl+Shift+Z or Ctrl+Y:** redo. Both create new validated revisions.

Pattern-editor note nudges are unchanged.
