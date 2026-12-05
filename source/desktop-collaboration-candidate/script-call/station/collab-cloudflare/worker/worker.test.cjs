'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {fixture}=require('./fixture.cjs');
const {PROTOCOL,PING,PONG}=require('../relay-limits.cjs');
const {id,token,ephemeralKey,randomCode,lookup,commitment}=require('../identity.cjs');

const hostRoles=Array.from({length:100},()=>['host']);
const guestRoles=Array.from({length:200},()=>['guest']);
function send(runtime,admission,secret=token()){
  return (op,body)=>runtime.dispatchFetch('http://localhost/station/v1/'+op,{
    method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+admission,'x-station-session':secret},
    body:JSON.stringify(body),
  });
}
async function accepted(response){
  const res=await response;
  assert.equal(res.status,200,JSON.stringify(await res.clone().json()));
  return res.json();
}
test('100 rooms relay to 200 active guests on 300 sockets after an idle interval',async t=>{
  const {runtime,credentials,url}=await fixture([...hostRoles,...guestRoles]);
  t.after(()=>runtime.dispose());
  const started=performance.now();
  const rooms=await Promise.all(hostRoles.map(async(_,i)=>{
    const host=send(runtime,credentials[i]),roomId=id();
    await accepted(host('start',{roomId}));
    return {host,roomId,guests:[]};
  }));
  assert.equal((await send(runtime,credentials[0])('start',{roomId:id()})).status,503);
  for(let wave=0;wave<2;wave++){
    await Promise.all(rooms.map(async(room,i)=>{
      const admission=credentials[100+100*wave+i];
      const guest=send(runtime,admission);
      const pair=await pairFor(room.host,guest,room.roomId);
      assert.equal((await guest('guest-poll',{...pair,roomId:rooms[(i+1)%100].roomId})).status,404);
      await authorizeRelay(room.host,guest,pair);
      if(wave===0)room.wire=await connectHost(url,room.host,credentials[i],pair);
      const wire=await connectGuest(url,guest,admission,pair);
      room.wire.socket.send(pair.peerId+':!bind');
      room.guests.push({wire,pair});
    }));
  }
  const connected=rooms.flatMap(room=>[room.wire,...room.guests.map(guest=>guest.wire)]);
  await reached(()=>rooms.every(room=>room.guests.every(({wire,pair})=>
    wire.messages.includes('!ready')&&room.wire.messages.includes(pair.peerId+':!ready'))));
  assert.equal(connected.length,300);
  await delay(12_000);
  for(const wire of connected)wire.socket.send(PING);
  await reached(()=>connected.every(wire=>wire.messages.includes(PONG)),5000);
  const burst=Array.from({length:8},(_,index)=>index);
  const payload=frame=>'X'.repeat(frame===0?16*1024:1024);
  for(const [i,room] of rooms.entries())for(const [seat,{wire,pair}] of room.guests.entries()){
    for(const frame of burst){
      room.wire.socket.send(pair.peerId+':.Host'+i+'Seat'+seat+'Frame'+frame+payload(frame));
      wire.socket.send('.Guest'+i+'Seat'+seat+'Frame'+frame+payload(frame));
    }
  }
  await reached(()=>rooms.every((room,i)=>room.guests.every(({wire,pair},seat)=>burst.every(frame=>
    wire.messages.includes('.Host'+i+'Seat'+seat+'Frame'+frame+payload(frame))&&
    room.wire.messages.includes(pair.peerId+':.Guest'+i+'Seat'+seat+'Frame'+frame+payload(frame))))),10000);
  for(const room of rooms)for(const {wire,pair} of room.guests){
    for(const _ of burst){
      wire.socket.send('!ack');
      room.wire.socket.send(pair.peerId+':!ack');
    }
  }
  await reached(()=>rooms.every(room=>room.guests.every(({wire,pair})=>
    wire.messages.filter(message=>message==='!ack').length===burst.length&&
    room.wire.messages.filter(message=>message===pair.peerId+':!ack').length===burst.length)),10000);
  const first=rooms[0],removed=first.guests[0];
  await accepted(first.host('revoke',removed.pair));
  await removed.wire.closed;
  const admission=credentials[100];
  const guest=send(runtime,admission);
  const replacement=await pairFor(first.host,guest,first.roomId);
  await authorizeRelay(first.host,guest,replacement);
  const rejoined=await connectGuest(url,guest,admission,replacement);
  first.wire.socket.send(replacement.peerId+':!bind');
  await reached(()=>rejoined.messages.includes('!ready'));
  first.wire.socket.send(replacement.peerId+':.Reconnected');
  await reached(()=>rejoined.messages.includes('.Reconnected'));
  await Promise.all(rooms.map(async({host,roomId})=>{
    await accepted(host('end',{roomId}));
    assert.equal((await host('host-poll',{roomId})).status,404);
  }));
  await Promise.all([...connected,rejoined].map(wire=>wire.closed));
  const recoveredRoom=id();
  await accepted(rooms[0].host('start',{roomId:recoveredRoom}));
  await accepted(rooms[0].host('end',{roomId:recoveredRoom}));
  t.diagnostic('100 rooms, 200 active guests and 300 sockets. 12 seconds idle, 3,200 burst frames (about 9 MiB) acknowledged, one guest rejoined and a room slot recovered. '+Math.round(performance.now()-started)+' ms');
});
test('admission, bounded frames, revocation and request limits',async t=>{
  const {runtime,credentials}=await fixture([['host'],['guest'],['guest']]);
  t.after(()=>runtime.dispose());
  const [host,guest,other]=credentials.map(value=>send(runtime,value));
  const roomId=id(), key=ephemeralKey(), digest=lookup(randomCode()), lookup2=lookup(randomCode());
  const committed=commitment(key.publicKey,digest);
  assert.equal((await send(runtime,token())('start',{roomId})).status,403);
  assert.equal((await guest('start',{roomId})).status,403);
  await accepted(host('start',{roomId}));
  assert.equal((await host('invite',{roomId,lookup:digest,commitment:committed,title:'fictional project'})).status,400);
  await accepted(host('invite',{roomId,lookup:lookup2,commitment:committed}));
  await accepted(host('invite',{roomId,lookup:digest,commitment:committed}));
  assert.equal((await other('join',{lookup:lookup2,key:key.publicKey})).status,404);
  const {peerId}=await accepted(guest('join',{lookup:digest,key:key.publicKey}));
  assert.equal((await other('join',{lookup:digest,key:key.publicKey})).status,404);
  assert.equal((await other('guest-poll',{roomId,peerId})).status,404);
  assert.equal((await host('offer',{roomId,peerId,frame:'A'.repeat(70)})).status,409);
  assert.equal((await guest('introduce',{roomId,peerId,frame:'A'.repeat(1000)})).status,400);
  assert.equal((await host('offer',{roomId,peerId,frame:'A'.repeat(26_000)})).status,413);
  await accepted(host('revoke',{roomId,peerId}));
  assert.equal((await guest('guest-poll',{roomId,peerId})).status,404);
  for(let i=0;i<12;i++)await other('join',{lookup:lookup(randomCode()),key:key.publicKey});
  assert.equal((await other('join',{lookup:lookup(randomCode()),key:key.publicKey})).status,429);
});
test('an expired admission cannot start a new room',async t=>{
  const {runtime,credentials}=await fixture([['host']],{admissionMs:2500});
  t.after(()=>runtime.dispose());
  const host=send(runtime,credentials[0]);
  await accepted(host('start',{roomId:id()}));
  await new Promise(resolve=>setTimeout(resolve,2600));
  assert.equal((await host('start',{roomId:id()})).status,403);
});

