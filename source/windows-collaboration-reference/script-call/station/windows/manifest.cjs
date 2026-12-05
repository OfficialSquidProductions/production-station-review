'use strict';

const {execFileSync}=require('node:child_process');
const {createHash,createPrivateKey,sign}=require('node:crypto');
const fs=require('node:fs');
const fsp=require('node:fs/promises');
const path=require('node:path');
const {releasePaths,verifyInstaller,verifyEnvelope,trustedMode}=require('./updater.cjs');

async function createEnvelope(config,version,installer,notes,signPayload){
 const trustMode=trustedMode(config);
 const paths=releasePaths(config.channel,version);
 const filename=path.basename(new URL(paths.installerUrl).pathname);
 if(path.basename(installer)!==filename)throw Error('The installer filename does not match the selected release.');
 if(trustMode==='authenticode'){
  if(process.platform!=='win32')throw Error('Verify the configured Authenticode publisher on Windows.');
  await verifyInstaller(path.resolve(installer),config.publisher);
 }
 const digest=createHash('sha256');
 let size=0;
 for await(const chunk of fs.createReadStream(installer)){
  size+=chunk.length;digest.update(chunk);
 }
 const sha256=digest.digest('hex');
 const issued=Date.now();
 const payload=Buffer.from(JSON.stringify({
  schema:2,trustMode,appId:paths.appId,channel:config.channel,platform:'win32-x64',version,url:paths.installerUrl,
  size,sha256,issuedAt:new Date(issued).toISOString(),expiresAt:new Date(issued+30*24*60*60*1000).toISOString(),notes
 }));
 const envelope={payload:payload.toString('base64'),signature:await signPayload(payload)};
 verifyEnvelope(envelope,config,version);
 return {envelope,sha256,filename,manifestName:path.basename(new URL(paths.manifestUrl).pathname)};
}

async function main(){
 const [channel,version,installer,notesFile,outputDirectory]=process.argv.slice(2);
 if(!channel||!version||!installer||!notesFile||!outputDirectory)
  throw Error('Provide channel, version, installer, notes file, and output directory.');
 const trustMode=process.env.STATION_WIN_TRUST_MODE||'signed-metadata';
 const production=channel==='windows-stable'&&trustMode==='signed-metadata';
 const publicKey=production
  ?await fsp.readFile(path.join(__dirname,'release-public-key.pem'),'utf8')
  :process.env.STATION_WIN_UPDATE_PUBLIC_KEY;
 const config={trustMode,publicKey,appId:releasePaths(channel,version).appId,channel,
  publisher:process.env.STATION_WIN_PUBLISHER};
 let signPayload;
 if(production){
  const helper=process.env.STATION_WIN_KEYCHAIN_HELPER;
  if(process.platform!=='darwin'||!helper||!path.isAbsolute(helper))throw Error('Provide the macOS Windows release Keychain helper path.');
  signPayload=payload=>execFileSync(helper,['sign'],{input:payload,encoding:'utf8',stdio:['pipe','pipe','inherit']}).trim();
 }else{
  const keyFile=process.env.STATION_WIN_UPDATE_KEY_FILE;
  if(!keyFile)throw Error('Provide the dedicated Windows signing key from protected local storage.');
  const key=createPrivateKey(await fsp.readFile(keyFile));
  if(key.asymmetricKeyType!=='ed25519')throw Error('Use an Ed25519 signing key.');
  signPayload=payload=>sign(null,payload,key).toString('base64');
 }
 const notes=(await fsp.readFile(notesFile,'utf8')).trim();
 const {envelope,sha256,filename,manifestName}=await createEnvelope(config,version,installer,notes,signPayload);
 await fsp.mkdir(outputDirectory,{recursive:true});
 await fsp.writeFile(path.join(outputDirectory,manifestName),JSON.stringify(envelope)+'\n',{flag:'wx'});
 await fsp.writeFile(path.join(outputDirectory,filename+'.sha256'),sha256+'  '+filename+'\n',{flag:'wx'});
}

if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={createEnvelope};
