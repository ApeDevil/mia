import {drawClipWaveforms, mountSampleLab} from "/sample-lab.js";
import {graphInstrumentAsset, instrumentControls, instrumentRequest} from "/graph-instrument-ui.js";
import {createSoundLab} from "/sound-lab.js";
import {loadStemSet, monitorMarkup} from "/stem-monitor.js";
import {vocalPayload, vocalPhrase, vocalWorkbench} from "/vocal-editor.js";
import {setupStudioGestures} from "/studio-gestures.js";
import {createClipMenu} from "/clip-menu.js";
import {createCompositionEditor} from "/composition.js";
import {createUnderstanding} from "/understanding.js";
import {createPerformanceUI} from "/performance-ui.js";
import {createProductionUI, createABGraph} from "/production-ui.js";
import {decodeShared, fetchDecoded, pageContext, pageAudioReport} from "/page-audio.js";
import {$,escape,button,iconButton,iconOnly,viewTabs,workspaceBar,options,json,icon,preference,remember,theme,setTheme,familyClass,resizeHandle} from "/ui.js";
import {createTransport} from "/transport.js";
import {createProjectDialog} from "/new-project.js";
import {createPlayhead} from "/playhead.js";
import {audioClipPlacement, timeMap} from "/musical-time.js";
import {createKeyboardPanel} from "/keyboard-panel.js";
import {createCreativeDock} from "/creative-dock.js";
import {VOLUME, armState, isolate, levelFraction, mixChanged, monitorState, volumeOf} from "/mixing-model.js";
import {LAYOUT, arrangementShare, normalizeLayout, shareOf, sideAreas, stepValue, toolHeight, withFocus, withReset, withShare} from "/studio-layout.js";
import {createArrangementCreator, creationTargets} from "/arrangement-create.js";
import {PANEL_TABS, STUDIO_TOOLS, TAB_SEPARATOR, TOOL_TABS, heldTool, maximizedTool, readStudioRoute, shownTool, studioRouteParams, toolForSelection} from "/studio-model.js";
import {placedRhythm} from "/beat-maker-model.js";
import {clipEditor, clipSelector, clipTarget, editorSubject, selectedClip} from "/clip-editing.js";
import {KIND_OF_COMMAND, describe as describeSelection, keyOf} from "/clip-selection.js";
import {continueStrip,projectDirectory,projectDetails,projectSelect,mixer,reviewInspector} from "/workspace.js";
import {createReviewCredits} from "/review-credits.js";
import {beatLevels, inspectorView, levelPath, levelRow, renderState, selects, transportCue} from "/review-model.js";
import {createJobEvents} from "/job-events.js";
import {createDocsMode} from "/docs-mode.js";
import {installShortcuts, registerAction} from "/shortcuts.js";
import {createSongPlayer} from "/song-player.js";
import {barSpan, barsFrom, positionOf, rangeOf, rangeText, sourceOf, tempoText} from "/song-model.js";
import {createSongPlaces} from "/song-places.js";
import {resourceItems, resourcePlacement, resourcesMarkup} from "/studio-resources.js";
// SPDX-License-Identifier: GPL-3.0-or-later
const view=$('view'), inspector=$('inspector');
// Projects is the starting workspace; the former Home route resolves to it.
const destinations=[['Projects','folder'],['Studio','arrangement'],['Library','library'],['Lab','lab'],['Academy','academy'],['Masters','master']];
const tabs=destinations.map(([name])=>name);
const parentTab=tab=>['Atlas','Matrix'].includes(tab)?'Library':['Experiments','Construct','Sample'].includes(tab)?'Lab':tab;
const state={tab:'Projects',project:preference('recent-projects',[])[0]||null,recent:preference('recent-projects',[]),
  selected:null,query:'',morphology:'',kind:'sound-object',definition:'',sort:'name',band:'',x:'centroid',y:'attack',
  zoom:1,dx:0,dy:0,libraryView:'Grid',directoryFormat:preference('project-format','grid'),projectSort:'name',
  last:null,turn:0};
const session = fetch('/api/session').then(r=>r.json());
// Development identity, not a release number: the branch and commit of the running source.
// Where creative work is written: the artist workspace, never the application checkout.
const workspaceNote=location=>{
  if(!location)return '';
  if(!location.workspace)return `<p class="workspace-location warning" role="status">${escape(location.problem||'No creative workspace is configured.')}</p>`;
  const legacy=location.layout==='legacy-combined'?' · legacy combined layout: the workspace is the application checkout; migrate it to a separate folder':'';
  return `<p class="workspace-location quiet">Workspace <code>${escape(location.workspace)}</code>${legacy}</p>`;
};
session.then(({build,runtime,location})=>{ state.location=location; const environment=runtime?[runtime.execution,runtime.environment_digest?'environment '+runtime.environment_digest.slice(0,12):'',runtime.os||''].filter(Boolean).join(' · '):'';
  if(!build){$('app-version').textContent='source outside Git';$('app-version').title=environment+(location?'\nworkspace '+(location.workspace||'not configured'):'');return;}
  const label=(build.branch?build.branch+' @ ':'')+build.commit+(build.modified?' · modified':'')+(build.installed==='overlay'?' · installed by source overlay':'');
  const place=location?'\nworkspace '+(location.workspace||'not configured')+' ('+location.layout+')\napplication '+location.application:'';
  $('app-version').textContent=build.commit+(build.modified?'*':'')+(runtime&&runtime.execution!=='container'?' · '+runtime.execution:'')+(location&&location.layout==='legacy-combined'?' · legacy layout':''); $('app-version').title=label+(environment?'\n'+environment:'')+place; }).catch(()=>{});
const hz = n=>Number(n).toLocaleString('en',{maximumFractionDigits:1});
const audioURL = args => '/audio?'+new URLSearchParams(args);
const previewURL = take => audioURL(take.audio||{preview:take.key});
const previewRevision = sound => sound.applied_graph_revision||sound.revision;
const shapePreview = sound => state.last?.id===sound.id&&state.last.revision===previewRevision(sound)
  ?state.last.preview:sound.preview;
const metrics = p => p?`<div class="metrics"><span>Centroid</span><strong>${hz(p.centroid)} Hz</strong><span>Attack</span><strong>${Math.round(p.attack*1000)} ms</strong><span>Duration</span><strong>${p.duration.toFixed(2)} s</strong><span>RMS</span><strong>${(20*Math.log10(p.rms)).toFixed(1)} dBFS</strong><span>Persistence</span><strong>${Math.round(100*p.persistence)}%</strong></div>`:'<p class="quiet">Silent output has no measured profile.</p>';
const title = name=>workspaceBar({title:name});
const chart = (take, kind='waveform') => {
  if(!take?.profile?.[kind==='spectrogram'?'spectrogram_db':kind])return '';
  if (kind==='spectrogram') {
    const grid=take.profile.spectrogram_db;
    if(!grid)return '';
    return `<svg class="chart" viewBox="0 0 320 72" role="img" aria-label="Spectrogram, linear frequency and time">${grid.map((row,y)=>row.map((v,x)=>
      `<rect x="${x*320/row.length}" y="${69-y*3}" width="${320/row.length+.15}" height="3" class="heat" fill-opacity="${Math.max(.04,Math.min(1,(v+65)/65)).toFixed(2)}"/>`).join('')).join('')}</svg>`;
  }
  if (kind==='spectrum') {
    const points=take.profile.spectrum.map((v,i)=>`${i*3.35},${58-Math.max(0,55+10*Math.log10(Math.max(v,1e-12)))}`).join(' ');
    return `<svg class="chart" viewBox="0 0 320 60" role="img" aria-label="Log frequency power, 20 Hz to 20 kHz"><polyline class="trace" points="${points}" stroke-width="2"/></svg>`;
  }
  return `<svg class="chart" viewBox="0 0 320 48" role="img" aria-label="Peak envelope waveform"><path class="axis" d="M0 24H320"/><path d="${take.profile.waveform.map(([a,b],i)=>`M${i*2.5} ${24-a*70}V${24-b*70}`).join('')}" class="wave" stroke-width="1.7"/></svg>`;
};
// A bounded peak envelope (400 columns) of a decoded buffer for the A/B waveform comparison.
function envelope(buffer){
  const columns=400, step=Math.max(1,Math.floor(buffer.length/columns)), peaks=new Array(Math.ceil(buffer.length/step)).fill(0);
  for(let c=0;c<buffer.numberOfChannels;c++){const data=buffer.getChannelData(c);
    for(let i=0;i<data.length;i++){const v=Math.abs(data[i]);const k=(i/step)|0;if(v>peaks[k])peaks[k]=v;}}
  return {peaks:peaks.map(v=>Math.min(1,v)),seconds:buffer.duration};
}
function closeAB(){ab.graph?.close();ab.graph=null;ab.context=null;for(const item of ab.held.splice(0))item.release();}
async function op(operation, arguments_={}) {
  const {token}=await session;
  const response=await fetch('/api/operation',{method:'POST',headers:{'Content-Type':'application/json','X-Mia-Token':token},
    body:JSON.stringify({operation,arguments:arguments_})});
  const data=await response.json();
  if(!response.ok) throw Error(data.error);
  return data.result;
}
// Job state is pushed by the server (#83); a page that cannot open the stream reads it while a job is unfinished.
const jobEvents=createJobEvents(()=>op('jobs'));
function notice(text,error=false) {
  const box=$('notice')||view;
  const message=document.createElement('p'); message.className=error?'error':'muted';
  message.textContent=text; box.replaceChildren(message);
}
// One clock: the transport's audible seconds, placed on the arrangement through the Tempo Map by the playhead.
let playhead=null;
const transport=createTransport(notice,(context,seconds)=>{playhead?.follow(context,seconds);paintSongPosition(context,seconds);},updateMonitorMeters,releaseMonitor);
// The song from its current revision, live on the transport: no render, re-scheduled on every new revision.
const songPlayer=createSongPlayer({op,onChange:()=>{transport.refresh();paintSongBar();paintTrackControls();paintLiveMix();}});
globalThis.miaSongProbe=Object.freeze({report:()=>songPlayer.report(),log:()=>songPlayer.log(),signal:()=>songPlayer.signal,context:()=>songPlayer.context});
const songLive=()=>Boolean(state.detail)&&songPlayer.detail?.revision===state.detail.revision&&!['legacy','unsupported'].includes(songPlayer.status.state);
const songSource=()=>{const d=songPlayer.detail;return {kind:'Song',name:d.project.title,project:d.project.id,revision:d.project.revision,source:d.revision,identity:'live'};};
const holdsSong=()=>transport.holds(songPlayer.deck);
// The live song as the dock's tools see it: the Beat Maker joins it as a layer on its clock instead of taking the
// transport, so the accompaniment keeps playing in sync while a rhythm is tried at the insertion point.
const liveSong={
  live:detail=>songLive()&&songPlayer.detail?.revision===detail?.revision&&songPlayer.duration()>0,
  // A song with something to hear accompanies a recording; an empty one leaves the click to accompany it.
  recordable:detail=>liveSong.live(detail)&&songPlayer.status.state!=='empty',
  reason:()=>songPlayer.status.text||'',
  playing:()=>holdsSong()&&songPlayer.playing(),
  time:()=>songPlayer.time(),
  start:seconds=>cueSong(seconds,true),
  pause:()=>{if(holdsSong()&&transport.active())transport.toggle();paintSongBar();},
  addLayer:layer=>songPlayer.addLayer(layer),
  removeLayer:id=>songPlayer.removeLayer(id),
  relayer:()=>songPlayer.relayer(),
  hide:clips=>songPlayer.hide(clips),
  // Recording against the song (overdub.js): the song from `at` song seconds after a count-in, on the page's clock.
  context:()=>songPlayer.context,
  signal:()=>songPlayer.signal,
  duration:()=>songPlayer.duration(),
  seek:seconds=>{if(holdsSong())transport.jump(seconds);},
  playFrom:(at,count)=>{
    if(!songLive())return null;
    if(!holdsSong())transport.loadDeck(songPlayer.deck,songSource());
    if(songPlayer.playing())songPlayer.pause();
    const started=songPlayer.playFrom(at,count);
    transport.refresh();paintSongBar();
    return started;
  },
  metronome:()=>songPlayer.metronome,
  setMetronome:on=>{songPlayer.setMetronome(on);remember('song-click',Boolean(on));paintSongBar();dock.refreshStrip();},
  countIn:()=>songCountIn,
  setCountIn:bars=>{songCountIn=SONG_COUNT_IN.includes(Number(bars))?Number(bars):1;remember('song-count-in',songCountIn);paintSongBar();},
};
// The song transport's metronome and count-in: browser-local preferences, shared by every recording tool.
const SONG_COUNT_IN=[0,1,2];
let songCountIn=SONG_COUNT_IN.includes(preference('song-count-in',1))?preference('song-count-in',1):1;
songPlayer.setMetronome(Boolean(preference('song-click',false)));
// Previewing a Clip or a Track changes the live mix and what Play covers for a moment; Restore puts both back.
let preview=null;
function previewTrack(trackId,{range=null,label}={}){
  const p=state.detail?.project;
  if(!p||!songLive())return notice(songPlayer.status.text||'The song cannot play live.',true),false;
  if(preview?.project!==p.id)preview={project:p.id,monitor:songPlayer.monitor(),places:(({mode,range:r,loop})=>({mode,range:r,loop}))(places.of(p.id))};
  preview.label=label;
  songPlayer.setMonitor(isolate(songPlayer.monitor(),[trackId]));
  if(range){places.set(p.id,{range,mode:'selection',loop:true},'range');cueSong(timeMap(p).seconds(range.start),!liveSong.playing());}
  else if(!liveSong.playing())cueSong(null,true);
  notice(`Previewing ${label}: only its Track is heard${range?', looped':''}. Restore mix puts the mix${range?' and what Play covers':''} back.`);
  paintLiveMix();
  return true;
}
function restoreMix(){
  const p=state.detail?.project;
  if(!p)return false;
  const before=preview?.project===p.id?preview:null;
  preview=null;
  songPlayer.setMonitor(before?before.monitor:{});
  if(before)places.set(p.id,before.places,'range');
  notice(before?'Mix restored, and what Play covers.':'Mix restored: every Track plays as the song is written.');
  paintLiveMix();
  return true;
}
const liveTracks=p=>[...(p.tracks||[]),...(p.audio_tracks||[])];
function previewSelected(){
  const detail=state.detail, p=detail?.project, selected=composition.selection;
  if(!p)return false;
  if(preview?.project===p.id)return restoreMix();
  if(selected.project===p.id&&selected.context==='clip'&&selected.clip){
    const clip=p.clips?.find(c=>c.id===selected.clip);
    if(clip)return previewTrack(clip.track,{range:rangeOf(clip.start,clip.start+clip.duration,p.beats),label:`the Clip at bar ${timeMap(p).label(clip.start)}`});
  }
  if(selected.project===p.id&&selected.context==='audioClip'&&selected.audioClip){
    const clip=p.audio_clips?.find(c=>c.id===selected.audioClip);
    if(clip){const at=audioClipPlacement(clip,p);return previewTrack(clip.track,{range:rangeOf(at.start,at.start+at.duration,p.beats),label:`the Audio Clip at bar ${timeMap(p).label(at.start)}`});}
  }
  const track=selected.project===p.id&&selected.track&&liveTracks(p).find(t=>t.id===selected.track);
  if(track)return previewTrack(track.id,{label:track.name||track.id});
  notice('Select a Clip or a Track to preview it.',true);
  return false;
}
// Opens the revision Studio shows; a transport already playing the song follows it to the new revision.
function syncSong(detail){
  if(holdsSong()&&songPlayer.detail?.project.id!==detail.project.id)transport.release();
  songPlayer.load(detail);
  songPlayer.setRange(places.of(detail.project.id));
  if(holdsSong())transport.retag(songSource());
}
// The insertion point, the timeline selection and what Play covers: page-local places per project. The dock's
// drafts start at the same insertion point; the song player follows the selection and Loop at once.
const places=createSongPlaces({detail:()=>state.tab==='Studio'?state.detail:null,snap:()=>composition.selection.snap,shown:()=>dock.open,
  onChange:project=>{if(project!==state.detail?.project.id)return;dock.markMoved();songPlayer.setRange(places.of(project));paintSongBar();paintResources(state.detail);}});
globalThis.miaPlacesProbe=Object.freeze({of:project=>places.of(project??state.detail?.project.id),gesture:()=>places.gesture()});
// The arrangement beat being heard: the playhead's while it follows this revision, else the song's paused position.
function heardBeat(){
  const detail=state.detail;
  if(!detail)return undefined;
  const map=timeMap(detail.project);
  if(holdsSong()&&songPlayer.detail?.project.id===detail.project.id){
    const latency=transport.active()?(songPlayer.context.outputLatency||songPlayer.context.baseLatency||0):0;
    return map.beats(Math.max(0,songPlayer.time()-latency));
  }
  const beat=playhead?.beat(detail);
  return beat!==undefined?beat:songPlayer.detail?.project.id===detail.project.id?map.beats(songPlayer.time()):0;
}
// Marks the insertion point where the song is heard, on the Snap grid (exactly with Shift).
function markHere(exact=false){
  const beat=places.markAt(heardBeat(),{exact});
  if(beat==null)return false;
  notice(`Insertion point marked at bar ${timeMap(state.detail.project).label(beat)}.`);
  return true;
}
// The extent of the selected Clip, Audio Clip or Section, in beats, or null.
function selectedExtent(detail){
  const p=detail?.project, selected=composition.selection;
  if(!p||selected.project!==p.id)return null;
  if(selected.context==='clip'&&selected.clip){const clip=p.clips?.find(c=>c.id===selected.clip);if(clip)return rangeOf(clip.start,clip.start+clip.duration,p.beats);}
  if(selected.context==='audioClip'&&selected.audioClip){const clip=p.audio_clips?.find(c=>c.id===selected.audioClip);
    if(clip){const {start,duration}=audioClipPlacement(clip,p);return rangeOf(start,start+duration,p.beats);}}
  if(selected.context==='section'&&p.sections?.[selected.section])return rangeOf(p.sections[selected.section].start,p.sections[selected.section].end,p.beats);
  return null;
}
// A selection when none is set: the selected Clip or Section, else four bars from the insertion point (or the playhead).
function defaultRange(detail){
  const p=detail.project, mark=places.mark(p.id);
  return selectedExtent(detail)||barsFrom(timeMap(p),mark??heardBeat()??0,4,p.beats);
}
function setPlayMode(mode){
  const detail=state.detail;
  if(!detail)return false;
  const p=detail.project;
  let range=places.of(p.id).range&&rangeOf(places.of(p.id).range.start,places.of(p.id).range.end,p.beats);
  if(mode==='selection'&&!range){range=defaultRange(detail);if(!range){notice('The song is too short to select a passage.',true);return false;}places.setRange(p.id,range);}
  places.setMode(p.id,mode);
  // Choosing the selection while outside it moves the playhead to its start.
  if(mode==='selection'){
    const map=timeMap(p), at=map.beats(holdsSong()?songPlayer.time():transport.time());
    if(!transport.context()||holdsSong()){if(at<range.start-1e-6||at>=range.end-1e-6)cueSong(map.seconds(range.start));}
  }
  return true;
}
function toggleSongLoop(){
  const p=state.detail?.project;
  if(!p)return false;
  places.setLoop(p.id,!places.of(p.id).loop);
  notice(places.of(p.id).loop?`Loop on: ${places.of(p.id).mode==='selection'?rangeText(timeMap(p),places.of(p.id).range)+' repeat':'the song repeats'}.`:'Loop off.');
  return true;
}
function cueSong(seconds,autoplay=false){
  if(!songLive())return false;
  if(!holdsSong())transport.loadDeck(songPlayer.deck,songSource());
  if(seconds!=null)transport.jump(seconds);
  if(autoplay&&!transport.active())transport.toggle();
  paintSongBar();
  return true;
}
const cueArrangement=seconds=>cueSong(seconds)||cueRender(seconds);
// Cue a render of the open composition, paused at a position, when the ruler is clicked with nothing loaded:
// the current render, else the newest retained render (whose timing the playhead verifies before showing it).
function cueRender(seconds){
  const detail=state.detail, current=detail?.current_candidate;
  if(current){
    transport.load(current.name,audioURL({project:state.project,...(current.run?{archive:current.run}:{}),group:'Masters',name:current.name}),null,
      {kind:'Arrangement',project:state.project,revision:current.revision,source:current.source},false,{autoplay:false,at:seconds});
    return true;
  }
  const newest=detail?.newest_render;
  if(!newest)return false;
  transport.load(newest.name,audioURL({project:state.project,...(newest.run?{archive:newest.run}:{}),group:'Masters',name:newest.name}),null,
    {kind:'Arrangement',project:state.project,revision:newest.revision,source:newest.source},false,{autoplay:false,at:seconds});
  return true;
}
// Musical keyboard (#37): browser-local audition and capture; edits go through the same exact-revision Core batch.
const keyboardPanel=createKeyboardPanel({op,notice,refresh:()=>refreshStudio(),transport,revealInspector:()=>showStudioInspector('keyboard',{focus:false})});
let keptSounds=null;
const loadKeptSounds=()=>(keptSounds??=import('/kept-sounds-view.js').then(module=>{const created=module.createKeptSounds();globalThis.miaKeptSoundsProbe=created.probe;return created;}));
// The Academy (issue 108) loads with its first visit, so opening the app fetches none of its modules.
let academy=null;
const loadAcademy=()=>(academy??=import('/academy.js').then(module=>{const created=module.createAcademy({op});globalThis.miaAcademyProbe=created.probe;return created;}));
globalThis.miaKeyboardProbe=keyboardPanel.probe;
playhead=createPlayhead({transport,op,notice,cue:cueArrangement,claim:event=>places.pointerDown(event),cueable:()=>Boolean(state.detail?.newest_render),live:songLive,detail:()=>state.tab==='Studio'?state.detail:null,
  onTiming:()=>repaintLevel()});
