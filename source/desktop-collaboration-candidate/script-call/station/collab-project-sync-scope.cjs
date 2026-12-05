'use strict';

const {createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync,
  randomBytes, sign, verify} = require('node:crypto');

const HASH = /^[a-f0-9]{64}$/;
const TOKEN = /^[A-Za-z0-9_-]+$/;
const CONTEXT = 'production-station-shared-project-v1';
const MAX_AGE_MS = 30_000;

function bytes(value, size) {
  if (typeof value !== 'string' || value.length !== Math.ceil(size*4/3) || !TOKEN.test(value)) {
    throw new Error('The shared project identity could not be verified.');
  }
  const result = Buffer.from(value,'base64url');
  if (result.length !== size || result.toString('base64url') !== value) {
    throw new Error('The shared project identity could not be verified.');
  }
  return result;
}

function newHostIdentity() {
  const {privateKey} = generateKeyPairSync('ed25519');
  return {key:privateKey.export({format:'der',type:'pkcs8'}).toString('base64url'),salt:randomBytes(32).toString('base64url')};
}

function makeChallenge(now = Date.now()) {
  return {nonce:randomBytes(32).toString('base64url'),issuedAt:now};
}

function proofBody({channel, challenge, project}, now) {
  if (typeof channel !== 'string' || !HASH.test(channel) || typeof project !== 'string' || !HASH.test(project) ||
      !Number.isSafeInteger(challenge?.issuedAt) || Math.abs(now-challenge.issuedAt) > MAX_AGE_MS) {
    throw new Error('The shared project identity check expired or changed.');
  }
  bytes(challenge.nonce,32);
  return Buffer.from(JSON.stringify([CONTEXT,channel,challenge.issuedAt,challenge.nonce,project]));
}

function proveScope(identity, {projectId, scenarioId, channel, challenge}, now = Date.now()) {
  if (typeof projectId !== 'string' || !projectId.length || projectId.length > 160 ||
      typeof scenarioId !== 'string' || scenarioId.length > 160) {
    throw new Error('The active shared project is unavailable.');
  }
  const signer = createPrivateKey({key:bytes(identity?.key,48),format:'der',type:'pkcs8'});
  if (signer.asymmetricKeyType !== 'ed25519') throw new Error('The protected shared project identity is invalid.');
  const project = createHmac('sha256',bytes(identity.salt,32)).update(JSON.stringify([CONTEXT,projectId,scenarioId])).digest('hex');
  const key = createPublicKey(signer).export({format:'der',type:'spki'}).toString('base64url');
  const signature = sign(null,proofBody({channel,challenge,project},now),signer).toString('base64url');
  return {key,project,signature};
}

// Invoke for one outstanding challenge on the stream whose existing pairing
// check the guest confirmed. Never load a local revision before this succeeds.
function verifyScope(proof, {channel, challenge}, now = Date.now()) {
  const key = bytes(proof?.key,44);
  const verifier = createPublicKey({key,format:'der',type:'spki'});
  if (verifier.asymmetricKeyType !== 'ed25519' ||
      !verify(null,proofBody({channel,challenge,project:proof.project},now),verifier,bytes(proof.signature,64))) {
    throw new Error('The shared project identity could not be verified.');
  }
  return {host:createHash('sha256').update(key).digest('hex'),project:proof.project};
}

module.exports = {newHostIdentity, makeChallenge, proveScope, verifyScope};
