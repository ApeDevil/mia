// SPDX-License-Identifier: GPL-3.0-or-later
import {timeMap} from '/musical-time.js';
import {button, escape, options} from '/ui.js';
import {pitchName, roll} from '/musical-edit.js';

const number=(name,label,value,attributes='min="0" step="any"')=>
  `<label>${label} <input type="number" name="${name}" value="${value}" ${attributes} required></label>`;
const text=(name,label,value='',attrs='')=>
  `<label>${label} <input name="${name}" value="${escape(value)}" ${attrs}></label>`;
const select=(name,label,rows,value)=>
  `<label>${label} <select name="${name}">${options(rows,value)}</select></label>`;
const form=(action,fields,label)=>
  `<form class="tools vocal-form" data-vocal-form="${action}">${fields}<button>${label}</button></form>`;
const pronounce=value=>value.trim().split(/\s+/).filter(Boolean);
const identity=()=>crypto.randomUUID();

export function vocalTrack(detail,id) {
  return detail.project.vocal_tracks?.find(track=>track.id===id);
}

export function vocalPhrase(detail,id) {
  const track=detail.project.vocal_tracks?.find(track=>track.phrases.some(phrase=>phrase.id===id));
  const authored=track?.phrases.find(phrase=>phrase.id===id);
  const projection=detail.execution_tracks?.find(item=>item.id===track?.id)?.phrases.find(phrase=>phrase.id===id);
  const lyric=detail.project.vocal_lyrics?.find(item=>item.id===authored?.lyrics);
  return {track,authored,projection,lyric};
}

function voiceOptions(voices) {
  return voices.map(voice=>[voice.id,`${voice.name} · ${voice.delivery.join('/')} · ${voice.languages.join('/')} ${voice.available?'':'· runtime unavailable'}`]);
}

function phraseFields(project,start=0) {
  return select('delivery','Delivery',[['spoken','Spoken'],['sung','Sung']],'spoken')+
    select('language','Language',[['de','German'],['en','English']],'de')+
    number('start','At beat',start)+number('duration','Window (beats)',2,'min=".001" step="any"')+
    text('text','Words','','maxlength="1000"')+
    `<fieldset class="vocal-singing" hidden disabled><legend>Initial sung note</legend>
     ${select('lyrics','Shared lyric',[['','Inline words'],...(project.vocal_lyrics||[]).map(item=>[item.id,item.text])],'')}
     ${text('syllable','First inline syllable','','maxlength="60"')}${text('ipa','Optional IPA tokens')}
     ${number('pitch','MIDI pitch',62,'min="0" max="127" step="1"')}</fieldset>`;
}

function newPhrase(values,project) {
  const phrase={delivery:values.delivery,language:values.language,start:Number(values.start),duration:Number(values.duration)};
  if(values.delivery!=='sung')return {...phrase,text:values.text};
  const lyric=project.vocal_lyrics?.find(item=>item.id===values.lyrics);
  const syllable=lyric?.syllables[0]||{id:identity(),text:values.syllable,ipa:pronounce(values.ipa||'')};
  if(!syllable.text)throw new Error('Enter the first syllable or select a shared lyric.');
  const melody={syllables:lyric?[]:[syllable],notes:[{id:identity(),syllable:syllable.id,beat:0,
    duration:Math.min(1,phrase.duration),pitch:Number(values.pitch)}]};
  return lyric?{...phrase,language:lyric.language,lyrics:lyric.id,melody}:{...phrase,text:values.text,melody};
}

