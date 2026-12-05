'use strict';

(() => {
  const CHUNK = 16 * 1024, LOW_WATER = 24 * 1024, PRESENCE_SIZE=1536;
  const supported=new Set(['host','prflx','srflx']);
  let pc, channel, closed = false, limit, incoming = '', queue = [], queuedBytes = 0, sendQueue = Promise.resolve(), presence;
  const close = () => {
    closed = true;
    incoming = '';
    queue = [];
    presence=undefined;
    queuedBytes = 0;
    channel?.close();
    pc?.close();
  };
  function acceptChannel(next) {
    if (channel || next.label!=='production-station-peer' || !next.ordered ||
        next.maxRetransmits!==null || next.maxPacketLifeTime!==null) { next.close();close();return; }
    channel=next;
    channel.onmessage=({data})=>{
      if(closed) return;
      if(typeof data==='string'&&data[0]==='~'){
        if(data.length<=PRESENCE_SIZE+1&&/^~[A-Za-z0-9_-]+$/.test(data))presence=data.slice(1);
        return;
      }
      if(typeof data!=='string' || !/^[+.][A-Za-z0-9_-]+$/.test(data) || data.length>CHUNK+1 ||
         incoming.length+data.length-1>limit || queuedBytes+incoming.length+data.length-1>3*limit) {
        close();return;
      }
      incoming+=data.slice(1);
      if(data[0]==='.') {
        if(queue.length>=64) {close();return;}
        queue.push(incoming);
        queuedBytes+=incoming.length;
        incoming='';
      }
    };
  }
  async function description() {
    if (pc.iceGatheringState!=='complete') {
      await new Promise((resolve,reject)=>{
        const finish=()=>{
          clearTimeout(timer);
          pc.removeEventListener('icegatheringstatechange',changed);
          if(!/^a=candidate:/m.test(pc.localDescription?.sdp||''))
            reject(Error('No direct address was available.'));
          else resolve();
        };
        const changed=()=>{if(pc.iceGatheringState==='complete') finish();};
        const timer=setTimeout(finish,6500);
        pc.addEventListener('icegatheringstatechange',changed);
        changed();
      });
    }
    return pc.localDescription.toJSON();
  }
  async function pathInfo() {
    if(closed || pc.connectionState==='closed' || pc.connectionState==='failed' ||
       channel?.readyState==='closed') { close();return {closed:true}; }
    if(pc.connectionState!=='connected' || channel?.readyState!=='open') return {ready:false};
    const stats=await pc.getStats();
    const id=[...stats.values()].find(row=>row.type==='transport'&&row.selectedCandidatePairId)?.selectedCandidatePairId;
    const pair=stats.get(id);
    if(!pair) return {ready:false};
    const local=stats.get(pair.localCandidateId), remote=stats.get(pair.remoteCandidateId);
    if(!supported.has(local?.candidateType)||!supported.has(remote?.candidateType)||
       !['udp','tcp'].includes(local.protocol)||!['udp','tcp'].includes(remote.protocol)) {close();return {closed:true};}
    return {ready:true,route:[local.candidateType,remote.candidateType],protocol:[local.protocol,remote.protocol]};
  }
  async function write(envelope) {
    if (!(await pathInfo()).ready) throw Error('The peer connection is unavailable.');
    if(typeof envelope!=='string'||envelope.length<1||envelope.length>limit) throw Error('Invalid peer packet.');
    const expires=Date.now()+4500;
    for(let start=0;start<envelope.length;start+=CHUNK) {
      while(channel.bufferedAmount>LOW_WATER) {
        if(Date.now()>expires) {close();throw Error('The peer transfer timed out.');}
        if(channel.readyState!=='open') throw Error('The peer connection closed.');
        await new Promise(resolve=>setTimeout(resolve,6));
      }
      if(channel.readyState!=='open') throw Error('The peer connection closed.');
      const end=start+CHUNK;
      channel.send((end>=envelope.length?'.':'+')+envelope.slice(start,end));
    }
  }
  window.stationRtc=Object.freeze({
    start({host,limit:max,iceServers,iceTransportPolicy}) {
      limit=max;
      pc=new RTCPeerConnection({iceServers,iceTransportPolicy});
      if(host) acceptChannel(pc.createDataChannel('production-station-peer',{ordered:true}));
      else pc.ondatachannel=({channel:next})=>acceptChannel(next);
    },
    async offer() {await pc.setLocalDescription(await pc.createOffer());return description();},
    async answer(offer) {
      await pc.setRemoteDescription(offer);
      await pc.setLocalDescription(await pc.createAnswer());
      return description();
    },
    accept(answer) {return pc.setRemoteDescription(answer);},
    send(envelope) {
      const operation=sendQueue.then(()=>write(envelope));
      sendQueue=operation.catch(()=>{});
      return operation;
    },
    offerPresence(envelope){
      if(channel?.readyState!=='open'||channel.bufferedAmount>4096||envelope.length>PRESENCE_SIZE)return false;
      channel.send('~'+envelope);
      return true;
    },
    async poll() {
      const status=await pathInfo(), frames=status.ready?queue:[], optional=status.ready?presence:undefined;
      if(status.ready) {queue=[];queuedBytes=0;presence=undefined;}
      return {...status,frames,presence:optional};
    }
  });
})();
