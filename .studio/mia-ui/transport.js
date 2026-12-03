// SPDX-License-Identifier: GPL-3.0-or-later
import {$, icon, preference, remember, token} from '/ui.js';

export function createTransport(notice, follow, onMeters, onMediaChange) {
  const player=$('player'), seek=$('seek'), monitor=$('monitor'), volume=$('volume');
  let context=null, envelope=null, deck=null, frame=0, generation=0, wasActive, lastMeterAt=0;
  player.volume=volume.value=preference('volume',.18);
  $('volume-icon').innerHTML=icon('volume');
  $('transport-controls').innerHTML=[['restart','Restart'],['play','Play'],['stop','Stop']]
    .map(([id,label])=>`<button type="button" id="${id}" title="${label}" aria-label="${label}" disabled>${icon(id)}</button>`).join('');
  const time=()=>deck?deck.time():player.currentTime;
  const length=()=>deck?deck.duration:player.duration;
  const active=()=>deck?deck.playing():!player.paused;
  const humanTime=seconds=>Number.isFinite(seconds)?`${Math.floor(seconds/60)}:${String(Math.floor(seconds%60)).padStart(2,'0')}`:'0:00';

  function draw() {
    const playing=active(), at=time(), end=length();
    if(playing!==wasActive) {
      $('play').innerHTML=icon(playing?'pause':'play');
      $('play').setAttribute('aria-label',playing?'Pause':'Play');
      $('play').title=playing?'Pause':'Play';
      wasActive=playing;
    }
    $('current-time').value=humanTime(at);
    $('total-time').value=humanTime(end);
    const ready=Number.isFinite(end)&&end>0;
    seek.disabled=!ready;
    if(ready){seek.max=end;seek.value=at;}
    monitor.hidden=!envelope;
    if(envelope) {
      const ctx=monitor.getContext('2d');
      ctx.clearRect(0,0,monitor.width,monitor.height);ctx.strokeStyle=token('text-2');ctx.beginPath();
      envelope.forEach(([a,b],i)=>{
        const x=i*monitor.width/envelope.length;ctx.moveTo(x,14-a*33);ctx.lineTo(x,14-b*33);
      });
      ctx.stroke();
      if(ready){ctx.fillStyle=token('playhead');ctx.fillRect(monitor.width*at/end,0,2,monitor.height);}
    }
    follow(context,at);
    if(deck&&(!playing||performance.now()-lastMeterAt>=55)){
      onMeters?.(playing?deck.meters():{master:0,tracks:deck.stems.map(item=>[item.id,0])});
      lastMeterAt=performance.now();
    }
  }

  function tick() {
    cancelAnimationFrame(frame);
    draw();
    if(active())frame=requestAnimationFrame(tick);
  }
  function toggle() {
    if(deck){
      if(deck.playing())deck.pause();else deck.play();
      tick();
      return true;
    }
    if(!player.getAttribute('src'))return false;
    if(player.paused)player.play().catch(error=>{if(error.name!=='AbortError')notice(error.message,true);});
    else player.pause();
    return true;
  }
  function pause(){if(deck)deck.pause();else player.pause();}
  function jump(seconds) {
    if(deck)deck.seek(seconds);
    else if(Number.isFinite(player.duration))player.currentTime=Math.max(0,Math.min(seconds,player.duration));
    tick();
  }
  for(const name of ['loadedmetadata','timeupdate','durationchange','ended','pause','play'])
    player.addEventListener(name,tick);
  player.addEventListener('error',()=>{if(!deck&&player.getAttribute('src'))notice('This audio could not be loaded. Check the recording or choose another source.',true);});
  $('play').onclick=toggle;
  $('stop').onclick=()=>{pause();jump(0);};
  $('restart').onclick=()=>{jump(0);if(!active())toggle();};
  seek.oninput=()=>jump(Number(seek.value));
  volume.oninput=()=>{
    player.volume=Number(volume.value);
    deck?.volume(player.volume);
    remember('volume',player.volume);
  };

  function label(name,source) {
    context=source;
    $('playing').textContent=name;
    $('playing').title=name;
    $('playback-kind').textContent=source.kind+(source.revision!=null?` · R${source.revision}`:source.identity?` · ${source.identity}`:'');
    for(const id of ['play','stop','restart'])$(id).disabled=false;
  }
  function release(){
    if(!deck)return;
    deck.close();
    deck=null;
    context=null;
    $('playing').textContent='Nothing queued';
    $('playback-kind').textContent='Monitor';
    for(const id of ['play','stop','restart'])$(id).disabled=true;
    tick();
  }
  function load(name,url,take,source={kind:'Audition'},compare=false) {
    // Keep the listening position when switching between renders of one source, or between renders of one
    // composition (for example two Performances): they share the arrangement's timeline.
    const compatible=compare&&source.kind===context?.kind&&context.project===source.project&&
      ((context?.source===source.source&&source.source!=null)||(source.composition!=null&&context?.composition===source.composition));
    const seekTo=compatible?time():0;
    const started=++generation;
    release();
    onMediaChange?.();
    player.pause();
    player.src=url;
    envelope=take?.profile?.waveform;
    label(name,source);
    if(seekTo)player.addEventListener('loadedmetadata',()=>{if(started===generation)jump(seekTo);},{once:true});
    toggle();
    draw();
  }
  function loadDeck(next,source){
    ++generation;
    release();
    player.pause();
    player.removeAttribute('src');
    player.load();
    envelope=null;
    deck=next;
    deck.volume(Number(volume.value));
    label(source.name,source);
    tick();
  }
  return {load,loadDeck,release,toggle,jump,refresh:tick,context:()=>context,time};
}
