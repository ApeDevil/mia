// SPDX-License-Identifier: GPL-3.0-or-later
import {escape} from '/ui.js';
import {audioClipPlacement, timeMap} from '/musical-time.js';
import {edgeScroll} from '/clip-movement.js';

export function audioClipBeats(clip, project) {
  if(!timeMap(project).constant||clip.anchor==='time')return audioClipPlacement(clip,project).duration;
  const sourceFrames=(clip.source_end-clip.source_start)*clip.repeats;
  const outputFrames=Math.ceil(sourceFrames*project.sample_rate/clip.source_rate);
  return outputFrames/project.sample_rate*project.tempo/60;
}

// A unit in quarter notes, or "bar" for the nearest bar line of the project's Meter Map.
export const snapBeat = (beat, unit, project) => unit === 'bar' && project ? timeMap(project).nearestBar(beat)
  : Number((unit ? Math.round(beat / unit) * unit : beat).toFixed(6));
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const pitchName = key => ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][key % 12] + (Math.floor(key / 12) - 1);

export function beatAt(lane, clientX, length) {
  const box = lane.getBoundingClientRect();
  return (clientX - box.left) * length / box.width;
}

export function roll(events, length, {selected, vocal=false, editable=false, zoom=48, pitchOffset=0, step=1}={}) {
  const keys = events.filter(event=>event.kind!=='trigger').map(event=>event.key);
  const low = clamp((keys.length ? Math.min(...keys)-4 : 54)+pitchOffset,0,127);
  const high = clamp((keys.length ? Math.max(...keys)+4 : 66)+pitchOffset,0,127);
  const rows = new Map();
  for(let key=high;key>=low;key--)rows.set('note:'+key,[]);
  const triggers = new Set(events.filter(event=>event.kind==='trigger').map(event=>event.key));
  if(editable)triggers.add(36);
  for(const key of [...triggers].sort((a,b)=>a-b))rows.set('trigger:'+key,[]);
  for(const event of events)rows.get(event.kind+':'+event.key)?.push(event);
  const label = vocal?'Vocal note alignment':'Musical events';
  return `<div class="piano-scroll" tabindex="0" aria-label="${label}"><div class="piano-roll" data-length="${length}"
    data-editable="${editable}" data-vocal="${vocal}" style="--roll-width:${Math.max(430,length*zoom)}px;--roll-grid:${100*Math.max(step,.125)/length}%">
    <div class="piano-row piano-ruler"><div class="piano-key">Beat</div><div class="piano-lane">${Array.from({length:Math.min(96,Math.ceil(length))},(_,i)=>{
      const beat=i*Math.max(1,Math.ceil(length/96));return `<span style="left:${100*beat/length}%">${beat+1}</span>`;
    }).join('')}</div></div>
    ${[...rows.entries()].map(([row,laneEvents])=>{
      const [kind,keyText]=row.split(':'),key=Number(keyText), pitched=kind==='note';
      return `<div class="piano-row"><div class="piano-key ${pitched&&[1,3,6,8,10].includes(key%12)?'black':''}">${pitched?pitchName(key):'Trigger '+key}</div>
        <div class="piano-lane" data-key="${key}" data-kind="${kind}">${laneEvents.map(event=>{
          const name=(event.label||(pitched?pitchName(key):'Trigger '+key));
          const text=`${name} · beat ${event.beat} · ${event.duration} beats${event.velocity?` · velocity ${event.velocity}`:''}`;
          const attrs=`class="piano-event ${vocal?'vocal':''}" style="left:${100*event.beat/length}%;width:${100*event.duration/length}%;--velocity:${event.velocity||100}%" title="${escape(text)}"`;
          if(!editable)return `<span ${attrs}>${escape(event.label||name)}</span>`;
          return `<button type="button" ${attrs} aria-label="${escape(text)}" aria-pressed="${event.id===selected}"
            data-action="composition" data-command="${vocal?'vocal_note':'event'}" data-value="${escape(event.id)}">
            ${escape(event.label||event.velocity)}<span class="musical-edge end" data-edge="end" aria-hidden="true"></span></button>`;
        }).join('')}</div></div>`;
    }).join('')}</div></div>`;
}

// Pointer coordinates and previews never become score data until the caller commits. `scrollArea(drag)` may name
// {element, left, right}: while the pointer rests near those client edges the element scrolls and the preview follows.
export function musicalDrag({begin, propose, commit, rejected, started=()=>{}, ended=()=>{}, missed=()=>{}, scrollArea=()=>null}) {
  let drag=null, ignoreClick=false, last=null, frame=0;
  const ghost=document.createElement('div');
  ghost.className='musical-ghost';
  ghost.hidden=true;
  ghost.setAttribute('aria-hidden','true');
  document.body.append(ghost);
  function show(event) {
    const proposal=propose(drag,event);
    ghost.hidden=!proposal;
    if(!proposal)return;
    ghost.style.left=proposal.left+'px';
    ghost.style.top=proposal.top+'px';
    ghost.style.width=Math.max(2,proposal.width)+'px';
    ghost.style.height=proposal.height+'px';
    ghost.textContent=proposal.label;
  }
  function follow() {
    frame=0;
    const area=drag?.moved&&scrollArea(drag);
    if(!area||!last)return;
    const step=edgeScroll(last.clientX,area.left,area.right);
    const before=area.element.scrollLeft;
    if(step)area.element.scrollLeft=before+step;
    if(area.element.scrollLeft!==before)show(last);
    if(step)frame=requestAnimationFrame(follow);
  }
  function finish() {
    const current=drag;
    drag=null;
    last=null;
    if(frame)cancelAnimationFrame(frame);
    frame=0;
    ghost.hidden=true;
    if(current?.moved){ignoreClick=true;ended(current);}
    return current;
  }
  document.addEventListener('pointerdown',event=>{
    if(event.button!==0||drag)return;
    ignoreClick=false;
    const source=begin(event);
    if(source)drag={...source,id:event.pointerId,x:event.clientX,y:event.clientY};
  });
  document.addEventListener('pointermove',event=>{
    if(drag?.id!==event.pointerId)return;
    if(!drag.moved && Math.abs(event.clientX-drag.x)+Math.abs(event.clientY-drag.y)<5)return;
    if(!drag.moved){drag.moved=true;started(drag);}
    last=event;
    show(event);
    if(!frame)frame=requestAnimationFrame(follow);
  });
  document.addEventListener('pointerup',async event=>{
    if(drag?.id!==event.pointerId)return;
    const current=finish();
    if(!current.moved)return;
    const proposal=propose(current,event);
    if(!proposal){missed(current,event);return;}
    try{await commit(current,proposal,event);}catch(error){rejected(error);}
  });
  document.addEventListener('pointercancel',event=>{if(drag?.id===event.pointerId)finish();});
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&drag){finish();event.preventDefault();}
  });
  window.addEventListener('blur',finish);
  document.addEventListener('click',event=>{
    if(ignoreClick&&event.detail){ignoreClick=false;event.stopImmediatePropagation();}
  },true);
}
