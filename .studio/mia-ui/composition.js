// SPDX-License-Identifier: GPL-3.0-or-later
import {icon, iconOnly, button, json, preference, remember, familyClass, tagClass} from "/ui.js";
import {audioClipBeats, clamp, pitchName, roll, snapBeat} from "/musical-edit.js";
import {audioClipPlacement, quarterBpm, timeMap} from "/musical-time.js";
import {vocalPhraseMarkup} from "/vocal-editor.js";
import {trackHeaderMarkup} from "/track-header.js";
import {mixForm} from "/workspace.js";
import {percussionTracks} from "/beat-maker-model.js";
import {trackSoundKind} from "/sound-identity.js";
import {timelineEnd} from "/clip-movement.js";
import {COMMAND_OF_KIND, KIND_OF_COMMAND, describe, expand, groupEdit, groupOf, isOneGroup, keyOf, materialOf, parseKey, range, toggle, ungroupEdit} from "/clip-selection.js";
import {boundaryEdit, fewerEdit, fullWindow, repeatEdit, repeatText, selectionSpan, spanText} from "/clip-repetition.js";
import {afterPaste, copyOf, createdKeys, duplicateEdit, independentEdit, linkState, linkedClips, pasteEdit, pastedGroups, removeEdit, updateAllEdit} from "/clip-clipboard.js";

