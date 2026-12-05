'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createHash,generateKeyPairSync,sign}=require('node:crypto');
const {WindowsUpdates,releasePaths,verifyEnvelope,stageInstaller}=require('../station/windows/updater.cjs');

const keys=generateKeyPairSync('ed25519');
const channel='windows-qa';
const installed='0.2.5',version='0.2.6';
const paths=releasePaths(channel,version);
const config={trustMode:'authenticode',channel,appId:paths.appId,publicKey:keys.publicKey.export({type:'spki',format:'pem'}),publisher:'Test publisher'};
const bytes=Buffer.from('Synthetic installer bytes');
const manifest={
 schema:2,trustMode:config.trustMode,appId:config.appId,channel,version,platform:'win32-x64',url:paths.installerUrl,notes:'Synthetic update',
 issuedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+86400000).toISOString(),
 size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')
};
function seal(value=manifest,key=keys.privateKey){
 const payload=Buffer.from(JSON.stringify(value));
 return {payload:payload.toString('base64'),signature:sign(null,payload,key).toString('base64')};
}
async function temp(t){
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),'station-updates-test-'));
 t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 return folder;
}

test('only new, scoped, current Windows manifests signed by the configured key qualify',()=>{
 assert.deepEqual(verifyEnvelope(seal(),config,installed),manifest);
 assert.equal(verifyEnvelope(seal(),config,version),null);
 assert.equal(verifyEnvelope(seal(),config,'0.3.0'),null);
 assert.throws(()=>verifyEnvelope(seal(manifest,generateKeyPairSync('ed25519').privateKey),config,installed),/signature/);
 for(const change of [
  {appId:'org.squidproductions.callsheet.prototype'},
  {channel:'windows-stable'},{platform:'darwin-arm64'},{url:paths.installerUrl+'?fake=true'}
 ])assert.throws(()=>verifyEnvelope(seal({...manifest,...change}),config,installed),/different installer or channel/);
 assert.throws(()=>verifyEnvelope(seal({...manifest,expiresAt:manifest.issuedAt}),config,installed),/expired/);
});

test('signed GitHub query is preserved, foreign redirects and altered bytes are rejected',async t=>{
 const folder=await temp(t);
 const file=path.join(folder,'verified.exe');
 const cdn='https://release-assets.githubusercontent.com/synthetic?sp=r&sig=fixture&name=Test%20Setup.exe';
 const requests=[];
 await stageInstaller(manifest,file,async(url,{redirect})=>{
  assert.equal(redirect,'manual');
  requests.push(url);
  if(url===paths.installerUrl)return Response.redirect(cdn,302);
  assert.equal(url,cdn);
  return new Response(bytes);
 });
 assert.deepEqual(requests,[paths.installerUrl,cdn]);
 assert.deepEqual(await fs.readFile(file),bytes);
 await assert.rejects(stageInstaller(manifest,path.join(folder,'untrusted.exe'),async()=>Response.redirect('https://example.invalid/'+cdn)),/outside/);
 await assert.rejects(stageInstaller(manifest,path.join(folder,'altered.exe'),async()=>new Response(Buffer.alloc(bytes.length))),/digest/);
});

test('download and install authenticate with the publisher, back up and launch only after acceptance',async t=>{
 const folder=await temp(t),events=[];
 let denyPublisher=false;
 const updater=new WindowsUpdates({
  app:{getVersion:()=>installed,getPath:()=>folder},config,
  notify:state=>events.push(state.status),
  fetcher:async url=>url===paths.manifestUrl?Response.json(seal()):new Response(bytes),
  verifyAuthenticode:async(file,publisher)=>{
   assert.equal(publisher,config.publisher);
   assert.deepEqual(await fs.readFile(file),bytes);
   events.push('verify publisher');
   if(denyPublisher)throw Error('Publisher was rejected.');
  },
  prepareInstall:async()=>{events.push('backup');return done=>events.push(done?'restart':'resume');},
  installerWindow:()=>'12345',
  launch:async(file,owner)=>{
   assert.equal(owner,'12345');
   assert.deepEqual(await fs.readFile(file),bytes);
   events.push('launch');
  }
 });
 assert.equal((await updater.check()).status,'available');
 denyPublisher=true;
 assert.equal((await updater.download()).status,'error');
 assert(!events.includes('launch'));
 denyPublisher=false;
 await updater.check();
 assert.equal((await updater.download()).status,'downloaded');
 assert.equal((await updater.install()).status,'installing');
 assert.deepEqual(events.slice(-5),['installing','verify publisher','backup','launch','restart']);
 updater.preferences(false);
 const saved=new WindowsUpdates({app:{getPath:()=>folder},config,notify:()=>{}});
 assert.equal(saved.status().automatic,false);
});

