'use strict';

const {randomUUID,createHash}=require('node:crypto');
const {createCollabState}=require('./collab-state.cjs');

const ALL_SCOPES=['lined','shots','schedule','daily'];
const TARGET_BUDGET={lined:75000,shots:45000,schedule:22000,daily:18000};
const LEASE_ACTIONS=['acquireField','renewField','releaseField'];
const SHARED_ACTIONS=[...LEASE_ACTIONS,'submitSuggestion','withdrawSuggestion'];
const POLL_MS=900, PEER_TIMEOUT=8500;
const safeMessage=error=>{
  const value=String(error?.message||'');
  return value&&!value.includes('/')&&!value.includes('\\')&&(!error?.code||error.name==='CollabError')?
    value.slice(0,240):'Collaboration could not complete this action.';
};
function nameOf(raw,fallback) {
  if(raw===undefined||raw==='') return fallback;
  if(typeof raw!=='string'||raw.length>80||/[\x00-\x1f\x7f]/.test(raw)||!raw.trim()) throw Error('Enter a device name.');
  return raw.trim();
}
const targetKey=target=>[target.workspace,target.itemId,target.field].join(':');
function budget(rows,bytes) {
  const result=[];
  for(const row of rows) {
    const size=Buffer.byteLength(JSON.stringify(row))+1;
    if(size>bytes) continue;
    bytes-=size;
    result.push(row);
  }
  return result;
}