export function vocalWorkbench(detail,voices,selection) {
  const p=detail.project;
  if(p.schema_version!==2||detail.protected)return '';
  const parts=p.vocal_tracks||[];
  const active=vocalTrack(detail,selection.track)||parts[0];
  return `<section class="surface vocal-authoring"><h2>Vocal authoring</h2>
    <div class="tools">${parts.flatMap(track=>track.phrases.map(phrase=>
      button(escape(track.name)+' · beat '+phrase.start,'select-vocal-phrase',phrase.id))).join('')}</div>
    ${!voices?`<p class="quiet">Choose a voice from the local Voice Library to add an independent performer.</p>
       ${button('Load voice choices','load-vocal-voices')}`: `<details open><summary>Add independent vocal track</summary>
       ${form('vocal_part_create',select('voice_profile','Voice',voiceOptions(voices),selection.voiceProfile)+
         text('name','Performer or role','','required maxlength="100"')+
         select('bus','Bus',[['classical','Classical'],['electronic','Electronic']],'classical')+
         phraseFields(p),'Create vocal track')}</details>
       <details><summary>Voice capabilities and permissions</summary>
       ${voices.map(voice=>`<p><strong>${escape(voice.name)}</strong> · ${voice.available?'Available':'Runtime unavailable'}
         <br>${escape(voice.rights.commercial_use)} ${escape(voice.attribution||'')}</p>`).join('')}</details>`}
    ${active?`<details><summary>Add a phrase to an existing track</summary>
       ${form('vocal_phrase_add',select('track_id','Track',parts.map(track=>[track.id,track.name]),active.id)+phraseFields(p,
         Math.min(p.beats,active.phrases.reduce((end,phrase)=>Math.max(end,phrase.start+phrase.duration),0))),'Add phrase')}</details>`:''}
    ${parts.length>1?`<details><summary>Coordinate an ensemble</summary>
      ${form('vocal_ensemble_add',text('name','Ensemble name','','required maxlength="100"')+
        select('bus','Ensemble bus',[['classical','Classical'],['electronic','Electronic']],'classical')+
        parts.map((track,index)=>`<label class="linked-clip"><input type="checkbox" name="part_${index}">${escape(track.name)}</label>
          ${select('role_'+index,'Range for '+track.name,[['','Unspecified'],...['soprano','alto','tenor','bass'].map(role=>[role,role])],'')}`).join(''),
        'Create ensemble')}</details>`:''}
    <details><summary>Shared lyrics</summary><p class="quiet">Editing a shared lyric affects every phrase that uses it. Enter one syllable per line.</p>
       ${form('vocal_lyrics_add',select('language','Language',[['de','German'],['en','English']],'de')+
         text('text','Canonical words','','required maxlength="1000"')+
         '<label>Syllables <textarea name="syllables" required></textarea></label>','Create shared lyric')}
       ${(p.vocal_lyrics||[]).map(lyric=>`<details><summary>${escape(lyric.text)} · ${escape(lyric.language)}</summary>
        ${form('vocal_lyrics_edit',`<input type="hidden" name="lyric_id" value="${lyric.id}">`+
          text('text','Canonical words',lyric.text,'required maxlength="1000"')+
          lyric.syllables.map((item,index)=>text('syllable_'+index,'Syllable '+(index+1),item.text,'required maxlength="60"')).join(''),
          'Update shared lyric')}</details>`).join('')}</details></section>`;
}

export function vocalPhraseMarkup(detail,selection,voices,session) {
  const {track,authored,projection,lyric}=vocalPhrase(detail,selection.phrase);
  if(!authored||!projection)return '<p class="empty">Select a vocal phrase.</p>';
  const voice=detail.project.voices.find(item=>item.id===track.voice);
  const syllables=lyric?.syllables||authored.melody?.syllables||[];
  const resolved=new Map(projection.melody?.syllables.map(item=>[item.id,item])||[]);
  const note=authored.melody?.notes.find(item=>item.id===selection.vocalNote);
  const rows=authored.melody?.notes.map(item=>({...item,key:item.pitch,kind:'note',label:resolved.get(item.syllable)?.text}));
  const editable=detail.project.schema_version===2&&!detail.protected;
  const auditionArgs=JSON.stringify({id:authored.id});
  const noteFields=selected=>number('beat','Onset',selected?.beat??0)+number('duration','Duration',selected?.duration??.5,'min=".001" step="any"')+
    number('pitch','MIDI pitch',selected?.pitch??62,'min="0" max="127" step="1"')+
    select('syllable','Syllable',syllables.map(item=>[item.id,item.text]),selected?.syllable||syllables[0]?.id);
  return `<section class="surface vocal-editor"><div class="section-heading"><h3>${escape(track.name)}</h3>
    <span class="badge vocal-badge">${escape(authored.delivery)} · ${escape(authored.language)}</span></div>
    <p class="lyric">${escape(projection.text)}</p><p class="quiet">Voice ${escape(voice.name)} · ${lyric?'Shared lyric':'Inline words'} · ${(timeMap(detail.project).seconds(authored.start+authored.duration)-timeMap(detail.project).seconds(authored.start)).toFixed(2)} s window</p>
    ${rows?.length?roll(rows,authored.duration,{selected:note?.id,vocal:true,editable,zoom:selection.rollZoom,step:(selection.snap==='bar'?4:Number(selection.snap))||1}):''}
    <div class="tools">${button('Audition phrase','audition-phrase',auditionArgs)}
    ${editable?button('Render and retain new take','audition-phrase',JSON.stringify({id:authored.id,newTake:true})):''}
    ${authored.retained_take?`<small>Selected take ${escape(authored.retained_take.slice(0,12))}</small>
      ${button('Take details','take-details',JSON.stringify({phrase:authored.id,take:authored.retained_take}))}`:''}</div>
    ${authored.retained_take?`<div data-take-info="${escape(authored.retained_take)}"></div>`:''}
    ${session?.id===authored.id?`<p class="${session.fits?'quiet':'error'}">Rendered ${session.seconds.toFixed(2)} s / ${session.window_seconds.toFixed(2)} s window.${session.fits?'':' Lengthen the window or adjust the phrase before rendering the arrangement.'}${session.retained?' Preserved in project History.':''}</p>`:''}
    ${editable?`<details open><summary>Phrase settings</summary>${form('vocal_phrase_edit',number('start','At beat',authored.start)+
      number('duration','Window (beats)',authored.duration,'min=".001" step="any"')+
      (!rows?number('words_per_minute','Words per minute',authored.words_per_minute,'min="80" max="300" step="1"'):'')+
      (lyric?'':text('text','Words',authored.text,'required maxlength="1000"')),'Save phrase')}
      ${voices?form('vocal_voice_assign',select('voice_profile','Voice for this track',voiceOptions(voices),voice.renderer+'-'+voice.profile),'Assign voice'):
        button('Load voice choices','load-vocal-voices')}
      ${form('vocal_phrase_duplicate',number('start','Copy at beat',authored.start+authored.duration),'Duplicate phrase')}
      ${track.phrases.length>1?button('Remove phrase','vocal-remove'):'<small>The track owns this last phrase.</small>'}</details>`:''}
    ${rows&&editable?`<details open><summary>Notes and syllables</summary>
      ${note?form('vocal_note_edit',noteFields(note),'Update selected note')+
        form('vocal_note_remove',!lyric?'<label><input type="checkbox" name="drop_syllable"> Also remove this unused inline syllable</label>':'','Remove selected note'):''}
      ${form('vocal_note_add',noteFields(null)+(lyric?'':text('new_syllable','Or new inline syllable','','maxlength="60"')),'Add note')}
      ${form('pronunciation',select('syllable','Pronunciation of',syllables.map(item=>[item.id,item.text]),note?.syllable||syllables[0]?.id)+
        text('ipa','IPA tokens separated by spaces',resolved.get(note?.syllable)?.ipa.join(' ')||''),'Save pronunciation')}</details>`:''}
    ${rows?`<details><summary>Alignment and authored IPA</summary><table><thead><tr><th>Syllable</th><th>Note</th><th>Beat</th><th>Length</th><th>IPA</th></tr></thead>
      <tbody>${rows.map(item=>`<tr><td>${escape(item.label)}</td><td>${pitchName(item.key)}</td><td>${item.beat}</td><td>${item.duration}</td><td>${escape(resolved.get(item.syllable)?.ipa.join(' ')||'Default')}</td></tr>`).join('')}</tbody></table></details>`:''}</section>`;
}

