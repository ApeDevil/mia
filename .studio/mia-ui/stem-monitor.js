// SPDX-License-Identifier: GPL-3.0-or-later
import {button, escape, icon} from '/ui.js';
import {decodeShared, pageContext} from '/page-audio.js';

const MAX_TRIM = 2;
const rampSeconds = .008;

function peak(buffer) {
  let maximum=0;
  for(let channel=0;channel<buffer.numberOfChannels;channel++){
    for(const sample of buffer.getChannelData(channel)){
      if(!Number.isFinite(sample))throw new Error('A stem has invalid decoded samples.');
      maximum=Math.max(maximum,Math.abs(sample));
    }
  }
  return maximum;
}

export const balanceGains = balance => [Math.min(1,1-balance), Math.min(1,1+balance)];

// The renderer's linear stereo balance (tools/production.py): left and right are scaled, never mixed, unlike
// Web Audio's StereoPannerNode, which cross-feeds one side into the other.
function createBalance(context) {
  const input=context.createChannelSplitter(2), output=context.createChannelMerger(2);
  const left=context.createGain(), right=context.createGain();
  input.connect(left,0).connect(output,0,0);
  input.connect(right,1).connect(output,0,1);
  return {input, output,
    set(balance,time){const [l,r]=balanceGains(balance);left.gain.setTargetAtTime(l,time,rampSeconds);right.gain.setTargetAtTime(r,time,rampSeconds);},
    disconnect(){input.disconnect();left.disconnect();right.disconnect();output.disconnect();}};
}

export function createStemGraph(context, buffers, destination=context.destination) {
  const maxSum=buffers.reduce((sum,item)=>sum+item.peak,0);
  // Temporary balance uses the renderer's linear balance law (no cross-feed), so no channel exceeds its trim.
  const headroom=Math.min(1,.8/Math.max(.0001,maxSum*MAX_TRIM));
  const sum=context.createGain(), master=context.createGain(), masterMeter=context.createAnalyser();
  sum.gain.value=headroom;
  master.gain.value=.18;
  sum.connect(master).connect(masterMeter).connect(destination);
  const readings=new Float32Array(masterMeter.fftSize);
  const channels=new Map();
  for(const item of buffers){
    const pan=createBalance(context), gain=context.createGain(), meter=context.createAnalyser();
    pan.output.connect(gain).connect(meter).connect(sum);
    channels.set(item.id,{buffer:item.buffer,pan,gain,meter,db:0,balance:0,mute:false,solo:false});
  }
  let sources=[];
  function stop(){
    for(const source of sources){source.stop();source.disconnect();}
    sources=[];
  }
  function start(when, offset, loop=null, ended=()=>{}){
    stop();
    for(const channel of channels.values()){
      const source=context.createBufferSource();
      source.buffer=channel.buffer;
      if(loop){source.loop=true;source.loopStart=loop.start;source.loopEnd=loop.end;}
      source.connect(channel.pan.input);
      sources.push(source);
      source.start(when,offset);
    }
    const last=sources.at(-1);
    last?.addEventListener('ended',()=>{if(sources.at(-1)===last)ended();},{once:true});
  }
  function controls(id, changes){
    const channel=channels.get(id);
    if(!channel)return;
    Object.assign(channel,changes);
    const solo=[...channels.values()].some(entry=>entry.solo);
    for(const entry of channels.values()){
      const time=context.currentTime;
      entry.audible=!entry.mute&&(!solo||entry.solo);
      entry.gain.gain.setTargetAtTime(entry.audible?Math.min(MAX_TRIM,10**(entry.db/20)):0,time,rampSeconds);
      entry.pan.set(entry.balance,time);
    }
  }
  function level(meter){
    meter.getFloatTimeDomainData(readings);
    let largest=0;
    for(const sample of readings)largest=Math.max(largest,Math.abs(sample));
    return largest;
  }
  function close(){
    stop();
    for(const entry of channels.values()){entry.pan.disconnect();entry.gain.disconnect();entry.meter.disconnect();}
    channels.clear();
    sum.disconnect();master.disconnect();masterMeter.disconnect();
  }
  return {start,stop,close,controls,headroom,channels,
    volume:value=>master.gain.setTargetAtTime(value,context.currentTime,rampSeconds),
    meters:()=>({master:level(masterMeter),tracks:[...channels].map(([id,entry])=>[id,level(entry.meter)])})};
}

