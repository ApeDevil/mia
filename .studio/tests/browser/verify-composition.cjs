// SPDX-License-Identifier: GPL-3.0-or-later
// Run against a disposable source workspace containing the untouched MIA-FIXTURE v1 score.
const fs=require('node:fs');
const path=require('node:path');
const appURL=process.env.MIA_UI_URL||'http://127.0.0.1:8790/';
const devtools=process.env.MIA_CDP_URL||'http://127.0.0.1:9290/json';
const screenshots=process.env.MIA_SCREENSHOTS;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){
 const tabs=await (await fetch(devtools)).json();
 const ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise(r=>ws.onopen=r);
 const pending=new Map();let index=0;
 ws.onmessage=e=>{const x=JSON.parse(e.data);pending.get(x.id)?.(x);pending.delete(x.id)};
 function call(method,params={}){return new Promise(r=>{const id=++index;pending.set(id,r);ws.send(JSON.stringify({id,method,params}));});}
 async function js(expression){
   const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});
   if(r.error||r.result.exceptionDetails)throw Error(JSON.stringify(r.error||r.result.exceptionDetails));
   return r.result.result.value;
 }
 async function wait(expression){for(let i=0;i<200;i++){const ok=await js(expression);if(ok)return;await pause(120);}
   throw Error(expression+' '+await js("document.querySelector('#notice')?.textContent"));}
 const selector=s=>"document.querySelector("+JSON.stringify(s)+")";
 const click=s=>js(selector(s)+".click()");
 const edit=(form,key,value)=>js(selector('[data-compose-form='+form+'] [name='+key+']')+'.value='+JSON.stringify(String(value)));
 const submit=form=>js(selector('[data-compose-form='+form+']')+'.requestSubmit()');
 const is=s=>"Boolean("+selector(s)+")";
 async function shot(name){
   if(!screenshots)return;
   fs.mkdirSync(screenshots,{recursive:true});
   const r=await call('Page.captureScreenshot',{format:'png'});
   fs.writeFileSync(path.join(screenshots,name+'.png'),Buffer.from(r.result.data,'base64'));
 }
 try{
   await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
   await call('Page.navigate',{url:appURL});
   await wait("document.getElementById('app-version')?.textContent==='0.2.0-alpha'");
   await click('#nav [data-value=Studio]');
   await wait(is('[data-command=migration_preview]'));
   await click('[data-command=migration_preview]');
   await wait(is('[data-command=migration_apply]'));
   await click('[data-command=migration_apply]');
   await wait(is('[data-compose-form=pattern_create]'));
   await edit('pattern_create','name','Browser verification');
   await submit('pattern_create');
   await wait(is('[data-compose-form=event_add]'));
   await edit('event_add','key',45);
   await submit('event_add');
   await wait("document.querySelectorAll('.composition-events tbody tr').length===1");
   await click('[data-command=event]');
   await wait(is('[data-compose-form=event_edit]'));
   await edit('event_edit','velocity',98);
   await submit('event_edit');
   await wait("document.querySelector('.composition-events tbody tr').textContent.includes('98')");
   await submit('clip_place');
   await wait("document.querySelectorAll('.composition-clip').length===3");
   await edit('clip_duplicate','start',4);
   await submit('clip_duplicate');
   await wait("document.querySelectorAll('.composition-clip').length===4");
   await edit('clip_move','start',5);
   await submit('clip_move');
   await wait("document.querySelector('.composition-clip[aria-pressed=true]')?.textContent.includes('beat 5')");
   await click('[data-command=clip_unique]');
   await wait("document.querySelectorAll('.composition-mini').length===4");
   await click('[data-command=composition_undo]');
   await wait("document.querySelectorAll('.composition-mini').length===3");
   await click('[data-command=composition_redo]');
   await wait("document.querySelectorAll('.composition-mini').length===4");
   await shot('arrangement');
   await js("document.querySelector('.composition-events').scrollIntoView({block:'center'})");
   await shot('events');
   await call('Page.reload',{});
   await wait(is('#nav [data-value=Studio]'));
   await click('#nav [data-value=Studio]');
   await wait("document.querySelectorAll('.composition-clip').length===4 && document.querySelectorAll('.composition-mini').length===4");
   await click('[data-action=render-project]');
   await wait(is('[data-action=play-job]'));
   await js("player.muted=true");
   const point=await js("(()=>{const b=document.querySelector('[data-action=play-job]');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
   await call('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});
   await call('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point});
   await wait("player.readyState>=2 && !player.paused && player.currentTime>0 && player.duration>10");
   await shot('playback');
   console.log("PASS: explicit conversion, Pattern creation and event edit, two placements, move, unique variation, undo/redo, reload, rendering, muted playback");
 }finally{ws.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
