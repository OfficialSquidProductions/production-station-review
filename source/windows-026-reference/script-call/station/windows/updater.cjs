'use strict';

const {execFile}=require('node:child_process');
const {createHash,createPublicKey,verify}=require('node:crypto');
const fs=require('node:fs');
const fsp=require('node:fs/promises');
const path=require('node:path');
const {Readable,Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {promisify}=require('node:util');

const github='https://github.com';
const repository='/OfficialSquidProductions/production-station/releases/download/';
const cdnHosts=new Set(['release-assets.githubusercontent.com','objects.githubusercontent.com']);
const identity='org.squidproductions.productionstation.windows';
const redirects=new Set([301,302,303,307,308]);
const stableVersion=/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const MAX_MANIFEST=200_000;
const MAX_INSTALLER=1024**3;
const DAY=86_400_000;

function version(value){
 if(typeof value!=='string'||!stableVersion.test(value))throw Error('Invalid Windows release version.');
 return value.split('.').map(Number);
}

function isNewer(candidate,current){
 const next=version(candidate),before=version(current);
 const index=next.findIndex((part,i)=>part!==before[i]);
 return index!==-1&&next[index]>before[index];
}

function trustedMode(config){
 if(config.trustMode==='signed-metadata'&&!config.publisher)return config.trustMode;
 if(config.trustMode==='authenticode'&&typeof config.publisher==='string'&&config.publisher.trim())return config.trustMode;
 throw Error('Invalid Windows installer trust policy.');
}

function releasePaths(channel,v){
 const qa=channel==='windows-qa';
 if(!qa&&channel!=='windows-stable')throw Error('Invalid Windows update channel.');
 if(v!==undefined)version(v);
 return {
  appId:identity+(qa?'.qa':''),
  manifestUrl:github+repository+channel+'/production-station-'+channel+'-x64.json',
  installerUrl:github+repository+(qa?'windows-qa-v':'windows-v')+v+'/Production-Station'+(qa?'-QA':'')+'-Windows-'+v+'-x64-Setup.exe'
 };
}

function verifyEnvelope(envelope,config,current,now=Date.now()){
 const trustMode=trustedMode(config);
 const key=createPublicKey(config.publicKey);
 if(key.asymmetricKeyType!=='ed25519'||typeof envelope?.payload!=='string'||envelope.payload.length>MAX_MANIFEST||
    typeof envelope.signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature))
  throw Error('Invalid Windows update signature.');
 const bytes=Buffer.from(envelope.payload,'base64');
 if(!verify(null,bytes,key,Buffer.from(envelope.signature,'base64')))throw Error('Invalid Windows update signature.');
 const release=JSON.parse(bytes.toString('utf8'));
 const expected=releasePaths(config.channel,release.version);
 if(release.schema!==2||release.trustMode!==trustMode||release.appId!==expected.appId||release.appId!==config.appId||
    release.channel!==config.channel||release.platform!=='win32-x64'||release.url!==expected.installerUrl)
  throw Error('Windows release metadata is for a different installer or channel.');
 const issued=Date.parse(release.issuedAt),expires=Date.parse(release.expiresAt);
 if(!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now+300_000||expires<=now||expires<=issued||expires-issued>31*DAY)
  throw Error('Windows release metadata is expired or invalid.');
 if(typeof release.notes!=='string'||!release.notes.trim()||release.notes.length>20_000||
    !Number.isSafeInteger(release.size)||release.size<1||release.size>MAX_INSTALLER||
    typeof release.sha256!=='string'||!/^[a-f0-9]{64}$/.test(release.sha256))
  throw Error('Invalid Windows release notes or installer digest.');
 return isNewer(release.version,current)?release:null;
}

async function downloadFromGitHub(url,{accept,timeout,fetcher=fetch}){
 const initial=new URL(url);
 if(initial.origin!==github||!initial.pathname.startsWith(repository)||initial.search||initial.hash)
  throw Error('Invalid Production Station Windows download URL.');
 const signal=AbortSignal.timeout(timeout);
 let target=initial;
 for(let attempt=0;attempt<6;attempt++){
  if(target.protocol!=='https:'||target.port||target.username||target.password||target.hash||
     (target.origin===github ? target.pathname!==initial.pathname||target.search : !cdnHosts.has(target.hostname)))
   throw Error('Windows download redirected outside the approved GitHub release service.');
  // GitHub signs the CDN query string. Use it unchanged and keep it out of app status and logs.
  const response=await fetcher(target.href,{headers:{Accept:accept},redirect:'manual',cache:'no-store',signal});
  if(!redirects.has(response.status)){
   if(!response.ok||!response.body){
    await response.body?.cancel();
    throw Error('The Windows release server is unavailable.');
   }
   return response;
  }
  const location=response.headers.get('location');
  await response.body?.cancel();
  if(!location)throw Error('Invalid Windows release redirect.');
  target=new URL(location,target);
 }
 throw Error('Too many Windows release redirects.');
}

