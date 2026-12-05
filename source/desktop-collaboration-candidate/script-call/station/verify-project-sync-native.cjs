'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {_electron:electron}=require('playwright/test');
const {fixture}=require('./collab-cloudflare/worker/fixture.cjs');
const {button,panel,request,state,until,saved,hostFixture,snapshot}=require('./verify-collaboration.cjs');

const binary=process.env.STATION_PROJECT_SYNC_QA_BINARY;
const run=randomBytes(6).toString('hex');
const sessions=new Set(),profiles=new Set();
let relay,scratch,checkpoint='validate standalone QA build';

async function start(role){
  const seat='sync-'+run+'-'+role;
  const app=await electron.launch({executablePath:binary,timeout:30000,env:{...process.env,
    STATION_QA_BACKGROUND:'1',STATION_QA_SEAT:seat,STATION_QA_SIGNAL_LOOPBACK:'1',STATION_QA_SIGNAL_STUN:'0',
    STATION_QA_FORCE_FALLBACK:'1',STATION_QA_SIGNAL_ENDPOINT:relay.url,
    STATION_QA_SIGNAL_ADMISSION:relay.credentials[role==='host'?0:1]}});
  sessions.add(app);
  const info=await app.evaluate(async({app,safeStorage})=>({version:app.getVersion(),profile:app.getPath('userData'),
    protectedStorage:await safeStorage.isAsyncEncryptionAvailable()}));
  assert.equal(info.version,'0.2.6-project-sync.1');
  assert.ok(path.basename(info.profile).startsWith('Production Station Cloudflare QA 0.2.6-project-sync.1 '));
  assert.ok(info.profile.endsWith(' '+seat));
  profiles.add(info.profile);
  assert.equal(info.protectedStorage,true);
  const page=await app.firstWindow();
  page.setDefaultTimeout(14000);
  await saved(page);
  assert.equal((await state(page)).mode,'local');
  return {app,page};
}

async function stop(app){
  await app.close();
  sessions.delete(app);
}

async function select(host,filename,id){
  assert.equal(path.dirname(filename),scratch);
  await host.app.evaluate(({dialog},file)=>{
    const original=dialog.showOpenDialog;
    dialog.showOpenDialog=async(...args)=>{
      dialog.showOpenDialog=original;
      if(args.at(-1)?.title!=='Choose a file to share with this session')return original(...args);
      return {canceled:false,filePaths:[file]};
    };
  },filename);
  await request(host.page,'addSharedFile',id?{id}:{});
}

async function join(host,guest,{commit=true}={}){
  const code=(await state(host.page)).invite.code;
  assert.equal(code.length,8);
  if(!await panel(guest.page).isVisible())await button(guest.page,'Host/Join Session').click();
  await button(guest.page,'Join Session').click();
  await guest.page.getByLabel('Join code',{exact:true}).fill(code);
  await button(guest.page,'Request to Join').click();
  await until(guest.page,s=>!!s.comparison);
  const guestState=await state(guest.page);
  assert.equal(guestState.targets.length,0);
  assert.equal(guestState.lastSyncedAt,undefined);
  await button(guest.page,'Numbers Match').click();
  await until(host.page,s=>s.pendingGuests.length===1);
  const [waiting]=(await state(host.page)).pendingGuests;
  assert.equal(waiting.comparison,guestState.comparison);
  await request(host.page,'approveJoin',{id:waiting.id,comparison:guestState.comparison});
  if(!commit)return;
  await until(guest.page,s=>s.mode==='guest'&&!!s.lastSyncedAt&&!s.syncing);
  const result=await state(guest.page);
  assert.deepEqual(result.route,['websocket']);
  return result;
}

