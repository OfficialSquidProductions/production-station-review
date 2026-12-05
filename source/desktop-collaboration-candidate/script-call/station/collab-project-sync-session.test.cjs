'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createCipheriv,createDecipheriv,randomBytes}=require('node:crypto');
const transport=require('./collab-cloudflare/client.cjs');
const {fixture}=require('./collab-cloudflare/worker/fixture.cjs');
const {createSession}=require('./collab-session.cjs');
const {createProjectSyncCache}=require('./collab-project-sync-cache.cjs');
const {createSharedFileSelection}=require('./collab-project-sync-files.cjs');

function protectedStorageFixture() {
  const key=randomBytes(32);
  return {
    isAsyncEncryptionAvailable:async()=>true,
    async encryptStringAsync(value){
      const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
      const bytes=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
      return Buffer.concat([iv,cipher.getAuthTag(),bytes]);
    },
    async decryptStringAsync(value){
      const decipher=createDecipheriv('aes-256-gcm',key,value.subarray(0,12));
      decipher.setAuthTag(value.subarray(12,28));
      return {result:Buffer.concat([decipher.update(value.subarray(28)),decipher.final()]).toString('utf8')};
    },
  };
}

async function waitFor(read,predicate,label){
  const until=Date.now()+12_000;
  do {
    const value=await read();
    if(predicate(value))return value;
    await new Promise(resolve=>setTimeout(resolve,40));
  } while(Date.now()<until);
  assert.fail('Timed out waiting for '+label);
}

test('normal session requests keep a signed incremental shared copy across a code-only rejoin',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'station-sync-session-'));
  const hostProfile=path.join(root,'host'),guestProfile=path.join(root,'guest');
  const references=path.join(root,'references');
  await Promise.all([fs.mkdir(hostProfile),fs.mkdir(guestProfile),fs.mkdir(references)]);
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const {runtime,url,credentials}=await fixture([['host'],['guest']]);
  const transportOptions={endpoint:url,loopback:true,fallback:true,localDeadlineMs:100,
    createRtc:()=>{throw Error('Use the loopback relay for this test.');}};
  const projectId='fixture-project', scenarioId='day-one';
  const lens={workspace:'shots',itemId:'shot-1',field:'lens',label:'Lens'};
  const targetId='shots:shot-1:lens';
  let current={version:'1',value:'35 mm'}, nextSelection;
  const adapter={
    prepare:async()=>{},projection:()=>({rows:[{...lens,...current}],dailyNotes:[]}),
    targets:()=>[lens],scriptInfo:()=>undefined,restoreHistory:()=>[],read:()=>current,
    canAccess:()=>true,validateValue:(_target,value)=>value,
    apply:async({value,expectedVersion,signal})=>{
      signal.throwIfAborted();assert.equal(expectedVersion,current.version);
      current={version:String(Number(current.version)+1),value};
      return current;
    },
  };
  const hostCache=createProjectSyncCache({profile:hostProfile,safeStorage:protectedStorageFixture(),platform:'darwin'});
  const protectedGuest=protectedStorageFixture();
  const guestCache=createProjectSyncCache({profile:guestProfile,safeStorage:protectedGuest,platform:'darwin'});
  const transfers=[];
  const observingTransport={...transport,async joinHost(options){
    const guest=await transport.joinHost(options);
    const send=guest.send.bind(guest);
    guest.send=packet=>{
      if(packet.kind==='project-sync-request')transfers.push({kind:packet.action,...packet.data});
      return send(packet);
    };
    return guest;
  }};
  const host=createSession({transport,transportOptions:{...transportOptions,admission:credentials[0]},notify:()=>{},
    project:async()=>({projectId,scenarioId,title:'Fictional Day One',adapter}),projectSync:{cache:hostCache,
      selection:()=>createSharedFileSelection({privateDirectory:hostProfile}),choose:async()=>nextSelection}});
  const guest=createSession({transport:observingTransport,transportOptions:{...transportOptions,admission:credentials[1]},
    projectSync:{cache:guestCache},notify:()=>{}});
  t.after(async()=>{guest.close();host.close();await runtime.dispose();});
  const hostStatus=()=>host.request('status'), guestStatus=()=>guest.request('status');
  let code=(await host.request('start',{projectId})).invite.code;
  const mapPath=path.join(references,'Fictional Parking Map.txt');
  const scriptPath=path.join(references,'Fictional Script.txt');
  const renamedPath=path.join(references,'Fictional Shooting Script.txt');
  const map=Buffer.from('Gate A'),newMap=Buffer.from('Gate C'.repeat(3600)),script=Buffer.from('Scene one');
  await Promise.all([fs.writeFile(mapPath,map),fs.writeFile(scriptPath,script)]);
  for(const file of [mapPath,scriptPath]) {nextSelection=file;await host.request('addSharedFile');}
  const [{id:mapId},{id:scriptId}]=(await hostStatus()).sharedFiles;
  async function join(){
    await guest.request('join',{code,displayName:'Fictional guest'});
    const guestWait=await waitFor(guestStatus,s=>s.comparison,'pair comparison');
    const pending=(await waitFor(hostStatus,s=>s.pendingGuests.length,'pending host approval')).pendingGuests[0];
    assert.equal(guestWait.targets.length,0);
    assert.equal(guestWait.lastSyncedAt,undefined);
    assert.equal(guestWait.comparison,pending.comparison);
    await guest.request('confirmPeer');
    await host.request('approveJoin',{id:pending.id,comparison:guestWait.comparison});
    return waitFor(guestStatus,s=>s.mode==='guest'&&s.lastSyncedAt&&!s.syncing,'saved shared copy');
  }
  const first=await join();
  assert.equal(first.targets[0].value,'35 mm');
  const [{scope,revision:base}]=await guestCache.list();
  const {leaseId}=await guest.request('acquireField',{targetId});
  await assert.rejects(host.request('acquireField',{localEditor:true,targetId}),/locked|editing/i);
  await host.request('setAutoApprove',{enabled:true});
  await guest.request('submitSuggestion',{targetId,leaseId,value:'50 mm'});
  await waitFor(guestStatus,s=>s.targets[0]?.value==='50 mm'&&!s.syncing,'saved auto-approval');
  const guestBase=(await guestCache.read(scope)).snapshot.revision;
  assert.notEqual(guestBase,base);
  assert.equal((await guest.request('leave')).online,false);
  await waitFor(hostStatus,s=>s.guests.length===0,'guest slot release');
  await Promise.all([fs.writeFile(mapPath,newMap),fs.rename(scriptPath,renamedPath)]);
  nextSelection=renamedPath;
  await host.request('addSharedFile',{id:scriptId});
  code=(await host.request('createInvite')).invite.code;
  transfers.length=0;
  const second=await join();
  assert.ok(second.sharedFiles.some(file=>file.id===scriptId&&file.name==='Fictional Shooting Script.txt'));
  assert.deepEqual(transfers.filter(packet=>packet.kind==='revision').map(packet=>packet.base),[guestBase]);
  assert.ok(transfers.filter(packet=>packet.kind==='chunk').length>1);
  assert.ok(transfers.filter(packet=>packet.kind==='chunk').every(packet=>packet.id===mapId));
  const reopened=createProjectSyncCache({profile:guestProfile,safeStorage:protectedGuest,platform:'darwin'});
  assert.deepEqual(await reopened.readAttachment({scope,id:mapId}),newMap);
  assert.deepEqual(await reopened.readAttachment({scope,id:scriptId}),script);
  assert.equal((await reopened.read(scope)).snapshot.targets[0].value,'50 mm');
});
