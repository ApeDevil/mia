// SPDX-License-Identifier: GPL-3.0-or-later
import {icon, button, json, preference, remember} from "/ui.js";

// UI selection is ephemeral. Every edit is sent to the shared Core.
export function createCompositionEditor({escape, op, redraw, notice}) {
  const selection = {project:null, clip:null, pattern:null, revision:null, event:null, track:null, context:"track", snap:preference("snap","0"), zoom:0, time:false, phrase:null, section:null};
  let preview;

  function btn(label, action, value="") {
    return `<button type="button" data-action="composition" data-command="${action}" data-value="${escape(value)}">${label}</button>`;
  }

  function state(detail) {
    const p=detail.project;
    if(selection.project!==p.id){
      Object.assign(selection,{project:p.id,clip:null,pattern:null,revision:null,event:null,track:null,context:"track",phrase:null,section:null,zoom:0});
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
    const pixels=selection.zoom?Math.max(800,p.beats*selection.zoom):0;
    const percent=value=>100*value/p.beats;
    const stride=Math.max(1,Math.ceil(p.beats/(selection.zoom?160:60)));
    const marks=Array.from({length:Math.ceil(p.beats/(4*stride))},(_,i)=>
      `<span style="left:${percent(i*4*stride)}%">${selection.time ? clock(i*4*stride*60/p.tempo) : i*stride+1}</span>`).join('');
    const lyric=new Map((p.vocal_lyrics||[]).map(item=>[item.id,item.text]));
    const instruments=new Map(p.instruments.map(item=>[item.id,item.name||item.id]));
    const voices=new Map((p.voices||[]).map(item=>[item.id,item.name]));
    const patterns=new Map((p.patterns||[]).map(item=>[item.id+':'+item.revision,item]));
    const lane=(track,material,kind,source)=>`<div class="arrange-row lane-row ${kind}">
      <button class="track-head" type="button" data-action="composition" data-command="track" data-value="${escape(track.id)}">
      ${icon(kind==='vocal'?'voice':kind==='rhythmic'?'rhythm':'instrument')}<span><strong>${escape(track.name)}</strong><small>${escape(source)} · ${escape(track.bus)}</small></span></button>
      <div class="track-lane" data-track="${escape(track.id)}">${material}</div></div>`;
    function block(item,kind,label,content,row=0) {
      return `<button type="button" class="music-block ${kind}" data-action="composition" data-command="${kind==='vocal'?'phrase':'clip'}" data-value="${escape(item.id)}"
        aria-pressed="${item.id===(kind==='vocal'?selection.phrase:clip?.id)}" title="${escape(label)}" style="--at:${percent(item.start)}%;--length:${percent(item.duration)}%;grid-row:${row+1}">
        <span>${escape(label)}</span>${content}</button>`;
    }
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
        return block(c,kind==='rhythmic'?'rhythmic':'pattern',title(source),miniature(notes,c.duration),row);
      }).join(''),kind,instruments.get(track.instrument));
    });
    for(const track of p.vocal_tracks||[]) {
      const group=p.vocal_ensembles?.find(ensemble=>ensemble.parts.some(part=>part.track===track.id));
      const role=group?.parts.find(part=>part.track===track.id)?.role;
      rows.push(lane({...track,bus:group?.bus||track.bus},track.phrases.map(phrase=>block(phrase,'vocal',
        (phrase.text??lyric.get(phrase.lyrics)??phrase.id)+(phrase.retained_take?' · retained':''),
        `<small>${escape(voices.get(track.voice))} · ${escape(phrase.delivery)}</small>`)).join(''),'vocal',[voices.get(track.voice),role].filter(Boolean).join(' · ')));
    }
    return `<div class="arrangement-scroll" id="arrangement-scroll" tabindex="0" aria-label="Arrangement timeline">
      <div class="arrangement-grid" style="--timeline-width:${pixels?pixels+'px':'0px'};--beat-grid:${percent(4)}%">
        <div class="arrange-row ruler-row"><div class="track-head">${selection.time?'Time':'Bars'}</div>
          <div class="track-lane ruler" id="arrangement-ruler" title="Seek the playing arrangement">${marks}</div></div>
        <div class="arrange-row section-row"><div class="track-head">Sections</div><div class="track-lane">
          ${p.sections.map((s,i)=>`<button type="button" class="music-block section-marker" data-action="composition" data-command="section" data-value="${i}" aria-pressed="${selection.section===i}" style="--at:${percent(s.start)}%;--length:${percent(s.end-s.start)}%">${escape(s.name)}</button>`).join('')}</div></div>
        ${rows.join('')||'<p class="empty">This project has no arranged tracks.</p>'}
        <div class="playhead-layer" aria-hidden="true"><div id="arrangement-playhead" hidden></div></div>
      </div></div>`;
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

  function patternLibrary(p,pattern) {
    const latest=new Map();
    for(const entry of p.patterns)if(!latest.has(entry.id)||latest.get(entry.id).revision<entry.revision)latest.set(entry.id,entry);
    return `<section class="surface"><h3>Pattern Library</h3>
      ${form("pattern_create",'<label>Name <input name="name" required maxlength="100"></label>'+field("Length","duration",4,.001),"Create Pattern")}
      <div class="grid">${[...latest.values()].map(a=>`<article class="card ${a.id===pattern?.id?"selected":""}">
         <h3>${escape(title(a))}</h3><small>${escape(a.id)} · r${a.revision} · ${a.duration} beats</small>
         <p>${a.events.length} events · ${p.clips.filter(c=>c.pattern===a.id).length} placements</p>
         <div class="composition-mini" aria-hidden="true">${a.events.map(e=>`<i style="left:${100*e.beat/a.duration}%;width:${100*e.duration/a.duration}%;top:${20-e.key%18}px"></i>`).join('')}</div>
         ${btn("Inspect Pattern","pattern",a.id)}</article>`).join('')||"<p>No Patterns yet.</p>"}</div></section>`;
  }

  function eventFields(event) {
    const e=event||{kind:"note",beat:0,duration:.5,key:60,velocity:85};
    return `<label>Kind <select name="kind">${option("note","Pitched note",e.kind)}${option("trigger","Unpitched trigger",e.kind)}</select></label>
      ${field("Start","beat",e.beat)}${field("Gate","duration",e.duration,.001)}
      ${field("MIDI key","key",e.key,0,127,1)}${field("Velocity","velocity",e.velocity,1,127,1)}`;
  }

  const pitchName=key=>["C","C♯","D","D♯","E","F","F♯","G","G♯","A","A♯","B"][key%12]+(Math.floor(key/12)-1);

  function roll(events,length,selected,vocal=false) {
    if(!events.length)return '<p class="empty">No events in this Pattern.</p>';
    const pitched=events.filter(e=>e.kind!=="trigger");
    const keys=pitched.map(e=>e.key);
    const high=keys.length?Math.min(127,Math.max(...keys)+1):0, low=keys.length?Math.max(0,Math.min(...keys)-1):1;
    const rows=Array.from({length:high-low+1},(_,i)=>({key:high-i,pitched:true}));
    for(const key of [...new Set(events.filter(e=>e.kind==="trigger").map(e=>e.key))].sort((a,b)=>a-b))rows.push({key,pitched:false});
    return `<div class="piano-scroll" tabindex="0" aria-label="${vocal?'Vocal note alignment':'Musical events'}"><div class="piano-roll" style="--roll-width:${Math.max(430,length*48)}px;--roll-grid:${100/length}%">
      ${rows.map(row=>`<div class="piano-row"><div class="piano-key ${row.pitched&&[1,3,6,8,10].includes(row.key%12)?'black':''}">${row.pitched?pitchName(row.key):'Trigger '+row.key}</div><div class="piano-lane">
        ${events.filter(e=>e.key===row.key&&(e.kind!=="trigger")===row.pitched).map(e=>{
          const text=(e.label|| (row.pitched?pitchName(e.key):'Trigger '+e.key))+` · beat ${e.beat} · ${e.duration} beats`+(e.velocity?` · velocity ${e.velocity}`:'');
          const attrs=`class="piano-event ${vocal?'vocal':''}" style="left:${100*e.beat/length}%;width:${100*e.duration/length}%" title="${escape(text)}"`;
          return vocal?`<span ${attrs}>${escape(e.label)}</span>`:`<button type="button" ${attrs} aria-label="${escape(text)}" aria-pressed="${e.id===selected}" data-action="composition" data-command="event" data-value="${escape(e.id)}">${e.velocity}</button>`;
        }).join('')}</div></div>`).join('')}</div></div>`;
  }

  function patternEditor(p,pattern,event,versions) {
    if(!pattern)return '<p>Select a Pattern or Clip to inspect its events.</p>';
    return `<section class="surface"><h3>${escape(title(pattern))} · Pattern</h3>
       <p class="muted">Local quarter-note beats · r${pattern.revision} · ${pattern.duration} beats. Existing Clips keep their pinned revision.</p>
       <label>Revision <select id="compose-pattern-revision">${[...versions].reverse().map(a=>option(a.revision,"r"+a.revision,pattern.revision)).join('')}</select></label>
       ${btn("Duplicate Pattern","pattern_duplicate")}
       ${form("pattern_edit",`<label>Name <input name="name" value="${escape(pattern.name)}" maxlength="100" required></label>`,"Rename")}
       ${p.tracks.length?form("clip_place",trackSelect(p,selection.track)+field("At beat","start",0)+field("Source start","source_start",0)+field("Length","duration",pattern.duration,.001),"Place on track"):""}
       ${roll(pattern.events,pattern.duration,event?.id)}
       <details><summary>Event list</summary><table class="composition-events"><thead><tr><th>Event</th><th>Kind</th><th>Beat</th><th>Gate</th><th>Key</th><th>Velocity</th></tr></thead>
       <tbody>${pattern.events.map((e,i)=>`<tr ${e.id===event?.id?'class="selected"':''}><td>${btn('Event '+(i+1),"event",e.id)}</td><td>${e.kind}</td><td>${e.beat}</td><td>${e.duration}</td><td>${e.key}</td><td>${e.velocity}</td></tr>`).join('')}</tbody></table></details>
       ${form("event_add",eventFields(),"Add event")}
       ${event?form("event_edit",eventFields(event),"Save event revision")+
          form("event_duplicate",field("Copy at beat","beat",event.beat),"Duplicate event")+btn("Remove event","event_remove"):""}</section>`;
  }

  function toolbar(detail) {
    const {p}=state(detail);
    return `<div class="arrangement-tools tools">
      ${btn('Fit','fit')}${btn('−','zoom_out')}${btn('+','zoom_in')}
      ${btn(selection.time?'Show bars':'Show time','toggle_time')}
      ${p.schema_version===2?`<span class="toolbar-divider"></span>
      ${detail.can_undo?btn(icon('undo')+' Undo','composition_undo'):'<button disabled>Undo</button>'}
      ${detail.can_redo?btn(icon('redo')+' Redo','composition_redo'):'<button disabled>Redo</button>'}
      <label>Snap <select id="compose-snap">${[["0","Off"],["0.25","¼ beat"],["0.5","½ beat"],["1","1 beat"],["4","1 bar"]].map(([k,v])=>option(k,v,selection.snap)).join('')}</select></label>`:''}
      <span class="quiet arrangement-length">${clock(p.beats*60/p.tempo)} · ${p.meter}</span></div>`;
  }

  function editor(detail) {
    const {p,pattern,event,versions}=state(detail);
    if(selection.context==='phrase')return vocalEditor(detail);
    if(p.schema_version!==2) {
      if(!p.tracks.length||detail.protected)return '<p class="empty">This legacy arrangement can be played and inspected.</p>';
      const token=preview?.revision===detail.revision?preview:null;
      return `<section class="surface"><h3>Enable composition editing</h3>
        <p>Preview the legacy conversion. Applying it preserves the source score in project history.</p>
        ${btn("Preview migration","migration_preview")}
        ${token?`<p>Timed events match exactly. ${token.proposed.patterns.length} Patterns and ${token.proposed.clips.length} Clips proposed.</p>${btn("Apply migration","migration_apply")}`:""}</section>`;
    }
    return patternEditor(p,pattern,event,versions);
  }

  function phraseSelection(detail) {
    const track=detail.execution_tracks.find(t=>t.phrases?.some(item=>item.id===selection.phrase));
    const phrase=track?.phrases.find(item=>item.id===selection.phrase);
    const voice=detail.project.voices?.find(item=>item.id===track?.voice);
    return {track,phrase,voice};
  }

  function vocalEditor(detail) {
    const {track,phrase,voice}=phraseSelection(detail);
    if(!phrase)return '<p class="empty">Select a vocal phrase.</p>';
    const ensemble=detail.project.vocal_ensembles?.find(group=>group.parts.some(part=>part.track===track.id));
    const syllables=new Map(phrase.melody?.syllables.map(item=>[item.id,item])||[]);
    const rows=phrase.melody?.notes.map(note=>{
      const syllable=syllables.get(note.syllable);
      return {...note,key:note.pitch,kind:'note',label:syllable?.text,description:syllable?.ipa?.join(' ')};
    });
    return `<section class="surface vocal-editor"><div class="section-heading"><h3>${escape(track.name)}</h3>
      <span class="badge vocal-badge">${escape(phrase.delivery)} · ${escape(phrase.language)}</span></div>
      <p class="lyric">${escape(phrase.text)}</p><p class="quiet">${escape(voice?.name)}${ensemble?' · '+escape(ensemble.name):''}</p>
      ${rows?.length?roll(rows,phrase.duration,null,true):''}
      ${phrase.retained_take?`<div class="tools">${button('Audition retained take','retained-play',phrase.id)}<small>Take ${escape(phrase.retained_take.slice(0,12))}</small></div>`:''}
      ${rows?.length?`<details><summary>Lyrics and pronunciation</summary><table><thead><tr><th>Syllable</th><th>Note</th><th>Beat</th><th>Duration</th><th>IPA</th></tr></thead><tbody>
        ${rows.map(e=>`<tr><td>${escape(e.label)}</td><td>${pitchName(e.key)}</td><td>${e.beat}</td><td>${e.duration}</td><td>${escape(e.description||'Default')}</td></tr>`).join('')}</tbody></table></details>`:''}</section>`;
  }

  function inspector(detail) {
    const {p,clip,pattern,event}=state(detail);
    const tracks=[...p.tracks,...(p.vocal_tracks||[])];
    const track=tracks.find(t=>t.id===selection.track);
    const instrument=track&&p.instruments.find(i=>i.id===track.instrument);
    const group=track&&p.vocal_ensembles?.find(item=>item.parts.some(part=>part.track===track.id));
    const source=clip&&p.patterns.find(item=>item.id===clip.pattern&&item.revision===clip.pattern_revision);
    const latest=clip&&Math.max(...p.patterns.filter(item=>item.id===clip.pattern).map(item=>item.revision));
    const header=(name,kind)=>`<div class="inspector-label">${escape(kind)}</div><h2>${escape(name)}</h2>`;
    const fields=entries=>`<dl class="facts">${entries.map(([key,value])=>`<div><dt>${key}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>`;
    const disclose=value=>`<details><summary>Identity and provenance</summary>${json(value)}</details>`;
    if(selection.context==='section'&&p.sections[selection.section]) {
      const section=p.sections[selection.section];
      return header(section.name,'Song section')+fields([['Start',section.start+' beats'],['Length',(section.end-section.start)+' beats']])+disclose(section);
    }
    if(selection.context==='phrase'){
      const {phrase,voice}=phraseSelection(detail);
      if(phrase)return header(phrase.delivery==='sung'?'Singing phrase':'Spoken phrase','Vocal material')+
        fields([['Voice',voice?.name],['Length',phrase.duration+' beats'],['Language',phrase.language],
          ['Retained take',phrase.retained_take?.slice(0,12)||'None selected']])+button('Open phrase editor','open-detail')+
        disclose({id:phrase.id,take:phrase.retained_take,voice:voice?.id});
    }
    if(selection.context==='clip'&&clip) {
      return header(source.name,'Pattern clip')+fields([['Placement',`Beat ${clip.start} · ${clip.duration} beats`],['Track',track?.name],
        ['Instrument',instrument?.name||instrument?.id],['Source revision',`r${clip.pattern_revision}${latest>clip.pattern_revision?` · r${latest} available`:''}`],
        ['Other placements',p.clips.filter(c=>c.id!==clip.id&&c.pattern===clip.pattern).length]])+
        button('Edit source Pattern','open-detail','', 'primary')+
        `<div class="clip-forms">${form("clip_move",trackSelect(p,clip.track)+field("At beat","start",clip.start),"Move Clip")}
        ${form("clip_duplicate",trackSelect(p,clip.track)+field("Copy at beat","start",clip.start+clip.duration),"Duplicate Clip")}</div>
        <div class="tools">${btn("Create independent variation","clip_unique")}${btn("Remove Clip","clip_remove")}
        ${latest>clip.pattern_revision?btn("Use latest revision on Clip","clip_latest"):""}
        ${pattern?.id===clip.pattern&&pattern.revision!==clip.pattern_revision?btn("Use viewed revision on Clip","clip_update"):""}</div>`+disclose(clip);
    }
    if(selection.context==='event'&&event)return header(event.kind==='trigger'?'Trigger '+event.key:pitchName(event.key),'Pattern event')+
      fields([['Pattern',pattern.name],['Beat',event.beat],['Duration',event.duration],['Velocity',event.velocity]])+disclose(event);
    if(selection.context==='pattern'&&pattern)return header(pattern.name,'Pattern')+
      fields([['Revision','r'+pattern.revision],['Length',pattern.duration+' beats'],['Events',pattern.events.length]])+
      button('Open Pattern editor','open-detail')+disclose({id:pattern.id,revision:pattern.revision});
    if(track)return header(track.name,track.voice?'Vocal track':'Instrumental track')+
      fields([['Source',instrument?.name||p.voices?.find(v=>v.id===track.voice)?.name||track.instrument],['Bus',group?group.name+' → '+group.bus:track.bus],['Gain',track.gain_db+' dB'],['Pan',track.pan]])+disclose(track);
    return header(p.title,'Project')+fields([['Tempo',p.tempo+' BPM'],['Key',p.key],['Meter',p.meter],
      ['Tracks',`${p.tracks.length} instrumental · ${p.vocal_tracks?.length||0} vocal`],['Creative revision',p.revision],
      ['Render',detail.rendered_revision==null?'No candidate':`r${detail.rendered_revision}${detail.render_stale?' · outdated':''}`]])+
      `<p class="quiet">Select a section, track, clip or vocal phrase to inspect it.</p>`;
  }

  function progress(detail) {
    const {p}=state(detail);
    return `<details class="section-index"><summary>Song sections</summary><div class="tools">
      ${p.sections.map((section,i)=>btn(escape(section.name),"jump_section",String(i))).join('')||'<span>No authored sections</span>'}</div></details>`;
  }

  async function command(button,detail) {
    let action=button.dataset.command;
    const value=button.dataset.value;
    const {p,pattern,clip,event}=state(detail);
    if(["pattern","clip","event","track","phrase","section","jump_section"].includes(action)) {
      selection.context=action==="jump_section"?"section":action;
    }
    if(["fit","zoom_in","zoom_out","toggle_time"].includes(action)){
      if(action==="fit")selection.zoom=0;
      if(action==="zoom_in")selection.zoom=Math.min(192,(selection.zoom||8)*1.6);
      if(action==="zoom_out")selection.zoom=selection.zoom<=12?0:selection.zoom/1.6;
      if(action==="toggle_time")selection.time=!selection.time;
      await redraw();
      return;
    }
    if(action==="pattern"){
      Object.assign(selection,{clip:null,pattern:value,revision:null,event:null});
    } else if(action==="clip"){
      const chosen=p.clips.find(c=>c.id===value);
      Object.assign(selection,{clip:value,track:chosen.track,pattern:chosen.pattern,revision:chosen.pattern_revision,event:null});
    } else if(action==="event"){
      selection.event=value;
    } else if(action==="track"){
      selection.track=value;
    } else if(action==="phrase"){
      selection.phrase=value;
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
      if(action==="clip_update")args.pattern_revision=useLatest?Math.max(...p.patterns.filter(item=>item.id===clip.pattern).map(item=>item.revision)):pattern.revision;
      await mutation(action,args,detail);
    }
    await redraw(["pattern","clip","event","track","phrase","section","jump_section"].includes(action)?"selection":undefined);
  }

  async function mutation(action,args,detail) {
    const result=await op(action,{project_id:detail.project.id,revision:detail.revision,...args});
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
    const snap=beat=>{const unit=Number(selection.snap);return unit?Math.round(Number(beat)/unit)*unit:Number(beat);};
    const base=pattern?{pattern_id:pattern.id,pattern_revision:pattern.revision}:{};
    const eventFields={kind:values.kind,beat:snap(values.beat),duration:Number(values.duration),key:Number(values.key),velocity:Number(values.velocity)};
    const payload={
      pattern_create:()=>({name:values.name,duration:Number(values.duration)}),
      pattern_edit:()=>({...base,changes:{name:values.name}}),
      clip_place:()=>({pattern:pattern.id,pattern_revision:pattern.revision,track:values.track,start:snap(values.start),
        source_start:Number(values.source_start),duration:Number(values.duration)}),
      clip_move:()=>({clip_id:clip.id,changes:{track:values.track,start:snap(values.start)}}),
      clip_duplicate:()=>({clip_id:clip.id,changes:{track:values.track,start:snap(values.start)}}),
      event_add:()=>({...base,event:eventFields}),
      event_edit:()=>({...base,event_id:event.id,changes:eventFields}),
      event_duplicate:()=>({...base,event_id:event.id,changes:{beat:snap(values.beat)}})
    };
    await mutation(action,payload[action](),detail);
    await redraw();
  }

  async function change(element) {
    if(element.id==="compose-snap"){selection.snap=element.value;remember("snap",selection.snap);}
    else {selection.revision=Number(element.value);selection.event=null;}
    await redraw();
  }

  async function moveClip(detail,id,start,track) {
    const {p}=state(detail);
    const clip=p.clips.find(item=>item.id===id);
    const unit=Number(selection.snap);
    const snapped=unit?Math.round(start/unit)*unit:Math.round(start*1000)/1000;
    start=Math.max(0,Math.min(p.beats-clip.duration,snapped));
    if(start===clip.start&&track===clip.track)return;
    await mutation("clip_move",{clip_id:id,changes:{start,track}},detail);
    await redraw();
  }
  return {arrange,toolbar,editor,patterns:detail=>patternLibrary(detail.project,state(detail).pattern),
    progress,inspector,command,submit,change,moveClip,selection};
}