async function verify(){
  assert.ok(path.isAbsolute(binary)&&/Production Station Sync QA(?:\.exe)?$/.test(binary));
  scratch=await fs.mkdtemp(path.join(os.tmpdir(),'station-project-sync-native-'));
  const map=path.join(scratch,'Fictional parking map.txt'),script=path.join(scratch,'Fictional script.txt');
  const renamed=path.join(scratch,'Fictional shooting script.txt');
  const mapBefore=Buffer.from('Gate A'),mapAfter=Buffer.from('Gate C\n'.repeat(5600)),scriptBytes=Buffer.from('Scene one.');
  await Promise.all([fs.writeFile(map,mapBefore),fs.writeFile(script,scriptBytes)]);
  relay=await fixture([['host'],['guest']]);
  checkpoint='open normal native app in two disposable profiles';
  const host=await start('host');
  let guest=await start('guest');
  checkpoint='set up a synthetic production through the planning interface';
  await hostFixture(host);
  checkpoint='start hosting the synthetic project';
  await request(host.page,'start',{projectId:(await snapshot(host.page)).activeProject});
  checkpoint='select two synthetic reference files';
  await select(host,map);
  await select(host,script);
  const [{id:mapId},{id:scriptId}]=(await state(host.page)).sharedFiles;
  checkpoint='join through code-only UI and approve the guest';
  const first=await join(host,guest);
  assert.ok(first.sharedFiles.every(file=>file.available));

  checkpoint='save an auto-approved synthetic edit';
  const lens=first.targets.find(target=>target.kind==='shots'&&target.id.endsWith(':lens'));
  assert.ok(lens);
  const {leaseId}=await request(guest.page,'acquireField',{targetId:lens.id});
  await assert.rejects(request(host.page,'acquireField',{localEditor:true,targetId:lens.id}));
  await request(host.page,'setAutoApprove',{enabled:true});
  await request(guest.page,'submitSuggestion',{targetId:lens.id,value:'50',leaseId});
  await until(guest.page,s=>s.targets.some(target=>target.id===lens.id&&target.value==='50')&&!s.syncing);
  checkpoint='leave and reopen the real protected offline copy';
  await request(guest.page,'leave');
  assert.equal((await state(guest.page)).online,false);
  await stop(guest.app);
  guest=await start('guest');
  const [savedCopy]=await request(guest.page,'listSharedCopies');
  assert.ok(savedCopy);
  await request(guest.page,'openSharedCopy',{scope:savedCopy.scope});
  const offline=await state(guest.page);
  assert.equal(offline.online,false);assert.equal(offline.canSuggest,false);
  assert.ok(offline.targets.some(target=>target.id===lens.id&&target.value==='50'));
  await request(guest.page,'leave');
  await until(host.page,s=>s.guests.length===0);

  checkpoint='rejoin after replacing the map and renaming the unchanged script';
  await Promise.all([fs.writeFile(map,mapAfter),fs.rename(script,renamed)]);
  await select(host,renamed,scriptId);
  await request(host.page,'createInvite');
  checkpoint='interrupt a rejoin after encryption and before the revision commits';
  await guest.app.evaluate(({app,safeStorage})=>{
    const encrypt=safeStorage.encryptStringAsync.bind(safeStorage);
    safeStorage.encryptStringAsync=async value=>{
      const ciphertext=await encrypt(value);
      await new Promise(resolve=>{app.fixtureReleaseSync=resolve;});
      return ciphertext;
    };
  });
  await join(host,guest,{commit:false});
  const deadline=Date.now()+15_000;
  while(!await guest.app.evaluate(({app})=>Boolean(app.fixtureReleaseSync))) {
    if(Date.now()>=deadline)throw Error('Timed out waiting for the protected commit boundary');
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  const waiting=await state(guest.page);
  assert.equal(waiting.syncing,true);
  assert.equal(waiting.lastSyncedAt,undefined);
  assert.equal(await guest.page.locator('.station-collab-badge').textContent(),'Syncing');
  await request(guest.page,'leave');
  await guest.app.evaluate(({app})=>app.fixtureReleaseSync());
  const [afterAbort]=await request(guest.page,'listSharedCopies');
  assert.equal(afterAbort.revision,savedCopy.revision);
  assert.equal(afterAbort.syncedAt,savedCopy.syncedAt);
  await request(guest.page,'openSharedCopy',{scope:savedCopy.scope});
  assert.ok((await state(guest.page)).sharedFiles.some(file=>file.id===scriptId&&file.name===path.basename(script)));
  await request(guest.page,'leave');
  await stop(guest.app);
  guest=await start('guest');
  await until(host.page,s=>s.guests.length===0);
  await request(host.page,'createInvite');
  checkpoint='finish catch-up on a fresh code';
  const next=await join(host,guest);
  assert.ok(next.sharedFiles.some(file=>file.id===scriptId&&file.name===path.basename(renamed)));
  checkpoint='read both saved attachments after restarting the guest';
  await request(guest.page,'leave');
  await stop(guest.app);
  guest=await start('guest');
  const [latest]=await request(guest.page,'listSharedCopies');
  assert.notEqual(latest.revision,savedCopy.revision);
  await request(guest.page,'openSharedCopy',{scope:latest.scope});
  for(const [id,expected] of [[mapId,mapAfter],[scriptId,scriptBytes]]) {
    const output=path.join(scratch,id+'.verified');
    await guest.app.evaluate(({dialog},output)=>{
      const original=dialog.showSaveDialog;
      dialog.showSaveDialog=async()=>{
        dialog.showSaveDialog=original;
        return {canceled:false,filePath:output};
      };
    },output);
    await request(guest.page,'saveSharedFile',{id});
    assert.deepEqual(await fs.readFile(output),expected);
  }
  await request(host.page,'end');
  console.log('PASS packaged native host and guest, save, restart, and attachment byte verification');
}

verify().catch(error=>{
  const detail=String(error?.message||'');
  const failure=['Protected shared project storage','app window','Process failed to launch','File not found',
    'Target page, context or browser has been closed','The fixture is unavailable','Timed out','timeout',
    'private data','does not exist','reference file','project changed','is not defined','ENOENT',
    'could not be opened','could not be verified','Could not create a new code','could not be completed'];
  console.error('STOP at '+checkpoint+(failure.some(label=>detail.includes(label))?' ('+failure.find(label=>detail.includes(label))+')':''));
  process.exitCode=1;
}).finally(async()=>{
  await Promise.allSettled([...sessions].map(stop));
  if(relay)await relay.runtime.dispose();
  for(const profile of profiles) await fs.rm(profile,{force:true,recursive:true,maxRetries:6,retryDelay:150});
  if(scratch)await fs.rm(scratch,{force:true,recursive:true,maxRetries:6,retryDelay:150});
});
