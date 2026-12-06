// SPDX-License-Identifier: GPL-3.0-or-later
// The one New Project dialog, shared by every entry point. Only the title is required; the Core
// `create` operation validates everything and allocates a safe, unique project ID when none is given.
import {$, escape} from '/ui.js';

export function createProjectDialog({op, kinds, created}) {
  const dialog=$('new-project-dialog'), form=$('new-project-form'), title=$('new-project-name');
  const error=$('new-project-error'), submit=$('new-project-submit'), settings=form.querySelector('.project-settings');
  form.elements.kind.innerHTML=kinds.map(kind=>`<option value="${escape(kind)}">${escape(kind.replaceAll('-',' '))}</option>`).join('');
  let busy=false, returnFocus=null;

  const showError=(text,field=title)=>{
    error.textContent=text;
    field.setAttribute('aria-invalid','true');
    if(field!==title&&field.closest('details'))settings.open=true;
    field.focus();
  };
  const clearError=()=>{error.textContent='';for(const field of form.elements)field.removeAttribute?.('aria-invalid');};
  const setBusy=value=>{
    busy=value;submit.disabled=value;form.setAttribute('aria-busy',String(value));
    submit.textContent=value?'Creating…':'Create Project';
  };

  function open(){
    if(dialog.open)return;
    returnFocus=document.activeElement;
    form.reset();clearError();setBusy(false);settings.open=false;
    dialog.showModal();
    title.focus();
  }
  function close(){if(!busy)dialog.close();}

  // A pending creation cannot be withdrawn from the server, so Escape waits for its answer.
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>{const target=returnFocus;returnFocus=null;if(target?.isConnected)target.focus();});
  dialog.addEventListener('click',event=>{if(event.target===dialog)close();});
  $('new-project-cancel').addEventListener('click',close);
  form.addEventListener('input',event=>{event.target.removeAttribute('aria-invalid');if(error.textContent)error.textContent='';});
  form.addEventListener('submit',async event=>{
    event.preventDefault();event.stopPropagation();
    if(busy)return;
    clearError();
    const values=Object.fromEntries(new FormData(form));
    const name=values.title.trim();
    if(!name)return showError('Enter a project title.');
    const args={title:name,kind:values.kind,schema_version:Number(values.schema_version)};
    if(values.tempo.trim()!==''){
      const tempo=Number(values.tempo);
      if(!Number.isFinite(tempo)||tempo<=20||tempo>=300)return showError('Tempo must be above 20 and below 300 BPM.',form.elements.tempo);
      args.tempo=tempo;
    }
    if(values.id.trim())args.id=values.id.trim();
    setBusy(true);
    let result;
    try{result=await op('create',args);}
    catch(failure){
      setBusy(false);
      const message=failure.message||'The project could not be created.';
      return showError(message,/identifier/i.test(message)&&args.id?form.elements.id:/tempo/i.test(message)?form.elements.tempo:title);
    }
    setBusy(false);
    returnFocus=null;
    dialog.close();
    await created(result);
  });
  return {open, close, get busy(){return busy;}};
}