test('expired pilot rejects even admitted traffic',async t=>{
  const {runtime,credentials}=await fixture([['host']],{pilotMs:2700});
  t.after(()=>runtime.dispose());
  const host=send(runtime,credentials[0]);
  await accepted(host('start',{roomId:id()}));
  await new Promise(resolve=>setTimeout(resolve,2800));
  assert.equal((await host('start',{roomId:id()})).status,503);
});

test('unclaimed eight-character code expires at the fixed two-minute limit',
  {skip:process.env.STATION_QA_LONG_EXPIRY!=='1'},async t=>{
  const {runtime,credentials}=await fixture([['host'],['guest']]);
  t.after(()=>runtime.dispose());
  const [host,guest]=credentials.map(value=>send(runtime,value));
  const roomId=id(), key=ephemeralKey(), digest=lookup(randomCode());
  await accepted(host('start',{roomId}));
  const {expiresAt}=await accepted(host('invite',{roomId,lookup:digest,commitment:commitment(key.publicKey,digest)}));
  await new Promise(resolve=>setTimeout(resolve,expiresAt-Date.now()+500));
  assert.equal((await guest('join',{lookup:digest,key:key.publicKey})).status,404);
});

function relaySocket(url,admission,ticket){
  const messages=[];
  const socket=new WebSocket(url.replace(/^http/,'ws')+'/station/v1/relay-socket',
    [PROTOCOL,'admission.'+admission,'ticket.'+ticket]);
  socket.addEventListener('message',event=>messages.push(event.data));
  const open=new Promise((resolve,reject)=>{
    socket.addEventListener('open',resolve,{once:true});
    socket.addEventListener('error',()=>reject(Error('relay admission rejected')),{once:true});
  });
  const closed=new Promise(resolve=>socket.addEventListener('close',resolve,{once:true}));
  return {socket,open,closed,messages};
}
const digest=value=>require('node:crypto').createHash('sha256').update(value).digest('hex');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function reached(test,timeout=3000){
  const until=Date.now()+timeout;
  do{
    if(test())return;
    await delay(20);
  }while(Date.now()<until);
  assert.fail('The relay event was not delivered.');
}
async function pairFor(host,guest,roomId){
  const key=ephemeralKey(), lookupId=lookup(randomCode());
  await accepted(host('invite',{roomId,lookup:lookupId,commitment:commitment(key.publicKey,lookupId)}));
  const {peerId}=await accepted(guest('join',{lookup:lookupId,key:ephemeralKey().publicKey}));
  const pair={roomId,peerId};
  await accepted(host('welcome',{...pair,key:key.publicKey}));
  await accepted(guest('introduce',{...pair,frame:'A'.repeat(60)}));
  return pair;
}
async function authorizeRelay(host,guest,pair){
  await accepted(host('relay-offer',{...pair,frame:'A'.repeat(60)}));
  return accepted(guest('relay-accept',pair));
}
async function connectHost(url,host,admission,pair){
  const key=token();
  await accepted(host('relay-ticket-host',{...pair,ticketHash:digest(key)}));
  const wire=relaySocket(url,admission,key);
  await wire.open;
  return wire;
}
async function connectGuest(url,guest,admission,pair,options={}){
  const key=token();
  await accepted(guest('relay-ticket-guest',{...pair,ticketHash:digest(key)}));
  if(options.wrongAdmission)await assert.rejects(relaySocket(url,options.wrongAdmission,key).open,/rejected/);
  const wire=relaySocket(url,admission,key);
  await wire.open;
  if(options.checkReplay)await assert.rejects(relaySocket(url,admission,key).open,/rejected/);
  return wire;
}
async function boundPair(url,host,guest,admissions,pair){
  const a=await connectHost(url,host,admissions[0],pair);
  const b=await connectGuest(url,guest,admissions[1],pair);
  a.socket.send(pair.peerId+':!bind');
  await reached(()=>a.messages.includes(pair.peerId+':!ready')&&b.messages.includes('!ready'));
  return [a,b];
}
test('independent same-room lanes isolate identity, quota exhaustion, denial, and revocation',async t=>{
  const {runtime,url,credentials}=await fixture([['host'],['guest'],['guest'],['host'],['guest']],{relayLimit:4});
  t.after(()=>runtime.dispose());
  const [host,guest,secondGuest,otherHost,otherGuest]=credentials.map(auth=>send(runtime,auth));
  const roomId=id(),otherRoom=id();
  await accepted(host('start',{roomId}));
  await accepted(otherHost('start',{roomId:otherRoom}));
  const first=await pairFor(host,guest,roomId);
  const second=await pairFor(host,secondGuest,roomId);
  const other=await pairFor(otherHost,otherGuest,otherRoom);
  assert.equal((await guest('relay-accept',first)).status,404);
  assert.equal((await host('relay-ticket-host',{...first,ticketHash:digest(token())})).status,404);
  await assert.rejects(relaySocket(url,credentials[1],token()).open,/rejected/);
  assert.equal((await otherHost('relay-offer',{...first,frame:'A'.repeat(60)})).status,404);
  await authorizeRelay(host,guest,first);
  await authorizeRelay(host,secondGuest,second);
  await authorizeRelay(otherHost,otherGuest,other);
  const a=await connectHost(url,host,credentials[0],first);
  const b=await connectGuest(url,guest,credentials[1],first,{wrongAdmission:credentials[2],checkReplay:true});
  const c=await connectGuest(url,secondGuest,credentials[2],second);
  const [d,e]=await boundPair(url,otherHost,otherGuest,credentials.slice(3),other);
  assert.equal((await guest('guest-poll',second)).status,404);
  assert.equal((await host('relay-ticket-host',{...second,ticketHash:digest(token())})).status,409);
  for(const pair of [first,second,other])a.socket.send(pair.peerId+':!bind');
  await reached(()=>b.messages.includes('!ready')&&c.messages.includes('!ready')&&a.messages.includes(other.peerId+':!closed'));
  a.socket.send(first.peerId+':.OnlyFirstSeat');
  a.socket.send(second.peerId+':.OnlySecondSeat');
  await reached(()=>b.messages.includes('.OnlyFirstSeat')&&c.messages.includes('.OnlySecondSeat'));
  assert.deepEqual(b.messages,['!ready','.OnlyFirstSeat']);
  assert.deepEqual(c.messages,['!ready','.OnlySecondSeat']);
  assert.deepEqual(d.messages,[other.peerId+':!ready']);
  assert.deepEqual(e.messages,['!ready']);
  b.socket.send('!ack');
  await reached(()=>a.messages.includes(first.peerId+':!ack'));
  // Repeated sends to a stalled first seat cannot close or use the second seat's window.
  for(let i=0;i<17;i++)a.socket.send(first.peerId+':.SyntheticFrame'+i);
  assert.equal((await b.closed).code,1008);
  await reached(()=>a.messages.includes(first.peerId+':!closed'));
  assert(!b.messages.includes('.SyntheticFrame16'));
  c.socket.send('!ack');
  c.socket.send('.SecondSeatStillActive');
  await reached(()=>a.messages.includes(second.peerId+':.SecondSeatStillActive'));
  await accepted(host('revoke',first));
  const declined=await pairFor(host,guest,roomId);
  await accepted(host('revoke',declined));
  assert.equal((await guest('guest-poll',declined)).status,404);
  const replacement=await pairFor(host,guest,roomId);
  await authorizeRelay(host,guest,replacement);
  const rejoined=await connectGuest(url,guest,credentials[1],replacement);
  a.socket.send(replacement.peerId+':!bind');
  await reached(()=>rejoined.messages.includes('!ready'));
  await accepted(host('revoke',replacement));
  assert.equal((await rejoined.closed).code,1000);
  const exhausted=await pairFor(host,guest,roomId);
  const denial=await host('relay-offer',{...exhausted,frame:'A'.repeat(60)});
  assert.equal(denial.status,429);
  assert.match((await denial.json()).error,/pilot has reached/);
  a.socket.send(second.peerId+':.SecondSeatAfterLimit');
  await reached(()=>c.messages.includes('.SecondSeatAfterLimit'));
  await accepted(host('end',{roomId}));
  await accepted(otherHost('end',{roomId:otherRoom}));
  await Promise.all([a.closed,c.closed,d.closed,e.closed]);
});

