'use strict';
const {GUEST_LIMIT,PRESENCE_INTERVAL}=require('./collab-cloudflare/relay-limits.cjs');
const VIEWS=['lined','shots','schedule','daily'];
const GUEST_WORKSPACES=[...VIEWS,'workspace'];
const WORKSPACES=[...GUEST_WORKSPACES,'reports','elements','calendar','production','layout','revisions','settings'];
const workspaceOf=(key,guest=false)=>(guest?GUEST_WORKSPACES:WORKSPACES).includes(key)?key:null;
const LIFETIME=3200, KEEPALIVE=1300;
const targetOf=(value,view,allowed)=>typeof value==='string'&&value.length<=100&&value.startsWith(view+':')&&allowed(value)?value:null;

function validatePresence(raw,allowed) {
  if(!raw||!VIEWS.includes(raw.view))return {view:null,point:null,selected:null};
  const {view}=raw, data=raw.point;
  const point=Array.isArray(data)&&data.length===3&&data.slice(1).every(value=>Number.isInteger(value)&&value>=0&&value<=1000)&&
    (data[0]===null||targetOf(data[0],view,allowed))?data:null;
  return {view,point,selected:targetOf(raw.selected,view,allowed)};
}

function createPresence({notify,now=Date.now}) {
  const arrivals=new Map(), outgoing=new Map();
  let local={view:null,point:null,selected:null}, workspace, incoming, previous, lastPaint=0;
  function paint(rows, tabs) {
    const packet={view:local.view,rows:local.view?rows:[]};
    if(tabs?.length)packet.tabs=tabs;
    const key=JSON.stringify(packet);
    const time=now();
    if(previous!==key||(packet.rows.length||packet.tabs?.length)&&time-lastPaint>=KEEPALIVE){
      previous=key;lastPaint=time;notify(packet);
    }
  }
  function submit(packet,allowed) {
    const next=validatePresence(packet,allowed);
    if(next.view!==local.view){local=next;paint([],incoming?.tabs);}
    else local=next;
  }
  function receive(id,packet,allowed,relay) {
    const time=now();
    if(time-(arrivals.get(id)?.at??-Infinity)<(relay?700:100))return;
    arrivals.set(id,{...validatePresence(packet,allowed),workspace:workspaceOf(packet?.workspace,true),at:time});
  }
  function tabsFor(members) {
    const time=now();
    return members.flatMap(member=>{
      const current=arrivals.get(member.id);
      const key=member.id==='host'?workspace:current&&time-current.at<LIFETIME&&current.workspace;
      return key?[[member.slot,key,member.presenceId]]:[];
    });
  }
  function rows(member,view) {
    const current=member.id==='host'?{...local,at:now()}:arrivals.get(member.id);
    if(!current||current.view!==view||now()-current.at>=LIFETIME||!(current.point||current.selected))return [];
    return [{slot:member.slot,name:member.name,point:current.point,selected:current.selected}];
  }
  function flush(id,packet,relay,send) {
    const time=now(), key=JSON.stringify(packet), prior=outgoing.get(id);
    if(prior&&(time-prior.at<(relay?PRESENCE_INTERVAL:175)||
       prior.key===key&&(time-prior.at<KEEPALIVE||(!(packet.point||packet.selected||packet.rows?.length||packet.workspace||packet.tabs?.length)&&prior.attempts>=3))))return;
    if(!prior&&!packet.view&&!packet.workspace&&!packet.tabs?.length)return;
    outgoing.set(id,{at:time,key,attempts:prior?.key===key?prior.attempts+1:1});
    send(packet);
  }
  return {
    submit,receive,
    setWorkspace(key){workspace=workspaceOf(key);},
    remove(id){arrivals.delete(id);outgoing.delete(id);},
    host(members,route,send) {
      const tabs=tabsFor(members);
      paint(members.filter(member=>member.id!=='host').flatMap(member=>rows(member,local.view)),tabs);
      for(const member of members.filter(member=>member.id!=='host')){
        const view=arrivals.get(member.id)?.view??null;
        const people=members.filter(other=>other.id!==member.id).flatMap(other=>rows(other,view));
        const packet={view,rows:people.map(({slot,point,selected})=>[slot,point,selected])};
        if(tabs.length)packet.tabs=tabs;
        flush(member.id,packet,
          route(member.id)?.[0]==='websocket',packet=>send(member.id,packet));
      }
    },
    guestReceive(packet,members,me,allowed){
      if(!packet||!Array.isArray(packet.rows)||packet.rows.length>GUEST_LIMIT||
         packet.tabs!==undefined&&(!Array.isArray(packet.tabs)||packet.tabs.length>GUEST_LIMIT+1))return;
      const rows=[], seen=new Set(), tabs=[], tabSlots=new Set();
      for(const pair of packet.tabs||[]){
        if(!Array.isArray(pair)||pair.length!==3||pair[0]===me||tabSlots.has(pair[0])||
           !workspaceOf(pair[1],pair[0]!==0)||!members?.some(member=>member.slot===pair[0]&&member.presenceId===pair[2]))continue;
        tabSlots.add(pair[0]);tabs.push(pair);
      }
      for(const row of packet.view===local.view?packet.rows:[]){
        if(!Array.isArray(row)||row.length!==3||row[0]===me||seen.has(row[0]))continue;
        const person=members?.find(item=>item.slot===row[0]);
        if(!person)continue;
        const item=validatePresence({view:packet.view,point:row[1],selected:row[2]},allowed);
        if(!(item.point||item.selected))continue;
        seen.add(row[0]);
        rows.push({slot:person.slot,name:person.name,point:item.point,selected:item.selected});
      }
      incoming={tabs,at:now()};
      paint(rows,tabs);
    },
    guest(route,send){
      flush('host',workspace?{...local,workspace}:local,route?.[0]==='websocket',send);
      if(!incoming||now()-incoming.at>=LIFETIME)paint([]);
    },
    reset(){
      arrivals.clear();outgoing.clear();incoming=undefined;
      local={view:null,point:null,selected:null};paint([]);
    }
  };
}
module.exports={createPresence,validatePresence,workspaceOf};