export function vocalPayload(element,detail,selection) {
  const action=element.dataset.vocalForm, values=Object.fromEntries(new FormData(element));
  const {track,authored,lyric}=vocalPhrase(detail,selection.phrase);
  const ids={track_id:track?.id,phrase_id:authored?.id};
  const numeric=key=>Number(values[key]);
  const note=()=>({beat:numeric('beat'),duration:numeric('duration'),pitch:numeric('pitch'),syllable:values.syllable});
  if(action==='vocal_part_create')return [action,{name:values.name,voice_profile:values.voice_profile,bus:values.bus,phrase:newPhrase(values,detail.project)}];
  if(action==='vocal_phrase_add')return [action,{track_id:values.track_id,phrase:newPhrase(values,detail.project)}];
  if(action==='vocal_phrase_edit')return [action,{...ids,changes:{start:numeric('start'),duration:numeric('duration'),
    ...(values.text!==undefined?{text:values.text}:{}),...(values.words_per_minute?{words_per_minute:numeric('words_per_minute')}:{})}}];
  if(action==='vocal_voice_assign')return [action,{track_id:track.id,voice_profile:values.voice_profile}];
  if(action==='vocal_phrase_duplicate')return [action,{...ids,start:numeric('start')}];
  if(action==='vocal_note_add')return [action,{...ids,note:note(),...(values.new_syllable?{new_syllable:{text:values.new_syllable}}:{})}];
  if(action==='vocal_note_edit')return [action,{...ids,note_id:selection.vocalNote,changes:note()}];
  if(action==='vocal_note_remove')return [action,{...ids,note_id:selection.vocalNote,drop_syllable:values.drop_syllable==='on'}];
  if(action==='vocal_ensemble_add')return [action,{name:values.name,bus:values.bus,
    parts:detail.project.vocal_tracks.flatMap((track,i)=>values['part_'+i]?[{track:track.id,...(values['role_'+i]?{role:values['role_'+i]}:{})}]:[])}];
  if(action==='vocal_lyrics_add')return [action,{text:values.text,language:values.language,
    syllables:values.syllables.split('\n').map(line=>line.trim()).filter(Boolean).map(line=>({id:identity(),text:line}))}];
  if(action==='vocal_lyrics_edit'){
    const selected=detail.project.vocal_lyrics.find(item=>item.id===values.lyric_id);
    return [action,{id:selected.id,changes:{text:values.text,syllables:selected.syllables.map((item,i)=>({...item,text:values['syllable_'+i]}))}}];
  }
  if(action==='pronunciation'){
    const ipa=pronounce(values.ipa);
    const changes=lyric?{pronunciation:{...authored.pronunciation,[values.syllable]:ipa}}:
      {melody:{...authored.melody,syllables:authored.melody.syllables.map(item=>item.id===values.syllable?{...item,ipa}:item)}};
    return ['vocal_phrase_edit',{...ids,changes}];
  }
  throw new Error('Unsupported vocal editor action.');
}
