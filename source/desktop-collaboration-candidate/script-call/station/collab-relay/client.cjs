'use strict';

const { randomCode, normalizeCode, presentCode, lookup, context, ephemeralKey, sessionKeys, seal, open } = require('./crypto.cjs');

const SAFE_ID = /^[a-f0-9]{32}$/;
const SAFE_TOKEN = /^[a-f0-9]{64}$/;
const MAX_RESPONSE = 1_100_000;
const RPC_TIMEOUT_MS = 6000;

class RelayError extends Error {
  constructor(message,status) { super(message); this.name = 'RelayError'; this.status = status; }
}

function normalizeRelay(raw, allowInsecureLoopback) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('Production Station collaboration is not configured.'); }
  const localQA = allowInsecureLoopback === true && ['127.0.0.1','[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && localQA)) || url.username || url.password ||
      url.search || url.hash) throw new Error('Production Station collaboration requires an HTTPS relay.');
  return url.href.replace(/\/+$/,'');
}

async function readJSON(response) {
  if (!response.body || Number(response.headers.get('content-length')) > MAX_RESPONSE) {
    if (response.body) await response.body.cancel();
    throw new Error('Invalid collaboration relay response.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE) throw new Error('Collaboration relay response is too large.');
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid collaboration relay response.');
  return value;
}

function makeRelay({relayUrl,allowInsecureLoopback}) {
  const base = normalizeRelay(relayUrl,allowInsecureLoopback);
  return async (route,body,credential,signal) => {
    const headers = {'content-type':'application/json'};
    if (credential) headers.authorization = 'Bearer '+credential;
    const timeout = AbortSignal.timeout(RPC_TIMEOUT_MS);
    let response, value;
    try {
      response = await fetch(base+'/v1/'+route, {
        method:'POST',headers,redirect:'error',credentials:'omit',cache:'no-store',
        body:JSON.stringify(body),signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
      });
      value = await readJSON(response);
    } catch {
      throw new RelayError('Could not reach the Production Station collaboration relay.');
    }
    const ERRORS = {
      404:route==='join'?'This invitation is expired, used or invalid.':'This session or guest is no longer available.',
      409:'This invitation already exists.',
      425:'The host is temporarily offline. Keep your draft and try again after reconnecting.',
      429:'The relay or session is busy. Try again shortly.',
      503:'The collaboration relay is full. Try again shortly.',
    };
    if (!response.ok) throw new RelayError(ERRORS[response.status]||'The collaboration relay rejected the request.',response.status);
    return value;
  };
}

function identifier(value, pattern) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error('Invalid collaboration relay response.');
  return value;
}
function expiry(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid collaboration relay response.');
  return value;
}
function wipe(pair) { pair.encode.key.fill(0); pair.decode.key.fill(0); }
function pairingFrame(secret,roomId,peerId,direction,message) {
  const scoped = context(secret,roomId,peerId,direction);
  try { return seal(scoped,message,1); }
  finally { scoped.key.fill(0); }
}
function readPairing(secret,roomId,peerId,direction,envelope) {
  const scoped = context(secret,roomId,peerId,direction);
  try {
    const {seq,message} = open(scoped,envelope);
    if (seq !== 1 || message?.type !== (direction==='host'?'welcome':'hello')) throw new Error('Invalid collaboration pairing.');
    return message;
  } finally { scoped.key.fill(0); }
}

function lifecycle() {
  let active = true, inFlight;
  let commands = Promise.resolve();
  const abort = new AbortController();
  return {
    get active() { return active; },
    signal:abort.signal,
    assert() { if (!active) throw new Error('This collaboration session is closed.'); },
    close() {
      if (!active) return false;
      active = false;
      abort.abort();
      return true;
    },
    serialize(action) {
      const result = commands.then(()=>{this.assert();return action();});
      commands = result.catch(()=>{});
      return result;
    },
    polling(action) {
      if (inFlight) return inFlight;
      inFlight = this.serialize(action).finally(()=>{inFlight = null;});
      return inFlight;
    },
  };
}

function messages(value,lastCursor) {
  if (!Array.isArray(value.entries) || value.entries.length > 64) throw new Error('Invalid collaboration mailbox.');
  let cursor = lastCursor;
  return value.entries.map(entry => {
    if (!entry || !Number.isSafeInteger(entry.cursor) || entry.cursor <= cursor) throw new Error('Invalid collaboration mailbox cursor.');
    cursor = entry.cursor;
    return entry;
  });
}

async function startHost(options = {}) {
  const rpc = makeRelay(options);
  const start = await rpc('start',{});
  const roomId = identifier(start.roomId,SAFE_ID), expiresAt = expiry(start.expiresAt);
  let credential = identifier(start.hostToken,SAFE_TOKEN), cursor = 0, peerIds = [];
  const state = lifecycle(), invitations = new Map(), peers = new Map();
  const call = (route,body) => rpc(route,{roomId,...body},credential,state.signal);
  const purge = () => {
    const at = Date.now();
    for (const [key,invite] of invitations) if (at >= invite.expiresAt + 120_000) invitations.delete(key);
  };
  return {
    expiresAt,
    get active() {return state.active;},
    get peerIds() {return [...peerIds];},
    invite() {
      return state.serialize(async()=>{
        purge();
        if (invitations.size >= 64) throw new Error('Too many invitations. Wait for an earlier invitation to expire.');
        const secret = randomCode(), inviteId = lookup(secret);
        const result = await call('invite',{inviteId});
        state.assert();
        const expiresAt = expiry(result.expiresAt);
        invitations.set(inviteId,{secret,expiresAt});
        return {code:presentCode(secret),expiresAt,inviteId};
      });
    },
    poll() {
      return state.polling(async()=>{
        const result = await call('host-poll',{ack:cursor});
        const entries = messages(result,cursor);
        state.assert();
        purge();
        if (!Array.isArray(result.peerIds) || result.peerIds.length > 5 ||
            result.peerIds.some(id=>typeof id !== 'string' || !SAFE_ID.test(id))) throw new Error('Invalid collaboration peer list.');
        peerIds = result.peerIds;
        const activePeers = new Set(peerIds);
        for (const [id,peer] of peers) if (!activePeers.has(id)) { wipe(peer.pair); peers.delete(id); }
        const received = [];
        for (const entry of entries) {
          cursor = entry.cursor;
          if (!activePeers.has(entry.peerId) || typeof entry.inviteId !== 'string' || !SAFE_TOKEN.test(entry.inviteId)) continue;
          const peer = peers.get(entry.peerId);
          if (!peer) {
            const invite = invitations.get(entry.inviteId);
            if (!invite || peers.size >= 5) continue;
            try {
              const {publicKey} = readPairing(invite.secret,roomId,entry.peerId,'guest',entry.envelope);
              const ephemeral = ephemeralKey();
              const welcome = pairingFrame(invite.secret,roomId,entry.peerId,'host',{
                type:'welcome',publicKey:ephemeral.publicKey,guestKey:publicKey,
              });
              const pair = sessionKeys(invite.secret,roomId,entry.peerId,ephemeral,publicKey,true);
              peers.set(entry.peerId,{inviteId:entry.inviteId,pair,welcome});
              invitations.delete(entry.inviteId);
            } catch {}
            continue;
          }
          if (entry.inviteId !== peer.inviteId) continue;
          try {
            const clear = open(peer.pair.decode,entry.envelope);
            if (clear.seq <= peer.pair.seen) continue;
            peer.pair.seen = clear.seq;
            peer.welcome = undefined;
            received.push({peerId:entry.peerId,inviteId:entry.inviteId,message:clear.message});
          } catch {}
        }
        for (const [peerId,peer] of peers) {
          if (!peer.welcome) continue;
          try {
            await call('host-send',{peerId,envelope:peer.welcome});
            peer.welcome = undefined;
          } catch (error) {
            if (error.status===404) { wipe(peer.pair); peers.delete(peerId); }
          }
          state.assert();
        }
        return received;
      });
    },
    send(peerId,message) {
      return state.serialize(async()=>{
        const peer = peers.get(peerId);
        if (!peer) throw new Error('This guest has not paired with the host.');
        const envelope = seal(peer.pair.encode,message,++peer.pair.sent);
        await call('host-send',{peerId,envelope});
      });
    },
    revoke(peerId) {
      return state.serialize(async()=>{
        const peer = peers.get(peerId);
        if (peer) { wipe(peer.pair); peers.delete(peerId); }
        peerIds = peerIds.filter(id=>id!==peerId);
        await call('revoke',{peerId:identifier(peerId,SAFE_ID)});
      });
    },
    async end() {
      if (!state.close()) return;
      for (const peer of peers.values()) wipe(peer.pair);
      peers.clear(); invitations.clear(); peerIds = [];
      const token = credential;
      credential = null;
      // Local closure is final even when the encrypted relay cannot be reached.
      try { await rpc('end',{roomId},token); } catch {}
    },
  };
}

async function joinHost(options = {}) {
  const rpc = makeRelay(options);
  let secret = normalizeCode(options.code);
  const inviteId = lookup(secret);
  let ephemeral = ephemeralKey();
  const joined = await rpc('join',{inviteId});
  const roomId = identifier(joined.roomId,SAFE_ID), peerId = identifier(joined.peerId,SAFE_ID), expiresAt = expiry(joined.expiresAt);
  let credential = identifier(joined.peerToken,SAFE_TOKEN), cursor = 0, hostPresent = null;
  let pair;
  const state = lifecycle();
  const call = (route,body) => rpc(route,{roomId,peerId,...body},credential,state.signal);
  try {
    const envelope = pairingFrame(secret,roomId,peerId,'guest',{type:'hello',publicKey:ephemeral.publicKey});
    await call('guest-send',{envelope});
  } catch (error) {
    try { await call('leave',{}); } catch {}
    throw error;
  }
  return {
    peerId,expiresAt,
    get hostPresent() {return hostPresent;},
    get paired() {return state.active && !!pair;},
    get active() {return state.active;},
    poll() {
      return state.polling(async()=>{
        const result = await call('guest-poll',{ack:cursor});
        const entries = messages(result,cursor);
        if (typeof result.hostPresent !== 'boolean') throw new Error('Invalid collaboration host state.');
        hostPresent = result.hostPresent;
        state.assert();
        const received = [];
        for (const entry of entries) {
          cursor = entry.cursor;
          if (entry.peerId !== peerId || entry.inviteId !== inviteId) continue;
          try {
            if (!pair) {
              const welcome = readPairing(secret,roomId,peerId,'host',entry.envelope);
              if (welcome.guestKey !== ephemeral.publicKey) continue;
              pair = sessionKeys(secret,roomId,peerId,ephemeral,welcome.publicKey,false);
              ephemeral = secret = undefined;
              continue;
            }
            const clear = open(pair.decode,entry.envelope);
            if (clear.seq <= pair.seen) continue;
            pair.seen = clear.seq;
            received.push({message:clear.message});
          } catch {}
        }
        return received;
      });
    },
    send(message) {
      return state.serialize(async()=>{
        if (!pair) throw new Error('The secure connection is still pairing.');
        const envelope = seal(pair.encode,message,++pair.sent);
        await call('guest-send',{envelope});
      });
    },
    async end() {
      if (!state.close()) return;
      if (pair) wipe(pair);
      pair = ephemeral = secret = undefined;
      const token = credential;
      credential = null;
      try {await rpc('leave',{roomId,peerId},token);} catch {}
    },
  };
}

module.exports = { RelayError, normalizeCode, startHost, joinHost };
