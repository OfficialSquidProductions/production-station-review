'use strict';

const {createHash,createHmac,createPublicKey,diffieHellman,hkdfSync,randomBytes}=require('node:crypto');
const {ephemeralKey}=require('../collab-relay/crypto.cjs');
const ALPHABET='0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const randomCode=()=>[...randomBytes(8)].map(byte=>ALPHABET[byte&31]).join('');
const token=()=>randomBytes(32).toString('hex');
const id=()=>randomBytes(16).toString('hex');
function normalizeCode(raw){
  if(typeof raw!=='string'||raw.length>40)throw Error('Enter one eight-character join code.');
  const code=raw.toUpperCase().replace(/[\s-]/g,'').replace(/O/g,'0').replace(/[IL]/g,'1');
  if(!/^[0-9A-HJKMNP-TV-Z]{8}$/.test(code))throw Error('Enter one eight-character join code.');
  return code;
}
function lookup(raw){
  return createHash('sha256').update('station-invite-v1\0'+normalizeCode(raw)).digest('hex');
}
function commitment(key,inviteId){
  return createHash('sha256').update(JSON.stringify(['station-host-key-v1',inviteId,key])).digest('hex');
}
function pair({local,remote,roomId,peerId,inviteId,host,expected}){
  if(typeof remote!=='string'||!/^[A-Za-z0-9_-]{59}$/.test(remote))throw Error('Could not verify the other device.');
  const bytes=Buffer.from(remote,'base64url');
  if(bytes.toString('base64url')!==remote)throw Error('Could not verify the other device.');
  const key=createPublicKey({key:bytes,type:'spki',format:'der'});
  if(key.asymmetricKeyType!=='x25519')throw Error('Could not verify the other device.');
  const [hostKey,guestKey]=host?[local.publicKey,remote]:[remote,local.publicKey];
  const committed=commitment(hostKey,inviteId);
  if(committed!==expected)throw Error('Could not verify the host commitment.');
  const transcript=JSON.stringify(['station-peer-v1',roomId,peerId,inviteId,committed,hostKey,guestKey]);
  const shared=diffieHellman({privateKey:local.privateKey,publicKey:key});
  const master=Buffer.from(hkdfSync('sha256',shared,Buffer.from(committed,'hex'),Buffer.from(transcript),32));
  shared.fill(0);
  const derive=label=>{
    const binding=Buffer.from(JSON.stringify([transcript,label]));
    return {binding,key:Buffer.from(hkdfSync('sha256',master,Buffer.alloc(0),binding,32))};
  };
  const direction=host?'host':'guest', other=host?'guest':'host';
  const comparison=createHmac('sha256',master).update('station-compare-v1').digest().readBigUInt64BE();
  const sas=String(comparison%100_000_000n).padStart(8,'0');
  const syncBinding=createHmac('sha256',master).update('station-project-sync-binding-v1').digest('hex');
  const result={sas,syncBinding,signal:{encode:derive('signal-'+direction),decode:derive('signal-'+other)},
    data:{encode:derive('data-'+direction),decode:derive('data-'+other)}};
  master.fill(0);
  return result;
}
function wipe(pairing){
  if(!pairing)return;
  for(const keys of [pairing.signal,pairing.data]){
    keys.encode.key.fill(0);
    keys.decode.key.fill(0);
  }
}
module.exports={randomCode,normalizeCode,lookup,commitment,ephemeralKey,pair,wipe,token,id};
