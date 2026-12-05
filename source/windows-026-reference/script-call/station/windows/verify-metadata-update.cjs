'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {_electron:electron,expect}=require('playwright/test');
const {executablePath,profile,env}=require('../verify-target.cjs');

async function run(){
 const fixture=process.env.STATION_VERIFY_UPDATE_FIXTURE;
 assert(path.isAbsolute(fixture));
 const manifest=JSON.parse(fs.readFileSync(path.join(fixture,'production-station-windows-qa-x64.json'),'utf8'));
 const release=JSON.parse(Buffer.from(manifest.payload,'base64').toString('utf8'));
 assert.equal(release.channel,'windows-qa');
 const installer=path.join(fixture,path.basename(new URL(release.url).pathname));
 const app=await electron.launch({executablePath,env,timeout:35_000});
 let exiting=false;
 try{
  const desk=await app.firstWindow();
  await expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:20_000});
  const config=await app.evaluate(({app},test)=>{
   const load=process.mainModule.require.bind(process.mainModule);
   const path=load('node:path'),fs=load('node:fs'),{Readable}=load('node:stream');
   const archive=app.getAppPath();
   const packageInfo=load(path.join(archive,'package.json'));
   const cfg=packageInfo.stationWindowsUpdate;
   if(!packageInfo.stationQA||cfg?.channel!=='windows-qa'||cfg.trustMode!=='signed-metadata'||
      app.getPath('userData')!==test.profile)throw Error('Only a dedicated packaged QA update may use the fixture.');
   const {releasePaths}=load(path.join(archive,'station/windows/updater.cjs'));
   const urls=releasePaths('windows-qa',test.version);
   const cdn='https://release-assets.githubusercontent.com/station-fixture?sig=local-test';
   const original=globalThis.fetch;
   const trace={manifest:0,download:0,cdn:0};
   globalThis.stationUpdateTrace=trace;
   globalThis.fetch=async(input,options)=>{
    const url=String(input);
    if(url===urls.manifestUrl){trace.manifest++;return Response.json(test.manifest);}
    if(url===urls.installerUrl){trace.download++;return Response.redirect(cdn,302);}
    if(url===cdn){trace.cdn++;return new Response(Readable.toWeb(fs.createReadStream(test.installer)));}
    return original(input,options);
   };
   return {version:app.getVersion(),profile:app.getPath('userData'),trustMode:cfg.trustMode};
  },{profile,version:release.version,installer,manifest});
  assert.deepEqual(config,{version:'0.2.5',profile,trustMode:'signed-metadata'});
  await desk.locator('#call-settings-open').click();
  await expect.poll(()=>app.windows().some(w=>w.url().startsWith('callsheet:'))).toBe(true);
  const call=app.windows().find(w=>w.url().startsWith('callsheet:'));
  const check=call.getByRole('button',{name:'Check for Updates',exact:true});
  await expect(check).toBeVisible();
  // No button or IPC initiates the first check.
  await expect.poll(()=>app.evaluate(()=>globalThis.stationUpdateTrace.manifest),{timeout:42_000}).toBe(1);
  await expect(call.getByText('Production Station '+release.version+' is available.',{exact:true})).toBeVisible();
  console.log('PASS packaged automatic update discovery with local signed GitHub-channel fixture');
  await check.click();
  const download=call.getByRole('button',{name:'Download update',exact:true});
  await expect(download).toBeVisible();
  await download.click();
  const restart=call.getByRole('button',{name:'Save, back up & restart',exact:true});
  await expect(restart).toBeVisible({timeout:55_000});
  const trace=await app.evaluate(()=>globalThis.stationUpdateTrace);
  assert.equal(trace.download,1);assert.equal(trace.cdn,1);
  const staging=path.join(profile,'windows-update-staging');
  const files=fs.readdirSync(staging,{recursive:true});
  const staged=path.join(staging,files.find(file=>file.endsWith('.exe')));
  assert.equal(fs.statSync(staged).size,release.size);
  const digest=createHash('sha256');
  for await(const data of fs.createReadStream(staged))digest.update(data);
  assert.equal(digest.digest('hex'),release.sha256);
  console.log('PASS normal Download update action staged the signed length and SHA-256');
  const outcome=new Promise(resolve=>app.process().once('exit',()=>resolve('exited')));
  await restart.click();
  const result=await Promise.race([outcome,new Promise(resolve=>setTimeout(()=>resolve('still running'),135_000).unref())]);
  if(result!=='exited'){
   await expect(call.getByText(/Installation was canceled in Windows|Windows blocked the installer|Windows did not confirm starting the installer/)).toBeVisible();
   assert(fs.existsSync(path.join(profile,'windows-update-recovery','workspace.json')));
   console.log('PASS native shell failure surfaced and the running version recovered with its workspace backup');
   console.log('Native Windows shell did not complete the launch. No Windows protection was bypassed.');
   throw Error('Native updater did not hand off to its installer.');
  }
  exiting=true;
  assert(fs.existsSync(path.join(profile,'windows-update-recovery','workspace.json')));
  console.log('PASS normal Save, back up & restart action saved the workspace and handed off to the Windows shell');
 }finally{
  if(!exiting){
   for(const window of app.windows())await window.evaluate(()=>document.querySelectorAll('dialog[open]').forEach(d=>d.close())).catch(()=>{});
   await Promise.race([app.close(),new Promise(resolve=>setTimeout(resolve,8_000).unref())]).catch(()=>{});
  }
 }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
