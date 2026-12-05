'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {fixture}=require('./worker/fixture.cjs');
const client=require('./client.cjs');

function unavailableRtc({host}){
  return {
    async offer(){return {type:'offer'};},
    async answer(){return {type:'answer'};},
    async accept(){},
    async poll(){return {ready:false,frames:[]};},
    close(){}
  };
}
const delay=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));

for(const discoveryFails of [false,true])test(
  discoveryFails?'ICE gathering failure reaches the encrypted WebSocket route':'Direct connection timeout reaches the encrypted WebSocket route',
  async t=>{
    const {runtime,credentials,url}=await fixture([['host'],['guest']]);
    t.after(()=>runtime.dispose());
    const wire=[],signaling=[];
    class RecordedSocket extends WebSocket {
      send(packet){wire.push(packet);return super.send(packet);}
    }
    const fetchFixture=(uri,opts)=>{
      signaling.push(opts.body);
      return fetch(uri,opts);
    };
    const options={endpoint:url,loopback:true,request:fetchFixture,localDeadlineMs:100,fallback:true,
      WebSocketClass:RecordedSocket,
      createRtc:discoveryFails?()=>{throw Error('No direct address was available.');}:unavailableRtc};
    const host=await client.startHost({...options,admission:credentials[0]});
    const {code}=await host.invite();
    await assert.rejects(client.joinHost({...options,admission:credentials[1],code:code+code}),/eight-character/);
    let failWelcome=true;
    const guest=await client.joinHost({...options,admission:credentials[1],code,name:'Fictional guest',
      request:async(uri,opts)=>{
        if(failWelcome&&uri.pathname.endsWith('/guest-poll')){
          failWelcome=false;
          return new Response(null,{status:503});
        }
        return fetchFixture(uri,opts);
      }});
    async function tick(predicate){
      for(let i=0;i<240;i++){
        const messages=await host.poll();
        await guest.poll();
        const result=predicate(messages);
        if(result)return result;
        await delay(25);
      }
      assert.fail('The addresses never selected a route.');
    }
    try{
      await assert.rejects(guest.poll(),/temporarily offline/);
      assert.equal((await host.poll()).length,0);
      const {peerId}=await tick(messages=>messages.find(entry=>entry.message.kind==='join'));
      assert.equal(guest.comparison,host.comparison(peerId));
      assert.equal(host.connected(peerId),false);
      await assert.rejects(host.approve(peerId,'incorrect'),/does not match/);
      await host.approve(peerId,guest.comparison);
      await guest.poll();
      assert.equal(guest.paired,false);
      assert.equal(wire.length,0);
      guest.confirm();
      await tick(()=>guest.paired&&host.connected(peerId));
      assert.deepEqual(guest.route,['websocket']);
      const syntheticText='Private fictional frame'.repeat(6000);
      await host.send(peerId,{kind:'view',title:syntheticText});
      let messages=[];
      for(let i=0;i<80&&!messages.length;i++){
        messages=await guest.poll();
        if(!messages.length)await delay(25);
      }
      assert.deepEqual(messages,[{message:{kind:'view',title:syntheticText}}]);
      assert(wire.length>=7);
      assert(!signaling.join('').includes('Private fictional frame'));
      assert(!signaling.join('').includes('Fictional guest'));
      assert(!wire.join('').includes('Private fictional frame'));
      await host.revoke(peerId);
      await delay(100);
      await assert.rejects(guest.poll(),/ended/);
    } finally {
      await guest.end();
      await host.end();
    }
  }
);

test('transport rejects malformed or duplicated codes before making a request',async()=>{
  let attempted=false;
  const options={endpoint:'https://fixture.invalid',admission:'a'.repeat(64),
    request:()=>{attempted=true;throw Error();},name:'Fixture'};
  for(const code of ['',null,'BAD CODE!','ABCDEFGH ABCDEFGH']){
    await assert.rejects(client.joinHost({...options,code}),/eight-character/);
  }
  assert.equal(attempted,false);
});

test('the host shares one physical socket across two independent authenticated guests',async t=>{
  const {runtime,credentials,url}=await fixture([['host'],['guest'],['guest'],['guest']]);
  t.after(()=>runtime.dispose());
  const physical=[];
  class RecordedSocket extends WebSocket {
    constructor(url,protocols){super(url,protocols);physical.push(this);}
  }
  const options={endpoint:url,loopback:true,localDeadlineMs:120,fallback:true,
    WebSocketClass:RecordedSocket,createRtc:unavailableRtc};
  const host=await client.startHost({...options,admission:credentials[0]});
  const active=new Set();
  t.after(async()=>{await Promise.allSettled([...active].map(peer=>peer.end()));await host.end();});
  async function pump(predicate){
    const deadline=Date.now()+7000;
    while(Date.now()<deadline){
      const hostMessages=await host.poll();
      for(const guest of active)guest.messages.push(...await guest.poll());
      const result=predicate(hostMessages);
      if(result)return result;
      await delay(30);
    }
    assert.fail('The two-guest relay did not reach the expected state.');
  }
  async function join(admission,name){
    const {code}=await host.invite();
    const guest=await client.joinHost({...options,admission,code,name});
    guest.messages=[];
    active.add(guest);
    const {peerId}=await pump(messages=>messages.find(entry=>entry.message.name===name));
    assert.equal(guest.comparison,host.comparison(peerId));
    assert(!host.connected(peerId));
    assert.equal(guest.messages.length,0);
    await host.approve(peerId,guest.comparison);
    await guest.poll();
    assert(!guest.paired);
    guest.confirm();
    await pump(()=>guest.paired&&host.connected(peerId));
    assert.deepEqual(guest.route,['websocket']);
    return {peerId,guest};
  }
  const first=await join(credentials[1],'First fictional guest');
  const second=await join(credentials[2],'Second fictional guest');
  assert.equal(physical.length,3);
  await Promise.all([host.send(first.peerId,{id:'first projection'}),host.send(second.peerId,{id:'second projection'})]);
  await pump(()=>first.guest.messages.length&&second.guest.messages.length);
  assert.deepEqual(first.guest.messages,[{message:{id:'first projection'}}]);
  assert.deepEqual(second.guest.messages,[{message:{id:'second projection'}}]);
  await host.revoke(first.peerId);
  active.delete(first.guest);
  await delay(100);
  await assert.rejects(first.guest.poll(),/ended/);
  await first.guest.end();
  const replacement=await join(credentials[3],'Replacement fictional guest');
  assert.equal(physical.length,4);
  assert.equal(physical.filter(socket=>socket.readyState===WebSocket.OPEN).length,3);
  await Promise.all([host.send(second.peerId,{id:'surviving projection'}),host.send(replacement.peerId,{id:'fresh projection'})]);
  await pump(()=>second.guest.messages.length===2&&replacement.guest.messages.length);
  assert.deepEqual(second.guest.messages.at(-1),{message:{id:'surviving projection'}});
  assert.deepEqual(replacement.guest.messages,[{message:{id:'fresh projection'}}]);
});