async function readManifest(url,fetcher){
 const response=await downloadFromGitHub(url,{accept:'application/octet-stream',timeout:20_000,fetcher});
 const reader=response.body.getReader(),parts=[];
 let size=0;
 try{
  while(true){
   const {done,value}=await reader.read();
   if(done)break;
   size+=value.length;
   if(size>MAX_MANIFEST)throw Error('Windows release metadata exceeds its size limit.');
   parts.push(value);
  }
 }finally{await reader.cancel();}
 return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

async function stageInstaller(release,file,fetcher){
 const response=await downloadFromGitHub(release.url,{accept:'application/octet-stream',timeout:600_000,fetcher});
 const hash=createHash('sha256');
 let size=0;
 const check=new Transform({
  transform(chunk,encoding,done){
   size+=chunk.length;
   if(size>release.size)return done(Error('Installer exceeds its signed size.'));
   hash.update(chunk);
   done(null,chunk);
  }
 });
 await pipeline(Readable.fromWeb(response.body),check,fs.createWriteStream(file,{flags:'wx',mode:0o600}));
 if(size!==release.size||hash.digest('hex')!==release.sha256)throw Error('Installer does not match its signed digest.');
}

async function verifyInstaller(file,publisher){
 const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const script='[Console]::OutputEncoding=[Text.UTF8Encoding]::new();'+
  '$ErrorActionPreference="Stop";$env:PSModulePath=Join-Path $PSHOME "Modules";'+
  '$s=Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $env:STATION_AUTHENTICODE_FILE;'+
  'if($s.Status -ne "Valid" -or -not $s.SignerCertificate){exit 1};'+
  '$s.SignerCertificate.Subject';
 const encoded=Buffer.from(script,'utf16le').toString('base64');
 try{
  const {stdout}=await promisify(execFile)(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',encoded],{
   env:{...process.env,STATION_AUTHENTICODE_FILE:file},windowsHide:true,timeout:60_000
  });
  if(stdout.trim()===publisher)return;
 }catch{}
 throw Error('Windows could not verify the installer’s Authenticode publisher.');
}

async function launchInstaller(file,owner){
 // Preserve Windows Internet-zone handling for the streamed HTTPS download.
 // Shell launch leaves SmartScreen and application-control decisions to Windows.
 await fsp.writeFile(file+':Zone.Identifier','[ZoneTransfer]\r\nZoneId=3\r\n');
 const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const command=`
  $ErrorActionPreference="Stop"
  $info=[Diagnostics.ProcessStartInfo]::new()
  $info.FileName=$env:STATION_VERIFIED_INSTALLER
  $info.Arguments="--updated --force-run"
  $info.WorkingDirectory=[IO.Path]::GetDirectoryName($info.FileName)
  $info.UseShellExecute=$true
  $info.Verb="open"
  $info.WindowStyle=[Diagnostics.ProcessWindowStyle]::Normal
  $info.ErrorDialog=$true
  if($env:STATION_INSTALL_OWNER){$info.ErrorDialogParentHandle=[IntPtr]::new([long]$env:STATION_INSTALL_OWNER)}
  try{
   $child=[Diagnostics.Process]::Start($info)
   if(!$child){exit 1}
  }catch{
   $errorCause=$_.Exception
   while($errorCause){
    if($errorCause -is [ComponentModel.Win32Exception]){
     [Console]::Out.WriteLine($errorCause.NativeErrorCode)
     break
    }
    $errorCause=$errorCause.InnerException
   }
   exit 1
  }`;
 try{
  await promisify(execFile)(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{
   env:{...process.env,STATION_VERIFIED_INSTALLER:file,STATION_INSTALL_OWNER:owner||''},
   windowsHide:true,timeout:120_000
  });
 }catch(error){
  const native=error.stdout?.trim();
  if(native==='1223')throw Error('Installation was canceled in Windows. Your current version is still installed.');
  if(['577','1260','4551'].includes(native))throw Error('Windows blocked the installer. Your current version is still installed.');
  throw Error('Windows did not confirm starting the installer. Review any Windows prompt before trying again.');
 }
}

async function recordRelease(file,release){
 const next={channel:release.channel,version:release.version,sha256:release.sha256,
  size:release.size,issuedAt:release.issuedAt};
 let previous;
 try{previous=JSON.parse(await fsp.readFile(file,'utf8'));}
 catch(error){if(error.code!=='ENOENT')throw error;}
 if(previous!==undefined){
  if(!previous||previous.channel!==next.channel||typeof previous.sha256!=='string'||
     !/^[a-f0-9]{64}$/.test(previous.sha256)||!Number.isSafeInteger(previous.size)||
     !Number.isFinite(Date.parse(previous.issuedAt)))throw Error('Invalid saved Windows update history.');
  version(previous.version);
  const same=previous.version===next.version;
  if((!same&&!isNewer(next.version,previous.version))||Date.parse(next.issuedAt)<Date.parse(previous.issuedAt)||
     (same&&(previous.sha256!==next.sha256||previous.size!==next.size)))
   throw Error('An older or different Windows release was replayed.');
  if(same&&next.issuedAt===previous.issuedAt)return;
 }
 const tmp=file+'.tmp';
 try{
  await fsp.writeFile(tmp,JSON.stringify(next),{mode:0o600});
  await fsp.rename(tmp,file);
 }finally{await fsp.rm(tmp,{force:true});}
}