test('an established relay discards bytes after the admission deadline',async t=>{
  const {runtime,url,credentials}=await fixture([['host'],['guest']],{admissionMs:6500});
  t.after(()=>runtime.dispose());
  const [host,guest]=credentials.map(auth=>send(runtime,auth));
  const roomId=id();
  await accepted(host('start',{roomId}));
  const pair=await pairFor(host,guest,roomId);
  const {expiresAt}=await authorizeRelay(host,guest,pair);
  const [a,b]=await boundPair(url,host,guest,credentials,pair);
  await delay(expiresAt-Date.now()+50);
  a.socket.send(pair.peerId+':.SyntheticLateFrame');
  await reached(()=>a.messages.includes(pair.peerId+':!closed'));
  assert.deepEqual(b.messages,['!ready']);
  a.socket.close();
  b.socket.close();
});

test('the relay enforces the total encrypted byte budget in each direction',async t=>{
  const {runtime,url,credentials}=await fixture([['host'],['guest']]);
  t.after(()=>runtime.dispose());
  const [host,guest]=credentials.map(auth=>send(runtime,auth));
  const roomId=id();
  await accepted(host('start',{roomId}));
  const pair=await pairFor(host,guest,roomId);
  await authorizeRelay(host,guest,pair);
  const [source,target]=await boundPair(url,host,guest,credentials,pair);
  target.socket.addEventListener('message',event=>{if(event.data.startsWith('.'))target.socket.send('!ack');});
  const prefix=pair.peerId+':';
  const chunk=prefix+'.'+'A'.repeat(32*1024-1);
  for(let sent=0;sent<320;sent+=8){
    for(let index=0;index<8;index++)source.socket.send(chunk);
    await reached(()=>source.messages.filter(message=>message===prefix+'!ack').length===sent+8,8000);
    await delay(100);
  }
  source.socket.send(prefix+'.OverTheBudget');
  assert.equal((await target.closed).code,1008);
  await reached(()=>source.messages.includes(prefix+'!closed'));
  assert(!target.messages.includes('.OverTheBudget'));
  await accepted(host('end',{roomId}));
  await source.closed;
});

