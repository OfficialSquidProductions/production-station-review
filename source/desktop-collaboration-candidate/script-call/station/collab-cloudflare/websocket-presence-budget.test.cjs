'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createSocket,createHostRelay}=require('./websocket.cjs');
const {PRESENCE_FRAMES,PROTOCOL}=require('./relay-limits.cjs');

const peer='a'.repeat(32),other='b'.repeat(32);
const optional=Buffer.from('fictional optional presence').toString('base64url');
const required=Buffer.from('fictional required edit').toString('base64url');

class LocalSocket extends EventTarget {
  static instances=[];
  protocol=PROTOCOL;
  bufferedAmount=0;
  sent=[];
  constructor(){super();LocalSocket.instances.push(this);}
  send(value){this.sent.push(value);}
  close(){}
  open(){this.dispatchEvent(new Event('open'));}
  receive(value){this.dispatchEvent(new MessageEvent('message',{data:value}));}
}
const trace=[];
const options={
  endpoint:'http://127.0.0.1:2309',admission:'fixture',
  request:async()=>({presence:true}),WebSocketClass:LocalSocket,
  trace:(event,count)=>trace.push({event,count}),
};

function verifyBudget(lane,socket,prefix){
  const before=socket.sent.length;
  for(let frame=0;frame<PRESENCE_FRAMES;frame++)assert.equal(lane.offerPresence(optional),true);
  assert.equal(lane.offerPresence(optional),false);
  assert.equal(lane.offerPresence(optional),false);
  assert.equal(socket.sent.slice(before).filter(v=>v===prefix+'~'+optional).length,PRESENCE_FRAMES);
  assert.deepEqual(trace.findLast(row=>row.event==='presence_frames_sent'),
    {event:'presence_frames_sent',count:PRESENCE_FRAMES});
}

test('guest optional allowance stays exhausted while normal edit delivery and ACK remain available',async()=>{
  const guest=await createSocket(options);
  const socket=LocalSocket.instances.at(-1);
  socket.open();
  socket.receive('!ready');
  verifyBudget(guest,socket,'');
  await guest.send(required);
  assert.equal(socket.sent.at(-1),'.'+required);
  socket.receive('!ack');
  assert.equal(guest.poll().closed,false);
  assert.equal(guest.offerPresence(optional),false);
  assert(trace.some(row=>row.event==='relay_data_acknowledged'));
  socket.receive('.'+required);
  assert.deepEqual(guest.poll().frames,[required]);
  assert.equal(socket.sent.at(-1),'!ack');
});

test('each host guest lane has its own optional allowance and required traffic is unaffected',async()=>{
  const host=createHostRelay(options);
  const first=await host.attach(peer,options.request);
  const socket=LocalSocket.instances.at(-1);
  socket.open();
  socket.receive(peer+':!ready');
  const second=await host.attach(other,options.request);
  socket.receive(other+':!ready');
  verifyBudget(first,socket,peer+':');
  assert.equal(second.offerPresence(optional),true);
  await first.send(required);
  assert.equal(socket.sent.at(-1),peer+':.'+required);
  socket.receive(peer+':!ack');
  assert.equal(first.poll().closed,false);
  assert.equal(second.poll().closed,false);
  host.close();
});


test('ordinary stationary tab presence reaches the client allowance and leaves edit traffic available',async()=>{
  const {createPresence}=require('../collab-presence.cjs');
  const guest=await createSocket(options);
  const socket=LocalSocket.instances.at(-1);
  socket.open();
  socket.receive('!ready');
  let now=0,attempts=0;
  const presence=createPresence({notify(){},now:()=>now});
  presence.setWorkspace('shots');
  for(;now<=23*60_000;now+=150){
    presence.guest(['websocket'],()=>{
      attempts++;
      guest.offerPresence(optional);
    });
  }
  assert(attempts>PRESENCE_FRAMES);
  assert.equal(socket.sent.filter(value=>value==='~'+optional).length,PRESENCE_FRAMES);
  await guest.send(required);
  socket.receive('!ack');
  assert.equal(guest.poll().ready,true);
  guest.close();
});