class WindowsUpdates{
 constructor({app,config,notify,prepareInstall,installerWindow,fetcher,verifyAuthenticode=verifyInstaller,launch=launchInstaller}){
  Object.assign(this,{app,config,notify,prepareInstall,installerWindow,fetcher,verifyAuthenticode,launch});
  this.trustMode=trustedMode(config);
  this.state={status:'idle'};
  this.preferenceFile=path.join(app.getPath('userData'),'windows-update-preferences.json');
  this.staging=path.join(app.getPath('userData'),'windows-update-staging');
  this.releaseHistory=path.join(app.getPath('userData'),'windows-update-release-history.json');
  this.automatic=true;
  try{this.automatic=JSON.parse(fs.readFileSync(this.preferenceFile,'utf8')).automatic!==false;}catch{}
 }

 status(){return {...this.state,enabled:true,automatic:this.automatic};}

 set(status,details={}){
  this.state={status,...details};
  const result=this.status();
  this.notify(result);
  return result;
 }

 preferences(automatic){
  if(typeof automatic!=='boolean')throw Error('Invalid update preference.');
  const temporary=this.preferenceFile+'.tmp';
  try{
   fs.writeFileSync(temporary,JSON.stringify({automatic}),{mode:0o600});
   fs.renameSync(temporary,this.preferenceFile);
  }finally{fs.rmSync(temporary,{force:true});}
  this.automatic=automatic;
  return this.status();
 }

 start(){
  // The app owns this staging directory. A later launch can clean prior downloads safely.
  try{fs.rmSync(this.staging,{recursive:true,force:true});}catch{}
  const check=()=>{if(this.automatic)this.check().catch(()=>{});};
  this.first=setTimeout(check,30_000).unref();
  this.repeat=setInterval(check,DAY).unref();
 }

 async check(){
  if(['checking','downloading','installing','downloaded'].includes(this.state.status))return this.status();
  this.set('checking');
  try{
   const {manifestUrl}=releasePaths(this.config.channel);
   const envelope=await readManifest(manifestUrl,this.fetcher);
   this.release=verifyEnvelope(envelope,this.config,this.app.getVersion());
   if(!this.release)return this.set('current',{reason:'Production Station is up to date.'});
   await recordRelease(this.releaseHistory,this.release);
   const {version,notes}=this.release;
   return this.set('available',{version,notes});
  }catch{
   this.release=null;
   return this.set('error',{reason:'Could not verify the Windows update. Try again when online.'});
  }
 }

 async download(){
  if(this.state.status!=='available')throw Error('Check for an available Windows update first.');
  const release=this.release;
  this.set('downloading',{version:release.version});
  try{
   if(Date.parse(release.expiresAt)<=Date.now())throw Error('Release information expired. Check for updates again.');
   await fsp.mkdir(this.staging,{recursive:true,mode:0o700});
   this.directory=await fsp.mkdtemp(path.join(this.staging,'installer-'));
   this.file=path.join(this.directory,path.basename(new URL(release.url).pathname));
   await stageInstaller(release,this.file,this.fetcher);
   if(this.trustMode==='authenticode')await this.verifyAuthenticode(this.file,this.config.publisher);
   return this.set('downloaded',{version:release.version,notes:release.notes,
    reason:'If Windows asks for confirmation, review the Windows prompt to continue.'});
  }catch{
   if(this.directory)await fsp.rm(this.directory,{recursive:true,force:true}).catch(()=>{});
   return this.set('error',{reason:'The Windows installer could not be downloaded or verified.'});
  }
 }

 async install(){
  if(this.state.status!=='downloaded')throw Error('Download and verify the Windows installer first.');
  const {version,notes,size,sha256}=this.release;
  this.set('installing',{version});
  let finish;
  try{
   if(Date.parse(this.release.expiresAt)<=Date.now())throw Error('Release information expired. Check for updates again.');
   const hash=createHash('sha256');
   let count=0;
   for await(const chunk of fs.createReadStream(this.file)){
    count+=chunk.length;
    if(count>size)throw Error('The staged installer changed. Download the update again.');
    hash.update(chunk);
   }
   if(count!==size||hash.digest('hex')!==sha256)throw Error('The staged installer changed. Download the update again.');
   if(this.trustMode==='authenticode')await this.verifyAuthenticode(this.file,this.config.publisher);
  }catch(error){
   return this.set('error',{reason:error.message});
  }
  try{
   finish=await this.prepareInstall();
   await this.launch(this.file,this.installerWindow?.());
   finish(true);
   return this.status();
  }catch(error){
   finish?.(false);
   return this.set('downloaded',{version,notes,reason:error.message});
  }
 }

 close(){clearTimeout(this.first);clearInterval(this.repeat);}
}

module.exports={WindowsUpdates,releasePaths,verifyEnvelope,downloadFromGitHub,stageInstaller,verifyInstaller,trustedMode};