// Arrangement's creative dock (#65): the Keyboard and the microphone below the arrangement, drafts at an insertion point.
const dock=createCreativeDock({op,token:session,keyboard:keyboardPanel,transport,places,live:liveSong,
  playheadBeat:detail=>detail?playhead.beat(detail):undefined,
  selectionStart:detail=>arrangementSelectionStart(detail),
  refresh:()=>refreshStudio(),
  // A voice take's route (#67): Sample Lab opens the take with the chosen pass selected for that transformation.
  expand:(tool,options={})=>tool==='keyboard'?fullKeyboard():(state.sampleSource=null,state.sampleIntent=options.route||null,navigate('Sample')),
  onLayout:()=>state.tab==='Studio'?renderWorkspace('Studio'):undefined,
  changed:()=>toolChanged(),
  closeEditor:()=>{if(panels.editor)togglePanel('editor');if(panels.mixer)togglePanel('mixer');},
  proportions:{focused:tool=>layout.focused===tool,focus:tool=>focusTool(tool,layout.focused!==tool),reset:tool=>resetProportion(tool)},
  // Playing along (#66) may use the stem set loaded in Review when it is current: its verified buffers, Mute, Solo and
  // levels move to the Keyboard's clock (the stem deck is then released by the transport).
  stems:{
    available:detail=>{const m=stemState.manifest;return stemState.deck&&m&&m.project===detail.project.id&&m.source===detail.revision?{name:m.title||'stems',revision:m.revision}:null;},
    take:detail=>{
      const m=stemState.manifest, deck=stemState.deck;
      if(!deck||!m||m.project!==detail.project.id||m.source!==detail.revision)return null;
      const taken={tracks:deck.tracks,settings:JSON.parse(JSON.stringify(stemState.settings)),name:m.title||'stems',revision:m.revision,source:m.source,bytes:deck.bytes};
      stemState.deck=null;stemState.loop=null;
      drawMonitorControls();
      return taken;
    }}});
globalThis.miaDockProbe=dock.probe;
// The start of the arrangement selection, as an insertion point: a Clip, an Audio Clip or a Section.
function arrangementSelectionStart(detail){
  const p=detail?.project, selected=composition.selection;
  if(!p||selected.project!==p.id)return null;
  if(selected.context==='clip'&&selected.clip){const clip=p.clips?.find(c=>c.id===selected.clip);if(clip)return {beat:clip.start,label:'the selected Clip'};}
  if(selected.context==='audioClip'&&selected.audioClip){const clip=p.audio_clips?.find(c=>c.id===selected.audioClip);
    if(clip)return {beat:clip.anchor==='time'?timeMap(p).beats(clip.start_seconds):clip.start,label:'the selected Audio Clip'};}
  if(selected.context==='section'&&p.sections?.[selected.section])return {beat:p.sections[selected.section].start,label:`Section ${p.sections[selected.section].name}`};
  return null;
}
// Read-only transport diagnostics for the browser checks (tests/browser/verify-playhead.cjs); nothing writes here.
globalThis.miaPlaybackProbe=Object.freeze({time:()=>transport.time(),active:()=>transport.active(),scrub:()=>transport.scrubState(),
  grains:()=>transport.scrubLog.length,log:()=>transport.scrubLog.slice(),decodedBytes:()=>transport.decodedBytes(),
  alignment:()=>playhead.alignment(),following:()=>playhead.following(),context:()=>transport.context()&&{...transport.context()},deck:()=>transport.deckProbe(),pageAudio:()=>pageAudioReport(),
  stems:()=>stemState.deck&&{project:stemState.manifest?.project,ids:stemState.deck.stems.map(item=>item.id),settings:JSON.parse(JSON.stringify(stemState.settings)),
    audible:Object.fromEntries(stemState.deck.stems.map(item=>[item.id,stemState.deck.audible(item.id)]))}});
const audition=(name,url,take=null)=>transport.load(name,url,take);
const graphLab=createSoundLab(op,notice,(name,take)=>audition(name,audioURL(take.audio),take.profile?take:null),chart,
  project=>{chooseProject(project);libraryCache.clear();}, async(project,id)=>{
    state.selected=await op('graph_sound_inspect',{project_id:project,sound_id:id});
    chooseProject(project);
    await actions['use-sound']();
  });
const repaintInspector=parent=>['Library','Lab'].includes(parent);
function showInspector() {
  // Sample Lab (#39) owns the inspector while it is open: it shows the selected lane.
  if(state.tab==='Sample')return;
  const s=state.selected;
  if(!s){inspector.innerHTML='<div class="inspector-label">Resource inspector</div>';return;}
  if(!s.preview){inspector.innerHTML=`<p class="eyebrow">Resource</p><h2>${escape(s.name)}</h2><p>${escape(s.engine||s.category||s.morphology)}</p>
    ${s.entity_type==='voice'?iconButton('send','Use voice in Studio','use-voice',s.id):''}<details><summary>Source and provenance</summary>${json(s)}</details>`;return;}
  const take=s.preview;
  inspector.innerHTML=`<p class="label">Sound object · ${escape(s.primitive)}</p><h2>${escape(s.name)}</h2>
  ${chart(take)}${metrics(take.profile)}<small>POWER SPECTRUM · 20 HZ–20 KHZ</small>${chart(take,'spectrum')}
  <div class="tools">${iconButton('play','Audition','audition-selected')}${iconButton('shape','Shape in Lab','nav','Lab')}</div>
  <div class="tools">${iconButton('send','Use in Studio','use-sound')}</div>
  <p class="muted">${escape(s.morphology)} · ${escape(s.rights)}${s.parent?' · derived from '+escape(s.parent):''}</p>
  <details><summary>Definition and provenance</summary><p>${escape(s.id)} · ${escape(take.engine)}</p><pre>${escape(take.source)}</pre>
  <p>Audio SHA-256</p><pre>${take.sha256}</pre></details>`;
}
async function select(id) {
  const found=state.items?.find(s=>s.id===id);
  state.selected=found?.primitive==='graph' && found.entity_type==='sound-object'
    ? await op('graph_sound_inspect',{sound_id:found.resource_id,project_id:found.project_id})
    : found && found.entity_type!=='sound-object' ? found : await op('sound',{sound_id:id});
  showInspector();
  for(const el of view.querySelectorAll('[data-sound]')) el.classList.toggle('selected',el.dataset.sound===id);
  for(const el of view.querySelectorAll('.point')) el.classList.toggle('selected',el.dataset.value===id);
}
let libraryRequest=0;
const libraryCache=new Map();
async function loadLibrary(turn=state.turn) {
  const request=++libraryRequest;
  const args={query:state.query,kind:state.kind,
    ...(state.kind==='sound-object'?{morphology:state.morphology,sort:state.sort,band:state.band===''?null:Number(state.band),
    measure:['Atlas','Matrix'].includes(state.tab),definition:state.definition,project_id:state.project}:{})};
  const key=JSON.stringify(args);
  let items=libraryCache.get(key);
  if(!items&&args.kind==='sound-object'){
    const other=libraryCache.get(JSON.stringify({...args,measure:!args.measure}));
    // A cached grid is also a complete measurement set when every sound has a preview.
    if(other&&(!args.measure||other.every(item=>item.preview)))items=other;
  }
  items??=await op('library',args);
  if(libraryCache.size>20)libraryCache.clear();
  libraryCache.set(key,items);
  if(turn!==state.turn||request!==libraryRequest)return;
  state.items=items;
  fillLibrary();
}
function libraryControls(views='') {
  // Views, search and sort stay in the toolbar; the three measurement filters share one Filters menu (#41).
  const more=state.kind==='sound-object'?`<details class="toolbar-menu library-filters"><summary title="Filters">${icon('shape')}<span class="label-text">Filters</span><span class="filter-count">${filterCount()}</span></summary>
    <div class="toolbar-popover" role="group" aria-label="Sound filters"><label>Definition <select id="definition" aria-label="Definition">${options([['','All'],['legacy','Legacy generator'],['graph','Sound Graph']],state.definition)}</select></label>
    <label>Morphology <select id="morphology">${options([['','All'],...['impulse','attack-decay','sustained','pulsating','swelling','evolving'].map(x=>[x,x])],state.morphology)}</select></label>
    <label>Energy band <select id="band">${options([['','All'],...['20–60','60–250','250–500','500–2k','2–4k','4–8k','8–20k'].map((x,i)=>[String(i),x+' Hz'])],state.band)}</select></label></div></details>
    <label>Sort <select id="sort">${options([['name','Name'],['centroid','Spectral centroid']],state.sort)}</select></label>`:'';
  return `<div class="tools library-controls" role="toolbar" aria-label="Library filters">${views}<label class="search-field"><span class="sr-only">Search resources</span>${icon('observe')}<input id="query" type="search" value="${escape(state.query)}" placeholder="Search name, tag, source"></label>${more}</div>`;
}
// The number of active measurement filters, shown on the Filters menu.
const filterCount=()=>{const n=[state.definition,state.morphology,state.band].filter(value=>value!=='').length;return n?`· ${n} active`:'';};
// The same entity keeps its family, glyph and name in every view.
function libraryKind(s){
  const type=s.entity_type||s.kind||'';
  if(/voice/.test(type))return {family:'voice',glyph:'sung',label:'Voice'};
  if(/instrument/.test(type))return {family:'sound',glyph:'instrument',label:'Instrument'};
  if(/graph/.test(type)||s.primitive==='graph')return {family:'sound',glyph:'graph',label:'Sound graph'};
  if(/recording|audio|sample/.test(type))return {family:'audio',glyph:'recording',label:'Recording'};
  if(/pattern/.test(type))return {family:'composition',glyph:'pattern',label:'Pattern'};
  return {family:'sound',glyph:'waves',label:'Sound Object'};
}
function soundCard(s) {
  if(s.entity_type==='voice'){
    const range=s.validated_pitch_midi?.join('–');
    return `<article class="card f-voice"><div class="card-kind"><span class="kind-chip">${icon('sung')}Voice</span></div><small>${escape(s.engine)} · ${escape(s.delivery.join(', '))} · ${escape(s.languages.join(', '))}</small>
      <h3>${escape(s.name)}</h3><p>${s.available?'Available':escape(s.availability_note)}</p>
      ${s.model_revision?`<p>Model ${escape(s.model_revision)}${range?` · tested MIDI bounds ${escape(range)}`:''}</p>`:''}
      <p>${escape(s.installation)}</p><p><a href="${escape(s.source)}" rel="noopener noreferrer">${escape(s.license)}</a>
      ${s.attribution?`<br>${escape(s.attribution)}`:''}</p>
      ${s.rights?`<p>${escape(s.rights.commercial_use)}</p>`:''}
      <div class="card-actions">${s.available?iconButton('play','Audition','voice-audition',s.id):''}${tool('inspect','Inspect '+s.name,'select',s.id)}</div></article>`;
  }
  const kind=libraryKind(s);
  return `<article class="card ${familyClass(kind.family)} ${s.id===state.selected?.id?'selected':''}" data-sound="${escape(s.id)}">
  <div class="card-kind"><span class="kind-chip">${icon(kind.glyph)}${escape(kind.label)}</span>${s.project_id?`<span class="owner-chip">${escape(s.project_id)}</span>`:'<span class="owner-chip">Shared</span>'}</div>
  <small>${escape(s.morphology||s.category||s.engine||'')}</small>
  <h3>${escape(s.name)}</h3>${s.preview?.profile?.waveform?chart(s.preview)+`<small>${hz(s.preview.profile.centroid)} Hz centroid</small><br>`:''}
  <div class="card-actions">${s.entity_type==='sound-object'?iconButton('play','Audition','play',s.id):''}${tool('inspect','Inspect '+s.name,'select',s.id)}</div></article>`;
}
// A compact icon-only tool keeps its accessible name and tooltip (zoom, undo and similar conventions).
const tool=(glyph,label,action,value='')=>iconOnly(glyph,label,`data-action="${action}" data-value="${escape(value)}"`);
const dimensions = {centroid:'Centroid · Hz',bandwidth:'Bandwidth · Hz',rolloff:'85% rolloff · Hz',
  attack:'Attack · s',persistence:'Persistence · ratio',duration:'Duration · s',flatness:'Spectral flatness'};
