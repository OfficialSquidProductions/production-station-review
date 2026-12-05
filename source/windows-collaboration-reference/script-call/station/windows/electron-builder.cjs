'use strict';

const {createPublicKey}=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');
const base=require('../electron-builder.json');

const kind=process.env.STATION_WIN_BUILD_KIND||'candidate';
if(!['candidate','qa','signed-qa','release','metadata-qa','metadata-release','cloudflare-qa'].includes(kind))throw Error('Unknown Windows build kind.');
const collaboration=kind==='cloudflare-qa';
const qa=collaboration||['qa','signed-qa','metadata-qa'].includes(kind);
const signed=kind==='release'||kind==='signed-qa';
const metadata=kind.startsWith('metadata-');
const version=process.env.STATION_WIN_VERSION||'0.2.5';
if(!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))throw Error('Use a stable Windows package version.');
const appId='org.squidproductions.productionstation.windows'+(collaboration?'.cloudflare.qa':qa?'.qa':'');
const productName='Production Station'+(collaboration?' Cloudflare QA':qa?' QA':'');
const output=process.env.STATION_WIN_OUTPUT||'../build/windows-'+kind;
const icon=path.join(__dirname,'station.ico');

const update=(signed||metadata)?{
 publicKey:kind==='metadata-release'?fs.readFileSync(path.join(__dirname,'release-public-key.pem'),'utf8'):process.env.STATION_WIN_UPDATE_PUBLIC_KEY,
 trustMode:signed?'authenticode':'signed-metadata',
 ...(signed?{publisher:process.env.STATION_WIN_PUBLISHER}:{}),
 appId,
 channel:qa?'windows-qa':'windows-stable'
}:null;
if(signed){
 if(process.platform!=='win32')throw Error('Build Authenticode-signed installers on Windows.');
 if(!update.publisher?.trim())
  throw Error('Provide the Windows Authenticode subject and the dedicated Ed25519 public key.');
}
if(update&&(!update.publicKey||createPublicKey(update.publicKey).asymmetricKeyType!=='ed25519'))
 throw Error('Provide the dedicated Windows Ed25519 public key.');

const {mac,...common}=base;
module.exports={
 ...common,
 appId,
 productName,
 executableName:productName,
 directories:{output},
 extraMetadata:{
  ...base.extraMetadata,
  description:'Production Station by Squid Productions',
  version,
  stationQA:qa,
  stationCollaborationCloudflareQA:collaboration,
  stationWindowsUpdate:update
 },
 files:[...base.files,'station/windows/updater.cjs','station/windows/pdf-pages.cjs',
  ...(collaboration?['station/collab-project.cjs','station/collab-session.cjs','station/collab-state.cjs','station/collab-history.cjs',
    'station/collab-relay/crypto.cjs','station/collab-cloudflare/client.cjs','station/collab-cloudflare/identity.cjs',
    'station/collab-cloudflare/stream.cjs','station/collab-cloudflare/websocket.cjs',
    'station/collab-cloudflare/relay-limits.cjs','station/collab-cloudflare/rtc.*']:[])
 ],
 extraResources:[
  {from:'../desk',to:'desk',filter:['**/*','!**/__pycache__/**','!tools/**']},
  {from:'../build/windows-runtime/python',to:'desk/python',filter:['**/*']}
 ],
 forceCodeSigning:signed,
 win:{
  target:[{target:'nsis',arch:['x64']}],
  icon,
  ...(signed?{}:{signExecutable:false}),
  verifyUpdateCodeSignature:true
 },
 nsis:{
  oneClick:false,
  perMachine:false,
  allowElevation:false,
  allowToChangeInstallationDirectory:true,
  deleteAppDataOnUninstall:false,
  installerIcon:icon,
  uninstallerIcon:icon,
  shortcutName:productName,
  differentialPackage:false,
  artifactName:collaboration?'Production-Station-Cloudflare-QA-Windows-${version}-x64-Setup.${ext}':
   (qa?'Production-Station-QA':'Production-Station')+'-Windows-${version}-x64-Setup.${ext}'
 }
};
