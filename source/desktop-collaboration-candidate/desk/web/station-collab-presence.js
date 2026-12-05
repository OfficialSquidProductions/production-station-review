'use strict';
(() => {
  const planning=window.stationCollaboration;
  const bridge=planning||window.StationCollaborationEditor;
  const root=document.getElementById('content');
  if(!root||!bridge?.onPresence)return;
  const views=new Set(['shots','schedule','lined','daily']);
  const preference='station-cursor-sharing';
  let sharing=true;
  if(planning)try{sharing=localStorage.getItem(preference)!=='off';}catch{}
  planning?.sharePresence(sharing);
  let state, remote, pointer, lastSent='', lastAt=0, frame=0, sentAt=0, sentView, sendTimer, focusWithin=true;
  let fields=new Map(), locksDirty=true, paintedView;
  const layer=document.createElement('div');
  layer.className='station-presence-layer';
  layer.setAttribute('aria-hidden','true');
  document.body.append(layer);

  const currentView=()=>state?.online&&(state.mode==='hosting'||state.mode==='guest')&&
    !document.hidden&&!root.hidden&&!root.closest('[inert]')&&!document.querySelector('dialog[open]')&&
    views.has(root.dataset.stationView)?root.dataset.stationView:null;
  const anchorOf=id=>root.querySelector('[data-station-target="'+CSS.escape(id)+'"]');
  const at=(x,y)=>document.elementFromPoint(x,y);
  const visible=(node,x,y)=>node&&node.contains(at(x,y));
  function selectPoint(view) {
    const {x,y}=pointer||{};
    if(!Number.isFinite(x)||!visible(root,x,y))return null;
    let anchor=at(x,y)?.closest('[data-station-target]');
    if(view==='lined') {
      anchor=document.elementsFromPoint(x,y).find(node=>node.tagName==='CANVAS'&&node.dataset.stationTarget&&root.contains(node));
      if(!anchor)return null;
    }
    const key=anchor?.dataset.stationTarget;
    const known=key&&fields.has(key)&&key.startsWith(view+':');
    if((view==='lined'||view==='daily')&&!known)return null;
    const rect=(known?anchor:root).getBoundingClientRect();
    if(!rect.width||!rect.height)return null;
    const normalize=(pos,start,size)=>Math.max(0,Math.min(1000,Math.round((pos-start)/size*1000)));
    return [known?key:null,normalize(x,rect.left,rect.width),normalize(y,rect.top,rect.height)];
  }
  function lock(node,target) {
    const slot=target?.lockedBySlot;
    if(target?.lockedBy&&Number.isInteger(slot)&&slot>=0&&slot<=4){
      node.dataset.stationColor=String(slot);
      node.classList.add('station-presence-lock');
    }else{
      node.classList.remove('station-presence-lock');
      delete node.dataset.stationColor;
    }
  }
  function label(name,slot,className) {
    const result=document.createElement('div');
    result.className=className;
    result.dataset.stationColor=slot;
    const badge=document.createElement('span');
    badge.textContent=name;
    result.append(badge);
    return result;
  }
  function placeBadge(node,x,y,offsetX,offsetY) {
    const badge=node.firstElementChild;
    const margin=4, width=badge.offsetWidth, height=badge.offsetHeight;
    const right=layer.clientWidth-margin, bottom=layer.clientHeight-margin;
    let left=x+offsetX, top=y+offsetY;
    if(left+width>right)left=x-width-7;
    if(top+height>bottom)top=y-height-7;
    badge.style.left=(Math.max(margin,Math.min(left,right-width))-x)+'px';
    badge.style.top=(Math.max(margin,Math.min(top,bottom-height))-y)+'px';
  }
  const tabs=planning?[...document.querySelectorAll('#navigation [data-view], #station-nav [data-call-view], #call-settings-open')]:[];
  let currentWorkspace;
  const tabBadges=new Map();
  function paintTabs(){
    if(!planning)return;
    const current=tabs.find(button=>button.getAttribute('aria-current')==='page'&&!button.hasAttribute('data-guest-hidden'));
    const workspaceOf=button=>button?.dataset.view||button?.dataset.callView||null;
    const workspace=workspaceOf(current);
    if(workspace!==currentWorkspace){
      currentWorkspace=workspace;
      planning.workspace(workspace);
    }
    const active=state?.online&&(state.mode==='hosting'||state.mode==='guest');
    const participants=active?state.participants||[]:[];
    const reported=Date.now()-lastAt<3400?remote?.tabs||[]:[];
    for(const button of tabs){
      const key=workspaceOf(button);
      const seats=participants.filter(member=>member.slot===state?.participantSlot?button===current:
        reported.some(([slot,view,identity])=>slot===member.slot&&view===key&&identity===member.presenceId));
      const signature=JSON.stringify(seats.map(({slot,name})=>[slot,name]));
      const hidden=button.hasAttribute('data-guest-hidden')||(state?.mode==='guest'&&key==='settings');
      const prior=tabBadges.get(button);
      if(prior?.signature===signature&&prior.hidden===hidden)continue;
      if(prior){
        prior.container.remove();
        button.classList.remove('station-tab-present');
        delete button.dataset.stationColor;
        const descriptions=(button.getAttribute('aria-describedby')||'').split(/\s+/).filter(id=>id&&id!==prior.container.id);
        if(descriptions.length)button.setAttribute('aria-describedby',descriptions.join(' '));
        else button.removeAttribute('aria-describedby');
        tabBadges.delete(button);
      }
      if(!seats.length)continue;
      const container=document.createElement(hidden?'div':'span');
      container.id='station-tab-presence-'+key;
      container.className='station-tab-occupants';
      if(hidden){
        container.classList.add('station-tab-occupants-status');
        const title=document.createElement('span');
        title.className='station-tab-status-title';
        title.textContent=button.textContent.trim();
        container.append(title);
        button.after(container);
      }else{
        container.setAttribute('aria-hidden','true');
        const descriptions=button.getAttribute('aria-describedby');
        button.setAttribute('aria-describedby',descriptions?descriptions+' '+container.id:container.id);
        button.classList.add('station-tab-present');
        if(seats.length===1)button.dataset.stationColor=seats[0].slot;
        button.append(container);
      }
      for(const member of seats){
        const badge=document.createElement('span');
        badge.className='station-tab-person';
        badge.dataset.stationColor=member.slot;
        badge.textContent=member.name;
        container.append(badge);
      }
      tabBadges.set(button,{signature,hidden,container});
    }
  }
  const markers=new Map();
  function paint(view) {
    if(!view||remote?.view!==view||Date.now()-lastAt>=3400)layer.replaceChildren();
    const keep=new Set();
    if(locksDirty||paintedView!==view){
      locksDirty=false;paintedView=view;
      for(const node of root.querySelectorAll('canvas[data-station-target],button[data-station-target],.strip[data-station-target]'))
        lock(node,view?fields.get(node.dataset.stationTarget):null);
    }
    if(!view||remote?.view!==view||Date.now()-lastAt>=3400){markers.clear();return;}
    for(const person of remote.rows){
      if(!state.participants?.some(member=>member.slot===person.slot&&member.name===person.name))continue;
      if(person.selected){
        const target=anchorOf(person.selected);
        const rect=target?.getBoundingClientRect();
        if(rect&&!target.classList.contains('station-presence-lock')&&visible(root,rect.left+3,rect.top+3)){
          const tag=label(person.name+' selected',person.slot,'station-presence-selection');
          tag.style.cssText='left:'+rect.left+'px;top:'+rect.top+'px;width:'+rect.width+'px;height:'+rect.height+'px';
          layer.append(tag);
          placeBadge(tag,rect.left,rect.top,0,-19);
          keep.add(tag);
        }
      }
      if(!person.point)continue;
      const [key,u,v]=person.point;
      const anchor=key?anchorOf(key):root;
      if(!anchor)continue;
      const rect=anchor.getBoundingClientRect();
      const x=rect.left+u/1000*rect.width, y=rect.top+v/1000*rect.height;
      if(!rect.width||!rect.height||!visible(root,x,y)||
         (key&&!key.startsWith('lined:')&&!visible(anchor,x,y)))continue;
      if(key?.startsWith('lined:')&&!at(x,y)?.closest('.lined-page'))continue;
      let cursor=markers.get(person.slot);
      if(!cursor||cursor.firstChild.textContent!==person.name){
        cursor?.remove();
        cursor=label(person.name,person.slot,'station-live-cursor');
        markers.set(person.slot,cursor);
        layer.append(cursor);
      }
      cursor.hidden=false;
      cursor.style.transform='translate('+x+'px,'+y+'px)';
      placeBadge(cursor,x,y,11,13);
      keep.add(cursor);
    }
    for(const node of layer.children)if(!keep.has(node))node.hidden=true;
    for(const node of keep)node.hidden=false;
    for(const node of [...layer.querySelectorAll('.station-presence-selection[hidden]')])node.remove();
  }
  function update() {
    frame=0;
    const view=currentView();
    const selected=sharing&&focusWithin&&view&&root.contains(document.activeElement)?
      document.activeElement.dataset.stationTarget||null:null;
    const packet={view,point:sharing&&view?selectPoint(view):null,selected};
    const serialized=JSON.stringify(packet);
    if(lastSent!==serialized){
      const delay=65-(performance.now()-sentAt);
      if(delay<=0||view!==sentView){
        clearTimeout(sendTimer);sendTimer=undefined;
        lastSent=serialized;sentView=view;sentAt=performance.now();bridge.presence(packet);
      }else if(!sendTimer)sendTimer=setTimeout(()=>{sendTimer=undefined;schedule();},delay);
    }
    paint(view);
    paintTabs();
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(update);}
  function clear(){pointer=undefined;schedule();}
  bridge.onState(next=>{
    if(state?.mode!==next.mode||state?.online!==next.online)lastSent='';
    state=next;
    fields=new Map((next.targets||[]).map(target=>[target.id,target]));
    locksDirty=true;
    if(!state.online){pointer=undefined;remote=undefined;}
    schedule();
  });
  let expiry;
  bridge.onPresence(packet=>{
    remote=packet;lastAt=Date.now();schedule();
    clearTimeout(expiry);expiry=setTimeout(schedule,3450);
  });
  document.addEventListener('pointermove',event=>{
    pointer=root.contains(event.target)?{x:event.clientX,y:event.clientY}:undefined;
    schedule();
  },{passive:true});
  document.addEventListener('pointerout',event=>{if(!event.relatedTarget)clear();});
  window.addEventListener('blur',()=>{focusWithin=false;clear();});
  window.addEventListener('focus',()=>{focusWithin=true;lastSent='';schedule();});
  document.addEventListener('visibilitychange',clear);
  document.addEventListener('focusin',()=>{focusWithin=true;schedule();});
  document.addEventListener('focusout',schedule);
  document.addEventListener('scroll',schedule,{passive:true,capture:true});
  window.addEventListener('resize',schedule,{passive:true});
  new MutationObserver(records=>{
    if(records.some(item=>item.attributeName==='aria-current'||item.attributeName==='data-guest-hidden'))schedule();
    if(records.some(item=>item.attributeName==='data-station-view'||item.attributeName==='open'||item.attributeName==='inert')){
      pointer=undefined;lastSent='';schedule();
    }
  }).observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-station-view','open','inert','aria-current','data-guest-hidden']});
  new MutationObserver(()=>{locksDirty=true;schedule();}).observe(root,{subtree:true,childList:true});
  window.StationCollaborationPresence=Object.freeze({
    lock,sharing:()=>sharing,
    setSharing(enabled) {
      if(!planning||typeof enabled!=='boolean')return;
      sharing=enabled;planning.sharePresence(enabled);
      try{localStorage.setItem(preference,enabled?'on':'off');}catch{}
      lastSent='';clear();
    }
  });
})();
