// SPDX-License-Identifier: GPL-3.0-or-later
import {$, icon, preference, remember} from '/ui.js';

export function createTransport(notice, follow) {
  const player=$('player'), seek=$('seek'), monitor=$('monitor'), volume=$('volume');
  let context=null, envelope=null, frame=0, generation=0, wasActive;
  player.volume=volume.value=preference('volume',.18);
  $('volume-icon').innerHTML=icon('volume');
  $('transport-controls').innerHTML=[['restart','Restart'],['play','Play'],['stop','Stop']]
    .map(([id,label])=>`<button type="button" id="${id}" title="${label}" aria-label="${label}" disabled>${icon(id)}</button>`).join('');
  const time=seconds=>Number.isFinite(seconds)?`${Math.floor(seconds/60)}:${String(Math.floor(seconds%60)).padStart(2,'0')}`:'0:00';
  function draw() {
    const active=!player.paused;
    if(active!==wasActive) {
      $('play').innerHTML=icon(active?'pause':'play');
      $('play').setAttribute('aria-label',active?'Pause':'Play');
      $('play').title=active?'Pause':'Play';
      wasActive=active;
    }
    $('current-time').value=time(player.currentTime);
    $('total-time').value=time(player.duration);
    const ready=Number.isFinite(player.duration) && player.duration>0;
    seek.disabled=!ready;
    if(ready){seek.max=player.duration;seek.value=player.currentTime;}
    monitor.hidden=!envelope;
    if(envelope) {
      const ctx=monitor.getContext('2d');
      ctx.clearRect(0,0,monitor.width,monitor.height);ctx.strokeStyle='#92cfaa';ctx.beginPath();
      envelope.forEach(([a,b],i)=>{
        const x=i*monitor.width/envelope.length;ctx.moveTo(x,14-a*33);ctx.lineTo(x,14-b*33);
      });
      ctx.stroke();
      if(ready){ctx.fillStyle='#f0ca85';ctx.fillRect(monitor.width*player.currentTime/player.duration,0,2,monitor.height);}
    }
    follow(context,player.currentTime);
  }
  function tick() {
    draw();
    if(!player.paused) frame=requestAnimationFrame(tick);
  }
  function toggle() {
    if(!player.getAttribute('src'))return false;
    if(player.paused)player.play().catch(e=>{if(e.name!=='AbortError')notice(e.message,true);});
    else player.pause();
    return true;
  }
  function jump(seconds) {
    if(Number.isFinite(player.duration)) player.currentTime=Math.max(0,Math.min(seconds,player.duration));
    draw();
  }
  for(const name of ['loadedmetadata','timeupdate','durationchange','ended','pause','play'])
    player.addEventListener(name,()=>{
      cancelAnimationFrame(frame);
      tick();
    });
  player.addEventListener('error',()=>notice('This audio could not be loaded. Check the recording or choose another source.',true));
  $('play').onclick=toggle;
  $('stop').onclick=()=>{player.pause();jump(0);};
  $('restart').onclick=()=>{jump(0);if(player.paused)toggle();};
  seek.oninput=()=>jump(Number(seek.value));
  volume.oninput=()=>{player.volume=Number(volume.value);remember('volume',player.volume);};
  function load(name,url,take,source={kind:'Audition'},compare=false) {
    const compatible=compare&&source.kind===context?.kind&&context.project===source.project&&
      context?.source===source.source&&source.source!=null;
    const seekTo=compatible?player.currentTime:0;
    const started=++generation;
    player.pause(); player.src=url; envelope=take?.profile?.waveform; context=source;
    $('playing').textContent=name; $('playing').title=name;
    $('playback-kind').textContent=source.kind+(source.revision!=null?` · R${source.revision}`:source.identity?` · ${source.identity}`:'');
    for(const id of ['play','stop','restart']) $(id).disabled=false;
    if(seekTo)player.addEventListener('loadedmetadata',()=>{if(started===generation)jump(seekTo);},{once:true});
    toggle();draw();
  }
  return {load,toggle,jump,refresh:draw, context:()=>context, time:()=>player.currentTime};
}
