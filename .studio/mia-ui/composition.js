// SPDX-License-Identifier: GPL-3.0-or-later
// UI selection is ephemeral. Every edit is sent to the shared Core.
export function createCompositionEditor({escape, op, redraw, notice}) {
  const selection = {project:null, clip:null, pattern:null, revision:null, event:null, track:null, context:"track", snap:"0"};
  let preview;

  function btn(label, action, value="") {
    return `<button type="button" data-action="composition" data-command="${action}" data-value="${escape(value)}">${label}</button>`;
  }

  function state(detail) {
    const p=detail.project;
    if(selection.project!==p.id){
      Object.assign(selection,{project:p.id,clip:null,pattern:null,revision:null,event:null,track:null,context:"track"});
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

  function arrange(p,clip) {
    const marks=Array.from({length:Math.min(256,Math.ceil(p.beats/4))},(_,i)=>
      `<span style="left:${100*i*4/p.beats}%">${i+1}</span>`).join('');
    const vocalLyrics=new Map((p.vocal_lyrics||[]).map(lyric=>[lyric.id,lyric.text]));
    return `<div class="timeline composition-timeline">
      <div class="row"><strong>Bars</strong><div class="composition-ruler" aria-label="Bar markers">${marks}</div></div>
      <div class="row"><strong>Sections</strong><div class="lane">${p.sections.map(s=>`<span class="section" style="left:${100*s.start/p.beats}%;width:${100*(s.end-s.start)/p.beats}%">${escape(s.name)}</span>`).join('')}</div></div>
      ${p.tracks.map(t=>`<div class="row">${btn(escape(t.name),"track",t.id)}<div class="composition-lane" style="--grid:${100*(Number(selection.snap)||1)/p.beats}%">
       ${lanes(p.clips.filter(c=>c.track===t.id)).map(({clip:c,row})=>{
          const source=p.patterns.find(p=>p.id===c.pattern&&p.revision===c.pattern_revision);
          const text=`${title(source)} · r${c.pattern_revision} · beat ${c.start}`;
          return `<button type="button" class="composition-clip" aria-pressed="${c.id===clip?.id}" title="${escape(text)}" data-action="composition" data-command="clip" data-value="${escape(c.id)}" style="left:${100*c.start/p.beats}%;width:${100*c.duration/p.beats}%;grid-row:${row+1}">${escape(text)}</button>`;
       }).join('')}</div></div>`).join('')}
      ${(p.vocal_tracks||[]).map(t=>`<div class="row"><strong>${escape(t.name)}</strong><div class="composition-lane" style="--grid:${100/p.beats}%">
        ${t.phrases.map(phrase=>{
          const text=phrase.text??vocalLyrics.get(phrase.lyrics)??"";
          return `<span class="composition-clip" title="${escape(text)}" style="left:${100*phrase.start/p.beats}%;width:${100*phrase.duration/p.beats}%;grid-row:1">${escape(phrase.language)} · ${escape(text)}</span>`;
        }).join('')}</div></div>`).join('')}</div>`;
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

  function patternEditor(p,pattern,event,versions) {
    if(!pattern)return '<p>Select a Pattern or Clip to inspect its events.</p>';
    return `<section class="surface"><h3>${escape(title(pattern))} · Pattern</h3>
       <p class="muted">Local quarter-note beats · r${pattern.revision} · ${pattern.duration} beats. Existing Clips keep their pinned revision.</p>
       <label>Revision <select id="compose-pattern-revision">${[...versions].reverse().map(a=>option(a.revision,"r"+a.revision,pattern.revision)).join('')}</select></label>
       ${btn("Duplicate Pattern","pattern_duplicate")}
       ${form("pattern_edit",`<label>Name <input name="name" value="${escape(pattern.name)}" maxlength="100" required></label>`,"Rename")}
       ${p.tracks.length?form("clip_place",trackSelect(p,selection.track)+field("At beat","start",0)+field("Source start","source_start",0)+field("Length","duration",pattern.duration,.001),"Place on track"):""}
       <table class="composition-events"><thead><tr><th>Event</th><th>Kind</th><th>Beat</th><th>Gate</th><th>Key</th><th>Velocity</th></tr></thead>
       <tbody>${pattern.events.map((e,i)=>`<tr ${e.id===event?.id?'class="selected"':''}><td>${btn('Event '+(i+1),"event",e.id)}</td><td>${e.kind}</td><td>${e.beat}</td><td>${e.duration}</td><td>${e.key}</td><td>${e.velocity}</td></tr>`).join('')}</tbody></table>
       ${form("event_add",eventFields(),"Add event")}
       ${event?form("event_edit",eventFields(event),"Save event revision")+
          form("event_duplicate",field("Copy at beat","beat",event.beat),"Duplicate event")+btn("Remove event","event_remove"):""}</section>`;
  }

  function render(detail) {
    const {p,clip,pattern,event,versions}=state(detail);
    if(p.schema_version!==2){
      if(!p.tracks.length||detail.protected)return "";
      const token=preview?.revision===detail.revision?preview:null;
      return `<section class="surface"><h3>Enable composition editing</h3>
        <p>Preview the legacy conversion. Applying it preserves the source score in project history.</p>
        ${btn("Preview migration","migration_preview")}
        ${token?`<p>Timed events match exactly. ${token.proposed.patterns.length} Patterns and ${token.proposed.clips.length} Clips proposed.</p>${btn("Apply migration","migration_apply")}`:""}</section>`;
    }
    const track=p.tracks.find(t=>t.id===selection.track);
    return `<div class="composition-editor">
      <section class="surface">
      <h3>Arrangement · ${p.beats} beats</h3><div class="tools">
      <span>Creative revision ${p.revision}</span>
      ${detail.can_undo?btn("Undo","composition_undo"):'<button disabled>Undo</button>'}
      ${detail.can_redo?btn("Redo","composition_redo"):'<button disabled>Redo</button>'}
      <label>Snap edits <select id="compose-snap">${[["0","Off"],["0.25","¼ beat"],["0.5","½ beat"],["1","1 beat"],["4","1 bar"]].map(([k,v])=>option(k,v,selection.snap)).join('')}</select></label></div>
      ${arrange(p,clip)}
      ${track?`<p class="muted">Track ${escape(track.name)} · ${escape(track.instrument)} · ${escape(track.bus)} · ${track.gain_db} dB · pan ${track.pan}</p>`:""}
      ${clip?`<h4>Clip ${escape(clip.id)} · r${clip.pattern_revision}</h4>
        ${form("clip_move",trackSelect(p,clip.track)+field("At beat","start",clip.start),"Move Clip")}
        ${form("clip_duplicate",trackSelect(p,clip.track)+field("Copy at beat","start",clip.start+clip.duration),"Duplicate Clip")}
        <div class="tools">${btn("Make Pattern unique","clip_unique")}${btn("Remove Clip","clip_remove")}
        ${pattern?.id===clip.pattern&&pattern.revision!==clip.pattern_revision?btn("Use viewed revision on Clip","clip_update"):""}</div>`:""}
      <details><summary>Recent semantic changes</summary><ul>${[...p.journal.recent].reverse().slice(0,8).map(c=>`<li>${escape(c)}</li>`).join('')}</ul></details></section>
      ${patternLibrary(p,pattern)}${patternEditor(p,pattern,event,versions)}</div>`;
  }

  function inspector(detail) {
    if(detail?.project.schema_version!==2)return null;
    const {p,clip,pattern,event}=state(detail);
    const track=p.tracks.find(t=>t.id===selection.track);
    const selected={track,clip,pattern,event}[selection.context];
    if(!selected)return '<p class="label">Composition</p><p>Select a Track, Clip, Pattern or Event.</p>';
    const {events, ...fields}=selected;
    if(events)fields.event_count=events.length;
    return `<p class="label">${escape(selection.context)} · project r${p.revision}</p>
      <h2>${escape(selected.name||selected.id)}</h2>
      <dl class="metrics">${Object.entries(fields).map(([key,value])=>
        `<dt>${escape(key)}</dt><dd>${escape(typeof value==='object'?JSON.stringify(value):value)}</dd>`).join('')}</dl>`;
  }

  async function command(button,detail) {
    const action=button.dataset.command,value=button.dataset.value;
    const {p,pattern,clip,event}=state(detail);
    if(["pattern","clip","event","track"].includes(action))selection.context=action;
    if(action==="pattern"){
      Object.assign(selection,{pattern:value,revision:null,event:null});
    } else if(action==="clip"){
      const chosen=p.clips.find(c=>c.id===value);
      Object.assign(selection,{clip:value,track:chosen.track,pattern:chosen.pattern,revision:chosen.pattern_revision,event:null});
    } else if(action==="event"){
      selection.event=value;
    } else if(action==="track"){
      selection.track=value;
    } else if(action==="migration_preview"){
      preview=await op("composition_migrate",{project_id:p.id,revision:detail.revision});
    } else if(action==="migration_apply"){
      await op("composition_migrate",{project_id:p.id,revision:detail.revision,preview_token:preview.preview_token,apply:true});
      preview=null;
    } else {
      const args=action.startsWith("clip_")?{clip_id:clip.id}:action.startsWith("pattern_")||action.startsWith("event_")?
        {pattern_id:pattern.id,pattern_revision:pattern.revision,...(action.startsWith("event_")?{event_id:event.id}:{})}:{};
      if(action==="clip_update")args.pattern_revision=pattern.revision;
      await mutation(action,args,detail);
    }
    await redraw();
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
    if(element.id==="compose-snap")selection.snap=element.value;
    else {selection.revision=Number(element.value);selection.event=null;}
    await redraw();
  }

  return {render,inspector,command,submit,change};
}
