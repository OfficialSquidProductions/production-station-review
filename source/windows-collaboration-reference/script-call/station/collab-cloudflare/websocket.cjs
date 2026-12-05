'use strict';

const {createHash}=require('node:crypto');
const {MAX_ENVELOPE_CHARS}=require('../collab-relay/crypto.cjs');
const {PROTOCOL,PING,PONG,CHUNK,OUTSTANDING,WIRE}=require('./relay-limits.cjs');
const {token}=require('./identity.cjs');

const KEEPALIVE_INTERVAL=15_000, KEEPALIVE_TIMEOUT=8_000;

async function openPhysical({request,endpoint,admission,host,WebSocketClass=WebSocket}){
  const secret=token();
  await request(host?'relay-ticket-host':'relay-ticket-guest',{
    ticketHash:createHash('sha256').update(secret).digest('hex')
  },{retry:true});
  const path=new URL('/station/v1/relay-socket',endpoint);
  path.protocol=path.protocol==='https:'?'wss:':'ws:';
  const socket=new WebSocketClass(path,[PROTOCOL,'admission.'+admission,'ticket.'+secret]);
  const lanes=new Map();
  let closed=false, opened=false, lastKeepalive=Date.now(), pongDue=0;
  function close(){
    if(closed)return;
    closed=true;
    for(const lane of lanes.values())lane.close();
    lanes.clear();
    try{socket.close();}catch{}
  }
  function send(peer,value){
    if(closed||!opened)throw Error('The encrypted relay is unavailable.');
    socket.send(host?peer+':'+value:value);
  }
  function bind(peer){
    try{send(peer,'!bind');}catch{close();}
  }
  socket.addEventListener('open',()=>{
    if(socket.protocol!==PROTOCOL){close();return;}
    opened=true;
    lastKeepalive=Date.now();
    if(host)for(const peer of lanes.keys())bind(peer);
  });
  socket.addEventListener('error',close);
  socket.addEventListener('close',close);
  socket.addEventListener('message',({data})=>{
    if(closed)return;
    if(data===PONG&&pongDue){pongDue=0;return;}
    if(typeof data!=='string'||(host&&data[32]!==':')){close();return;}
    const peer=host?data.slice(0,32):'guest';
    const lane=lanes.get(peer);
    if(!lane)return;
    const frame=host?data.slice(33):data;
    if(frame==='!closed'){lanes.delete(peer);lane.close();return;}
    lane.receive(frame);
  });
  return {
    get closed(){return closed;},
    close,
    attach(peer,callbacks){
      if(closed||lanes.has(peer))throw Error('The encrypted relay is unavailable.');
      lanes.set(peer,callbacks);
      if(host&&opened)bind(peer);
    },
    detach(peer){
      if(!lanes.delete(peer))return;
      if(!host){close();return;}
      if(opened&&!closed)try{send(peer,'!drop');}catch{close();}
    },
    get bufferedAmount(){return socket.bufferedAmount;},
    send,
    poll(){
      const now=Date.now();
      if(opened&&pongDue&&now>=pongDue)close();
      if(opened&&!closed&&!pongDue&&now-lastKeepalive>=KEEPALIVE_INTERVAL){
        lastKeepalive=now;
        pongDue=now+KEEPALIVE_TIMEOUT;
        try{socket.send(PING);}catch{close();}
      }
    }
  };
}

function lane(socket,peer){
  let closed=false, ready=false, unacknowledged=0, partial='', queuedBytes=0, frames=[];
  const waiters=new Set();
  let writes=Promise.resolve();
  function wake(){
    for(const resolve of waiters)resolve();
    waiters.clear();
  }
  function close(){
    if(closed)return;
    closed=true;
    ready=false;
    frames=[];
    partial='';
    wake();
    socket.detach(peer);
  }
  socket.attach(peer,{close,receive(data){
    if(closed)return;
    if(data==='!ready'&&!ready){ready=true;wake();return;}
    if(!ready){close();return;}
    if(data==='!ack'){
      if(unacknowledged<=0){close();return;}
      unacknowledged--;
      wake();
      return;
    }
    if(typeof data!=='string'||data.length>CHUNK+1||!WIRE.test(data)||
      partial.length+data.length-1>MAX_ENVELOPE_CHARS||
      queuedBytes+partial.length+data.length-1>3*MAX_ENVELOPE_CHARS||frames.length>=64) {
      close();return;
    }
    partial+=data.slice(1);
    if(data[0]==='.') {
      frames.push(partial);
      queuedBytes+=partial.length;
      partial='';
    }
    try{socket.send(peer,'!ack');}catch{close();}
  }});
  async function write(packet){
    if(typeof packet!=='string'||!packet.length||packet.length>MAX_ENVELOPE_CHARS)
      throw Error('Invalid encrypted relay frame.');
    const expires=Date.now()+6000;
    for(let start=0;start<packet.length;start+=CHUNK){
      while(ready&&!closed&&(unacknowledged>=OUTSTANDING||socket.bufferedAmount>256*1024)){
        if(Date.now()>=expires){close();throw Error('The encrypted relay transfer timed out.');}
        await new Promise(resolve=>{
          const done=()=>{clearTimeout(timer);waiters.delete(done);resolve();};
          const timer=setTimeout(done,35);
          waiters.add(done);
        });
      }
      if(closed||!ready)throw Error('The encrypted relay is unavailable.');
      const end=start+CHUNK;
      unacknowledged++;
      socket.send(peer,(end>=packet.length?'.':'+')+packet.slice(start,end));
    }
  }
  return {
    requiresAuth:true,
    poll(){
      socket.poll();
      const received=frames;
      frames=[];
      queuedBytes=0;
      return {ready,closed,route:['websocket'],frames:received};
    },
    send(packet){
      const operation=writes.then(()=>write(packet));
      writes=operation.catch(()=>{});
      return operation;
    },
    close,
  };
}
async function createSocket(options){
  return lane(await openPhysical({...options,host:false}),'guest');
}

function createHostRelay(options){
  let active, opening, ended=false;
  return {
    async attach(peer,request){
      if(ended)throw Error('The encrypted relay has closed.');
      if(!active||active.closed){
        opening??=openPhysical({...options,request,host:true}).finally(()=>{opening=undefined;});
        active=await opening;
      }
      if(ended){active.close();throw Error('The encrypted relay has closed.');}
      return lane(active,peer);
    },
    close(){
      ended=true;
      active?.close();
    },
  };
}
module.exports={createSocket,createHostRelay};
