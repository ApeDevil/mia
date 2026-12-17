// SPDX-License-Identifier: GPL-3.0-or-later
import {$, icon, preference, remember, token} from '/ui.js';
import {createScrubber} from '/scrub.js';
import {decodeShared, pageContext} from '/page-audio.js';

// The decoded PCM budget of the stem monitor (tools/stem_monitor.py) also bounds the master's scrub buffer.
export const PCM_BUDGET = 256 * 1024 * 1024;

export function createTransport(notice, follow, onMeters, onMediaChange) {
  const player=$('player'), seek=$('seek'), monitor=$('monitor'), volume=$('volume');
  let context=null, envelope=null, deck=null, frame=0, generation=0, wasActive, lastMeterAt=0;
  // Scrubbing (0.15): one gesture at a time over the audible source; `decoded` holds the master's scrub PCM.
  let scrub=null, decoded=null, cued=null;
  const scrubLog=[];
  player.volume=volume.value=preference('volume',.18);
  $('volume-icon').innerHTML=icon('volume');
  $('transport-controls').innerHTML=[['restart','Restart'],['play','Play'],['stop','Stop']]
    .map(([id,label])=>`<button type="button" id="${id}" title="${label}" aria-label="${label}" disabled>${icon(id)}</button>`).join('');
  const time=()=>scrub?scrub.target:deck?deck.time():player.currentTime;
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
    if(active()||scrub)frame=requestAnimationFrame(tick);
  }
  function toggle() {
    if(deck){
      if(deck.playing())deck.pause();else deck.play();
      tick();
      return true;
    }
    if(!player.getAttribute('src')){
      if(!cued)return false;
      cued.start();
      return true;
    }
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
  $('play').dataset.shortcut='transport.play';
  $('stop').onclick=()=>{pause();jump(0);};
  $('restart').onclick=()=>{jump(0);if(!active())toggle();};
  // Dragging the transport's seek bar scrubs too (any loaded source, aligned to the arrangement or not); keyboard
  // and plain clicks keep seeking. Release seeks once and resumes if the drag interrupted playback.
  seek.oninput=()=>scrub?scrubTo(Number(seek.value)):jump(Number(seek.value));
  seek.addEventListener('pointerdown',event=>{if(event.button===0)beginScrub();});
  for(const name of ['pointerup','pointercancel','change'])seek.addEventListener(name,()=>{if(scrub)endScrub(true);});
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
    $('play').closest('.transport')?.removeAttribute('data-cued');
  }
  function release(){
    cancelScrub();
    if(!deck)return;
    deck.close();
    deck=null;
    context=null;
    showCue();
    tick();
  }
  function showCue(){
    if(deck||player.getAttribute('src'))return;
    $('playing').textContent=cued?cued.name:'Nothing queued';
    $('playing').title=cued?cued.name:'';
    $('playback-kind').textContent=cued?`${cued.kind} · R${cued.revision}`:'Monitor';
    $('play').disabled=!cued;
    for(const id of ['stop','restart'])$(id).disabled=true;
    $('play').closest('.transport')?.toggleAttribute('data-cued',Boolean(cued));
  }
  function offer(entry,start){
    cued=entry?{...entry,start}:null;
    showCue();
  }
  function load(name,url,take,source={kind:'Audition'},compare=false,{autoplay=true,at=null,loop=false}={}) {
    // Keep the listening position when switching between renders of one source, or between renders of one
    // composition (for example two Performances): they share the arrangement's timeline.
    const compatible=compare&&source.kind===context?.kind&&context.project===source.project&&
      ((context?.source===source.source&&source.source!=null)||(source.composition!=null&&context?.composition===source.composition));
    const seekTo=at??(compatible?time():0);
    const started=++generation;
    release();
    dropDecoded();
    onMediaChange?.();
    player.pause();
    // Only the Audio Editor's loop audition repeats; every other source plays once.
    player.loop=Boolean(loop);
    player.src=url;
    envelope=take?.profile?.waveform;
    label(name,source);
    if(seekTo)player.addEventListener('loadedmetadata',()=>{if(started===generation)jump(seekTo);},{once:true});
    if(autoplay)toggle();
    draw();
  }
  function loadDeck(next,source){
    ++generation;
    release();
    dropDecoded();
    player.pause();
    player.loop=false;
    player.removeAttribute('src');
    player.load();
    envelope=null;
    deck=next;
    deck.volume(Number(volume.value));
    label(source.name,source);
    tick();
  }

  // ---- Scrubbing. The media element and the stem deck stay the playback clocks; a scrub gesture pauses them,
  // plays grains of the same decoded audio, and on release seeks them once to the chosen position.
  function dropDecoded(){
    if(!decoded)return;
    decoded.abort?.abort();
    decoded.output.disconnect();
    decoded.held?.release();
    decoded=null;
  }
  async function masterVoices(){
    const url=player.currentSrc||player.src;
    if(decoded?.url===url)return decoded.ready;
    dropDecoded();
    const duration=player.duration;
    // Estimated before fetching: stereo float PCM at the playback device rate.
    const estimate=(Number.isFinite(duration)?duration:0)*48000*2*4;
    if(estimate>PCM_BUDGET)throw new Error('This audio is too long to scrub within the decoded audio budget. Click the ruler to seek instead.');
    // The page's one clock and one decoded copy (#88): a render the overdub or A/B already decoded is shared.
    const abort=new AbortController(), audio=pageContext(), output=audio.createGain();
    output.gain.value=player.volume;
    output.connect(audio.destination);
    const entry=decoded={url,context:audio,output,abort,bytes:0,held:null};
    entry.ready=(async()=>{
      const response=await fetch(url,{signal:abort.signal});
      if(!response.ok)throw new Error('The audio for scrubbing is unavailable.');
      const size=Number(response.headers.get('Content-Length')||0);
      if(size>PCM_BUDGET)throw new Error('This audio is too large to scrub. Click the ruler to seek instead.');
      const held=await decodeShared(await response.arrayBuffer(),{signal:abort.signal,label:'This audio'});
      if(decoded!==entry){held.release();throw new DOMException('Superseded','AbortError');}
      entry.held=held;
      const buffer=held.buffer;
      entry.bytes=held.bytes;
      if(entry.bytes>PCM_BUDGET)throw new Error('This audio is too long to scrub within the decoded audio budget.');
      return {context:audio,voices:[{buffer,destination:output}],duration:buffer.duration};
    })();
    entry.ready.catch(()=>{if(decoded===entry)dropDecoded();});
    return entry.ready;
  }
  // Begin a scrub gesture at the current position. Returns false when nothing is loaded.
  function beginScrub({audible=true}={}){
    if(!context||!(Number.isFinite(length())&&length()>0))return false;
    cancelScrub();
    const resume=active(), origin=time();
    pause();
    const gesture=scrub={origin,target:origin,resume,engine:null,state:audible?'preparing':'silent',error:null,generation};
    if(audible){
      const voices=deck?Promise.resolve(deck.scrubVoices()):masterVoices();
      voices.then(found=>{
        if(scrub!==gesture||gesture.generation!==generation)return;
        gesture.engine=createScrubber(found.context,found.voices,{start:gesture.origin,duration:found.duration??length(),log:scrubLog});
        gesture.engine.to(gesture.target);
        gesture.state='scrubbing';
      }).catch(error=>{if(scrub===gesture){gesture.state='unavailable';gesture.error=error.message;notice(error.message,true);}});
    }
    tick();
    return true;
  }
  function scrubTo(seconds){
    if(!scrub)return;
    scrub.target=Math.max(0,Math.min(Number(seconds)||0,length()));
    scrub.engine?.to(scrub.target);
    draw();
  }
  // Release stops the sound and moves the transport to the chosen position; playback resumes there if the
  // gesture interrupted it. Cancel returns to where the gesture began.
  function endScrub(commit=true){
    const gesture=scrub;
    if(!gesture)return;
    scrub=null;
    gesture.engine?.stop();
    if(gesture.generation!==generation)return;
    jump(commit?gesture.target:gesture.origin);
    if(gesture.resume&&!active())toggle();
    tick();
  }
  function cancelScrub(){endScrub(false);}
  const scrubState=()=>scrub?{state:scrub.state,target:scrub.target,origin:scrub.origin,error:scrub.error,
    live:scrub.engine?.live()??0,stats:scrub.engine?{...scrub.engine.stats}:null}:null;
  const volumeChange=volume.oninput;
  volume.oninput=()=>{volumeChange();if(decoded)decoded.output.gain.value=player.volume;};
  // The loaded deck now plays another revision of the same source: its name and identity follow without reloading.
  function retag(source){
    if(!deck||!context||context.kind!==source.kind)return false;
    label(source.name,source);
    return true;
  }
  const holds=candidate=>Boolean(deck)&&deck===candidate;
  return {load,loadDeck,retag,holds,release,toggle,offer,jump,stop:()=>{pause();jump(0);},refresh:tick,context:()=>context,time,length,active,
    beginScrub,scrubTo,endScrub,cancelScrub,scrubbing:()=>Boolean(scrub),scrubState,scrubLog,
    decodedBytes:()=>(decoded?.bytes||0),deckProbe:()=>deck?.probe?.()??null};
}
