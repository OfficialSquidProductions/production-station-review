'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { createRelay } = require('./server.cjs');
const { startHost,joinHost,normalizeCode } = require('./client.cjs');
const { context,ephemeralKey,sessionKeys,seal,open,randomCode,presentCode,lookup } = require('./crypto.cjs');

async function fixture(t,opts) {
  const relay = createRelay(opts);
  relay.listen(0,'127.0.0.1');
  await once(relay,'listening');
  t.after(()=>new Promise(resolve=>relay.close(resolve)));
  return {relayUrl:'http://127.0.0.1:'+relay.address().port,allowInsecureLoopback:true};
}
async function raw(o,route,body={},credential) {
  const headers = {'content-type':'application/json'};
  if (credential) headers.Authorization = 'Bearer '+credential;
  const response = await fetch(o.relayUrl+'/v1/'+route,{method:'POST',headers,body:JSON.stringify(body)});
  return {status:response.status, body:await response.json()};
}

test('join codes accept grouped or plain text and reject URLs',()=>{
  for (let i=0;i<500;i++) {
    const secret = randomCode();
    assert.equal(normalizeCode(presentCode(secret).toLowerCase()),secret);
    assert.equal(normalizeCode(secret),secret);
    assert.equal(lookup(secret).length,64);
  }
  assert.throws(()=>normalizeCode('123456'),/full/);
  assert.throws(()=>normalizeCode('production-station://join/'+randomCode()),/full/);
  assert.throws(()=>normalizeCode('https://example.com/?code='+randomCode()),/full/);
});

test('messages are confined to a room, peer and direction; integrity failures never yield data',()=>{
  const token=randomCode();
  const a=context(token,'test-room','peer-a','host'), b=context(token,'test-room','peer-b','host');
  const c=context(token,'test-room','peer-a','guest'), d=context(token,'other-room','peer-a','host');
  const clear={type:'suggestion',title:'Synthetic line 4A'};
  const encrypted=seal(a,clear,1);
  assert.equal(Buffer.from(encrypted,'base64url').includes(Buffer.from(clear.title)),false);
  assert.deepEqual(open(a,encrypted),{seq:1,message:clear});
  for(const badContext of [b,c,d]) assert.throws(()=>open(badContext,encrypted));
  const changed=Buffer.from(encrypted,'base64url');
  changed[14]^=1;
  assert.throws(()=>open(a,changed.toString('base64url')));
  assert.throws(()=>seal(a,'x'.repeat(256*1024),2),/too large/);
});

test('an authenticated exchange derives matching directional keys from fresh ephemeral keys',()=>{
  const secret=randomCode(), host=ephemeralKey(), guest=ephemeralKey();
  const a=sessionKeys(secret,'room','peer',host,guest.publicKey,true);
  const b=sessionKeys(secret,'room','peer',guest,host.publicKey,false);
  const nextHost=sessionKeys(secret,'room','peer',ephemeralKey(),guest.publicKey,true);
  assert.deepEqual(a.encode,b.decode);
  assert.deepEqual(a.decode,b.encode);
  assert.notDeepEqual(a.encode.key,a.decode.key);
  assert.notDeepEqual(a.encode.key,nextHost.encode.key);
  assert.notDeepEqual(a.encode.key,context(secret,'room','peer','host').key);
});

test('two guests join through the relay by code and receive only their own data',async t=>{
  const o=await fixture(t), host=await startHost(o);
  const first=await host.invite(), second=await host.invite();
  assert.deepEqual(Object.keys(first).sort(),['code','expiresAt','inviteId']);
  const guestA=await joinHost({...o,code:first.code}), guestB=await joinHost({...o,code:normalizeCode(second.code)});
  assert.equal(typeof first.expiresAt,'number');
  await assert.rejects(joinHost({...o,code:first.code}),{status:404});
  assert.equal(guestA.paired,false);
  await assert.rejects(guestA.send({kind:'join',name:'A'}),/still pairing/);
  assert.deepEqual(await host.poll(),[]);
  assert.deepEqual(await guestA.poll(),[]);
  assert.deepEqual(await guestB.poll(),[]);
  assert.equal(guestA.paired,true);
  assert.equal(guestB.paired,true);
  await Promise.all([guestA.send({kind:'join',name:'A'}),guestB.send({kind:'join',name:'B'})]);
  const arrived=await host.poll();
  assert.equal(arrived.length,2);
  assert.deepEqual(await host.poll(),[]);
  assert.equal(arrived.find(x=>x.message.name==='A').peerId,guestA.peerId);
  await host.send(guestA.peerId,{kind:'approved-artifact',text:'Only A should receive this'});
  await host.send(guestB.peerId,{kind:'declined'});
  assert.deepEqual(await guestA.poll(),[{message:{kind:'approved-artifact',text:'Only A should receive this'}}]);
  assert.deepEqual(await guestB.poll(),[{message:{kind:'declined'}}]);
  assert.deepEqual(await guestB.poll(),[]);
  await host.revoke(guestA.peerId);
  await assert.rejects(guestA.poll(),{status:404});
  await assert.rejects(guestA.send({kind:'edit'}),{status:404});
  assert.deepEqual(await guestB.poll(),[]);
  const unused=await host.invite();
  await host.end();
  assert.equal(host.active,false);
  await assert.rejects(host.invite(),/closed/);
  await assert.rejects(guestB.poll(),{status:404});
  await assert.rejects(joinHost({...o,code:unused.code}),{status:404});
});

test('relay guest credentials do not grant invite issuance, revocation, or room termination',async t=>{
  const o=await fixture(t);
  const {body:{roomId,hostToken}}=await raw(o,'start');
  const inviteId=lookup(randomCode());
  await raw(o,'invite',{roomId,inviteId},hostToken);
  const {body:{peerId,peerToken}}=await raw(o,'join',{inviteId});
  const attempted={roomId,peerId,inviteId:lookup(randomCode()),ack:0};
  for(const route of ['host-poll','invite','revoke','end']) assert.equal((await raw(o,route,attempted,peerToken)).status,404);
  assert.equal((await raw(o,'host-poll',attempted,hostToken)).status,200);
  assert.equal((await raw(o,'guest-poll',attempted,peerToken)).status,200);
});

test('the host can resume before expiry without accepting writes while unavailable',async t=>{
  let at=Date.now();
  const o=await fixture(t,{now:()=>at,inviteMs:2000});
  const host=await startHost(o);
  const short=await host.invite();
  at+=2001;
  await assert.rejects(joinHost({...o,code:short.code}),{status:404});
  const i=await host.invite(), guest=await joinHost({...o,code:i.code});
  await host.poll();
  await guest.poll();
  assert.equal(guest.hostPresent,true);
  at+=15_001;
  await guest.poll();
  assert.equal(guest.hostPresent,false);
  await assert.rejects(guest.send({kind:'join'}),{status:425});
  await host.poll();
  await guest.send({kind:'join'});
  assert.equal((await host.poll())[0].peerId,guest.peerId);
  at+=120_001;
  await assert.rejects(guest.poll(),{status:404});
  await assert.rejects(host.poll(),{status:404});
});

test('HTTP is rejected unless explicitly enabled for numeric loopback tests',async()=>{
  for(const opts of [{relayUrl:'http://127.0.0.1:9785'},{relayUrl:'http://example.com',allowInsecureLoopback:true},
    {relayUrl:'https://example.com'},{relayUrl:'https://example.com?session=id'}]) {
    await assert.rejects(startHost(opts),/HTTPS relay/);
  }
  await assert.rejects(startHost({}),/not configured/);
});