test('a room that spends its retry allocation cannot consume another room’s grants',async t=>{
  const {runtime,url,credentials}=await fixture([['host'],['guest'],['host'],['guest']],{relayLimit:12});
  t.after(()=>runtime.dispose());
  const [host,guest,otherHost,otherGuest]=credentials.map(auth=>send(runtime,auth));
  const roomId=id(),otherRoom=id();
  await accepted(host('start',{roomId}));
  await accepted(otherHost('start',{roomId:otherRoom}));
  for(let index=0;index<8;index++){
    const pair=await pairFor(host,guest,roomId);
    await authorizeRelay(host,guest,pair);
    await accepted(host('revoke',pair));
  }
  const denied=await pairFor(host,guest,roomId);
  const response=await host('relay-offer',{...denied,frame:'A'.repeat(60)});
  assert.equal(response.status,429);
  assert.match((await response.json()).error,/used its relay attempts/);
  const unaffected=await pairFor(otherHost,otherGuest,otherRoom);
  await authorizeRelay(otherHost,otherGuest,unaffected);
  const [a,b]=await boundPair(url,otherHost,otherGuest,credentials.slice(2),unaffected);
  a.socket.send(unaffected.peerId+':.IndependentRoom');
  await reached(()=>b.messages.includes('.IndependentRoom'));
  await accepted(otherHost('end',{roomId:otherRoom}));
  await Promise.all([a.closed,b.closed]);
});

