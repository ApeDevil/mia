// SPDX-License-Identifier: GPL-3.0-or-later
export const DOCS = Object.freeze({
  'docs-mode': {title: 'Docs mode', text: [
    'While Docs mode is on, every marked element explains itself instead of acting: click it, or focus it and press Enter, to read about it here. Nothing is played, edited or saved.',
    'Use it now performs a marked button’s normal action once. Esc closes this sheet; Esc again, the Docs button or Ctrl+D (⌘D on a Mac) leaves Docs mode.'],
    see: ['header.nav', 'transport']},

  'destination.projects': {title: 'Projects', text: [
    'The starting workspace: every project in the creative workspace, with its title, kind and revision. Open one to make it the active project for Studio, Lab and Masters.',
    'The creative workspace lives outside the application; its location is shown under the projects.',
    'Give a project a title and start composing.'], see: ['header.new-project', 'project.select']},
  'destination.studio': {title: 'Studio', text: [
    'The workspace of the active project. Its Timeline arranges the song: Sections along the ruler, Tracks down the side and the Clips placed on them. The Clip Editor, the creative tools and the Mixer open under the Timeline; Review and the selection open beside it.',
    'Every edit is applied to the exact current revision and validated; undo and redo create new validated revisions.'],
    see: ['studio.arrangement', 'studio.inspector', 'performance.select', 'production.select']},
  'destination.library': {title: 'Library', text: [
    'Reusable resources: Sound Objects, Primitives and voices, shown as a grid, an Atlas of measured features or a Matrix of morphology against frequency bands.'],
    see: ['library.matrix', 'project.select']},
  'destination.lab': {title: 'Lab', text: [
    'Where material is made: Experiments render sound variations, Sound Lab builds parametric graphs and Sample Lab records, imports and edits audio in page-local lanes.',
    'Sound Lab edits the synthesis parameters of a sound you choose with Browse sounds.'],
    see: ['lab.lanes', 'soundlab.canvas']},
  'destination.academy': {title: 'Academy', text: [
    'Learn music by ear on your keyboard, and learn sound by moving it and watching it change. Lessons need no project and never touch one; progress stays in this browser.'],
    see: ['academy.path', 'academy.method', 'academy.sound', 'academy.rhythm', 'academy.piece', 'academy.keys', 'academy.keyboard', 'academy.progress']},
  'destination.masters': {title: 'Masters', text: [
    'The managed view of audio a human explicitly accepted, bound to its exact revision and render checksum. Tests and measurements never accept a master.']},

  'header.nav': {title: 'Workspaces', text: [
    'Projects, Studio, Library, Lab, Academy and Masters. The highlighted one is open; on a narrow screen the menu button folds them into a list.']},
  'header.brand': {title: 'Mia', text: ['The Mia mark returns to Projects.']},
  'header.context': {title: 'Context', text: ['Names what the current workspace is working on, such as the active project, and holds its context actions.']},
  'header.new-project': {title: 'New Project', text: [
    'Creates an empty project in the creative workspace. Only the title is required; nothing musical is invented to fill it.'],
    see: ['new-project.settings']},
  'new-project.settings': {title: 'Project settings', text: [
    'Defaults: 96 BPM in 4/4, an empty song and an ID made from the title. You can change the tempo later in Studio, under Song settings.',
    'Score and vocals (v2) is the current format; the legacy sampler setup exists for older projects.']},
  'header.local-status': {title: 'Local status', text: [
    'The dot shows that Mia is running on this machine. The code names the running source commit; an asterisk means the source has local changes. Hover for the branch, environment and workspace.']},
  'header.theme': {title: 'Appearance', text: ['Switches between the dark and light themes. The choice is kept in this browser only.']},
  'header.inspector': {title: 'Inspector toggle', text: ['Shows or hides the inspector beside the workspace. It appears only where the workspace has something to inspect.'], see: ['studio.inspector']},
  'header.docs': {title: 'Docs', text: ['Turns Docs mode on or off. Ctrl+D (⌘D on a Mac) does the same from anywhere.'], see: ['docs-mode']},
  'workspace.tabs': {title: 'Views', text: ['The views of this workspace. They show the same project or material in different ways; switching never changes it.']},
  'project.select': {title: 'Active project', text: [
    'The project this workspace reads and writes. Patterns, Recordings and Instruments belong to their project; choosing another project changes nothing in either.']},

  transport: {title: 'Transport', text: [
    'The one monitor for everything Mia plays: renders, auditions, takes and previews share it, so starting one stops the other. Space plays or pauses.'],
    see: ['transport.kind', 'transport.seek', 'transport.volume']},
  'transport.kind': {title: 'Playback kind', text: [
    'What the transport holds: a project render, an audition of material, a take or a preview. The playhead follows the Timeline only for a render bound to the current revision.']},
  'transport.playing': {title: 'Now queued', text: ['The name of the audio on the transport, or Nothing queued. In Studio with nothing loaded it offers the song, played live from its current revision; an older composition, or one whose material plays only in a render, offers its current or newest render instead.']},
  'song.transport': {title: 'Song transport', text: [
    'In the bottom bar in every tool: Play or pause the song (Space), Stop (Esc) and Return to the start (Home), with the position as bar.beat, the elapsed time and length, and the tempo and meter at the playhead.',
    'Play plays the open revision live in this browser, without rendering: every Track on its own Instrument and every recording, through the Tempo Map. An edit takes effect at once, from the moment it is saved, even while playing.',
    'Mix, effects, Performances and mastering are heard only in a render: Monitor plays the rendered song from the playhead. Tracks whose Instrument cannot play live and vocals are named in the state and are silent live.'],
    see: ['song.places', 'song.range', 'song.source', 'transport']},
  'song.places': {title: 'Insertion point', text: [
    'Where the next part belongs. Mark (M) sets it where the song is heard, while it plays or where it is paused; Enter does the same while the song plays and the focus is on no control. It lands on the Snap grid, on the nearest beat with Snap off; Shift keeps the exact position.',
    'It shows as a flag on the ruler and a dashed line down the timeline. Drag the flag, or focus it and use the arrow keys (one Snap step; Shift, a bar). Mark with its bar moves the playhead there.',
    'Keyboard, Voice and Beat Maker drafts start at the same insertion point. It stays when you switch tools and is kept in this browser for each project; it is never written to the song.'],
    see: ['song.range', 'song.transport']},
  'song.range': {title: 'Song, Selection and Loop', text: [
    'Song plays the whole song; Selection plays the selected passage and returns to its start. Loop (L) repeats what Play covers, through the Tempo Map, without drift: each repetition sounds every stroke of the passage once.',
    'Select a passage by Shift-dragging on the ruler, by dragging or arrowing its edges, or in the bars menu: type the first and last bar, take four bars from the insertion point, or the selected Clip or Section. A position before the selection plays into it.',
    'Edits while looping take effect at once. The selection and Loop are kept in this browser for each project and never change the song or a render. With Keyboard or Voice open, L switches the recording loop instead.'],
    see: ['song.places', 'song.transport']},
  'song.mix': {title: 'Live mix and Preview', text: [
    'Temporary listening on the live song, while it keeps playing: Mute, Solo and a volume trim per Track (the Mixer’s Live song rows and the Track headers), and Preview.',
    'Preview (P) hears the selected Clip alone, looped as the selection, or the selected Track alone; P again or Restore mix puts back the mix and what Play covered. Preview in a Mixer row hears that Track alone.',
    'Nothing here is saved: the song, its renders and its saved mix stay as they are. Saved gain and pan are the Track mix in the inspector.',
    'With stems loaded, the Track headers monitor the stems and the Live song rows act on the live song.'],
    see: ['studio.track-monitor', 'song.range', 'studio.mixer']},
  'song.record': {title: 'Record, metronome and count-in', text: [
    'Arm a Track with the record button in its header: it opens LYNXtone for an instrument Track or Voice for an audio Track. Record (R) in the song transport then counts in and records against the live song from the insertion point; Record again stops and keeps the take. Nothing is written until you Add or place it, and Undo removes it again as a new revision.',
    'With Selection and Loop on, recording starts at the selection and every repetition is one pass of the same capture; pick the pass afterwards. Stopping, seeking or changing what Play covers while recording stops the capture there and keeps what was played. Stopping during the count-in records nothing, and an earlier take is never replaced without asking.',
    'Click turns the metronome on for every playback: a click on every beat of the Tempo Map, accented on the bar. The count-in (none, one or two bars) clicks at the tempo and meter where recording starts, before any music. Voice opens the microphone only after you choose Record in Voice; use headphones, because the microphone records what reaches it.',
    'Timing uses the browser’s audio clock and the latencies it reports; the delay of a physical keyboard, its USB report and the audio device beyond that is not measured, and only listening can confirm it.'],
    see: ['dock.record', 'song.places', 'song.range', 'studio.track-monitor']},
  'song.source': {title: 'Now playing', text: [
    'What the transport plays: Song · live (this revision, no render), Monitor · rendered (a render, its revision named), Beat Maker preview (the draft loop, not the song) or another audition. Play in the song transport always switches to the song.']},
  'transport.controls': {title: 'Play controls', text: ['Play, pause, stop and return to the start of the queued audio.']},
  'transport.seek': {title: 'Position', text: ['The playback position in the queued audio. Drag or use the arrow keys to move; the times show the position and the length.']},
  'transport.time': {title: 'Time readouts', text: ['Elapsed time and total length of the queued audio, in minutes and seconds.']},
  'transport.waveform': {title: 'Audition waveform', text: ['A small waveform of the auditioned audio with the current position.']},
  'transport.volume': {title: 'Monitor volume', text: ['The listening level in this browser. It is temporary monitoring and never changes a render, a mix or a master.']},

  'studio.arrangement': {title: 'Timeline', text: [
    'Where the song is arranged: Sections run along the ruler and Tracks down the side; each Clip places a pinned Pattern revision, an Audio Clip or a vocal phrase.',
    'Click to select, drag to move, double-click to open. Arrow keys move between Clips and ? lists every shortcut.'],
    see: ['studio.track', 'studio.ruler', 'studio.inspector']},
  'studio.track': {title: 'Track', text: ['A Track plays its Clips with one Instrument or voice. Its colour lives in the project presentation file, never in the score.']},
  'studio.clip': {title: 'Clip', text: ['A placement of material on a Track. A Clip pins one Pattern revision; existing Clips keep their pinned revision when the Pattern changes.',
    'Click or Enter selects it and shows its properties in the inspector. Double-click, or Enter on the selected Clip, edits it in place: notes or triggers, a vocal phrase or an Audio Clip in the Clip Editor, a rhythm in the Beat Maker. Esc closes the editor and returns to the Clip.'],
    see: ['pattern.revision', 'studio.edit-in-place']},
  'studio.select': {title: 'Selecting and grouping Clips', text: [
    'Ctrl-click (⌘-click) adds a Clip to the selection or takes it out; Shift-click selects every Clip from the last one chosen to this one, on the Tracks between them; dragging from empty space in a Track draws a rectangle that selects the Clips it touches. Ctrl+A in the Timeline selects everything. A rectangle in the Tracks selects Clips; Shift-dragging on the ruler selects a passage of time to play or loop.',
    'Group (Ctrl+G) keeps the selected Clips together: a click on one selects them all and they move together, each on its own Track at the same distance from the others. Ungroup (Ctrl+Shift+G) frees them. Alt-click picks one Clip of a group, and double-click edits one in place. Groups are organizational and live in the project presentation file, not the score; a move is one revision and one Undo.'],
    see: ['studio.clip', 'studio.track', 'studio.copy']},
  'studio.copy': {title: 'Copying, pasting and varying Clips', text: [
    'In the Timeline, Ctrl+C copies the selection, Ctrl+X cuts it, Ctrl+V pastes it at the insertion point and Ctrl+D places a copy right after it; Shift-drag copies, Delete removes. Copies keep their Tracks and spacing, and a copied group pastes as a new group. The right-click menu (Shift+F10) and the inspector offer the same. Each is one Undo; a paste that cannot land changes nothing.',
    'A copied Clip stays linked to its Pattern revision. Update all linked moves every linked Clip to the newest revision; Make independent gives a Clip its own Pattern, so a variation changes it alone.'],
    see: ['studio.select', 'studio.repeat', 'pattern.revision']},
  'studio.repeat': {title: 'Repeating and trimming Clips', text: [
    'Drag the upper-right handle of a Clip, or of the selection it belongs to, to repeat it at its own tempo and spacing; the ghost shows the repetitions, bars and seconds. A shorter last repetition keeps what fits. Past the end the Timeline scrolls and the song grows when you let go. Alt+Shift+→ repeats once more, Alt+Shift+← removes the last repetition.',
    'The lower-right handle sets a Pattern Clip’s end, the left handle its start (Ctrl+←/→, with Shift the start). Its Pattern stays whole and a sounding note is never cut. Each gesture is one Undo.'],
    see: ['studio.copy', 'studio.select']},
  'studio.edit-in-place': {title: 'Editing in place', text: ['The Clip Editor opens below the Timeline for the selected Clip, so the Timeline, the transport and any drafts stay as they are.',
    'Its heading names what is edited. A Pattern shared by several Clips gets a new revision for each edit; a Clip keeps playing its pinned revision until you apply the new one to it.'], see: ['studio.clip', 'pattern.revision']},
  'studio.section': {title: 'Section', text: ['A named span of the arrangement, such as a verse or chorus. Sections structure the song and never move material by themselves.']},
  'studio.ruler': {title: 'Ruler', text: ['Bars and beats through the Tempo and Meter Map, or elapsed time when Time is chosen. Click to set the position.'], see: ['time.tempo', 'time.meter']},
  'studio.playhead': {title: 'Playhead', text: ['Shown only when the audio on the transport was rendered from this exact composition revision, so its position matches what you hear.',
    'The dot beside Follow is green when it follows the current render and grey while there is nothing to follow; hover it for the exact state. Click the ruler to cue the current render there. An outdated render, one whose timing differs or one whose timing cannot be verified shows its reason as text instead, because the playhead may not match.']},
  'studio.arrangement-tools': {title: 'Timeline toolbar', text: [
    'One row in four groups: Transport (go to the start, the playhead or the end, follow the playhead), View (fit, zoom, time or bars, the song sections and the analysis overlay), Editing (undo, redo and snap) and Project (the Performance and Production that render, the render state and Render).',
    'The tools, LYNXtone, Voice and the Beat Maker, sit in the row above; the + on a Track opens them at that position.'], see: ['studio.timeline-tools', 'studio.follow', 'studio.undo', 'performance.select', 'production.select']},
  'studio.track-mix': {title: 'Track mix', text: [
    'The saved gain and pan of the Track. Click it to select the Track and edit its gain, pan, bus and effects in the inspector; the change is a new revision and is heard after the next render.',
    'When a named Production renders the song, the Mixer edits its channels instead.'], see: ['studio.inspector', 'production.select']},
  'studio.track-monitor': {title: 'Mute and Solo', text: [
    'M mutes and S solos the Track in the live song, or in the stems of a render while the Mixer monitors them. They are temporary: nothing is saved, the score and the Production stay as they are, and the next render is not affected.',
    'Mute wins over Solo, and several soloed Tracks play together: solo both beat Tracks to hear the beat alone. The level shows the Track as it is heard. Restore mix in the song transport or the Mixer puts every Track back. A legacy composition has no live song: load a render’s stems in the Mixer instead.'], see: ['song.mix', 'studio.mixer', 'stems.monitor']},
  'studio.track-arm': {title: 'Arm for recording', text: [
    'Arms the Track: Voice opens for an Audio Track and LYNXtone for a pitched Track, both adding their recording to this Track. Arming records nothing; press Record in the tool to start.',
    'Pressing it again closes the tool. Tracks that neither tool can record onto, a protected song and a legacy composition show why instead.'], see: ['dock.microphone', 'dock.keyboard']},
  'studio.track-level': {title: 'Track level', text: [
    'The live peak of the Track\'s stem after its monitor controls, while the Mixer plays the stems of a render. It is empty while nothing is monitored and faint when the loaded render has no stem of the Track.']},
  'studio.mixer': {title: 'Mixer', text: [
    'The full Mixer opens under the Timeline, so the song, the transport and the selection stay in view. Monitor stems loads the stems of the chosen render on one clock; their Mute, Solo, gain and balance are temporary listening.',
    'Saved mixing (the Track mix, or the selected Production\'s channels, buses and master) is applied only by its own Apply button as a new revision, and heard after the next render. Expand gives the whole centre to the Mixer; X opens or closes it.',
    'The Production mix shows the saved settings: render again to hear production changes. Add musical Tracks to see their mix settings.'], see: ['studio.track-monitor', 'stems.monitor', 'production.mixer']},
  'studio.review': {title: 'Review', text: [
    'Shows the review of this project in the inspector beside the song: the render state with its checks (validation, loudness, true peak, targets, realizations, charts and files), every render with Play, A and B for comparison and Stems, the render jobs, retained performances, Realization, retained evidence, annotations, preview storage and sessions.',
    'Selecting a Clip, Track or Section shows the selection again; V or Review switches back. Playing a render, comparing and loading stems are temporary listening; only Use in production and Stop using the selected take change the project, as revision-checked edits.'],
    see: ['studio.render-state', 'studio.render', 'understanding.realization', 'stems.monitor']},
  'studio.inspector-view': {title: 'Selection, Review or Keyboard', text: [
    'The inspector shows what is selected in the song, the review of the project\'s renders or, while LYNXtone is open, the profile of your keyboard. The choice is kept in this browser.'], see: ['studio.inspector', 'studio.review', 'keyboard.profile']},
  'keyboard.profile': {title: 'Keyboard profile', text: [
    'The keyboard LYNXtone plays: its layout, the selected switch and what it sends and plays, the layout check with calibration and keymap import, the legend of the diagram and the facts of the chosen sound.',
    'Calibration and an imported keymap are kept in this browser; nothing here changes the project.'], see: ['keyboard.calibration', 'dock.full-keyboard']},
  'dock.full-keyboard': {title: 'Full Keyboard', text: [
    'Gives the whole centre to LYNXtone and shows the keyboard profile in the inspector, as the former Keyboard view did. The song, the transport and any capture stay as they are; Focus again, F or closing the tool shows the Timeline.'],
    see: ['dock.layout', 'keyboard.profile']},
  'studio.render-level': {title: 'Render level', text: [
    'The peak level of the project\'s render, drawn under the song when the analysis overlay is on and lined up with the beats through the Tempo Map.',
    'It is drawn only for audio whose timing is verified against the open composition: the current render, or an outdated one with the same timing (shown faint). A render with different or unverifiable timing says so instead of drawing a level that would not line up.'],
    see: ['understanding.overlay', 'studio.playhead']},
  'studio.inspector': {title: 'Inspector', text: ['Shows and edits what is selected: a Section, Track, Clip, Pattern, tempo or meter point. With nothing selected it shows Song settings: the song facts, tempo and meter.']},
  'studio.resources': {title: 'Resources', text: ['The song’s Instruments, the project’s recordings and Samples, and its Patterns, beside the Timeline on the left. Drag one onto a Track that accepts it (dashed while dragging): a Pattern places a Clip, a Sample adds an Audio Clip, an Instrument plays on that Track. Each row’s + does the same at the insertion point on the selected Track, or makes a new Track. Esc or a drop elsewhere changes nothing; every placement is one revision and one Undo.', 'Shared opens the reusable resources of the Library. v2 compositions only.',
    'Reusable resources live in the Library; promote one there to use it across projects.']},
  'studio.revision': {title: 'Creative revision', text: [
    'The number of the composition revision you are editing. Every validated edit, undo and redo makes a new revision; renders and analyses name the revision they came from.']},
  'studio.render-state': {title: 'Render state', text: [
    'Whether a render of exactly this revision exists. Outdated means the newest render was made from an earlier revision; Rendering and Render queued show a job in progress; Render failed means the last render of this revision failed, with the reason in its tooltip and in Review.']},
  'studio.follow': {title: 'Follow', text: ['Scrolls the Timeline with the playhead while audio plays. The dot beside it says whether there is a current render to follow.']},
  'shortcuts': {title: 'Keyboard shortcuts', text: [
    'Press ? to list every action with its keys. Search by name or key, choose Change and press the new keys, or Reset. Keys the browser or the system keeps, or another action uses in the same place, are refused with the reason; changes stay in this browser.',
    'The innermost place decides: inside the capture editor or Sample Lab their own keys act, and Ctrl+D duplicates a focused selected Clip; elsewhere it turns Docs mode on or off. While musical keys are on, keys without Ctrl or Alt only play notes, and Space plays or pauses. Holding a key never repeats an action.'],
    see: ['docs-mode', 'studio.undo']},
  'dock.record': {title: 'Record against the song', text: [
    'Record counts in and records the Keyboard or the microphone against the song from the insertion point; Stop ends it and keeps the take. With the Live song as accompaniment the song transport’s Loop and selection decide the passage and its Click and count-in apply; with a render, Loop here repeats the passage. Each repetition is one pass. R and L do the same while the focus is outside a text field and musical keys are off.'],
    see: ['song.record', 'dock.keyboard', 'dock.microphone', 'shortcuts']},
  'studio.undo': {title: 'Undo and redo', text: ['Undo and redo create new validated revisions from the exact current one; nothing is erased from the history.']},
  'studio.snap': {title: 'Snap', text: ['The grid that moves and new events align to, in beats or triplets. Hold Alt while dragging to bypass it.']},
  'studio.detail-editor': {title: 'Clip Editor', text: ['Its tab in the Tools row opens the editor for the selected Pattern, Clip, vocal phrase or Audio Clip under the Timeline and collapses it again; Close in its heading or Esc inside it returns to the Clip.',
    'Select a Pattern or Clip to inspect its events.'], see: ['studio.edit-in-place', 'studio.tools']},
  'studio.tools': {title: 'Tools', text: [
    'One row above the bottom panel, always there: LYNXtone, Voice and Beat Maker make music; Clip Editor and Sample Lab edit it; the Mixer balances it. One panel shows at a time, in the tone of its tab.',
    'Click a tab to open its panel and again to collapse it into the row; drafts stay in this page. A tool folded to its bar shows a dot. Drag the line above the row, or focus it and use the arrow keys, to resize the panel. Double-click a tab, or press Shift+Enter on it, to give the panel the whole centre and again to restore the Timeline. Esc inside a panel collapses it once nothing inside it takes Esc first.'],
    see: ['dock.layout', 'studio.sample-lab', 'studio.mixer']},
  'studio.sample-lab': {title: 'Sample Lab in Studio', text: [
    'The same Sample Lab as in Lab, under the Timeline of the open project: record, import, edit and transform audio, then add it to Studio. While it is open it shows the selected lane in the inspector; Review and the inspector views take the inspector back. Its lanes stay in this page when you switch tools.'],
    see: ['studio.tools', 'lab.studio']},
  'studio.sections-index': {title: 'Song sections', text: ['Jumps to a Section of the song. The menu in the View group appends a new Section at the end, which extends the song.']},
  'studio.create': {title: 'Add music here', text: [
    'A + follows the pointer along each Track at the snap grid; click it, or the empty Track, to add music at that position. The Add row starts a new Track. Focus a + and use the arrow keys to move it by a beat (Shift: a bar), then Enter.',
    'Choose Voice, LYNXtone or Beat Maker: the creative dock opens with its insertion point there and the Track it will add to. Nothing is written until you add the take, notes or rhythm; Esc closes the choice.'],
    see: ['studio.create-voice', 'studio.create-lynxtone', 'studio.create-beats', 'dock.keyboard', 'dock.microphone', 'dock.beats', 'dock.bass']},
  'studio.create-voice': {title: 'Voice', text: [
    'Opens the microphone in the creative dock at this position. On an Audio Track the take is added to that Track; elsewhere to a new Audio Track.'], see: ['dock.microphone', 'dock.keep-take']},
  'studio.create-lynxtone': {title: 'LYNXtone', text: [
    'Opens the keyboard in the creative dock at this position. On a pitched Track the notes are added to that Track; elsewhere to a new Track playing a project Instrument. Without a project Instrument you can capture, but adding waits for one.'], see: ['dock.keyboard']},
  'studio.create-beats': {title: 'Beat Maker', text: [
    'Opens the Beat Maker in the creative dock with its loop starting at this position. On a Beat Track the beat is added to that Track; on another percussion Track the first Part goes there; otherwise the beat gets a new Beat Track.'], see: ['dock.beats', 'beats.add']},
  'dock.keyboard': {title: 'LYNXtone in Studio', text: [
    'Opens the creative dock with the musical keyboard: play along with the song or a loop, capture what you play and add it as notes at the insertion point.',
    'With a Track or Clip selected, the tool works on that Track. Its tab in the Tools row collapses it again and keeps the draft; Esc on the dock’s bar closes it, and the focus returns to where you opened it.'], see: ['studio.tools']},
  'dock.insertion': {title: 'Insertion point', text: [
    'Where a draft starts on the Timeline, in quarter-note beats, with its bar, beat and time through the Tempo Map. − and + move it by one bar; Playhead puts it where the Timeline playhead is (only when the render’s timing matches this composition), and Selection at the start of the selected Clip, Audio Clip or Section.',
    'Moving it changes nothing in the song until a take, notes or a rhythm is added there.'], see: ['dock.keyboard', 'dock.microphone', 'dock.beats', 'studio.playhead']},
  'dock.frame': {title: 'Collapse and close', text: [
    'Collapse folds the dock to its bar and expands it again; Close closes the tool. Neither changes the song, the transport or the selection, and drafts stay in this page until you add or discard them.'], see: ['dock.keyboard', 'dock.microphone', 'dock.beats']},
  'dock.layout': {title: 'Proportions and focus', text: [
    'Drag the line between the Timeline and the tool, or focus it and use the arrow keys (Page Up and Page Down for larger steps, Home and End for the limits), to share the height between them. Each tool keeps its own proportion in this browser; double-click the line or press Reset to return to the default.',
    'Focus gives the whole workspace to the tool and hides the Timeline until you press it again. The inspector and Resources resize the same way; when the window is too narrow, Resources folds first, then the inspector, so the music keeps its room.'], see: ['dock.frame', 'shortcuts']},
  'understanding.panel': {title: 'Understanding', text: [
    'Musical analysis of the selection: Observations with their category, status and source revision, and inert Proposals you may apply. Estimates are hypotheses, not facts.'],
    see: ['understanding.analyse', 'understanding.alternatives']},
  'understanding.overlay': {title: 'Analysis overlay', text: ['Draws analysis on the Timeline: related material found for a Pattern and the render level of the project\'s render. It only shows; it never changes the composition.'], see: ['studio.render-level']},
  'notice': {title: 'Messages', text: ['Short results and problems of the last action appear here, and fade when they are no longer current.']},
  'projects.search': {title: 'Find projects', text: ['Filters the projects by title or ID as you type. It changes nothing.']},
  'projects.sort': {title: 'Sort', text: ['Orders the projects by name or by revision.']},
  'projects.open-studio': {title: 'Open Studio', text: ['Makes this the active project and opens it in Studio, on its Timeline.']},
  'projects.details': {title: 'Details', text: ['Shows the project’s facts, notes and history without opening Studio.']},
  'library.search': {title: 'Search', text: ['Finds resources by name, tag or description as you type.']},
  'library.filters': {title: 'Filters', text: ['Narrows the sounds by definition, morphology and the frequency band that holds most of their measured power, and sets the order.']},
  'library.audition': {title: 'Audition', text: ['Plays the resource’s retained preview on the transport. Temporary listening; nothing is written.']},
  'library.inspect': {title: 'Inspect', text: ['Shows the resource in the inspector: its measured profile, source and provenance, and what it can be used for.']},
  'library.kind': {title: 'Resource kind', text: ['Sounds, Instruments, Samples, recorded audio, voices, Patterns and Primitives. Shared resources belong to Shared; project resources stay with their project.']},
  'keyboard.settings': {title: 'Where settings live', text: [
    'Scales come from the knowledge collection, or a built-in fallback when it cannot be read. Settings, layouts and calibration stay in this browser.']},
  'keyboard.sound-facts': {title: 'Sound', text: [
    'What the keys play now. The reference tone is Mia’s light audition synthesizer on this device; choose an Instrument on the keyboard’s sound side to play its actual samples or graph, or render the project to hear any Instrument through its engine.']},
  'keyboard.panic': {title: 'All notes off', text: ['Releases every held and sustained note at once, and stops a demonstration or reading aloud.']},
  'keyboard.instrument': {title: 'Instrument', text: ['What the keyboard plays: the reference tone, a sampled Instrument or a native graph Instrument of this project. Ready means it plays at once; Live means its sound is being prepared in this page.'],
    see: ['keyboard.make-instrument']},
  'keyboard.capture': {title: 'Capture', text: ['Records what you play in this page. Nothing is written until you add the notes to the project as one Pattern and one Clip.'], see: ['capture.written']},
  'capture.edit': {title: 'Editing a capture', text: [
    'Select clicks a note or a piece of the strip and drags it; a note’s right edge changes its length. Cut (C) cuts the capture where you click, S at the playhead; every piece keeps its notes. Draw (D), or a double-click in the notes, adds a note; drag to set its length.',
    'Delete removes the selected notes, pieces or passage. With Close gap on, later pieces move left, so deleting the first or last piece trims the start or end.'], see: ['capture.hear', 'capture.add']},
  'capture.hear': {title: 'What you hear', text: ['Click a lane’s name on the left to switch it on or off: Original, Edited or a variation, alone or together on one clock. Listening never changes the notes.']},
  'capture.add': {title: 'Add to Studio', text: ['Adds the edited notes at the insertion point to the chosen Track as one revision. When something needs a decision first, the prepared notes and their warnings open below.']},
  'keyboard.perform': {title: 'Playing settings', text: ['Dynamics sets the velocity of every note, the sustain latch keeps the pedal down until pressed again, Lower keys chooses what the lower row plays, and the volume is the audition level in this browser.']},
  'keyboard.chords': {title: 'Chords', text: [
    'A chord is several notes sounding together. With Chords on, one key plays three notes: the note itself and two more from the chosen scale, so the chords fit together. Off, each key plays its single note.',
    'Both switches the two hands together; Left and Right switch one hand, for example chords on the left and a melody on the right. Each key then shows the name of its chord: C is C major, Cm is C minor, C° is diminished. While a chord sounds, the other keys with its notes light up and show their names.',
    'A note outside the scale, and every key in Chromatic, plays a major chord. A capture keeps the three notes as separate notes you can edit.'],
    see: ['keyboard.tonal', 'keyboard.register']},
  'keyboard.register': {title: 'Registers', text: ['The octave each hand plays in. Steps move a hand up or down by an octave; the highlighted step is the current one.']},
  'keyboard.tonal': {title: 'Root and scale', text: ['The keys play the degrees of this scale from this root. Changing them remaps the keys; the readout lists the notes now in reach.']},
  'keyboard.status': {title: 'Keyboard status', text: ['Sustain state, how many voices are sounding of the limit, and the current dynamic and velocity.']},
  'keyboard.size': {title: 'Keyboard size', text: ['Fits the diagram to the width or makes it smaller or larger. Display only.']},
  'keyboard.sides': {title: 'Keyboard sides', text: ['Where the keyboard is narrow, its sides fold above the keys: Play along opens capture and practice with the song, Sound and scale opens the Instrument settings, registers, root and scale. Which sides stay open is kept in this browser.']},
  'studio.create-pattern': {title: 'Create Pattern', text: ['Makes an empty Pattern of the given length in beats. It belongs to this project and can be placed as Clips.']},
  'studio.instruments': {title: 'Instruments', text: ['The project’s Instruments: graph, sampled and sound-font Instruments with their exact sources. Changing a shared Instrument changes every Track that uses it; a variation changes one Track.']},
  'vocal.lyrics-form': {title: 'Create shared lyric', text: ['A lyric in one language that phrases can share, one syllable per line.'], see: ['vocal.shared-lyrics']},
  'production.create': {title: 'New Production', text: ['Creates a Production from the legacy mix as an exact copy, or blank at unity with no processing.']},
  'studio.append-section': {title: 'Append section', text: ['Adds a named Section after the last one.']},
  'review.compare': {title: 'A/B compare', text: ['Two renders on one clock for temporary listening.'], see: ['review.match-loudness']},
  'soundlab.graph-source': {title: 'Graph source', text: ['Which project owns the graph, which saved graph is open and the contract it is checked against. Private graphs stay with their project unless promoted.']},
  'soundlab.save': {title: 'Save graph', text: ['Saves the edited graph as a new acoustic revision. Node layout is not part of the revision. Undo, redo and discard act on unsaved edits only.']},
  'soundlab.nodes': {title: 'Nodes and connections', text: ['Add nodes from the Primitives and connect an output to an input with a depth and offset. Each connection carries one kind of signal.'], see: ['soundlab.legend']},
  'soundlab.node': {title: 'Node inspector', text: ['The selected node’s parameters. Default restores a parameter; Expose makes it a live parameter of the Instrument.']},
  'soundlab.validate': {title: 'Validate and preview', text: ['Validate checks the graph against its contract and shows each node’s scope; Render graph preview renders it offline.'], see: ['soundlab.preview']},
  'lab.kept': {title: 'From lessons', text: [
    'Sounds, beats, phrases and pieces you kept in Academy lessons, each with the lesson it came from. They are stored in this browser. Play auditions one; Remove deletes it from this list.'],
    see: ['academy.sound', 'academy.rhythm', 'academy.piece', 'academy.keys']},
  'lab.source': {title: 'Source', text: ['The project and the recorded audio the Lab works on. Choosing changes nothing in either.']},
  'lab.record': {title: 'Record a take', text: ['Records up to 30 s from the chosen microphone into a page-local Draft lane. Nothing is written until you keep the take.'], see: ['take.keep']},
  'lab.transform': {title: 'Transform', text: ['Derives a new lane from the selected lane: Audio to Sound (Core recipes) or Audio to Melody (notes).'], see: ['lab.recipe', 'lab.melody-route']},
  'lab.save': {title: 'Keep or save', text: ['Keeps an unkept take as a Recording, or saves the selected lane as an immutable Sample.']},
  'lab.studio': {title: 'Add to Studio', text: ['Places kept audio as an Audio Clip, or makes a sampled Instrument from it, as one composition revision.']},
  'masters.review': {title: 'Open Studio Review', text: ['Masters lists only explicitly accepted audio. Review renders and their measurements in Studio first.']},
  'academy.practise': {title: 'Practise', text: ['Starts a practice session now, even before the next review is due.']},
  'performance.create': {title: 'New Performance', text: ['Creates a named Performance to shape the selected material with dynamics, timing and articulation directives. The score stays unchanged.']},
  'studio.render': {title: 'Render', text: [
    'Renders exactly this revision with the selected Performance and Production. When such a render already exists, rendering again produces the same result.']},
  'studio.timeline-tools': {title: 'Timeline navigation', text: ['Zoom, fit and jump to the start, the end, the playhead or the selected Clip. Navigation never changes the composition.']},
  'studio.add-sampler-track': {title: 'Add sampler track', text: [
    'Adds a Track to a legacy sampler project from the sound selected in the Library or Atlas. Supply MIDI note events in quarter-note beats.'],
    see: ['studio.chromatic-reference']},
  'studio.chromatic-reference': {title: 'Chromatic reference', text: ['Enter a known root key for the sound. Positive cents raise playback pitch.']},
  'studio.add-notes': {title: 'Add notes to the project', text: [
    'Adds one Pattern and one Clip as a single revision; Undo restores the previous revision.']},

  'pattern.revision': {title: 'Pattern revision', text: [
    'Events are timed in local quarter-note beats from the Pattern’s start. Every edit makes a new revision; existing Clips keep their pinned revision until you update them.']},
  'pattern.roll': {title: 'Pattern editor', text: [
    'Double-click a lane to add an event. Drag to move, use the right edge to resize, or Shift-drag to duplicate. Hold Alt to bypass snap.',
    'Arrow keys move the focused note in time or pitch; with Shift they change its length or velocity.']},
  'pattern.roll-tools': {title: 'Piano roll navigation', text: ['Fit the notes, zoom in or out, and scroll the visible pitches down or up. Navigation never changes the Pattern.'], see: ['pattern.roll', 'studio.snap']},
  'time.tempo': {title: 'Tempo point', text: [
    'Tempo is stated in its unit and checked as quarter notes per minute (20–300).',
    'Keeping musical positions moves sound in time; a ripple keeps later material at its elapsed time.']},
  'time.meter': {title: 'Meter point', text: ['Meter changes relabel bars and never move material. A change must sit on a bar line.']},

  'performance.select': {title: 'Performance', text: [
    'The Performance decides how the next render interprets the score. Neutral plays it exactly as written.',
    'The composition stays unchanged; selecting a Performance is saved.'], see: ['performance.neutral']},
  'performance.neutral': {title: 'Neutral', text: [
    'Neutral plays the score exactly as written. Create or select a Performance in the toolbar to shape this material without changing it.']},
  'performance.vocal': {title: 'Vocal expression', text: [
    'Sung on the 480-tick grid by DiffSinger. A retained take stays selected for the written phrase; a phrase this Performance changes is sung again.']},
  'performance.level-shape': {title: 'Level shape', text: ['Gain before Track effects: level only, timbre unchanged.']},
  'performance.curve': {title: 'Expression curve', text: ['Beats count from the start of the target; the first and last values hold outside the points.']},
  'performance.suggest': {title: 'Suggest expression', text: ['Rule-based alternatives for the selected material. They are inert: nothing changes until you apply one.']},

  'production.select': {title: 'Production', text: [
    'The Production decides how the next render is mixed and mastered. Composition and Performances stay unchanged.'], see: ['production.legacy', 'production.mixer']},
  'production.legacy': {title: 'Legacy production', text: [
    'Legacy renders from each Track’s mix settings, ensemble overrides and the project mastering. Create a Production to mix with groups, aux returns, automation and explicit master processing.']},
  'production.mixer': {title: 'Mixer', text: [
    'Measured levels of the rendered strips (channel and bus outputs before master trim). Mute and solo are temporary monitoring.'],
    see: ['production.meter', 'production.fader', 'production.staged']},
  'production.meter': {title: 'Strip meter', text: ['The measured level of this strip in the render the Mixer shows. It describes that render, not a live signal.']},
  'production.fader': {title: 'Fader', text: ['The strip’s gain. Moving it stages a change in this browser; Apply writes the staged changes as one revision.']},
  'production.inserts': {title: 'Inserts', text: ['Processors on this strip, in order. Click one to inspect or automate it.']},
  'production.staged': {title: 'Unapplied changes', text: [
    'Staged in the browser only. Apply validates them together as one revision; render to hear them.']},
  'production.delivery': {title: 'Loudness and delivery', text: [
    'Gain-only modes never add dynamics processing; a target that gain alone cannot reach is reported in Review, not forced.']},
  'production.automation': {title: 'Automation', text: [
    'Lanes belong to this Production, not the score. Applying a curve also applies the other staged mixer changes, as one revision.']},
  'production.measure': {title: 'Measure the render', text: [
    'Reads the strip meters, master measurement and premaster spectrum of the render the Mixer shows. Its measurements come from a render, never from a simulation; they are measurements, not judgments.']},
  'production.jobs': {title: 'Production activity', text: ['Renders and other long jobs. A pulsing dot is running; a queued job starts when the one before it is done.']},

  'stems.monitor': {title: 'Stem monitor', text: [
    'Post-track stems with monitor trim and stereo balance. The master has its own audio and processing. Everything here is temporary listening.',
    'Render the project with track stems to use synchronized monitoring.']},
  'review.measurements': {title: 'Delivery measurements', text: [
    'Measurements of each delivered master: integrated loudness (LUFS, BS.1770), true peak (4× oversampled), loudness range, peak-to-loudness ratio and stereo correlation.',
    'They describe the signal; they do not rank artistic quality. Play keeps the listening position between renders of one composition.']},
  'review.match-loudness': {title: 'Compare renders', text: [
    'Both renders play on one clock; switching changes only which one you hear. Matching lowers the louder render to the quieter one’s measured integrated loudness and never boosts, so it cannot clip. Nothing is saved.']},

  'understanding.analyse': {title: 'Analyse', text: ['Estimates rank hypotheses about the authored score. They are not judgements of quality.']},
  'understanding.alternatives': {title: 'Alternatives', text: ['Alternatives are inert until you apply one. They are variations, not improvements.']},
  'understanding.harmonize-bass': {title: 'Harmonize and Bass line', text: [
    'Both add a new Track only when you apply an alternative. They are possibilities, not improvements.']},
  'understanding.realization': {title: 'Realization', text: [
    'Compares the authored score with the render of the same revision. Measured values carry the estimator’s limits.']},
  'understanding.evidence': {title: 'Retained evidence', text: [
    'Observations kept as evidence stay exactly as computed. Their currency says whether the score, knowledge and analysis code still match.']},
  'understanding.annotations': {title: 'Annotations', text: [
    'Annotations cite material and are never retargeted. Their status says whether that material is still placed as cited.']},
  'understanding.storage': {title: 'Preview storage', text: [
    'Previews of Proposals render the whole project in a detached copy and are kept for reuse, within a storage budget.']},
  'acoustic.analysis': {title: 'Analysis', text: [
    'Pitch, note, onset, tempo and key evidence of the selected frames. Measurements are solid; estimates are hollow or dashed and are hypotheses, not facts.']},
  'acoustic.transcribe': {title: 'Transcribe', text: [
    'Offers measured, quantized and quantized-with-Performance alternatives. Nothing is written until you apply one; the project tempo never changes.']},

  'dock.microphone': {title: 'Voice', text: [
    'Record against the song (up to 30 s from the insertion point, placed where you sang), or a free take of up to 30 s without the song.',
    'The microphone is never played back while recording. The take appears in the Draft lane; nothing is kept until you add it.',
    'Use headphones: the microphone records what reaches it, including the song from speakers, and Mia does not remove it. The microphone is recorded on its own, never the song or the click.',
    'Without a current render, Render the project gives the song to play or sing along with; practise against the click, or record a free take without the song. An older render can accompany you only when its timing matches, checked when you choose it.'], see: ['dock.listen', 'dock.keep-take', 'dock.voice-take']},
  'dock.voice-take': {title: 'The take in the centre', text: [
    'Capture and input are on the left, the take’s waveform in the centre, the take with listening, editing and Keep on the right.',
    'The centre always says what the microphone is doing: waiting for permission, counting in, recording with the live level and Stop, a take ready but not kept, or added and where. It also says what you hear; the microphone itself is never played back.',
    'A take against the song shows its passes, the chosen one highlighted, and a line at the passage start. Recording again asks before it replaces a take you have not added.',
    'Either side folds to a narrow rail with its arrow button; with Capture folded the centre offers Record.'], see: ['dock.microphone', 'dock.keep-take']},
  'dock.beats': {title: 'Beat Maker', text: [
    'A circle of rhythm in the creative dock. Each Part, drawn as a ring, divides the same loop of bars into equal steps; the playhead turns over every Part at once, so straight, triplet and three-against-four rhythms line up where they meet.',
    'The rhythm lives in this page until you add it: playing it writes nothing to the project. The Timeline panel says which it is: a Draft (dashed, also in the Draft lane) is only in this page; a Placed rhythm is in the song as Clips.'], see: ['beats.terms', 'beats.circle', 'beats.stroke', 'beats.rings', 'beats.play', 'beats.add']},
  'beats.circle': {title: 'Beat circle', text: [
    'The loop runs clockwise from the top. The outer scale marks the counted beats of the meter (the bar line is longer); each Part’s steps sit at equal angles. Part 1 is innermost.',
    'A filled dot is struck, a ringed one accented, a hollow one rests; an arc holds the stroke before it. Select: a click strikes an empty dot or selects a struck one; clicked again, it rests. Draw: it adds or erases.',
    'Keys: Left and Right along a Part, Up and Down to the Part outside or inside, Enter does what a click does, Delete rests it.',
    'The selected Part is drawn strongest. Click its ring between the dots or its number for the Part inspector; this never changes the rhythm.'], see: ['beats.step', 'beats.draw', 'beats.settings']},
  'beats.step': {title: 'Step inspector', text: [
    'What you can do with one step of the selected Part: Audition, Hit, Hold or Rest with Accent as the emphasis of a hit, and its Length: − and + change the holds after it and no other stroke. Where it falls and its velocity are in the Part’s Details.',
    'Drag a struck dot along its Part to any of its steps, or press Alt+← →: its holds go with it, a stroke already there swaps places with it, and Esc during the drag puts it back. On a free Part it goes to any place on the ring.',
    'Each change is a step edit that Undo gives back. Esc, the Part button or the ring between the dots returns to the Part inspector.'], see: ['beats.placement', 'beats.position', 'beats.circle', 'beats.draw', 'beats.settings']},
  'beats.placement': {title: 'Snap or free', text: [
    'Each Part has its own choice. Snap keeps every stroke exactly on a step, so the rhythm is even. Free lets you drag a stroke to any place on its ring, a little early or late for a human feel, or somewhere else entirely; the ring is then dotted and a small line marks the step the stroke left.',
    'A moved stroke sounds where you put it, in the loop and in the song. Alt+← → moves it by a twentieth of a step, and To step puts it back exactly. Two strokes of one Part keep a small distance.',
    'Choosing Snap again puts every stroke of the Part back on its step; Undo returns the places. A stroke ends at the end of the loop, so one moved to just before the top is cut short.'], see: ['beats.step', 'beats.circle', 'beats.settings']},
  'beats.position': {title: 'Where a step falls', text: [
    'Bar and Beat count the meter: a bar of 4/4 has beats 1 to 4 (in 6/8 Mia counts six eighths). Subdivision says which of the beat’s equal steps this is: a straight 16-step bar of 4/4 has four sixteenths in each beat.',
    'Count is what you say: 1 e & a 2 e & a for sixteenths, 1 & for eighths, 1 trip let for triplets. Step 5 of 16 is beat 2 and step 7 the & of 2. In a loop of several bars the count starts again in each bar.',
    'When a Part’s steps do not divide the beats evenly, such as 5 across 4, no syllable is invented: the step is placed as a fraction of the way between two beats. The Academy lesson Counting a bar teaches the same counting.'], see: ['beats.terms', 'beats.step', 'academy.rhythm']},
  'beats.terms': {title: 'Beat Maker words', text: [
    'A Part is one layer of the rhythm with one sound; the circle draws it as a ring. Its steps divide the loop equally. A Beat is the counted pulse of the meter and a Bar one measure of it.',
    'Each step is a Hit, an Accent (a louder hit), a Hold (the stroke before it lasts through it) or a Rest (silence).',
    'Add turns the sounding Parts into one Pattern of trigger Events on one Beat Track, whose kit Instrument sounds each Part on its own key, and places that Pattern in the song as Clips. Song, Track, Clip and Pattern belong to the project; Part and step are how the Beat Maker draws a rhythm, and they come back when it reopens a placed one.'], see: ['beats.position', 'beats.add', 'beats.rings']},
  'beats.draw': {title: 'Select and Draw', text: [
    'Select is the default: a click on an empty step strikes it, on a stroke selects it, and on the selected stroke removes it. Draw (D) makes a click or a drag along one Part add the chosen stroke, or erase where the first step already has it; passing a step again in the same drag changes nothing, and the Parts beside it are never touched.',
    'Esc during a drag puts the Part back as it was. Undo (Ctrl+Z) and Redo above the circle give back exactly the steps one edit changed, a whole drag at once.'], see: ['beats.stroke', 'beats.step']},
  'beats.stroke': {title: 'Stroke', text: [
    'What Draw puts on a step: Hit, Accent (louder), Hold (the stroke before it lasts through this step) or Rest (silence).',
    'A struck step sounds until its step and its holds end, so a rest is always silent.',
    'Keys 1 to 4 choose Hit, Accent, Hold or Rest while the focus is in the Beat Maker; Shift+R adds a Part and T switches the current Part between straight and triplet.']},
  'beats.rings': {title: 'Parts', text: [
    'A new rhythm starts with Part 1 striking each counted beat of a bar (four in 4/4). Add Part adds one outside the others, up to four, and selects it; the others keep their numbers. The last Part stays.',
    'Each row shows a Part’s number, colour and sound (S soloed, M muted) and selects it; Details shows its facts; its bin or Delete deletes it, Restore brings it back.',
    'Steps (1 to 24) divide the loop: 4 in 4/4 are quarters, 8 eighths, 12 eighth-note triplets, 3 three even strokes. Strokes that fit are kept.',
    'Percussion Sound Objects can become the Part’s Instrument in the project. The click and Audition only sounds are for listening: give such a Part a percussion Sound Object or Track before Add.']},
  'beats.settings': {title: 'Part inspector', text: [
    'The actions for the selected Part: sound, steps, straight or triplet, Patterns, Solo, Mute, Duplicate, Clear (every step a rest, to draw or record from nothing) and Delete; its facts open from Details. Level and pan belong to its Track. Every control names its Part.',
    'Solo is for listening: while any Part is soloed only soloed Parts play in the audition. Mute leaves a Part out of the audition and of Add. Duplicate copies the Part, its steps and sound, outside the others and selects the copy.',
    'When the beat is added, a new Track takes the colour of its first Part in the project presentation; a Track that already has a colour keeps it.'], see: ['beats.rings', 'beats.sound', 'beats.division', 'beats.stroke']},
  'beats.sound': {title: 'Sound of a Part', text: [
    'Each choice shows a glyph for what the sound is (kick, snare, tom, hi-hat, cymbal, clap, snap, drop, shaker or click) beside its name; a sound Mia cannot place gets the plain percussion glyph. The same glyph marks the Part in the circle and its percussion Track on the Timeline.',
    'Open the list with Enter, Space or the arrow keys; move with the arrow keys, Home, End or by typing the name; Enter chooses and Esc closes.'], see: ['beats.rings', 'beats.compare']},
  'beats.shape': {title: 'Shape a sound', text: [
    'Shape shows the wave of the selected Part’s sound: left is its start, taller is louder. Length makes it shorter or longer without changing how high it sounds; Pitch makes it higher or lower without changing its length (12 is one octave). Soft start rounds off the hit; Fade out lets the end die away earlier.',
    'Each change is heard in the running loop, or once when it is stopped. The faint outline is the original. A stroke stops at the end of its step, so the dimmed part is not heard in the loop: use Hold or fewer steps to hear more.',
    'The shape belongs to this Part. The sound in the library stays as it is, Original goes back to it, and Add takes the shaped sound along.'], see: ['beats.sound', 'beats.stroke', 'beats.add']},
  'beats.compare': {title: 'Compare sounds', text: [
    'Compare beside a Part’s sound, or the centre of the circle, opens a drawer: each sound against Hit, Accent, Hold and Rest. One click plays that stroke once, or, while the loop plays, on the running loop in that Part only, without restarting it.',
    'Hold is heard in context; = marks a sound too short for Hold to differ from Hit, and Rest is silence. Audition only sounds cannot become a Track.',
    'Apply gives the Part the sound; Cancel or Esc keeps the old one. The drawing stroke stays your own. Add waits until you decide.'], see: ['beats.sound', 'beats.stroke']},
  'beats.patterns': {title: 'Part patterns', text: [
    'Patterns beside a Part’s steps lists Straight, Offbeat, Triplet, Syncopated, Four-on-the-floor, Shuffle, Euclidean and Empty, each made for the meter and bars of the loop. One that does not fit says why, such as Four-on-the-floor in 3/4 or more than 24 steps.',
    'Choosing one plays it at once on that Part with the other Parts at the song’s tempo, starting the loop if needed. Use gives the Part the pattern, and Undo beside Patterns takes it back; Cancel or Esc keeps the steps. Add waits until you decide.'], see: ['beats.settings', 'beats.presets']},
  'beats.division': {title: 'Straight or triplet', text: [
    'Switches the current Part between straight steps and triplet steps of the same span: 8 eighths become 12 eighth-note triplets and back. Strokes on steps both divisions share stay. A step count without a counterpart between 1 and 24 cannot switch.']},
  'beats.input': {title: 'Input', text: [
    'Play the Beat Maker from the LYNXtone. Each Part has one finger on both hands: the home key plays Hit and the key above it plays Accent, so Part 1 sits under the index fingers and Part 4 under the little fingers. Click a key, or turn on Keys on and play; Esc turns the keys off again.',
    'With Record on while the loop plays, each hit is written on the nearest step of its Part, and Undo takes each one back. The loop does not play that step again in the same pass, so nothing sounds twice. Hiding the Input is remembered in this browser.'], see: ['beats.rings', 'beats.play', 'keyboard.surface']},
  'dock.bass': {title: 'Bass loop', text: [
    'A loop of 1 to 4 bars from the insertion point for a bass line you play yourself. Play starts the loop, alone or with the song; the notes in the lane play every pass with the chosen Sound.',
    'Bars changes the length, Grid snaps what you record (Off keeps your timing), and Undo, Redo, Delete and Clear change only this draft. Nothing reaches the song until Add to Studio.'], see: ['bass.input', 'bass.add', 'studio.tools']},
  'bass.input': {title: 'Input', text: [
    'Play the bass from the LYNXtone in the key and scale of its tonal controls. The home keys play degrees 1, 3, 5 and 7, the key above plays the next degree and the key below a lowered one. − and + move both hands an octave.',
    'With Record on while the loop plays, each note is written where you pressed it and as long as you held it, snapped to the Grid. The loop does not play it again in the same pass.'], see: ['dock.bass', 'keyboard.surface']},
  'bass.add': {title: 'Add to Studio', text: [
    'Places the loop as Clips at the insertion point, Times in a row, on the chosen Track or on a new Track playing the chosen Instrument, in one edit with the exact revision. The song is extended when the loop passes its end. Undo add restores the previous revision as a new one while nothing else changed.'], see: ['dock.bass', 'studio.undo']},
  'beats.presets': {title: 'Start from', text: ['Replaces every Part with one silent Part (Empty, to record into while the loop plays), a straight, a shuffled triplet or a three-against-four rhythm; the sounds chosen for the first Parts stay. To change one Part only, use its Patterns.'], see: ['beats.patterns']},
  'beats.play': {title: 'Play the loop', text: [
    'Loops the rhythm from the dock’s insertion point, at the tempo and meter the composition’s Tempo Map gives there; a silent rhythm loops too, to record into. Edits are heard from the next step; Stop silences every stroke at once. Play stays at the top of its panel.',
    'While the song plays, Play joins it as a layer on its bars and the song keeps playing; Stop takes the loop out again. With the song stopped and With the song off, the loop plays alone on the shared transport, whose Play, Stop and volume control it too.'], see: ['beats.song', 'transport', 'beats.bars']},
  'beats.bars': {title: 'Bars', text: ['How many bars of the meter at the insertion point one turn of the circle lasts. A placed rhythm keeps its length while it is open.']},
  'beats.song': {title: 'With the song', text: [
    'Plays the loop as a layer over the live song from the insertion point, without rendering: the song starts there and the loop sounds on its bars, through its Loop and selection, edits and seeks. Stop ends both.',
    'While a placed rhythm is open, its Clips from there on are muted in the song, so the beat is heard once, as you edit it. Layering ends when the song stops.']},
  'beats.add': {title: 'Add to Studio', text: [
    'The whole beat becomes one Pattern on one Beat Track, placed as one Clip per pass from the loop’s start, Times in a row. The Track’s kit plays each Part’s Sound Object on its own key; it only grows, so other beats on the Track keep their sounds. A Part’s row can send it to another percussion Track instead.',
    'Everything is one revision and one Undo step; a new Instrument is registered just before it. Song end shows whether the loop fits; when it passes the end, Add extends the song by a Section just long enough in the same revision.',
    'A Part on the Click or an audition-only sound needs a percussion Sound Object or Track first; its row offers one. Muted and silent Parts are left out.'], see: ['beats.edit', 'beats.terms', 'studio.clip']},
  'beats.edit': {title: 'Edit in Beat Maker', text: [
    'Opens a rhythm the Beat Maker placed, with every Part placed at the same position, at its start. Edit it and listen as before.',
    'Update writes the next revision of each Part’s Pattern and moves only this placement to it; tick the other placements to move them too. Every other Clip keeps its revision. A muted Part is left as it is, a removed Part keeps its Clip, a new Part is added at the rhythm’s start.',
    'Stop editing keeps the Parts in the page as a new rhythm.'], see: ['beats.add']},
  'dock.listen': {title: 'Play', text: ['Plays the take alone on the transport, not with the song. The whole song plays only from the bottom bar.']},
  'dock.keep-take': {title: 'Add to Studio', text: [
    'One click keeps the complete take as a private project Recording, with a generated name, and places it at the chosen position; the count-in and every pass stay in the Recording.',
    'A take that runs past the song end extends the song to the end of that bar. The Audio Clip and the extension are one revision that one Undo takes back; the Recording stays registered.',
    'Name, attribution and Contains material I did not create are optional. Keeping claims no creator, performance, ownership or permission: credits and permissions stay open until you settle them.']},
  'take.keep': {title: 'Keep the take', text: [
    'Keeping registers the complete take as a private project Recording; its audio never changes afterwards. It claims no creator, performance, ownership or permission: credits and permissions stay open until you settle them. Leave the edited sequence name empty to keep only the original take.',
    'A take recorded for another project stays in this page for that project.']},

  'keyboard.surface': {title: 'Musical keyboard', text: [
    'Your keyboard as an instrument: each key shows the note or control it plays and the key that plays it. Turn on musical keys, or click and hold a key.'],
    see: ['keyboard.tonal-axis', 'keyboard.musical-keys', 'keyboard.calibration']},
  'keyboard.tonal-axis': {title: 'Tonal Axis', text: [
    'One octave of the current scale from the tonic of the hand that began what sounds, spaced by half steps, with its degrees and note names. The notes you hold or sustain are marked on it; a chord shows its intervals. A note in another octave is marked with an arrow, a note outside the scale with its name.'],
    see: ['keyboard.tonal', 'keyboard.register']},
  'keyboard.musical-keys': {title: 'Musical keys', text: [
    'While musical keys are on, keys play notes. Esc leaves; text fields and Ctrl/Alt/⌘ shortcuts keep working.',
    'Musical keys are off: keys type as usual. Turn them on, or click and hold a key.']},
  'keyboard.make-instrument': {title: 'Make your own Instrument', text: [
    'Record or import audio in Sample Lab and turn it into a sample Instrument; or build a graph in Sound Lab, save it and create a native Instrument from it (it plays synthesized live when its nodes qualify), or render it into a sample Instrument; then choose it here.',
    'Nothing is registered from this menu.']},
  'keyboard.transient-values': {title: 'Transient values', text: [
    'Live parameters of the graph Instrument. They play new notes at once and are saved nowhere; they lock while capturing.']},
  'keyboard.calibration': {title: 'Layout and calibration', text: [
    'A key is identified by its position code (KeyboardEvent.code), a host position rather than the switch: switches that send the same code cannot be told apart, and a character printed by a German or other host layout is not the code.',
    'A keymap saved by Vial (.vil) binds every switch from its matrix cell on the chosen layer.']},
  'keyboard.recording': {title: 'Capturing', text: ['Recording what you play in this page; nothing is written until you add the notes.']},
  'keyboard.sound-state': {title: 'Sound state', text: ['Ready when the chosen Instrument can play at once; Live while its sound is being prepared in this page.']},
  'capture.written': {title: 'What a capture writes', text: [
    'Written: each note’s key, start, length and velocity. The listed details cannot be represented in a Pattern and are left out.']},
  'capture.variations': {title: 'Realizations', text: [
    'A variation plays the current notes with another Instrument; it never changes the notes or the capture. Live reconstructions render in this page and follow edits; an offline realization is rendered by Core on request, within its length and note limits.',
    'Octave and dynamics are preview settings that Add to Studio writes into the notes.']},
  'instrument.offline-audition': {title: 'Offline audition', text: ['Rendered before playback, not real-time. Choose a gesture, then a key.']},

  'lab.lanes': {title: 'Lanes', text: [
    'The chosen source becomes the original lane; edits and transformations appear as lanes below it on one time ruler.',
    'Lanes, edits and previews live in this page: they survive switching project or workspace, and reloading or closing the page discards them (Mia asks first).',
    'Keep, Save and Add to Studio are the only actions that write.',
    'Start with sound: record a short whistle or hum, import an authorized file, or choose registered audio as the source. The inspector then shows the selected lane.']},
  'lab.import': {title: 'Import a recording', text: [
    'Registers an authorized local audio file. The original bytes are kept unchanged with their rights declaration; Mia works on a PCM copy.']},
  'lab.keep-edits': {title: 'Keep the edits', text: [
    'To keep the edited sequence, keep the take: the Keep form names the edited sequence, and Mia saves the original take and a Sample made from these edits.']},
  'lab.save-sequence': {title: 'Save as Sample', text: [
    'Saving makes a new immutable Sample from this Recording and the exact slice order, gaps and fades; the Recording stays unchanged and these edits stay editable here.']},
  'lab.edge-fade': {title: 'Edge fades', text: [
    'Each slice edge that is not a seamless continuation fades over this time to avoid clicks. The source regions stay exact; the fade belongs to the edited sequence.']},
  'lab.local-variation': {title: 'Page-local variation', text: [
    'A quick variation made in the page from audio that is not kept. It is for listening and comparing; keep the take and use a Core recipe to save a transformation.']},
  'lab.local-preview': {title: 'Preview as new lane', text: ['Gain, fades and playback rate, computed in the page. Playback rate changes pitch and length together.']},
  'lab.recipe': {title: 'Core recipe', text: [
    'Runs an existing Core recipe on this audio without saving. The result appears as a lane below and continues the lane’s own recipe; Save as Sample keeps it.']},
  'lab.save-lane': {title: 'Save lane as Sample', text: [
    'Saving runs the same recipe again in Core and registers an immutable Sample that pins its source and every step.']},
  'lab.lane-monitor': {title: 'Lane monitor', text: [
    'Heard when the monitor plays All lanes. Temporary listening only: it changes nothing in the lane, Save or Add to Studio.']},
  'lab.adjust-variation': {title: 'Adjust variation', text: [
    'Recomputed on this device from the audio the variation was made from. While All lanes loops, only this lane changes.']},
  'lab.melody-route': {title: 'Audio to Melody', text: [
    'Turns one whistled or hummed line into proposed notes in a lane below, on this device. Nothing is written until you add the notes to Studio.']},
  'lab.melody-transcribing': {title: 'Transcribing', text: ['Nothing is written. The page stays usable while the worker runs.']},
  'lab.melody-audition': {title: 'Melody audition', text: [
    'Without an Instrument the melody plays as a plain tone on this device, for checking pitch and timing. Choose an Instrument to hear it played by that Instrument; Core renders it offline.',
    'Octave and dynamics apply to this audition and to Add to Studio. The notes, their timing and confidence stay unchanged.']},
  'lab.melody-timing': {title: 'Prepare notes', text: [
    'Performed timing keeps the timing you played, converted through the project’s tempo from the insertion point. Snapping is optional.']},
  'lab.pyin': {title: 'Detailed acoustic analysis', text: [
    'The heavier Core analysis of the kept Recording: pitch contour, note candidates, onsets, tempo and key estimates, and a transcription Proposal. It runs on the original (or its selected range) only.']},
  'lab.make-instrument': {title: 'Make a sampled Instrument', text: [
    'A chromatic Instrument plays melodies; Audio to Melody notes can then be added to a Track that uses it.']},

  'soundlab.canvas': {title: 'Graph canvas', text: ['The nodes of the sound graph and their connections. Drag a node to arrange it; layout is never part of the acoustic revision.'], see: ['soundlab.legend']},
  'soundlab.legend': {title: 'Line legend', text: ['How the line and outline styles of the graph read: the kind of signal a connection carries and the scope a node runs in.']},
  'soundlab.preview': {title: 'Preview', text: [
    'An offline preview, rendered before playback (not real-time): for a native Instrument, one note, key 60 at velocity 100, held for half the duration.']},
  'soundlab.native-instrument': {title: 'Native Instrument', text: [
    'The Instrument pins this exact revision. Later graph revisions change it only when you select them.']},
  'library.matrix': {title: 'Matrix', text: [
    'Authored morphology against frequency bands containing at least 20% of measured power. A sound can appear in several cells.']},
  'vocal.shared-lyrics': {title: 'Shared lyrics', text: ['Editing a shared lyric affects every phrase that uses it.']},
  'vocal.voices': {title: 'Voices', text: ['Choose a voice from the local Voice Library to add an independent performer.']},

  'academy.path': {title: 'Lesson path', text: [
    'One path from top to bottom: each numbered stage holds numbered lessons, the most basic first, and each builds on the ones above it. The marked lesson is the next one you have not finished.',
    'Nothing is locked, so you can start any lesson. Titles marked Not written yet show where the path goes next. At the end of a lesson, Next opens the one after it.'], see: ['academy.method', 'academy.lesson']},
  'academy.method': {title: 'How lessons work', text: [
    'Every lesson starts with sound: listen, guess, try it yourself, then learn the words. After that you play or rebuild it with less and less help, and make something of your own.',
    'Keys are named by their step from home (1–8) first and their letter name second. Progress stays in this browser; nothing here touches a project.']},
  'academy.sound': {title: 'Sound lessons', text: [
    'Each sound lesson teaches one idea in the same order: hear it, predict what will change, move a control and watch the picture change with the sound, name it, rebuild a target by ear, then make your own.',
    'In the rebuild step the picture is shown for the first target, shown after you check the second and hidden for the last, so the ear takes over. A sound you keep appears in the Lab under From lessons.'],
    see: ['academy.method', 'lab.kept', 'academy.rhythm']},
  'academy.rhythm': {title: 'Rhythm lessons', text: [
    'Rhythm lessons use the ring of the Beat Maker: one round is one bar, the hand is the time and every point is a step. The row under it shows the same bar from left to right, or six seconds of time.',
    'Tap a point to add or take away a stroke while the beat runs; with the keyboard, arrows move between points and Enter changes one. When you rebuild a target, your own beat stays visible and the target fades: shown, shown after a check, then by ear only. A beat you keep appears in the Lab under From lessons.'],
    see: ['academy.sound', 'lab.kept', 'beats.terms']},
  'academy.piece': {title: 'Melody and piece lessons', text: [
    'The ladder shows pitch upwards and time to the right. Tap a place to put a note there and tap it again to take it away; with the keyboard, arrows move and Enter changes. The highlighted rung is home, and the numbers count steps from it.',
    'Lanes show the layers of a piece one below the other; the height picture puts all of them on one scale from low to high. A piece you keep appears in the Lab under From lessons.'],
    see: ['academy.path', 'academy.sound', 'lab.kept']},
  'academy.lesson': {title: 'Lesson', text: ['A lesson on the path: its number, its steps, what you use in it and your progress.'], see: ['academy.path']},
  'academy.practice': {title: 'Practice', text: ['Short review sessions drawn from what you learned, spaced over days.']},
  'academy.progress': {title: 'Progress', text: ['Export saves this browser’s Academy progress to a file; Import replaces it from such a file (asked first); Clear removes it.']},
  'academy.keyboard': {title: 'Lesson keyboard', text: [
    'The playable keyboard of the lesson. Marks show what sounds in a demonstration, what to play now and whether you played it.'], see: ['academy.legend', 'academy.tonal-axis']},
  'academy.keys': {title: 'Keyboard lessons', text: [
    'Hands and pitch, steps and scales, and chords are played on the lesson keyboard. The ladder shows pitch as height, so a wider distance is a taller gap; the highlighted rung is home and lit rungs are sounding now. The waves show the same notes as movement of the air.',
    'Each lesson lets you hear an idea, guess, change it yourself and learn its words, then asks you to play it with fewer and fewer hints. In the last step you play a phrase of your own; a phrase you keep appears in the Lab under From lessons.'],
    see: ['academy.method', 'academy.keyboard', 'lab.kept']},
  'academy.legend': {title: 'Marks', text: ['What each mark on the lesson keyboard means.']},
  'academy.tonal-axis': {title: 'Tonal Axis', text: ['The lesson’s notes on one pitch line, drawn from the same state as the keyboard.']},
  'academy.status': {title: 'Lesson status', text: ['What the lesson heard you play, and what comes next.']},
});