// UI selection is ephemeral. Every edit is sent to the shared Core.
// The clipboard lives in this browser tab only (it survives a reload, never the system clipboard).
const CLIPBOARD='mia:clip-clipboard';
// Handles on a placed block: the left trim and lower-right boundary of a Pattern Clip, and the upper-right repeat handle.
const CLIP_HANDLES='<span class="musical-edge start" data-edge="start" aria-hidden="true" title="Drag to trim the start"></span><span class="musical-edge end" data-edge="end" aria-hidden="true" title="Drag to trim or restore the end"></span>';
const REPEAT_HANDLE='<span class="musical-edge repeat" data-edge="repeat" aria-hidden="true" title="Drag to repeat"></span>';
function storedClipboard(){try{return JSON.parse(sessionStorage.getItem(CLIPBOARD))||null;}catch{return null;}}
export function createCompositionEditor({escape, op, redraw, notice, current, playbackBeat, playhead, places, voices, vocalAudition, understanding, performance, production, draftLane, creation, renderControl, renderLevel}) {
  const selection = {project:null, audioClip:null, clip:null, pattern:null, revision:null, event:null, track:null, context:"track", snap:preference("snap","0"), zoom:0, rollZoom:48, pitchOffset:0, time:false, phrase:null, vocalNote:null, section:null, many:[], anchor:null};
  const fresh={many:[],anchor:null,audioClip:null,clip:null,pattern:null,revision:null,event:null,track:null,context:"track",phrase:null,vocalNote:null,section:null,zoom:0,rollZoom:48,pitchOffset:0};
  const viewOfProject=new Map();
  let preview, saving=false, clipboard=storedClipboard();

  function btn(label, action, value="") {
    return `<button type="button" data-action="composition" data-command="${action}" data-value="${escape(value)}">${label}</button>`;
  }
  const glyphBtn=(glyph,label,action,value="")=>btn(`${icon(glyph)}<span class="label-text">${label}</span>`,action,value);
  const tool=(glyph,label,command,disabled=false,shortcut='')=>iconOnly(glyph,label,`data-action="composition" data-command="${command}"${shortcut?` data-shortcut="${shortcut}"`:''}${disabled?' disabled':''}`);
  const snapLabel=id=>`<label class="glyph-label snap-select" title="Snap: the grid that moves and new events align to">${icon('quantize')}<span class="label-text">Snap</span> <select id="${id}">${snapOptions()}</select></label>`;

  function state(detail) {
    const p=detail.project;
    if(selection.project!==p.id){
      if(selection.project)viewOfProject.set(selection.project,Object.fromEntries(Object.keys(fresh).map(key=>[key,selection[key]])));
      Object.assign(selection,fresh,viewOfProject.get(p.id),{project:p.id});
      preview=null;
    }
    const clip=p.clips?.find(c=>c.id===selection.clip);
    const versions=p.patterns?.filter(a=>a.id===selection.pattern)||[];
    const pattern=versions.find(a=>a.revision===selection.revision)||versions.at(-1);
    const event=pattern?.events.find(e=>e.id===selection.event);
    return {p,clip,pattern,event,versions};
  }

  const option=(value,label,selected)=>`<option value="${escape(value)}" ${value===selected?'selected':''}>${escape(label)}</option>`;
  const field=(label,name,value,min=0,max="",step="any")=>`<label>${label} <input type="number" name="${name}" value="${value}" min="${min}" ${max!==""?`max="${max}"`:""} step="${step}" required></label>`;
  const form=(action,fields,label)=>`<form class="tools" data-compose-form="${action}">${fields}<button>${label}</button></form>`;
  const title=p=>p.name||"Untitled Pattern";

  function trackSelect(p,active) {
    return `<label>Track <select name="track">${p.tracks.map(t=>option(t.id,t.name,t.id===active?t.id:null)).join('')}</select></label>`;
  }

  function lanes(clips) {
    const ends=[];
    return [...clips].sort((a,b)=>a.start-b.start).map(clip=>{
      let row=ends.findIndex(end=>end<=clip.start);
      if(row===-1)row=ends.length;
      ends[row]=clip.start+clip.duration;
      return {clip,row};
    });
  }

  function arrange(detail) {
    const {p,clip}=state(detail);
    // The Timeline draws empty bars after the song end; every lane keeps the song's own coordinates.
    const end=p.schema_version===2&&!detail.protected?timelineEnd(p):p.beats;
    const pixels=selection.zoom?Math.max(800,end*selection.zoom):0;
    const percent=value=>100*value/p.beats;
    const stride=Math.max(1,Math.ceil(p.beats/(selection.zoom?160:60)));
    // Bar lines and clock times come from the Meter Map and Tempo Map (4/4 at constant tempo is the historical ruler).
    const map=timeMap(p);
    // Plain 4/4 without a pickup keeps the repeating bar background; other meters draw their actual bar lines.
    const regular=!map.pickup&&map.meters.length===1&&map.meters[0].meter.barBeats===4;
    const marks=map.barLines(0,p.beats-1e-9).filter((_,i)=>i%stride===0).map(b=>
      `<span style="left:${percent(b)}%">${selection.time ? clock(map.seconds(b)) : map.barOf(b).bar}</span>`).join('');
    const lyric=new Map((p.vocal_lyrics||[]).map(item=>[item.id,item.text]));
    // Track headers name the source, never a content hash.
    const readable=item=>item.name||(/[0-9a-f]{12}/.test(item.id)?'Sampler Instrument':item.id.replaceAll('-',' '));
    const instruments=new Map(p.instruments.map(item=>[item.id,readable(item)]));
    const voices=new Map((p.voices||[]).map(item=>[item.id,item.name]));
    const patterns=new Map((p.patterns||[]).map(item=>[item.id+':'+item.revision,item]));
    const colours=detail.presentation?.tracks||{};
    const glyph={vocal:'sung',rhythmic:'trigger',audio:'audio'};
    const percussive=new Set(percussionTracks(p).map(track=>track.id));
    const trackGlyph=(track,kind)=>(percussive.has(track.id)&&trackSoundKind(p,track)?.glyph)||glyph[kind]||'instrument';
    const family={vocal:'vocal',audio:'audio'};
    // Track identity: family stripe and glyph; a project colour (presentation file) replaces only the stripe.
    const after=(labels=false)=>end>p.beats?`<div class="lane-beyond" aria-hidden="true">${map.barLines(p.beats+1e-9,end-1e-9).map(b=>
      `<i style="left:${100*(b-p.beats)/(end-p.beats)}%">${labels?`<span>${map.barOf(b).bar}</span>`:''}</i>`).join('')}</div>`:'';
    const lane=(track,material,kind,source)=>{
      const tag=tagClass(colours[track.id]?.color);
      return `<div class="arrange-row lane-row ${kind} ${familyClass(family[kind]||'pattern')} ${tag}">
      ${trackHeaderMarkup({track,glyph:trackGlyph(track,kind),source:[source,track.bus].filter(Boolean).join(' · '),pressed:selection.context==='track'&&selection.track===track.id,tag})}
      <div class="track-lane" data-track="${escape(track.id)}" data-track-kind="${kind}">${creation?.controlMarkup(detail,track.id)||''}${material}</div>${after()}</div>`;
    };
    const many=new Set(selectedKeys(detail)), groups=detail.presentation?.groups||{};
    function block(item,kind,label,content,row=0,extra='') {
      const glyphs={pattern:'pattern',rhythmic:'trigger',vocal:'sung',audio:'audio'};
      const command=kind==='vocal'?'phrase':kind==='audio'?'audioClip':'clip', key=keyOf(KIND_OF_COMMAND[command],item.id), group=groupOf(groups,key);
      return `<button type="button" class="music-block ${kind} ${familyClass(kind)} ${extra}${group?' grouped':''}" data-action="composition" data-command="${command}" data-value="${escape(item.id)}"
        ${group?`data-group="${escape(group)}"`:''} data-selected="${many.size>1&&many.has(key)}"
        aria-pressed="${item.id===(kind==='vocal'?selection.phrase:kind==='audio'?selection.audioClip:clip?.id)}" title="${escape(label)}${group?' · grouped':''}" style="--at:${percent(item.start)}%;--length:${percent(item.duration)}%;grid-row:${row+1}">
        <span>${icon(kind==='vocal'&&item.delivery==='spoken'?'spoken':glyphs[kind])}${group?icon('group'):''}${escape(label)}</span>${content}${detail.protected?'':
          (['vocal','audio'].includes(kind)?'':CLIP_HANDLES)+REPEAT_HANDLE}</button>`;
    }
    const newest=new Map(), uses=new Map();
    for(const item of p.patterns||[])newest.set(item.id,Math.max(newest.get(item.id)??0,item.revision));
    for(const item of p.clips||[])uses.set(item.pattern,(uses.get(item.pattern)||0)+1);
    const rows=p.tracks.map(track=>{
      if(p.schema_version===1) {
        const notes=track.notes||[];
        return lane(track,`<div class="legacy-events">${miniature(notes.map(n=>({...n,key:n.pitch})),p.beats)}</div>`,'instrumental',instruments.get(track.instrument));
      }
      const clips=p.clips.filter(c=>c.track===track.id);
      const kind=clips.some(c=>patterns.get(c.pattern+':'+c.pattern_revision)?.events.some(e=>e.kind==='trigger'))?'rhythmic':'instrumental';
      return lane(track,lanes(clips).map(({clip:c,row})=>{
        const source=patterns.get(c.pattern+':'+c.pattern_revision);
        const notes=source.events.flatMap(e=>{
          const start=Math.max(e.beat,c.source_start), end=Math.min(e.beat+e.duration,c.source_start+c.duration);
          return end>start?[{...e,beat:start-c.source_start,duration:end-start}]:[];
        });
        const latest=newest.get(c.pattern), linked=uses.get(c.pattern)>1, outdated=latest>c.pattern_revision;
        const label=`${title(source)} · r${c.pattern_revision}${outdated?` of r${latest}`:''}${linked?' · linked':''}`;
        return block(c,kind==='rhythmic'?'rhythmic':'pattern',label+(performance?.clipLabel(detail,c)||''),miniature(notes,c.duration)+(performance?.clipMark(detail,c)||''),row,
          [linked?'linked':'',outdated?'outdated':''].join(' '));
      }).join(''),kind,instruments.get(track.instrument))+(performance?.laneRow(detail,track,percent)||'');
    });
    for(const track of p.vocal_tracks||[]) {
      const group=p.vocal_ensembles?.find(ensemble=>ensemble.parts.some(part=>part.track===track.id));
      const role=group?.parts.find(part=>part.track===track.id)?.role;
      rows.push(lane({...track,bus:group?.bus||track.bus},track.phrases.map(phrase=>block(phrase,'vocal',
        (phrase.text??lyric.get(phrase.lyrics)??phrase.id)+(phrase.retained_take?' · retained':''),
        `<small>${escape(voices.get(track.voice))} · ${escape(phrase.delivery)}</small>`)).join(''),'vocal',[voices.get(track.voice),role].filter(Boolean).join(' · '))+
        (performance?.laneRow(detail,track,percent)||''));
    }
    for(const track of p.audio_tracks||[]) {
      const clips=(p.audio_clips||[]).filter(c=>c.track===track.id).map(c=>({...c,
        start:c.anchor==='time'?audioClipPlacement(c,p).start:c.start,duration:audioClipBeats(c,p)}));
      rows.push(lane(track,lanes(clips).map(({clip:c,row})=>block(c,'audio','Audio Clip',
        `<canvas class="clip-wave" data-audio-wave="${escape(c.id)}" width="160" height="25" aria-hidden="true"></canvas>
        <small>${beatsLabel(c.duration)}${c.repeats>1?' · ×'+c.repeats:''}</small>`,row)).join(''),
        'audio','Recording'));
    }
    return `<div class="arrangement-scroll" id="arrangement-scroll" tabindex="0" aria-label="Timeline">
      <div class="arrangement-grid${regular?'':' meter-lines'}" data-timeline-end="${end}" style="--timeline-width:${pixels?pixels+'px':'0px'};--beat-grid:${percent(4)}%;--song-fr:${p.beats}fr;--after-fr:${end-p.beats}fr;--song-share:${p.beats/end}">
        <div class="arrange-row ruler-row"><div class="track-head">${selection.time?'Time':'Bars'}</div>
          <div class="track-lane ruler" id="arrangement-ruler" data-beats="${p.beats}" title="Seek">${marks}${places?.rulerMarkup(detail,percent)||''}${playhead?.markup.handle(p.beats)||''}</div>${after(true)}</div>
        <div class="arrange-row section-row"><div class="track-head">Sections</div><div class="track-lane">
          ${p.sections.map((s,i)=>`<button type="button" class="music-block section-marker" data-action="composition" data-command="section" data-value="${i}" aria-pressed="${selection.section===i}" style="--at:${percent(s.start)}%;--length:${percent(s.end-s.start)}%">${escape(s.name)}</button>`).join('')}</div></div>
        ${p.schema_version===2?timeLanes(p,percent):''}
        ${understanding?.overlayRow(detail,percent)||''}${understanding?.overlay?renderLevel?.(detail)||'':''}
        ${rows.join('')||(creation?.rowMarkup(detail,true)?'':'<p class="empty">This project has no arranged tracks.</p>')}
        ${creation?.rowMarkup(detail,!rows.length)||''}
        ${draftLane?.(detail,percent)||''}${places?.layerMarkup(detail,percent)||''}
        ${regular?'':`<div class="bar-line-layer" aria-hidden="true">${map.barLines(0,p.beats-1e-9).map(b=>`<i style="left:${percent(b)}%"></i>`).join('')}</div>`}
        <div class="playhead-layer" aria-hidden="true"><div id="arrangement-playhead" hidden></div></div>
      </div></div>`;
  }

  // Tempo and meter lanes: authored points of the composition's Tempo Map and Meter Map (Mia 0.12).
  function tempoText(point) {
    return point.unit&&point.unit!=='1/4'?`${point.bpm} (${point.unit==='3/8'?'♩.':point.unit})`:`${point.bpm}`;
  }
  function timeLanes(p,percent) {
    const map=timeMap(p), points=map.tempoPoints;
    const tempo=points.map((point,i)=>{
      const end=points[i+1]?.beat??p.beats, next=points[i+1];
      const label=point.transition==='linear'&&next?`${tempoText(point)} → ${tempoText(next)}`:tempoText(point);
      return `<button type="button" class="music-block time-point tempo-point${point.transition==='linear'?' ramp':''}" data-action="composition" data-command="tempoPoint" data-value="${escape(point.id||'')}"
        aria-pressed="${selection.context==='tempoPoint'&&selection.tempoPoint===point.id}" title="Tempo ${escape(label)} BPM from beat ${point.beat}"
        style="--at:${percent(point.beat)}%;--length:${percent(Math.max(0,Math.min(end,p.beats)-point.beat))}%">${escape(label)}</button>`;
    }).join('');
    const meterPoints=p.time?.meter||[{id:null,beat:0,numerator:Number(p.meter.split('/')[0]),denominator:Number(p.meter.split('/')[1])}];
    const meters=meterPoints.map((point,i)=>{
      const end=meterPoints[i+1]?.beat??p.beats, start=i===0?0:point.beat;
      const label=`${point.numerator}/${point.denominator}${point.grouping?' ('+point.grouping.join('+')+')':''}`;
      return `<button type="button" class="music-block time-point meter-point" data-action="composition" data-command="meterPoint" data-value="${escape(point.id||'')}"
        aria-pressed="${selection.context==='meterPoint'&&selection.meterPoint===point.id}" title="Meter ${escape(label)} from bar ${map.barOf(point.beat).bar}"
        style="--at:${percent(start)}%;--length:${percent(Math.max(0,end-start))}%">${escape(label)}${i===0&&map.pickup?` · pickup ${map.pickup}`:''}</button>`;
    }).join('');
    return `<div class="arrange-row time-row"><div class="track-head">Tempo</div><div class="track-lane">${tempo}</div></div>
      <div class="arrange-row time-row"><div class="track-head">Meter</div><div class="track-lane">${meters}</div></div>`;
  }

  function beatsLabel(beats) {
    const value=Math.round(beats*100)/100;
    return value===1?'1 beat':value+' beats';
  }

  function clock(seconds) {
    return `${Math.floor(seconds/60)}:${String(Math.floor(seconds%60)).padStart(2,'0')}`;
  }

  function miniature(events,length) {
    if(!events.length)return '';
    const keys=events.map(e=>e.key), low=Math.min(...keys), spread=Math.max(8,Math.max(...keys)-low);
    return `<svg class="event-miniature" viewBox="0 0 1000 32" preserveAspectRatio="none" aria-hidden="true">
      <path d="${events.map(e=>`M${(1000*e.beat/length).toFixed(2)} ${(28-23*(e.key-low)/spread).toFixed(2)}h${Math.max(.5,1000*e.duration/length).toFixed(2)}`).join(' ')}"/></svg>`;
  }

  function eventFields(event) {
    const e=event||{kind:"note",beat:0,duration:.5,key:60,velocity:85};
    return `<label>Kind <select name="kind">${option("note","Pitched note",e.kind)}${option("trigger","Unpitched trigger",e.kind)}</select></label>
      ${field("Start","beat",e.beat)}${field("Gate","duration",e.duration,.001)}
      ${field("MIDI key","key",e.key,0,127,1)}${field("Velocity","velocity",e.velocity,1,127,1)}`;
  }

  function patternEditor(p,pattern,event,versions,editable) {
    if(!pattern)return '<p>Select a Pattern or Clip to inspect its events.</p>';
    return `<section class="surface"><h3>${escape(title(pattern))} · Pattern</h3>
       <p class="muted" data-doc="pattern.revision">r${pattern.revision} · ${pattern.duration} beats</p>
       <label>Revision <select id="compose-pattern-revision">${[...versions].reverse().map(a=>option(a.revision,"r"+a.revision,pattern.revision)).join('')}</select></label>
       ${glyphBtn("duplicate","Duplicate Pattern","pattern_duplicate")}
       ${form("pattern_edit",`<label>Name <input name="name" value="${escape(pattern.name)}" maxlength="100" required></label>`,"Rename")}
       ${p.tracks.length?form("clip_place",trackSelect(p,selection.track)+field("At beat","start",0)+field("Source start","source_start",0)+field("Length","duration",pattern.duration,.001),"Place on track"):""}
       <div class="tools musical-toolbar">${tool('fit','Fit notes','roll_fit')}${tool('zoom-out','Zoom notes out','roll_out')}${tool('zoom-in','Zoom notes in','roll_in')}
       ${tool('pitch-down','Pitch down','pitch_down')}${tool('pitch-up','Pitch up','pitch_up')}${event?glyphBtn('observe','Focus note','roll_focus'):''}
       ${snapLabel('compose-roll-snap')}</div>
       ${roll(pattern.events,pattern.duration,{selected:event?.id,editable,zoom:selection.rollZoom,pitchOffset:selection.pitchOffset,step:(selection.snap==='bar'?4:Number(selection.snap))||1})}
       <details><summary>Event list</summary><table class="composition-events"><thead><tr><th>Event</th><th>Kind</th><th>Beat</th><th>Gate</th><th>Key</th><th>Velocity</th></tr></thead>
       <tbody>${pattern.events.map((e,i)=>`<tr ${e.id===event?.id?'class="selected"':''}><td>${btn('Event '+(i+1),"event",e.id)}</td><td>${e.kind}</td><td>${e.beat}</td><td>${e.duration}</td><td>${e.key}</td><td>${e.velocity}</td></tr>`).join('')}</tbody></table></details>
       ${form("event_add",eventFields(),"Add event")}
       ${event?form("event_edit",eventFields(event),"Save event revision")+
          form("event_duplicate",field("Copy at beat","beat",event.beat),"Duplicate event")+glyphBtn("delete","Remove event","event_remove"):""}</section>`;
  }

  function snapOptions() {
    // Straight and triplet divisions of the quarter note; "bar" follows the Meter Map on the arrangement.
    return [["0","Off"],["0.125","⅛ beat"],["0.16666666666666666","⅙ beat (triplet)"],["0.25","¼ beat"],["0.3333333333333333","⅓ beat (triplet)"],
      ["0.5","½ beat"],["1","1 beat"],["bar","1 bar"]]
      .map(([value,label])=>option(value,label,selection.snap)).join('');
  }

  function scrollToBeat(beat, center=false) {
    const ruler=document.getElementById("arrangement-ruler"), scroll=document.getElementById("arrangement-scroll");
    if(!ruler||!scroll||!Number.isFinite(beat))return;
    scroll.scrollLeft=ruler.clientWidth*beat/Number(ruler.dataset.beats)-(center?scroll.clientWidth/3:0);
  }

  function toolbar(detail) {
    const {p}=state(detail);
    const map=timeMap(p), v2=p.schema_version===2;
    const group=(name,body,key=name.toLowerCase())=>`<div class="toolbar-group" role="group" aria-label="${name}" data-group="${key}">${body}</div>`;
    const length=`${clock(map.seconds(p.beats))} · ${map.constant?p.tempo+' BPM':'Tempo Map'} · ${p.meter}${p.time?.meter?.length>1?' …':''}`;
    return `<div class="arrangement-tools tools" role="toolbar" aria-label="Timeline toolbar">
      ${group('Transport',`${tool('restart','Go to start','jump_start')}${tool('clock','Go to playhead','jump_playback')}${tool('end','Go to end','jump_end')}
        ${selection.clip?tool('clip','Go to selected Clip','jump_clip'):''}${playhead?.markup.tools()||''}`)}
      ${group('View',`${tool('fit','Fit the song','fit')}${tool('zoom-out','Zoom out','zoom_out')}${tool('zoom-in','Zoom in','zoom_in')}
        <button type="button" data-action="composition" data-command="toggle_time" data-value="" title="${selection.time?'Show bars and beats on the ruler':'Show elapsed time on the ruler'}">${icon('timeline')}<span class="label-text">${selection.time?'Bars':'Time'}</span></button>${sectionMenu(detail)}${v2?understanding?.overlayToggle()||'':''}`,'timeline')}
      ${v2?group('Editing',`${tool('undo','Undo','composition_undo',!detail.can_undo,'composition.undo')}${tool('redo','Redo','composition_redo',!detail.can_redo,'composition.redo')}
        ${snapLabel('compose-snap')}`):''}
      ${group('Project',`${v2?`${performance?.toolbar(detail)||''}${production?.toolbar(detail)||''}`:''}<span class="render-control" id="render-control">${renderControl?.(detail)||''}</span>`)}
      <span class="quiet arrangement-length num" title="Length, tempo and meter: ${escape(length)}">${escape(length)}</span></div>`;
  }

  function sectionMenu(detail) {
    const {p}=state(detail);
    const append=p.schema_version===2&&!detail.protected?`<div class="section-new">${form("section_append",'<label>Section name <input name="name" maxlength="100" required></label>'+
      field("Length in beats","duration",16,.001),"Append")}</div>`:'';
    return `<details class="toolbar-menu section-index section-append"><summary class="icon-button" title="Song sections" aria-label="Song sections">${icon('structure')}</summary>
      <div class="toolbar-popover" role="group" aria-label="Song sections"><div class="tools section-jumps">
      ${p.sections.map((section,i)=>btn(escape(section.name),"jump_section",String(i))).join('')||'<span>No authored sections</span>'}
      ${selection.section!=null?btn('Fit selected section','fit_section'):''}</div>${append}</div></details>`;
  }

  function editor(detail) {
    const {p,pattern,event,versions}=state(detail);
    if(selection.context==='phrase')return vocalPhraseMarkup(detail,selection,voices(),vocalAudition());
    if(selection.context==='audioClip')return audioEditor(detail);
    if(p.schema_version!==2) {
      if(!p.tracks.length||detail.protected)return '<p class="empty">This legacy arrangement can be played and inspected.</p>';
      const token=preview?.revision===detail.revision?preview:null;
      return `<section class="surface"><h3>Enable composition editing</h3>
        <p>Preview the legacy conversion. Applying it preserves the source score in project history.</p>
        ${btn("Preview migration","migration_preview")}
        ${token?`<p>Timed events match exactly. ${token.proposed.patterns.length} Patterns and ${token.proposed.clips.length} Clips proposed.</p>${btn("Apply migration","migration_apply")}`:""}</section>`;
    }
    return patternEditor(p,pattern,event,versions,!detail.protected)+(understanding?.editorPanels(detail)||'');
  }

  function audioEditor(detail) {
    const audio=detail.project.audio_clips?.find(item=>item.id===selection.audioClip);
    if(!audio)return '<p class="empty">Select an Audio Clip to edit it.</p>';
    const f=(label,name)=>field(label,name,audio[name],name==='gain_db'?-72:0);
    const facts=`<p class="muted">Frames ${audio.source_start}–${audio.source_end} of ${escape(audio.asset)} · ${audio.source_rate} Hz</p>`;
    if(detail.protected)return `<section class="surface audio-clip-editor"><h3>${icon('audio')}Audio Clip</h3>${facts}</section>`;
    return `<section class="surface audio-clip-editor"><h3>${icon('audio')}Audio Clip</h3>${facts}
      ${form('audio_clip_edit',f('Start beat','start')+f('First source frame','source_start')+
        f('End source frame','source_end')+f('Repeats','repeats')+f('Gain dB','gain_db')+
        f('Fade-in frames at 48 kHz','fade_in')+f('Fade-out frames at 48 kHz','fade_out'),'Apply audio edit')}
      ${form('audio_clip_duplicate',field('Copy at beat','start',audio.start),'Duplicate Audio Clip')}
      ${form('audio_clip_split',field('Split at source frame','source_frame',Math.floor((audio.source_start+audio.source_end)/2)),'Split Audio Clip')}
      <div class="tools">${button('Open source in Sample Lab','sample-source',audio.asset)}${btn('Remove Audio Clip','audio_clip_remove')}</div></section>`;
  }

  function phraseSelection(detail) {
    const track=detail.execution_tracks.find(t=>t.phrases?.some(item=>item.id===selection.phrase));
    const phrase=track?.phrases.find(item=>item.id===selection.phrase);
    const voice=detail.project.voices?.find(item=>item.id===track?.voice);
    return {track,phrase,voice};
  }

  function trackMix(detail,track,group,fields) {
    const p=detail.project, production=p.selected_production&&p.productions?.find(item=>item.id===p.selected_production);
    const body=production?`<p class="quiet">The Production ${escape(production.name)} mixes this Track.</p>${button(icon('mixer')+'<span class="label-text">Open Mixer</span>','mixer-open')}`
      :p.schema_version===2&&!detail.protected?mixForm(track,group?.bus)
      :fields([['Gain',track.gain_db+' dB'],['Pan',track.pan]]);
    return `<section class="track-mix-panel" id="track-mix" data-doc="studio.track-mix"><h3>${icon('mixer')}Mix</h3>${body}</section>`;
  }

  function inspector(detail) {
    const {p,clip,pattern,event}=state(detail);
    const tracks=[...p.tracks,...(p.vocal_tracks||[]),...(p.audio_tracks||[])];
    const track=tracks.find(t=>t.id===selection.track);
    const instrument=track&&p.instruments.find(i=>i.id===track.instrument);
    const group=track&&p.vocal_ensembles?.find(item=>item.parts.some(part=>part.track===track.id));
    const source=clip&&p.patterns.find(item=>item.id===clip.pattern&&item.revision===clip.pattern_revision);
    const latest=clip&&Math.max(...p.patterns.filter(item=>item.id===clip.pattern).map(item=>item.revision));
    const header=(name,kind)=>`<div class="inspector-label">${escape(kind)}</div><h2>${escape(name)}</h2>`;
    const fields=entries=>`<dl class="facts">${entries.map(([key,value])=>`<div><dt>${key}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>`;
    const disclose=value=>`<details><summary>Identity and provenance</summary>${json(value)}</details>`;
    // Expression for this selection sits beside its facts; Performances never change the material itself.
    const expression=performance?.inspector(detail)||'';
    const editable=p.schema_version===2&&!detail.protected;
    const units=[["1/4","Quarter"],["3/8","Dotted quarter"],["1/8","Eighth"],["1/2","Half"],["3/4","Dotted half"],["3/16","Dotted eighth"],["1/16","Sixteenth"]];
    const choose=(label,name,list,value)=>`<label>${label} <select name="${name}">${list.map(([v,l])=>option(v,l,value)).join('')}</select></label>`;
    const preserve=choose('Keep','preserve',[["position","Musical positions"],["time","Elapsed times (ripple)"]],"position");
    const chosen=selectedKeys(detail);
    if(chosen.length>1)return selectionPanel(detail,chosen,header,fields,editable);
    const placing=chosen.length?`<div class="tools clipboard-tools" role="group" aria-label="Copy and paste">${clipboardTools(detail,editable)}</div>`:'';
    if(selection.context==='tempoPoint') {
      const map=timeMap(p), point=map.tempoPoints.find(item=>(item.id||null)===selection.tempoPoint)||map.tempoPoints[0];
      const index=map.tempoPoints.indexOf(point), last=index===map.tempoPoints.length-1;
      return header(tempoText(point)+' BPM','Tempo point')+fields([['Position',`beat ${point.beat} · bar ${map.label(point.beat)}`],
        ['Elapsed',clock(map.seconds(point.beat))],['Quarter-note tempo',Math.round(quarterBpm(point)*1000)/1000+' BPM'],
        ['Transition',point.transition==='linear'?'Linear ramp to the next point':'Step (holds)']])+
        (editable?form('tempo_point_set',`<input type="hidden" name="point_id" value="${escape(point.id||'')}">`+
          (index?field('At beat','beat',point.beat,0):'<input type="hidden" name="beat" value="0">')+field('Tempo','bpm',point.bpm,1,1200)+choose('Unit','unit',units,point.unit||'1/4')+
          (last?'':choose('Transition','transition',[["step","Step"],["linear","Linear ramp"]],point.transition||'step'))+preserve,'Apply tempo')+
          (index?btn('Remove tempo change','tempo_point_remove'):''):'');
    }
    if(selection.context==='meterPoint') {
      const map=timeMap(p), points=p.time?.meter||[{id:null,beat:0,numerator:Number(p.meter.split('/')[0]),denominator:Number(p.meter.split('/')[1])}];
      const point=points.find(item=>(item.id||null)===selection.meterPoint)||points[0], first=point===points[0];
      return header(`${point.numerator}/${point.denominator}`,'Meter')+fields([['Bar',map.barOf(point.beat).bar],['Beat',point.beat],
        ['Accent groups',(point.grouping||map.barOf(point.beat).meter.groups).join('+')]])+
        (editable?form('meter_point_set',`<input type="hidden" name="point_id" value="${escape(point.id||'')}"><input type="hidden" name="beat" value="${point.beat}">`+
          field('Beats in bar','numerator',point.numerator,1,64,1)+choose('Beat unit','denominator',[1,2,4,8,16,32].map(d=>[String(d),String(d)]),String(point.denominator))+
          `<label>Grouping <input name="grouping" value="${escape((point.grouping||[]).join('+'))}" placeholder="e.g. 2+2+3"></label>`,'Apply meter')+
          (first?'':btn('Remove meter change','meter_point_remove')):'');
    }
    if(selection.context==='section'&&p.sections[selection.section]) {
      const section=p.sections[selection.section];
      return header(section.name,'Song section')+fields([['Start',section.start+' beats'],['Length',(section.end-section.start)+' beats']])+btn('Fit section','fit_section')+expression+disclose(section);
    }
    if(selection.context==='phrase'){
      const {phrase,voice}=phraseSelection(detail);
      if(phrase)return header(phrase.delivery==='sung'?'Singing phrase':'Spoken phrase','Vocal material')+
        fields([['Voice',voice?.name],['Length',phrase.duration+' beats'],['Language',phrase.language],
          ['Retained take',phrase.retained_take?.slice(0,12)||'None selected']])+button('Open phrase editor','open-detail')+placing+expression+
        disclose({id:phrase.id,take:phrase.retained_take,voice:voice?.id});
    }
    const audio=p.audio_clips?.find(c=>c.id===selection.audioClip);
    if(selection.context==='audioClip'&&audio) {
      return header(track?.name||'Audio Clip','Audio Clip')+
        fields([['Placement',`${audio.anchor==='time'?audio.start_seconds+' s':'Beat '+audio.start} · ${audio.repeats>1?audio.repeats+' repeats':'once'}`],['Gain',audio.gain_db+' dB'],
          ['Source rate',audio.source_rate+' Hz'],['Pinned checksum',audio.sha256.slice(0,12)]])+
        `<div class="tools">${button(detail.protected?'Show Audio Clip':'Edit Audio Clip','open-detail','','primary')}${button('Open source in Sample Lab','sample-source',audio.asset)}</div>`+placing+disclose(audio);
    }
    if(selection.context==='clip'&&clip) {
      return header(source.name,'Pattern clip')+fields([['Placement',`Beat ${clip.start} · ${clip.duration} beats`],['Track',track?.name],
        ['Instrument',instrument?.name||instrument?.id],['Source revision',`r${clip.pattern_revision}${latest>clip.pattern_revision?` · r${latest} available`:''}`],
        ['Linked',linkText(p,clip)]])+
        button('Edit source Pattern','open-detail','', 'primary')+placing+expression+
        `<div class="clip-forms">${form("clip_move",trackSelect(p,clip.track)+field("At beat","start",clip.start),"Move Clip")}
        ${form("clip_duplicate",trackSelect(p,clip.track)+field("Copy at beat","start",clip.start+clip.duration),"Duplicate Clip")}
        <details><summary>Clip boundaries</summary>${form("clip_resize",field("At beat","start",clip.start)+field("Source start","source_start",clip.source_start)+field("Length","duration",clip.duration,.001),"Apply boundaries")}</details></div>
        <div class="tools">${creation?.rhythmMarkup?.(detail,clip.id)||''}${linkedClips(p,clip).length?btn("Make independent","clip_unique"):''}${btn("Remove Clip","clip_remove")}
        ${updateAllButton(p,clip)}
        ${latest>clip.pattern_revision?btn("Use latest revision on Clip","clip_latest"):""}
        ${pattern?.id===clip.pattern&&pattern.revision!==clip.pattern_revision?btn("Use viewed revision on Clip","clip_update"):""}</div>`+
        `<details><summary>Apply a revision to selected Clips</summary>
          <form data-compose-form="clip_update_many"><label>Revision <select name="pattern_revision">
          ${p.patterns.filter(item=>item.id===clip.pattern).map(item=>option(item.revision,'r'+item.revision,latest)).join('')}</select></label>
          ${p.clips.filter(item=>item.pattern===clip.pattern).map(item=>`<label class="linked-clip"><input type="checkbox" name="clip_id" value="${escape(item.id)}" ${item.id===clip.id?'checked':''}>
              ${escape(p.tracks.find(track=>track.id===item.track)?.name)} · beat ${item.start} · r${item.pattern_revision}</label>`).join('')}
          <button>Apply to selected Clips</button></form></details>`+disclose(clip);
    }
    if(selection.context==='event'&&event)return header(event.kind==='trigger'?'Trigger '+event.key:pitchName(event.key),'Pattern event')+
      fields([['Pattern',pattern.name],['Beat',event.beat],['Duration',event.duration],['Velocity',event.velocity]])+expression+disclose(event);
    if(selection.context==='pattern'&&pattern)return header(pattern.name,'Pattern')+
      fields([['Revision','r'+pattern.revision],['Length',pattern.duration+' beats'],['Events',pattern.events.length]])+
      button('Open Pattern editor','open-detail')+disclose({id:pattern.id,revision:pattern.revision});
    if(track)return header(track.name,track.voice?'Vocal track':track.instrument?'Instrumental track':'Audio track')+
      trackColour(detail,track)+fields([['Source',instrument?.name||p.voices?.find(v=>v.id===track.voice)?.name||track.instrument||'Recorded audio'],['Bus',group?group.name+' → '+group.bus:track.bus]])+
      trackMix(detail,track,group,fields)+disclose(track);
    // The header values are the first points of a Tempo or Meter Map; say so when the map changes later.
    const tempoPoints=p.time?.tempo?.length||1, meterPoints=p.time?.meter?.length||1;
    return header(p.title,'Song settings')+fields([['Tempo',p.tempo+' BPM'+(tempoPoints>1?` at the start · ${tempoPoints} tempo points`:'')],['Key',p.key],
      ['Meter',p.meter+(meterPoints>1?` at the start · ${meterPoints} meter points`:'')],
      ['Tracks',`${p.tracks.length} instrumental · ${p.vocal_tracks?.length||0} vocal${p.audio_tracks?.length?` · ${p.audio_tracks.length} audio`:''}`],['Creative revision',p.revision],
      ['Render',detail.current_candidate?'Current':detail.rendered_revision==null?'No candidate':`r${detail.rendered_revision}${detail.render_stale?' · outdated':''}`]])+
      `<p class="quiet">Select a section, track, clip or vocal phrase to inspect it.</p>`+
      (editable?`<details><summary>Tempo and meter changes</summary>
        ${form('tempo_point_set',field('At beat','beat',0,0)+field('Tempo','bpm',p.tempo,1,1200)+choose('Unit','unit',units,'1/4')+preserve,'Add tempo change')}
        ${form('meter_point_set',field('At bar','bar',2,1,'',1)+field('Beats in bar','numerator',4,1,64,1)+choose('Beat unit','denominator',[1,2,4,8,16,32].map(d=>[String(d),String(d)]),'4')+
          '<label>Grouping <input name="grouping" placeholder="e.g. 2+2+3"></label>','Add meter change')}
        ${form('pickup_set',field('Pickup (quarter notes before bar 1)','pickup',p.time?.pickup||0,0),'Set pickup')}</details>`:'');
  }

  function linkText(p,clip) {
    const link=linkState(p,clip);
    if(!link.others)return 'Not linked: its Pattern is placed only here';
    return `With ${link.others} other Clip${link.others>1?'s':''} of this Pattern${link.behind?` · ${link.behind} not on r${link.latest}`:''}`;
  }
  function updateAllButton(p,clip) {
    const plan=updateAllEdit(p,clip);
    if(!plan||plan.refused||!linkedClips(p,clip).length)return '';
    return `<button type="button" data-action="composition" data-command="clip_update_all" title="Every linked Clip of this Pattern plays revision r${plan.revision}">${icon('link')}<span class="label-text">Update all ${plan.count} linked to r${plan.revision}</span></button>`;
  }

  function selectionPanel(detail,keys,header,fields,editable) {
    const p=detail.project, map=timeMap(p), groups=groupsOf(detail), present=presentKeys(detail);
    const items=material(detail).filter(item=>keys.includes(item.key));
    const start=Math.min(...items.map(item=>item.start)), end=Math.max(...items.map(item=>item.start+item.duration));
    const ids=[...new Set(keys.map(key=>groupOf(groups,key)).filter(Boolean))];
    const whole=isOneGroup(keys,groups,present);
    const grouping=whole?'One group':!ids.length?'Not grouped':`${ids.length} group${ids.length>1?'s':''}${keys.every(key=>groupOf(groups,key))?'':' and single Clips'}`;
    const tool=(glyph,label,command,shortcut,enabled)=>`<button type="button" data-action="composition" data-command="${command}" data-shortcut="${shortcut}" ${enabled?'':'disabled'}>${icon(glyph)}<span class="label-text">${label}</span></button>`;
    const writable=editable&&detail.presentation&&!detail.presentation.protected;
    const score=editable&&!detail.protected, linked=independentMembers(detail,keys).length;
    return header(describe(keys),whole?'Group':'Selection')+
      fields([['Tracks',new Set(items.map(item=>item.track)).size],['Span',`bar ${map.label(start)} – bar ${map.label(end)}`],['Grouping',grouping]])+
      `<div class="tools selection-tools">${tool('group','Group','group','clip.group',writable&&!whole)}${tool('split','Ungroup','ungroup','clip.ungroup',writable&&ids.length>0)}</div>
      <div class="tools clipboard-tools" role="group" aria-label="Copy and paste">${clipboardTools(detail,score)}
        ${linked?`<button type="button" data-action="composition" data-command="selection_independent" ${score?'':'disabled'}>${icon('branch')}<span class="label-text">Make ${linked} independent</span></button>`:''}</div>
      <p class="quiet">Drag one of them, or press Shift+Left or Shift+Right, to move them together on their own Tracks; Shift-drag copies them. Alt-click picks one Clip of a group; double-click edits one in place.</p>
      ${detail.presentation?.unresolved_members?.length?`<p class="quiet">${detail.presentation.unresolved_members.length} grouped item(s) are not in this revision; their group keeps them.</p>`:''}
      <small>Groups are organizational, kept in the project presentation file, not the score.</small>`;
  }

  // Organizational colour lives in the project presentation file: no composition revision, no undo entry, no render change.
  function trackColour(detail,track) {
    const state=detail.presentation;
    if(!state)return '';
    const current=state.tracks?.[track.id]?.color||'';
    const swatch=colour=>`<button type="button" class="swatch ${tagClass(colour)}" data-action="composition" data-command="track_color" data-value="${colour}"
      aria-pressed="${colour===current}" title="${colour}" aria-label="Track colour ${colour}" ${state.protected?'disabled':''}></button>`;
    return `<div class="track-colour"><span class="quiet">Track colour</span><div class="swatches" role="group" aria-label="Track colour">
      <button type="button" class="swatch none" data-action="composition" data-command="track_color" data-value="" aria-pressed="${!current}" title="Family colour" aria-label="Use family colour" ${state.protected?'disabled':''}></button>
      ${state.palette.map(swatch).join('')}</div><small>Organizational only. Kept in the project presentation file, not the score.</small></div>`;
  }

  async function command(button,detail,pointer=null) {
    let action=button.dataset.command;
    const value=button.dataset.value;
    const {p,pattern,clip,event}=state(detail);
    if(action in KIND_OF_COMMAND&&value){
      const key=keyOf(KIND_OF_COMMAND[action],value), groups=groupsOf(detail), present=presentKeys(detail);
      const current=selectedKeys(detail);
      if(pointer&&(pointer.ctrlKey||pointer.metaKey)){
        const next=toggle(current,key,groups,present);
        selection.many=next;selection.anchor=next.includes(key)?key:next.at(-1)??null;
        if(!next.includes(key)){
          if(next.length)selectKey(detail,next.at(-1));else clearSelection();
          await redraw("selection");
          return;
        }
      }else if(pointer?.shiftKey&&selection.anchor&&present.has(selection.anchor)){
        selection.many=expand(range(material(detail),selection.anchor,key),groups,present);
      }else{
        selection.many=pointer?.altKey?[key]:expand([key],groups,present);
        selection.anchor=key;
      }
    }else if(["pattern","track","section","jump_section","tempoPoint","meterPoint"].includes(action)){
      selection.many=[];
    }
    if(action in CLIP_COMMANDS){
      await CLIP_COMMANDS[action](detail);
      return;
    }
    if(action==="group"||action==="ungroup"){
      await (action==="group"?group:ungroup)(detail);
      return;
    }
    if(action==="track_color"){
      if(!detail.presentation||!selection.track)return;
      try{
        detail.presentation=await op('presentation_edit',{project_id:p.id,revision:detail.presentation.revision,
          tracks:{[selection.track]:{color:value||null}}});
      }catch(error){
        notice(error.message+' Track colours were reloaded.',true);
        detail.presentation=await op('presentation_inspect',{project_id:p.id}).catch(()=>null);
      }
      await redraw();
      return;
    }
    if(["pattern","clip","audioClip","event","track","phrase","section","jump_section","tempoPoint","meterPoint"].includes(action)) {
      selection.context=action==="jump_section"?"section":action;
    }
    if(action==="tempoPoint"||action==="meterPoint"){
      selection[action]=value||null;
      await redraw("selection");
      return;
    }
    if(action==="tempo_point_remove"||action==="meter_point_remove"){
      await mutation(action,{point_id:selection[action==="tempo_point_remove"?"tempoPoint":"meterPoint"]},detail);
      selection.context=null;
      await redraw();
      return;
    }
    if(action.startsWith("roll_")||action.startsWith("pitch_")){
      if(action==="roll_fit"){selection.rollZoom=32;selection.pitchOffset=0;}
      if(action==="roll_in")selection.rollZoom=Math.min(160,selection.rollZoom*1.5);
      if(action==="roll_out")selection.rollZoom=Math.max(8,selection.rollZoom/1.5);
      if(action==="pitch_up")selection.pitchOffset=Math.min(72,selection.pitchOffset+7);
      if(action==="pitch_down")selection.pitchOffset=Math.max(-72,selection.pitchOffset-7);
      if(action==="roll_focus")selection.pitchOffset=0;
      await redraw("selection");
      if(action==="roll_focus")document.querySelector('.piano-event[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'center'});
      return;
    }
    const jumps={jump_start:0,jump_end:p.beats,jump_clip:clip?.start,jump_playback:action==="jump_playback"?playbackBeat?.(detail):undefined};
    if(action in jumps){
      if(Number.isFinite(jumps[action]))scrollToBeat(jumps[action],action==="jump_playback"||action==="jump_clip");
      else notice("Select a Clip or start playback of this arrangement first.");
      return;
    }
    if(["fit","fit_section","zoom_in","zoom_out","toggle_time"].includes(action)){
      const scroll=document.getElementById("arrangement-scroll"), ruler=document.getElementById("arrangement-ruler");
      const section=p.sections[selection.section];
      if(action==="fit")selection.zoom=0;
      if(action==="fit_section"&&section&&scroll&&ruler) {
        const headers=ruler.parentElement.firstElementChild.clientWidth;
        selection.zoom=clamp((scroll.clientWidth-headers)/(section.end-section.start),2,300);
      }
      if(action==="zoom_in")selection.zoom=Math.min(300,(selection.zoom||((ruler?.clientWidth||800)/p.beats))*1.6);
      if(action==="zoom_out")selection.zoom=selection.zoom<=12?0:selection.zoom/1.6;
      if(action==="toggle_time")selection.time=!selection.time;
      await redraw();
      if(action==="fit"||action==="fit_section")scrollToBeat(action==="fit_section"?section?.start:0);
      return;
    }
    if(action==="pattern"){
      Object.assign(selection,{clip:null,pattern:value,revision:null,event:null});
    } else if(action==="clip"){
      const chosen=p.clips.find(c=>c.id===value);
      Object.assign(selection,{clip:value,track:chosen.track,pattern:chosen.pattern,revision:chosen.pattern_revision,event:null});
    } else if(action==="audioClip"){
      Object.assign(selection,{audioClip:value,track:p.audio_clips.find(c=>c.id===value)?.track});
    } else if(action==="event"){
      selection.event=value;
    } else if(action==="track"){
      selection.track=value;
    } else if(action==="phrase"){
      Object.assign(selection,{phrase:value,vocalNote:null,track:detail.project.vocal_tracks.find(track=>track.phrases.some(item=>item.id===value))?.id});
    } else if(action==="vocal_note"){
      selection.vocalNote=value;
    } else if(action==="section"||action==="jump_section"){
      selection.section=Number(value);
      if(action==="jump_section"){
        const ruler=document.getElementById("arrangement-ruler");
        const scroll=document.getElementById("arrangement-scroll");
        if(ruler&&scroll)scroll.scrollLeft=ruler.clientWidth*p.sections[selection.section].start/p.beats;
      }
    } else if(action==="migration_preview"){
      preview=await op("composition_migrate",{project_id:p.id,revision:detail.revision});
    } else if(action==="migration_apply"){
      await op("composition_migrate",{project_id:p.id,revision:detail.revision,preview_token:preview.preview_token,apply:true});
      preview=null;
    } else {
      const useLatest=action==="clip_latest";
      if(useLatest)action="clip_update";
      const args=action.startsWith("clip_")?{clip_id:clip.id}:action.startsWith("pattern_")||action.startsWith("event_")?
        {pattern_id:pattern.id,pattern_revision:pattern.revision,...(action.startsWith("event_")?{event_id:event.id}:{})}:{};
      if(action==="audio_clip_remove")args.clip_id=selection.audioClip;
      if(action==="clip_update")args.pattern_revision=useLatest?Math.max(...p.patterns.filter(item=>item.id===clip.pattern).map(item=>item.revision)):pattern.revision;
      await mutation(action,args,detail);
    }
    await redraw(["pattern","clip","audioClip","event","track","phrase","vocal_note","section","jump_section"].includes(action)?"selection":undefined);
    if(["event","vocal_note"].includes(action)&&button.matches?.(".piano-event"))
      document.querySelector('.piano-event[aria-pressed=true]')?.focus({preventScroll:true});
  }

  async function mutation(action,args,detail) {
    if(saving)throw new Error("Wait for the current edit to finish.");
    saving=true;
    let result;
    try{result=await op(action,{project_id:detail.project.id,revision:detail.revision,...args});}
    finally{saving=false;}
    if(selection.project!==detail.project.id)return result;
    const changed=result.changed;
    if(changed?.events)Object.assign(selection,{pattern:changed.id,revision:changed.revision,context:action.startsWith("event_")?"event":"pattern"});
    if(changed?.pattern){
      if(action==="clip_remove")selection.clip=null;
      else Object.assign(selection,{clip:changed.id,track:changed.track,pattern:changed.pattern,revision:changed.pattern_revision,context:"clip"});
    }
    return result;
  }

  async function submit(formElement,detail) {
    const {pattern,clip,event}=state(detail);
    const values=Object.fromEntries(new FormData(formElement));
    const action=formElement.dataset.composeForm;
    const snap=beat=>selection.snap==='bar'?snapBeat(Number(beat),'bar',detail.project):(unit=>unit?Math.round(Number(beat)/unit)*unit:Number(beat))(Number(selection.snap));
    const base=pattern?{pattern_id:pattern.id,pattern_revision:pattern.revision}:{};
    const eventFields={kind:values.kind,beat:snap(values.beat),duration:Number(values.duration),key:Number(values.key),velocity:Number(values.velocity)};
    const audio={clip_id:selection.audioClip};
    const payload={
      audio_clip_edit:()=>({...audio,changes:Object.fromEntries(Object.entries(values).map(([key,value])=>[key,Number(value)]))}),
      audio_clip_duplicate:()=>({...audio,start:Number(values.start)}),
      audio_clip_split:()=>({...audio,source_frame:Number(values.source_frame)}),
      section_append:()=>({name:values.name,duration:Number(values.duration)}),
      tempo_point_set:()=>({...(values.point_id?{point_id:values.point_id}:{}),...(values.beat!==undefined?{beat:Number(values.beat)}:{}),
        bpm:Number(values.bpm),unit:values.unit,...(values.transition?{transition:values.transition}:{}),preserve:values.preserve||'position'}),
      meter_point_set:()=>({...(values.point_id?{point_id:values.point_id}:{}),...(values.bar?{bar:Number(values.bar)}:values.beat!==undefined&&!values.point_id?{beat:Number(values.beat)}:{}),
        numerator:Number(values.numerator),denominator:Number(values.denominator),
        ...(values.grouping?.trim()?{grouping:values.grouping.split('+').map(Number)}:{})}),
      pickup_set:()=>({pickup:Number(values.pickup)}),
      pattern_create:()=>({name:values.name,duration:Number(values.duration)}),
      pattern_edit:()=>({...base,changes:{name:values.name}}),
      clip_place:()=>({pattern:pattern.id,pattern_revision:pattern.revision,track:values.track,start:snap(values.start),
        source_start:Number(values.source_start),duration:Number(values.duration)}),
      clip_move:()=>({clip_id:clip.id,changes:{track:values.track,start:snap(values.start)}}),
      clip_duplicate:()=>({clip_id:clip.id,changes:{track:values.track,start:snap(values.start)}}),
      clip_resize:()=>({clip_id:clip.id,changes:{start:Number(values.start),source_start:Number(values.source_start),duration:Number(values.duration)}}),
      clip_update_many:()=>({clip_ids:new FormData(formElement).getAll("clip_id"),pattern_revision:Number(values.pattern_revision)}),
      event_add:()=>({...base,event:eventFields}),
      event_edit:()=>({...base,event_id:event.id,changes:eventFields}),
      event_duplicate:()=>({...base,event_id:event.id,changes:{beat:snap(values.beat)}})
    };
    await mutation(action,payload[action](),detail);
    await redraw();
  }

  async function change(element) {
    if(element.id==="compose-snap"||element.id==="compose-roll-snap"){selection.snap=element.value;remember("snap",selection.snap);}
    else {selection.revision=Number(element.value);selection.event=null;}
    await redraw();
  }

  async function gesture(detail, action, args, eventId=null) {
    if(detail.protected)return;
    const {pattern}=state(detail);
    if(action.startsWith("event_")){
      if(!pattern)throw new Error("Select a Pattern first.");
      args={pattern_id:pattern.id,pattern_revision:pattern.revision,...args};
      if(eventId){args.event_id=eventId;selection.event=eventId;}
    }
    const result=await mutation(action,args,detail);
    if(action==="event_add"||action==="event_duplicate"){
      const created=result.changed?.events.find(item=>!pattern.events.some(previous=>previous.id===item.id));
      if(created)selection.event=created.id;
    }
    await redraw();
    if(action.startsWith("event_"))document.querySelector('.piano-event[aria-pressed=true]')?.focus({preventScroll:true});
  }
  // A planned edit ({operation, args}, such as a move with the Section that makes room for it) with the selection it leaves.
  async function apply(detail, plan, selected={}) {
    if(detail.protected)return;
    const result=await mutation(plan.operation,plan.args,detail);
    if(selection.project===detail.project.id)Object.assign(selection,{clip:null,audioClip:null,phrase:null,section:null,event:null},selected);
    await redraw();
    return result;
  }
  async function vocalMutation(detail, action, args) {
    const result=await mutation(action,args,detail);
    if(selection.project!==detail.project.id)return;
    const updated=result.changed;
    if(action==="vocal_part_create"){
      selection.track=updated.id;
      selection.phrase=updated.phrases[0].id;
      selection.context="phrase";
      selection.vocalNote=null;
    }else if(action==="vocal_phrase_remove"){
      selection.phrase=null;
      selection.context="track";
      selection.vocalNote=null;
    }else if(action.startsWith("vocal_phrase_")&&updated?.id){
      const changedPhrase=selection.phrase!==updated.id;
      Object.assign(selection,{phrase:updated.id,track:args.track_id,context:"phrase"});
      if(changedPhrase)selection.vocalNote=null;
    }else if(action==="vocal_note_add"){
      const old=detail.project.vocal_tracks.find(track=>track.id===args.track_id)?.phrases.find(phrase=>phrase.id===args.phrase_id)?.melody?.notes||[];
      selection.vocalNote=updated.melody.notes.find(note=>!old.some(previous=>previous.id===note.id))?.id;
    }else if(action==="vocal_note_edit"){
      selection.vocalNote=args.note_id;
    }else if(action==="vocal_note_remove"){
      selection.vocalNote=null;
    }
    await redraw();
    if(result.invalidated_takes?.length)notice("The previous take no longer matches the edited phrase. Its audio remains in History.");
    if(action.startsWith("vocal_note_"))document.querySelector('.piano-event[aria-pressed=true]')?.focus({preventScroll:true});
  }
  function clearSelection(){Object.assign(selection,{clip:null,audioClip:null,phrase:null,section:null,event:null,track:null,context:'track',many:[],anchor:null});}

  const groupsOf=detail=>detail.presentation?.groups||{};
  const material=detail=>detail.project.schema_version===2?materialOf(detail.project,clip=>({...audioClipPlacement(clip,detail.project),duration:audioClipBeats(clip,detail.project)})):[];
  const presentKeys=detail=>new Set(material(detail).map(item=>item.key));
  function selectedKeys(detail) {
    const present=presentKeys(detail);
    const many=selection.many.filter(key=>present.has(key));
    if(many.length)return many;
    const single=selection.context==='clip'?selection.clip&&keyOf('clip',selection.clip):selection.context==='audioClip'?selection.audioClip&&keyOf('audio',selection.audioClip)
      :selection.context==='phrase'?selection.phrase&&keyOf('phrase',selection.phrase):null;
    return single&&present.has(single)?[single]:[];
  }
  function selectKey(detail,key) {
    const {kind,id}=parseKey(key), p=detail.project;
    selection.context=COMMAND_OF_KIND[kind];
    if(kind==='clip'){const chosen=p.clips.find(c=>c.id===id);Object.assign(selection,{clip:id,track:chosen.track,pattern:chosen.pattern,revision:chosen.pattern_revision,event:null});}
    if(kind==='audio')Object.assign(selection,{audioClip:id,track:p.audio_clips.find(c=>c.id===id)?.track});
    if(kind==='phrase')Object.assign(selection,{phrase:id,vocalNote:null,track:p.vocal_tracks.find(track=>track.phrases.some(item=>item.id===id))?.id});
  }
  async function selectMany(detail,keys,{add=false}={}) {
    const present=presentKeys(detail), groups=groupsOf(detail);
    const next=expand([...(add?selectedKeys(detail):[]),...keys],groups,present);
    if(!next.length){if(!add)clearSelection();await redraw("selection");return [];}
    const primary=next.find(key=>key===selectedKeys(detail)[0])||next[0];
    selectKey(detail,primary);
    selection.many=next;selection.anchor=primary;
    await redraw("selection");
    return next;
  }
  async function regroup(detail,groups) {
    if(!detail.presentation)throw new Error("This project's presentation file cannot be read, so grouping is unavailable.");
    if(detail.presentation.protected)throw new Error("This reference project is protected; its groups are read-only.");
    try{
      detail.presentation=await op('presentation_edit',{project_id:detail.project.id,revision:detail.presentation.revision,groups});
    }catch(error){
      detail.presentation=await op('presentation_inspect',{project_id:detail.project.id}).catch(()=>detail.presentation);
      await redraw();
      throw new Error(error.message+' Groups were reloaded.');
    }
    await redraw();
  }
  async function group(detail) {
    const keys=selectedKeys(detail);
    const edit=groupEdit(keys,'g'+Date.now().toString(36)+Math.random().toString(36).slice(2,6));
    if(!edit)throw new Error('Select two or more Clips to group them.');
    await regroup(detail,edit);
    selection.many=keys;
    refocus();
    notice(`Grouped ${describe(keys)}. They select and move together; Ctrl+Shift+G ungroups.`);
    return keys;
  }
  async function ungroup(detail) {
    const keys=selectedKeys(detail);
    const edit=ungroupEdit(keys,groupsOf(detail));
    if(!edit)throw new Error('Nothing selected is grouped.');
    await regroup(detail,edit);
    refocus();
    notice(`Ungrouped ${Object.keys(edit).length===1?'the group':Object.keys(edit).length+' groups'}; each Clip now moves on its own.`);
    return keys;
  }
  function keep(board){clipboard=board;try{sessionStorage.setItem(CLIPBOARD,JSON.stringify(board));}catch{}}
  const refocus=()=>document.querySelector('.arrangement-scroll .music-block[aria-pressed=true]')?.focus({preventScroll:true});
  function membersOf(detail,keys) {
    const p=detail.project;
    return keys.map(key=>{
      const {kind,id}=parseKey(key);
      if(kind==='clip'){const clip=p.clips.find(item=>item.id===id);return clip&&{kind,item:clip,track:clip.track};}
      if(kind==='audio'){
        const audio=p.audio_clips?.find(item=>item.id===id);
        return audio&&{kind,item:{...audio,start:audioClipPlacement(audio,p).start,duration:audioClipBeats(audio,p)},track:audio.track};
      }
      const track=p.vocal_tracks?.find(item=>item.phrases.some(phrase=>phrase.id===id));
      return track&&{kind,item:track.phrases.find(phrase=>phrase.id===id),track:track.id};
    }).filter(Boolean);
  }
  const selectedMembers=detail=>membersOf(detail,selectedKeys(detail));
  const independentMembers=(detail,keys)=>membersOf(detail,keys).filter(member=>member.kind==='clip'&&linkedClips(detail.project,member.item).length);
  const canEditScore=detail=>detail&&!detail.protected&&detail.project.schema_version===2;
  const pasteBeat=(detail,board)=>places?.mark?.(detail.project.id)??board.origin+board.span;
  const newGroupId=()=>'g'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);

  function clipboardTools(detail,enabled) {
    const has=selectedKeys(detail).length>0, pasteable=enabled&&clipboard?.project===detail.project.id;
    const item=(glyph,label,command,keys,on)=>`<button type="button" data-action="composition" data-command="${command}" title="${label} (${keys})" ${on?'':'disabled'}>${icon(glyph)}<span class="label-text">${label}</span></button>`;
    return item('cut','Cut','clipboard_cut','Ctrl+X',enabled&&has)+item('copy','Copy','clipboard_copy','Ctrl+C',has)+
      item('paste','Paste','clipboard_paste','Ctrl+V',pasteable)+item('duplicate','Duplicate','selection_duplicate','Ctrl+D',enabled&&has)+
      item('delete','Delete','selection_remove','Delete',enabled&&has);
  }

  // Copy keeps the selection in this page only; nothing is written and the system clipboard is left alone.
  async function copy(detail) {
    const keys=selectedKeys(detail);
    if(!keys.length)throw new Error('Select a Clip to copy.');
    keep(copyOf(detail.project,membersOf(detail,keys),groupsOf(detail)));
    const focused=document.activeElement;
    await redraw("selection");
    if(focused?.isConnected)focused.focus({preventScroll:true});
    notice(`Copied ${describe(keys)}. Ctrl+V pastes at the insertion point.`);
    return clipboard;
  }
  async function cut(detail) {
    if(!canEditScore(detail))throw new Error('This song is read-only. Nothing was cut.');
    const keys=selectedKeys(detail), members=membersOf(detail,keys);
    const plan=removeEdit(members);
    if(!plan)throw new Error('Select a Clip to cut.');
    if(plan.refused)throw new Error(`${plan.refused}. Nothing was cut.`);
    const board=copyOf(detail.project,members,groupsOf(detail));
    const result=await mutation(plan.operation,plan.args,detail);
    keep(board);
    clearSelection();
    await redraw();
    notice(`Cut ${describe(keys)}. Ctrl+V pastes them at the insertion point; Undo puts them back.`);
    return result;
  }
  // Places `board` with its earliest item at `at`, selects the copies and groups the copies of every copied group.
  async function place(detail,board,at,verb) {
    if(!canEditScore(detail))throw new Error(`This song is read-only. Nothing was ${verb}.`);
    const plan=pasteEdit(detail.project,board,at,{name:'Extension'});
    if(plan.refused)throw new Error(`${plan.refused}. Nothing was ${verb}.`);
    const result=await mutation(plan.operation,plan.args,detail);
    const keys=createdKeys(plan,result);
    if(board===clipboard)keep(afterPaste(board,plan,keys));
    clearSelection();
    await redraw();
    const groups=pastedGroups(board,keys,newGroupId);
    if(groups)await regroup(current?.()||detail,groups).catch(error=>notice(`${error.message} The copies were placed without their group.`,true));
    const fresh=current?.()||detail, made=keys.filter(Boolean);
    await selectMany(fresh,made);
    refocus();
    const map=timeMap(fresh.project);
    notice(`${verb[0].toUpperCase()+verb.slice(1)} ${describe(made)} at bar ${map.label(plan.at)}${plan.extendBy?`; the song end moved to bar ${map.label(plan.songEnd)}`:''}.`);
    if(result.invalidated_takes?.length)notice('A copied phrase has no selected take yet. Earlier takes remain in History.');
    return {result,keys:made,plan};
  }
  async function paste(detail,at) {
    if(!clipboard)throw new Error('Copy or cut Clips first. Nothing was pasted.');
    return place(detail,clipboard,at??pasteBeat(detail,clipboard),'pasted');
  }
  async function duplicateSelection(detail) {
    const members=selectedMembers(detail);
    if(!members.length)return false;
    const plan=duplicateEdit(detail.project,members,groupsOf(detail));
    if(plan.refused)throw new Error(`${plan.refused}. Nothing was duplicated.`);
    return place(detail,plan.clipboard,plan.at,'duplicated');
  }
  // A Shift-drag of a multi-selection: copies `delta` beats away, each on its own Track.
  async function copyBy(detail,members,delta) {
    const board=copyOf(detail.project,members,groupsOf(detail));
    return place(detail,board,board.origin+delta,'copied');
  }
  async function removeSelection(detail) {
    if(!canEditScore(detail))return false;
    const keys=selectedKeys(detail), plan=removeEdit(membersOf(detail,keys));
    if(!plan)return false;
    if(plan.refused)throw new Error(`${plan.refused}. Nothing was removed.`);
    await mutation(plan.operation,plan.args,detail);
    clearSelection();
    await redraw();
    notice(`Removed ${describe(keys)}. Undo puts ${keys.length>1?'them':'it'} back.`);
    return true;
  }
  async function makeIndependent(detail,keys=selectedKeys(detail)) {
    const plan=independentEdit(independentMembers(detail,keys));
    if(!plan)throw new Error('No selected Clip shares its Pattern. Nothing changed.');
    if(plan.refused)throw new Error(`${plan.refused}. Nothing changed.`);
    await mutation(plan.operation,plan.args,detail);
    await redraw();
    const fresh=current?.()||detail;
    await selectMany(fresh,keys.filter(key=>presentKeys(fresh).has(key)));
    notice(`Made ${plan.count} Clip${plan.count>1?'s':''} independent: each now plays its own copy of its Pattern, so editing it changes that Clip alone.`);
  }
  async function updateAllLinked(detail) {
    const {clip}=state(detail);
    const plan=clip&&updateAllEdit(detail.project,clip);
    if(!plan)throw new Error('Every linked Clip already plays the newest revision. Nothing changed.');
    if(plan.refused)throw new Error(`${plan.refused}. Nothing changed.`);
    await mutation(plan.operation,plan.args,detail);
    selection.revision=plan.revision;
    await redraw();
    notice(`Updated ${plan.count} linked Clip${plan.count>1?'s':''} to r${plan.revision}. Undo returns each to its previous revision.`);
  }

  // Repeating and trimming: one exact-revision edit for each gesture, key or menu entry, with one Undo.
  const blockOf=key=>{const {kind,id}=parseKey(key);return document.querySelector(`.arrangement-scroll .music-block[data-command="${COMMAND_OF_KIND[kind]}"][data-value="${CSS.escape(id)}"]`);};
  async function repeat(detail,members,plan) {
    if(!canEditScore(detail)||!plan)return;
    if(plan.refused)throw new Error(`${plan.refused}. Nothing was repeated.`);
    const p=detail.project, originals=members.map(({kind,item})=>keyOf(kind,item.id));
    const result=await apply(detail,plan,{});
    const changed=plan.operation==='composition_apply'?(result?.changed||[]).slice(plan.first):[result?.changed];
    const made=plan.kinds.map((kind,index)=>changed[index]?.id&&keyOf(kind,changed[index].id)).filter(Boolean);
    await selectMany(current?.()||detail,[...originals,...made]);
    blockOf(originals[0])?.focus({preventScroll:true});
    notice(`${repeatText(p,plan).replace(/^Repeat: /,'Repeated: ')} (${made.length} cop${made.length===1?'y':'ies'}${plan.extendBy?`; the song end moved to bar ${timeMap(p).label(plan.songEnd)}`:''}). Undo removes them in one step.`);
    if(result?.invalidated_takes?.length)notice('A repeated phrase has no selected take yet. Earlier takes remain in History.');
    return result;
  }
  async function repeatOnce(detail,members=selectedMembers(detail)) {
    if(!members.length)throw new Error('Select a Clip to repeat.');
    const {end,span}=selectionSpan(members);
    return repeat(detail,members,repeatEdit(detail.project,members,end+span,{name:'Extension'}));
  }
  const fewerOf=detail=>{const {clip}=state(detail);return selectedKeys(detail).length===1&&selection.context==='clip'&&clip?fewerEdit(detail.project,clip):null;};
  async function repeatFewer(detail) {
    const plan=fewerOf(detail), {clip}=state(detail);
    if(!plan)throw new Error('This Clip has no repetition after it on its Track. Nothing was removed.');
    await apply(detail,plan,{clip:clip.id,track:clip.track,pattern:clip.pattern,revision:clip.pattern_revision,context:'clip'});
    blockOf(keyOf('clip',clip.id))?.focus({preventScroll:true});
    notice(`Removed the last repetition: the run now plays ${plan.left} time${plan.left===1?'':'s'}. Undo puts it back.`);
  }
  async function trim(detail,clip,clipWindow,edge) {
    const p=detail.project, plan=canEditScore(detail)&&clipWindow&&boundaryEdit(p,clip,clipWindow,{name:p.patterns.find(pattern=>pattern.id===clip.pattern)?.name});
    if(!plan)return;
    const result=await apply(detail,plan,{clip:clip.id,track:clip.track,pattern:clip.pattern,revision:clip.pattern_revision,context:'clip'});
    blockOf(keyOf('clip',clip.id))?.focus({preventScroll:true});
    const map=timeMap(p), end=clipWindow.start+clipWindow.duration;
    const what={start:`Trimmed the start to bar ${map.label(clipWindow.start)}`,end:`Set the end to bar ${map.label(end)}`,whole:'Restored the whole Pattern'}[edge];
    notice(`${what}: the Clip plays ${spanText(p,clipWindow.start,end)}; its Pattern stays whole${plan.extendBy?`; the song end moved to bar ${map.label(plan.songEnd)}`:''}.`);
    return result;
  }
  const fullOf=detail=>{const {clip}=state(detail);return selectedKeys(detail).length===1&&selection.context==='clip'&&clip?fullWindow(detail.project,clip):null;};
  async function restoreFull(detail) {
    const clipWindow=fullOf(detail);
    if(!clipWindow)throw new Error('This Clip already plays its whole Pattern. Nothing changed.');
    return trim(detail,state(detail).clip,clipWindow,'whole');
  }
  const CLIP_COMMANDS={clip_repeat:detail=>repeatOnce(detail),clip_repeat_fewer:repeatFewer,clip_full_length:restoreFull,clipboard_copy:copy,clipboard_cut:cut,clipboard_paste:detail=>paste(detail),selection_duplicate:duplicateSelection,
    selection_remove:removeSelection,selection_independent:detail=>makeIndependent(detail),clip_update_all:updateAllLinked};

  const patternForm=()=>`<details class="resource-new-pattern"><summary>${icon('add')}<span>New Pattern</span></summary>
      ${form("pattern_create",'<label>Name <input name="name" required maxlength="100"></label>'+field("Length","duration",4,.001),"Create Pattern")}</details>`;
  return {repeat,repeatOnce,repeatFewer,trim,canRepeatFewer:detail=>Boolean(fewerOf(detail)),canRestoreFull:detail=>Boolean(fullOf(detail)),clearSelection,selectedKeys,selectMany,group,ungroup,material,groupsOf,membersOf,copy,cut,paste,duplicateSelection,copyBy,removeSelection,makeIndependent,updateAllLinked,
    clipboard:()=>clipboard,canPaste:detail=>clipboard?.project===detail?.project.id,independentMembers,
    canGroup:detail=>selectedKeys(detail).length>1&&!isOneGroup(selectedKeys(detail),groupsOf(detail),presentKeys(detail)),
    canUngroup:detail=>selectedKeys(detail).some(key=>groupOf(groupsOf(detail),key)),arrange,toolbar,editor,patternForm,
    inspector:detail=>inspector(detail)+(understanding?.inspector(detail)||''),command,duplicate:duplicateSelection,submit,change,gesture,apply,saving:()=>saving,state,selection,vocalMutation};
}