export async function loadStemSet(manifest, selected, signal) {
  const stems=manifest.stems.filter(stem=>selected.includes(stem.id));
  const bytes=stems.reduce((sum,stem)=>sum+stem.decoded_bytes,0);
  if(!stems.length)throw new Error('Select at least one stem to monitor.');
  if(bytes>manifest.pcm_budget)
    throw new Error(`The selected stems need ${size(bytes)} of decoded audio. The limit is ${size(manifest.pcm_budget)}. Uncheck stems or play the master from Review.`);
  signal.throwIfAborted();
  // The page's one clock (#88). Stems decode at the render's own rate (no decode-time resampling), once per page: the
  // same verified PCM serves the monitor, scrubbing and play-along. Each held decode is released with the deck.
  const context=pageContext(), held=[];
  const releaseAll=()=>{for(const item of held.splice(0))item.release();};
  try {
    await context.resume();
    signal.throwIfAborted();
    const tracks=[];
    for(const stem of stems){
      signal.throwIfAborted();
      const response=await fetch('/audio?'+new URLSearchParams(stem.audio),{signal});
      if(!response.ok)throw new Error(`${stem.name} is unavailable. Try a different render.`);
      const wav=await response.arrayBuffer();
      let decoded;
      try{decoded=await decodeShared(wav,{sha256:stem.sha256,label:stem.name,signal});}
      catch(error){throw error.code==='checksum'?new Error(`${stem.name} differs from its manifest. Choose a verified render.`):error;}
      held.push(decoded);
      const buffer=decoded.buffer;
      signal.throwIfAborted();
      if(buffer.sampleRate!==manifest.sample_rate||buffer.length!==manifest.frames||buffer.numberOfChannels!==manifest.channels)
        throw new Error(`${stem.name} decoded with an incompatible sample origin or format.`);
      tracks.push({id:stem.id,buffer,peak:peak(buffer)});
    }
    const graph=createStemGraph(context,tracks);
    let position=0, started=null, loop=null, closed=false;
    const duration=manifest.duration;
    function time(){
      if(started===null)return position;
      const elapsed=position+Math.max(0,context.currentTime-started);
      return loop&&elapsed>=loop.end?loop.start+(elapsed-loop.start)%(loop.end-loop.start):Math.min(duration,elapsed);
    }
    function play(){
      if(closed||started!==null)return;
      if(position>=duration)position=loop?.start??0;
      if(loop&&(position<loop.start||position>=loop.end))position=loop.start;
      if(context.state!=='running')context.resume().catch(()=>{});
      started=context.currentTime+.035;
      graph.start(started,position,loop,()=>{position=duration;started=null;graph.stop();});
    }
    function pause(){
      position=time();
      started=null;
      graph.stop();
    }
    function seek(value){
      const playing=started!==null;
      pause();
      position=Math.min(duration,Math.max(0,value));
      if(playing)play();
    }
    function setLoop(range){
      if(range&&(!Number.isFinite(range.start)||!Number.isFinite(range.end)||
         range.start<0||range.end>duration||range.end-range.start<.1))
        throw new Error('Choose a loop of at least 0.1 seconds within the render.');
      const playing=started!==null;
      pause();
      loop=range;
      if(playing)play();
    }
    function close(){
      if(closed)return;
      pause();
      closed=true;
      graph.close();
      releaseAll();
    }
    // `tracks`: the verified, decoded stems with their peaks; synchronized overdubbing (#66) plays them on the
    // Keyboard's clock through its own stem graph, with this deck's Mute, Solo and levels.
    return {duration,bytes,headroom:graph.headroom,stems,tracks,play,pause,seek,time,setLoop,close,
      controls:graph.controls,volume:graph.volume,meters:graph.meters,
      // Scrubbing plays grains of the same verified stems through their temporary monitor strips (0.15).
      scrubVoices:()=>({context,duration,voices:[...graph.channels.values()].map(entry=>({buffer:entry.buffer,destination:entry.pan.input}))}),
      audible:id=>graph.channels.get(id)?.audible??true,playing:()=>started!==null};
  }catch(error){
    releaseAll();
    throw error;
  }
}

