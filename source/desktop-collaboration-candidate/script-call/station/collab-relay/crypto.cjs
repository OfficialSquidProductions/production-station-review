'use strict';

// An invitation is one high-entropy, single-use secret for one peer. The relay
// gets only a domain-separated lookup hash, never the invitation itself.
const {
  createHash, randomBytes, hkdfSync, createCipheriv, createDecipheriv,
  createPublicKey, diffieHellman, generateKeyPairSync,
} = require('node:crypto');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const MAX_PLAINTEXT_BYTES = 256 * 1024;
const MAX_ENVELOPE_CHARS = Math.ceil(MAX_PLAINTEXT_BYTES * 4 / 3) + 128;

function validateSecret(secret) {
  if (typeof secret !== 'string' || !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(secret) ||
      !['0','4','8','C','G','M','R','W'].includes(secret[25])) {
    throw new Error('Enter the full Production Station join code.');
  }
  return secret;
}

function randomCode() {
  const bytes = randomBytes(16);
  let bits = 0, value = 0, result = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += ALPHABET[(value >>> bits) & 31];
    }
  }
  if (bits) result += ALPHABET[(value << (5 - bits)) & 31];
  return validateSecret(result);
}

function normalizeCode(raw) {
  if (typeof raw !== 'string' || raw.length > 80) throw new Error('Enter the full Production Station join code.');
  return validateSecret(raw.toUpperCase().replace(/[\s-]/g,'').replace(/O/g,'0').replace(/[IL]/g,'1'));
}

function presentCode(secret) { return validateSecret(secret).match(/.{1,5}/g).join('-'); }

function lookup(secret) {
  return createHash('sha256').update('Production Station invite lookup v1\0').update(validateSecret(secret)).digest('hex');
}

function context(secret, room, peer, direction) {
  if (direction !== 'host' && direction !== 'guest') throw new Error('Invalid direction.');
  const binding = Buffer.from(JSON.stringify(['production-station-pairing-v2', room, peer, direction]));
  return {
    key: Buffer.from(hkdfSync('sha256', Buffer.from(validateSecret(secret)), Buffer.from('Production Station pairing v2'), binding, 32)),
    binding,
  };
}

function ephemeralKey() {
  const {publicKey,privateKey} = generateKeyPairSync('x25519');
  return {publicKey:publicKey.export({type:'spki',format:'der'}).toString('base64url'),privateKey};
}

function sessionKeys(secret, room, peer, local, remoteKey, host) {
  if (typeof remoteKey !== 'string' || !/^[A-Za-z0-9_-]{59}$/.test(remoteKey)) throw new Error('Invalid collaboration public key.');
  const encoded = Buffer.from(remoteKey,'base64url');
  if (encoded.toString('base64url') !== remoteKey) throw new Error('Invalid collaboration public key.');
  const publicKey = createPublicKey({key:encoded,type:'spki',format:'der'});
  if (publicKey.asymmetricKeyType !== 'x25519') throw new Error('Invalid collaboration public key.');
  const salt = createHash('sha256').update('Production Station session v2\0').update(validateSecret(secret)).digest();
  const shared = diffieHellman({privateKey:local.privateKey,publicKey});
  const [hostKey,guestKey] = host ? [local.publicKey,remoteKey] : [remoteKey,local.publicKey];
  const directionKey = direction => {
    const binding = Buffer.from(JSON.stringify(['production-station-session-v2',room,peer,hostKey,guestKey,direction]));
    return {key:Buffer.from(hkdfSync('sha256',shared,salt,binding,32)),binding};
  };
  try {
    return {
      encode:directionKey(host?'host':'guest'),decode:directionKey(host?'guest':'host'),
      sent:0,seen:0,
    };
  } finally {
    shared.fill(0);
    salt.fill(0);
  }
}

function seal(scoped, message, seq) {
  if (!Number.isSafeInteger(seq) || seq < 1) throw new Error('Invalid message sequence.');
  const body = Buffer.from(JSON.stringify({ seq, message }));
  if (body.length > MAX_PLAINTEXT_BYTES) throw new Error('The collaboration message is too large.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',scoped.key,iv,{ authTagLength:16 });
  cipher.setAAD(scoped.binding);
  const encrypted = Buffer.concat([cipher.update(body),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64url');
}

function open(scoped, envelope) {
  if (typeof envelope !== 'string' || envelope.length > MAX_ENVELOPE_CHARS ||
      !/^[A-Za-z0-9_-]+$/.test(envelope)) throw new Error('Invalid collaboration envelope.');
  const bytes = Buffer.from(envelope,'base64url');
  if (bytes.length < 29 || bytes.length > 28 + MAX_PLAINTEXT_BYTES) throw new Error('Invalid collaboration envelope.');
  const decipher = createDecipheriv('aes-256-gcm',scoped.key,bytes.subarray(0,12),{authTagLength:16});
  decipher.setAAD(scoped.binding);
  decipher.setAuthTag(bytes.subarray(12,28));
  const clear = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8'));
  if (!clear || !Number.isSafeInteger(clear.seq) || clear.seq < 1 || !Object.hasOwn(clear,'message')) {
    throw new Error('Invalid collaboration message.');
  }
  return clear;
}

module.exports = { MAX_PLAINTEXT_BYTES, MAX_ENVELOPE_CHARS, randomCode, normalizeCode,
  presentCode, lookup, context, ephemeralKey, sessionKeys, seal, open };
