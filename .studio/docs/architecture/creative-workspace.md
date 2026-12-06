# Mia creative workspace

## Navigation and responsibilities

| Destination | Workspace |
| --- | --- |
| Home | Continue the most recent project, open other projects, and review production activity |
| Projects | Search and sort the collection, create drafts, inspect notes and sources, and open Studio |
| Studio | Arrangement, Editor, Mixer, and Review for one active project |
| Library | Sounds, Instruments, Samples, Voices, Patterns, and synthesis Primitives |
| Lab | Sound Design and Experiments |
| Masters | Human-accepted recordings and their details |

Library → Sounds offers Grid, List, Atlas, and Matrix over the same catalog. Projects own their Patterns. The Pattern browser therefore displays an explicit project selector. Lab and Library share the selected sound. Source and provenance belong under contextual disclosure. Actual render evidence belongs in Review.

The app uses hash routes for destinations, detail modes, and active project where appropriate. Back and forward restore those routes. Returning to Studio from another destination restores its last view of the same project. The recent project list, monitor volume, arrangement snap, and panel preferences live in browser-local storage. None are saved in the score.

## Panels and design tokens

The shell divides the viewport into navigation, context and actions, the scrollable workspace, and the persistent transport. The inspector follows the current workspace and selection and is absent on Home and Masters. Studio Arrangement adds a resource pane and a bottom detail editor. Each can collapse independently. The inspector, resource pane, and bottom editor can be pointer-resized. The navigation can switch to an icon rail. At narrower widths the inspector overlays the workspace and the transport retains its own grid row.

Follow the [visual language](visual-language.md). Colour comes only from the design tokens, and every family and state also has a glyph or word. Entity families have fixed colours: Composition is blue, Sound is teal, Voice is amber, Recorded audio is rose and Intent is violet. Shell and controls are neutral, and mint is reserved for the logo. Selection is an inset outline and keyboard focus is an outer ring with a halo. Track headers show a family stripe and glyph, the Track name and its source. An optional project Track colour replaces only the stripe. Studio keeps the project title in the context bar and the arrangement controls in one compact row. Preserve the harmonic-ribbon brand asset.

Use native, labelled controls, semantic headings, visible focus, and logical tab order. Keep the project browser, resource filters, toolbar, contextual forms, and transport consistent. Place warnings in the relevant context and use the shared notice area for operation errors. Visual charts represent actual notes or measured audio data.

## Editing and playback

The arrangement is a view of authoritative v1 or v2 data. Select a Clip for its placement and pinned Pattern revision. Double-click it to open the corresponding detail editor. Supported v2 edits use an exact project digest, the shared Core, and composition history. A drag previews in the view and sends one move on release. Escape discards the preview. The inspector also provides exact numeric placement controls. Changing a Pattern creates a revision. Applying that revision to a Clip is a separate action. Creating a variation separates the Pattern and its Event identities. Undo and redo create new validated revisions. Track mix edits use the same transaction, including gain, pan, routing, and effects.

The piano roll shows authored pitches, durations, velocity values and a separate trigger grid. Sung material aligns authored notes with resolved syllables and pronunciation. Spoken material shows words, the assigned voice, and placement. Editable v2 vocal tracks support spoken text and sung note and syllable authoring with explicit alignment validation. Track headers and the inspector distinguish a voice profile from its role in an ensemble.

