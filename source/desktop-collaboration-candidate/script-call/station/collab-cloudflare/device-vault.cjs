'use strict';

const {constants, promises:fs}=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const proof=require('./device-proof.cjs');
const {pairBetaDevice,pairInstallDevice,betaDeviceAuthorization}=require('./beta-device.cjs');

const marker=Buffer.from('Station device vault 1\n');
const maxSize=8192;
const unavailable=()=>Error('Protected online access storage is unavailable. Your local projects can still be used.');
const unreadable=()=>Error('The protected online device record could not be opened.');

function createDeviceVault({profile,safeStorage,platform=process.platform,endpoint,loopback=false,autoEnroll=false,request=fetch}){
  if(!path.isAbsolute(profile))throw Error('Use an application profile for the online device record.');
  const file=path.join(profile,'station-online-device.vault');
  const origin=new URL(endpoint).origin;
  let queue=Promise.resolve();

  function serial(work){
    const next=queue.then(work);
    queue=next.catch(()=>{});
    return next;
  }
  async function ensureStorage(){
    let available=false;
    if(['darwin','win32'].includes(platform)){
      try{available=await safeStorage.isAsyncEncryptionAvailable();}catch{}
    }
    if(available!==true)throw unavailable();
  }
  async function write(value){
    await ensureStorage();
    const plain=JSON.stringify(value);
    let cipher;
    try{cipher=await safeStorage.encryptStringAsync(plain);}catch{throw unavailable();}
    if(!Buffer.isBuffer(cipher)||cipher.length<16||cipher.length+marker.length>maxSize||
      cipher.includes(Buffer.from(plain))||cipher.includes(Buffer.from(value.privateKey)))throw unavailable();

    const staged=file+'.'+randomUUID()+'.tmp';
    let opened;
    try{
      opened=await fs.open(staged,'wx',0o600);
      await opened.writeFile(Buffer.concat([marker,cipher]));
      await opened.sync();
      await opened.close();
      opened=undefined;
      await fs.rename(staged,file);
    }catch{throw unavailable();}
    finally{
      if(opened)await opened.close().catch(()=>{});
      await fs.unlink(staged).catch(()=>{});
    }
  }
  async function decode(encrypted){
    if(!encrypted.subarray(0,marker.length).equals(marker)||encrypted.length<=marker.length)throw unreadable();
    let value,decrypted;
    try{
      decrypted=await safeStorage.decryptStringAsync(encrypted.subarray(marker.length));
      value=JSON.parse(decrypted.result);
      if(!value||Object.keys(value).length!==4||value.origin!==origin||
        (value.receipt!==null&&(typeof value.receipt!=='string'||value.receipt.length>3000)))throw unreadable();
      const key=await proof.privateKey(value.privateKey);
      const signed=await proof.proof(key,origin,'verify-vault','','');
      await proof.checkProof(await proof.publicKey(value.publicKey),signed,origin,'verify-vault','','',Date.now());
      if(value.receipt){
        const receipt=proof.claims(value.receipt).data;
        if(receipt.type!=='device'||receipt.audience!==origin||receipt.key!==value.publicKey)throw unreadable();
      }
    }catch{throw unreadable();}
    if(decrypted.shouldReEncrypt===true)await write(value);
    return value;
  }
  async function read(){
    let metadata;
    try{metadata=await fs.lstat(file);}catch(error){
      if(error.code==='ENOENT')return undefined;
      throw unreadable();
    }
    if(!metadata.isFile()||metadata.size>maxSize)throw unreadable();
    await ensureStorage();
    let encrypted,opened;
    try{
      opened=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
      const stat=await opened.stat();
      if(!stat.isFile()||stat.size>maxSize)throw unreadable();
      const buffer=Buffer.alloc(maxSize+1);
      const {bytesRead}=await opened.read(buffer,0,buffer.length,0);
      if(bytesRead!==stat.size)throw unreadable();
      encrypted=buffer.subarray(0,bytesRead);
    }catch{throw unreadable();}
    finally{if(opened)await opened.close().catch(()=>{});}
    return decode(encrypted);
  }
  async function getOrCreate(){
    const saved=await read();
    if(saved)return saved;
    await ensureStorage();
    const value={...await proof.makeKeys(),origin,receipt:null};
    await write(value);
    return value;
  }

  return {
    prepare:()=>serial(async()=>{
      const value=await getOrCreate();
      return {publicKey:value.publicKey,paired:value.receipt!==null};
    }),
    complete:eligibility=>serial(async()=>{
      const value=await read();
      if(!value)throw Error('Create the device request first.');
      let claim;
      try{claim=proof.claims(eligibility).data;}catch{throw Error('This device approval is invalid.');}
      if(claim.type!=='enroll'||claim.audience!==origin||claim.key!==value.publicKey)
        throw Error('This approval belongs to a different device or online service.');
      if(value.receipt)throw Error('This device is already set up.');
      value.receipt=await pairBetaDevice({endpoint,loopback,privateKey:value.privateKey,eligibility,request});
      await write(value);
      return {paired:true};
    }),
    authorize:async options=>{
      if(new URL(options.endpoint).origin!==origin)throw Error('The enrollment belongs to a different service.');
      const value=await serial(async()=>{
        options.signal?.throwIfAborted();
        if(!autoEnroll)return read();
        const current=await getOrCreate();
        if(!current.receipt||proof.claims(current.receipt).data.until<=Date.now()){
          current.receipt=await pairInstallDevice({endpoint,loopback,...current,request,signal:options.signal});
          await write(current);
        }
        return current;
      });
      if(!value?.receipt)throw Error('Set up online access for this device first.');
      return betaDeviceAuthorization({endpoint,loopback,privateKey:value.privateKey,receipt:value.receipt,request})(options);
    }
  };
}

module.exports={createDeviceVault};
