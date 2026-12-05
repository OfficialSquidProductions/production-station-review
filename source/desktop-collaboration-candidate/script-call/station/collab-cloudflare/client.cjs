'use strict';

const {hkdfSync}=require('node:crypto');
const {seal,open}=require('../collab-relay/crypto.cjs');
const {randomCode,normalizeCode,lookup,commitment,ephemeralKey,pair,wipe,token,id}=require('./identity.cjs');
const {channel,PeerClosed}=require('./stream.cjs');
const {createSocket,createHostRelay}=require('./websocket.cjs');
const {GUEST_LIMIT}=require('./relay-limits.cjs');

const ARM_MS=110_000, DIRECT_MS=17_000, RELAY_MS=17_000, QUIET_MS=9000, PULSE_MS=3000;
const diagnosticHttp=new Set(['join','guest-poll','relay-offer','relay-accept','relay-ticket-guest','relay-ticket-host','offer','answer']);
const HEX32=/^[a-f0-9]{32}$/;
const HEX64=/^[a-f0-9]{64}$/;
const names=['welcome','introduce','offer','answer','relay-offer'];
const need=(ok,message)=>{if(!ok)throw Error(message);};

function connect({endpoint,admission,deviceAccess,loopback,signal,request=fetch,admissionTrace}){
  let url;
  try{url=new URL(endpoint);}catch{throw Error('Online collaboration is unavailable in this build.');}
  const qa=loopback===true&&url.hostname==='127.0.0.1'&&url.protocol==='http:';
  need((url.protocol==='https:'||qa)&&!url.username&&!url.password&&url.pathname==='/'&&!url.search&&!url.hash,
    'The collaboration service requires HTTPS.');
  need(deviceAccess||(typeof admission==='string'&&HEX64.test(admission)),'This device is not admitted to online collaboration.');
  const secret=token();
  return async (op,body,{opening=false,retry=false}={})=>{
    const report=admissionTrace&&diagnosticHttp.has(op)?'http_'+op.replaceAll('-','_'):undefined;
    for(let attempt=0; ;attempt++){
      let responseReceived=false;
      try {
        const limit=AbortSignal.timeout(3500);
        const payload=JSON.stringify(body);
        const authorization=deviceAccess?await deviceAccess.http(op,secret,payload):{authorization:'Bearer '+admission};
        const response=await request(new URL('/station/v1/'+op,url),{method:'POST',redirect:'error',
          credentials:'omit',cache:'no-store',signal:opening&&signal?AbortSignal.any([signal,limit]):limit,
          headers:{'content-type':'application/json',...authorization,'x-station-session':secret},
          body:payload});
        responseReceived=true;
        if(report)admissionTrace(report,Math.floor(response.status/100));
        if(!response.ok){
          await response.body?.cancel();
          const error=new Error({
            403:'This device is not authorized for online collaboration.',
            404:op==='join'?'The code expired, was used, or is invalid.':'The session or join request ended.',
            409:'This connection step is no longer valid.',
            423:'Online collaboration is paused.',
            429:op==='relay-offer'?'No encrypted relay capacity is available for this connection.':
              deviceAccess?'Online collaboration reached a limit. Try again later.':'Too many attempts. Try again in a minute.',
            503:'The collaboration service is busy or temporarily offline.'
          }[response.status]||'The service rejected the connection request.');
          error.status=response.status;
          throw error;
        }
        const chunks=[];
        let size=0;
        if(!response.body)throw Error();
        for await(const chunk of response.body){
          if((size+=chunk.length)>300_000)throw Error();
          chunks.push(chunk);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch(error) {
        if(report&&!responseReceived)admissionTrace(report,0);
        if(retry&&attempt===0&&!signal?.aborted&&(!error.status||error.status===503))continue;
        if(error.status)throw error;
        const unavailable=new Error('Could not reach the collaboration service. Check your connection and retry.');
        unavailable.status=503;
        throw unavailable;
      }
    }
  };
}
function frame(keys,op,message){
  return seal(keys.encode,{op,message},names.indexOf(op)+1);
}
function reveal(keys,op,value){
  const result=open(keys.decode,value);
  need(result.seq===names.indexOf(op)+1&&result.message?.op===op,'Could not verify the connection message.');
  return result.message.message;
}
function frameKeys(pairing,relay){
  const purpose=Buffer.from(relay?'station websocket v1':'station direct v1');
  const copy=value=>({key:Buffer.from(hkdfSync('sha256',value.key,Buffer.alloc(0),purpose,32)),binding:value.binding});
  return {encode:copy(pairing.data.encode),decode:copy(pairing.data.decode)};
}
function startDirect(peer,options,host){
  peer.stream=channel(options.createRtc({host,iceServers:options.stunServers||[]}),frameKeys(peer.pairing,false),options.trace);
}
async function openRelay(peer,options,request,active){
  const socket=await createSocket({...options,request});
  if(!active()){socket.close();return;}
  peer.stream=channel(socket,frameKeys(peer.pairing,true),options.trace);
}
function joined(row){
  need(row&&HEX32.test(row.peerId)&&HEX64.test(row.inviteId)&&row.frames&&Number.isInteger(row.phase)&&row.phase>=0&&row.phase<=4,
    'Invalid connection status.');
  return row;
}

function activeLease(opened,access,trace){
  const renewable=opened.renewable===true&&access?.renewable===true;
  let until=opened.expiresAt, syncAt=0, retryAt=0, interrupted=false;
  trace?.('lease_opened',Math.max(0,until-Date.now()));
  return {
    renewable,
    get until(){return until;},
    due(now){return renewable&&now>=retryAt&&(now>=syncAt||now>=access.refreshAt);},
    async poll(send){
      if(!renewable)return send();
      try{
        if(Date.now()>=retryAt)await access.renew();
        const reply=await send();
        need(Number.isSafeInteger(reply.expiresAt)&&reply.expiresAt>Date.now(),'Online access could not be renewed.');
        until=reply.expiresAt;
        const now=Date.now();
        trace?.('lease_synced',until-now);
        syncAt=now+Math.min(30_000,Math.max(500,(until-now)/3));
        retryAt=0;
        interrupted=false;
        return reply;
      }catch(error){
        trace?.(({403:'lease_access_denied',404:'lease_ended',423:'lease_paused',
          429:'lease_quota',503:'lease_unavailable'})[error.status]||'lease_fault');
        retryAt=Date.now()+2000;
        interrupted=true;
        throw error;
      }
    },
    expired(){trace?.('lease_expired');return new PeerClosed(interrupted?
      'Online access could not be renewed. Saved work is still available locally.':
      'The session ended or expired.');},
    stop(){access?.stopRenewal?.();}
  };
}

async function startHost(options){
  if(options.deviceAuthorization)options={...options,deviceAccess:await options.deviceAuthorization(options)};
  const request=connect(options), roomId=id();
  const opened=await request('start',{roomId},{opening:true,retry:true});
  const lease=activeLease(opened,options.deviceAccess,options.trace);
  need(Number.isSafeInteger(lease.until)&&lease.until>Date.now(),'The session expired.');
  const req=(op,body={},opts)=>request(op,{roomId,...body},opts);
  const invites=new Map(), peers=new Map(), removals=new Set();
  const hostRelay=createHostRelay(options);
  let closed=false, pollInFlight, lastSignaling=0, pending=[], invitationBusy=false, accessLost;
  async function remove(peerId,notify=false){
    const peer=peers.get(peerId);
    peers.delete(peerId);
    removals.add(peerId);
    peer?.stream?.close(notify);
    wipe(peer?.pairing);
    try{await req('revoke',{peerId},{retry:true});removals.delete(peerId);}
    catch(error){
      if(error.status===423)accessLost=error.message;
      if(error.status===404||error.status===423)removals.delete(peerId);
    }
  }
  async function offer(peer,peerId){
    startDirect(peer,options,true);
    peer.deadline=Date.now()+DIRECT_MS+8000;
    const description=await peer.stream.rtc.offer();
    if(closed||peers.get(peerId)!==peer)return;
    await req('offer',{peerId,frame:frame(peer.pairing.signal,'offer',description)},{retry:true});
    peer.deadline=Date.now()+(options.localDeadlineMs||DIRECT_MS);
  }
  async function selectRelay(peer,peerId){
    peer.stream?.close();
    peer.stream=undefined;
    peer.relay=true;
    peer.deadline=Date.now()+RELAY_MS;
    await req('relay-offer',{peerId,frame:frame(peer.pairing.signal,'relay-offer',{mode:'websocket-v1'})},{retry:true});
  }
  async function update(){
    let rows;
    try{({peers:rows}=await lease.poll(()=>req('host-poll')));}
    catch(error){
      if(options.deviceAccess&&[403,404,423].includes(error.status))accessLost=error.message;
      throw error;
    }
    if(closed)return;
    need(Array.isArray(rows)&&rows.length<=GUEST_LIMIT,'Invalid guest list.');
    const live=new Set(rows.map(row=>joined(row).peerId));
    for(const peerId of removals) if(!live.has(peerId))removals.delete(peerId);
    for(const [peerId,peer] of peers)if(!live.has(peerId)&&(!peer.connected||options.deviceAccess))void remove(peerId,true);
    for(const raw of rows){
      const {peerId,inviteId,guestKey,phase,frames,relay}=joined(raw);
      if(removals.has(peerId))continue;
      let peer=peers.get(peerId);
      try {
        if(!peer){
          const inv=invites.get(inviteId);
          if(!inv||Date.now()>=inv.expiresAt) {void remove(peerId);continue;}
          const pairing=pair({local:inv.key,remote:guestKey,roomId,peerId,inviteId,host:true,expected:inv.commitment});
          peer={pairing,inviteId,deadline:Date.now()+ARM_MS,welcome:inv.key.publicKey};
          peers.set(peerId,peer);
          invites.delete(inviteId);
        }
        if((phase===4||lease.renewable&&relay?.accepted)&&Number.isSafeInteger(raw.expiresAt))
          peer.accessUntil=raw.expiresAt;
        if(phase===0)await req('welcome',{peerId,key:peer.welcome},{retry:true});
        if(phase>=2&&!peer.reported){
          const intro=reveal(peer.pairing.signal,'introduce',frames.introduce);
          need(typeof intro?.name==='string'&&intro.name.length<=80,'Invalid device name.');
          pending.push({peerId,inviteId,message:{kind:'join',name:intro.name,...(intro.projectSync===1?{projectSync:true}:{})}});
          peer.reported=true;
        }
        if(peer.relay&&!peer.stream&&relay?.accepted){
          const socket=await hostRelay.attach(peerId,(op,body,opts)=>req(op,{peerId,...body},opts));
          if(closed||peers.get(peerId)!==peer)socket.close();
          else peer.stream=channel(socket,frameKeys(peer.pairing,true),options.trace);
        }else if(!peer.relay&&peer.stream&&!peer.answered&&frames.answer){
          await peer.stream.rtc.accept(reveal(peer.pairing.signal,'answer',frames.answer));
          peer.answered=true;
        }
      } catch(error){
        if(error.status!==503&&error.status!==429)void remove(peerId);
      }
    }
  }
  return {
    get peerIds(){return [...peers.keys()];},
    comparison(peerId){return peers.get(peerId)?.pairing.sas;},
    syncBinding(peerId){
      const peer=peers.get(peerId);
      if(!closed&&peer?.approved&&peer.stream?.ready) return peer.pairing.syncBinding;
    },
    async invite(){
      need(!closed&&!invitationBusy,'Wait for the current code request to finish.');
      need(peers.size<GUEST_LIMIT,'This session already has four guests.');
      need(![...peers.values()].some(peer=>!peer.approved),'Approve or decline the waiting device before creating a new code.');
      invitationBusy=true;
      try {
        for(let attempt=0;attempt<3;attempt++){
          const code=randomCode(), inviteId=lookup(code), key=ephemeralKey(), committed=commitment(key.publicKey,inviteId);
          try {
            const {expiresAt}=await req('invite',{lookup:inviteId,commitment:committed},{retry:true});
            need(!closed&&Number.isSafeInteger(expiresAt),'The session ended.');
            invites.clear();
            invites.set(inviteId,{key,commitment:committed,expiresAt});
            return {code,inviteId,expiresAt};
          } catch(error){if(error.status!==409)throw error;}
        }
        throw Error('Could not create a new code. Try again.');
      } finally {invitationBusy=false;}
    },
    async approve(peerId,comparison){
      const peer=peers.get(peerId);
      need(!closed&&peer?.reported&&!peer.approved&&Date.now()<peer.deadline,'The join request expired.');
      need(typeof comparison==='string'&&comparison===peer.pairing.sas,'The connection check does not match. Ask the guest to read it to you.');
      peer.approved=true;
      peer.switching=true;
      try {
        try {await offer(peer,peerId);}
        catch(error){
          if(!options.fallback||closed||peers.get(peerId)!==peer)throw error;
          await selectRelay(peer,peerId);
        }
      }catch(error){void remove(peerId);throw error;}
      finally {peer.switching=false;}
    },
    async poll(){
      if(accessLost)throw new PeerClosed(accessLost);
      if(closed||Date.now()>=lease.until)throw lease.expired();
      const now=Date.now();
      for(const [inviteId,invite] of invites)if(now>=invite.expiresAt+ARM_MS)invites.delete(inviteId);
      const expiringPeer=lease.renewable&&[...peers.values()].some(peer=>peer.accessUntil&&peer.accessUntil<=now+4000);
      const needsSignaling=lease.due(now)||expiringPeer||invites.size||removals.size||[...peers.values()].some(peer=>!peer.connected)||
        (options.deviceAccess&&now-lastSignaling>=30_000);
      if(needsSignaling&&!pollInFlight&&now-lastSignaling>=900){
        lastSignaling=now;
        pollInFlight=update().finally(()=>{pollInFlight=undefined;});
        pollInFlight.catch(()=>{});
      }
      if(pollInFlight&&(expiringPeer||![...peers.values()].some(peer=>peer.connected))){
        try{await pollInFlight;}
        catch(error){if(accessLost)throw new PeerClosed(accessLost);throw error;}
      }
      const entries=pending;
      pending=[];
      for(const [peerId,peer] of peers){
        if(peer.accessUntil&&now>=peer.accessUntil){void remove(peerId);continue;}
        if(peer.switching)continue;
        try {
          if(peer.stream&&(peer.relay||peer.answered)){
            const frames=await peer.stream.poll();
            entries.push(...frames.map(message=>({peerId,inviteId:peer.inviteId,message})));
            if(peer.stream.ready){
              peer.connected=true;
              if(!peer.relay&&Date.now()-(peer.lastPulse||0)>PULSE_MS){
                await peer.stream.send({kind:'transport-pulse'});
                peer.lastPulse=Date.now();
              }
              continue;
            }
          }
          if(Date.now()<peer.deadline)continue;
        } catch {
          if(peer.connected||peer.relay){void remove(peerId);continue;}
        }
        if(peer.approved&&!peer.relay&&options.fallback){
          try{await selectRelay(peer,peerId);continue;}catch{}
        }
        void remove(peerId,true);
      }
      return entries;
    },
    route(peerId){return peers.get(peerId)?.stream?.route;},
    connected(peerId){return peers.get(peerId)?.stream?.ready===true;},
    send(peerId,message){
      if(message.kind==='waiting')return;
      const peer=peers.get(peerId);
      if(!peer?.stream?.ready||Date.now()>=lease.until||Date.now()>=peer.accessUntil)
        throw new PeerClosed('The guest connection ended.');
      return peer.stream.send(message);
    },
    presence(peerId,payload){
      const peer=peers.get(peerId);
      if(!closed&&Date.now()<lease.until&&!(Date.now()>=peer?.accessUntil))peer?.stream?.offerPresence(payload);
    },
    revoke(peerId){return remove(peerId,true);},
    async end(){
      if(closed)return;
      closed=true;
      lease.stop();
      for(const peer of peers.values()){
        peer.stream?.close(true);
        wipe(peer.pairing);
      }
      peers.clear();
      invites.clear();
      hostRelay.close();
      try{await req('end',{},{retry:true});}catch{}
    }
  };
}

async function joinHost(options){
  const inviteId=lookup(options.code);
  if(options.deviceAuthorization)options={...options,deviceAccess:await options.deviceAuthorization(options)};
  const request=connect(options), key=ephemeralKey();
  const opened=await request('join',{lookup:inviteId,key:key.publicKey},{opening:true,retry:true});
  const {roomId,peerId,commitment:expected}=opened;
  const lease=activeLease(opened,options.deviceAccess,options.trace);
  need(HEX32.test(roomId)&&HEX32.test(peerId)&&HEX64.test(expected)&&Number.isSafeInteger(lease.until)&&lease.until>Date.now(),
    'Invalid join response.');
  const report=options.admissionTrace;
  report?.('guest_join_validated');
  const req=(op,body={},opts)=>request(op,{roomId,peerId,...body},opts);
  const peer={deadline:Date.now()+ARM_MS};
  let closed=false, comparison, confirmed=false, introduce, offered, answeredFrame, lastAuthorization=Date.now();
  async function setup(){
    const row=joined((await lease.poll(()=>req('guest-poll'))).peer);
    need(row.peerId===peerId&&row.inviteId===inviteId,'The session changed during connection setup.');
    report?.('guest_admission_phase',row.phase);
    if(closed||row.phase<1)return;
    if(!peer.pairing){
      peer.pairing=pair({local:key,remote:row.frames.welcome,roomId,peerId,inviteId,host:false,expected});
      introduce=frame(peer.pairing.signal,'introduce',{name:options.name,...(options.projectSync?{projectSync:1}:{})});
    }
    if(!comparison){
      if(row.phase===1)await req('introduce',{frame:introduce},{retry:true});
      comparison=peer.pairing.sas;
    }
    if(!confirmed)return;
    if(row.relay&&!peer.relay){
      need(options.fallback&&reveal(peer.pairing.signal,'relay-offer',row.relay.marker)?.mode==='websocket-v1',
        'Could not verify the relay invitation.');
      peer.stream?.close();
      peer.stream=undefined;
      report?.('guest_relay_offer_seen');
      if(!row.relay.accepted)await req('relay-accept',{},{retry:true});
      report?.('guest_relay_accept_acknowledged');
      await openRelay(peer,options,req,()=>!closed);
      peer.relay=true;
      peer.deadline=Date.now()+RELAY_MS;
      return;
    }
    if(peer.relay||row.phase<3||peer.directFailed)return;
    if(!offered){
      try{
        startDirect(peer,options,false);
        const description=await peer.stream.rtc.answer(reveal(peer.pairing.signal,'offer',row.frames.offer));
        if(closed)return;
        answeredFrame=frame(peer.pairing.signal,'answer',description);
        offered=true;
        peer.deadline=Date.now()+DIRECT_MS+(options.fallback?RELAY_MS:0);
      }catch(error){
        if(!options.fallback)throw error;
        peer.stream?.close();
        peer.stream=undefined;
        peer.directFailed=true;
        peer.deadline=Date.now()+DIRECT_MS+RELAY_MS;
        return;
      }
    }
    if(row.phase===3)await req('answer',{frame:answeredFrame},{retry:true});

  }
  return {
    get comparison(){return comparison;},
    get confirmed(){return confirmed;},
    confirm(){
      need(!closed&&comparison,'Wait for the connection check.');
      confirmed=true;
    },
    get hostPresent(){
      return !closed&&Date.now()<lease.until&&(!peer.connected||(peer.relay?peer.stream.ready:Date.now()-peer.stream.lastMessage<QUIET_MS));
    },
    get route(){return peer.stream?.route;},
    get paired(){return peer.stream?.ready===true;},
    syncBinding(){
      if(!closed&&confirmed&&peer.stream?.ready) return peer.pairing.syncBinding;
    },
    async poll(){
      if(closed||Date.now()>=lease.until)throw lease.expired();
      if(peer.connected&&(lease.due(Date.now())||
        !lease.renewable&&options.deviceAccess&&!peer.relay&&Date.now()-lastAuthorization>=30_000)){
        lastAuthorization=Date.now();
        try{await lease.poll(()=>req('guest-poll'));}
        catch(error){
          if(error.status===423)throw new PeerClosed(error.message);
          if(error.status===403||error.status===404)throw new PeerClosed('The host ended or revoked the connection.');
        }
      }
      if(!peer.connected){
        if(Date.now()>=peer.deadline)
          throw new PeerClosed(peer.stream?'The networks did not permit a connection. Ask the host for a fresh code.':'The join request expired.');
        try{await setup();}catch(error){
          if(error.status===503||error.status===429)throw error;
          if(error.status===423)throw new PeerClosed(error.message);
          if(error.status===404)throw new PeerClosed('The host declined, ended the session, or the request expired.');
          throw new PeerClosed('Could not verify the peer connection. Ask the host for a fresh code.');
        }
      }
      if(!peer.stream)return [];
      let messages;
      try {messages=await peer.stream.poll();}
      catch(error){if(!peer.connected&&options.fallback&&!peer.relay)return [];
        throw new PeerClosed(peer.connected?'The connection to the host ended.':peer.relay?'The encrypted relay was interrupted.':'The networks did not permit a direct connection.');}
      if(peer.stream.ready&&!peer.connected){
        peer.connected=true;
        report?.(peer.relay?'guest_transport_websocket':'guest_transport_direct');
      }
      return messages.map(message=>({message}));
    },
    presence(payload){if(!closed&&Date.now()<lease.until)peer.stream?.offerPresence(payload);},
    send(message){
      if(closed||Date.now()>=lease.until||!peer.stream?.ready)throw Error('The peer connection is unavailable.');
      return peer.stream.send(message);
    },
    async end(){
      if(closed)return;
      closed=true;
      lease.stop();
      peer.stream?.close(true);
      wipe(peer.pairing);
      try{await req('leave');}catch{}
    }
  };
}
module.exports={normalizeCode,startHost,joinHost};
