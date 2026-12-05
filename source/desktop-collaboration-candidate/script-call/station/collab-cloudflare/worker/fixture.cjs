'use strict';
const {createHash}=require('node:crypto');
const {spawn,execFile}=require('node:child_process');
const {mkdtemp,rm,writeFile}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {token}=require('../identity.cjs');
async function fixture(roles=[['host','guest']],options={}){
  const credentials=roles.map(()=>token());
  const cutoff=Date.now()+(options.pilotMs||300_000);
  const admissions=credentials.map((value,i)=>({
    hash:createHash('sha256').update(value).digest('hex'), roles:roles[i], until:options.admissionMs?Date.now()+options.admissionMs:cutoff,
  }));
  const scratch=await mkdtemp(path.join(tmpdir(),'station-worker-'));
  const bindings=path.join(scratch,'test.env');
  await writeFile(bindings,"STATION_ADMISSIONS='"+JSON.stringify(admissions)+"'\nSTATION_ROOM_LIMIT=100\nSTATION_RELAY_ENABLED=1\nSTATION_RELAY_ATTEMPT_LIMIT="+(options.relayLimit||240)+"\nSTATION_PILOT_UNTIL="+cutoff+"\n",{mode:0o600});
  const worker=spawn(process.execPath,[
    path.join(__dirname,'node_modules','wrangler','bin','wrangler.js'),'dev','--local','--ip','127.0.0.1','--port','0','--inspector-port','0','--persist-to',scratch,
    '--env-file',bindings,'--log-level','log'
  ],{cwd:__dirname,env:{...process.env,WRANGLER_SEND_METRICS:'false',NO_COLOR:'1'},stdio:['ignore','pipe','pipe']});
  const stopped=new Promise(resolve=>worker.once('close',resolve));
  async function dispose(){
    if(worker.exitCode===null){
      if(process.platform==='win32')await new Promise(resolve=>execFile('taskkill.exe',['/PID',String(worker.pid),'/T','/F'],()=>resolve()));
      else worker.kill('SIGTERM');
    }
    await stopped;
    await rm(scratch,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  }
  try{
    const url=await new Promise((resolve,reject)=>{
      let output='';
      const timer=setTimeout(()=>reject(Error('The local Worker did not start. '+output.slice(-1000))),12_000);
      const finish=(error,value)=>{clearTimeout(timer);if(error)reject(error);else resolve(value);};
      worker.once('error',error=>finish(error));
      worker.once('close',code=>finish(Error('The local Worker stopped '+code+'. '+output.slice(-1000))));
      const collect=chunk=>{
        output=(output+chunk).slice(-8192);
        const match=/Ready on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
        if(match)finish(null,match[1]);
      };
      worker.stdout.on('data',collect);
      worker.stderr.on('data',collect);
    });
    const runtime={dispatchFetch:(raw,args)=>fetch(url+new URL(raw).pathname,args),dispose};
    return {runtime,credentials,url};
  }catch(error){await dispose();throw error;}
}
module.exports={fixture};
