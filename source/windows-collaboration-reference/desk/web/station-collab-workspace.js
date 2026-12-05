import {createLinedDesk} from './lined-script.js';

const make=(tag,text,className)=>{
  const value=document.createElement(tag);
  if(text!==undefined)value.textContent=text;
  if(className)value.className=className;
  return value;
};
const labels={lined:'Lined script',shots:'Shot list',schedule:'Shooting schedule',daily:'Daily Sheet'};
const keys=['lined','shots','schedule','daily'];
const fieldName=label=>label.split(' · ').at(-1);

export function createGuestWorkspace({root,title,subtitle,summary,esc,id,stamp,preferences,toast}) {
  let state,view,rendered,targetDigest,projection={id:'guest',breakdowns:[],_shots:[]},bindings=new Map();
  const drafts=new Map();
  const bridge=()=>window.stationCollaboration;
  const request=(action,payload)=>bridge().request(action,payload);
  const lined=createLinedDesk({
    esc,id,stamp,preferences,toast,guestMode:()=>true,
    project:()=>projection,isActive:()=>state?.mode==='guest'&&view==='lined',
    mutate:()=>{throw Error('Guests can suggest changes to this project.');}
  });
  const scopes=()=>keys.filter(key=>state.targets?.some(row=>row.kind===key));
  function refreshProjection(){
    const digest=state.script?.digest;
    const marks=(state.targets||[]).filter(row=>row.kind==='lined'&&row.id.startsWith('lined:'+digest+':')).flatMap(row=>
      (row.value?.lines||[]).map(line=>({id:line.id,type:'coverage',page:row.page,
        start:[line.x1,line.y1],end:[line.x2,line.y2],color:'#a11334',width:2,style:'solid',draft:{}})));
    const document=digest?{sha256:digest,filename:'Shared script revision',marks}:null;
    projection._linedScript={activePdf:digest,documents:document?[document]:[]};
  }
  function updateControl(entry,target){
    const {input,info,proposals}=entry;
    const foreign=target?.lockedBy&&!target.lockedBySelf;
    const editable=state.online&&state.canSuggest!==false&&!target?.blocked&&!foreign;
    const selected=document.activeElement===input;
    input.readOnly=!editable||!entry.leaseId;
    if(input.tagName==='SELECT') {
      input.disabled=!editable;
      input.setAttribute('aria-readonly',String(!entry.leaseId));
    }
    if(!selected&&!entry.submitting)input.value=target?.value??'';
    if(!editable||target?.lockedBySelf===false&&entry.hasHeld)entry.leaseId=undefined;
    if(target?.lockedBySelf)entry.hasHeld=true;
    if(!entry.leaseId)entry.hasHeld=false;
    info.textContent=foreign?target.lockedBy+' is editing':
      !state.online?'Reconnecting · your draft stays private':entry.submitting?'Submitting…':
      drafts.has(entry.targetId)&&!selected?'Private unsent draft':'';
    const own=(state.suggestions||[]).filter(row=>row.status==='pending'&&row.targetId===entry.targetId);
    const fingerprint=JSON.stringify(own);
    if(fingerprint===entry.fingerprint)return;
    entry.fingerprint=fingerprint;
    proposals.replaceChildren(...own.map(suggestion=>{
      const row=make('div',undefined,'station-inline-suggestion');
      const proposed=target?.options?.find(option=>option.id===suggestion.after)?.label||suggestion.after;
      const withdraw=make('button','×');
      withdraw.type='button';
      withdraw.setAttribute('aria-label','Withdraw '+fieldName(target.label)+' suggestion');
      withdraw.onclick=()=>void request('withdrawSuggestion',{id:suggestion.id}).catch(error=>toast(error.message));
      row.append(make('span','Pending · '+proposed,'suggested-value'),withdraw);
      return row;
    }));
  }
  function bindControl(input,target,info,proposals) {
    const targetId=target.id;
    const entry={input,info,proposals,targetId,generation:0};
    bindings.set(targetId,entry);
    input.addEventListener('focus',()=>{
      const current=state.targets.find(row=>row.id===targetId);
      if(!state.online||state.canSuggest===false||current?.blocked||current?.lockedBy&&!current.lockedBySelf)return;
      const generation=++entry.generation;
      request('acquireField',{targetId}).then(({leaseId})=>{
        if(generation!==entry.generation||document.activeElement!==input){
          if(leaseId) return request('releaseField',{targetId,leaseId});
          return;
        }
        entry.leaseId=leaseId;entry.baseline=current.value;
        if(drafts.has(targetId))input.value=drafts.get(targetId);
        updateControl(entry,current);
      }).catch(error=>toast(error.message));
    });
    input.addEventListener('input',()=>{
      if(entry.leaseId)drafts.set(targetId,input.value);
      else input.value=state.targets.find(row=>row.id===targetId)?.value||'';
    });
    input.addEventListener('keydown',event=>{
      if(event.key==='Escape'){drafts.delete(targetId);input.blur();}
      if(event.key==='Enter'&&input.tagName!=='TEXTAREA'){event.preventDefault();input.blur();}
    });
    input.addEventListener('blur',async()=>{
      entry.generation++;
      const leaseId=entry.leaseId;
      entry.leaseId=undefined;
      if(!leaseId)return;
      const value=drafts.get(targetId);
      entry.submitting=true;
      try {
        if(value===undefined||value===entry.baseline)await request('releaseField',{targetId,leaseId});
        else {await request('submitSuggestion',{targetId,value,leaseId});toast('Saved as suggestion.');}
        drafts.delete(targetId);
      } catch(error){toast(error.message);}
      finally{
        entry.submitting=false;
        updateControl(entry,state?.targets?.find(row=>row.id===targetId));
      }
    });
    updateControl(entry,target);
  }
  function field(target,form){
    const label=make('label',fieldName(target.label),'field');
    const input=make(target.options?'select':target.id.endsWith(':description')?'textarea':'input');
    if(input.tagName==='INPUT')input.type=target.kind==='daily'?'time':target.kind==='schedule'?'date':'text';
    if(target.kind==='shots')input.dataset.shotField=target.id.split(':').at(-1);
    if(target.options)for(const option of target.options)input.add(new Option(option.label,option.id));
    const info=make('small');info.setAttribute('role','status');
    const proposals=make('div');
    label.append(input,info,proposals);
    form.append(label);
    bindControl(input,target,info,proposals);
  }
  function renderFields(){
    const groups=new Map();
    for(const target of state.targets.filter(row=>row.kind===view)){
      const title=target.label.split(' · ')[0];
      if(!groups.has(title))groups.set(title,[]);
      groups.get(title).push(target);
    }
    for(const [name,fields] of groups){
      const panel=make('section',undefined,'panel station-guest-section');
      const header=make('div',undefined,'panel-header');
      header.append(make('h2',name));
      const form=make('div',undefined,'panel-body form-grid');
      for(const target of fields)field(target,form);
      panel.append(header,form);root.append(panel);
    }
  }
  function render(){
    bindings=new Map();root.replaceChildren();
    title.value=state.projectTitle||'Shared production';
    subtitle.hidden=false;subtitle.textContent=view?labels[view]:'Shared production';
    summary.textContent=state.online?(state.canSuggest===false?'Connected · read only':'Connected · edits are suggestions'):'Reconnecting · editing is paused';
    if(!view){root.append(make('p','The host has no available shared fields.'));return;}
    if(view==='lined'){
      refreshProjection();root.innerHTML=lined.render();lined.bind();
      if(!state.script){
        const fallback=make('section',undefined,'panel station-guest-section');
        for(const row of state.targets.filter(row=>row.kind==='lined'&&row.pageText)){
          const page=make('details');
          page.append(make('summary',row.pageLabel),make('pre',row.pageText,'station-guest-script-text'));fallback.append(page);
        }
        root.append(fallback);
      }
    }else renderFields();
    rendered=view;targetDigest=state.script?.digest;
  }
  function set(next,requested){
    state=next;
    lined.setCollaboration(next);
    const allowed=scopes();
    view=allowed.includes(requested)?requested:allowed.includes(view)?view:allowed[0];
    if(rendered!==view||targetDigest!==state.script?.digest||!root.firstChild||(view!=='lined'&&state.targets.filter(row=>row.kind===view).length!==bindings.size)){render();return;}
    summary.textContent=state.online?(state.canSuggest===false?'Connected · read only':'Connected · edits are suggestions'):'Reconnecting · editing is paused';
    if(view==='lined'){refreshProjection();lined.redrawCollaboration();}
    else for(const [targetId,entry] of bindings)updateControl(entry,state.targets.find(row=>row.id===targetId));
  }
  function leave(){lined.setCollaboration({mode:'local'});state=undefined;view=undefined;rendered=undefined;drafts.clear();bindings.clear();}
  return {set,leave,scopes,view:()=>view};
}