const size=bytes=>(bytes/1048576).toFixed(1)+' MiB';
export function monitorMarkup(state, detail, production) {
  const complete = production.renders.filter(render=>render.audio.some(file=>file.group==='Stems'&&!file.name.startsWith('bus-')));
  if(!complete.length)return '<p class="empty">Render the project with track stems to use synchronized monitoring.</p>';
  // Offer the inspected set, else the header's current render, else any current one: never an outdated default.
  const run=render=>render.run??null;
  const header=complete.findIndex(render=>detail.current_candidate&&run(render)===(detail.current_candidate.run??null));
  const chosen=state.manifest?complete.findIndex(render=>run(render)===(state.manifest.run??null))
    :header>=0?header:complete.findIndex(render=>render.current);
  const renders=complete.map((render,i)=>`<option value="${escape(render.run||'base')}" ${i===chosen?'selected':''}>${escape(render.run||'Project render')} · r${render.revision??'?'}${render.current?' · current':''}</option>`).join('');
  const info=state.manifest, active=state.deck;
  const authored=[...detail.project.tracks,...(detail.project.vocal_tracks||[]),...(detail.project.audio_tracks||[])];
  return `<section class="surface stem-monitor"><div class="section-heading"><h2>Stem monitor</h2><span class="badge">Temporary listening</span></div>
    <p class="quiet">Post-track stems with monitor trim and stereo balance. The master has its own audio and processing.</p>
    <form class="tools" id="monitor-prepare"><label>Render <select name="run">${renders}</select></label><button>Inspect stem set</button></form>
    ${info?`<p class="quiet">${info.source===detail.revision?'Current render':'Earlier render · playhead follows only an exact score match'} · r${info.revision} · ${info.sample_rate} Hz · decoded PCM budget ${size(info.pcm_budget)}</p>
      <form class="tools" id="monitor-load">${info.stems.map(item=>`<label class="stem-choice"><input type="checkbox" name="stem" value="${escape(item.id)}" ${state.selected.includes(item.id)?'checked':''}>${escape(item.name)} · ${size(item.decoded_bytes)}</label>`).join('')}
        <button class="primary">Load selected stems</button></form>`:''}
    ${active?`<div class="tools">${button('Release stems','monitor-release')}<small>${size(active.bytes)} decoded · ${active.stems.length} stems</small>
      <label>Master level <meter data-master-meter min="0" max="1" value="0" aria-label="Master monitor peak"></meter></label></div>
      <form class="tools" id="monitor-loop"><label>Loop start (s) <input name="start" type="number" step=".01" min="0" value="${state.loop?.start??0}" required></label>
        <label>Loop end (s) <input name="end" type="number" step=".01" min="0" value="${state.loop?.end??active.duration.toFixed(2)}" required></label>
        <button>${state.loop?'Update loop':'Set loop'}</button>${state.loop?button('Clear loop','monitor-unloop'):''}</form>
      <div class="channels">${active.stems.map(item=>{
        const values=state.settings[item.id]||{};
        const track=authored.find(track=>track.id===item.id);
        return `<article class="channel"><small>${icon(item.kind==='vocal'?'voice':'instrument')} ${escape(item.bus||'Track stem')}</small>
          <h3>${escape(item.name)}</h3><span data-audible="${escape(item.id)}" class="badge">${active.audible(item.id)?'Audible':'Muted'}</span>
          <meter data-stem-meter="${escape(item.id)}" min="0" max="1" value="0" aria-label="${escape(item.name)} monitor peak"></meter>
          <div class="tools"><label><input type="checkbox" data-stem="${escape(item.id)}" data-monitor="mute" ${values.mute?'checked':''}> Mute</label>
          <label><input type="checkbox" data-stem="${escape(item.id)}" data-monitor="solo" ${values.solo?'checked':''}> Solo</label></div>
          <label class="stem-knob">Monitor gain (dB) <input type="range" min="-24" max="6" step=".5" value="${values.db||0}" data-stem="${escape(item.id)}" data-monitor="db"><output>${values.db||0}</output></label>
          <label class="stem-knob">Monitor balance <input type="range" min="-1" max="1" step=".05" value="${values.balance||0}" data-stem="${escape(item.id)}" data-monitor="balance"><output>${values.balance||0}</output></label>
          ${info.source===detail.revision&&track&&detail.project.schema_version===2&&!detail.protected?button('Apply gain delta to production','monitor-apply',item.id):''}</article>`;
      }).join('')}</div>`:''}</section>`;
}