export const TARGETS = Object.freeze([
  ['#docs-toggle', 'header.docs'],
  ['.performance-menu form', 'performance.create'],
  ['#sort', 'library.filters'],
  ['[data-action=browse-sounds]', 'destination.library'],
  ['.kb-sound-pop', 'keyboard.instrument'],
  ['p[role=status]', 'notice'],
  ['[data-action=understanding][data-value=realization]', 'understanding.realization'],
  ['[data-action=understanding][data-value=evidence]', 'understanding.evidence'],
  ['[data-action=understanding][data-value=annotations]', 'understanding.annotations'],
  ['[data-action=understanding][data-value=storage]', 'understanding.storage'],
  ['[data-graph-action=duplicate], [data-graph-action=remove], [data-graph-form=expose]', 'soundlab.node'],
  ['[data-graph-form=add], [data-graph-form=connect], [data-graph-action=remove-wire], .graph-workbench details > summary', 'soundlab.nodes'],
  ['#notice', 'notice'],
  ['#project-search', 'projects.search'],
  ['#project-sort', 'projects.sort'],
  ['[data-action=open-studio]', 'projects.open-studio'],
  ['[data-action=open-project]', 'projects.details'],
  ['.project-tile-head .badge', 'studio.render-state'],
  ['#query', 'library.search'],
  ['.library-filters', 'library.filters'],
  ['[data-action=play]', 'library.audition'],
  ['[data-action=select]', 'library.inspect'],
  ['[data-action=resource-kind]', 'library.kind'],
  ['[data-kb=toggle], [data-ac=toggle]', 'keyboard.musical-keys'],
  ['[data-kb=panic], [data-ac=panic]', 'keyboard.panic'],
  ['.kb-sound > summary, [data-kb=sound]', 'keyboard.instrument'],
  ['[data-kb=capture-start]', 'keyboard.capture'],
  ['.kb-perform', 'keyboard.perform'],
  ['.kb-chords', 'keyboard.chords'],
  ['.kb-register', 'keyboard.register'],
  ['.kb-tonal', 'keyboard.tonal'],
  ['.kb-status', 'keyboard.status'],
  ['.kb-zoom', 'keyboard.size'],
  ['[data-kb=side]', 'keyboard.sides'],
  ['[data-kb-sound]', 'keyboard.sound-facts'],
  ['.graph-instruments > summary, [data-action=graph-library]', 'studio.instruments'],
  ['.vocal-form', 'vocal.lyrics-form'],
  ['.production-menu form', 'production.create'],
  ['.section-append form', 'studio.append-section'],
  ['.ab-compare', 'review.compare'],
  ['.graph-head-row', 'soundlab.save'],
  ['.graph-head > .tools:first-child', 'soundlab.graph-source'],
  ['[data-compose-form=pattern_create]', 'studio.create-pattern'],
  ['.graph-parameter', 'soundlab.node'],
  ['.graph-preview .tools', 'soundlab.validate'],
  ['.lab-field', 'lab.source'],
  ['.lab-record-slot', 'lab.record'],
  ['[data-lab=import]', 'lab.import'],
  ['[data-lab=transform]', 'lab.transform'],
  ['[data-lab=save]', 'lab.save'],
  ['[data-lab=studio]', 'lab.studio'],
  ['.masters-empty [data-action=studio-open]', 'masters.review'],
  ['[data-ac=practise], [data-ac=practise-due]', 'academy.practise'],
  ['[data-ac=continue-path]', 'academy.path'],
  ['[data-ac-pictures], .ps-figure, [data-ac-phrase], [data-ac-controls], [data-ac-terms], [data-ac=shape], [data-ac=keep], [data-ac=play-phrase], [data-ac=clear-phrase], [data-ac=play-picture]', 'academy.keys'],
  ['#nav-toggle', 'header.nav'],
  ['#nav [data-value=Projects]', 'destination.projects'],
  ['#nav [data-value=Studio]', 'destination.studio'],
  ['#nav [data-value=Library]', 'destination.library'],
  ['#nav [data-value=Lab]', 'destination.lab'],
  ['#nav [data-value=Academy]', 'destination.academy'],
  ['#nav [data-value=Masters]', 'destination.masters'],
  ['.app-header .brand', 'header.brand'],
  ['#context', 'header.context'],
  ['#new-project', 'header.new-project'],
  ['#local-status', 'header.local-status'],
  ['#theme-toggle', 'header.theme'],
  ['#inspector-toggle', 'header.inspector'],
  ['.workspace-tabs', 'workspace.tabs'],
  ['.workspace-bar h1', '@destination'],
  ['#project', 'project.select'],
  ['.song-transport-controls', 'song.transport'],
  ['#song-position', 'song.transport'],
  ['#song-clock', 'song.transport'],
  ['.song-meta', 'song.transport'],
  ['#song-state', 'song.transport'],
  ['.song-places', 'song.places'],
  ['#song-mark-flag', 'song.places'],
  ['.song-range', 'song.range'],
  ['.song-range-edge', 'song.range'],
  ['#song-source', 'song.source'],
  ['#song-monitor', 'song.source'],
  ['.song-mix', 'song.mix'],
  ['.song-record', 'song.record'],
  ['[data-overdub-song-loop]', 'dock.record'],
  ['[data-live-mix]', 'song.mix'],
  ['#playback-kind', 'transport.kind'],
  ['#playing', 'transport.playing'],
  ['#transport-controls', 'transport.controls'],
  ['#seek', 'transport.seek'],
  ['#current-time', 'transport.time'],
  ['#total-time', 'transport.time'],
  ['#monitor', 'transport.waveform'],
  ['.transport .volume', 'transport.volume'],
  ['button.track-head', 'studio.track'],
  ['.track-mix, #track-mix', 'studio.track-mix'],
  ['[data-action=track-monitor]', 'studio.track-monitor'],
  ['[data-action=track-arm]', 'studio.track-arm'],
  ['.track-level', 'studio.track-level'],
  ['#mixer-toggle, .mixer-dock > .section-heading, .mixer-dock-status', 'studio.mixer'],
  ['#review-toggle, .review-section > summary', 'studio.review'],
  ['[data-action=inspector-view]', 'studio.inspector-view'],
  ['.level-row .track-head, .level-lane', 'studio.render-level'],
  ['.render-state', 'studio.render-state'],
  ['.toolbar-group', 'studio.arrangement-tools'],
  ['.ruler-row .track-head', 'studio.ruler'],
  ['.section-row .track-head, .section-marker, [data-command=jump_section]', 'studio.section'],
  ['.tempo-point', 'time.tempo'],
  ['.meter-point', 'time.meter'],
  ['.time-row .track-head', 'time.tempo'],
  ['.clipboard-tools, .clip-menu', 'studio.copy'],
  ['.selection-tools, .music-block[data-group]', 'studio.select'],
  ['.music-block > .musical-edge', 'studio.repeat'],
  ['.music-block', 'studio.clip'],
  ['.section-index > summary, .section-append > summary', 'studio.sections-index'],
  ['#follow-playhead', 'studio.follow'],
  ['#playhead-status', 'studio.playhead'],
  ['[data-command=toggle_time]', 'studio.ruler'],
  ['[data-command=composition_undo], [data-command=composition_redo]', 'studio.undo'],
  ['[data-overdub=record], [data-overdub=stop], [name=overdub-loop]', 'dock.record'],
  ['#shortcut-sheet .shortcut-row, #shortcut-search', 'shortcuts'],
  ['#compose-snap, #compose-roll-snap', 'studio.snap'],
  ['#resources-toggle', 'studio.resources'],
  ['#sample-toggle, #sample-dock', 'studio.sample-lab'],
  ['#tool-row', 'studio.tools'],
  ['#editor-toggle, #detail-dock > .section-heading [data-action=panel]', 'studio.detail-editor'],
  ['#detail-subject', 'studio.edit-in-place'],
  ['[data-action=arrangement-create], .create-lane, .create-menu-where', 'studio.create'],
  ['[data-create-tool=microphone]', 'studio.create-voice'],
  ['[data-create-tool=keyboard]', 'studio.create-lynxtone'],
  ['[data-create-tool=beats]', 'studio.create-beats'],
  ['[data-action=creative-dock][data-value=keyboard]', 'dock.keyboard'],
  ['[data-action=creative-dock][data-value=microphone]', 'dock.microphone'],
  ['[data-action=understanding][data-value=overlay]', 'understanding.overlay'],
  ['[data-disclosure^=understanding] > summary', 'understanding.panel'],
  ['.performance-menu > summary', 'performance.select'],
  ['.production-menu > summary', 'production.select'],
  ['#arrangement-ruler', 'studio.ruler'],
  ['.playhead-handle', 'studio.playhead'],
  ['[data-action=render-project]', 'studio.render'],
  ['.context-revision', 'studio.revision'],
  ['#context-actions .badge', 'studio.render-state'],
  ['[data-command^=jump_], [data-command^=zoom_], [data-command=fit]', 'studio.timeline-tools'],
  ['[id=add-sound]', 'studio.add-sampler-track'],
  ['#sampler-tuning', 'studio.chromatic-reference'],
  ['[data-kb=commit], [data-melody=commit]', 'studio.add-notes'],
  ['.piano-roll[data-editable=true]', 'pattern.roll'],
  ['[data-command^=roll_], [data-command^=pitch_]', 'pattern.roll-tools'],
  ['[data-compose-form=tempo_point_set]', 'time.tempo'],
  ['[data-compose-form=meter_point_set]', 'time.meter'],
  ['#performance-select', 'performance.select'],
  ['[data-parameter="dynamics.curve"]', 'performance.level-shape'],
  ['.curve-edit > summary', 'performance.curve'],
  ['.proposal-request', 'performance.suggest'],
  ['#production-select', 'production.select'],
  ['.strip-meter', 'production.meter'],
  ['.strip-fader', 'production.fader'],
  ['.strip-inserts', 'production.inserts'],
  ['.mixer-pending', 'production.staged'],
  ['[data-value=intel-measure]', 'production.measure'],
  ['.production-activity > summary', 'production.jobs'],
  ['.job-dot', 'production.jobs'],
  ['.facts .measured', 'review.measurements'],
  ['[data-action=understanding][data-value=analyse]', 'understanding.analyse'],
  ['[data-understanding-form=proposal]', 'understanding.alternatives'],
  ['[data-understanding-form=harmonize], [data-understanding-form=bass]', 'understanding.harmonize-bass'],
  ['.transcribe-form', 'acoustic.transcribe'],
  ['[data-dock=mic-listen]', 'dock.listen'],
  ['[data-voice-wave], [data-voice-status], [data-dock=voice-side], [data-dock=voice-stop], [data-dock=voice-record]', 'dock.voice-take'],
  ['[data-dock=collapse], [data-dock=close]', 'dock.frame'],
  ['.dock-insert input, .dock-insert output, .dock-insert button', 'dock.insertion'],
  ['[data-dock=expand][data-tool=keyboard]', 'dock.full-keyboard'],
  ['[data-dock=focus], [data-dock=reset-size], [data-resize]', 'dock.layout'],
  ['[data-action=creative-dock][data-value=beats]', 'dock.beats'],
  ['[data-tool-input=beats]', 'beats.input'],
  ['[data-tool-input=bass]', 'bass.input'],
  ['.bass-add', 'bass.add'],
  ['[data-action=creative-dock][data-value=bass]', 'dock.bass'],
  ['.beat-step, [data-beat-circle]', 'beats.circle'],
  ['[data-beat=stroke]', 'beats.stroke'],
  ['[data-beat=tool], [data-beat=step-undo], [data-beat=step-redo], [data-beat-draws]', 'beats.draw'],
  ['[data-beat-step-position]', 'beats.position'],
  ['[data-beat=placement], [data-beat=step-home], [data-beat-step-offset], [data-beat-step-slid]', 'beats.placement'],
  ['[data-beat-part-details], [data-beat=details]', 'beats.rings'],
  ['[data-beat-step-inspector]', 'beats.step'],
  ['.beat-ring-row, [data-beat=add-ring]', 'beats.rings'],
  ['[data-beat-settings-ring], [data-beat=solo], [data-beat=mute], [data-beat=duplicate], [data-beat=clear], [data-beat=remove]', 'beats.settings'],
  ['[data-beat=preset]', 'beats.presets'],
  ['[data-glyph-select=beat-sound]', 'beats.sound'],
  ['[data-beat=shape], [data-beat-shape]', 'beats.shape'],
  ['[data-beat=compare], [data-beat-compare]', 'beats.compare'],
  ['[data-beat=patterns], [data-beat-patterns], [data-beat=pattern-undo]', 'beats.patterns'],
  ['[data-beat=division]', 'beats.division'],
  ['[data-beat=play], [data-beat=stop], [data-beat-where]', 'beats.play'],
  ['[name=beat-bars]', 'beats.bars'],
  ['.beat-song', 'beats.song'],
  ['[data-beat=add], [data-beat-arrange], [data-glyph-select=beat-track], [name=beat-repeats], [data-beat-reach], [data-beat-state], [data-beat-missing], [data-beat-blocked], [data-beat=undo]', 'beats.add'],
  ['[data-beat=update], [data-beat=edit-stop], [name=beat-everywhere], [data-action=beat-edit]', 'beats.edit'],
  ['[data-take-form=keep]', 'take.keep'],
  ['.kb-take-modes', 'capture.edit'],
  ['[data-take=hear]', 'capture.hear'],
  ['[data-take-add]', 'capture.add'],
  ['.kb-params', 'keyboard.transient-values'],
  ['[data-kb-diagnostics] > summary', 'keyboard.calibration'],
  ['[data-kb-recording]', 'keyboard.recording'],
  ['[data-kb-sound-state]', 'keyboard.sound-state'],
  ['.kb-variation-list', 'capture.variations'],
  ['.native-keyboard', 'instrument.offline-audition'],
  ['[data-sample-form=import]', 'lab.import'],
  ['[data-sample-form=save-sequence]', 'lab.save-sequence'],
  ['[data-sample-form=fade]', 'lab.edge-fade'],
  ['[data-sample-form=variation]', 'lab.local-preview'],
  ['[data-sample-form=save-lane]', 'lab.save-lane'],
  ['.lab-monitor-controls', 'lab.lane-monitor'],
  ['[data-sample-form=adjust-variation]', 'lab.adjust-variation'],
  ['[data-melody-progress]', 'lab.melody-transcribing'],
  ['[data-lab=melody-variation]', 'lab.melody-audition'],
  ['.melody-place', 'lab.melody-timing'],
  ['[data-lab=run-evidence]', 'lab.pyin'],
  ['[data-sample-form=instrument]', 'lab.make-instrument'],
  ['.graph-legend', 'soundlab.legend'],
  ['[data-action=load-vocal-voices]', 'vocal.voices'],
  ['.matrix', 'library.matrix'],
  ['[data-ac-lesson]', 'academy.lesson'],
  ['.ac-planned', 'academy.path'],
  ['.pp-figure, [data-as=rungs], [data-as=layers], [data-as=chords], [data-as=bass]', 'academy.piece'],
  ['.rp-figure, .rp-circle', 'academy.rhythm'],
  ['[data-as-step]', 'academy.method'],
  ['.kept-sounds', 'lab.kept'],
  ['.ac-practice-line', 'academy.practice'],
  ['[data-ac=export], [data-ac=import], [data-ac=clear]', 'academy.progress'],
  ['[data-ac-surface]', 'academy.keyboard'],
  ['.ac-legend', 'academy.legend'],
  ['[data-ac-axis]', 'academy.tonal-axis'],
  ['[data-ac-status]', 'academy.status'],
  ['.kb-surface:not([data-ac-surface])', 'keyboard.surface'],
  ['[data-kb-axis]:not([data-ac-axis])', 'keyboard.tonal-axis'],
]);

export const AREAS = Object.freeze([
  ['.transport', 'transport'],
  ['.arrangement-grid, #arrangement-scroll', 'studio.arrangement'],
  ['.review-inspector', 'studio.review'],
  ['#keyboard-inspector', 'keyboard.profile'],
  ['#inspector', 'studio.inspector'],
  ['#resource-panel', 'studio.resources'],
  ['.production-mixer', 'production.mixer'],
  ['.stem-monitor', 'stems.monitor'],
  ['.acoustic-evidence', 'acoustic.analysis'],
  ['[data-lab-timeline]', 'lab.lanes'],
  ['.graph-center', 'soundlab.canvas'],
  ['[data-beat-maker]', 'dock.beats'],
  ['[data-bass-loop]', 'dock.bass'],
]);

export function docEntry(id) {
  const entry = DOCS[id] || DOCS['docs-mode'];
  return {title: entry.title, text: [].concat(entry.text), see: entry.see || []};
}
