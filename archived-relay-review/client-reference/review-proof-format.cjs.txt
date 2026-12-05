'use strict';

const bytes=new TextEncoder(), decoder=new TextDecoder('utf-8',{fatal:true});
const b64=/^[A-Za-z0-9_-]+$/;
const ec={name:'ECDSA',namedCurve:'P-256'};
const ecdsa={name:'ECDSA',hash:'SHA-256'};
const PROOF_MS=30_000;
const GRANT_MS=10*60_000;
const ELIGIBILITY_MS=24*60*60_000;
const DAY=86_400_000;

function encode(data) {
  return btoa(String.fromCharCode(...new Uint8Array(data))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
function decode(value) {
  if(typeof value!=='string'||value.length>3000||!b64.test(value)) throw Error('Invalid encoding.');
  const output=Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
  if(encode(output)!==value)throw Error('Invalid encoding.');
  return output;
}
function random(size=16) {
  return encode(crypto.getRandomValues(new Uint8Array(size)));
}
async function digest(value) {
  const hash=await crypto.subtle.digest('SHA-256',bytes.encode(value));
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
}
async function publicKey(raw) {
  const data=decode(raw);
  if(data.length!==65||data[0]!==4)throw Error('Invalid public key.');
  return crypto.subtle.importKey('raw',data,ec,false,['verify']);
}
async function privateKey(pkcs8) {
  return crypto.subtle.importKey('pkcs8',decode(pkcs8),ec,false,['sign']);
}
async function makeKeys() {
  const keys=await crypto.subtle.generateKey(ec,true,['sign','verify']);
  return {
    publicKey:encode(await crypto.subtle.exportKey('raw',keys.publicKey)),
    privateKey:encode(await crypto.subtle.exportKey('pkcs8',keys.privateKey))
  };
}
function claims(value) {
  if(typeof value!=='string'||value.length>3000)throw Error('Invalid credential.');
  const parts=value.split('.');
  if(parts.length!==2)throw Error('Invalid credential.');
  const [payload,signature]=parts;
  return {payload,signature:decode(signature),data:JSON.parse(decoder.decode(decode(payload)))};
}
async function certify(key,data) {
  const payload=encode(bytes.encode(JSON.stringify(data)));
  const signature=await crypto.subtle.sign(ecdsa,key,bytes.encode('station-owner-beta-v1.'+payload));
  return payload+'.'+encode(signature);
}
async function checkCertificate(key,certificate) {
  const {payload,signature,data}=claims(certificate);
  if(signature.length!==64||!await crypto.subtle.verify(ecdsa,key,signature,bytes.encode('station-owner-beta-v1.'+payload)))
    throw Error('Invalid credential.');
  return data;
}
async function proofValue(audience,operation,binding,body,time,nonce) {
  return bytes.encode(JSON.stringify(['station-device-proof-v1',audience,operation,await digest(binding),await digest(body),time,nonce]));
}
async function proof(key,audience,operation,binding,body,now=Date.now()) {
  const nonce=random(), signature=await crypto.subtle.sign(ecdsa,key,await proofValue(audience,operation,binding,body,now,nonce));
  return now+'.'+nonce+'.'+encode(signature);
}
async function checkProof(key,value,audience,operation,binding,body,now) {
  if(typeof value!=='string'||value.length>145)throw Error('Invalid device proof.');
  const [time,nonce,signature,...extra]=value.split('.');
  const at=Number(time);
  if(extra.length||!Number.isSafeInteger(at)||String(at)!==time||Math.abs(at-now)>PROOF_MS||
      decode(nonce).length!==16||decode(signature).length!==64||
      !await crypto.subtle.verify(ecdsa,key,decode(signature),await proofValue(audience,operation,binding,body,at,nonce)))
    throw Error('Invalid device proof.');
  return {nonce,until:at+PROOF_MS+1};
}

module.exports={encode,decode,random,digest,publicKey,privateKey,makeKeys,claims,certify,checkCertificate,proof,checkProof,
  PROOF_MS,GRANT_MS,ELIGIBILITY_MS,DAY};