function atlas(items) {
  const log = k=>['centroid','bandwidth','rolloff'].includes(k);
  const valid = (s,k)=>Number.isFinite(s.preview?.profile?.[k])&&(!log(k)||s.preview.profile[k]>0);
  const shown = items.filter(s=>valid(s,state.x)&&valid(s,state.y));
  function bounds(key) {
    if(log(key))return [Math.log10(20),Math.log10(20000)];
    return [0,Math.max(.001,...shown.map(s=>s.preview.profile[key]))];
  }
  function fraction(key,v) {const [a,b]=bounds(key); return ((log(key)?Math.log10(v):v)-a)/(b-a);}
  function axis(key) {
    const [a,b]=bounds(key);
    return Array.from({length:6},(_,i)=>{const v=a+(b-a)*i/5;return log(key)?10**v:v;});
  }
  const posX = f=>60+(f-.5)*550*state.zoom+275+state.dx;
  const posY = f=>345-(f-.5)*285*state.zoom-142.5+state.dy;
  const gridX=axis(state.x).map(v=>{const x=posX(fraction(state.x,v));return x<60||x>610?'':`<path d="M${x} 60V345"/><text stroke="none" x="${x}" y="360" text-anchor="middle">${hz(v)}</text>`;}).join('');
  const gridY=axis(state.y).map(v=>{const y=posY(fraction(state.y,v));return y<60||y>345?'':`<path d="M60 ${y}H610"/><text stroke="none" x="54" y="${y+4}" text-anchor="end">${Number(v.toPrecision(3))}</text>`;}).join('');
  const dots=shown.map(s=>{const x=posX(fraction(state.x,s.preview.profile[state.x])), y=posY(fraction(state.y,s.preview.profile[state.y]));
    return x<60||x>610||y<60||y>345?'':`<circle class="point ${s.id===state.selected?.id?'selected':''}" tabindex="0" role="button" aria-label="${escape(s.name)}" data-action="select" data-value="${s.id}" cx="${x}" cy="${y}" r="6"><title>${escape(s.name)} · ${hz(s.preview.profile[state.x])}, ${hz(s.preview.profile[state.y])}</title></circle>`;}).join('');
  const selected=shown.find(s=>s.id===state.selected?.id);
  const neighbors=selected?shown.filter(s=>s!==selected).sort((a,b)=>dist(a)-dist(b)).slice(0,4):[];
  function dist(s){return [state.x,state.y].reduce((sum,k)=>sum+(fraction(k,s.preview.profile[k])-fraction(k,selected.preview.profile[k]))**2,0);}
  return `<div class="tools"><label>X <select id="axis-x">${options(Object.entries(dimensions),state.x)}</select></label>
  <label>Y <select id="axis-y">${options(Object.entries(dimensions),state.y)}</select></label><span class="toolbar-divider"></span>${tool('zoom-in','Zoom in','zoom','1.3')}${tool('zoom-out','Zoom out','zoom','0.77')}${tool('restart','Reset view','reset')}
  ${['Pan left:←:pan:-35','Pan right:→:pan:35','Pan up:↑:pan-y:-25','Pan down:↓:pan-y:25'].map(entry=>{const [name,arrow,action,value]=entry.split(':');
    return `<button type="button" class="icon-button" data-action="${action}" data-value="${value}" aria-label="${name}" title="${name}">${arrow}</button>`;}).join('')}</div>
  <div class="surface atlas"><svg id="atlas" viewBox="0 0 640 388" aria-label="Measured sound atlas"><g class="grid-lines" font-size="10" stroke-width=".6">${gridX}${gridY}</g>
  <text class="axis-label" x="60" y="43" font-size="12">${dimensions[state.y]}</text>
  <text class="axis-label" x="337" y="382" text-anchor="middle" font-size="12">${dimensions[state.x]}${log(state.x)?' · log':''}</text>${dots}</svg></div>
  <p class="muted">${shown.length} classified points · ${items.length-shown.length} unavailable for selected axes</p>
  ${neighbors.length?`<div class="tools"><span>Nearby</span>${neighbors.map(s=>button(escape(s.name),'select',s.id)).join('')}</div>`:''}`;
}
function matrix(items) {
  const groups=['impulse','attack-decay','sustained','pulsating','swelling','evolving'];
  const labels=['20–60','60–250','250–500','500–2k','2–4k','4–8k','8–20k'];
  return `<div class="matrix"><table><thead><tr><th>Morphology</th>${labels.map(x=>`<th>${x} Hz</th>`).join('')}</tr></thead><tbody>
  ${groups.map(g=>`<tr><th>${g}</th>${labels.map((_,i)=>`<td>${items.filter(s=>s.morphology===g&&s.preview?.profile?.band_energy[i]>=.2).map(s=>button(escape(s.name),'select',s.id)).join('')||'·'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function fillLibrary() {
  const target=$('library-content');if(!target)return;
  const items=state.items||[];
  target.innerHTML=state.tab==='Atlas'?atlas(items):state.tab==='Matrix'?matrix(items):
    items.length?`<div class="${state.libraryView==='List'?'library-list':'grid'}">${items.map(soundCard).join('')}</div>`:'<p>No resources match these filters.</p>';
}
function lab() {
  const s=state.selected;
  if(!s?.preview)return `<p class="empty">${iconButton('library','Browse sounds','browse-sounds','','primary')}</p>`;
  const take=shapePreview(s);
  const rows=Object.entries(s.parameter_schema).map(([key,r])=>{
    const value=take.parameters[key], log=r.scale==='log';
    const range=log?Math.log(value):value;
    return `<div class="param"><label for="parameter-${key}" title="${escape(r.description)}">${escape(r.label||key)} <small>${escape(r.unit)}</small></label>
    <input type="range" aria-label="${key} slider" data-param="${key}" data-log="${log}" min="${log?Math.log(r.min):r.min}" max="${log?Math.log(r.max):r.max}" step="any" value="${range}">
    <input id="parameter-${key}" name="${key}" type="number" min="${r.min}" max="${r.max}" step="${r.type==='integer'?1:'any'}" value="${value}"></div>`;
  }).join('');
  return `<p class="label">${s.primitive==='graph'?'Sound Graph · '+escape(previewRevision(s).slice(0,12)):escape(s.primitive)+' → low-pass → envelope and gain → audio'}</p><h2>${escape(s.name)}</h2>
  <div class="grid"><article class="surface"><h3>Source</h3>${chart(s.preview)}${metrics(s.preview.profile)}${iconButton('play','Play A','audition-selected')}</article>
  <article class="surface"><h3>Current preview</h3>${chart(take)}${chart(take,'spectrum')}${metrics(take.profile)}${iconButton('play','Play B','play-lab')}</article></div>
  <form id="parameters">${rows}<button>${icon('render')}<span class="label-text">Render preview</span></button></form>
  ${s.primitive==='graph'?'':`<form id="variant" class="tools"><label>Variant name <input name="name" required maxlength="100"></label><button>${icon('keep')}<span class="label-text">Save new variant</span></button></form>`}
  <details><summary>Rendered Faust source</summary><pre>${escape(take.source)}</pre></details>`;
}
function experimentCards(records) {
  return records.length?records.map(r=>`<section class="surface"><h2>${escape(r.source.name)} · ${escape(r.parameter)}</h2>
    <p class="muted">${escape(r.id)} · source ${escape(r.source.revision.slice(0,12))}</p><div class="grid">
    ${r.variants.map((v,i)=>`<article class="card"><h3>${escape(v.changes[r.parameter])}</h3>${chart(v.preview)}${chart(v.preview,'spectrogram')}${metrics(v.preview.profile)}${iconButton('play','Compare audio','experiment-play',r.id+':'+i)}</article>`).join('')}</div></section>`).join(''):'<p>No sweeps recorded yet.</p>';
}
const refreshStudio=kind=>{
  if(state.tab!=='Studio')return;
  if(kind==='selection')return renderStudioSelection();
  if(kind==='production'&&$('mixer-dock')&&state.production)return repaintMixer();
  return renderWorkspace('Studio');
};
function repaintMixer(){
  const body=view.querySelector('#mixer-dock .mixer-dock-body');
  if(!body||!state.detail||!state.production)return;
  const keep=body.scrollTop;
  body.innerHTML=fullMixer(state.detail,state.production);
  body.scrollTop=keep;
}
const understanding=createUnderstanding({escape,op,notice,redraw:refreshStudio,editor:()=>composition});
const reviewCredits=createReviewCredits({escape,op,notice,selected:()=>composition.selection.audioClip?{clip:composition.selection.audioClip}
  :composition.selection.track?{track:composition.selection.track}:null});
const performanceUI=createPerformanceUI({escape,op,notice,redraw:refreshStudio,editor:()=>composition});
const productionUI=createProductionUI({escape,op,notice,redraw:refreshStudio,listen:(name,query,source)=>transport.load(name,audioURL(query),null,source),jobEvents});
// A/B listening state is temporary and local to this page.
const ab={slots:[null,null],active:0,match:true,matchable:null,graph:null,context:null,buffers:[null,null],held:[]};
const creator=createArrangementCreator({currentDetail:()=>state.tab==='Studio'?state.detail:null,
  snap:()=>composition.selection.snap,begin:choice=>{toolOpener=creator.control;return dock.begin(choice);}});
const composition=createCompositionEditor({creation:creator,escape,op,notice,redraw:refreshStudio,current:()=>state.tab==='Studio'?state.detail:null,understanding,performance:performanceUI,production:productionUI,voices:()=>state.vocalVoices,vocalAudition:()=>state.vocalAudition,
  playhead,places,playbackBeat:detail=>playhead.beat(detail),draftLane:(detail,percent)=>dock.laneMarkup(detail,percent),
  renderControl:detail=>renderControl(detail),renderLevel:detail=>renderLevelRow(detail)});
createClipMenu({composition,currentDetail:()=>state.tab==='Studio'?state.detail:null,notice});
setupStudioGestures({composition,currentDetail:()=>state.tab==='Studio'?state.detail:null,notice,
  samples:()=>studioSamples.project===state.detail?.project.id?studioSamples.rows||[]:[],placeResource:(kind,id,at)=>placeResource(kind,id,at)});
let instrumentSelection={};
function studioInstruments(detail){
  if(detail.project.schema_version===1)return samplerForm(detail);
  return instrumentControls(detail,composition.selection.track,state.selected,instrumentSelection);
}
function instrumentAsset(id){
  const detail=state.detail;
  const asset=graphInstrumentAsset(detail,detail.project.instruments.find(item=>item.id===id));
  if(!asset)throw Error('Choose a graph sample instrument.');
  return asset;
}
function studioInspector(detail){
  const resize=resizeHandle('inspector');
  const track=detail.project.tracks.find(item=>item.id===composition.selection.track);
  const manage=detail.project.schema_version===2&&track&&!detail.protected
    ?iconButton('instrument','Manage Instrument','manage-instrument',track.instrument):'';
  const keyboard=dock.holdsKeyboard(), shown=inspectorView(inspectorShows,keyboard);
  const tabs=viewTabs([['selection','Selection','inspect'],['review','Review','review'],...(keyboard?[['keyboard','Keyboard','lynx']]:[])],shown,'inspector-view','Inspector');
  if(shown==='keyboard')return resize+`<div class="inspector-views">${tabs}</div><div id="keyboard-inspector" data-area="lynxtone"></div>`;
  if(shown!=='review')return resize+`<div class="inspector-views">${tabs}</div>`+composition.inspector(detail)+manage;
  const production=state.production?.project===detail.project.id?state.production:null;
  return resize+`<div class="inspector-views">${tabs}</div>`+(production?reviewInspector({detail,production,jobs:(state.jobs||[]).filter(job=>job.project===detail.project.id),
    jobRows,understanding:understanding.realization(detail)+understanding.evidencePanel(detail),credits:run=>reviewCredits.markup(detail,run),ab,state:renderState(detail,state.jobs||[]),open:reviewOpen})
    :'<p class="quiet review-loading">Reading the renders of this project…</p>');
}
let inspectorShows=inspectorView(preference('inspector-view','selection'),true);
const reviewShown=()=>state.tab==='Studio'&&inspectorShows==='review'&&!inspector.hidden;
const reviewOpen={};
document.addEventListener('toggle',event=>{const key=event.target?.dataset?.reviewSection;if(key)reviewOpen[key]=event.target.open;},true);
let inspectorOffersKeyboard=false;
function paintStudioInspector(detail){
  inspectorOffersKeyboard=dock.holdsKeyboard();
  if(sampleOwnsInspector&&panels.sample&&$('sample-dock'))return;
  inspector.innerHTML=studioInspector(detail);
  const keyboard=$('keyboard-inspector');
  if(keyboard)keyboardPanel.inspect(keyboard);
}
async function showStudioInspector(name,{focus=true}={}){
  releaseSampleLab();
  inspectorShows=inspectorView(name,dock.holdsKeyboard());
  remember('inspector-view',inspectorShows);
  if(inspector.hidden)togglePanel('inspector');
  $('review-toggle')?.setAttribute('aria-pressed',String(inspectorShows==='review'));
  if(inspectorShows==='review'&&state.production?.project!==state.detail?.project.id)return renderWorkspace('Studio');
  renderStudioSelection();
  if(focus)inspector.querySelector(`[data-action=inspector-view][data-value=${inspectorShows}]`)?.focus({preventScroll:true});
}
async function fullKeyboard(){
  if(!dock.holdsKeyboard())await dock.request('keyboard');
  if(layout.focused!=='keyboard')focusTool('keyboard',true);
  await showStudioInspector('keyboard',{focus:false});
}
async function openDetail(selector){
  if(!panels.editor)togglePanel('editor');
  const target=$('detail-content')?.querySelector(selector);
  target?.scrollIntoView({block:'nearest'});
  (target?.matches('input,select,textarea,button,summary')?target:target?.querySelector('input,select,textarea,button,summary'))?.focus({preventScroll:true});
}
// Addresses and links of the retired Studio views arrive at the place in the Arrangement that took their workflow over.
async function arrive(arrival){
  if(state.tab!=='Studio'||!state.detail)return;
  if(arrival==='keyboard')return fullKeyboard();
  if(layout.focused)focusTool(layout.focused,false);
  if(arrival==='mixer')return panels.mixer?undefined:togglePanel('mixer');
  if(arrival==='review')return showStudioInspector('review');
  if(arrival!=='editor')return;
  if($('resource-panel')?.hidden)togglePanel('resources');
  return actions['open-detail']();
}
function samplerForm(detail){
  const p=detail.project;
  const graph=state.selected?.primitive==='graph';
  const assets=new Set(detail.assets.filter(asset=>asset.origin_kind==='graph-sound').map(asset=>asset.id));
  const graphTracks=p.tracks.filter(track=>p.instruments.some(instrument=>
    instrument.id===track.instrument&&instrument.assets.some(id=>assets.has(id))));
  return p.schema_version===1&&!detail.protected?`<form id="add-sound" class="surface"><h3>Add sampler track</h3>
    <p>${escape(state.selected?.name||'No sound selected')}</p>
    ${graph&&graphTracks.length?`<label>Destination <select name="replace_track" aria-label="Sampler destination">
      ${options([['','Add new track'],...graphTracks.map(track=>[track.id,'Replace '+track.name])])}</select></label>`:''}
    <label id="sampler-notes">Note events<textarea name="notes">[{"beat":0,"duration":1,"pitch":60,"velocity":75}]</textarea></label>
    <p><label>Playback <select id="sampler-mode" name="sampler_mode">
      <option value="native">Native speed</option><option value="chromatic">Chromatic</option>
    </select></label></p>
    <fieldset id="sampler-tuning" hidden disabled>
      <legend>Chromatic reference</legend>
      <label>Root MIDI key <input type="number" name="root_key" min="0" max="127" step="1" required></label>
      <label>Tune (cents) <input type="number" name="tune_cents" min="-100" max="100" step="any" value="0" required></label>
    </fieldset>
    <button ${state.selected?.preview?'':'disabled'}>Add selected sound</button></form>`:'';
}
const panels={inspector:preference('inspector-collapsed',false),
  resources:preference('resources-open',false),editor:preference('detail-open',false),mixer:preference('mixer-open',false),
  sample:preference('sample-open',false),mixerExpanded:preference('mixer-expanded',false),maximized:preference('panel-maximized',null)};
for(const key of ['editor','sample'])if(panels[key]&&(panels.mixer||key==='editor'&&panels.sample))panels[key]=false;
const sizes={inspector:preference('inspector-width',LAYOUT.side.inspector.default),resources:preference('resources-width',LAYOUT.side.resources.default),editor:preference('editor-height',LAYOUT.side.editor.default),mixer:preference('mixer-height',LAYOUT.side.mixer.default),sample:preference('sample-height',LAYOUT.side.sample.default)};
const SIZE_KEYS={resources:'resources-width',inspector:'inspector-width',editor:'editor-height',mixer:'mixer-height',sample:'sample-height'};
const PANEL_KEYS={inspector:'inspector-collapsed',resources:'resources-open',editor:'detail-open',mixer:'mixer-open',sample:'sample-open'};
let layout=normalizeLayout(preference('studio-layout',null)), keptSide=null;
const saveLayout=()=>remember('studio-layout',layout);
const routeName=value=>value.toLowerCase();
function renderPanels() {
  const shell=document.querySelector('.shell');
  shell.style.setProperty('--inspector-width',sizes.inspector+'px');
  shell.style.setProperty('--resource-width',sizes.resources+'px');
  shell.style.setProperty('--editor-height',sizes.editor+'px');
  shell.style.setProperty('--mixer-height',sizes.mixer+'px');
  shell.style.setProperty('--sample-height',sizes.sample+'px');
  const relevant=['Studio','Projects','Library','Lab','Sample','Atlas','Matrix','Experiments'].includes(state.tab);
  const room=sideAreas(document.querySelector('.panels').clientWidth,{inspector:relevant&&!panels.inspector,resources:Boolean($('resource-panel'))&&panels.resources},sizes,keptSide);
  inspector.hidden=!room.inspector;
  $('inspector-toggle').hidden=!relevant;
  if($('resource-panel'))$('resource-panel').hidden=!room.resources;
  if($('detail-dock'))$('detail-dock').hidden=!panels.editor;
  if($('sample-dock'))$('sample-dock').hidden=!panels.sample;
  const centre=view.querySelector('.studio-center');
  centre?.classList.toggle('mixer-expanded',panels.mixer&&panels.mixerExpanded&&Boolean($('mixer-dock')));
  for(const key of ['editor','sample'])centre?.classList.toggle(`${key}-maximized`,panels[key]&&panels.maximized===key);
  for(const [toggle,area] of [[$('inspector-toggle'),'inspector'],[$('resources-toggle'),'resources']]){
    if(!toggle)continue;
    toggle.setAttribute('aria-expanded',String(room[area]));
    toggle.toggleAttribute('data-squeezed',room.squeezed.includes(area));
  }
  paintToolRow();
  $('review-toggle')?.setAttribute('aria-pressed',String(inspectorShows==='review'&&!inspector.hidden));
  fitStudioTool();
  describeSeparators();
}
function togglePanel(key) {
  const side=['inspector','resources'].includes(key);
  const squeezed=side&&$(key==='inspector'?'inspector-toggle':'resources-toggle')?.hasAttribute('data-squeezed');
  if(!squeezed){
    panels[key]=!panels[key];
    remember(PANEL_KEYS[key],panels[key]);
    if(PANEL_TABS.includes(key)&&panels[key])for(const other of PANEL_TABS)if(other!==key&&panels[other]){panels[other]=false;remember(PANEL_KEYS[other],false);}
  }
  if(key==='sample'&&panels.sample)sampleClaims=true;
  const toolShown=dock.open&&!dock.collapsed;
  if(PANEL_TABS.includes(key)&&panels[key]&&(key!=='editor'||toolShown))return toolShown?dock.close():renderWorkspace('Studio');
  if(!panels.mixer)$('mixer-dock')?.remove();
  if(!panels.sample)releaseSampleLab();
  const opened=key==='inspector'?!panels.inspector:panels[key];
  if(side)keptSide=opened?key:keptSide===key?null:keptSide;
  renderPanels();
}
function studioCentre(){
  const centre=view.querySelector('.studio-center');
  const tool=centre?.querySelector(':scope > .creative-dock');
  return {centre,tool,open:Boolean(tool)&&dock.open&&!dock.collapsed};
}
function toolSpace(centre,tool){
  const fixed=[...centre.children].filter(node=>node!==tool&&node.id!=='arrangement-scroll'&&node.getClientRects().length).reduce((sum,node)=>sum+node.offsetHeight,0);
  return centre.clientHeight-fixed;
}
function fitStudioTool(){
  if(!dock.open&&layout.focused){layout={...layout,focused:null};saveLayout();}
  const {centre,tool,open}=studioCentre();
  if(!centre)return;
  const share=arrangementShare(layout,dock.tool,{open});
  centre.classList.toggle('tool-focused',share===0);
  if(!open){centre.style.removeProperty('--creative-height');return;}
  centre.style.setProperty('--creative-height',toolHeight(share,toolSpace(centre,tool)).tool+'px');
}
function setProportion(tool,share){
  layout=withShare(withFocus(layout,tool,false),tool,share);
  fitStudioTool();describeSeparators();
}
function resetProportion(tool){
  layout=withReset(layout,tool);saveLayout();
  fitStudioTool();describeSeparators();
}
function focusTool(tool,focused){
  layout=withFocus(layout,tool,focused);saveLayout();
  fitStudioTool();paintToolRow();describeSeparators();
  if(focused&&!document.activeElement?.getClientRects().length)document.querySelector('#creative-dock [data-dock=focus]')?.focus();
}
const separatorValue=key=>key==='creative'?Math.round(100*arrangementShare(layout,dock.tool,{open:studioCentre().open})):sizes[key];
const separatorRange=key=>key==='creative'?{min:LAYOUT.share.min*100,max:LAYOUT.share.max*100}:{min:LAYOUT.side[key].min,max:LAYOUT.side[key].max};
function describeSeparators(){
  for(const handle of document.querySelectorAll('[data-resize]')){
    const key=handle.dataset.resize, value=separatorValue(key), {min,max}=separatorRange(key);
    handle.setAttribute('aria-valuemin',String(Math.min(min,value)));
    handle.setAttribute('aria-valuemax',String(Math.max(max,value)));
    handle.setAttribute('aria-valuenow',String(value));
    handle.setAttribute('aria-valuetext',key==='creative'?`Timeline ${value}%, tool ${100-value}%`:`${value} pixels`);
  }
}
function resetSeparator(key){
  if(key==='creative'){resetProportion(dock.tool);return;}
  sizes[key]=LAYOUT.side[key].default;remember(SIZE_KEYS[key],sizes[key]);renderPanels();
}
document.addEventListener('focusin',event=>{if(event.target.matches?.('[data-resize]'))describeSeparators();});
document.addEventListener('dblclick',event=>{const handle=event.target.closest?.('[data-resize]');if(handle)resetSeparator(handle.dataset.resize);});
document.addEventListener('keydown',event=>{
  const handle=event.target.closest?.('[data-resize]');
  if(!handle||event.ctrlKey||event.altKey||event.metaKey||event.isComposing)return;
  const key=handle.dataset.resize;
  if(key==='creative'){
    const {min,max,step,page}=LAYOUT.share;
    const next=stepValue(arrangementShare(layout,dock.tool,{open:studioCentre().open}),event.key,{min,max,step,page});
    if(next===null)return;
    setProportion(dock.tool,next);saveLayout();
  }else{
    const {min,max}=LAYOUT.side[key];
    const next=stepValue(sizes[key],event.key,{min,max,step:LAYOUT.side.step,page:LAYOUT.side.page,reverse:key!=='resources'});
    if(next===null)return;
    sizes[key]=next;remember(SIZE_KEYS[key],next);renderPanels();
  }
  event.preventDefault();event.stopPropagation();
},true);
new ResizeObserver(()=>renderPanels()).observe(document.querySelector('.panels'));
function chooseProject(id){
  if(!id)return;
  if(state.project!==id)releaseMonitor(true);
  state.project=id;
  state.recent=[id,...state.recent.filter(item=>item!==id)].slice(0,8);
  remember('recent-projects',state.recent);
}
function route(tab) {
  const parent=parentTab(tab);
  if(parent==='Studio')return '#studio?'+new URLSearchParams(studioRouteParams({project:state.project,tool:dock.open&&!dock.collapsed?dock.tool:null}));
  const section=tab===parent?'':tab;
  return '#'+routeName(parent)+new URLSearchParams({...(section?{view:section}:{}),
    ...(state.project&&(['Projects','Studio'].includes(parent)||tab==='Sample'||parent==='Library'&&['pattern','recording'].includes(state.kind))?{project:state.project}:{}),
    ...(tab==='Sample'&&state.sampleSource?{asset:state.sampleSource}:{}),
    ...(parent==='Library'&&state.kind!=='sound-object'?{kind:state.kind}:{}),
    ...(parent==='Library'&&state.libraryView==='List'?{layout:'List'}:{})}).toString().replace(/^(.+)/,'?$1');
}
function readRoute(){
  playhead?.cancel();   // a route change ends any scrub gesture without moving the transport
  closeNavMenu();
  const [name,query]=location.hash.slice(1).split('?');
  const args=new URLSearchParams(query);
  const parent=tabs.find(item=>routeName(item)===name)||'Projects';
  // The default route, the retired #home and unknown names show Projects under its own address, without a new history entry.
  if(name!==routeName(parent))history.replaceState(null,'','#projects'+(args.get('project')?'?'+new URLSearchParams({project:args.get('project')}):''));
  let tab=parent;
  if(parent==='Library'&&['Atlas','Matrix'].includes(args.get('view')))tab=args.get('view');
  if(parent==='Lab'&&['Experiments','Construct','Sample'].includes(args.get('view')))tab=args.get('view');
  if(parent==='Library'){
    if(args.has('kind'))state.kind=resourceKinds.some(([id])=>id===args.get('kind'))?args.get('kind'):'sound-object';
    else state.kind='sound-object';
    state.libraryView=args.get('layout')==='List'?'List':'Grid';
  }
  if(args.get('project'))chooseProject(args.get('project'));
  if(tab==='Sample')state.sampleSource=args.get('asset');
  if(parent==='Studio'){
    const studio=readStudioRoute(args);
    if(args.has('view')&&args.get('view')!=='Arrangement')history.replaceState(null,'','#studio?'+new URLSearchParams(studioRouteParams({project:state.project,tool:studio.tool})));
    const shown=studio.tool?dock.request(studio.tool).then(()=>renderWorkspace(tab)):renderWorkspace(tab);
    return studio.arrival?shown.then(()=>arrive(studio.arrival)):shown;
  }
  return renderWorkspace(tab);
}
function navigate(tab, replace=false) {
  const path=route(tab);
  if(location.hash!==path) history[replace?'replaceState':'pushState'](null,'',path);
  return readRoute();
}
// Tools are not history: opening, switching or closing one rewrites the current address, so a reload or a copied
// link reopens it while Back and Forward move between destinations, views and projects.
function toolChanged(){
  if(state.tab!=='Studio')return;
  paintTrackControls();paintToolRow();
  if(state.detail&&dock.holdsKeyboard()!==inspectorOffersKeyboard)paintStudioInspector(state.detail);
  const path=route('Studio');
  if(location.hash!==path)history.replaceState(null,'',path);
  if(!dock.open)returnFocus();
}
let toolOpener=null;
function openerSelector(element){
  if(!element?.dataset)return null;
  if(element.classList.contains('lane-create'))return `.lane-create[data-track="${CSS.escape(element.dataset.track||'')}"]`;
  if(element.dataset.action)return `[data-action="${CSS.escape(element.dataset.action)}"]`+(element.dataset.value?`[data-value="${CSS.escape(element.dataset.value)}"]`:'');
  return null;
}
function returnFocus(){
  const selector=openerSelector(toolOpener);
  toolOpener=null;
  const target=(selector&&view.querySelector(selector))||view.querySelector('.music-block[aria-pressed=true]')||$('arrangement-scroll');
  target?.focus({preventScroll:true});
}
let editorOpener=null;
function detailSubject(detail){
  return editorSubject(clipEditor(detail.project,selectedClip(composition.selection)),composition.state(detail).pattern?.revision);
}
async function editInPlace(block){
  const detail=state.detail, target=clipTarget(block);
  if(!detail||!target)return;
  const selection=composition.selection;
  if(selection.context!==target.command||String(selection[target.command])!==target.value)
    await composition.command({dataset:{command:target.command,value:target.value}},detail);
  if(state.detail!==detail)return;
  const editor=clipEditor(detail.project,target,{writable:!detail.protected,placedRhythm});
  if(editor?.surface==='beats'){toolOpener=view.querySelector(clipSelector(target));editorOpener=null;return creator.editRhythm(editor.id);}
  editorOpener=target;
  if(!panels.editor)await togglePanel('editor');
  const content=$('detail-content');
  (content?.querySelector('.piano-event[aria-pressed=true]')||content?.querySelector('.piano-event')||content?.querySelector('input,select,textarea,button'))?.focus({preventScroll:true});
  $('detail-dock')?.scrollIntoView({block:'nearest'});
}
async function closeEditor(){
  const target=editorOpener||selectedClip(composition.selection), selector=clipSelector(target);
  editorOpener=null;
  if(panels.editor)togglePanel('editor');
  const selection=composition.selection;
  if(selector&&view.querySelector(selector)&&selection.context!==target.command)
    await composition.command({dataset:{command:target.command,value:target.value}},state.detail);
  ((selector&&view.querySelector(selector))||view.querySelector('.arrangement-scroll .music-block[aria-pressed=true]')||$('arrangement-scroll'))?.focus({preventScroll:true});
}
async function openTool(tool,control){
  toolOpener=control;
  const detail=state.detail, p=detail?.project;
  if(dock.open&&dock.tool===tool&&!dock.collapsed)return dock.close();
  const {track,rhythm}=toolForSelection(p,composition.selection,tool,placedRhythm);
  if(rhythm)return creator.editRhythm(rhythm);
  if(!track||detail.protected||p.schema_version!==2)return dock.toggle(tool);
  const targets=creationTargets(p,track,(await import('/melody-plan.js')).melodyTargets);
  if(state.detail!==detail)return;
  return dock.begin({tool,beat:dock.anchor,target:targets[tool]});
}
const toolRowState=()=>({dock:{open:dock.open,collapsed:dock.collapsed,tool:dock.tool},panels,focused:layout.focused});
const PANEL_IDS={keyboard:'creative-dock',microphone:'creative-dock',beats:'creative-dock',bass:'creative-dock',editor:'detail-dock',sample:'sample-dock',mixer:'mixer-dock'};
function tabState(tab,now){
  const shown=shownTool(now), open=shown===tab.id, large=maximizedTool(now)===tab.id, held=heldTool(now)===tab.id&&!open;
  const title=open?`${tab.label}: click to collapse, double-click to ${large?'restore the Timeline':'maximize'}`
    :`${held?`${tab.label} (folded to its bar)`:tab.label}: click to open, double-click to open maximized`;
  return {'aria-expanded':String(open),'aria-controls':open?PANEL_IDS[tab.id]:null,'data-held':held?'':null,'data-maximized':large?'':null,title};
}
const tabAttributes=state=>Object.entries(state).filter(([,value])=>value!==null).map(([name,value])=>value===''?` ${name}`:` ${name}="${escape(value)}"`).join('');
function toolRowMarkup(){
  const now=toolRowState(), shown=shownTool(now);
  let group=null;
  const tabs=TOOL_TABS.map(tab=>{
    const divider=group&&group!==tab.group?'<span class="toolbar-divider" aria-hidden="true"></span>':'';
    group=tab.group;
    const docked=STUDIO_TOOLS.includes(tab.id);
    const action=docked?`data-action="creative-dock" data-value="${tab.id}" data-shortcut="tool.${tab.id}"`
      :`id="${tab.id}-toggle" data-action="panel" data-value="${tab.id}"${tab.id==='mixer'?' data-shortcut="mixer.toggle"':''}`;
    return `${divider}<button type="button" class="tool-tab${docked?' dock-action':''}" data-tool-tab="${tab.id}" data-area="${tab.area}" ${action}${tabAttributes(tabState(tab,now))}>${icon(tab.glyph)}<span class="label-text">${escape(tab.label)}</span></button>`;
  }).join('');
  return (shown?resizeHandle(TAB_SEPARATOR[shown]):'')+tabs;
}
function paintToolRow(){
  const row=$('tool-row');
  if(!row)return;
  const now=toolRowState(), shown=shownTool(now), handle=row.querySelector(':scope > [data-resize]');
  for(const tab of TOOL_TABS){
    const button=row.querySelector(`[data-tool-tab="${tab.id}"]`);
    for(const [name,value] of Object.entries(tabState(tab,now))){
      if(value===null)button.removeAttribute(name);
      else if(button.getAttribute(name)!==value)button.setAttribute(name,value);
    }
  }
  const key=shown?TAB_SEPARATOR[shown]:null;
  if(handle?.dataset.resize===key)return;
  const focused=handle&&handle===document.activeElement;
  handle?.remove();
  if(!key)return;
  row.insertAdjacentHTML('afterbegin',resizeHandle(key));
  if(focused)row.firstElementChild.focus({preventScroll:true});
}
const DOUBLE_CLICK_MS=250;
let pendingTab=null;
function toolTab(id,event){
  clearTimeout(pendingTab);pendingTab=null;
  if(event?.detail>=2)return toggleMaximized(id);
  const act=()=>shownTool(toolRowState())===id?collapseTool(id):openToolTab(id);
  if(event?.detail!==1)return act();
  pendingTab=setTimeout(()=>{pendingTab=null;act().catch(error=>notice(error.message,true));},DOUBLE_CLICK_MS);
}
async function openToolTab(id){
  if(shownTool(toolRowState())===id)return;
  if(!STUDIO_TOOLS.includes(id))return togglePanel(id);
  for(const key of PANEL_TABS)if(panels[key]){panels[key]=false;remember(PANEL_KEYS[key],false);}
  releaseSampleLab();
  $('mixer-dock')?.remove();
  renderPanels();
  await openTool(id,view.querySelector(`#tool-row [data-tool-tab="${id}"]`));
  paintToolRow();
}
async function collapseTool(id){
  if(STUDIO_TOOLS.includes(id)){if(dock.open&&dock.tool===id&&!dock.collapsed)await dock.close();}
  else if(panels[id])await togglePanel(id);
  paintToolRow();
}
async function toggleMaximized(id){
  if(shownTool(toolRowState())!==id)await openToolTab(id);
  if(shownTool(toolRowState())!==id)return;
  if(STUDIO_TOOLS.includes(id))focusTool(id,layout.focused!==id);
  else if(id==='mixer')actions['mixer-expand']();
  else{panels.maximized=panels.maximized===id?null:id;remember('panel-maximized',panels.maximized);renderPanels();}
  paintToolRow();
}
function shownPanelOf(target){
  const panel=target.closest?.('#mixer-dock,#sample-dock');
  return panel?{'mixer-dock':'mixer','sample-dock':'sample'}[panel.id]:null;
}
document.addEventListener('keydown',event=>{
  if(state.tab!=='Studio'||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey)return;
  const tab=event.target.closest?.('#tool-row [data-tool-tab]');
  if(tab&&event.key==='Enter'&&event.shiftKey){event.preventDefault();toggleMaximized(tab.dataset.toolTab).catch(error=>notice(error.message,true));return;}
  if(event.key!=='Escape'||event.shiftKey)return;
  const shown=shownTool(toolRowState());
  if(tab&&shown){event.preventDefault();collapseTool(shown).catch(error=>notice(error.message,true));return;}
  const panel=shownPanelOf(event.target);
  if(!panel||event.target.closest('input,select,textarea,[contenteditable=true],[role=slider],details[open]'))return;
  event.preventDefault();
  collapseTool(panel).then(()=>view.querySelector(`#tool-row [data-tool-tab="${panel}"]`)?.focus({preventScroll:true})).catch(error=>notice(error.message,true));
});
let sampleOwnsInspector=false, sampleClaims=panels.sample, studioSampleSource=null;
function releaseSampleLab(){
  sampleClaims=false;
  if(!sampleOwnsInspector)return;
  sampleOwnsInspector=false;
  if(state.tab==='Studio'&&state.detail)paintStudioInspector(state.detail);
}
async function mountStudioSampleLab(){
  const host=$('studio-sample-lab');
  if(!panels.sample||!host||!state.detail)return;
  sampleOwnsInspector=sampleClaims;
  const asset=studioSampleSource?.project===state.project?studioSampleSource.asset:null;
  await mountSampleLab(host,{op,token:session,projects:state.projects||[],project:state.project,assetId:asset,chooseProject,
    audition:(name,args)=>audition(name,audioURL(args)),openStudio:()=>refreshStudio(),chart,transport,
    playOnKeyboard:async id=>{await openToolTab('keyboard');await keyboardPanel.chooseInstrument(id);},
    inspector:sampleClaims?inspector:document.createElement('aside'),revealInspector:()=>{if(panels.inspector)togglePanel('inspector');},
    inspectorViews:()=>`<div class="inspector-views">${viewTabs([['selection','Selection','inspect'],['review','Review','review'],['sample','Sample Lab','audio']],'sample','inspector-view','Inspector')}</div>`});
}
document.addEventListener('change',event=>{
  if(!event.target.matches?.('#sample-dock [data-lab-source]'))return;
  const value=event.target.value;
  studioSampleSource={project:state.project,asset:value.startsWith('asset:')?value.slice(6):null};
});
const studioScroll=new Map();
const resourceKinds=[['sound-object','Sounds'],['instrument','Instruments'],['sample','Samples'],['recording','Recorded audio'],['voice','Voices'],['pattern','Patterns'],['primitive','Primitives']];
const resourceGlyphs={'sound-object':'waves',instrument:'instrument',sample:'sample',recording:'recording',voice:'sung',pattern:'pattern',primitive:'primitive'};
const labViews=[['Lab','Shape','shape'],['Construct','Construct','graph'],['Sample','Sample','audio'],['Experiments','Experiments','sweep']];
const soundViews=[['Grid','Grid','grid'],['List','List','list'],['Atlas','Atlas','atlas'],['Matrix','Matrix','matrix']];
function contextBar(){
  const parent=parentTab(state.tab);
  const title=state.detail?.project.id===state.project?state.detail.project.title:state.projects?.find(p=>p.id===state.project)?.title;
  // The navigation marks the destination; the context names the active project where it matters.
  $('context').innerHTML=title&&['Studio','Projects'].includes(parent)?`<span class="context-label">Project</span><strong title="${escape(title)}">${escape(title)}</strong>`:'';
  paintRenderControl();
  $('context-actions').innerHTML=state.tab==='Studio'&&state.detail?`<span class="context-revision">Creative r${state.detail.project.revision}</span>`:'';
}
function renderControl(detail){
  const render=renderState(detail,state.jobs||[]);
  const action=!detail.renderable?'':detail.current_candidate
    ?`<button type="button" class="icon-button" data-action="render-project" aria-label="Render again" title="Render again: a render of exactly this revision, Performance and Production exists; rendering again produces the same result.">${icon('render')}<span class="label-text">Render again</span></button>`
    :`<button type="button" class="icon-button primary" data-action="render-project" aria-label="Render" title="Render this revision" ${['running','queued'].includes(render.state)?'disabled':''}>${icon('render')}<span class="label-text">Render</span></button>`;
  return `<span class="badge render-state ${render.tone}" data-render-state="${render.state}" ${render.short?'':'data-quiet'} title="${escape(render.label+' · '+render.title+(render.error?': '+render.error:''))}"><span class="render-state-long">${escape(render.label)}</span>${render.short?`<span aria-hidden="true">${escape(render.short)}</span>`:''}</span>${action}`;
}
function paintRenderControl(){
  const node=$('render-control');
  if(!node||!state.detail)return;
  const next=renderControl(state.detail);
  if(node.dataset.painted!==next){node.innerHTML=next;node.dataset.painted=next;}
  offerRender();
  paintSongBar();
}
function offerRender(){
  if(state.tab==='Studio'&&state.detail&&songLive()){
    transport.offer({kind:'Song · live',name:state.detail.project.title,revision:state.detail.project.revision},()=>cueSong(null,true));
    return;
  }
  transport.offer(state.tab==='Studio'&&state.detail?transportCue(state.detail):null,()=>{if(cueRender(0))transport.toggle();});
}
// The Studio's one transport, in the bottom bar: Play for the song across every tool, its position, tempo and
// meter, what the transport is playing now and whether this revision plays live.
function songBar(detail){
  const render=detail.current_candidate||detail.newest_render;
  const songControl=(id,glyph,label,shortcut,extra='')=>`<button type="button" id="${id}" data-action="${id}" ${shortcut?`data-shortcut="${shortcut}"`:''} title="${label}" aria-label="${label}" ${extra}>${icon(glyph)}</button>`;
  return `<div class="song-transport" id="song-transport" role="toolbar" aria-label="Song transport" data-area="monitor">
    <div class="song-transport-controls">${songControl('song-start','restart','Return to the start (Home or Backspace)','','aria-keyshortcuts="Home Backspace"')}${songControl('song-play','play','Play the song','transport.play','class="song-play"')}${songControl('song-stop','stop','Stop and return to the start (Esc)','','aria-keyshortcuts="Escape"')}</div>
    <div class="song-readout num" aria-live="off"><output id="song-position" class="song-position" title="Position: bar and beat">1.1</output><output id="song-clock" class="song-clock" title="Elapsed time and length">0:00.0</output></div>
    <div class="song-meta num"><span id="song-tempo" class="song-tempo" title="Tempo at the playhead; edit it in the Tempo lane">${escape(tempoText(detail.project.tempo))}</span><span id="song-meter" class="song-meter" title="Meter at the playhead">${escape(detail.project.meter)}</span></div>
    <div class="song-places" role="group" aria-label="Insertion point">${songControl('song-mark','pin','Mark the insertion point where the song is heard, on the Snap grid (Shift: exactly)','transport.mark')}
      <button type="button" id="song-mark-go" class="song-mark-go num" data-action="song-mark-go" disabled title="No insertion point yet: press Mark while listening">No mark</button></div>
    <div class="song-record" role="group" aria-label="Recording">${songControl('song-record','record','Record at the insertion point on the armed Track, or stop and keep the take','tool.record','aria-pressed="false"')}
      ${songControl('song-click','clock','Metronome: click every beat of the Tempo Map while the song plays','','aria-pressed="false"')}
      <label class="song-count" title="Count-in before recording starts, at the tempo and meter of its start"><span class="sr-only">Count-in</span><select id="song-count" name="song-count" aria-label="Count-in">${SONG_COUNT_IN.map(n=>`<option value="${n}">${n?`${n} bar${n===1?'':'s'} in`:'No count-in'}</option>`).join('')}</select></label></div>
    <div class="song-range" role="group" aria-label="What Play covers">
      <button type="button" id="song-mode-song" data-action="song-mode" data-value="song" aria-pressed="true" title="Play covers the whole song">Song</button>
      <button type="button" id="song-mode-selection" data-action="song-mode" data-value="selection" aria-pressed="false" title="Play covers the selection: Shift-drag on the ruler, or choose bars here">${icon('play-range')}<span class="label-text">Selection</span></button>
      <button type="button" id="song-loop" data-action="song-loop" data-shortcut="tool.loop" aria-pressed="false" aria-label="Loop" title="Loop: repeat what Play covers">${icon('loop')}</button>
      <details class="toolbar-menu song-range-menu" id="song-range-menu"><summary id="song-range-text" class="num" title="The selection: Shift-drag on the ruler, drag its edges, or set its bars here">No selection</summary>
        <div class="toolbar-popover" role="group" aria-label="Selection"><div class="song-range-bars"><label>From bar <input type="number" name="song-range-from" min="0" step="1" inputmode="numeric"></label>
          <label>to bar <input type="number" name="song-range-to" min="0" step="1" inputmode="numeric"></label></div>
          <div class="tools"><button type="button" data-action="song-range-use" data-value="mark" title="Four bars from the insertion point">${icon('pin')}<span class="label-text">From the mark</span></button>
          <button type="button" data-action="song-range-use" data-value="selected" title="The selected Clip, Audio Clip or Section">${icon('clip')}<span class="label-text">Selected</span></button>
          <button type="button" data-action="song-range-use" data-value="clear" title="Remove the selection; Play covers the song">${icon('close')}<span class="label-text">Clear</span></button></div></div></details></div>
    <div class="song-mix" role="group" aria-label="Live mix">${songControl('song-preview','preview','Preview the selected Clip or Track: hear it alone; again to restore','song.preview')}
      <button type="button" id="song-restore" data-action="live-restore" disabled title="Restore mix: every Track as the song is written">${icon('restart')}<span class="label-text">Restore mix</span></button></div>
    <span id="song-source" class="badge song-source" role="status" data-source="idle">Song</span>
    <button type="button" id="song-monitor" data-action="song-monitor" ${render?'':'disabled'} title="${escape(monitorTitle(detail))}">${icon('master')}<span class="label-text">Monitor</span></button>
    <small id="song-state" class="song-state" data-song-state="">${escape(songPlayer.status.text||'')}</small></div>`;
}
function showSongBar(detail){
  $('song-slot').innerHTML=detail?songBar(detail):'';
  $('song-slot').closest('.transport').toggleAttribute('data-studio',Boolean(detail));
}
function monitorTitle(detail){
  const render=detail.current_candidate||detail.newest_render;
  return render?`Play the rendered Monitor (R${render.revision}, ${detail.current_candidate?'current':'outdated'}) from the playhead: mix, effects and mastering`
    :'No render yet: Render to hear the mix and mastering';
}
function paintSongBar(){
  const bar=$('song-transport');
  if(!bar||!state.detail)return;
  const monitor=$('song-monitor'), title=monitorTitle(state.detail);
  if(monitor.title!==title){monitor.title=title;monitor.disabled=!(state.detail.current_candidate||state.detail.newest_render);}
  const status=songPlayer.detail?.revision===state.detail.revision?songPlayer.status:{state:'preparing',text:'Opening this revision…'};
  const node=$('song-state');
  if(node.dataset.songState!==status.state||node.textContent!==status.text){
    node.dataset.songState=status.state;node.textContent=status.text;node.title=status.text;
    node.className=`song-state${['partial','unsupported','legacy'].includes(status.state)?' warning':''}`;
  }
  bar.dataset.songState=status.state;
  const restore=$('song-restore'), changed=songPlayer.detail?.project.id===state.detail.project.id&&(mixChanged(songPlayer.monitor())||preview?.project===state.detail.project.id);
  if(restore&&restore.disabled===changed){restore.disabled=!changed;bar.dataset.mix=changed?'changed':'song';}
  const previewing=preview?.project===state.detail.project.id;
  $('song-preview')?.setAttribute('aria-pressed',String(previewing));
  paintSongPosition(transport.context(),transport.time());
}
function paintSongPosition(context,seconds){
  const bar=$('song-transport');
  if(!bar||!state.detail)return;
  const p=state.detail.project, map=timeMap(p);
  const beat=playhead?.beat(state.detail);
  const at=beat!=null?map.seconds(beat):songPlayer.detail?.project.id===p.id?songPlayer.time():0;
  const where=positionOf(map,at);
  const source=sourceOf(context,{project:p.id,live:songLive()});
  const song=source.id==='song', playing=song&&transport.active();
  const pending=song&&songPlayer.wanted;
  const text=(id,value)=>{const n=$(id);if(n&&n.textContent!==value)n.textContent=value;};
  text('song-position',`${where.bar}.${where.within}`);
  text('song-clock',`${where.clock} / ${positionOf(map,map.seconds(p.beats)).clock}`);
  text('song-tempo',tempoText(where.tempo));
  text('song-meter',where.meter);
  const badge=$('song-source');
  if(badge.dataset.source!==source.id||badge.textContent!==source.label){
    badge.dataset.source=source.id;badge.textContent=source.label;badge.className=`badge song-source ${source.tone}`.trim();
    badge.title=source.id==='song'?'The transport plays this revision live':source.id==='monitor'?'The transport plays a rendered Monitor':source.id==='idle'?'Play starts the song from the playhead':'The transport plays something else; Play switches to the song';
  }
  const play=$('song-play'), label=pending?'Preparing the song…':playing?'Pause the song':'Play the song';
  if(play.title!==label){
    play.innerHTML=icon(playing?'pause':'play');play.title=label;play.setAttribute('aria-label',label);
    play.setAttribute('aria-pressed',String(playing));
  }
  play.toggleAttribute('data-pending',pending);
  play.disabled=!songLive()&&!(state.detail.current_candidate||state.detail.newest_render);
  $('song-stop').disabled=!song;
  paintSongPlaces(map);
  paintSongRecord();
}
// Record shows the armed Track and the capture: off, counting in or recording; Click and the count-in their settings.
function paintSongRecord(){
  const record=$('song-record');
  if(!record||!state.detail)return;
  const running=dock.recording, armed=dock.armed, tool=dock.open&&!dock.collapsed&&['keyboard','microphone'].includes(dock.tool)?dock.tool:null;
  const name=id=>state.detail.project.tracks?.find(t=>t.id===id)?.name||id;
  const label=running?(running.state==='count-in'?'Counting in: Record again stops, nothing is recorded yet':running.state==='requesting'?'Waiting for the microphone: Record again cancels':'Recording: Record again stops and keeps the take')
    :tool?`Record ${tool==='keyboard'?'LYNXtone':'Voice'} at the insertion point${armed?` onto ${name(armed.track)}`:''} against the song`
    :'Record: arm a Track first (its record button in the Track header)';
  if(record.title!==label){record.title=label;record.setAttribute('aria-label',label);}
  setAttribute(record,'aria-pressed',String(Boolean(running)));
  setAttribute(record,'data-state',running?.state||(tool?'armed':'idle'));
  const click=$('song-click'), on=songPlayer.metronome;
  setAttribute(click,'aria-pressed',String(on));
  const count=$('song-count');
  if(count&&document.activeElement!==count&&count.value!==String(songCountIn))count.value=String(songCountIn);
  if(count)count.disabled=Boolean(running);
}
// The song transport's Record (R): the armed LYNXtone or Voice records against the live song, or a capture stops.
async function recordSong(){
  if(state.tab!=='Studio'||!state.detail)return false;
  if(!dock.recording&&!(dock.open&&!dock.collapsed&&['keyboard','microphone'].includes(dock.tool))){
    notice('Arm a Track to record: its record button in the Track header opens LYNXtone or Voice for it. Then Record (R) counts in at the insertion point.',true);
    view.querySelector('[data-action=track-arm][aria-disabled=false]')?.focus({preventScroll:true});
    paintSongRecord();
    return false;
  }
  const pending=setInterval(paintSongRecord,100);
  const result=await dock.record().finally(()=>clearInterval(pending));
  if(result==='refused')notice('This song cannot be recorded onto: choose an editable v2 composition.',true);
  paintSongBar();
  return true;
}
function paintSongPlaces(map){
  const p=state.detail.project, here=places.of(p.id), range=here.range&&rangeOf(here.range.start,here.range.end,p.beats);
  const go=$('song-mark-go');
  if(!go)return;
  const markText=here.mark==null?'No mark':`Mark ${map.label(here.mark)}`;
  if(go.textContent!==markText){
    go.textContent=markText;go.disabled=here.mark==null;
    go.title=here.mark==null?'No insertion point yet: press Mark while listening':`Insertion point at bar ${map.label(here.mark)}: move the playhead there`;
  }
  const selection=here.mode==='selection'&&Boolean(range);
  $('song-mode-song').setAttribute('aria-pressed',String(!selection));
  $('song-mode-selection').setAttribute('aria-pressed',String(selection));
  $('song-loop').setAttribute('aria-pressed',String(here.loop));
  const loopTitle=here.loop?`Loop on: ${selection?rangeText(map,range)+' repeat':'the song repeats'}`:'Loop: repeat what Play covers';
  if($('song-loop').title!==loopTitle&&!$('song-loop').dataset.heldTitle)$('song-loop').title=loopTitle;
  const text=range?rangeText(map,range):'No selection';
  if($('song-range-text').textContent!==text)$('song-range-text').textContent=text;
  $('song-transport').dataset.playCovers=selection?'selection':'song';
  $('song-transport').dataset.loop=String(here.loop);
  if($('song-range-menu')?.open)return;
  for(const [name,value] of [['song-range-from',range?map.barOf(range.start).bar:''],['song-range-to',range?map.barOf(Math.max(range.start,range.end-1e-6)).bar:'']]){
    const input=document.querySelector(`[name=${name}]`);
    if(input&&document.activeElement!==input&&input.value!==String(value))input.value=String(value);
  }
}
function playSong(){
  if(holdsSong())return transport.toggle();
  if(cueSong(null,true))return true;
  // An older composition, or one whose material plays only in a render, plays its render.
  if(cueRender(0)){transport.toggle();return true;}
  notice(songPlayer.status.text||'Nothing to play yet.');
  return false;
}
function songToStart(){
  if(holdsSong()||!transport.context()){if(!cueSong(0))transport.jump(0);}
  else transport.jump(0);
  paintSongBar();
  return true;
}
const levels=new Map();
function renderLevelRow(detail){
  const cue=transportCue(detail);
  const alignment=cue?playhead.timing(detail,cue.source):null;
  const key=cue&&[cue.project,cue.run,cue.name,detail.revision].join('|');
  const row=levelRow({cue,alignment,drawing:key&&levels.get(key)});
  if(row.status==='loading'&&!levels.has(key))void measureLevel(key,cue,detail);
  const head=`<div class="track-head">Render level<small>${escape(row.label||'Measured')}</small></div>`;
  const body=row.status==='drawn'
    ?`<svg viewBox="0 0 ${row.columns.length} 32" preserveAspectRatio="none" role="img" aria-label="${escape('Peak level of the '+row.label+' under the song')}"><path d="${levelPath(row.columns,32)}"/></svg>`
    :`<small class="${row.tone?'badge '+row.tone:'quiet'}">${escape(row.text)}</small>`;
  return `<div class="arrange-row overlay-row level-row" id="render-level-row" data-level="${row.status}" ${row.historical?'data-historical':''}>${head}<div class="track-lane level-lane">${body}</div></div>`;
}
async function measureLevel(key,cue,detail){
  levels.set(key,{state:'loading'});
  let decoded=null;
  try{
    decoded=await fetchDecoded(audioURL({project:cue.project,...(cue.run?{archive:cue.run}:{}),group:'Masters',name:cue.name}),{label:'This render'});
    const buffer=decoded.buffer, p=detail.project, map=timeMap(p);
    const channels=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i));
    levels.set(key,{state:'drawn',columns:beatLevels(channels,buffer.sampleRate,beat=>map.seconds(beat),p.beats,Math.max(64,Math.min(1600,Math.round(p.beats*8))))});
  }catch(error){levels.set(key,{state:'error',error:error.message});}
  finally{decoded?.release();}
  repaintLevel();
}
function repaintLevel(){
  const row=$('render-level-row');
  if(row&&state.tab==='Studio'&&state.detail)row.outerHTML=renderLevelRow(state.detail);
}
function jobRows(jobs,projects=[]){
  const names=new Map(projects.map(p=>[p.id,p.title]));
  return jobs.length?jobs.map(job=>`<div class="record job-row"><div><span class="job-dot ${escape(job.state)}"></span><span><strong>${escape(names.get(job.project)||job.project)}</strong>
    <small>r${job.revision} · ${job.state==='queued'?`queued${job.position?' · position '+job.position:''}`:escape(job.state)}${job.audition?' · passage':''}${job.charts==='pending'?' · charts being drawn':job.charts==='error'?' · charts not drawn':''}${job.error?' · '+escape(job.error):''}</small></span></div>
    ${job.candidate?iconButton('play','Audition','play-job',job.id):''}${job.state==='queued'?iconButton('stop','Cancel queued render','cancel-job',job.id):''}</div>`).join(''):'<p class="empty">No production jobs yet.</p>';
}
function projectFilter(){
  if($('project-results'))$('project-results').innerHTML=projectDirectory(state.projects,state.projectQuery||'',state.projectSort,state.directoryFormat,state.project);
}
function renderStudioSelection(){
  if(state.tab!=='Studio'||!state.detail)return;
  // Studio Keyboard (#50) shows the keyboard's own context in the inspector instead of the score's.
  paintStudioInspector(state.detail);
  const editor=$('detail-content');
  if(editor){
    const roll=editor.querySelector('.piano-scroll'), offset=roll&&[roll.scrollLeft,roll.scrollTop];
    editor.innerHTML=detailContent(state.detail);
    const replacement=editor.querySelector('.piano-scroll');
    if(offset&&replacement)[replacement.scrollLeft,replacement.scrollTop]=offset;
  }
  if($('detail-subject'))$('detail-subject').textContent=detailSubject(state.detail);
  const many=new Set(composition.selectedKeys(state.detail));
  for(const node of view.querySelectorAll('.music-block[data-command],.track-head[data-command]')){
    const key=node.dataset.command;
    const value=composition.selection[key];
    node.setAttribute('aria-pressed',String(value!=null&&String(value)===node.dataset.value&&key===composition.selection.context));
    if(node.classList.contains('music-block')&&KIND_OF_COMMAND[key])node.dataset.selected=String(many.size>1&&many.has(keyOf(KIND_OF_COMMAND[key],node.dataset.value)));
  }
  paintResources(state.detail);
  dock.update(state.detail);   // Selection and Playhead follow the arrangement (#65)
}
const studioSamples={project:null,revision:null,rows:null,request:null};
function samplesOf(detail){
  const id=detail.project.id;
  if(studioSamples.project===id&&studioSamples.revision===detail.revision)return studioSamples.rows;
  const known=studioSamples.project===id?studioSamples.rows:null;
  if(studioSamples.request?.project===id&&studioSamples.request.revision===detail.revision)return known;
  const request={project:id,revision:detail.revision};
  studioSamples.request=request;
  op('audio_list',{project_id:id}).then(rows=>{
    if(studioSamples.request!==request)return;
    Object.assign(studioSamples,{project:id,revision:request.revision,rows,request:null});
    if(state.tab==='Studio'&&state.detail?.project.id===id)paintResources(state.detail);
  },error=>{if(studioSamples.request===request)Object.assign(studioSamples,{project:id,revision:request.revision,rows:[],request:null});notice(error.message,true);});
  return known;
}
const resourceBeat=detail=>places.mark(detail.project.id)??arrangementSelectionStart(detail)?.beat??0;
function resourceContent(detail){
  const p=detail.project;
  if(p.schema_version!==2)return '<p class="quiet">Resources need a v2 composition.</p>';
  const samples=samplesOf(detail);
  return resourcesMarkup(p,resourceItems(p,samples||[]),{escape,icon,track:composition.selection.project===p.id?composition.selection.track:null,
    beat:resourceBeat(detail),editable:!detail.protected,samplesLoaded:Boolean(samples),patternForm:detail.protected?'':composition.patternForm()});
}
function paintResources(detail){
  const host=$('resource-content');
  if(!host||!detail)return;
  const next=resourceContent(detail);
  if(host.dataset.painted===next)return;
  const open=Object.fromEntries([...host.querySelectorAll('[data-resource-section]')].map(node=>[node.dataset.resourceSection,node.open]));
  const focused=document.activeElement&&host.contains(document.activeElement)?document.activeElement:null;
  const key=focused&&[focused.dataset.action,focused.dataset.kind,focused.dataset.command,focused.dataset.value].join('|');
  host.innerHTML=next;host.dataset.painted=next;
  for(const node of host.querySelectorAll('[data-resource-section]'))if(node.dataset.resourceSection in open)node.open=open[node.dataset.resourceSection];
  if(key)[...host.querySelectorAll('button')].find(node=>[node.dataset.action,node.dataset.kind,node.dataset.command,node.dataset.value].join('|')===key)?.focus({preventScroll:true});
}
async function placeResource(kind,id,{track,beat}){
  const detail=state.detail;
  if(!detail||detail.protected)return;
  const plan=resourcePlacement(kind,id,detail.project,{track,beat,samples:studioSamples.project===detail.project.id?studioSamples.rows||[]:[]});
  if(plan.refused)throw new Error(plan.refused);
  const result=await op(plan.operation,{project_id:detail.project.id,revision:detail.revision,...plan.args});
  if(plan.operation==='instrument_track_create'||plan.operation==='instrument_track_assign')
    Object.assign(composition.selection,{track:result.changed.id,context:'track',clip:null});
  if(plan.operation==='clip_place')
    Object.assign(composition.selection,{clip:result.changed.id,track:result.changed.track,pattern:result.changed.pattern,revision:result.changed.pattern_revision,context:'clip'});
  const focused=document.activeElement?.closest?.('#resource-panel [data-action=resource-place]');
  await refreshStudio();
  if(focused)$('resource-content')?.querySelector(`[data-action=resource-place][data-kind="${kind}"][data-value="${CSS.escape(id)}"]`)?.focus({preventScroll:true});
  notice(`Added ${plan.label}${plan.extendBy?', extending the song':''} as one revision.`);
}
function detailContent(detail){
  return composition.editor(detail)+studioInstruments(detail)+vocalWorkbench(detail,state.vocalVoices,composition.selection);
}
function studioFrame(projects, detail, production){
  const project=detail.project;
  // One compact row: the context bar already names the project, so the title is for assistive technology only.
  const heading=`<h1 class="sr-only">${escape(project.title)}</h1>
    <div class="studio-switcher"><div class="tools studio-panel-actions">
      <button type="button" id="resources-toggle" data-action="panel" data-value="resources" aria-expanded="${panels.resources}" title="Resources">${icon('library')}<span class="label-text">Resources</span></button><button type="button" id="review-toggle" data-action="review-toggle" data-shortcut="review.toggle" aria-pressed="${inspectorShows==='review'&&!panels.inspector}" title="Review">${icon('review')}<span class="label-text">Review</span></button><span class="toolbar-divider"></span>
      ${projectSelect(projects,project.id)}</div></div>`;
  return heading+`<div class="studio-body"><aside class="resource-panel" id="resource-panel" data-area="resources" ${panels.resources?'':'hidden'}>
    ${resizeHandle('resources')}<div class="section-heading"><h2>Resources</h2></div>
    <div id="resource-content">${resourceContent(detail)}</div></aside>
    <div class="studio-center">${composition.toolbar(detail)}
    ${composition.arrange(detail)}
    <div class="tool-row" id="tool-row" role="toolbar" aria-label="Tools">${toolRowMarkup()}</div>
    <section class="detail-dock" id="detail-dock" data-area="notes" aria-label="Clip Editor" ${panels.editor?'':'hidden'}>
      <div class="section-heading"><h2>Clip Editor</h2><span class="detail-subject" id="detail-subject">${escape(detailSubject(detail))}</span>${button('Close','panel','editor')}</div>
      <div id="detail-content">${detailContent(detail)}</div></section>
    ${panels.mixer&&production?mixerPanel(detail,production):''}
    <section class="sample-dock" id="sample-dock" data-area="sample" aria-label="Sample Lab" ${panels.sample?'':'hidden'}><div id="studio-sample-lab"></div></section>
    ${dock.open?'<div id="creative-dock-slot"></div>':''}</div></div>`;
}
function fullMixer(detail,production){
  return `<div id="live-mix">${liveMixMarkup(detail)}</div><div id="stem-controls">${monitorMarkup(stemState,detail,production)}</div>
    ${productionUI.mixer(detail,production,{loaded:stemState.deck?.stems.map(item=>item.id)||[],settings:stemState.settings})}${detail.project.selected_production?'':mixer(detail,production)}`;
}
// The live song's temporary mix: Mute, Solo, a volume trim and Preview per Track, and Restore. It never writes the
// song and does not change a render; Monitor stems takes over the header controls while a render's stems play.
function liveMixMarkup(detail){
  if(!songLive()||songPlayer.detail?.project.id!==detail.project.id)return '';
  const settings=songPlayer.monitor(), stems=headerMonitor(detail).source==='stems', changed=mixChanged(settings)||preview?.project===detail.project.id;
  const rows=liveTracks(detail.project).map(track=>{
    const id=escape(track.id), name=escape(track.name||track.id), values=settings[track.id]||{}, db=volumeOf(values);
    return `<li class="live-mix-row" data-live-track="${id}" ${songPlayer.audible(track.id)?'':'data-silent'}><span class="name">${name}</span>
      <button type="button" class="track-toggle" data-action="live-monitor" data-value="${id}" data-control="mute" aria-pressed="${Boolean(values.mute)}" aria-label="Mute ${name} in the live song" title="Mute: temporary, on the live song">M</button>
      <button type="button" class="track-toggle" data-action="live-monitor" data-value="${id}" data-control="solo" aria-pressed="${Boolean(values.solo)}" aria-label="Solo ${name} in the live song" title="Solo: several soloed Tracks play together; Mute wins">S</button>
      <label class="live-volume"><input type="range" name="live-volume" data-track="${id}" aria-label="Volume of ${name} in the live song" title="Volume trim of ${name} in the live song" min="${VOLUME.min}" max="${VOLUME.max}" step="${VOLUME.step}" value="${db}"><output class="num" data-live-db="${id}">${db>0?'+':''}${db} dB</output></label>
      <button type="button" data-action="live-preview" data-value="${id}" title="Hear only ${name}; Restore mix puts the mix back">${icon('preview')}<span class="label-text">Preview</span></button></li>`;
  }).join('');
  return `<section class="live-mix" data-live-mix aria-label="Live song mix"><div class="section-heading"><h3>Live song</h3>
      <button type="button" data-action="live-restore" ${changed?'':'disabled'} title="Every Track as the song is written${preview?', and what Play covered before the preview':''}">${icon('restart')}<span class="label-text">Restore mix</span></button></div>
    <ol class="live-mix-rows">${rows}</ol></section>`;
}
function paintLiveMix(){
  const host=$('live-mix'), detail=state.detail;
  if(!host||!detail)return;
  const busy=host.contains(document.activeElement)&&document.activeElement.matches('input');
  if(busy){
    for(const output of host.querySelectorAll('[data-live-db]')){const db=volumeOf(songPlayer.monitor()[output.dataset.liveDb]);const text=`${db>0?'+':''}${db} dB`;if(output.textContent!==text)output.textContent=text;}
    return;
  }
  const next=liveMixMarkup(detail);
  if(host.dataset.painted!==next){host.innerHTML=next;host.dataset.painted=next;}
}
function mixerPanel(detail,production){
  return `<section class="mixer-dock" id="mixer-dock" data-area="mixer" aria-label="Mixer">
    <div class="section-heading"><h2>${icon('mixer')}Mixer</h2><span class="mixer-dock-status" id="mixer-dock-status">${mixerStatus(detail,production)}</span>
      <button type="button" class="icon-only" data-action="mixer-expand" data-doc="studio.mixer" aria-pressed="${panels.mixerExpanded}" aria-label="Expand the Mixer" title="${panels.mixerExpanded?'Show the Timeline again':'Give the centre to the Mixer'}">${icon('focus')}</button>
      ${button('Close','panel','mixer')}</div>
    <div class="mixer-dock-body">${fullMixer(detail,production)}</div></section>`;
}
function mixerStatus(detail,production){
  const deck=stemState.deck, manifest=stemState.manifest;
  if(deck&&manifest?.project===detail.project.id)return `<span class="badge">Monitoring ${deck.stems.length} stems · temporary</span>${manifest.source===detail.revision?'':'<span class="badge warning">Earlier render</span>'}`;
  const stems=production.renders.some(render=>render.audio.some(file=>file.group==='Stems'&&!file.name.startsWith('bus-')));
  return stems?`<button type="button" data-action="mixer-monitor" data-doc="studio.mixer">${icon('play')}<span class="label-text">Monitor stems</span></button>`
    :'<span class="badge">No stems rendered</span>';
}
// Each project keeps where its timeline and piano roll were scrolled for this page, across views, tools and projects.
function rememberStudioScroll(){
  const shown=state.detail?.project.id, timeline=$('arrangement-scroll'), roll=view.querySelector('.piano-scroll');
  if(!shown||!(timeline||roll))return;
  const saved=studioScroll.get(shown)||{};
  if(timeline)saved.arrangement=[timeline.scrollLeft,timeline.scrollTop];
  if(roll)saved.roll=[roll.scrollLeft,roll.scrollTop];
  studioScroll.set(shown,saved);
}
function restoreStudioScroll(project){
  const saved=studioScroll.get(project), timeline=$('arrangement-scroll'), roll=view.querySelector('.piano-scroll');
  if(timeline&&saved?.arrangement)[timeline.scrollLeft,timeline.scrollTop]=saved.arrangement;
  if(roll&&saved?.roll)[roll.scrollLeft,roll.scrollTop]=saved.roll;
}
let stopClipWaveforms;
async function renderWorkspace(tab) {
  state.tab=tab;
  if(tab==='Atlas'||tab==='Matrix')state.kind='sound-object';
  const parent=parentTab(tab);
  rememberStudioScroll();
  const turn=++state.turn;
  stopClipWaveforms?.();
  stopClipWaveforms=null;
  // Leaving the Keyboard workspace ends musical mode and releases every note (#37); the Arrangement's creative dock
  // keeps the same Keyboard while it shows it (#65). The dock waits, still connected, while Studio repaints.
  const keysStay=tab==='Studio'&&dock.holdsKeyboard();
  if(!keysStay)keyboardPanel.unmount();
  // Leaving the Academy ends its musical keys, notes, demonstration and reading aloud.
  if(tab!=='Academy')void academy?.then(a=>a.unmount());
  void keptSounds?.then(k=>k.unmount());
  dock.park();
  if(tab!=='Studio')void dock.leave();
  $('nav').innerHTML=destinations.map(([id,glyph])=>`<button type="button" data-action="nav" data-value="${id}" title="${id}" ${parent===id?'aria-current="page"':''}>${icon(glyph)}<span class="nav-caption">${id}</span></button>`).join('');
  view.className=tab==='Studio'?'studio-view':'';
  showSongBar(null);
  if(tab==='Studio')view.dataset.area='arrangement';else delete view.dataset.area;
  contextBar();
  inspector.innerHTML='';
  if(repaintInspector(parent))showInspector();
  renderPanels();
  view.innerHTML=`<div id="notice" role="status" aria-live="polite"></div><div id="workspace-content" class="workspace-content"><p class="loading">Loading ${escape(parent)}…</p></div>`;
  const area=$('workspace-content');
  try {
    if(parent==='Library'){
      // One bar names the Library and its resource kinds; one toolbar holds the views and filters of that kind.
      area.innerHTML=workspaceBar({title:'Library',tabs:viewTabs(resourceKinds.map(([id,label])=>[id,label,resourceGlyphs[id]]),state.kind,'resource-kind','Resource kinds')})+
        (['pattern','recording'].includes(state.kind)?'':libraryControls(state.kind==='sound-object'?viewTabs(soundViews,tab==='Library'?state.libraryView:tab,'sound-view','Sound views'):''))+
        '<div id="library-content"><p class="loading">Loading resources…</p></div>';
      if(state.kind==='recording'){
        const projects=await op('projects');if(turn!==state.turn)return;
        state.projects=projects;
        if(!projects.some(p=>p.id===state.project))state.project=projects[0]?.id||null;
        const rows=state.project?await op('library',{kind:'recording',project_id:state.project}):[];
        if(turn!==state.turn)return;
        $('library-content').innerHTML=projectSelect(projects,state.project)+(rows.length?rows.map(item=>
          `<div class="record"><div>${icon('recording')}<span><strong>${escape(item.name)}</strong>
            <small>${item.category} · ${(item.frames/item.sample_rate).toFixed(2)} s · ${item.channels===1?'mono':'stereo'} · ${escape(item.rights.review_status)}</small>
            </span></div>${iconButton('audio','Open in Sample Lab','sample-source',item.id)}</div>`).join('')
            :'<p class="empty">This project has no registered recordings or derived samples.</p>');
      }else if(state.kind==='pattern'){
        const projects=await op('projects');if(turn!==state.turn)return;
        state.projects=projects;
        if(!projects.some(p=>p.id===state.project))state.project=projects[0]?.id||null;
        const detail=state.project?await op('project',{project_id:state.project}):null;
        if(turn!==state.turn)return;
        $('library-content').innerHTML=`<div class="tools">${projectSelect(projects,state.project)}</div>`+
          (detail?.project.patterns?.length?detail.project.patterns.filter((a,_,all)=>!all.some(b=>a.id===b.id&&b.revision>a.revision))
            .map(p=>`<div class="record"><div>${icon('pattern')}<span><strong>${escape(p.name)}</strong><small>r${p.revision} · ${p.duration} beats</small></span></div>${iconButton('pattern','Open in Editor','library-pattern',p.id)}</div>`).join('')
              :'<p class="empty">This project has no reusable Patterns.</p>');
      }else await loadLibrary(turn);
    }else if(parent==='Lab'){
      // The requested Lab bar (#41): the title at the upper left with its icon-and-label views on the same row.
      const controls=workspaceBar({title:'Lab',tabs:viewTabs(labViews,tab,'nav','Lab views')});
      if(tab==='Sample'){
        area.innerHTML=controls+'<div id="sample-lab"></div>';
        const projects=await op('projects');if(turn!==state.turn)return;
        const intent=state.sampleIntent;state.sampleIntent=null;
        await mountSampleLab($('sample-lab'),{op,token:session,projects,project:state.project,assetId:state.sampleSource,intent,
          chooseProject,audition:(name,args)=>audition(name,audioURL(args)),openStudio:()=>navigate('Studio'),chart,transport,
          // A sampled Instrument just made from a voice take (#67) plays on the Arrangement's Keyboard.
          playOnKeyboard:async id=>{await navigate('Studio');if(!(dock.open&&dock.tool==='keyboard'&&!dock.collapsed))await dock.toggle('keyboard');await keyboardPanel.chooseInstrument(id);},
          inspector,revealInspector:()=>{if(panels.inspector)togglePanel('inspector');}});
      }else if(tab==='Construct'||tab==='Lab'){
        const showGraph=tab==='Construct'||graphLab.active();
        area.innerHTML=controls+(showGraph?'<div id="sound-graph-lab"><p class="loading">Loading sound graphs…</p></div>':lab());
        if(tab==='Lab'&&showGraph&&state.selected)
          area.insertAdjacentHTML('beforeend',`<details class="surface"><summary>Selected Library sound</summary>${lab()}</details>`);
        if(tab==='Lab')area.insertAdjacentHTML('beforeend','<div id="kept-sounds"></div>');
        if(showGraph)await graphLab.mount($('sound-graph-lab'),tab==='Construct'?'Construct':'Shape',state.project);
        if(tab==='Lab'){const kept=await loadKeptSounds();if(turn!==state.turn)return;kept.mount($('kept-sounds'));}
      }else{
        state.experiments=await op('experiments');if(turn!==state.turn)return;
        area.innerHTML=controls+`<form id="sweep" class="surface tools"><strong>${escape(state.selected?.name||'Select a source sound')}</strong>
          <label>Parameter <select name="parameter">${options(Object.keys(state.selected?.parameter_schema||{}).map(k=>[k,k]),'cutoff')}</select></label>
          <label>Values <input name="values" value="700,1600,2400" required></label><button ${state.selected?.preview?'':'disabled'}>${icon('sweep')}<span class="label-text">Run sweep</span></button></form>`+experimentCards(state.experiments);
      }
    }else if(tab==='Projects'){
      const [projects,jobs]=await Promise.all([op('project_catalog'),op('jobs')]);if(turn!==state.turn)return;state.projects=projects;state.jobs=jobs;jobEvents.watch(jobs);
      const detail=projects.some(p=>p.id===state.project)?await op('project',{project_id:state.project}):null;
      if(turn!==state.turn)return;
      state.detail=detail;
      const located=await session.then(value=>value.location).catch(()=>null);if(turn!==state.turn)return;
      // Directory controls share the title's row; Continue sits at its end.
      area.innerHTML=workspaceBar({title:'Projects',context:projects.length?`<label class="sr-only" for="project-search">Search projects</label><input id="project-search" type="search" value="${escape(state.projectQuery||'')}" placeholder="Search projects">
        <label class="bar-field">Sort <select id="project-sort">${options([['name','Name'],['recent','Revision']],state.projectSort)}</select></label>
        ${viewTabs([['grid','Grid','grid'],['list','List','list']],state.directoryFormat,'project-format','Project layout')}`:'',actions:continueStrip(projects,state.recent)})+(located?.workspace?'':workspaceNote(located))+
        (projects.length?'<div id="project-results"></div>':located&&!located.workspace?`<section class="empty projects-empty">${icon('folder')}<h2>No workspace yet</h2><p>Create a creative workspace outside the application, for example with <code>mia workspace init ~/Music/Mia</code>, then restart Mia.</p></section>`:`<section class="empty projects-empty">${icon('folder')}<h2>No projects yet</h2>${iconButton('add','New Project','new-project','','primary')}</section>`)+
        (detail?projectDetails(detail,'selected-project'): '')+(located?.workspace?workspaceNote(located):'')+
        (jobs.length?`<details class="surface production-activity"><summary>Production activity <small class="quiet" id="jobs-summary">${activitySummary(jobs)}</small></summary><div id="jobs">${jobRows(jobs.slice(0,5),projects)}</div></details>`:'');
      projectFilter();
      if(detail)inspector.innerHTML=resizeHandle('inspector')+composition.inspector(detail);
      if(state.scrollToProject){area.querySelector('.selected-project')?.scrollIntoView({block:'start'});state.scrollToProject=false;}
    }else if(tab==='Studio'){
      const projects=await op('projects');if(turn!==state.turn)return;
      state.projects=projects;
      if(!projects.some(p=>p.id===state.project))state.project=projects[0]?.id||null;
      if(!state.project){
        state.detail=null;
        area.innerHTML=title('Studio')+`<p class="empty">Create a project to open the Studio. ${iconButton('add','New Project','new-project','','primary')}</p>`;return;
      }
      const [detail,production,jobs,presentation]=await Promise.all([
        op('project',{project_id:state.project}),
        panels.mixer||inspectorShows==='review'?op('production_review',{project_id:state.project}):null,
        op('jobs'),
        // Project presentation is optional: a missing or unreadable file never blocks the score.
        op('presentation_inspect',{project_id:state.project}).catch(()=>null)]);
      if(turn!==state.turn)return;
      detail.presentation=presentation;
      if(production)production.project=detail.project.id;
      state.detail=detail;state.production=production;state.jobs=jobs;jobEvents.watch(jobs);
      syncSong(detail);
      area.innerHTML=studioFrame(projects,detail,production);
      showSongBar(detail);
      void dock.attach($('creative-dock-slot'),detail).then(()=>renderPanels());
      renderStudioSelection();renderPanels();contextBar();paintTrackControls();
      void mountStudioSampleLab().catch(error=>notice(error.message,true));
      restoreStudioScroll(detail.project.id);
      stopClipWaveforms=drawClipWaveforms(area,detail.project,op);
      offerRender();transport.refresh();
    }else if(tab==='Academy'){
      area.innerHTML=workspaceBar({title:'Academy'})+'<div class="academy-page" id="academy-panel"></div>';
      const created=await loadAcademy();if(turn!==state.turn)return;
      await created.mount($('academy-panel'));
    }else if(tab==='Masters'){
      const masters=await op('masters');if(turn!==state.turn)return;state.masters=masters;
      area.innerHTML=workspaceBar({title:'Masters',context:masters.length?`<span class="quiet">${masters.length} accepted recording${masters.length===1?'':'s'}</span>`:''})+(masters.length?
        masters.map(m=>`<article class="surface"><h2>${escape(m.title)}</h2><p>${escape(m.project)} · r${m.revision} · ${m.intact?'Verified recording':'Integrity check required'}</p>
          ${m.intact?iconButton('play','Play accepted master','play-master',m.path.split('/').at(-1)):''}<details><summary>Recording details</summary>${json(m)}</details></article>`).join('')
          : `<section class="empty masters-empty">${icon('master')}<h2>No accepted recordings</h2>${iconButton('review','Open Studio Review','studio-open','review','primary')}</section>`);
    }
    contextBar();renderPanels();
  } catch(error){if(turn===state.turn){area.innerHTML=title(parent);notice(error.message,true);}}
}
function activitySummary(jobs){
  const running=jobs.filter(j=>j.state==='running').length, queued=jobs.filter(j=>j.state==='queued').length;
  return running||queued?[running?running+' running':'',queued?queued+' queued':''].filter(Boolean).join(' · '):jobs.length+' recent';
}
jobEvents.subscribe(jobs=>{
  if(!state.jobs){state.jobs=jobs;return;}   // the page has not drawn yet; it reads jobs itself
  if(['Projects','Studio'].includes(state.tab))updateJobs(jobs).catch(()=>{});else state.jobs=jobs;
});
async function updateJobs(next){
  const running=new Set((state.jobs||[]).filter(job=>job.state==='running'||job.state==='queued').map(job=>job.id));
  const drawing=new Set((state.jobs||[]).filter(job=>job.charts==='pending').map(job=>job.id));
  const jobs=next||await op('jobs');
  state.jobs=jobs;
  if(!next)jobEvents.watch(jobs);
  const target=$('jobs');
  if(target)target.innerHTML=jobRows(state.tab==='Studio'?jobs.filter(j=>j.project===state.project):jobs.slice(0,5),state.projects);
  const summary=$('jobs-summary');if(summary)summary.textContent=activitySummary(jobs);
  // A render of the open project finished (0.14): say how it ended and show its evidence without a reload.
  const finished=jobs.find(job=>running.has(job.id)&&!['running','queued'].includes(job.state)&&job.project===state.project&&!job.audition);
  if(finished?.state==='cancelled'){
    if(state.tab==='Studio')notice('Queued render cancelled. Nothing was rendered.');
    return contextBar();
  }
  if(finished&&state.tab==='Studio'&&state.detail?.project.id===finished.project){
    notice(finished.state==='failed'?`Render failed: ${finished.error||'see Production activity'}`
      :`Render finished (${finished.state==='passed'?'technical checks passed':'needs review'}).`,finished.state==='failed');
    if(($('mixer-dock')||reviewShown())&&!stemState.deck)return renderWorkspace('Studio');
    const turn=state.turn, detail=await op('project',{project_id:finished.project});
    if(turn!==state.turn||state.detail?.project.id!==detail.project.id)return contextBar();
    Object.assign(state.detail,{current_candidate:detail.current_candidate,rendered_revision:detail.rendered_revision,rendered_source:detail.rendered_source,newest_render:detail.newest_render,render_stale:detail.render_stale});
    renderStudioSelection();repaintLevel();paintRenderControl();
  }
  // Charts are drawn after the render is ready (0.14.1); show them in Review once they are drawn.
  const drawn=jobs.find(job=>drawing.has(job.id)&&job.charts!=='pending'&&job.project===state.project);
  if(!finished&&drawn&&state.tab==='Studio'&&reviewShown()&&!stemState.deck)return renderWorkspace('Studio');
  contextBar();
}