test('a staged installer modified after download is rejected again before preparing installation',async t=>{
 const folder=await temp(t);
 const updater=new WindowsUpdates({
  app:{getVersion:()=>installed,getPath:()=>folder},config,
  notify:()=>{},fetcher:async url=>url===paths.manifestUrl?Response.json(seal()):new Response(bytes),
  verifyAuthenticode:async()=>{},prepareInstall:async()=>assert.fail('Installer must be verified first'),
  launch:async()=>assert.fail('Do not launch a changed installer')
 });
 await updater.check();await updater.download();
 await fs.writeFile(updater.file,Buffer.alloc(bytes.length));
 assert.equal((await updater.install()).status,'error');
});

const metadataConfig={...config,trustMode:'signed-metadata',publisher:undefined};
const metadataManifest={...manifest,trustMode:'signed-metadata'};

test('metadata-only trust is explicit and an incompatible trust mode never falls back',async t=>{
 const folder=await temp(t),events=[];
 assert.throws(()=>verifyEnvelope(seal(metadataManifest),config,installed),/different installer or channel/);
 assert.throws(()=>verifyEnvelope(seal(manifest),metadataConfig,installed),/different installer or channel/);
 assert.throws(()=>verifyEnvelope(seal(metadataManifest),{...metadataConfig,trustMode:undefined},installed),/trust policy/);
 const updater=new WindowsUpdates({
  app:{getVersion:()=>installed,getPath:()=>folder},config:metadataConfig,notify:()=>{},
  fetcher:async url=>url===paths.manifestUrl?Response.json(seal(metadataManifest)):new Response(bytes),
  verifyAuthenticode:async()=>assert.fail('Metadata-only release has no Authenticode publisher'),
  prepareInstall:async()=>{events.push('backup');return done=>events.push(done?'quit':'resume');},
  launch:async()=>{events.push('Windows shell');throw Error('Windows blocked the installer.');}
 });
 assert.equal((await updater.check()).status,'available');
 assert.equal((await updater.download()).status,'downloaded');
 const result=await updater.install();
 assert.equal(result.status,'downloaded');
 assert.match(result.reason,/blocked/);
 assert.deepEqual(events,['backup','Windows shell','resume']);
});

test('reject replays across launches and permit freshly signed metadata for the same immutable installer',async t=>{
 const folder=await temp(t);
 let response=metadataManifest;
 const issue=Date.parse(manifest.issuedAt);
 const renewed={
  ...metadataManifest,issuedAt:new Date(issue+2000).toISOString(),expiresAt:new Date(issue+86401000).toISOString()
 };
 const make=()=>new WindowsUpdates({
  app:{getVersion:()=>installed,getPath:()=>folder},config:metadataConfig,notify:()=>{},
  fetcher:async()=>Response.json(seal(response)),prepareInstall:async()=>assert.fail('Do not install a replay')
 });
 assert.equal((await make().check()).status,'available');
 response=renewed;
 assert.equal((await make().check()).status,'available');
 response=metadataManifest;
 assert.equal((await make().check()).status,'error');
 response={...renewed,sha256:'0'.repeat(64)};
 assert.equal((await make().check()).status,'error');
 response={...renewed,version:'0.2.7',url:releasePaths(channel,'0.2.7').installerUrl};
 assert.equal((await make().check()).status,'available');
 response=renewed;
 assert.equal((await make().check()).status,'error');
});
