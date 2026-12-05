'use strict';
(() => {
  const normal=window.stationCollaboration;
  const bridge=window.StationCollaborationEditor||normal;
  if(!bridge) return;
  let state={mode:'local'}, controls=new Map(), reviews=new Map();
  const request=(action,args)=>bridge.request(action,{...args,localEditor:true});
  const active=()=>state.mode==='hosting';
  function paint(input,entry) {
    const target=active()&&state.targets?.find(row=>row.id===entry.targetId);
    const locked=target?.lockedBy&&!target.lockedBySelf;
    window.StationCollaborationPresence?.lock(input,target);
    input.readOnly=entry.originalReadOnly||!!locked||!!(target&&document.activeElement===input&&!entry.leaseId);
    const label=target?.lockedBy?target.lockedBy+' is editing':input.readOnly&&!entry.originalReadOnly?'Waiting for field access…':'';
    entry.notice.hidden=!label;
    if(entry.notice.textContent!==label) entry.notice.textContent=label;
  }
  function paintReview(container,entry) {
    const suggestions=active()?(state.suggestions||[]).filter(row=>row.targetId===entry.targetId&&row.status==='pending'):[];
    const hash=JSON.stringify(suggestions);
    if(entry.hash===hash)return;
    entry.hash=hash;
    container.replaceChildren();
    container.hidden=!suggestions.length;
    for(const suggestion of suggestions){
      const row=document.createElement('div');
      row.className='station-inline-suggestion';
      const value=document.createElement('span');
      value.className='suggested-value';
      const display=state.targets?.find(target=>target.id===entry.targetId)?.options?.find(option=>option.id===suggestion.after)?.label;
      value.textContent=suggestion.author+' suggests '+(display||suggestion.after||'an empty value');
      row.append(value);
      const status=document.createElement('small');status.hidden=true;status.setAttribute('role','alert');
      const add=(glyph,label,action)=>{
        const button=document.createElement('button');button.type='button';
        button.textContent=glyph;button.setAttribute('aria-label',label);
        button.onclick=()=>{
          button.disabled=true;
          void request(action,{id:suggestion.id}).catch(error=>{
            status.textContent=error.message;status.hidden=false;button.disabled=false;
          });
        };
        row.append(button);
      };
      if(!suggestion.blocked)add('✓','Apply '+entry.label+' suggestion','approveSuggestion');
      else if(suggestion.stale&&suggestion.latest!==undefined)add('↻','Review latest '+entry.label,'refreshSuggestion');
      add('×','Dismiss '+entry.label+' suggestion','declineSuggestion');
      row.append(status);container.append(row);
    }
  }
  function review(container,targetId,label) {
    reviews.set(container,{targetId,label});
    paintReview(container,reviews.get(container));
  }
  function update(next) {
    state=next;
    for(const [input,entry] of controls) {
      if(!input.isConnected) {if(entry.leaseId)void release(entry);controls.delete(input);continue;}
      if(!active()) entry.leaseId=undefined;
      paint(input,entry);
    }
    for(const [container,entry] of reviews) {
      if(container.isConnected)paintReview(container,entry);
      else reviews.delete(container);
    }
    if(normal) window.dispatchEvent(new CustomEvent('station-collab-state',{detail:next}));
  }
  bridge.onState(update);
  async function release(entry) {
    const leaseId=entry.leaseId;
    entry.leaseId=undefined;
    if(!leaseId) return;
    try {await entry.flush();} finally {
      await request('releaseField',{targetId:entry.targetId,leaseId}).catch(()=>{});
    }
  }
  async function acquire(input,entry) {
    if(!active()||!state.targets?.some(row=>row.id===entry.targetId)) return;
    const attempt=++entry.attempt;
    paint(input,entry);
    try {
      const reply=await request('acquireField',{targetId:entry.targetId});
      if(reply.leaseId&&(entry.attempt!==attempt||document.activeElement!==input||!input.isConnected)) {
        await request('releaseField',{targetId:entry.targetId,leaseId:reply.leaseId}).catch(()=>{});
        return;
      }
      entry.leaseId=reply.leaseId;
    } catch {}
    paint(input,entry);
  }
  function bind(input,targetId,flush,label) {
    if(!input||input.disabled||controls.has(input)) return;
    for(const [old,entry] of controls) if(!old.isConnected) {if(entry.leaseId)void release(entry).catch(()=>{});controls.delete(old);}
    input.dataset.stationTarget=targetId;
    const notice=document.createElement('small');
    notice.hidden=true;
    notice.className='station-field-lock';
    notice.setAttribute('role','status');
    input.after(notice);
    const proposals=document.createElement('div');
    notice.after(proposals);
    review(proposals,targetId,label||input.closest('label')?.firstChild?.textContent?.trim()||'field');
    const entry={targetId,flush,notice,attempt:0,originalReadOnly:input.readOnly};
    controls.set(input,entry);
    input.addEventListener('focus',()=>void acquire(input,entry));
    input.addEventListener('blur',()=>{
      entry.attempt++;
      void release(entry).catch(()=>{});
      paint(input,entry);
    });
    paint(input,entry);
  }
  setInterval(()=>{
    for(const [input,entry] of controls) {
      if(!input.isConnected){if(entry.leaseId)void release(entry).catch(()=>{});controls.delete(input);continue;}
      if(!entry.leaseId||document.activeElement!==input) continue;
      const leaseId=entry.leaseId;
      request('renewField',{targetId:entry.targetId,leaseId}).catch(()=>{
        if(entry.leaseId===leaseId)entry.leaseId=undefined;
        paint(input,entry);
      });
    }
  },5000);
  async function guard(targetId,edit,flush) {
    if(!active()||!state.targets?.some(row=>row.id===targetId)) return edit();
    const lease=await request('acquireField',{targetId});
    if(!lease.leaseId) return edit();
    try {const result=await edit();await flush();return result;}
    finally {await request('releaseField',{targetId,leaseId:lease.leaseId}).catch(()=>{});}
  }
  window.StationCollaborationFields={bind,guard,review};
})();