const stemState={manifest:null,selected:[],settings:{},deck:null,controller:null,loop:null,request:0};
function drawMonitorControls(){
  const panel=$('stem-controls');
  if(panel&&state.detail&&state.production)panel.innerHTML=monitorMarkup(stemState,state.detail,state.production);
  if($('mixer-dock-status')&&state.detail&&state.production)$('mixer-dock-status').innerHTML=mixerStatus(state.detail,state.production);
  for(const input of document.querySelectorAll('#production-mixer-root [data-monitor]'))
    input.checked=Boolean(stemState.deck&&stemState.settings[input.dataset.stem]?.[input.dataset.monitor]);
  paintTrackControls();
}
let melodyPlan=null;
// Mute and Solo act on the loaded stems of a render when they are monitored, otherwise on the live song.
function headerMonitor(detail){
  const deck=stemState.deck, current=deck&&stemState.manifest?.project===detail.project.id;
  if(current)return {loaded:deck.stems.map(item=>item.id),settings:stemState.settings,audible:id=>deck.audible(id),source:'stems'};
  if(songLive()&&songPlayer.detail?.project.id===detail.project.id)
    return {loaded:songPlayer.tracks(),settings:songPlayer.monitor(),audible:id=>songPlayer.audible(id),source:'song'};
  return {loaded:null};
}
const setAttribute=(node,name,value)=>{if(node.getAttribute(name)!==value)node.setAttribute(name,value);};
function paintTrackControls(){
  const detail=state.detail;
  if(state.tab!=='Studio'||!detail)return;
  const headers=view.querySelectorAll('[data-track-header]');
  if(!headers.length)return;
  if(!melodyPlan){melodyPlan=import('/melody-plan.js').then(module=>{melodyPlan=module;paintTrackControls();});return;}
  if(melodyPlan instanceof Promise)return;
  const monitor=headerMonitor(detail), armed=dock.armed, p=detail.project;
  const writable=!detail.protected&&p.schema_version===2;
  for(const header of headers){
    const id=header.dataset.trackHeader, monitored=monitorState(monitor,id);
    for(const toggle of header.querySelectorAll('[data-action=track-monitor]')){
      const control=toggle.dataset.control, name=control==='mute'?'Mute':'Solo';
      setAttribute(toggle,'aria-pressed',String(monitored[control]));
      setAttribute(toggle,'aria-disabled',String(!monitored.available));
      setAttribute(toggle,'title',monitored.available?`${name}: temporary, ${monitored.source==='song'?'on the live song':'on the loaded stem'}; nothing is saved`:monitored.reason);
      setAttribute(toggle,'data-source',monitored.source||'');
    }
    header.toggleAttribute('data-silent',monitored.available&&!monitored.audible);
    const level=header.querySelector('[data-track-level]');
    if(level){
      setAttribute(level,'data-level',monitored.available?(monitored.audible?'live':'silent'):'none');
      setAttribute(level,'title',monitored.available?(monitored.source==='song'?'Level of the Track in the live song':'Level of the monitored stem'):monitored.reason);
      if(!monitored.available||!monitored.audible||(monitored.source==='song'&&!liveSong.playing()))level.style.setProperty('--level','0');
    }
    const arm=header.querySelector('[data-action=track-arm]');
    if(arm){
      const value=writable?armState(creationTargets(p,id,melodyPlan.melodyTargets),id,armed)
        :{tool:null,armed:false,reason:detail.protected?'This reference song is protected: nothing records onto it':'Recording onto a Track needs a v2 composition'};
      setAttribute(arm,'aria-pressed',String(value.armed));
      setAttribute(arm,'aria-disabled',String(!value.tool));
      setAttribute(arm,'title',value.reason);
      arm.dataset.tool=value.tool||'';
    }
  }
}
function setMonitor(id,control,value){
  if(state.detail&&headerMonitor(state.detail).source==='song'){songPlayer.controls(id,{[control]:value});return;}
  const settings=stemState.settings[id]??={};
  settings[control]=value;
  stemState.deck?.controls(id,{[control]:value});
  for(const input of document.querySelectorAll(`[data-stem="${CSS.escape(id)}"][data-monitor="${control}"]`)){
    if(input.type==='checkbox')input.checked=Boolean(value);else input.value=value;
    const output=input.parentElement.querySelector('output');
    if(output)output.value=value;
  }
  for(const label of document.querySelectorAll('[data-audible]'))
    label.textContent=stemState.deck?.audible(label.dataset.audible)?'Audible':'Muted';
  paintTrackControls();
}
function releaseMonitor(full=false){
  keyboardPanel?.release('transport');   // a transport source switch never leaves audition notes sounding
  stemState.request++;
  stemState.controller?.abort();
  stemState.controller=null;
  stemState.deck=null;
  stemState.loop=null;
  stemState.settings={};
  if(full===true){stemState.manifest=null;stemState.selected=[];}
  transport.release();
  drawMonitorControls();
}
function updateMonitorMeters(meters){
  for(const [id,value] of meters.tracks){
    const level=view.querySelector(`[data-track-level="${CSS.escape(id)}"][data-level=live]`);
    if(!level)continue;
    const fill=levelFraction(value).toFixed(2);
    if(level.style.getPropertyValue('--level')!==fill)level.style.setProperty('--level',fill);
  }
  const panel=$('stem-controls');
  if(!panel)return;
  const master=panel.querySelector('[data-master-meter]');
  if(master)master.value=meters.master;
  for(const [id,value] of meters.tracks){
    const meter=panel.querySelector(`[data-stem-meter="${CSS.escape(id)}"]`);
    if(meter)meter.value=value;
  }
}
function monitorChange(input){
  setMonitor(input.dataset.stem,input.dataset.monitor,input.type==='checkbox'?input.checked:Number(input.value));
}
async function prepareMonitor(detail,run){
  releaseMonitor(true);
  const request=stemState.request;
  let result;
  try{
    result=await op('stem_monitor_manifest',{project_id:detail.project.id,run});
  }catch(error){
    if(request!==stemState.request)return;
    throw error;
  }
  if(request!==stemState.request||state.project!==detail.project.id)return;
  stemState.manifest=result;
  let bytes=0;
  stemState.selected=result.stems.filter(stem=>{
    if(bytes+stem.decoded_bytes>result.pcm_budget)return false;
    bytes+=stem.decoded_bytes;return true;
  }).map(stem=>stem.id);
  drawMonitorControls();
  const chooser=$('monitor-prepare')?.elements.run;
  if(chooser)chooser.value=run||'base';
}
async function loadMonitor(selected){
  const manifest=stemState.manifest;
  if(!manifest)throw Error('Inspect a render before loading its stems.');
  releaseMonitor();
  stemState.selected=selected;
  const controller=stemState.controller=new AbortController();
  const started=performance.now();
  notice('Verifying and decoding the selected stems…');
  try{
    const deck=await loadStemSet(manifest,selected,controller.signal);
    if(stemState.controller!==controller){deck.close();return;}
    stemState.deck=deck;
    transport.loadDeck(deck,{kind:'Stem monitor',project:manifest.project,revision:manifest.revision,
      source:manifest.source,name:manifest.title});
    drawMonitorControls();
    notice(`Loaded ${deck.stems.length} stems in ${Math.round(performance.now()-started)} ms. Press Play to monitor.`);
  }catch(error){if(!controller.signal.aborted)throw error;}
  finally{if(stemState.controller===controller)stemState.controller=null;}
}
const formValues = form => Object.fromEntries(new FormData(form));
function changes(){return Object.fromEntries(Object.entries(formValues($('parameters'))).map(([k,v])=>[k,Number(v)]));}
const actions = {
  composition:(_,button,event)=>{
    if(inspectorShows!=='selection'&&selects(button.dataset.command)){inspectorShows='selection';remember('inspector-view','selection');$('review-toggle')?.setAttribute('aria-pressed','false');}
    return composition.command(button,state.detail,event);
  },
  'inspector-view':value=>value==='sample'?undefined:showStudioInspector(value),
  'review-toggle':()=>showStudioInspector(inspectorShows==='review'&&!inspector.hidden?'selection':'review'),
  'follow-playhead':()=>playhead.toggleFollow(),
  'song-play':()=>playSong(),
  'song-start':()=>songToStart(),
  'song-stop':()=>{transport.stop();paintSongBar();},
  'song-mark':(_,el,event)=>markHere(Boolean(event?.shiftKey)),
  'song-mark-go':()=>{const p=state.detail?.project, mark=places.mark(p?.id);if(mark==null)return;const at=timeMap(p).seconds(mark);if(!cueSong(at))transport.jump(at);paintSongBar();},
  'song-mode':value=>setPlayMode(value),
  'song-loop':()=>toggleSongLoop(),
  'song-record':()=>recordSong(),
  'song-click':()=>{liveSong.setMetronome(!songPlayer.metronome);notice(songPlayer.metronome?'Metronome on: it clicks every beat while the song plays (accented on the bar).':'Metronome off.');},
  'song-range-use':value=>{
    const detail=state.detail, p=detail?.project;
    if(!p)return;
    if(value==='clear'){places.setRange(p.id,null,{mode:'song'});return;}
    const range=value==='selected'?selectedExtent(detail):barsFrom(timeMap(p),places.mark(p.id)??heardBeat()??0,4,p.beats);
    if(!range){notice(value==='selected'?'Select a Clip, Audio Clip or Section first.':'The song is too short to select a passage.',true);return;}
    places.setRange(p.id,range);setPlayMode('selection');
  },
  'song-monitor':()=>{const at=playhead.beat(state.detail);if(cueRender(at!=null?timeMap(state.detail.project).seconds(at):0))transport.toggle();},
  understanding:value=>understanding.command(value,state.detail),
  performance:value=>performanceUI.command(value,state.detail).catch(error=>notice(error.message,true)),
  nav:tab=>navigate(tab), select:async id=>{await select(id);if(state.tab==='Atlas')fillLibrary();},
  play:async id=>{await select(id);actions['audition-selected']();},
  'voice-audition':async id=>{const result=await op('voice_audition',{voice_id:id});audition(result.name,audioURL(result.audio));},
  'audition-selected':()=>audition(state.selected.name,previewURL(state.selected.preview),state.selected.preview),
  'play-lab':()=>{const s=state.selected;const take=shapePreview(s);audition(s.name+' · preview',previewURL(take),take);},
  zoom:value=>{state.zoom=Math.max(.6,Math.min(8,state.zoom*Number(value)));fillLibrary();},
  pan:value=>{state.dx+=Number(value);fillLibrary();},'pan-y':value=>{state.dy+=Number(value);fillLibrary();},
  reset:()=>{state.zoom=1;state.dx=state.dy=0;fillLibrary();},
  'experiment-play':value=>{const [id,i]=value.split(':');const exp=state.experiments.find(e=>e.id===id);const v=exp.variants[i];audition(exp.source.name+' · '+v.changes[exp.parameter],v.audio?audioURL(v.audio):previewURL(v.preview),v.preview);},
  panel:(key,control,event)=>control?.closest?.('#tool-row')?toolTab(key,event):key==='editor'&&panels.editor&&control?.closest?.('#detail-dock')?closeEditor():togglePanel(key),
  'creative-dock':(tool,control,event)=>control?.closest?.('#tool-row')?toolTab(tool,event):openTool(tool,control),
  'track-mix':async id=>{
    if(inspectorShows==='review'){inspectorShows='selection';remember('inspector-view','selection');}
    await composition.command({dataset:{command:'track',value:id}},state.detail);
    if(inspector.hidden)togglePanel('inspector');
    const mix=$('track-mix');
    mix?.scrollIntoView({block:'nearest'});
    mix?.querySelector('input,select,button')?.focus({preventScroll:true});
  },
  'live-monitor':(id,control)=>{const values=songPlayer.monitor()[id]||{}, what=control.dataset.control;songPlayer.controls(id,{[what]:!values[what]});},
  'live-preview':id=>{const track=state.detail?.project.tracks?.find(t=>t.id===id);if(track)previewTrack(id,{label:track.name||id});},
  'live-restore':()=>restoreMix(),
  'song-preview':()=>previewSelected(),
  'track-monitor':async(id,control)=>{
    const detail=state.detail, monitored=monitorState(headerMonitor(detail),id), what=control.dataset.control;
    if(monitored.available)return setMonitor(id,what,!monitored[what]);
    if(!panels.mixer)await togglePanel('mixer');
    notice(monitored.reason+'.');
    (view.querySelector('#mixer-dock [data-action=mixer-monitor]')||view.querySelector('#mixer-dock #monitor-prepare button'))?.focus({preventScroll:true});
  },
  'track-arm':async(id,control)=>{
    const tool=control.dataset.tool;
    if(!tool)return notice(control.title+'.');
    if(control.getAttribute('aria-pressed')==='true')return dock.close();
    const detail=state.detail, targets=creationTargets(detail.project,id,(await import('/melody-plan.js')).melodyTargets);
    if(state.detail!==detail)return;
    toolOpener=control;
    await dock.begin({tool,beat:dock.anchor,target:targets[tool]});
    paintTrackControls();
  },
  'mixer-monitor':async()=>{
    const detail=state.detail, chooser=$('monitor-prepare')?.elements.run;
    if(!chooser)throw Error('Render the project with track stems to monitor them.');
    const run=chooser.value==='base'?null:chooser.value;
    await prepareMonitor(detail,run);
    if(state.detail!==detail||!stemState.manifest)return;
    await loadMonitor(stemState.selected);
  },
  'mixer-open':async()=>{
    if(!panels.mixer)await togglePanel('mixer');
    $('mixer-dock')?.scrollIntoView({block:'nearest'});
  },
  'mixer-expand':()=>{
    panels.mixerExpanded=!panels.mixerExpanded;remember('mixer-expanded',panels.mixerExpanded);
    const button=view.querySelector('[data-action=mixer-expand]');
    if(button){button.setAttribute('aria-pressed',String(panels.mixerExpanded));button.title=panels.mixerExpanded?'Show the Timeline again':'Give the centre to the Mixer';}
    renderPanels();
  },
  'arrangement-create':(_,control)=>creator.open(control),
  'beat-edit':(clip,control)=>{toolOpener=control;return creator.editRhythm(clip);},
  'studio-open':arrival=>navigate('Studio').then(()=>arrive(arrival)),
  'sample-source':id=>{state.sampleSource=id;return navigate('Sample');},
  'resource-kind':kind=>{state.kind=kind;return navigate('Library');},
  'resource-place':(id,control)=>{
    if(control.getAttribute('aria-disabled')==='true')throw new Error(control.title+'.');
    const detail=state.detail, selected=composition.selection.project===detail.project.id?composition.selection.track:null;
    return placeResource(control.dataset.kind,id,{track:selected,beat:resourceBeat(detail)});
  },
  'sound-view':mode=>{state.libraryView=mode==='List'?'List':'Grid';return navigate(['Atlas','Matrix'].includes(mode)?mode:'Library');},
  'browse-sounds':()=>{state.kind='sound-object';return navigate('Library');},
  'project-format':format=>{state.directoryFormat=format;remember('project-format',format);return renderWorkspace('Projects');},
  'open-project':id=>{chooseProject(id);state.scrollToProject=true;return navigate('Projects');},
  'open-studio':id=>{chooseProject(id);return navigate('Studio');},
  'new-project':()=>newProject.open(),
  'open-detail':()=>{
    const block=view.querySelector(clipSelector(selectedClip(composition.selection)));
    if(block)return editInPlace(block);
    if(!panels.editor)togglePanel('editor');
  },
  'run-monitor':async run=>{
    const project=state.project;
    if(state.tab!=='Studio')await navigate('Studio');
    if(!panels.mixer)await togglePanel('mixer');
    if(state.project===project&&$('mixer-dock'))await prepareMonitor(state.detail,run==='base'?null:run);
  },
  'monitor-release':()=>releaseMonitor(),
  'monitor-unloop':()=>{stemState.deck?.setLoop(null);stemState.loop=null;drawMonitorControls();},
  'monitor-apply':async id=>{
    const detail=state.detail;
    if(stemState.manifest?.source!==detail.revision)throw Error('Apply monitor gain only from a render of the current composition.');
    const track=[...detail.project.tracks,...(detail.project.vocal_tracks||[]),...(detail.project.audio_tracks||[])].find(track=>track.id===id);
    const delta=stemState.settings[id]?.db||0;
    if(!delta){notice('Monitor gain is already at 0 dB.');return;}
    await op('track_mix_edit',{project_id:state.project,revision:detail.revision,track_id:id,
      changes:{gain_db:track.gain_db+delta}});
    await refreshStudio();
    notice('Production gain updated. Rerender to hear it in the production mix.');
  },
  'open-instruments':()=>openDetail('.graph-instruments'),
  'open-vocal-editor':()=>openDetail('.vocal-authoring'),
  'load-vocal-voices':async()=>{state.vocalVoices=await op('library',{kind:'voice'});await refreshStudio();},
  'use-voice':async id=>{
    composition.selection.voiceProfile=id;
    state.vocalVoices=await op('library',{kind:'voice'});
    await navigate('Studio');
    await openDetail('.vocal-authoring');
  },
  'select-vocal-phrase':async id=>{
    await composition.command({dataset:{command:'phrase',value:id}},state.detail);
    if(!panels.editor)togglePanel('editor');
  },
  'audition-phrase':async value=>{
    const {id,newTake}=JSON.parse(value);
    const detail=state.detail;
    const result=await op('vocal_phrase_audition',{project_id:detail.project.id,revision:detail.revision,phrase_id:id,
      new_take:Boolean(newTake),retain:Boolean(newTake)});
    if(state.detail?.project.id!==detail.project.id||state.detail.revision!==detail.revision||
       composition.selection.phrase!==id)return;
    state.vocalAudition={id,...result};
    transport.load(result.name,audioURL(result.audio),null,{kind:'Vocal audition'});
    renderStudioSelection();
  },
  'vocal-remove':async()=>{
    const detail=state.detail,{track,authored}=vocalPhrase(detail,composition.selection.phrase);
    await composition.vocalMutation(detail,'vocal_phrase_remove',{track_id:track.id,phrase_id:authored.id});
  },
  'use-sound':async()=>{
    if(!state.project)throw Error('Choose a project in Studio first.');
    const detail=await op('project',{project_id:state.project});
    if(detail.protected||detail.project.schema_version===2&&state.selected?.primitive!=='graph')
      throw Error('Choose an editable project and a compatible Sound Object.');
    instrumentSelection={project:state.project,open:true};
    await navigate('Studio');
    return openDetail('.graph-instruments');
  },
  'manage-instrument':async id=>{
    instrumentSelection={project:state.project,instrument:id,open:true};
    if(state.tab!=='Studio')await navigate('Studio');
    await openDetail('.graph-instruments');
  },
  'graph-library':()=>{state.definition='graph';state.kind='sound-object';return navigate('Library');},
  'graph-source-open':async id=>{
    const asset=instrumentAsset(id);
    await graphLab.open(asset.sound_owner,asset.graph_id,asset.graph_revision);
    await navigate('Construct');
  },
  'graph-source-sound':async id=>{
    const asset=instrumentAsset(id);
    state.selected=await op('graph_sound_inspect',{project_id:asset.sound_owner,sound_id:asset.source,graph_revision:asset.graph_revision});
    await navigate('Lab');
  },
  'graph-source-revisions':async id=>{
    const project=state.project;
    const result=await op('graph_instrument_revisions',{project_id:project,instrument_id:id});
    if(state.project!==project||state.tab!=='Studio')return;
    instrumentSelection={project,instrument:id,open:true,revisions:{instrument:id,items:result.revisions}};
    renderStudioSelection();
    const source=document.querySelector('.graph-instrument-source');
    if(source)source.open=true;
    if(!result.revisions.length)notice('No selectable revisions. Choose a Sound Object for explicit replacement.');
  },
  'native-duplicate':async id=>{
    const detail=state.detail;
    const result=await op('native_instrument_duplicate',{project_id:detail.project.id,revision:detail.revision,instrument_id:id});
    instrumentSelection={project:detail.project.id,instrument:result.changed.id,open:true};
    await refreshStudio();notice('Independent Instrument copy saved. Assign it to a track to use it.');
  },
  'native-revisions':async id=>{
    const project=state.project;
    const result=await op('native_instrument_revisions',{project_id:project,instrument_id:id});
    if(state.project!==project||state.tab!=='Studio')return;
    instrumentSelection={...instrumentSelection,project,instrument:id,open:true,native:{instrument:id,revisions:result.revisions}};
    renderStudioSelection();
    notice(result.revisions.length>1?'Graph revisions loaded. The Instrument keeps its pin until you select one.':'The graph has no other revisions.');
  },
  'native-open':async id=>{
    const pin=state.detail.project.instruments.find(item=>item.id===id)?.native?.graph;
    if(!pin?.owner)throw Error('Shared graphs open from their own project.');
    await graphLab.open(pin.owner,pin.id,pin.revision);
    await navigate('Construct');
  },
  'native-audition':async value=>{
    const [id,key]=value.split(':'), project=state.project;
    const kind=instrumentSelection.audition?.kind||'note';
    notice('Rendering offline audition…');
    const result=await op('native_audition',{project_id:project,instrument_id:id,kind,key:Number(key),velocity:100,seconds:1});
    if(state.project!==project||state.tab!=='Studio')return;
    instrumentSelection={...instrumentSelection,project,instrument:id,open:true,
      audition:{...instrumentSelection.audition,kind,instrument:id,result}};
    transport.load(`Offline audition · ${kind} · key ${key}`,audioURL(result.audio),null,{kind:'Instrument audition'},true);
    renderStudioSelection();
    notice('Offline audition ready.');
  },
  'library-pattern':async id=>{await navigate('Studio');await composition.command({dataset:{command:'pattern',value:id}},state.detail);await openDetail('.piano-roll');},
  'catalog-play':id=>{const p=state.projects.find(item=>item.id===id);if(!p?.candidate)return;
    const detail=state.detail?.project.id===id?state.detail:null;
    transport.load(p.title,audioURL({project:id,group:'Masters',name:p.candidate}),null,{kind:'Arrangement',project:id,revision:p.render.revision,source:p.render.source_revision??null});},
  'retained-play':value=>{
    const choice=value.startsWith('{')?JSON.parse(value):{phrase:value};
    const track=state.detail.execution_tracks.find(track=>track.phrases?.some(item=>item.id===choice.phrase));
    const phrase=track?.phrases.find(item=>item.id===choice.phrase);
    const take=choice.take||phrase?.retained_take;
    transport.load(track?.name||'Retained performance',
      audioURL({project:state.project,take:choice.phrase,...(take?{performance:take}:{})}),null,
      {kind:'Retained take',identity:take?.slice(0,12),project:state.project,source:choice.intent},true);
  },
  'take-details':async value=>{
    const {phrase,take}=JSON.parse(value), project=state.project;
    const evidence=await op('vocal_take_inspect',{project_id:project,phrase_id:phrase,take});
    if(state.project!==project)return;
    const panel=view.querySelector(`[data-take-info="${CSS.escape(take)}"]`);
    if(!panel)return;
    panel.innerHTML=`<details open><summary>${escape(evidence.renderer.engine||'Renderer')} · ${evidence.duration.toFixed(2)} s · ${evidence.compatible?'Matches phrase':'Different performance intent'}</summary>
       <small>${evidence.source_revision?'Source '+escape(evidence.source_revision.slice(0,12)):'Source revision was not recorded for this take'}</small>
       ${json(evidence)}</details>`;
  },
  'choose-take':async value=>{
    const {phrase,take}=JSON.parse(value);
    await op('vocal_take_select',{project_id:state.project,revision:state.detail.revision,phrase_id:phrase,take});
    await refreshStudio();
    notice('Selected this retained take for production.');
  },
  'unchoose-take':async value=>{
    const {phrase}=JSON.parse(value);
    await op('vocal_take_unselect',{project_id:state.project,revision:state.detail.revision,phrase_id:phrase});
    await refreshStudio();
    notice('The phrase is sung again for this intent. Every retained take file is kept.');
  },
  'render-media':value=>{const {run,file,revision,source,composition}=JSON.parse(value);
    transport.load(file.name,audioURL({project:state.project,...(run?{archive:run}:{}),...file}),null,
      {kind:file.group==='Masters'?'Arrangement':'Stem audition',project:state.project,revision,source,composition},true);},
  'project-play':value=>{const [group,name]=value.split('|'), detail=state.detail;
    transport.load(detail.project.title,audioURL({project:state.project,group,name}),null,{kind:group==='Masters'?'Arrangement':'Audition',
      project:state.project,revision:detail.rendered_revision,source:detail.rendered_source??null});},
  'render-project':async()=>{const job=await op('render',{project_id:state.project});await updateJobs();
    if(job.state==='queued')notice(`Render queued${job.position?` (position ${job.position})`:''}. It starts when the render before it is done.`);},
  'cancel-job':async id=>{try{await op('job_cancel',{job:id});}catch(error){notice(error.message,true);}await updateJobs();},
  'draw-charts':async run=>{
    const drawn=await op('production_charts',{project_id:state.project,...(run==='base'?{}:{run})});
    notice(drawn.state==='available'?'The charts are drawn.':`The charts could not be drawn: ${drawn.error||drawn.state}`,drawn.state!=='available');
    if(state.tab==='Studio'&&reviewShown())await renderWorkspace('Studio');
  },
  production:value=>productionUI.command(value,state.detail),
  'ab-pick':async value=>{
    const choice=JSON.parse(value);
    closeAB();
    ab.slots[choice.slot]=choice;ab.buffers[choice.slot]=null;ab.waves=null;
    ab.matchable=ab.slots.every(item=>item&&Number.isFinite(item.lufs))?true:ab.slots.every(Boolean)?false:null;
    await refreshStudio();
  },
  'ab-play':async()=>{
    closeAB();
    // The page's one clock and decoded-audio budget (#88); a render decoded elsewhere on the page is shared.
    ab.context=pageContext();
    const held=ab.held;
    const decode=async item=>{
      const response=await fetch(audioURL({project:state.project,...(item.run?{archive:item.run}:{}),...item.file}));
      const size=Number(response.headers.get('Content-Length')||0);
      if(size>256*1024*1024)throw new Error('This render is too large to decode for A/B listening.');
      const decoded=await decodeShared(await response.arrayBuffer(),{label:'This render'});
      held.push(decoded);
      return decoded.buffer;
    };
    let a,b;
    try{[a,b]=await Promise.all(ab.slots.map(decode));}
    catch(error){if(ab.held===held)closeAB();throw error;}
    if(ab.held!==held||ab.context===null){for(const item of held.splice(0))item.release();return;}
    ab.graph=createABGraph(ab.context,{buffer:a,lufs:ab.slots[0].lufs},{buffer:b,lufs:ab.slots[1].lufs});
    ab.graph.setMatching(ab.match);ab.graph.choose(ab.active);ab.graph.start(0);
    ab.waves=[a,b].map(envelope);
    await refreshStudio();
  },
  'ab-stop':()=>closeAB(),
  'ab-choose':async value=>{ab.active=Number(value);ab.graph?.choose(ab.active);await refreshStudio();},
  'play-master':id=>transport.load(state.masters?.find(m=>m.path.split('/').at(-1)===id)?.title||id,audioURL({master:id}),null,{kind:'Accepted master'}),
  'play-job':id=>{const job=state.jobs.find(j=>j.id===id);transport.load(job.candidate,audioURL({run:id,project:job.project}),null,
    {kind:'Arrangement',project:job.project,revision:job.revision,source:job.source});}
};
document.addEventListener('click',async e=>{
  if(state.tab==='Studio'&&(dock.onLaneClick(e)||creator.onLaneClick(e)))return;
  const el=e.target.closest('[data-action]');if(!el)return;
  try{await actions[el.dataset.action](el.dataset.value,el,e);}catch(err){notice(err.message,true);}
});
document.addEventListener('keydown',e=>{if(e.target.matches('.point')&&(e.key==='Enter'||e.key===' ')){e.preventDefault();e.target.dispatchEvent(new MouseEvent('click',{bubbles:true}));}});
document.addEventListener('change',e=>{if(e.target.closest?.('#creative-dock'))queueMicrotask(paintTrackControls);});
document.addEventListener('change',async e=>{
  if(['compose-snap','compose-roll-snap','compose-pattern-revision'].includes(e.target.id)){await composition.change(e.target);return;}
  if(e.target.name==='song-count'){liveSong.setCountIn(Number(e.target.value));dock.refreshStrip();return;}
  if(['song-range-from','song-range-to'].includes(e.target.name)&&state.detail){
    const p=state.detail.project, map=timeMap(p), value=name=>Number(document.querySelector(`[name=${name}]`)?.value);
    const range=barSpan(map,value('song-range-from'),value('song-range-to'),p.beats);
    if(!range){notice('Those bars are not in the song.',true);paintSongBar();return;}
    places.setRange(p.id,range);setPlayMode('selection');return;
  }
  if(e.target.id==='performance-select'){await performanceUI.select(e.target,state.detail);return;}
  if(e.target.id==='production-select'){await productionUI.select(e.target,state.detail);return;}
  if(e.target.id==='ab-match'){ab.match=e.target.checked;ab.graph?.setMatching(ab.match);return;}
  if(e.target.name==='delivery'&&e.target.form?.dataset.vocalForm){
    const singing=e.target.form.querySelector('.vocal-singing');
    if(singing)singing.hidden=singing.disabled=e.target.value!=='sung';
    return;
  }
  if(e.target.name==='audition_kind'||e.target.name==='audition_base'){
    const audition={...instrumentSelection.audition};
    if(e.target.name==='audition_kind')audition.kind=e.target.value;else audition.base=Number(e.target.value);
    instrumentSelection={...instrumentSelection,project:state.project,open:true,audition};
    if(e.target.name==='audition_base')renderStudioSelection();
    return;
  }
  if(e.target.name==='graph_instrument_picker'){
    instrumentSelection={project:state.project,instrument:e.target.value,open:true};
    renderStudioSelection();
    return;
  }
  if(e.target.name==='mode'&&e.target.form?.dataset.instrumentForm==='create'){
    const tuning=e.target.form.querySelector('[data-graph-tuning]');
    tuning.hidden=tuning.disabled=e.target.value!=='chromatic';
    return;
  }
  if(e.target.name==='replace_track'){
    $('sampler-notes').hidden=Boolean(e.target.value);
    return;
  }
  if(e.target.id==='sampler-mode'){
    const tuning=$('sampler-tuning');
    tuning.hidden=tuning.disabled=e.target.value!=='chromatic';
    return;
  }
  if(e.target.id==='project-sort'){state.projectSort=e.target.value;projectFilter();return;}
  const keys={definition:'definition',morphology:'morphology',kind:'kind',sort:'sort',band:'band','axis-x':'x','axis-y':'y',project:'project',profile:'profile'};
  const key=keys[e.target.id];if(!key)return;state[key]=e.target.value;
  const count=document.querySelector('.library-filters .filter-count');if(count)count.textContent=filterCount();
  try{if(['x','y'].includes(key))fillLibrary();else if(key==='project'){chooseProject(e.target.value);await navigate(state.tab);}else await loadLibrary();}
  catch(err){notice(err.message,true);}
});
let search;
document.addEventListener('input',e=>{
  if(e.target.dataset.monitor)monitorChange(e.target);
  if(e.target.name==='live-volume')songPlayer.controls(e.target.dataset.track,{volume:Number(e.target.value)});
  if(e.target.id==='project-search'){state.projectQuery=e.target.value;projectFilter();}
  if(e.target.id==='query'){state.query=e.target.value;clearTimeout(search);search=setTimeout(()=>loadLibrary().catch(err=>notice(err.message,true)),170);}
  if(e.target.dataset.param){const el=e.target,v=el.dataset.log==='true'?Math.exp(Number(el.value)):Number(el.value);
    const target=$('parameter-'+el.dataset.param);target.value=target.step==='1'?Math.round(v):Number(v.toPrecision(5));}
});
document.addEventListener('submit',async e=>{
  e.preventDefault();const form=e.target, formId=form.getAttribute('id'), values=formValues(form), s=state.selected;
  const submit=form.querySelector('button');if(submit)submit.disabled=true;
  try{
    if(formId==='monitor-prepare')await prepareMonitor(state.detail,values.run==='base'?null:values.run);
    if(formId==='monitor-load')await loadMonitor(new FormData(form).getAll('stem'));
    if(formId==='monitor-loop'){
      const range={start:Number(values.start),end:Number(values.end)};
      stemState.deck?.setLoop(range);
      stemState.loop=range;
      drawMonitorControls();
    }
    if(form.dataset.composeForm) await composition.submit(form,state.detail);
    if(form.dataset.understandingForm) await understanding.submit(form,state.detail,e.submitter);
    if(form.dataset.performanceForm) await performanceUI.submit(form,state.detail,e.submitter);
    if(form.dataset.productionForm) await productionUI.submit(form,state.detail,e.submitter);
    if(form.dataset.vocalForm){
      const [action,args]=vocalPayload(form,state.detail,composition.selection);
      await composition.vocalMutation(state.detail,action,args);
    }
    if(form.dataset.trackMix){
      const {gain_db,pan,bus,highpass,lowpass,reverb,room}=values;
      await op('track_mix_edit',{project_id:state.project,revision:state.detail.revision,track_id:form.dataset.trackMix,
        changes:{gain_db:Number(gain_db),pan:Number(pan),...(bus?{bus}:{}),
          effects:{highpass:Number(highpass),lowpass:Number(lowpass),reverb:Number(reverb),room:Number(room)}}});
      await refreshStudio();
    }
    if(formId==='parameters'){
      const preview=s.primitive==='graph'
        ?await op('graph_sound_preview',{sound_id:s.resource_id,project_id:s.project_id,assignments:changes(),graph_revision:s.applied_graph_revision})
        :await op('preview',{sound_id:s.id,changes:changes()});
      if(state.selected!==s||state.tab!=='Lab')return;
      state.last={id:s.id,revision:previewRevision(s),preview};await navigate('Lab');
    }
    if(formId==='variant'){state.selected=await op('variant',{sound_id:s.id,name:values.name,changes:changes(),revision:s.revision});libraryCache.clear();showInspector();await navigate('Lab');notice('Variant saved.');}
    if(formId==='sweep'){await op('sweep',{sound_id:s.id,parameter:values.parameter,values:values.values.split(',').map(Number)});await navigate('Experiments');}
    if(form.dataset.instrumentForm){
      const detail=state.detail;
      const [operation,args]=instrumentRequest(form,values,s);
      const result=await op(operation,{project_id:detail.project.id,revision:detail.revision,...args});
      if(state.project!==detail.project.id||state.tab!=='Studio')return;
      const instrument=result.changed.instrument?.id||
        (typeof result.changed.instrument==='string'?result.changed.instrument:result.changed.id);
      if(operation==='instrument_track_create'||operation==='instrument_track_assign')
        Object.assign(composition.selection,{track:result.changed.id,context:'track',clip:null});
      instrumentSelection={project:detail.project.id,instrument,open:true};
      await refreshStudio();
      const names=result.changed.track_ids?.map(id=>result.project.tracks.find(track=>track.id===id)?.name);
      notice(names?.length?'Updated tracks: '+names.join(', '):'Instrument change saved.');
    }
    if(formId==='add-sound'){
      const samplePitch=values.sampler_mode==='chromatic'
        ? {mode:'chromatic',root_key:Number(values.root_key),tune_cents:Number(values.tune_cents)}
        : {mode:'native'};
      const context={project_id:state.project,revision:state.detail.revision,sample_pitch:samplePitch};
      if(s.primitive==='graph'){
        const target=values.replace_track?{replace_track:values.replace_track}:{notes:JSON.parse(values.notes)};
        await op('graph_sample_assign',{...context,...target,sound_id:s.resource_id,owner_id:s.project_id});
      }else await op('add_sound',{...context,sound_id:s.id,notes:JSON.parse(values.notes)});
      await refreshStudio();
    }
  }catch(err){notice(err.message,true);}finally{if(submit)submit.disabled=false;}
});
let pointer=null;
function cancelPointer(){
  if(!pointer)return;
  pointer=null;
}
document.addEventListener('pointerdown',event=>{
  if(event.button!==0)return;
  const resize=event.target.closest('[data-resize]');
  if(resize){
    const key=resize.dataset.resize, {centre,tool}=studioCentre();
    pointer={kind:'resize',key,x:event.clientX,y:event.clientY,size:key==='creative'?tool?.offsetHeight:sizes[key],space:key==='creative'&&centre&&tool?toolSpace(centre,tool):0};
    event.preventDefault();return;
  }
  if(event.target.closest('#atlas')&&!event.target.closest('.point')){
    const atlas=$('atlas');
    pointer={kind:'atlas',x:event.clientX,y:event.clientY,dx:state.dx,dy:state.dy,scale:640/atlas.getBoundingClientRect().width};return;
  }

});
document.addEventListener('pointermove',event=>{
  if(!pointer)return;
  const dx=event.clientX-pointer.x, dy=event.clientY-pointer.y;
  if(pointer.kind==='resize'){
    const {key,size,space}=pointer;
    if(key==='creative'){if(space)setProportion(dock.tool,shareOf(size-dy,space));return;}
    const {min,max}=LAYOUT.side[key];
    sizes[key]=Math.max(min,Math.min(max,size+(key==='resources'?dx:key==='inspector'?-dx:-dy)));
    renderPanels();
  } else if(pointer.kind==='atlas') {
    state.dx=pointer.dx+dx*pointer.scale;
    state.dy=pointer.dy+dy*pointer.scale;fillLibrary();
  }
});
document.addEventListener('pointercancel',cancelPointer);
document.addEventListener('pointerup',async event=>{
  const data=pointer;
  cancelPointer();
  if(!data)return;
  if(data.kind==='resize'){if(data.key==='creative')saveLayout();else remember(SIZE_KEYS[data.key],sizes[data.key]);return;}

});
document.addEventListener('dblclick',event=>{
  const block=event.target.closest('.arrangement-scroll .music-block');
  if(block&&clipTarget(block)&&state.tab==='Studio')editInPlace(block).catch(error=>notice(error.message,true));
});
document.addEventListener('wheel',event=>{
  const atlas=event.target.closest('#atlas');
  if(!atlas)return;
  event.preventDefault();
  const bounds=atlas.getBoundingClientRect();
  const x=(event.clientX-bounds.left)*640/bounds.width-335;
  const y=(event.clientY-bounds.top)*388/bounds.height-202.5;
  const old=state.zoom;
  state.zoom=Math.max(.6,Math.min(8,old*(event.deltaY<0?1.14:1/1.14)));
  const scale=state.zoom/old;
  state.dx=x+(state.dx-x)*scale;state.dy=y+(state.dy-y)*scale;
  fillLibrary();
},{passive:false});
document.addEventListener('keydown',async event=>{
  if(event.key==='Escape'&&pointer) {
    cancelPointer();
    return;
  }
  if(event.defaultPrevented||event.target.closest('input,textarea,select,[contenteditable=true]'))return;
  if(state.tab==='Studio'&&(dock.onLaneKey(event)||creator.onKey(event)))return;
  // Arrow keys move focus between Clips without changing the selection; Enter or Space selects.
  const block=event.target.closest?.('.music-block,.section-marker');
  if(block&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)&&!event.altKey&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey){
    const target=neighbourBlock(block,event.key);
    if(target){event.preventDefault();target.focus();target.scrollIntoView({block:'nearest',inline:'nearest'});}
    return;
  }
  if(event.key==='Enter'&&!event.altKey&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey&&state.tab==='Studio'
    &&clipTarget(event.target)&&event.target.closest('.arrangement-scroll')&&event.target.getAttribute('aria-pressed')==='true'){
    event.preventDefault();editInPlace(event.target).catch(error=>notice(error.message,true));return;
  }
  if(event.key==='Escape'&&state.tab==='Studio'&&panels.editor&&event.target.closest('#detail-dock')){
    event.preventDefault();closeEditor().catch(error=>notice(error.message,true));return;
  }
  if(event.key==='Escape'&&state.tab==='Studio'&&event.target.closest('.arrangement-scroll')){
    composition.clearSelection?.();renderStudioSelection();return;
  }
  if(state.tab==='Studio'&&state.detail?.project.schema_version===2&&(event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey
    &&event.key.toLowerCase()==='a'&&event.target.closest?.('.arrangement-scroll')){
    event.preventDefault();
    const keys=await composition.selectMany(state.detail,composition.material(state.detail).map(item=>item.key));
    if(keys.length)notice(`Selected ${describeSelection(keys)}.`);
    return;
  }
  // Ctrl+C, X and V belong to the Timeline only with the focus in it and no text selected; everywhere else they stay native.
  const clipboardKey=(event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&{c:'copy',x:'cut',v:'paste'}[event.key.toLowerCase()];
  if(clipboardKey&&state.tab==='Studio'&&state.detail?.project.schema_version===2&&event.target.closest?.('.arrangement-scroll')&&!getSelection()?.toString()){
    event.preventDefault();
    try{await composition[clipboardKey](state.detail);}catch(error){notice(error.message,true);}
    return;
  }
  if(event.key!=='Delete'||!editableStudio()||event.target.closest?.('.creative-dock'))return;
  if(event.target.closest('.arrangement-scroll')&&composition.selectedKeys(state.detail).length){
    event.preventDefault();
    try{await composition.removeSelection(state.detail);}catch(error){notice(error.message,true);}
    return;
  }
  if(!(composition.selection.context==='event'&&composition.selection.event&&event.target.closest('.piano-scroll')))return;
  event.preventDefault();
  try{await composition.command({dataset:{command:'event_remove'}},state.detail);}catch(error){notice(error.message,true);}
});
const editableStudio=()=>state.tab==='Studio'&&state.detail&&!state.detail.protected;
const outsideDock=event=>!event.target.closest?.('.creative-dock');
const runCommand=command=>composition.command({dataset:{command}},state.detail).catch(error=>notice(error.message,true));
installShortcuts({studio:()=>state.tab==='Studio'});
registerAction('transport.play',{run:()=>state.tab==='Studio'&&state.detail&&!transport.context()?playSong():transport.toggle()});
registerAction('transport.mark',{available:()=>state.tab==='Studio'&&Boolean(state.detail),run:event=>markHere(event.shiftKey)});
registerAction('song.preview',{available:()=>state.tab==='Studio'&&Boolean(state.detail)&&songLive(),run:()=>previewSelected()});
// L: the recording loop of the open Keyboard or Microphone when it shows one (left alone while it records), otherwise
// the song transport's Loop.
registerAction('tool.record',{available:()=>state.tab==='Studio'&&Boolean(state.detail),run:()=>{void recordSong();return true;}});
registerAction('tool.loop',{available:()=>state.tab==='Studio'&&Boolean(state.detail),run:()=>{
  const recording=[...document.querySelectorAll('#creative-dock input[name=overdub-loop]')].find(box=>box.getClientRects().length);
  if(recording){if(recording.disabled)return false;recording.click();return true;}
  return toggleSongLoop();
}});
// Home and Escape act on the song transport only where nothing else claims them: outside text, Clips, sliders,
// menus, editors, the timeline and the dock, with no sheet, dialog, menu, scrub or musical keys open.
const transportKeyFree=event=>state.tab==='Studio'&&Boolean(state.detail)&&!event.defaultPrevented&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey
  &&!event.target.closest?.('input,textarea,select,[contenteditable],.music-block,.section-marker,[role=slider],[role=separator],[role=menu],details[open],dialog,.creative-dock,#detail-dock,.arrangement-scroll,.piano-scroll,[data-beat-maker],[data-take-scroll]')
  &&!document.querySelector('dialog[open],[aria-modal=true],.shell.nav-open,details.toolbar-menu[open]')&&!document.body.classList.contains('musical-keys')&&!transport.scrubbing();
// Backspace returns to the start from anywhere in the Studio, the timeline and Clips included, where it edits nothing:
// never in text, sliders, menus, dialogs, the dock tools or curve points, whose Backspace removes.
const startKeyFree=event=>state.tab==='Studio'&&Boolean(state.detail)&&!event.defaultPrevented&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey
  &&!event.target.closest?.('input,textarea,select,[contenteditable],[role=slider],[role=separator],[role=menu],[role=listbox],details[open],dialog,.creative-dock,[data-beat-maker],[data-take-scroll],.curve-point')
  &&!document.querySelector('dialog[open],[aria-modal=true],.shell.nav-open,details.toolbar-menu[open]')&&!document.body.classList.contains('musical-keys')&&!transport.scrubbing();
document.addEventListener('keydown',event=>{
  if(event.key!=='Backspace'||!startKeyFree(event))return;
  event.preventDefault();
  if(!event.repeat)songToStart();
});
// Enter marks the insertion point while the song plays, where the focus is on no control that Enter would press.
const ENTER_PRESSES='button,a[href],summary,[role=button],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=radio],[tabindex]:not(#view)';
document.addEventListener('keydown',event=>{
  if(!['Home','Escape','Enter'].includes(event.key)||!transportKeyFree(event))return;
  if(event.key==='Enter'){
    if(event.repeat||!holdsSong()||!transport.active()||event.target.closest?.(ENTER_PRESSES))return;
    event.preventDefault();markHere(false);return;
  }
  if(event.key==='Home'){event.preventDefault();songToStart();return;}
  if(transport.active()){event.preventDefault();transport.stop();paintSongBar();}
});
// Inside the creative dock, Delete and Undo belong to the draft (its editor has its own keys); they never edit the arrangement
// from there (#65).
registerAction('composition.undo',{available:event=>editableStudio()&&outsideDock(event)&&state.detail.can_undo,run:()=>runCommand('composition_undo')});
registerAction('composition.redo',{available:event=>editableStudio()&&outsideDock(event)&&state.detail.can_redo,run:()=>runCommand('composition_redo')});
registerAction('clip.duplicate',{available:event=>editableStudio()&&state.detail.project.schema_version===2&&
  Boolean(event.target.closest?.('.arrangement-scroll'))&&composition.selectedKeys(state.detail).length>0,
  run:()=>composition.duplicate(state.detail).catch(error=>notice(error.message,true))});
registerAction('clip.group',{available:event=>editableStudio()&&state.detail.project.schema_version===2&&Boolean(event.target.closest?.('.arrangement-scroll'))&&composition.canGroup(state.detail),
  run:()=>composition.group(state.detail).catch(error=>notice(error.message,true))});
registerAction('clip.ungroup',{available:event=>editableStudio()&&state.detail.project.schema_version===2&&Boolean(event.target.closest?.('.arrangement-scroll'))&&composition.canUngroup(state.detail),
  run:()=>composition.ungroup(state.detail).catch(error=>notice(error.message,true))});
registerAction('review.toggle',{available:()=>state.tab==='Studio'&&Boolean($('arrangement-scroll')),run:()=>showStudioInspector(inspectorShows==='review'&&!inspector.hidden?'selection':'review')});
registerAction('mixer.toggle',{available:()=>state.tab==='Studio'&&Boolean($('arrangement-scroll')),run:()=>togglePanel('mixer')});
registerAction('focus.arrangement',{available:()=>state.tab==='Studio'&&Boolean($('arrangement-scroll')),
  run:()=>(layout.focused&&focusTool(layout.focused,false),view.querySelector('.arrangement-scroll .music-block[aria-pressed=true]')||$('arrangement-scroll')).focus()});

function neighbourBlock(block,key){
  const lane=block.closest('.track-lane');
  const start=node=>node.getBoundingClientRect().left;
  const inLane=[...lane.querySelectorAll(':scope > .music-block,:scope > .section-marker')].sort((a,b)=>start(a)-start(b));
  const index=inLane.indexOf(block);
  if(key==='ArrowLeft')return inLane[index-1];
  if(key==='ArrowRight')return inLane[index+1];
  if(key==='Home')return inLane[0];
  if(key==='End')return inLane.at(-1);
  // Up and down: nearest block in the adjacent lane that has material.
  const lanes=[...view.querySelectorAll('.arrangement-grid .track-lane')].filter(item=>item.querySelector('.music-block,.section-marker'));
  const next=lanes[lanes.indexOf(lane)+(key==='ArrowUp'?-1:1)];
  if(!next)return null;
  const x=start(block);
  return [...next.querySelectorAll('.music-block,.section-marker')].sort((a,b)=>Math.abs(start(a)-x)-Math.abs(start(b)-x))[0];
}
$('nav-toggle').innerHTML=icon('menu');$('inspector-toggle').innerHTML=icon('inspect');
function showTheme(){const next=theme()==='dark'?'light':'dark';$('theme-toggle').innerHTML=icon(next==='light'?'sun':'moon');
  $('theme-toggle').title=$('theme-toggle').ariaLabel=`Switch to ${next} appearance`;}
createDocsMode({toggle:$('docs-toggle'),sheet:$('docs-sheet'),destination:()=>parentTab(state.tab)});
showTheme();$('theme-toggle').onclick=()=>{setTheme(theme()==='dark'?'light':'dark');showTheme();renderWorkspace(state.tab).catch(()=>{});};
$('nav-toggle').onclick=()=>setNavMenu($('nav-toggle').getAttribute('aria-expanded')!=='true');$('inspector-toggle').onclick=()=>togglePanel('inspector');
addEventListener('hashchange',readRoute);
$('new-project').innerHTML=icon('add')+'<span class="label-text">New Project</span>';$('new-project').onclick=()=>newProject.open();
// Narrow viewports fold the destinations into a menu; the same nav element serves both layouts.
function setNavMenu(open){
  document.querySelector('.shell').classList.toggle('nav-open',open);
  $('nav-toggle').setAttribute('aria-expanded',String(open));
  if(open)$('nav').querySelector('button')?.focus();
}
function closeNavMenu(){if(document.querySelector('.shell.nav-open'))setNavMenu(false);}
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&document.querySelector('.shell.nav-open')){setNavMenu(false);$('nav-toggle').focus();}});
document.addEventListener('pointerdown',event=>{if(!event.target.closest('#nav,#nav-toggle'))closeNavMenu();});
const newProject=createProjectDialog({op,
  kinds:['composition','soundscape','experimental','sound-design','soundtrack','remix','album'],
  // Creation leaves the previous project intact; the new one becomes active and opens in an empty Arrangement.
  created:async result=>{cancelPointer();playhead?.cancel();chooseProject(result.project);await navigate('Studio');
    notice(`Created ${result.title}. Add a track to start composing.`);
    view.setAttribute('tabindex','-1');view.focus({preventScroll:true});}});
readRoute();
