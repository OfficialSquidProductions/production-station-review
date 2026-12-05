'use strict';

const {hkdfSync}=require('node:crypto');
const {seal,open}=require('../collab-relay/crypto.cjs');
const optionalKey=scoped=>({binding:scoped.binding,key:Buffer.from(hkdfSync('sha256',scoped.key,Buffer.alloc(0),'station-presence-v1',32))});

class PeerClosed extends Error {
  constructor(reason='') {super(reason);this.status=404;this.direct=true;}
}

function channel(rtc,keys,trace) {
  let sent=0, seen=0, ended=false, ready=false, route, lastMessage=Date.now();
  let sentAuth=false, peerAuth=!rtc.requiresAuth;
  const optional={encode:optionalKey(keys.encode),decode:optionalKey(keys.decode)};
  let optionalSent=0,optionalSeen=0,optionalBusy=false,required=0;
  function close(notify=false) {
    if (ended) return;
    ended=true;
    let packet;
    if (notify&&ready) packet=seal(keys.encode,{kind:'transport-end'},++sent);
    keys.encode.key.fill(0);
    keys.decode.key.fill(0);
    optional.encode.key.fill(0);
    optional.decode.key.fill(0);
    if(!packet){rtc.close();return;}
    const timer=setTimeout(()=>rtc.close(),350);
    timer.unref();
    void rtc.send(packet).catch(()=>rtc.close());
  }
  return {
    rtc, close,
    get route(){return route;},
    get ready(){return ready&&!ended;},
    get lastMessage(){return lastMessage;},
    async poll() {
      if(ended) throw new PeerClosed();
      const state=await rtc.poll();
      if(ended||state.closed){trace?.('stream_transport_closed');throw new PeerClosed();}
      if(state.ready&&rtc.requiresAuth&&!sentAuth){
        sentAuth=true;
        await rtc.send(seal(keys.encode,{kind:'transport-auth'},++sent));
      }
      const received=[];
      for(const frame of state.frames) {
        let decoded;
        try{decoded=open(keys.decode,frame);}catch{trace?.('stream_invalid_auth');close();throw new PeerClosed('The peer connection could not verify a packet.');}
        if(decoded.seq!==seen+1){trace?.('stream_sequence_lost');close();throw new PeerClosed('The peer connection lost a packet.');}
        seen=decoded.seq;
        lastMessage=Date.now();
        if(!peerAuth){
          if(decoded.message?.kind!=='transport-auth'){
            trace?.('stream_invalid_auth');close();throw new PeerClosed('The relayed device could not be authenticated.');
          }
          peerAuth=true;
          continue;
        }
        if(decoded.message?.kind==='transport-end'){trace?.('stream_remote_end');close();throw new PeerClosed();}
        if(decoded.message?.kind!=='transport-pulse') received.push(decoded.message);
      }
      ready=state.ready===true&&peerAuth;
      if(ready){
        route=state.route;
        if(state.presence){
          try{
            const data=open(optional.decode,state.presence);
            if(data.seq>optionalSeen&&data.message?.kind==='presence'){
              optionalSeen=data.seq;
              received.push(data.message);
            }
          }catch{}
        }
      }
      return received;
    },
    offerPresence(payload){
      if(!ready||ended||required||optionalBusy||!rtc.offerPresence)return;
      optionalBusy=true;
      const envelope=seal(optional.encode,{kind:'presence',payload},++optionalSent);
      void Promise.resolve().then(()=>{if(!ended&&!required)return rtc.offerPresence(envelope);})
        .catch(()=>{}).finally(()=>{optionalBusy=false;});
    },
    async send(message) {
      if(!ready||ended) throw Error('The peer connection is still being established.');
      const packet=seal(keys.encode,message,++sent);
      required++;
      try{await rtc.send(packet);}catch(error){close();throw error;}finally{required--;}
    }
  };
}

module.exports={channel,PeerClosed};