The transport uses one media element for master playback and auditions, or one Web Audio deck for synchronized stems. Both use a safe default monitor volume. Arrangement playback identifies the render revision. The Arrangement playhead follows arrangement audio (a master or the stem monitor) whose timing is verified against the open composition, from zero to the last authored beat; see [Playhead, seeking and scrubbing](#playhead-seeking-and-scrubbing). The remaining audio tail is still playable and seekable through the transport. Auditions and individual stems do not drive the arrangement playhead. Comparing compatible render candidates carries the listening position across files with the same project and source digest. Archived files are indexed by project render manifests. Retained playback validates and reads the project-owned take and requires neither the cache nor voice synthesis. Review groups compatible takes by the exact performance intent. Switching between them preserves the listening position. Selecting one for production is an explicit revisioned edit.

The Mixer plays a selected set of verified track stems on one Web Audio clock and sample origin. Mute, solo, gain, stereo balance and loop points are temporary. Persisted production gain, pan, bus and effects use a separate revision-checked Apply mix action. The monitor gain delta can also be explicitly applied to an editable track when the render source matches the current score. Ensemble routing follows its authored bus. Review shows current or earlier render evidence, validation when backed by an analysis manifest, job status, available stems, reports, and retained performances. Artistic acceptance continues to require the established human procedure.

The Render action in the context bar and in Review renders the current selection in a job. When a render of exactly this revision, Performance and Production already exists, the action reads **Render again**, because a new render produces the same result. When a job of the open project finishes, Studio says how it ended and refreshes the render state without a reload (0.14). The stem monitor offers the header's current render first, never an outdated one by default.

Productions (0.10) add a Production selector beside the Performance selector. When a named Production is selected, the Mixer edits it: channels, groups, aux returns, master, inserts and sends. Each change is a revision-checked Core transaction, and insert curves are measured from the processor. With Legacy selected, the Mixer keeps the Track mix controls. Review names each render's Production and offers a temporary A/B between any two renders on one clock, with loudness matching that never boosts. See [Production architecture](production.md).

## Extension points

Keep Core operations usable through the CLI. Keep project files, Pattern revisions, render evidence and chosen performances authoritative in their existing owners. Preserve loopback-only delivery and require the workspace session token and origin for operations. Home and the default resource browser must remain free of eager synthesis. Atlas, Matrix and explicitly requested measurements may compute missing profiles.

Interaction references informed the structure and behaviour of the workspace. The Mia layout, original icons and colors are maintained here. [Ableton arrangement](https://www.ableton.com/en/manual/arrangement-view/) · [Bitwig inspector](https://www.bitwig.com/userguide/latest/meet_inspector_panel/) · [FL Studio piano roll](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/pianoroll.htm) · [Synthesizer V note and lyric editing](https://sv2.docs.dreamtonics.com/en/pianoroll) · [Suno clip editing](https://help.suno.com/en/articles/13670977)

## Interactive editing

The Arrangement and piano roll share the pointer gesture lifecycle in the musical editing module. Movement is a transient screen-space preview. Releasing a valid gesture sends one operation with the exact source digest. Escape and pointer cancellation discard the preview. The interaction layer converts position to authored quarter-note beats, and the Core owns the validation and journal.

Double-click an empty piano or trigger lane to add an Event. Drag a note to change onset and pitch, or drag its right edge to change duration. Shift-drag copies an Event or Clip. Alt bypasses snap temporarily. With a focused piano event, Left and Right nudge onset, Up and Down nudge pitch, Shift+Left/Right adjust duration, and Shift+Up/Down adjust velocity. Use the existing numerical forms for precise fields. Trigger lanes show trigger keys and do not transpose by moving vertically.

Drag a Pattern from the Arrangement resource panel to an instrumental lane. Drag a Clip body to move it, or use its edge handles to change boundaries. The Core rejects invalid source windows and cuts through held notes. The inspector can explicitly apply one existing Pattern revision to a chosen set of placements. Other placements keep their pins. Multi-event selection remains open.

## Editing vocal material

Create a v2 score for vocal work in Projects, then use **Studio → Editor → Vocal authoring**. Load Voice Library choices on demand. A performer is the named track and is distinct from its Voice Library identity and any ensemble range. The editor can add or duplicate phrases, assign a compatible voice to a track, create shared lyrics, and form an ensemble from independent tracks. Spoken phrases use words, placement, a duration window and speech rate. Sung phrases use the same graphical note surface as instrumental Patterns but remain owned by the vocal track. Syllables and optional IPA remain authored within their lyric or phrase owner. Alignment errors leave the score as it was.

The CLI operation arguments appear in the composition contract. An audition reports measured duration separately from the phrase window. Render and retain deliberately produces an independent performance in History. It does not choose that performance for production. Review lists compatible takes and allows explicit selection. If changing voice, words, pronunciation or notes invalidates a chosen take, the operation clears its selection and keeps the original files. Moving a phrase alone preserves an otherwise compatible take. Shared lyrics can be chosen during sung phrase creation. Speech uses inline text. Advanced pitch curves, breathiness and engine-specific phoneme editing remain outside the authoring interface.

## Synchronized stem monitoring

Mixer separates saved production controls from the Stem monitor. Inspect a finished render and choose the stems to load. The Core operation `stem_monitor_manifest` takes `project_id` and an optional `run`. It returns one manifest’s track identities, frame count, sample rate, channel count, origin, checksums and owner-scoped WAV references. The browser verifies the actual bytes and decoded format before scheduling audio. Bus and master stems are excluded from the input sum to avoid duplicate audio. Older manifests can use the existing post-track stem declaration and WAV alignment. The arrangement playhead places a monitored render only when its timing is verified (see [Playhead, seeking and scrubbing](#playhead-seeking-and-scrubbing)).

Decoding is sequential and starts only after inspection and selection. Decoded PCM is capped at 256 MiB, computed as frames × channels × four bytes for each selected track. A single input WAV, decoder scratch data and audio graph allocations are additional to that cap. If the selection exceeds the budget, deselect stems or play the master from Review. Changing projects or using another playback source releases the stem graph and aborts pending transfers.

One Web Audio context schedules all buffers for the same start time and sample offset. Pause and seek stop the current source nodes and reschedule aligned replacements. A loop uses identical validated boundaries for each source. Processing is decoded stem → monitor balance → monitor gain/mute/solo → shared gain and master meter → output. Input stems already contain track effects, pan and expression. A conservative headroom bound uses decoded peaks and maximum monitor trim. Meters come from the live signal after each monitor control and at the master output. Mute takes precedence over solo, and multiple soloed tracks play together.

Monitor changes stay in memory. An explicit gain-delta action on a current render can commit an authored gain change through the existing production transaction. That operation does not copy monitor balance or reproduce mastering. Rerender to hear the saved mix. The monitor loads one render at a time. Streaming, richer piano-roll zoom and broader accessibility qualification remain future work. Browser scheduling and decoding follow the [Web Audio API](https://www.w3.org/TR/webaudio-1.0/).

## Playhead, seeking and scrubbing

The transport is the only clock: its media element for a master, or the stem deck. The Arrangement playhead is a line through the lanes and a draggable marker in the sticky ruler. It shows the paused position as well as playback, and converts the transport's audible seconds to beats through the open composition's Tempo Map on every frame. Only the line and the marker move; the arrangement is not redrawn.

The playhead is placed only when the audible render's timing is verified. Arrangement audio names the composition digest it was rendered from. The Core operation `playback_timing` (`project_id`, `source`) resolves that digest to the current manifest or to its retained, checksum-verified History snapshot, and compares tempo, meter and the Tempo and Meter Map. The results are `exact` (current render), `compatible` (outdated audio with the same timing, drawn in the warning state and labelled with its revision), `differs` and `unverified` (the playhead is withheld, the ruler does not seek, and a status and notice explain why). A status badge in the arrangement toolbar always says which case applies. A compatible outdated render never claims to be the latest revision.

Clicking the ruler seeks; with nothing loaded it cues the current render, or else the newest retained render, paused at that position (`newest_render` in the `project` result). Dragging the marker or the ruler scrubs: the transport pauses, grains of the same decoded audio play at the drag's speed in either direction, and release seeks the transport once to the release point. Speed and pitch vary together (varispeed); pitch is not preserved. The rate is the gap between the audible and the pointer positions divided by a 60 ms time constant, so it follows drag speed in audio seconds per second whatever the zoom or Tempo Map. It is bounded to 4× either way, and slower than 0.04× is silent, so a stationary pointer is silent. Grains last 30 ms, cross-fade over 6 ms of identical material and are scheduled 50 ms ahead, with at most 24 scheduled at once. A drag that starts during playback resumes playback from the release point; a plain click during playback keeps playing from the new position. A cancelled pointer, Escape, leaving the page or a route change stops the sound and returns to where the gesture began, and loading another source ends the gesture. Arrow keys on the focused marker step a beat (a bar with Shift).

A master is decoded once for scrubbing, on the first drag, within the stem monitor's 256 MiB decoded-PCM budget, and released when the source changes. The stem monitor scrubs its already verified stems through their temporary monitor strips, so mute, solo, trim, balance and monitor volume apply. Scrubbing makes no server request and starts no render. The transport's seek bar scrubs the same way for any loaded source, including audio whose timing differs from the arrangement. Scrubbing ignores the stem monitor's loop.

Follow Playhead (on by default, a local preference) page-turns the arrangement when the playhead leaves the visible timeline during playback or scrubbing. Wheel, touch, scrollbar or keyboard scrolling suspends following until the next Play, seek or scrub. Turned off, the viewport is never moved.

## Graph Sound Objects in Studio

Use **Sample instruments** in Studio Editor to create a sampler from the selected graph Sound Object and to assign it to a compatible v2 track. The track inspector opens the relevant instrument context. Its source disclosure shows the graph revision, sample checksum and track usage. Use an explicit shared replacement or make a separate Instrument for one track. Library and Lab retain the active project, and the original graph and project history stay accessible. See the [Sampler Instrument workflow](sound-graphs.md#sample-instrument-handoff).

## Recorded material in Lab and Studio

Lab includes Sample for project-owned audio. Library → Recorded audio and Audio Clip inspection open that same workspace. Source frame controls and drag selection edit the current view, while a named recipe saves a new Sample. Studio Audio Clips commit through the same revision checks as musical gestures. Audio Tracks are ordinary production lanes for mixing and monitoring. [Recorded audio architecture](recorded-audio.md)
