// SPDX-License-Identifier: GPL-3.0-or-later
import {audioClipBeats, beatAt, clamp, musicalDrag, pitchName, snapBeat} from '/musical-edit.js';
import {timeMap} from '/musical-time.js';
import {vocalPhrase} from '/vocal-editor.js';
import {RESOURCE_SECTIONS, acceptsDrop, resourcePlacement} from '/studio-resources.js';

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
    if(type==='phrase'){
      const lane=target?.closest('.track-lane[data-track]');
      if(lane!==origin)return;
      const start=clamp(snapBeat(drag.phrase.start+beatAt(origin,event.clientX,p.beats)-initial,along(detail,event),p),0,p.beats-drag.phrase.duration);
      return position(lane,p.beats,start,drag.phrase.duration,'Vocal phrase',{start});
    }
    const lane=edge?origin:target?.closest('.track-lane[data-track]');
    if(type==='audio'){
      if(!lane||!p.audio_tracks?.some(track=>track.id===lane.dataset.track))return;
      const {clip}=drag, delta=beatAt(origin,event.clientX,p.beats)-initial;
      const start=clamp(snapBeat(clip.start+delta,along(detail,event),p),0,p.beats-clip.duration);
      return position(lane,p.beats,start,clip.duration,event.shiftKey?'Copy Audio Clip':'Move Audio Clip',
        {start,track:lane.dataset.track});
    }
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
    const at=snapBeat(clip.start+delta,along(detail,event),p);
    let change,label='Clip';
    if(edge==='start'){
      const start=clamp(at,Math.max(0,clip.start-clip.source_start),clip.start+clip.duration-.001);
      const shift=start-clip.start;
      change={start:snapBeat(start,0),source_start:snapBeat(clip.source_start+shift,0),duration:snapBeat(clip.duration-shift,0)};
    }else if(edge==='end'){
      const source=p.patterns.find(item=>item.id===clip.pattern&&item.revision===clip.pattern_revision);
      const end=clamp(snapBeat(clip.start+clip.duration+delta,along(detail,event),p),clip.start+.001,
        Math.min(p.beats,clip.start+source.duration-clip.source_start));
      change={duration:snapBeat(end-clip.start,0)};
    }else{
      change={start:clamp(at,0,p.beats-clip.duration),track:lane.dataset.track};
      label=event.shiftKey?'Copy Clip':'Move Clip';
    }
    return position(lane,p.beats,change.start??clip.start,change.duration??clip.duration,label,change);
  }

  function begin(event) {
    const detail=currentDetail();
    if(!detail||detail.protected||detail.project.schema_version!==2)return;
    const resource=event.target.closest('#resource-panel [data-resource][data-draggable]');
    if(resource&&!event.target.closest('.resource-place'))return {type:'resource',detail,kind:resource.dataset.resource,resource:resource.dataset.value};
    const node=event.target.closest('[data-command="event"].piano-event,[data-command="vocal_note"].piano-event,[data-command="phrase"].music-block,[data-command="clip"].music-block,[data-command="audioClip"].music-block');
    if(!node)return;
    const edge=event.target.closest('[data-edge]')?.dataset.edge;
    const id=node.dataset.value, p=detail.project;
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
      if(authored)return {type:'phrase',detail,origin,track,phrase:authored,initial:beatAt(origin,event.clientX,p.beats)};
      return;
    }
    if(node.dataset.command==='audioClip'){
      const authored=p.audio_clips?.find(item=>item.id===id);
      if(!authored)return;
      const origin=node.closest('.track-lane');
      return {type:'audio',detail,origin,initial:beatAt(origin,event.clientX,p.beats),clip:{...authored,
        duration:audioClipBeats(authored,p)}};
    }
    const clip=p.clips.find(item=>item.id===id);
    const origin=node.closest('.track-lane');
    if(clip)return {type:'clip',detail,edge,origin,clip,initial:beatAt(origin,event.clientX,p.beats)};
  }

  const stillCurrent=detail=>currentDetail()?.project.id===detail.project.id&&currentDetail()?.revision===detail.revision;
  const lanes=()=>document.querySelectorAll('#arrangement-scroll .track-lane[data-track]');
  const destination=kind=>RESOURCE_SECTIONS.find(section=>section.kind===kind).destination;
  musicalDrag({begin,propose:proposal,rejected:error=>notice(error.message,true),
    started:drag=>{
      if(drag.type!=='resource')return;
      document.body.classList.add('resource-dragging');
      for(const lane of lanes())lane.dataset.drop=acceptsDrop(drag.kind,drag.detail.project,lane.dataset.track)?'valid':'invalid';
    },
    ended:drag=>{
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
      const copy=modifier.shiftKey&&!edge;
      if(type==='phrase'){
        if(!copy&&change.start===drag.phrase.start)return;
        return composition.vocalMutation(detail,copy?'vocal_phrase_duplicate':'vocal_phrase_edit',{
          track_id:drag.track.id,phrase_id:drag.phrase.id,...(copy?change:{changes:change})});
      }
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
      if(type==='audio')return composition.gesture(detail,copy?'audio_clip_duplicate':'audio_clip_edit',
        {clip_id:clip.id,...(copy?change:{changes:change})});
      return composition.gesture(detail,edge?'clip_resize':copy?'clip_duplicate':'clip_move',{clip_id:clip.id,changes:change});
    }});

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
