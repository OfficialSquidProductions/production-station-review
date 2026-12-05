'use strict';
(() => {
  const openButton = document.getElementById('station-collab-open');
  const dialog = document.getElementById('station-collab');
  if (!openButton || !dialog) return;
  openButton.hidden=!window.stationCollaboration;
  const content = document.getElementById('station-collab-content');
  const status = dialog.querySelector('[role=status]');
  const error = dialog.querySelector('[role=alert]');
  const badge = openButton.querySelector('.station-collab-badge');
  const sharedWorkspaces='Lined Script, Shot List, Shooting Schedule, Daily Sheet and eligible Costume notes in Main Breakdown';
  const privateData='Other projects, contact records, credentials, local file locations and issued call-sheet PDFs stay on the host.';
  const draftValues = new Map();
  const work = { view: 'select', busy: false, state: {mode:'local'}, joinCode: '', displayName: '', targetId: '', leaseId: '', checks:new Map() };
  const api = () => window.stationCollaboration;
  const list = v => Array.isArray(v) ? v : [];
  const object = v => v && typeof v === 'object';
  const append = (parent, ...nodes) => { parent.append(...nodes); return parent; };
  function node(tag, value, className) {
    const out = document.createElement(tag);
    if (value != null) out.textContent = value;
    if (className) out.className = className;
    return out;
  }
  function btn(label, callback, {primary=false, disabled=false, pressed, danger=false}={}) {
    const b=node('button',label,primary?'primary':danger?'danger':'');
    b.type='button'; b.disabled=disabled;
    if (pressed!==undefined) b.setAttribute('aria-pressed',String(pressed));
    b.addEventListener('click',callback);
    return b;
  }
  function field(label, value, attrs, listener) {
    const wrapper=node('label',label);
    const input=node('input');
    for (const [name,val] of Object.entries(attrs||{})) input.setAttribute(name,val);
    input.value=value||''; input.addEventListener('input',()=>listener(input.value));
    append(wrapper,input);
    return {wrapper,input};
  }
  function card(...children) { return append(node('section',null,'station-collab-card'),...children); }
  function actions(...children) { return append(node('div',null,'station-collab-actions'),...children); }
  const projectId = () => document.getElementById('project-picker')?.value || '';
  const hasAPI = () => typeof api()?.request==='function';
  const info = message => {status.textContent=message;};
  const stateNames={local:'Local · Offline',hosting:'Online · Hosting',joining:'Waiting for host approval',guest:'Online · Joined'};
  const cleanError = e => String(typeof e==='string' ? e : e?.message||'The session action could not be completed.').replace(/^Error invoking remote method '[^']+': Error: /,'').slice(0,320);
  function setState(raw) {
    const state=object(raw?.state)?raw.state:raw;
    if (!object(state)||!Object.hasOwn(stateNames,state.mode)) return;
    const old=work.state;
    if (old.mode===state.mode && JSON.stringify(old)===JSON.stringify(state)) return;
    const oldTarget=list(old.targets).find(x=>x.id===work.targetId);
    const newTarget=list(state.targets).find(x=>x.id===work.targetId);
    work.state=state;
    if (old.mode!==state.mode && ['guest','hosting','joining'].includes(old.mode) && state.mode==='local') {
      work.view='select'; work.targetId=''; work.leaseId=''; draftValues.clear();work.checks.clear();
    }
    if (work.leaseId && (!state.online || (oldTarget?.lockedBySelf && !newTarget?.lockedBySelf) || (!newTarget && oldTarget))) {
      work.leaseId=''; info('The field lock ended. Your draft has not been submitted.');
    }
    badge.hidden=state.mode==='local'; badge.textContent=state.mode==='hosting'?'Hosting':
      state.syncing?'Syncing':state.mode==='joining'?'Waiting':state.online?'Joined':'Offline';
    openButton.title=state.mode==='guest'&&!state.online?'Saved shared copy':stateNames[state.mode];
    if(old.mode!=='guest'&&state.mode==='guest'&&dialog.open)dialog.close();
    else if(dialog.open)render(true);
  }
  async function invoke(action,data={},options={}) {
    if (work.busy && !options.background && !['end','leave'].includes(action)) return null;
    if (!hasAPI()) { if(!options.background) error.textContent='Online collaboration is not available in this build.'; return null; }
    const {background=false, preserve=false, success=''}=options;
    if (!background) { work.busy=true; error.textContent=''; content.setAttribute('aria-busy','true'); }
    try {
      const out=await api().request(action,data);
      if (out?.ok===false || out?.error) throw new Error(cleanError(out.error));
      if (action==='acquireField' && out?.leaseId) work.leaseId=out.leaseId;
      setState(out);
      if (success) info(success);
      return out??{};
    } catch (e) {
      if (!background) error.textContent=cleanError(e);
      return null;
    } finally {
      if (!background) {
        work.busy=false;
        content.removeAttribute('aria-busy');
        if (dialog.open&&!preserve) render(true);
      }
    }
  }
  async function copy(value, label) {
    try {
      if (api()?.copy) await api().copy(value);
      else await navigator.clipboard.writeText(value);
      error.textContent=''; info(label+' copied.');
    } catch { error.textContent='Could not copy automatically. Select and copy the value manually.'; }
  }
  function joinForm() {
    const name=field('Your name',work.displayName,{type:'text',maxlength:'80',autocomplete:'nickname'},v=>work.displayName=v);
    const code=field('Join code',work.joinCode,{type:'text',maxlength:'40',spellcheck:'false',autocomplete:'off',autocapitalize:'characters'},v=>work.joinCode=v);
    code.input.required=true;
    code.input.addEventListener('paste',event=>{
      const pasted=event.clipboardData?.getData('text/plain').trim();
      if(!pasted)return;
      event.preventDefault();
      // Preserve the whole paste so a doubled code is rejected instead of truncated.
      work.joinCode=pasted.length<=40?pasted:'';
      code.input.value=work.joinCode;
      error.textContent=work.joinCode?'':'Paste one eight-character join code.';
    });
    const submit=btn('Request to Join',()=>{}, {primary:true, disabled:!hasAPI()}); submit.type='submit';
    const form=append(node('form',null,'station-collab-card'),node('h3','Join Session'),
      node('p','Enter the host’s eight-character Production Station code.'),name.wrapper,code.wrapper,actions(submit));
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      const out=await invoke('join',{code:work.joinCode,displayName:work.displayName.trim()});
      if(out){work.joinCode='';if(dialog.open)render(true);}
    });
    return form;
  }
  function hostForm() {
    const name=field('Your name',work.displayName,{type:'text',maxlength:'80',autocomplete:'nickname'},v=>work.displayName=v);
    const start=btn('Start Hosting',async ()=>{
      if(!projectId()){error.textContent='Open a project before hosting.';return;}
      await invoke('start',{projectId:projectId(),displayName:work.displayName.trim()});
    },{primary:true,disabled:!hasAPI()});
    return card(node('h3','Host Session'),node('p','Start Hosting creates one join code. Approve each guest to let them view and suggest changes in '+sharedWorkspaces+' for the active project.'),name.wrapper,actions(start));
  }
  function guestRows(values, waiting) {
    return list(values).map(person=>{
      const id=person.id;
      const label=person.name||person.displayName||'Guest';
      const row=card(node('strong',label));
      if(waiting) row.append(node('p','Approve to share '+sharedWorkspaces+' in '+(work.state.projectTitle||'this active project')+'. Daily Sheet includes department instructions from scheduled Breakdown scenes.'));
      else if(person.connected===false) row.append(node('p','Disconnected'));
      if(waiting) {
        const check=field('Connection check from '+label,work.checks.get(id),{type:'text',inputmode:'numeric',maxlength:'8',autocomplete:'off'},
          value=>work.checks.set(id,value));
        row.append(node('p','Compare this number with the guest by voice or a trusted message.'),
          node('div',person.comparison,'station-collab-code'),check.wrapper,actions(
          btn('Approve',async ()=>{if(await invoke('approveJoin',{id,comparison:work.checks.get(id)}))work.checks.delete(id);},{primary:true}),
          btn('Decline',async ()=>{work.checks.delete(id);await invoke('denyJoin',{id});},{danger:true})
        ));
      }
      else row.append(actions(btn('Remove access',()=>invoke('revoke',{id}),{danger:true})));
      return row;
    });
  }
  function printable(val) {
    if (val==null || val==='') return '—';
    const str=typeof val==='string'?val:JSON.stringify(val,null,2);
    return str?.slice(0,8000)||'—';
  }
  function coordinates(value) {
    if(!object(value)) return null;
    const points=Array.isArray(value.start)&&Array.isArray(value.end)
      ? [...value.start,...value.end]
      : [value.x1,value.y1,value.x2,value.y2];
    return points.length===4&&points.every(n=>Number.isFinite(n)&&n>=0&&n<=1)?points:null;
  }
  function previewLine(value, baseline, label='Coverage preview') {
    const points=coordinates(value), current=(baseline?.lines||[baseline]).map(coordinates).filter(Boolean);
    if (!points&&!current.length) return null;
    const ns='http://www.w3.org/2000/svg';
    const svg=document.createElementNS(ns,'svg');
    svg.setAttribute('viewBox','0 0 1 1'); svg.setAttribute('class','station-collab-target-preview');
    svg.setAttribute('role','img'); svg.setAttribute('aria-label',label);
    for(const [v,dashed] of [...current.map(line=>[line,false]),[points,true]]) {
      if(!v)continue;
      const line=document.createElementNS(ns,'line');
      ['x1','y1','x2','y2'].forEach((key,i)=>line.setAttribute(key,v[i]));
      line.setAttribute('stroke',dashed?'#bd0028':'#594653');
      line.setAttribute('stroke-width','.015');
      if(dashed)line.setAttribute('stroke-dasharray','.035 .02');
      svg.append(line);
    }
    return svg;
  }
  async function drawScriptPreview(element,p) {
    element.textContent='Opening script page…';
    const lib=await import('./vendor/pdfjs/legacy/build/pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc='/vendor/pdfjs/legacy/build/pdf.worker.min.mjs';
    const response=await fetch('/api/pdf/'+p.pdf);
    if(!response.ok)throw Error('Script unavailable.');
    const task=lib.getDocument({data:new Uint8Array(await response.arrayBuffer()),isEvalSupported:false,useWasm:false,
      cMapUrl:'/vendor/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/vendor/pdfjs/standard_fonts/'});
    try {
      const original=await (await task.promise).getPage(p.page+1),unit=original.getViewport({scale:1});
      const viewport=original.getViewport({scale:520/unit.width});
      const canvas=node('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
      await original.render({canvas,viewport}).promise;
      const svg=previewLine(p.after,p.latest||p.before);
      svg?.setAttribute('preserveAspectRatio','none');
      const page=node('div',null,'station-collab-script-preview');
      page.append(canvas);
      if(svg)page.append(svg);
      element.replaceChildren(page);
    } finally {await task.destroy();}
  }
  function proposal(p,host) {
    const id=p.id, statusName=p.status||'pending';
    const row=card(node('h3',p.label||p.target?.label||'Suggested change'), node('p',[p.author||p.name,statusName].filter(Boolean).join(' · ')));
    const before=append(node('div'),node('strong','Current'),node('pre',printable(p.before)));
    const after=append(node('div'),node('strong','Suggested'),node('pre',printable(p.after??p.value)));
    row.append(append(node('div',null,'station-collab-diff'),before,after));
    const view=previewLine(p.after??p.value,p.before,'Coverage preview. Proposed line is dashed; current line is solid.');
    if(view) row.append(view,node('p','Solid: current lines. Dashed: proposed line.'));
    if(host&&p.pdf&&/^([a-f0-9]{64})$/.test(p.pdf)&&Number.isInteger(p.page)){
      const page=node('div');
      row.append(actions(btn('Preview on script page',async()=>{
        try {await drawScriptPreview(page,p);}
        catch {page.textContent='The original page is unavailable.';}
      })),page);
    }
    if(p.conflict) row.append(node('p',typeof p.conflict==='string'?p.conflict:'The current value changed. Check the latest project value before approving.'));
    if(statusName==='pending') {
      if(host){
        const note=node('textarea');note.rows=2;note.maxLength=2000;
        row.append(append(node('label','Decision note (optional)'),note));
        const approve=btn('Approve',()=>invoke('approveSuggestion',{id,note:note.value}),{primary:true,disabled:!!p.blocked});
        const decline=btn('Decline',()=>invoke('declineSuggestion',{id,note:note.value}),{danger:true});
        if(p.stale&&p.latest!==undefined) {
          row.append(append(node('div'),node('strong','Latest approved value'),node('pre',printable(p.latest))));
          row.append(actions(btn('Review using latest value',()=>invoke('refreshSuggestion',{id})),decline));
        } else if(p.overlaps?.length||p.competing) {
          const both=btn('Approve as a separate line',()=>invoke('approveSuggestion',{id,note:note.value,resolution:{choice:'both'}}),{primary:true,disabled:!!p.blocked});
          const selector=node('select');selector.setAttribute('aria-label','Which approved line to replace');
          selector.add(new Option('Choose an approved line to replace…',''));
          for(const [index,line] of p.overlaps.entries()) selector.add(new Option('Overlap '+(index+1)+' · '+Math.round(line.x1*100)+'% across',line.id));
          if(p.overlaps.length) row.append(selector,actions(btn('Replace selected line',()=>{if(selector.value)return invoke('approveSuggestion',{id,note:note.value,resolution:{choice:'replace',id:selector.value}});},{disabled:!!p.blocked})));
          row.append(actions(both,decline));
        } else row.append(actions(approve,decline));
      }
      else row.append(actions(btn('Withdraw',()=>invoke('withdrawSuggestion',{id}))));
    } else if(host&&statusName==='approved') {
      row.append(actions(btn('Revert',()=>invoke('revertSuggestion',{id}),{danger:true})));
    }
    return row;
  }
  function presenceControls(){
    const toolbar=window.StationCollaborationPresence;
    if(!toolbar)return [];
    const toggle=btn('Share my cursor',()=>{toolbar.setSharing(!toolbar.sharing());render();},{pressed:toolbar.sharing()});
    const colors=node('div',null,'station-presence-roster');
    for(const person of list(work.state.participants)){
      const member=node('span',person.name+(person.slot===work.state.participantSlot?' (you)':''),'station-presence-member');
      member.dataset.stationColor=person.slot;colors.append(member);
    }
    return [card(actions(toggle),colors)];
  }
  function hostPanel() {
    const {invite, guests, pendingGuests, suggestions, autoApprove, guestLimit}=work.state;
    const seats=list(guests).length+list(pendingGuests).length;
    const full=Number.isInteger(guestLimit)&&seats>=guestLimit;
    const listWrap=node('div',null,'station-collab-card');
    listWrap.append(node('h3','Invite a collaborator'));
    if(Number.isInteger(guestLimit))listWrap.append(node('p',seats+' of '+guestLimit+' guest seats in use.'));
    if(full)listWrap.append(node('p','A guest must leave or be removed before another can join.'));
    listWrap.append(actions(btn('Create Join Code',()=>invoke('createInvite'),{disabled:full||list(pendingGuests).length>0})));
    if(invite?.code) {
      listWrap.append(node('p','Share this code privately. It works once and expires after two minutes.'),
        node('div',invite.code,'station-collab-code'));
      if(!api()?.inviteDisplayOnly) listWrap.append(actions(btn('Copy Join Code',()=>copy(invite.code,'Join code'))));
    }
    const pending=guestRows(pendingGuests,true), members=guestRows(guests,false);
    return [
      card(node('h3',work.state.projectTitle||'Hosting this project'),node('p','Approved collaborators can suggest changes in this active project. Lined Script can share a rendered preview of the active screenplay.'),node('p',privateData),...(work.state.scriptUnavailable?[node('p','The active screenplay could not be prepared for sharing.')]:[]),actions(btn('End Session',()=>invoke('end'),{danger:true}))),
      card(node('h3','Changes'),actions(btn('Auto-approve changes',()=>invoke('setAutoApprove',{enabled:!autoApprove}),{pressed:!!autoApprove})),
        node('p','When on, new changes with a valid field lock are applied if there is no conflict. You still approve every guest, and can review or revert applied changes.')),
      ...presenceControls(),
      listWrap,
      node('h3','Join requests'), ...(pending.length?pending:[node('p','No devices waiting for approval.')]),
      ...(members.length?[node('h3','Approved devices'),...members]:[]),
      ...list(work.state.targets).filter(row=>row.lockedBy&&!row.lockedBySelf).map(row=>
        card(node('strong',row.label),node('p',row.lockedBy+' is editing'),actions(btn('Release field lock',
          ()=>invoke('forceReleaseField',{targetId:row.id}))))),
      node('h3','Review Suggestions'),...(list(suggestions).length?list(suggestions).map(v=>proposal(v,true)):[node('p','No suggestions to review yet.')])
    ];
  }
  function guestPanel() {
    const {suggestions,projectTitle,online,sharedFiles,lastSyncedAt,syncing}=work.state;
    return [
      card(node('h3',projectTitle||'Joined session'),node('p',online?
        'Open the shared workspaces in the sidebar. Your edits are sent as suggestions.':'This saved copy is read-only while offline.'),
        ...(Number.isSafeInteger(lastSyncedAt)?[node('p',(syncing?'Updating. Last saved ':'Last synced ')+new Date(lastSyncedAt).toLocaleString())]:[]),
        actions(btn(online?'Leave Session':'Close Saved Copy',()=>invoke('leave'),{danger:true}))),
      ...(Array.isArray(sharedFiles)?[filePanel(sharedFiles,false)]:[]),
      ...(online?presenceControls():[]),
      ...(online?[node('h3','Your Suggestions'), ...(list(suggestions).length?list(suggestions).map(v=>proposal(v,false)):[node('p','No suggestions submitted.')])]:[])
    ];
  }
  function filePanel(files,host) {
    const box=card(node('h3','Shared Files'));
    if(host)box.append(node('p','Only add reference files you intend to share. Approved guests can keep their saved copies.'),
      actions(btn('Add Shared File',()=>invoke('addSharedFile'))));
    for(const {id,name,available} of files) {
      box.append(node('p',name),host?actions(btn('Replace or Rename',()=>invoke('addSharedFile',{id})),
        btn('Remove',()=>invoke('removeSharedFile',{id}))):actions(btn('Save File Copy',()=>invoke('saveSharedFile',{id}),{disabled:!available})));
    }
    return box;
  }
  async function showSavedCopies() {
    try {
      work.copies=list(await api().request('listSharedCopies',{}));
      work.view='saved';render();
    } catch(e) {error.textContent=cleanError(e);}
  }
  function copiesPanel() {
    return card(node('h3','Saved Shared Copies'),...(!work.copies.length?[node('p','No shared copies saved.')]:[]),
      ...work.copies.flatMap(copy=>[node('p',copy.title+' · '+new Date(copy.syncedAt).toLocaleString()),actions(
        btn('Open Offline',()=>invoke('openSharedCopy',{scope:copy.scope})),
        btn('Remove Local Copy',async()=>{
          if(await invoke('forgetSharedCopy',{scope:copy.scope}))await showSavedCopies();
        },{danger:true}))]));
  }
  function render(keepFocus=false) {
    const active=document.activeElement;
    const restore=keepFocus&&content.contains(active)&&['INPUT','TEXTAREA','SELECT'].includes(active.tagName);
    const inputKey=restore?Array.from(content.querySelectorAll('input,textarea,select')).indexOf(active):-1;
    const caret=restore&&['INPUT','TEXTAREA'].includes(active.tagName)?[active.selectionStart,active.selectionEnd]:null;
    const {mode, online}=work.state;
    const values=[];
    if(mode==='local') {
      values.push(node('p','Projects stay on this computer unless you choose to host a session.'));
      const setView=view=>{
        work.view=view;error.textContent='';render();
        content.querySelector('form input,section input,section button')?.focus();
      };
      values.push(append(node('div',null,'station-collab-modes'),
        btn('Host Session',()=>setView('host'),{pressed:work.view==='host'}),
        btn('Join Session',()=>setView('join'),{pressed:work.view==='join'}),
        ...(work.state.projectSyncAvailable?[btn('Saved Shared Copies',showSavedCopies,{pressed:work.view==='saved'})]:[])
      ));
      if(work.view==='host') values.push(hostForm());
      if(work.view==='join') values.push(joinForm());
      if(work.view==='saved'&&work.copies)values.push(copiesPanel());
      if(list(work.state.suggestions).length){
        const history=append(node('details'),node('summary','Suggestion history'));
        for(const item of work.state.suggestions) history.append(proposal(item,true));
        values.push(history);
      }
    } else if(mode==='hosting') {
      values.push(...hostPanel());
      if(Array.isArray(work.state.sharedFiles))values.push(filePanel(work.state.sharedFiles,true));
    }
    else if(mode==='joining') {
      values.push(card(node('h3',work.state.syncing?'Saving the shared project':'Join request sent'),
        node('p',work.state.syncing?'The saved copy appears when the project and selected files finish saving.':
          'The host must approve this device before any project data is shared.'),
        ...(work.state.comparison?[
          node('p',work.state.verifiedPeer?'Connection check confirmed. Waiting for the host.':'Compare this number with the host by voice or a trusted message.'),
          node('div',work.state.comparison,'station-collab-code'),
          ...(!work.state.verifiedPeer?[actions(btn('Numbers Match',()=>invoke('confirmPeer'),{primary:true}))]:[])
        ]:[]),actions(btn('Cancel join',()=>invoke('leave')))));
    }
    else if(mode==='guest') values.push(...guestPanel());
    content.style.display='grid';content.style.gap='12px';
    content.replaceChildren(...values);
    if(mode==='local'&&work.state.error)info(stateNames.local+' · '+cleanError(work.state.error));
    else info(work.state.statusError||(mode==='guest'&&!online&&Number.isSafeInteger(work.state.lastSyncedAt)?
      'Offline · Saved shared copy':online===false&&mode!=='local'?'Reconnecting · Project view may be out of date':stateNames[mode]));
    if(restore){
      const next=content.querySelectorAll('input,textarea,select')[inputKey];
      if(next?.tagName===active.tagName){next.focus({preventScroll:true});if(caret&&caret.every(v=>v!=null))try{next.setSelectionRange(...caret);}catch{}}
    }
  }
  let unsubscribeState;
  function hook() {
    const bridge=api(); if(!bridge) return;
    if(!unsubscribeState&&typeof bridge.onState==='function') unsubscribeState=bridge.onState(setState)||(()=>{});
  }
  function visible(value) { try{ void Promise.resolve(api()?.panelVisible?.(value)).catch(()=>{}); }catch{} }
  function open() {
    hook();
    if(dialog.open)return;
    error.textContent='';
    render();
    dialog.showModal();
    visible(true);
    // Status reads local main-process state only; the panel never calls start or join.
    void invoke('status',{projectId:projectId()}, {background:true});
  }
  async function stageSuggestion({targetId,value,leaseId}={}) {
    if(work.state.mode!=='guest'||!targetId) return null;
    return invoke('submitSuggestion',{targetId,value,leaseId});
  }
  dialog.querySelector('[data-collab-close]').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{
    if(work.leaseId && work.targetId){
      const targetId=work.targetId, leaseId=work.leaseId;
      work.leaseId='';
      void invoke('releaseField',{targetId,leaseId},{background:true});
    }
    visible(false);
    openButton.focus({preventScroll:true});
  });
  openButton.addEventListener('click',open);
  window.stationCollabUI=Object.freeze({open,setState,stageSuggestion});
  hook();
})();