test('direct and forwarded seats share one four-guest admission limit and reclaimed seats can be reused',async t=>{
  const {runtime,credentials}=await fixture([['host'],['guest'],['guest'],['guest'],['guest'],['guest']],{roomLimit:1,relayLimit:8});
  t.after(()=>runtime.dispose());
  const [host,...guests]=credentials.map(auth=>send(runtime,auth));
  const roomId=id();
  const room=await accepted(host('start',{roomId}));
  const occupied=[];
  for(const [index,guest] of guests.slice(0,4).entries()){
    const pair=await pairFor(host,guest,roomId);
    occupied.push(pair);
    if(index%2===0){
      await accepted(host('offer',{...pair,frame:'A'.repeat(60)}));
      await accepted(guest('answer',{...pair,frame:'B'.repeat(60)}));
      const {peer}=await accepted(guest('guest-poll',pair));
      assert.equal(peer.expiresAt,room.expiresAt);
    }else await authorizeRelay(host,guest,pair);
  }
  const lookupId=lookup(randomCode()),key=ephemeralKey();
  assert.equal((await host('invite',{roomId,lookup:lookupId,commitment:commitment(key.publicKey,lookupId)})).status,429);
  const prior=occupied[0];
  await accepted(host('revoke',prior));
  assert.equal((await guests[0]('guest-poll',prior)).status,404);
  const replacement=await pairFor(host,guests[4],roomId);
  assert.notEqual(replacement.peerId,prior.peerId);
  assert.deepEqual((await accepted(host('host-poll',{roomId}))).peers.map(peer=>peer.peerId).sort(),
    [...occupied.slice(1).map(peer=>peer.peerId),replacement.peerId].sort());
  await accepted(host('end',{roomId}));
});

test('optional cursor frames are bounded independently of edit frames and edit acknowledgments',async t=>{
  const {runtime,url,credentials}=await fixture([['host'],['guest']]);
  t.after(()=>runtime.dispose());
  const [host,guest]=credentials.map(value=>send(runtime,value));
  const roomId=id();
  await accepted(host('start',{roomId}));
  const pair=await pairFor(host,guest,roomId);
  await authorizeRelay(host,guest,pair);
  const [writer,reader]=await boundPair(url,host,guest,credentials,pair);
  const prefix=pair.peerId+':';
  writer.socket.send(prefix+'~FictionalCursor');
  writer.socket.send(prefix+'~CoalescedCursor');
  writer.socket.send(prefix+'.FictionalEdit');
  await reached(()=>reader.messages.includes('.FictionalEdit'));
  assert.deepEqual(reader.messages,['!ready','~FictionalCursor','.FictionalEdit']);
  reader.socket.send('!ack');
  await reached(()=>writer.messages.includes(prefix+'!ack'));
  assert.equal(writer.messages.filter(message=>message===prefix+'!ack').length,1);
  await delay(850);
  writer.socket.send(prefix+'~FictionalResumedCursor');
  await reached(()=>reader.messages.includes('~FictionalResumedCursor'));
  await accepted(host('end',{roomId}));
  await Promise.all([writer.closed,reader.closed]);
});
