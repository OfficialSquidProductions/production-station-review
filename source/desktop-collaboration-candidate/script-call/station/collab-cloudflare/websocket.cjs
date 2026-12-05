'use strict';

const {createHash}=require('node:crypto');
const {MAX_ENVELOPE_CHARS}=require('../collab-relay/crypto.cjs');
const {PROTOCOL,PING,PONG,CHUNK,OUTSTANDING,WIRE,PRESENCE_SIZE,PRESENCE_FRAMES}=require('./relay-limits.cjs');
const {token}=require('./identity.cjs');

const KEEPALIVE_INTERVAL=15_000, KEEPALIVE_TIMEOUT=8_000;

async function openPhysical({request,endpoint,admission,deviceAccess,host,trace,WebSocketClass=WebSocket}){
  const secret=token();
  const capabilities=await request(host?'relay-ticket-host':'relay-ticket-guest',{
    ticketHash:createHash('sha256').update(secret).digest('hex')
  },{retry:true});
  const path=new URL('/station/v1/relay-socket',endpoint);
  path.protocol=path.protocol==='https:'?'wss:':'ws:';
  const authorization=deviceAccess?await deviceAccess.socket(secret):['admission.'+admission,'ticket.'+secret];
  trace?.('socket_connecting');
  const socket=new WebSocketClass(path,[PROTOCOL,...authorization]);
  const lanes=new Map();
  let closed=false, opened=false, lastKeepalive=Date.now(), pongDue=0, lastPoll;
  function close(reason='socket_local_close'){
    if(closed)return;
    trace?.(reason);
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
    try{send(peer,'!bind');}catch{close('socket_send_failed');}
  }
  socket.addEventListener('open',()=>{
    if(socket.protocol!==PROTOCOL){close('socket_setup_rejected');return;}
    opened=true;
    trace?.('socket_opened');
    lastKeepalive=Date.now();
    if(host)for(const peer of lanes.keys())bind(peer);
  });
  socket.addEventListener('error',()=>close('socket_io_error'));
  socket.addEventListener('close',event=>{
    const category=!event.wasClean?'socket_closed_unclean':
      ({1000:'socket_closed_normal',1001:'socket_closed_normal',1008:'socket_closed_policy',
        1011:'socket_closed_internal',1012:'socket_closed_internal',1013:'socket_closed_internal'})[event.code]||
      'socket_closed_other';
    if(closed)trace?.(category);
    else close(category);
  });
  socket.addEventListener('message',({data})=>{
    if(closed)return;
    if(data===PONG&&pongDue){
      trace?.('socket_pong',Math.max(0,Date.now()-lastKeepalive));
      pongDue=0;return;
    }
    if(typeof data!=='string'||(host&&data[32]!==':')){close('socket_invalid_message');return;}
    const peer=host?data.slice(0,32):'guest';
    const lane=lanes.get(peer);
    if(!lane)return;
    const frame=host?data.slice(33):data;
    if(frame==='!closed'){trace?.('socket_lane_removed');lanes.delete(peer);lane.close();return;}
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
      if(opened&&!closed)try{send(peer,'!drop');}catch{close('socket_send_failed');}
    },
    get bufferedAmount(){return socket.bufferedAmount;},
    presence:capabilities?.presence===true,
    send,
    poll(){
      const now=Date.now();
      if(trace){
        if(lastPoll!==undefined&&now-lastPoll>=5000)trace('socket_poll_gap',now-lastPoll);
        lastPoll=now;
      }
      if(opened&&pongDue&&now>=pongDue)close('socket_pong_timeout');
      if(opened&&!closed&&!pongDue&&now-lastKeepalive>=KEEPALIVE_INTERVAL){
        lastKeepalive=now;
        pongDue=now+KEEPALIVE_TIMEOUT;
        try{socket.send(PING);trace?.('socket_ping');}catch{close('socket_send_failed');}
      }
    }
  };
}

function lane(socket,peer,trace){
  let closed=false, ready=false, unacknowledged=0, partial='', queuedBytes=0, frames=[], presence;
  let presenceSent=0,lastAckTrace=-Infinity;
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
    presence=undefined;
    partial='';
    wake();
    socket.detach(peer);
  }
  socket.attach(peer,{close,receive(data){
    if(closed)return;
    if(data==='!ready'&&!ready){ready=true;wake();return;}
    if(!ready){close();return;}
    if(data[0]==='~'){
      if(data.length<=PRESENCE_SIZE+1&&/^~[A-Za-z0-9_-]+$/.test(data))presence=data.slice(1);
      return;
    }
    if(data==='!ack'){
      if(unacknowledged<=0){close();return;}
      unacknowledged--;
      const now=Date.now();
      if(trace&&now-lastAckTrace>=1000){
        lastAckTrace=now;
        trace('relay_data_acknowledged');
      }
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
      const received=frames, optional=presence;
      presence=undefined;
      frames=[];
      queuedBytes=0;
      return {ready,closed,route:['websocket'],frames:received,presence:optional};
    },
    offerPresence(packet){
      if(!socket.presence||closed||!ready||unacknowledged||socket.bufferedAmount>4096||
         packet.length>PRESENCE_SIZE||presenceSent>=PRESENCE_FRAMES)return false;
      socket.send(peer,'~'+packet);
      presenceSent++;
      // The relay's optional allowance lasts for this lane, including grant renewal.
      if(trace&&(presenceSent%100===0||presenceSent===PRESENCE_FRAMES))
        trace('presence_frames_sent',presenceSent);
      return true;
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
  return lane(await openPhysical({...options,host:false}),'guest',options.trace);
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
      return lane(active,peer,options.trace);
    },
    close(){
      ended=true;
      active?.close();
    },
  };
}
module.exports={createSocket,createHostRelay};
