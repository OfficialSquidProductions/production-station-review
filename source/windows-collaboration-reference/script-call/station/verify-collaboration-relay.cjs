'use strict';

const assert=require('node:assert/strict');
const {generateKeyPairSync}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {tmpdir}=require('node:os');
const {spawn}=require('node:child_process');
const {fixture}=require('./collab-cloudflare/worker/fixture.cjs');

async function run(){
  const scratch=await fs.mkdtemp(path.join(tmpdir(),'station-relay-native-'));
  const host=path.join(scratch,'host'), guest=path.join(scratch,'guest');
  await Promise.all([fs.mkdir(host),fs.mkdir(guest)]);
  const {runtime,credentials,url}=await fixture([['host'],['guest']]);
  const environments={
    ...process.env,STATION_QA_SIGNAL_ENDPOINT:url,STATION_QA_SIGNAL_LOOPBACK:'1',STATION_QA_FORCE_FALLBACK:'1',
  };
  const handles=[];
  const exited=[];
  function start(role,folder){
    const child=spawn(process.execPath,[path.join(__dirname,'verify-collaboration-live.cjs'),'run',role,folder],{
      env:environments,stdio:'inherit',windowsHide:true,
    });
    handles.push(child);
    const finished=new Promise((resolve,reject)=>{child.once('close',resolve);child.once('error',reject);});
    exited.push(finished);
  }
  async function handoff(source,target,file){
    const ends=Date.now()+80_000;
    while(Date.now()<ends){
      try{
        const destination=path.join(target,'in-'+file);
        const staged=destination+'.tmp';
        await fs.copyFile(path.join(source,'out-'+file),staged);
        await fs.rename(staged,destination);
        return;
      }catch(error){if(error.code!=='ENOENT')throw error;}
      if(handles.some(child=>child.exitCode!==null))throw Error('A packaged fixture closed before completing the handoff.');
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error('The packaged fixture timed out before completing the handoff.');
  }
  try{
    const seats=[host,guest].map(()=>generateKeyPairSync('rsa',{modulusLength:2048,
      privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}}));
    for(const [index,folder] of [host,guest].entries()){
      await fs.writeFile(path.join(folder,'local.json'),
        JSON.stringify({admission:credentials[index],privateKey:seats[index].privateKey}),{mode:0o600});
      await fs.writeFile(path.join(folder,'peer.pem'),seats[1-index].publicKey,{mode:0o600});
    }
    start('host',host);
    await handoff(host,guest,'invite');
    start('guest',guest);
    const rounds=environments.STATION_QA_IDLE_BURST==='1'?['','-reconnect']:[''];
    for(const suffix of rounds){
      if(suffix)await handoff(host,guest,'invite'+suffix);
      await handoff(guest,host,'guest-check'+suffix);
      await handoff(host,guest,'host-check'+suffix);
      if(environments.STATION_QA_IDLE_BURST==='1')await handoff(guest,host,'submitted'+suffix);
    }
    assert.deepEqual(await Promise.all(exited),[0,0]);
  } finally {
    for(const child of handles)if(child.exitCode===null)child.kill();
    await Promise.allSettled(exited);
    await runtime.dispose();
    await fs.rm(scratch,{recursive:true,force:true,maxRetries:6,retryDelay:100});
  }
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});
