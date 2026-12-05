'use strict';

const {randomUUID,createHash}=require('node:crypto');
const {createCollabState}=require('./collab-state.cjs');
const {createPresence,workspaceOf}=require('./collab-presence.cjs');
const {GUEST_LIMIT}=require('./collab-cloudflare/relay-limits.cjs');

const ALL_SCOPES=['lined','shots','schedule','daily','workspace'];
const TARGET_BUDGET={lined:75000,shots:45000,schedule:22000,daily:18000,workspace:12000};
const LEASE_ACTIONS=['acquireField','renewField','releaseField'];
const SHARED_ACTIONS=[...LEASE_ACTIONS,'submitSuggestion','withdrawSuggestion'];
const POLL_MS=900, ACTIVE_POLL_MS=150, PEER_TIMEOUT=8500, RESULT_RETRY_MS=2500;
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

function createSession({transportOptions,transport,project,projectSync,notify,notifyPresence=()=>{},readHistory=()=>null,saveHistory=()=>{}}) {
  let active, lastHost, opening, displayedProject, lastNotice='', connectionError, activeWorkspace, offlineCopy;
  const revisions=projectSync&&require('./collab-project-sync-transfer.cjs').createRevisionHistory();
  const {syncApprovedProject}=projectSync?require('./collab-project-sync-peer.cjs'):{};
  const {prepareSharedView,sharedActivity,sharedViewDigest,showSharedCopy}=projectSync?require('./collab-project-sync-view.cjs'):{};
  const admission=transportOptions?.admissionTrace;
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
  function members(s) {
    return [{id:'host',slot:0,name:s.name,presenceId:'host'},...[...s.peers].filter(([id,peer])=>
      peer.status==='approved'&&!peer.disconnected&&s.client.connected(id)).map(([id,peer])=>({id,slot:peer.slot,name:peer.name,presenceId:peer.presenceId}))];
  }
  const targetAllowed=(s,id)=>s.kind==='host'?s.presenceTargets?.has(id):s.view.targets?.some(row=>row.id===id);
  function hostView(s,peerId) {
    const status=peerId?s.state.guest(peerId,'status'):s.state.host('status');
    const leases=status.leases;
    const projection=s.adapter.projection(ALL_SCOPES,!!peerId);
    const targets=projection.rows.map(row=>{
      const id=targetKey(row), lease=leases.find(item=>targetKey(item.target)===id);
      const viewer=peerId||'host', lined=row.workspace==='lined';
      s.labels.set(id,row.label);
      return {id,label:row.label,kind:row.workspace,value:row.value,version:row.version,
        blocked:row.blocked,options:row.options,lockedBy:lease?.owner.name,
        lockedBySlot:lease?.owner.isHost?0:s.peers.get(lease?.owner.deviceId)?.slot,
        lockedBySelf:lease?.owner.deviceId===viewer||false,
        page:lined?Number(row.field):undefined,pageLabel:lined?'Page '+(Number(row.field)+1):undefined,
        pageText:lined?row.pageText:undefined};
    });
    if(!peerId)s.presenceTargets=new Set(targets.map(row=>row.id));
    const people=members(s).map(({slot,name,presenceId})=>({slot,name,presenceId}));
    const records=peerId?s.state.guest(peerId,'list'):s.state.host('list');
    const suggestions=records.map(record=>decorate(s,record,targets,records,!peerId));
    if(peerId){
      const shared=ALL_SCOPES.flatMap(scope=>budget(targets.filter(row=>row.kind===scope),TARGET_BUDGET[scope]));
      const days=new Set(shared.filter(row=>row.kind==='daily').map(row=>row.id.split(':')[1]));
      return {mode:'guest',online:true,projectTitle:s.title,canSuggest:true,participants:people,participantSlot:s.peers.get(peerId)?.slot,
        targets:shared,suggestions:budget(suggestions.slice(-64),64000),
        dailyNotes:budget(projection.dailyNotes.filter(row=>days.has(row.dayId)),12000),script:s.adapter.scriptInfo()};
    }
    const devices=status.devices.flatMap(device=>{
      const entry=s.peers.get(device.deviceId);
      return entry?[{id:device.deviceId,name:device.name,connected:device.connected,status:device.status,slot:entry.slot,comparison:entry.status==='pending'?s.client.comparison(device.deviceId):undefined}]:[];
    });
    return {mode:'hosting',online:s.online,statusError:s.statusError,projectTitle:s.title,projectId:s.projectId,scriptUnavailable:s.scriptUnavailable,invite:publicInvite(s.invite),
      autoApprove:status.autoApprove,guestLimit:GUEST_LIMIT,participants:people,participantSlot:0,targets,suggestions,
      sharedFiles:s.sharedFiles?.files().map(({id,name,bytes})=>({id,name,bytes})),pendingGuests:devices.filter(device=>device.status==='pending'),
      guests:devices.filter(device=>device.status==='approved')};
  }
  function snapshot() {
    if(!active){
      if(offlineCopy) return {...showSharedCopy(offlineCopy),statusError:connectionError,projectSyncAvailable:true};
      try {
        const saved=lastHost?.projectId===displayedProject?lastHost?.review:readHistory(displayedProject)?.review;
        return {...empty(),suggestions:saved||[],error:connectionError,projectSyncAvailable:!!projectSync};
      } catch(error) {return {...empty(),error:safeMessage(error)};}
    }
    if(active.kind==='host') {
      try {return hostView(active);} catch {return {...empty(),mode:'hosting',online:active.online,
        projectId:active.projectId,projectTitle:active.title,scriptUnavailable:active.scriptUnavailable,invite:publicInvite(active.invite),
        suggestions:active.review};}
    }
    const online=active.online&&active.view.online!==false;
    return {...empty(),...active.view,online,script:online?active.view.script:undefined,
      statusError:active.syncError||active.statusError,comparison:active.client.comparison,verifiedPeer:active.client.confirmed,
      route:active.client.route,syncing:active.syncing};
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
    s.presence.reset();
    connectionError=error;
    clearTimeout(s.timer);
    if(s.kind==='host') {
      for(const peer of s.peers.values()) peer.syncOffer?.peer.close();
      s.state.host('end');
      s.sharedFiles?.clear();
      lastHost=s;
    } else {
      s.syncAbort?.abort(new Error('The session ended before the shared copy could be saved.'));
      if(s.savedCopy) offlineCopy=s.savedCopy;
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
  async function guestAction(s,peerId,message) {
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
    if(target.workspace==='workspace'&&['acquireField','submitSuggestion'].includes(message.action)&&
       !hostView(s,peerId).targets.some(row=>row.id===message.targetId))
      throw Error('This field is outside the shared workspace.');
    proposalLabel(s,target);
    const args={target,leaseId:message.leaseId};
    if(message.action==='acquireField'&&s.adapter.read(target).version!==message.beforeVersion)
      throw Error('The approved field changed. Review the latest value before editing.');
    if(message.action==='submitSuggestion') {
      const value=s.adapter.validateValue(target,message.value);
      s.reviewing=(s.reviewing||0)+1;
      try {
        const result=await s.state.guest(peerId,'submit',{...args,id:message.id,value,beforeVersion:message.beforeVersion});
        remember(s);
        return {decision:result.status,receiptId:result.id};
      } finally {s.reviewing--;}
    }
    return s.state.guest(peerId,message.action,args);
  }
  async function hostMessages(s,entries) {
    for(const {peerId,inviteId,message} of entries) {
      if(active!==s) return;
      if(!message||typeof message!=='object') continue;
      let peer=s.peers.get(peerId);
      if(!peer) {
        if(!s.invite||s.invite.inviteId!==inviteId||message.kind!=='join'||s.peers.size>=GUEST_LIMIT) {
          await s.client.revoke(peerId).catch(()=>{});continue;
        }
        s.invite=undefined;
        try{s.state.guest(peerId,'requestJoin',{name:nameOf(message.name,'Guest')});}
        catch{await s.client.revoke(peerId).catch(()=>{});continue;}
        peer={status:'pending',seen:Date.now(),name:nameOf(message.name,'Guest'),sync:!!projectSync&&message.projectSync===true};
        s.peers.set(peerId,peer);
        await s.client.send(peerId,{kind:'waiting'}).catch(()=>{});
        continue;
      }
      if(message.kind==='qa-view-ack'){
        if(admission&&peer.status==='approved'&&peer.qaViewSent&&!peer.qaViewAcknowledged&&s.client.connected(peerId)){
          peer.qaViewAcknowledged=true;
          admission('snapshot_acknowledged');
        }
        continue;
      }
      if(message.kind==='presence') {
        if(peer.status==='approved'&&!peer.disconnected&&s.client.connected(peerId))
          s.presence.receive(peerId,message.payload,id=>targetAllowed(s,id),s.client.route(peerId)?.[0]==='websocket');
        continue;
      }
      peer.seen=Date.now();
      if(peer.disconnected) {
        s.state.host('reconnect',{deviceId:peerId});
        peer.disconnected=false;
      }
      if(message.kind==='project-sync-request'||message.kind==='project-sync-finished') {
        await hostSyncRequest(s,peerId,peer,message);
        continue;
      }
      if(message.kind!=='action'||typeof message.requestId!=='string'||!/^[a-f0-9-]{36}$/.test(message.requestId)) continue;
      let result;
      try {
        if(peer.status!=='approved') throw Error('The host has not approved this device.');
        const output=await guestAction(s,peerId,message);
        result={kind:'result',requestId:message.requestId,leaseId:output?.leaseId,chunk:output?.chunk,
          decision:output?.decision,receiptId:output?.receiptId};
      } catch(error) {result={kind:'result',requestId:message.requestId,error:safeMessage(error)};}
      await s.client.send(peerId,result).catch(()=>{});
    }
  }
  async function hostSyncRequest(s,id,peer,message) {
    const offer=peer.syncOffer;
    if(!peer.sync||peer.status!=='approved'||peer.disconnected||!offer||offer.id!==message.offer) return;
    if(message.kind==='project-sync-finished') {
      offer.peer.close();
      offer.finished=true;
      return;
    }
    if(typeof message.requestId!=='string'||!/^[a-f0-9-]{36}$/.test(message.requestId)) return;
    const frame={kind:'project-sync-result',offer:offer.id,requestId:message.requestId};
    try { frame.result=await offer.peer.request(message.action,message.data); }
    catch(error) { frame.error=safeMessage(error); }
    if(active!==s||s.peers.get(id)!==peer||!s.client.syncBinding(id)) return;
    await s.client.send(id,frame).catch(()=>{});
  }
  async function hostSyncView(s,id,peer,view) {
    const {files,contents}=s.sharedFiles?.snapshot()??{files:[],contents:new Map()};
    const activity=sharedActivity(view), serialized=JSON.stringify(activity);
    const digest=sharedViewDigest(view,files);
    let offer=peer.syncOffer;
    if(offer&&!offer.finished&&Date.now()>=offer.until) {
      offer.peer.close();
      offer.finished=true;
    }
    if(offer&&!offer.finished&&offer.digest!==digest) return;
    if(!offer||offer.digest!==digest) {
      const project={projectId:s.projectId,scenarioId:s.scenarioId};
      const binding=()=>active===s&&s.peers.get(id)===peer&&peer.status==='approved'&&!peer.disconnected?
        s.client.syncBinding(id):undefined;
      offer=prepareSharedView({cache:projectSync.cache,history:revisions,project,binding,view,files,contents});
      offer.until=Date.now()+90_000;
      try { await s.client.send(id,{kind:'project-sync-offer',offer:offer.id,activity}); }
      catch(error) { offer.peer.close();throw error; }
      peer.syncOffer=offer;
    } else if(offer.activity!==serialized) await s.client.send(id,{kind:'project-sync-activity',offer:offer.id,activity});
    offer.activity=serialized;
  }
  async function pollHost(s) {
    const entries=await s.client.poll();
    if(active!==s) return;
    const live=new Set(s.client.peerIds);
    for(const [id,peer] of s.peers) {
      if(!live.has(id)){
        peer.syncOffer?.peer.close();
        s.state.host('retireDevice',{deviceId:id});s.peers.delete(id);s.presence.remove(id);
      } else if(s.client.connected(id)&&!peer.transportReady) {
        // Human verification and initial route selection are governed by the handshake deadline.
        peer.transportReady=true;
        peer.seen=Date.now();
      } else if(peer.transportReady&&!peer.disconnected&&s.client.route?.(id)?.[0]!=='websocket'&&Date.now()-peer.seen>PEER_TIMEOUT) {
        peer.disconnected=true;s.state.host('disconnect',{deviceId:id});s.presence.remove(id);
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
      if(peer.sync){
        try {await hostSyncView(s,id,peer,view);}
        catch(error) {
          if(error.status===404) {
            peer.syncOffer?.peer.close();
            s.state.host('retireDevice',{deviceId:id});
            s.peers.delete(id);s.presence.remove(id);
          } else if(!peer.syncError) {
            peer.syncError=true;
            try{await s.client.send(id,{kind:'project-sync-unavailable'});}catch{}
          }
        }
        continue;
      }
      const serialized=JSON.stringify(view);
      if(serialized===peer.previousView) continue;
      const observed=!!admission&&!peer.qaViewSent;
      try {
        await s.client.send(id,{kind:'view',view,...(observed?{qaObservation:true}:{})});
        peer.previousView=serialized;
        if(observed){
          peer.qaViewSent=true;
          admission('snapshot_sent',view.targets.length);
        }
      } catch(error) {
        if(observed)admission('snapshot_send_failed');
        if(error.status!==404)throw error;
        s.state.host('retireDevice',{deviceId:id});
        s.peers.delete(id);s.presence.remove(id);
      }
    }
    if(active!==s)return;
    s.presence.host(members(s),id=>s.client.route?.(id),(id,packet)=>s.client.presence?.(id,packet));
    if(s.invite?.expiresAt<=Date.now()) s.invite.code=undefined;
    s.online=true;
    s.statusError=undefined;
  }
  function resultFor(s,message) {
    const waiting=s.requests.get(message.requestId);
    if(!waiting) return;
    clearTimeout(waiting.timer);
    s.requests.delete(message.requestId);
    if(waiting.action==='acquireField')admission?.(message.leaseId&&!message.error?'field_lease_available':'field_lease_rejected');
    if(message.error) waiting.reject(Error(message.error));
    else {
      if(waiting.action==='acquireField') {
        const current=s.view.targets?.find(row=>row.id===waiting.targetId);
        if(current) s.lease={targetId:waiting.targetId,id:message.leaseId,version:current.version};
      } else if(['submitSuggestion','releaseField'].includes(waiting.action)&&s.lease?.id===waiting.leaseId) s.lease=undefined;
      waiting.resolve(waiting.action==='readScriptChunk'?message.chunk:{state:publish(),leaseId:message.leaseId,
        decision:message.decision,receiptId:message.receiptId});
    }
  }
  function sharedRequest(s,offer,action,data) {
    const requestId=randomUUID();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        s.requests.delete(requestId);
        reject(Error('The host did not finish sending the shared copy.'));
      },12000);
      s.requests.set(requestId,{resolve,reject,timer,syncOffer:offer});
      s.client.send({kind:'project-sync-request',offer,action,data,requestId}).catch(error=>{
        clearTimeout(timer);s.requests.delete(requestId);reject(error);
      });
    });
  }
  function guestSyncMessages(s,message) {
    if(projectSync&&message?.kind==='project-sync-unavailable') {
      s.syncError='The shared revision could not be prepared. Your saved copy is still available.';
      return;
    }
    if(!projectSync||typeof message?.offer!=='string'||!/^[a-f0-9-]{36}$/.test(message.offer)) return;
    if(message.kind==='project-sync-offer'&&message.offer!==s.syncOffer) {
      s.syncAbort?.abort(new Error('A newer shared revision was offered.'));
      const token=new AbortController();
      s.syncAbort=token;s.syncOffer=message.offer;s.syncActivity=message.activity;s.syncError=undefined;
      s.syncing=true;
      const binding=()=>active===s?s.client.syncBinding():undefined;
      void syncApprovedProject({cache:projectSync.cache,binding,signal:token.signal,
        request:(action,data)=>sharedRequest(s,message.offer,action,data)}).then(copy=>{
        if(active!==s||token.signal.aborted) return;
        s.savedCopy=copy;
        s.committedOffer=message.offer;s.syncing=false;
        s.view=showSharedCopy(copy,s.syncActivity);
        publish();
      }).catch(error=>{
        if(active!==s||token.signal.aborted) return;
        s.syncError=safeMessage(error);
        s.syncing=false;
        publish();
      }).finally(()=>{
        if(active===s&&!token.signal.aborted)
          return s.client.send({kind:'project-sync-finished',offer:message.offer}).catch(()=>{});
      });
      return;
    }
    if(s.syncOffer!==message.offer) return;
    if(message.kind==='project-sync-activity') {
      s.syncActivity=message.activity;
      if(s.savedCopy&&s.committedOffer===message.offer&&!s.syncError) s.view=showSharedCopy(s.savedCopy,s.syncActivity);
    } else if(message.kind==='project-sync-result') {
      const waiting=s.requests.get(message.requestId);
      if(waiting?.syncOffer!==message.offer) return;
      clearTimeout(waiting.timer);s.requests.delete(message.requestId);
      if(message.error) waiting.reject(Error(message.error));
      else waiting.resolve(message.result);
    }
  }
  async function pollGuest(s) {
    const entries=await s.client.poll();
    if(active!==s) return;
    for(const {message} of entries) {
      guestSyncMessages(s,message);
      if(message?.kind==='view'&&message.view?.mode==='guest') {
       if(s.lease&&!message.view.targets?.find(row=>row.id===s.lease.targetId)?.lockedBySelf) s.lease=undefined;
       const observe=!!admission&&message.qaObservation===true&&!s.qaViewReceived;
       if(observe)admission('snapshot_received',message.view.targets?.length);
       s.view=message.view;
       if(observe){
         s.qaViewReceived=true;
         admission('workspace_applied',s.view.targets?.length);
         // A single diagnostic receipt over the already authenticated stream.
         void Promise.resolve().then(()=>s.client.send({kind:'qa-view-ack'}))
           .catch(()=>admission('snapshot_ack_failed'));
       }
      }
      if(message?.kind==='result') resultFor(s,message);
      if(message?.kind==='presence'&&s.view.mode==='guest')
        s.presence.guestReceive(message.payload,s.view.participants,s.view.participantSlot,id=>targetAllowed(s,id));
    }
    s.online=s.client.hostPresent!==false;
    if(s.online)s.statusError=undefined;
    if(!s.online) {s.lease=undefined;s.presence.reset();return;}
    if(!s.client.paired) return;
    for(const waiting of s.requests.values()) {
      if(waiting.retryAt&&Date.now()>=waiting.retryAt) {
        // The initial write may already have committed. Replay the exact submission on the same authenticated peer.
        waiting.retryAt=undefined;
        void s.client.send(waiting.packet).catch(()=>{});
      }
    }
    if(s.lease&&s.view.targets?.find(row=>row.id===s.lease.targetId)?.lockedBySelf===false&&Date.now()-s.lastRenew>3000) s.lease=undefined;
    if(s.lease&&Date.now()-s.lastRenew>5000) {
      s.lastRenew=Date.now();
      void guestRequest(s,'renewField',{targetId:s.lease.targetId,leaseId:s.lease.id}).catch(()=>{s.lease=undefined;});
    }
    if(s.client.route?.[0]!=='websocket'&&Date.now()-s.lastHeartbeat>3000) {
      await s.client.send({kind:'heartbeat'});
      s.lastHeartbeat=Date.now();
    }
    if(s.view.mode==='guest'&&Array.isArray(s.view.participants))s.presence.guest(s.client.route,packet=>s.client.presence?.(packet));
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
      s.presence.reset();
      s.statusError=safeMessage(error);
    }
    if(active===s) {
      publish();
      const paired=s.kind==='host'?[...s.peers.keys()].some(id=>s.client.connected(id)):s.client.paired;
      s.timer=setTimeout(()=>void poll(s),paired?ACTIVE_POLL_MS:POLL_MS);
      s.timer.unref();
    }
  }
  function guestRequest(s,action,data) {
    if(!s.online||s.view.mode!=='guest') throw Error('Reconnecting. Review the current value before editing.');
    if(s.syncing&&action==='acquireField') throw Error('Wait for the latest shared copy before editing.');
    if(![...SHARED_ACTIONS,'readScriptChunk'].includes(action)) throw Error('This action requires the host.');
    const requestId=randomUUID();
    const {targetId,leaseId,value}=data;
    const submitting=action==='submitSuggestion';
    const key=submitting?JSON.stringify([targetId,leaseId,value]):undefined;
    const previous=submitting&&s.lastSubmission?.key===key?s.lastSubmission:undefined;
    if(['renewField','releaseField','submitSuggestion'].includes(action)&&!previous&&
      (s.lease?.targetId!==targetId||s.lease?.id!==leaseId)) throw Error('The field lock ended. Reopen the suggestion against the current value.');
    const id=submitting?(previous?.id||randomUUID()):data.id;
    const base=action==='acquireField'?s.view.targets?.find(row=>row.id===targetId)?.version:previous?.base??s.lease?.version;
    if(submitting) s.lastSubmission={key,id,base};
    const packet={kind:'action',action,requestId,targetId,leaseId,value,id,beforeVersion:base,index:data.index,digest:data.digest};
    if(action==='acquireField'){
      s.lastRenew=Date.now();
      admission?.('field_lease_requested');
    }
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        s.requests.delete(requestId);
        reject(Error('The host has not confirmed the action. Check the session before retrying.'));
      },12000);
      s.requests.set(requestId,{resolve,reject,timer,action,targetId,leaseId,packet,retryAt:submitting?Date.now()+RESULT_RETRY_MS:undefined});
      s.client.send(packet).catch(error=>{clearTimeout(timer);s.requests.delete(requestId);reject(error);});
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
    if(projectSync&&origin==='planning'&&action==='saveSharedFile') {
      const copy=active?.kind==='guest'?active.savedCopy:offlineCopy;
      const file=copy?.snapshot.files.find(entry=>entry.id===data.id);
      if(!file||!copy.availableFileIds.includes(file.id))throw Error('This file is unavailable in the saved shared copy.');
      const bytes=await projectSync.cache.readAttachment({scope:copy.snapshot.scope,id:file.id});
      if(!bytes)throw Error('This file is unavailable in the saved shared copy.');
      await projectSync.saveCopy(file.name,bytes);
      return publish();
    }
    if(projectSync&&origin==='planning'&&!active&&!opening) {
      if(action==='listSharedCopies') return projectSync.cache.list();
      if(action==='openSharedCopy') {
        const copy=await projectSync.cache.read(data.scope);
        if(!active&&!opening) offlineCopy=copy;
        return publish();
      }
      if(action==='forgetSharedCopy') {
        await projectSync.cache.forget(data.scope);
        if(offlineCopy?.snapshot.scope.host===data.scope.host&&offlineCopy.snapshot.scope.project===data.scope.project)
          offlineCopy=undefined;
        return publish();
      }
    }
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
      else if(action==='leave') offlineCopy=undefined;
      return publish();
    }
    if(action==='start'||action==='join') {
      if(active||opening) throw Error('End the current session before opening another one.');
      if(lastHost?.reviewing) throw Error('Wait for the previous review decision to finish saving.');
      const token=new AbortController();
      if(action==='start') token.projectId=data.projectId;
      opening=token;
      offlineCopy=undefined;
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
          const s={...source,kind:'host',client,name,presence:createPresence({notify:notifyPresence}),scriptUnavailable,online:true,peers:new Map(),labels:new Map(),revocations:new Set(),
            sharedFiles:projectSync?.selection(),
            state:createCollabState({adapter:source.adapter,hostName:name,maxDevices:GUEST_LIMIT,history:source.history?.history}),review:source.history?.review||[]};
          s.state.host('start');active=s;displayedProject=s.projectId;
          s.presence.setWorkspace(activeWorkspace);
          try {await invite(s);}
          catch(error){finish(s);throw error;}
          void poll(s);
        } else {
          const code=data.code, name=nameOf(data.displayName,'Guest');
          const client=await transport.joinHost({...transportOptions,projectSync:!!projectSync,code,name,signal:token.signal});
          if(token.signal.aborted){void client.end();return publish();}
          const s={kind:'guest',client,presence:createPresence({notify:notifyPresence}),online:true,view:{mode:'joining'},requests:new Map(),lastHeartbeat:0,lastRenew:0};
          active=s;
          s.presence.setWorkspace(workspaceOf(activeWorkspace,true));
          void poll(s);
        }
        return publish();
      } catch(error) {if(token.signal.aborted) return publish();throw error;}
      finally {if(opening===token) opening=undefined;}
    }
    if(active?.kind==='guest') return guestRequest(active,action,data);
    const s=active||lastHost;
    if(active?.kind==='host'&&origin==='planning'&&active.sharedFiles) {
      if(action==='addSharedFile') {
        const selection=await projectSync.choose();
        if(active!==s||!selection) return publish();
        await s.sharedFiles.set(data.id,selection,()=>active===s);
        return publish();
      }
      if(action==='removeSharedFile') {
        s.sharedFiles.remove(data.id);
        return publish();
      }
    }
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
    if(action==='setAutoApprove'&&active) {
      s.state.host('setAutoApprove',{enabled:data.enabled});
    } else if(action==='forceReleaseField'&&active) {
      const target=candidate(s,data.targetId);
      s.state.host('forceReleaseField',{target});
    } else if(action==='createInvite'&&active) await invite(s);
    else if(['approveJoin','denyJoin','revoke'].includes(action)&&active) {
      const peer=s.peers.get(data.id);
      if(!peer) throw Error('The guest is no longer waiting or connected.');
      if(action==='approveJoin') {
        if(peer.status!=='pending') throw Error('This device is already approved.');
        if(s.sharedFiles) await s.sharedFiles.refresh(()=>active===s&&s.peers.get(data.id)===peer&&peer.status==='pending');
        if(active!==s||s.peers.get(data.id)!==peer||peer.status!=='pending') throw Error('The join request ended.');
        admission?.('host_approval_requested');
        try{await s.client.approve(data.id,data.comparison);}
        catch(error){admission?.('host_approval_failed');throw error;}
        if(active!==s||s.peers.get(data.id)!==peer||peer.status!=='pending') throw Error('The join request ended.');
        s.state.host('approveDevice',{deviceId:data.id,workspaces:ALL_SCOPES,canSuggest:true});
        peer.slot=Array.from({length:GUEST_LIMIT},(_,index)=>index+1).find(slot=>
          ![...s.peers.values()].some(other=>other.slot===slot));
        peer.presenceId=randomUUID();
        peer.status='approved';
        admission?.('host_approval_acknowledged');
      } else {
        peer.syncOffer?.peer.close();
        s.state.host('revokeDevice',{deviceId:data.id});
        s.peers.delete(data.id);s.presence.remove(data.id);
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
  function presence(packet) {
    const s=active;
    if(!s||!s.online||(s.kind==='guest'&&s.view.mode!=='guest'))return;
    s.presence.submit(packet,id=>targetAllowed(s,id));
  }
  function workspace(key) {
    activeWorkspace=workspaceOf(key,active?.kind==='guest');
    active?.presence.setWorkspace(activeWorkspace);
  }
  return {request,changed,loadScript,presence,workspace,isGuest:()=>active?.kind==='guest'||!!offlineCopy,close:()=>{cancelOpening();if(active)finish(active);}};
}

module.exports={createSession};
