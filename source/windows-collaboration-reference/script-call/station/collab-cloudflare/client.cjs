'use strict';

const {hkdfSync}=require('node:crypto');
const {seal,open}=require('../collab-relay/crypto.cjs');
const {randomCode,normalizeCode,lookup,commitment,ephemeralKey,pair,wipe,token,id}=require('./identity.cjs');
const {channel,PeerClosed}=require('./stream.cjs');
const {createSocket,createHostRelay}=require('./websocket.cjs');
const {GUEST_LIMIT}=require('./relay-limits.cjs');

const ARM_MS=110_000, DIRECT_MS=17_000, RELAY_MS=17_000, QUIET_MS=9000, PULSE_MS=3000;
const HEX32=/^[a-f0-9]{32}$/;
const HEX64=/^[a-f0-9]{64}$/;
const names=['welcome','introduce','offer','answer','relay-offer'];
const need=(ok,message)=>{if(!ok)throw Error(message);};

function connect({endpoint,admission,loopback,signal,request=fetch}){
  let url;
  try{url=new URL(endpoint);}catch{throw Error('Online collaboration is unavailable in this build.');}
  const qa=loopback===true&&url.hostname==='127.0.0.1'&&url.protocol==='http:';
  need((url.protocol==='https:'||qa)&&!url.username&&!url.password&&url.pathname==='/'&&!url.search&&!url.hash,
    'The collaboration service requires HTTPS.');
  need(typeof admission==='string'&&HEX64.test(admission),'This device is not admitted to the collaboration pilot.');
  const secret=token();
  return async (op,body,{opening=false,retry=false}={})=>{
    for(let attempt=0; ;attempt++){
      try {
        const limit=AbortSignal.timeout(3500);
        const response=await request(new URL('/station/v1/'+op,url),{method:'POST',redirect:'error',
          credentials:'omit',cache:'no-store',signal:opening&&signal?AbortSignal.any([signal,limit]):limit,
          headers:{'content-type':'application/json',authorization:'Bearer '+admission,'x-station-session':secret},
          body:JSON.stringify(body)});
        if(!response.ok){
          await response.body?.cancel();
          const error=new Error({
            403:'This device is not admitted to the collaboration pilot.',
            404:op==='join'?'The code expired, was used, or is invalid.':'The session or join request ended.',
            409:'This connection step is no longer valid.',
            429:'Too many attempts. Try again in a minute.',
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
  peer.stream=channel(options.createRtc({host,iceServers:options.stunServers||[]}),frameKeys(peer.pairing,false));
}
async function openRelay(peer,options,request,active){
  const socket=await createSocket({...options,request});
  if(!active()){socket.close();return;}
  peer.stream=channel(socket,frameKeys(peer.pairing,true));
}
function joined(row){
  need(row&&HEX32.test(row.peerId)&&HEX64.test(row.inviteId)&&row.frames&&Number.isInteger(row.phase)&&row.phase>=0&&row.phase<=4,
    'Invalid connection status.');
  return row;
}

async function startHost(options){
  const request=connect(options), roomId=id();
  await request('start',{roomId},{opening:true,retry:true});
  const req=(op,body={},opts)=>request(op,{roomId,...body},opts);
  const invites=new Map(), peers=new Map(), removals=new Set();
  const hostRelay=createHostRelay(options);
  let closed=false, pollInFlight, pending=[], invitationBusy=false;
  async function remove(peerId,notify=false){
    const peer=peers.get(peerId);
    peers.delete(peerId);
    removals.add(peerId);
    peer?.stream?.close(notify);
    wipe(peer?.pairing);
    try{await req('revoke',{peerId},{retry:true});removals.delete(peerId);}
    catch(error){if(error.status===404)removals.delete(peerId);}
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
    const {peers:rows}=await req('host-poll');
    if(closed)return;
    need(Array.isArray(rows)&&rows.length<=GUEST_LIMIT,'Invalid guest list.');
    const live=new Set(rows.map(row=>joined(row).peerId));
    for(const peerId of removals) if(!live.has(peerId))removals.delete(peerId);
    for(const [peerId,peer] of peers)if(!live.has(peerId)&&!peer.connected)void remove(peerId);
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
        if(phase===0)await req('welcome',{peerId,key:peer.welcome},{retry:true});
        if(phase>=2&&!peer.reported){
          const intro=reveal(peer.pairing.signal,'introduce',frames.introduce);
          need(typeof intro?.name==='string'&&intro.name.length<=80,'Invalid device name.');
          pending.push({peerId,inviteId,message:{kind:'join',name:intro.name}});
          peer.reported=true;
        }
        if(peer.relay&&!peer.stream&&relay?.accepted){
          const socket=await hostRelay.attach(peerId,(op,body,opts)=>req(op,{peerId,...body},opts));
          if(closed||peers.get(peerId)!==peer)socket.close();
          else peer.stream=channel(socket,frameKeys(peer.pairing,true));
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
    async invite(){
      need(!closed&&!invitationBusy,'Wait for the current code request to finish.');
      need(peers.size<GUEST_LIMIT,'This session already has two guests.');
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
      if(closed)throw new PeerClosed();
      const now=Date.now();
      for(const [inviteId,invite] of invites)if(now>=invite.expiresAt+ARM_MS)invites.delete(inviteId);
      const needsSignaling=invites.size||removals.size||[...peers.values()].some(peer=>!peer.connected);
      if(needsSignaling&&!pollInFlight){
        pollInFlight=update().finally(()=>{pollInFlight=undefined;});
        pollInFlight.catch(()=>{});
      }
      if(pollInFlight&&![...peers.values()].some(peer=>peer.connected))await pollInFlight;
      const entries=pending;
      pending=[];
      for(const [peerId,peer] of peers){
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
      if(!peer?.stream?.ready)throw new PeerClosed('The guest connection ended.');
      return peer.stream.send(message);
    },
    revoke(peerId){return remove(peerId,true);},
    async end(){
      if(closed)return;
      closed=true;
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
  const request=connect(options), inviteId=lookup(options.code), key=ephemeralKey();
  const {roomId,peerId,commitment:expected}=await request('join',{lookup:inviteId,key:key.publicKey},{opening:true,retry:true});
  need(HEX32.test(roomId)&&HEX32.test(peerId)&&HEX64.test(expected),'Invalid join response.');
  const req=(op,body={},opts)=>request(op,{roomId,peerId,...body},opts);
  const peer={deadline:Date.now()+ARM_MS};
  let closed=false, comparison, confirmed=false, introduce, offered, answeredFrame;
  async function setup(){
    const row=joined((await req('guest-poll')).peer);
    need(row.peerId===peerId&&row.inviteId===inviteId,'The session changed during connection setup.');
    if(closed||row.phase<1)return;
    if(!peer.pairing){
      peer.pairing=pair({local:key,remote:row.frames.welcome,roomId,peerId,inviteId,host:false,expected});
      introduce=frame(peer.pairing.signal,'introduce',{name:options.name});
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
      if(!row.relay.accepted)await req('relay-accept',{},{retry:true});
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
      return !closed&&(!peer.connected||(peer.relay?peer.stream.ready:Date.now()-peer.stream.lastMessage<QUIET_MS));
    },
    get route(){return peer.stream?.route;},
    get paired(){return peer.stream?.ready===true;},
    async poll(){
      if(closed)throw new PeerClosed();
      if(!peer.connected){
        if(Date.now()>=peer.deadline)
          throw new PeerClosed(peer.stream?'The networks did not permit a connection. Ask the host for a fresh code.':'The join request expired.');
        try{await setup();}catch(error){
          if(error.status===503||error.status===429)throw error;
          if(error.status===404)throw new PeerClosed('The host declined, ended the session, or the request expired.');
          throw new PeerClosed('Could not verify the peer connection. Ask the host for a fresh code.');
        }
      }
      if(!peer.stream)return [];
      let messages;
      try {messages=await peer.stream.poll();}
      catch(error){if(!peer.connected&&options.fallback&&!peer.relay)return [];
        throw new PeerClosed(peer.connected?'The connection to the host ended.':peer.relay?'The encrypted relay was interrupted.':'The networks did not permit a direct connection.');}
      if(peer.stream.ready)peer.connected=true;
      return messages.map(message=>({message}));
    },
    send(message){
      if(!peer.stream?.ready)throw Error('The peer connection is still being established.');
      return peer.stream.send(message);
    },
    async end(){
      if(closed)return;
      closed=true;
      peer.stream?.close(true);
      wipe(peer.pairing);
      try{await req('leave');}catch{}
    }
  };
}
module.exports={normalizeCode,startHost,joinHost};