function createSession({transportOptions,transport,project,notify,readHistory=()=>null,saveHistory=()=>{}}) {
  let active, lastHost, opening, displayedProject, lastNotice='', connectionError;
  const publish=()=>{
    const state=snapshot();
    const text=JSON.stringify(state);
    if(text!==lastNotice) {lastNotice=text;notify(state);}
    return state;
  };
  const empty=()=>({mode:'local',online:false,targets:[],suggestions:[]});
  function decorate(s,record,rows,records,host) {
    const id=targetKey(record.target), current=rows.find(row=>row.id===id), line=record.target.workspace==='lined';
    const overlaps=line?s.adapter.overlappingLines(current?.value?.lines||[],record.value):[];
    const competing=line&&records.some(other=>other.id!==record.id&&other.status==='pending'&&
      targetKey(other.target)===id&&s.adapter.overlappingLines([other.value],record.value).length);
    const stale=record.status==='pending'&&current?.version!==record.beforeVersion;
    const conflict=stale?(current?'The approved value changed. Review the latest value before approving.':'The original target is unavailable or the script needs re-anchoring.'):
      overlaps.length||competing?'This proposal overlaps another coverage line.':'';
    return {id:record.id,label:current?.label||s.labels.get(id)||'Previous suggestion',
      author:record.author.name,status:record.status,before:record.beforeValue,after:record.value,
      note:host?record.note:undefined,conflict,stale,latest:stale?current?.value:undefined,
      blocked:record.revoked||stale||current?.blocked||!!current?.lockedBy,
      overlaps:host?overlaps:undefined,competing:host?competing:undefined,
      targetId:id,page:line?Number(record.target.field):undefined,
      pdf:host&&line?record.target.itemId:undefined};
  }
  function publicInvite(invite) {return invite?{code:invite.code,expiresAt:invite.expiresAt,kind:invite.kind}:undefined;}
  function hostView(s,peerId) {
    const status=peerId?s.state.guest(peerId,'status'):s.state.host('status');
    const leases=status.leases;
    const targets=s.adapter.rows(ALL_SCOPES).map(row=>{
      const id=targetKey(row), lease=leases.find(item=>targetKey(item.target)===id);
      const viewer=peerId||'host', lined=row.workspace==='lined';
      s.labels.set(id,row.label);
      return {id,label:row.label,kind:row.workspace,value:row.value,version:row.version,
        blocked:row.blocked,options:row.options,lockedBy:lease?.owner.name,
        lockedBySelf:lease?.owner.deviceId===viewer||false,
        page:lined?Number(row.field):undefined,pageLabel:lined?'Page '+(Number(row.field)+1):undefined,
        pageText:lined?row.pageText:undefined};
    });
    const records=peerId?s.state.guest(peerId,'list'):s.state.host('list');
    const suggestions=records.map(record=>decorate(s,record,targets,records,!peerId));
    if(peerId) return {mode:'guest',online:true,projectTitle:s.title,canSuggest:true,
      targets:ALL_SCOPES.flatMap(scope=>budget(targets.filter(row=>row.kind===scope),TARGET_BUDGET[scope])),suggestions:budget(suggestions.slice(-64),64000),
      script:s.adapter.scriptInfo()};
    const devices=status.devices.flatMap(device=>{
      const entry=s.peers.get(device.deviceId);
      return entry?[{id:device.deviceId,name:device.name,connected:device.connected,status:device.status,comparison:entry.status==='pending'?s.client.comparison(device.deviceId):undefined}]:[];
    });
    return {mode:'hosting',online:s.online,statusError:s.statusError,projectTitle:s.title,projectId:s.projectId,scriptUnavailable:s.scriptUnavailable,invite:publicInvite(s.invite),
      targets,suggestions,pendingGuests:devices.filter(device=>device.status==='pending'),
      guests:devices.filter(device=>device.status==='approved')};
  }
  function snapshot() {
    if(!active){
      try {
        const saved=lastHost?.projectId===displayedProject?lastHost?.review:readHistory(displayedProject)?.review;
        return {...empty(),suggestions:saved||[],error:connectionError};
      } catch(error) {return {...empty(),error:safeMessage(error)};}
    }
    if(active.kind==='host') {
      try {return hostView(active);} catch {return {...empty(),mode:'hosting',online:active.online,
        projectId:active.projectId,projectTitle:active.title,scriptUnavailable:active.scriptUnavailable,invite:publicInvite(active.invite),
        suggestions:active.review};}
    }
    return {...empty(),...active.view,online:active.online,statusError:active.statusError,comparison:active.client.comparison,verifiedPeer:active.client.confirmed,route:active.client.route};
  }
  function remember(s) {
    let records=s.review;
    try {records=hostView(s).suggestions;} catch {}
    const history=s.state.host('history');
    const fingerprint=JSON.stringify(history);
    if(s.historyHash===fingerprint) return;
    saveHistory(s.projectId,{review:records,history,restores:s.adapter.restoreHistory()});
    s.review=records;s.historyHash=fingerprint;
  }
  function finish(s,error) {
    if(active!==s) return;
    active=undefined;
    connectionError=error;
    clearTimeout(s.timer);
    if(s.kind==='host') {
      s.state.host('end');
      lastHost=s;
    } else {
      for(const waiting of s.requests.values()) {
        clearTimeout(waiting.timer);
        waiting.reject(Error('The collaboration session ended.'));
      }
      s.requests.clear();
    }
    void s.client.end();
    publish();
  }
  async function invite(s) {
    const invitation=await s.client.invite();
    if(active!==s) throw Error('The session has ended.');
    s.invite=invitation;
  }
  function candidate(s,targetId) {
    const target=s.adapter.targets(ALL_SCOPES).find(target=>targetKey(target)===targetId);
    if(!target) throw Error('This field is outside the shared workspace.');
    return target;
  }
  function proposalLabel(s,target) {
    const key=targetKey(target);
    s.labels.set(key,target.label);
  }
  function guestAction(s,peerId,message) {
    if(message.action==='readScriptChunk'){
      return {chunk:s.adapter.scriptChunk(message.index,message.digest)};
    }
    if(!SHARED_ACTIONS.includes(message.action)) throw Error('This action requires the host.');
    if(message.action==='withdrawSuggestion') {
      const result=s.state.guest(peerId,'withdraw',{id:message.id});
      remember(s);
      return result;
    }
    const target=candidate(s,message.targetId);
    proposalLabel(s,target);
    const args={target,leaseId:message.leaseId};
    if(message.action==='acquireField'&&s.adapter.read(target).version!==message.beforeVersion)
      throw Error('The approved field changed. Review the latest value before editing.');
    if(message.action==='submitSuggestion') {
      const value=s.adapter.validateValue(target,message.value);
      const result=s.state.guest(peerId,'submit',{...args,id:message.id,value,beforeVersion:message.beforeVersion});
      remember(s);
      return result;
    }
    return s.state.guest(peerId,message.action,args);
  }
  async function hostMessages(s,entries) {
    for(const {peerId,inviteId,message} of entries) {
      if(active!==s) return;
      if(!message||typeof message!=='object') continue;
      let peer=s.peers.get(peerId);
      if(!peer) {
        if(!s.invite||s.invite.inviteId!==inviteId||message.kind!=='join'||s.peers.size>=2) {
          await s.client.revoke(peerId).catch(()=>{});continue;
        }
        s.invite=undefined;
        try{s.state.guest(peerId,'requestJoin',{name:nameOf(message.name,'Guest')});}
        catch{await s.client.revoke(peerId).catch(()=>{});continue;}
        peer={status:'pending',seen:Date.now()};
        s.peers.set(peerId,peer);
        await s.client.send(peerId,{kind:'waiting'}).catch(()=>{});
        continue;
      }
      peer.seen=Date.now();
      if(peer.disconnected) {
        s.state.host('reconnect',{deviceId:peerId});
        peer.disconnected=false;
      }
      if(message.kind!=='action'||typeof message.requestId!=='string'||!/^[a-f0-9-]{36}$/.test(message.requestId)) continue;
      let result;
      try {
        if(peer.status!=='approved') throw Error('The host has not approved this device.');
        const output=guestAction(s,peerId,message);
        result={kind:'result',requestId:message.requestId,leaseId:output?.leaseId,chunk:output?.chunk};
      } catch(error) {result={kind:'result',requestId:message.requestId,error:safeMessage(error)};}
      await s.client.send(peerId,result).catch(()=>{});
    }
  }
  async function pollHost(s) {
    const entries=await s.client.poll();
    if(active!==s) return;
    const live=new Set(s.client.peerIds);
    for(const [id,peer] of s.peers) {
      if(!live.has(id)){
        s.state.host('disconnect',{deviceId:id});s.peers.delete(id);
      } else if(!peer.disconnected&&s.client.route?.(id)?.[0]!=='websocket'&&Date.now()-peer.seen>PEER_TIMEOUT) {
        peer.disconnected=true;s.state.host('disconnect',{deviceId:id});
      }
    }
    for(const id of s.revocations) {
      if(live.has(id)) await s.client.revoke(id);
      s.revocations.delete(id);
    }
    await hostMessages(s,entries.filter(entry=>!s.revocations.has(entry.peerId)));
    for(const [id,peer] of s.peers) {
      if(active!==s) return;
      if(peer.status!=='approved'||peer.disconnected||!s.client.connected(id)) continue;
      let view;
      try {view=hostView(s,id);} catch {continue;}
      const serialized=JSON.stringify(view);
      if(serialized===peer.previousView) continue;
      try {
        await s.client.send(id,{kind:'view',view});
        peer.previousView=serialized;
      } catch(error) {
        if(error.status!==404)throw error;
        s.state.host('disconnect',{deviceId:id});
        s.peers.delete(id);
      }
    }
    if(s.invite?.expiresAt<=Date.now()) s.invite.code=undefined;
    s.online=true;
    s.statusError=undefined;
  }
  function resultFor(s,message) {
    const waiting=s.requests.get(message.requestId);
    if(!waiting) return;
    clearTimeout(waiting.timer);
    s.requests.delete(message.requestId);
    if(message.error) waiting.reject(Error(message.error));
    else {
      if(waiting.action==='acquireField') {
        const current=s.view.targets?.find(row=>row.id===waiting.targetId);
        if(current) s.lease={targetId:waiting.targetId,id:message.leaseId,version:current.version};
      } else if(['submitSuggestion','releaseField'].includes(waiting.action)) s.lease=undefined;
      waiting.resolve(waiting.action==='readScriptChunk'?message.chunk:{state:publish(),leaseId:message.leaseId});
    }
  }
  async function pollGuest(s) {
    const entries=await s.client.poll();
    if(active!==s) return;
    for(const {message} of entries) {
      if(message?.kind==='view'&&message.view?.mode==='guest') {
       if(s.lease&&!message.view.targets?.find(row=>row.id===s.lease.targetId)?.lockedBySelf) s.lease=undefined;
       s.view=message.view;
      }
      if(message?.kind==='result') resultFor(s,message);
    }
    s.online=s.client.hostPresent!==false;
    if(s.online)s.statusError=undefined;
    if(!s.online) {s.lease=undefined;return;}
    if(!s.client.paired) return;
    if(s.lease&&s.view.targets?.find(row=>row.id===s.lease.targetId)?.lockedBySelf===false&&Date.now()-s.lastRenew>3000) s.lease=undefined;
    if(s.lease&&Date.now()-s.lastRenew>5000) {
      s.lastRenew=Date.now();
      void guestRequest(s,'renewField',{targetId:s.lease.targetId,leaseId:s.lease.id}).catch(()=>{s.lease=undefined;});
    }
    if(s.client.route?.[0]!=='websocket'&&Date.now()-s.lastHeartbeat>3000) {
      await s.client.send({kind:'heartbeat'});
      s.lastHeartbeat=Date.now();
    }
  }
  async function poll(s) {
    if(active!==s) return;
    try {
      if(s.kind==='host') await pollHost(s);
      else await pollGuest(s);
    } catch(error) {
      if(active!==s) return;
      if(error.status===404) {finish(s,error.message?safeMessage(error):undefined);return;}
      s.online=false;
      s.statusError=safeMessage(error);
    }
    if(active===s) {publish();s.timer=setTimeout(()=>void poll(s),POLL_MS);s.timer.unref();}
  }
  function guestRequest(s,action,data) {
    if(!s.online||s.view.mode!=='guest') throw Error('Reconnecting. Review the current value before editing.');
    if(![...SHARED_ACTIONS,'readScriptChunk'].includes(action)) throw Error('This action requires the host.');
    const requestId=randomUUID();
    const {targetId,leaseId,value}=data;
    if(['renewField','releaseField','submitSuggestion'].includes(action)&&
      (s.lease?.targetId!==targetId||s.lease?.id!==leaseId)) throw Error('The field lock ended. Reopen the suggestion against the current value.');
    const key=JSON.stringify([targetId,leaseId,value]);
    const id=action==='submitSuggestion'?
      (s.lastSubmission?.key===key?s.lastSubmission.id:randomUUID()):data.id;
    if(action==='submitSuggestion') s.lastSubmission={key,id};
    const base=action==='acquireField'?s.view.targets?.find(row=>row.id===targetId)?.version:s.lease?.version;
    if(action==='acquireField') s.lastRenew=Date.now();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        s.requests.delete(requestId);
        reject(Error('The host has not confirmed the action. Check the session before retrying.'));
      },12000);
      s.requests.set(requestId,{resolve,reject,timer,action,targetId});
      s.client.send({kind:'action',action,requestId,targetId,leaseId,value,id,beforeVersion:base,index:data.index,digest:data.digest})
        .catch(error=>{clearTimeout(timer);s.requests.delete(requestId);reject(error);});
    });
  }
  async function loadScript(digest){
    const s=active,info=s?.view?.script;
    if(s?.kind!=='guest'||!info||digest!==info.digest||!(/^[a-f0-9]{64}$/.test(digest))||
       !(/^[a-f0-9]{64}$/.test(info.sha256))||!Number.isSafeInteger(info.size)||info.size<1||info.size>2*1024*1024||info.chunkSize!==96*1024)
      throw Error('The original script PDF is unavailable in this session.');
    if(s.pdf?.digest===digest)return s.pdf.bytes;
    const chunks=[], count=Math.ceil(info.size/info.chunkSize);
    for(let first=0;first<count;first+=3){
      const span=Array.from({length:Math.min(3,count-first)},(_,i)=>first+i);
      const group=await Promise.all(span.map(index=>guestRequest(s,'readScriptChunk',{index,digest})));
      if(active!==s||s.view.script?.digest!==digest) throw Error('Script access ended.');
      for(const [i,chunk] of group.entries()){
        const index=span[i],expected=Math.min(info.chunkSize,info.size-index*info.chunkSize);
        if(typeof chunk!=='string'||chunk.length!==Math.ceil(expected/3)*4||!/^[A-Za-z0-9+/=]+$/.test(chunk))
          throw Error('The script transfer was incomplete.');
        const bytes=Buffer.from(chunk,'base64');
        if(bytes.length!==expected)throw Error('The script transfer was incomplete.');
        chunks.push(bytes);
      }
    }
    const bytes=Buffer.concat(chunks,info.size);
    if(!bytes.subarray(0,1024).includes(Buffer.from('%PDF-'))||createHash('sha256').update(bytes).digest('hex')!==info.sha256)
      throw Error('The script transfer failed its integrity check.');
    s.pdf={digest,bytes};
    return bytes;
  }
  function cancelOpening() {
    const token=opening;
    opening=undefined;
    token?.abort();
  }
  async function request(action,data={},origin='planning') {
    if(action==='confirmPeer'){
      if(active?.kind!=='guest'||active.view.mode!=='joining')throw Error('Open a join request first.');
      active.client.confirm();
      return publish();
    }
    if(action==='status') {
      if(typeof data.projectId==='string') displayedProject=data.projectId;
      return publish();
    }
    if(action==='end'||action==='leave') {
      cancelOpening();
      if(active&&(action==='end'?active.kind==='host':active.kind==='guest')) finish(active);
      return publish();
    }
    if(action==='start'||action==='join') {
      if(active||opening) throw Error('End the current session before opening another one.');
      if(lastHost?.reviewing) throw Error('Wait for the previous review decision to finish saving.');
      const token=new AbortController();
      if(action==='start') token.projectId=data.projectId;
      opening=token;
      connectionError=undefined;
      try {
        if(action==='start') {
          const name=nameOf(data.displayName,'Host');
          const source=await project(data.projectId);
          token.scenarioId=source.scenarioId;
          if(token.signal.aborted) return publish();
          let scriptUnavailable=false;
          try {await source.adapter.prepare();} catch {scriptUnavailable=true;}
          if(token.signal.aborted) return publish();
          const client=await transport.startHost({...transportOptions,signal:token.signal});
          if(token.signal.aborted) {void client.end();return publish();}
          const s={...source,kind:'host',client,scriptUnavailable,online:true,peers:new Map(),labels:new Map(),revocations:new Set(),
            state:createCollabState({adapter:source.adapter,hostName:name,maxDevices:32,history:source.history?.history}),review:source.history?.review||[]};
          s.state.host('start');active=s;displayedProject=s.projectId;
          try {await invite(s);}
          catch(error){finish(s);throw error;}
          void poll(s);
        } else {
          const code=data.code, name=nameOf(data.displayName,'Guest');
          const client=await transport.joinHost({...transportOptions,code,name,signal:token.signal});
          if(token.signal.aborted){void client.end();return publish();}
          const s={kind:'guest',client,online:true,view:{mode:'joining'},requests:new Map(),lastHeartbeat:0,lastRenew:0};
          active=s;
          void poll(s);
        }
        return publish();
      } catch(error) {if(token.signal.aborted) return publish();throw error;}
      finally {if(opening===token) opening=undefined;}
    }
    if(active?.kind==='guest') return guestRequest(active,action,data);
    const s=active||lastHost;
    if(!s||(!active&&s.projectId!==displayedProject)) {
      if(LEASE_ACTIONS.includes(action)&&data.localEditor) return {state:publish(),local:true};
      throw Error('Start or join a collaboration session first.');
    }
    if(LEASE_ACTIONS.includes(action)&&data.localEditor) {
      if(!active||!ALL_SCOPES.includes(String(data.targetId).split(':')[0])) return {state:publish(),local:true};
      if(origin==='daily'&&!String(data.targetId).startsWith('daily:')) throw Error('This view is not allowed to edit that field.');
      const target=candidate(s,data.targetId);
      const result=s.state.host(action,{target,leaseId:data.leaseId});
      return {state:publish(),leaseId:result.leaseId};
    }
    if(origin==='daily'){
      const proposal=s.state.host('list').find(row=>row.id===data.id);
      if(proposal?.target.workspace!=='daily'||!['approveSuggestion','declineSuggestion','refreshSuggestion','revertSuggestion'].includes(action))
        throw Error('This suggestion is outside the Daily Sheet.');
    }
    if(action==='forceReleaseField'&&active) {
      const target=candidate(s,data.targetId);
      s.state.host('forceReleaseField',{target});
    } else if(action==='createInvite'&&active) await invite(s);
    else if(['approveJoin','denyJoin','revoke'].includes(action)&&active) {
      const peer=s.peers.get(data.id);
      if(!peer) throw Error('The guest is no longer waiting or connected.');
      if(action==='approveJoin') {
        if(peer.status!=='pending') throw Error('This device is already approved.');
        await s.client.approve(data.id,data.comparison);
        if(active!==s||s.peers.get(data.id)!==peer||peer.status!=='pending') throw Error('The join request ended.');
        s.state.host('approveDevice',{deviceId:data.id,workspaces:ALL_SCOPES,canSuggest:true});
        peer.status='approved';
      } else {
        s.state.host('revokeDevice',{deviceId:data.id});
        s.peers.delete(data.id);
        s.revocations.add(data.id);
        void s.client.revoke(data.id).then(()=>s.revocations.delete(data.id)).catch(()=>{});
      }
      remember(s);
    } else {
      const stateAction={approveSuggestion:'approve',declineSuggestion:'decline',revertSuggestion:'revert',refreshSuggestion:'refresh'}[action];
      if(!stateAction) throw Error('This action is unavailable.');
      s.reviewing=(s.reviewing||0)+1;
      try {
        await s.state.host(stateAction,{id:data.id,note:data.note,resolution:data.resolution});
        remember(s);
      } finally {
        s.reviewing--;
      }
    }
    return publish();
  }
  function changed(projectId,scenarioId) {
    displayedProject=projectId;
    if(opening?.projectId&&(opening.projectId!==projectId||opening.scenarioId&&opening.scenarioId!==scenarioId)) cancelOpening();
    if(active?.kind==='host'&&(active.projectId!==projectId||active.scenarioId!==scenarioId)) finish(active);
    return publish();
  }
  return {request,changed,loadScript,close:()=>{cancelOpening();if(active)finish(active);}};
}

module.exports={createSession};
