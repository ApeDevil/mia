// SPDX-License-Identifier: GPL-3.0-or-later
import {audioClipBeats, beatAt, clamp, musicalDrag, pitchName, snapBeat} from '/musical-edit.js';
import {audioClipPlacement, songReach, timeMap} from '/musical-time.js';
import {vocalPhrase} from '/vocal-editor.js';
import {RESOURCE_SECTIONS, acceptsDrop, resourcePlacement} from '/studio-resources.js';
import {moveEdit, movePlace, movedStart, nudgedStart, selectionDelta, selectionMoveEdit, timelineEnd} from '/clip-movement.js';
import {KIND_OF_COMMAND, describe, keyOf, marqueeHits, parseKey, rectangle} from '/clip-selection.js';
import {fewerEdit, repeatEdit, repeatTarget, repeatText, spanText, steppedBoundary, trimmedEnd, trimmedStart} from '/clip-repetition.js';

export function setupStudioGestures({composition, currentDetail, notice, samples, placeResource}) {
  // Inside a Pattern a bar is four quarter notes; on the arrangement "bar" snaps to the Meter Map's bar lines.
  const quantum=(detail,event)=>event.altKey?0:composition.selection.snap==='bar'?4:Number(composition.selection.snap);
  const along=(detail,event)=>event.altKey?0:composition.selection.snap==='bar'?'bar':Number(composition.selection.snap);
  const position=(lane,length,beat,duration,label,change)=>{
    const box=lane.getBoundingClientRect();
    return {left:box.left+box.width*beat/length,top:box.top+2,width:box.width*duration/length,
      height:Math.min(34,box.height-3),label,change};
  };

  function proposal(drag,event) {
    const {detail,origin,initial,edge,type}=drag, p=detail.project;
    const target=document.elementFromPoint(event.clientX,event.clientY);
    const snap=quantum(detail,event);
    if(type==='event'||type==='vocal_note'){
      const lane=target?.closest('.piano-lane[data-key]');
      const {event:note,length}=drag;
      if(!edge&&(!lane||lane.closest('.piano-roll')!==origin.closest('.piano-roll')||lane.dataset.kind!==note.kind))return;
      const delta=beatAt(origin,event.clientX,length)-initial;
      const onset=edge?note.beat:clamp(snapBeat(note.beat+delta,snap),0,length-note.duration);
      const duration=edge?clamp(snapBeat(note.beat+note.duration+delta,snap)-note.beat,.001,length-note.beat):note.duration;
      const key=edge?note.key:Number(lane.dataset.key);
      const label=note.kind==='trigger'?'Trigger '+key:pitchName(key);
      return position(edge?origin:lane,length,onset,duration,label,
        {beat:snapBeat(onset,0),duration:snapBeat(duration,0),[type==='event'?'key':'pitch']:key});
    }
    if(type==='marquee')return marquee(drag,event);
    if(type==='repeat')return repeating(drag,event);
    if(type==='phrase'||type==='audio'||(type==='clip'&&!edge))return moving(drag,event);
    const lane=edge?origin:target?.closest('.track-lane[data-track]');
    if(type==='resource'){
      const track=lane?.dataset.track;
      if(!lane||!acceptsDrop(drag.kind,p,track))return;
      const beat=clamp(snapBeat(beatAt(lane,event.clientX,p.beats),along(detail,event),p),0,p.beats);
      const plan=resourcePlacement(drag.kind,drag.resource,p,{track,beat,samples:samples()});
      if(plan.refused)return;
      if(drag.kind==='instrument')return position(lane,p.beats,0,p.beats,plan.label,{track,beat});
      const start=plan.operation==='clip_place'?plan.args.start:plan.args.steps.at(-1).args.start;
      const row=samples().find(item=>item.id===drag.resource), pattern=p.patterns.find(item=>item.id===drag.resource&&item.revision===plan.args.pattern_revision);
      const length=drag.kind==='pattern'?pattern.duration:Math.min(p.beats-start,timeMap(p).beats(timeMap(p).seconds(start)+row.frames/row.sample_rate)-start);
      return position(lane,p.beats,start,Math.max(length,.25),plan.label,{track,beat:start});
    }
    if(!lane||!p.tracks.some(track=>track.id===lane.dataset.track))return;
    const {clip}=drag, delta=beatAt(origin,event.clientX,p.beats)-initial;
    if(edge==='start'||edge==='end')return trimming(drag,delta,event);
  }

  // The left trim and the lower-right boundary handle of a Pattern Clip: the clipWindow snaps to the grid inside its Pattern
  // and never cuts a sounding note; the end may pass the song end (the song grows when it lands).
  function trimming(drag,delta,event) {
    const {detail,origin,clip,edge}=drag, p=detail.project, unit=along(detail,event);
    const clipWindow=edge==='start'?trimmedStart(p,clip,clip.start+delta,unit):trimmedEnd(p,clip,clip.start+clip.duration+delta,unit,drag.end);
    const end=clipWindow.start+clipWindow.duration, full=clipWindow.source_start===0&&Math.abs(clipWindow.duration-drag.pattern.duration)<1e-6;
    const reach=songReach(p,end), map=timeMap(p);
    const text=[`${edge==='start'?'Start':'End'} bar ${map.label(edge==='start'?clipWindow.start:end)}`,spanText(p,clipWindow.start,end),
      full?'whole Pattern':`${Number(clipWindow.duration.toFixed(3))} of ${drag.pattern.duration} beats`,clipWindow.adjusted?'kept a sounding note whole':'',
      reach.extendBy?`song end bar ${map.label(p.beats)} → ${map.label(reach.songEnd)}`:''].filter(Boolean).join(' · ');
    return position(origin,p.beats,clipWindow.start,clipWindow.duration,text,{clipWindow});
  }

  // The upper-right repeat handle: copies of the Clip, or of the selection it belongs to, one length after another.
  function repeating(drag,event) {
    const {detail,origin,initial,members}=drag, p=detail.project;
    const until=repeatTarget(p,members,drag.from+beatAt(origin,event.clientX,p.beats)-initial,along(detail,event),drag.end);
    const plan=repeatEdit(p,members,until,{name:'Extension'});
    const box=origin.getBoundingClientRect(), rows=drag.rows.map(lane=>lane.getBoundingClientRect());
    const top=Math.min(...rows.map(row=>row.top))+2, bottom=Math.max(...rows.map(row=>row.bottom))-1;
    const reach=plan&&!plan.refused?plan.reach:until;
    return {left:box.left+box.width*drag.from/p.beats,top,width:Math.max(2,box.width*(reach-drag.from)/p.beats),height:Math.max(18,bottom-top),
      label:repeatText(p,plan),change:{plan}};
  }

  // A Clip, Audio Clip or vocal phrase moves along its own Track only. A move may pass the song end into the empty
  // bars after it (the song grows when it lands); a Shift copy stays inside the song.
  const NAMES={clip:'Clip',audio:'Audio Clip',phrase:'Vocal phrase'};
  function moving(drag,event) {
    if(drag.members)return movingTogether(drag,event);
    const {detail,origin,initial,item}=drag, p=detail.project, copy=event.shiftKey;
    const end=copy?p.beats:drag.end;
    const start=movedStart(p,item,beatAt(origin,event.clientX,p.beats)-initial,along(detail,event),end);
    const place=movePlace(p,start,item.duration);
    return position(origin,p.beats,start,item.duration,`${copy?'Copy':'Move'} ${NAMES[drag.type]} · ${place.text}`,{start});
  }

  // Several selected items move by one distance, each on its own Track; the dragged one lands on the grid.
  function movingTogether(drag,event) {
    const {detail,origin,initial,item,members}=drag, p=detail.project;
    const lead=movedStart(p,item,beatAt(origin,event.clientX,p.beats)-initial,along(detail,event),drag.end);
    const delta=selectionDelta(members,lead-item.start,drag.end);
    const box=origin.getBoundingClientRect();
    drag.grid?.style.setProperty('--group-shift',`${event.shiftKey?0:box.width*delta/p.beats}px`);
    const keys=members.map(member=>keyOf(member.kind,member.item.id));
    const reach=songReach(p,Math.max(...members.map(member=>member.item.start+member.item.duration))+delta);
    const grows=reach.extendBy?` · song end bar ${timeMap(p).label(p.beats)} → ${timeMap(p).label(reach.songEnd)}`:'';
    return position(origin,p.beats,item.start+delta,item.duration,`${event.shiftKey?'Copy':'Move'} ${describe(keys)} · ${movePlace(p,item.start+delta,item.duration).at}${grows}`,{delta});
  }

  // A rectangle drawn from empty space in a Track selects the material it touches; the ruler's Shift-drag selects time.
  function marquee(drag,event) {
    const rect=rectangle(drag.x,drag.y,event.clientX,event.clientY);
    const hits=marqueeHits(blocks(),rect);
    for(const node of document.querySelectorAll('#arrangement-scroll .music-block[data-command]'))
      node.classList.toggle('marquee-hit',hits.includes(keyOf(KIND_OF_COMMAND[node.dataset.command],node.dataset.value)));
    return {left:rect.left,top:rect.top,width:rect.right-rect.left,height:Math.max(2,rect.bottom-rect.top),
      label:hits.length?`Select ${describe(hits)}`:'Select Clips',change:{hits}};
  }
  const blocks=()=>[...document.querySelectorAll('#arrangement-scroll .music-block[data-command]')].filter(node=>KIND_OF_COMMAND[node.dataset.command])
    .map(node=>{const box=node.getBoundingClientRect();return {key:keyOf(KIND_OF_COMMAND[node.dataset.command],node.dataset.value),left:box.left,top:box.top,right:box.right,bottom:box.bottom};});

  function membersOf(detail,key) {
    const keys=composition.selectedKeys(detail);
    if(keys.length<2||!keys.includes(key))return null;
    const members=keys.map(item=>{
      const {kind,id}=parseKey(item);
      const node=document.querySelector(`#arrangement-scroll .music-block[data-command="${{clip:'clip',audio:'audioClip',phrase:'phrase'}[kind]}"][data-value="${CSS.escape(id)}"]`);
      return node&&itemOf(detail,node);
    });
    return members.every(Boolean)?members.map(({type,item,track})=>({kind:type,item,track:type==='phrase'?track.id:item.track})):null;
  }

  function begin(event) {
    const detail=currentDetail();
    if(!detail||detail.protected||detail.project.schema_version!==2)return;
    const row=event.target.closest?.('#arrangement-scroll .lane-row');
    if(row&&(event.target.matches('.track-lane[data-track]')||event.target.closest('.lane-beyond')))
      return {type:'marquee',detail,additive:event.ctrlKey||event.metaKey||event.shiftKey};
    const resource=event.target.closest('#resource-panel [data-resource][data-draggable]');
    if(resource&&!event.target.closest('.resource-place'))return {type:'resource',detail,kind:resource.dataset.resource,resource:resource.dataset.value};
    const node=event.target.closest('[data-command="event"].piano-event,[data-command="vocal_note"].piano-event,[data-command="phrase"].music-block,[data-command="clip"].music-block,[data-command="audioClip"].music-block');
    if(!node)return;
    const edge=event.target.closest('[data-edge]')?.dataset.edge;
    const id=node.dataset.value, p=detail.project;
    if(edge==='repeat')return repeatBegin(detail,node,event);
    if(node.dataset.command==='event'){
      const {pattern}=composition.state(detail);
      const note=pattern?.events.find(item=>item.id===id);
      if(!note)return;
      const origin=node.closest('.piano-lane');
      return {type:'event',detail,edge,origin,event:note,length:pattern.duration,initial:beatAt(origin,event.clientX,pattern.duration)};
    }
    if(node.dataset.command==='vocal_note'){
      const {track,authored}=vocalPhrase(detail,composition.selection.phrase);
      const note=authored?.melody.notes.find(item=>item.id===id);
      if(!note)return;
      const origin=node.closest('.piano-lane');
      return {type:'vocal_note',detail,edge,origin,event:{...note,key:note.pitch,kind:'note'},
        phrase:authored,track,length:authored.duration,initial:beatAt(origin,event.clientX,authored.duration)};
    }
    if(node.dataset.command==='phrase'){
      const {track,authored}=vocalPhrase(detail,id);
      const origin=node.closest('.track-lane');
      if(authored)return {type:'phrase',detail,origin,node,track,phrase:authored,item:authored,end:timelineEnd(p),initial:beatAt(origin,event.clientX,p.beats),...together(detail,'phrase',id,node)};
      return;
    }
    if(node.dataset.command==='audioClip'){
      const authored=p.audio_clips?.find(item=>item.id===id);
      if(!authored)return;
      const origin=node.closest('.track-lane');
      const clip={...authored,start:audioClipPlacement(authored,p).start,duration:audioClipBeats(authored,p)};
      return {type:'audio',detail,origin,node,initial:beatAt(origin,event.clientX,p.beats),clip,item:clip,end:timelineEnd(p),...together(detail,'audio',id,node)};
    }
    const clip=p.clips.find(item=>item.id===id);
    const origin=node.closest('.track-lane');
    if(clip)return {type:'clip',detail,edge,origin,node,clip,item:clip,end:timelineEnd(p),initial:beatAt(origin,event.clientX,p.beats),
      pattern:p.patterns.find(item=>item.id===clip.pattern&&item.revision===clip.pattern_revision),...(edge?{}:together(detail,'clip',id,node))};
  }
  function repeatBegin(detail,node,event) {
    const found=itemOf(detail,node);
    if(!found)return;
    const p=detail.project, key=keyOf(found.type,found.item.id);
    const selected=node.getAttribute('aria-pressed')==='true'||node.dataset.selected==='true';
    const members=(selected&&membersOf(detail,key))||[{kind:found.type,item:found.item,track:found.type==='phrase'?found.track.id:found.item.track}];
    const origin=node.closest('.track-lane');
    const nodes=members.map(member=>blockOf(member.kind,member.item.id)).filter(Boolean);
    const from=Math.max(...members.map(({item})=>item.start+item.duration));
    return {type:'repeat',detail,origin,node,nodes,members,from,end:timelineEnd(p),initial:beatAt(origin,event.clientX,p.beats),
      rows:[...new Set(nodes.map(item=>item.closest('.track-lane')))]};
  }
  const blockOf=(kind,id)=>document.querySelector(`#arrangement-scroll .music-block[data-command="${{clip:'clip',audio:'audioClip',phrase:'phrase'}[kind]}"][data-value="${CSS.escape(id)}"]`);
  function together(detail,kind,id,node) {
    if(node.getAttribute('aria-pressed')!=='true'&&node.dataset.selected!=='true')return {};
    const members=membersOf(detail,keyOf(kind,id));
    return members?{members,grid:node.closest('.arrangement-grid')}:{};
  }

  const stillCurrent=detail=>currentDetail()?.project.id===detail.project.id&&currentDetail()?.revision===detail.revision;
  const lanes=()=>document.querySelectorAll('#arrangement-scroll .track-lane[data-track]');
  const destination=kind=>RESOURCE_SECTIONS.find(section=>section.kind===kind).destination;
  const scrollArea=()=>{
    const scroll=document.getElementById('arrangement-scroll'), head=scroll?.querySelector('.ruler-row > .track-head');
    if(!scroll||!head)return null;
    const box=scroll.getBoundingClientRect();
    return {element:scroll,left:Math.max(box.left,head.getBoundingClientRect().right),right:box.right};
  };
  musicalDrag({begin,propose:proposal,rejected:error=>notice(error.message,true),
    scrollArea:drag=>['clip','audio','phrase','resource','repeat'].includes(drag.type)?scrollArea():null,
    started:drag=>{
      if(drag.type==='marquee'){document.body.classList.add('marquee-selecting');getSelection()?.removeAllRanges();return;}
      if(drag.type==='repeat'){for(const node of drag.nodes)node.classList.add('repeating');return;}
      if(drag.item&&!drag.edge){document.body.classList.add('clip-dragging');drag.node.classList.add('moving');}
      if(drag.members)for(const node of document.querySelectorAll('#arrangement-scroll .music-block[data-selected=true]'))node.classList.add('moving-together');
      if(drag.type!=='resource')return;
      document.body.classList.add('resource-dragging');
      for(const lane of lanes())lane.dataset.drop=acceptsDrop(drag.kind,drag.detail.project,lane.dataset.track)?'valid':'invalid';
    },
    ended:drag=>{
      document.body.classList.remove('clip-dragging','marquee-selecting');
      drag.node?.classList.remove('moving');
      for(const node of document.querySelectorAll('#arrangement-scroll .moving-together,#arrangement-scroll .marquee-hit,#arrangement-scroll .repeating'))node.classList.remove('moving-together','marquee-hit','repeating');
      drag.grid?.style.removeProperty('--group-shift');
      if(drag.type!=='resource')return;
      document.body.classList.remove('resource-dragging');
      for(const lane of lanes())delete lane.dataset.drop;
    },
    missed:(drag,event)=>{
      if(drag.type!=='resource')return;
      const p=drag.detail.project, track=document.elementFromPoint(event.clientX,event.clientY)?.closest('.track-lane[data-track]')?.dataset.track;
      const refused=track&&acceptsDrop(drag.kind,p,track)&&resourcePlacement(drag.kind,drag.resource,p,{track,samples:samples()}).refused;
      notice(`${refused||`Drop it on ${destination(drag.kind)}; the dashed Tracks accept it.`} Nothing was changed.`,true);
    },
    commit:async(drag,{change},modifier)=>{
      const {detail,type,clip,event:note,edge}=drag;
      if(!stillCurrent(detail))throw new Error('The score changed during the gesture. Reload the current selection.');
      if(type==='resource')return placeResource(drag.kind,drag.resource,change);
      if(type==='marquee')return composition.selectMany(detail,change.hits,{add:drag.additive});
      if(type==='repeat')return composition.repeat(detail,drag.members,change.plan);
      if(type==='clip'&&edge)return composition.trim(detail,clip,change.clipWindow,edge);
      if(drag.members&&modifier.shiftKey)return Math.abs(change.delta)>1e-9?composition.copyBy(detail,drag.members,change.delta):undefined;
      if(drag.members)return moveTogether(detail,drag.members,change.delta);
      const copy=modifier.shiftKey&&!edge;
      if(drag.item&&!edge&&!copy)return move(detail,type,drag.item,change.start,drag.track?.id);
      if(type==='phrase')return composition.vocalMutation(detail,'vocal_phrase_duplicate',{track_id:drag.track.id,phrase_id:drag.phrase.id,...change});
      if(type==='vocal_note'){
        if(Object.entries(change).every(([key,value])=>note[key]===value))return;
        return composition.vocalMutation(detail,'vocal_note_edit',{track_id:drag.track.id,phrase_id:drag.phrase.id,
          note_id:note.id,changes:change});
      }
      if(type==='event'){
        if(!copy&&Object.entries(change).every(([key,value])=>note[key]===value))return;
        return composition.gesture(detail,copy?'event_duplicate':'event_edit',{changes:change},note.id);
      }
      if(!copy&&Object.entries(change).every(([key,value])=>clip[key]===value))return;
      if(type==='audio')return composition.gesture(detail,'audio_clip_duplicate',
        {clip_id:clip.id,...(clip.anchor==='time'?{start_seconds:timeMap(detail.project).seconds(change.start)}:change)});
      return composition.gesture(detail,edge?'clip_resize':'clip_duplicate',{clip_id:clip.id,changes:{...change,track:clip.track}});
    }});

  // One exact-revision edit: the move alone, or the Section that makes room after the song end and the move together.
  async function move(detail,type,item,start,track) {
    const p=detail.project;
    const owner=type==='phrase'?track:item.track;
    const name=type==='clip'?p.patterns.find(pattern=>pattern.id===item.pattern)?.name:NAMES[type];
    const plan=moveEdit(p,type,item,start,{duration:item.duration,track:owner,name});
    if(!plan)return;
    const selected={clip:{clip:item.id,track:item.track,pattern:item.pattern,revision:item.pattern_revision,context:'clip'},
      audio:{audioClip:item.id,context:'audioClip'},phrase:{phrase:item.id,track:owner,context:'phrase'}}[type];
    const result=await composition.apply(detail,plan,selected);
    const where=timeMap(detail.project).label(start);
    notice(`Moved the ${NAMES[type]} to bar ${where}${plan.extendBy?`; the song end moved to bar ${timeMap(detail.project).label(plan.songEnd)}`:''}.`);
    if(result?.invalidated_takes?.length)notice('The previous take no longer matches the moved phrase. Its audio remains in History.');
    return result;
  }
  async function moveTogether(detail,members,delta) {
    const p=detail.project;
    const plan=selectionMoveEdit(p,members,delta,{name:'Extension'});
    if(!plan)return;
    const keys=composition.selectedKeys(detail);
    const result=await composition.apply(detail,plan,{});
    await composition.selectMany(currentDetail(),keys);
    const lead=Math.min(...members.map(({item})=>item.start))+delta;
    notice(`Moved ${describe(keys)} by ${delta>0?'+':''}${Number(delta.toFixed(3))} beats (from bar ${timeMap(p).label(lead)})${plan.extendBy?`; the song end moved to bar ${timeMap(p).label(plan.songEnd)}`:''}.`);
    if(result?.invalidated_takes?.length)notice('The previous take no longer matches a moved phrase. Its audio remains in History.');
    return result;
  }
  const movable='.arrangement-scroll .music-block:is([data-command=clip],[data-command=audioClip],[data-command=phrase])';
  function itemOf(detail,node) {
    const p=detail.project, id=node.dataset.value;
    if(node.dataset.command==='clip'){const clip=p.clips.find(item=>item.id===id);return clip&&{type:'clip',item:clip};}
    if(node.dataset.command==='audioClip'){
      const authored=p.audio_clips?.find(item=>item.id===id);
      return authored&&{type:'audio',item:{...authored,start:audioClipPlacement(authored,p).start,duration:audioClipBeats(authored,p)}};
    }
    const {track,authored}=vocalPhrase(detail,id);
    return authored&&{type:'phrase',item:authored,track};
  }
  // Shift+Left/Right nudges the focused Clip, Audio Clip or phrase by one Snap step (a beat with Snap off) on its Track.
  document.addEventListener('keydown',async event=>{
    const node=event.target.closest?.(movable);
    if(!node||!event.shiftKey||event.altKey||event.ctrlKey||event.metaKey||!['ArrowLeft','ArrowRight'].includes(event.key))return;
    const detail=currentDetail();
    if(!detail||detail.protected||detail.project.schema_version!==2)return;
    const found=itemOf(detail,node);
    if(!found)return;
    event.preventDefault();
    if(event.repeat&&composition.saving())return;
    const unit=composition.selection.snap==='bar'?'bar':Number(composition.selection.snap);
    const start=nudgedStart(detail.project,found.item,event.key==='ArrowLeft'?-1:1,unit);
    const members=membersOf(detail,keyOf(found.type,found.item.id));
    try{
      if(members)await moveTogether(detail,members,selectionDelta(members,start-found.item.start,timelineEnd(detail.project)));
      else await move(detail,found.type,found.item,start,found.track?.id);
    }
    catch(error){notice(error.message,true);}
    document.querySelector(`.arrangement-scroll .music-block[data-command="${node.dataset.command}"][data-value="${CSS.escape(node.dataset.value)}"]`)?.focus({preventScroll:false});
  });

  // Keys for the handles on the focused Clip: Alt+Shift+Right repeats it (or its selection) once more and Alt+Shift+Left
  // removes its last repetition; Ctrl+Left/Right moves a Pattern Clip's end by one Snap step, with Shift its start.
  document.addEventListener('keydown',async event=>{
    const node=event.target.closest?.(movable);
    if(!node||event.metaKey||!['ArrowLeft','ArrowRight'].includes(event.key))return;
    const repeat=event.altKey&&event.shiftKey&&!event.ctrlKey, boundary=event.ctrlKey&&!event.altKey;
    if(!repeat&&!boundary)return;
    const detail=currentDetail();
    if(!detail||detail.protected||detail.project.schema_version!==2)return;
    const found=itemOf(detail,node);
    if(!found||(boundary&&found.type!=='clip'))return;
    event.preventDefault();
    if(event.repeat&&composition.saving())return;
    const p=detail.project, later=event.key==='ArrowRight';
    try{
      if(repeat&&later)await composition.repeatOnce(detail,membersOf(detail,keyOf(found.type,found.item.id))||[{kind:found.type,item:found.item,track:found.type==='phrase'?found.track.id:found.item.track}]);
      else if(repeat){
        const plan=found.type==='clip'&&fewerEdit(p,found.item);
        if(!plan){notice('This Clip has no repetition after it on its Track. Nothing was removed.',true);return;}
        await composition.apply(detail,plan,{clip:found.item.id,track:found.item.track,pattern:found.item.pattern,revision:found.item.pattern_revision,context:'clip'});
        notice(`Removed the last repetition: the run now plays ${plan.left} time${plan.left===1?'':'s'}. Undo puts it back.`);
      }else{
        const edge=event.shiftKey?'start':'end', unit=composition.selection.snap==='bar'?'bar':Number(composition.selection.snap);
        await composition.trim(detail,found.item,steppedBoundary(p,found.item,edge,later?1:-1,unit),edge);
      }
    }catch(error){notice(error.message,true);}
    blockOf(found.type,found.item.id)?.focus({preventScroll:false});
  });

  document.addEventListener('dblclick',async event=>{
    const lane=event.target.closest('.piano-lane[data-key]');
    const roll=lane?.closest('.piano-roll[data-editable="true"]');
    if(!roll||event.target.closest('.piano-event'))return;
    const detail=currentDetail();
    if(!detail||detail.protected)return;
    if(roll.dataset.vocal==='true'){
      const {track,authored,projection}=vocalPhrase(detail,composition.selection.phrase);
      if(!authored||lane.dataset.kind!=='note')return;
      const previous=authored.melody.notes.find(item=>item.id===composition.selection.vocalNote);
      const syllable=previous?.syllable||projection.melody.syllables[0]?.id;
      const unit=quantum(detail,event);
      const duration=Math.min(.5,authored.duration);
      const beat=clamp(snapBeat(beatAt(lane,event.clientX,authored.duration),unit),0,authored.duration-duration);
      try{await composition.vocalMutation(detail,'vocal_note_add',{track_id:track.id,phrase_id:authored.id,
        note:{syllable,beat:snapBeat(beat,0),duration,pitch:Number(lane.dataset.key)}});}
      catch(error){notice(error.message+' Select the intended syllable under Notes and syllables.',true);}
      return;
    }
    const pattern=composition.state(detail).pattern;
    if(!pattern||detail.protected)return;
    const unit=quantum(detail,event);
    const duration=Math.min(pattern.duration,unit?Math.min(unit,1):.5);
    const beat=clamp(snapBeat(beatAt(lane,event.clientX,pattern.duration),unit),0,pattern.duration-duration);
    try{await composition.gesture(detail,'event_add',{event:{kind:lane.dataset.kind,key:Number(lane.dataset.key),
      beat:snapBeat(beat,0),duration:snapBeat(duration,0),velocity:85}});}
    catch(error){notice(error.message,true);}
  });

  document.addEventListener('keydown',async event=>{
    const node=event.target.closest('.piano-event[data-command="event"]');
    if(!node||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
    const detail=currentDetail();
    if(!detail||detail.protected)return;
    const {pattern}=composition.state(detail);
    const note=pattern?.events.find(item=>item.id===node.dataset.value);
    if(!note)return;
    event.preventDefault();
    let changes;
    const direction=['ArrowLeft','ArrowDown'].includes(event.key)?-1:1;
    const unit=quantum(detail,event)||.125;
    if(['ArrowLeft','ArrowRight'].includes(event.key))changes=event.shiftKey?
      {duration:snapBeat(clamp(note.duration+direction*unit,.001,pattern.duration-note.beat),0)}:
      {beat:snapBeat(clamp(note.beat+direction*unit,0,pattern.duration-note.duration),0)};
    else if(event.shiftKey)changes={velocity:clamp(note.velocity+direction,1,127)};
    else if(note.kind==='note')changes={key:clamp(note.key+direction,0,127)};
    if(!changes||Object.entries(changes).every(([key,value])=>note[key]===value))return;
    try{await composition.gesture(detail,'event_edit',{changes},note.id);}catch(error){notice(error.message,true);}
  });
}
