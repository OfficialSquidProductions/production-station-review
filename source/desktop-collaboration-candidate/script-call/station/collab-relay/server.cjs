'use strict';

const http = require('node:http');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { MAX_ENVELOPE_CHARS } = require('./crypto.cjs');

const HEX32 = /^[a-f0-9]{32}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const PREFIX = '/v1/';
const API = new Set(['start','invite','join','host-poll','guest-poll','host-send','guest-send','revoke','leave','end']);
const MAX_BODY = MAX_ENVELOPE_CHARS + 1024;
const ROOM_BYTES = 4 * 1024 * 1024;
const POLL_BYTES = 1024 * 1024;
const MAX_MESSAGES = 64;
const HOST_PRESENT_MS = 15_000;
const EMPTY = Buffer.alloc(32);
const nowDefault = () => Date.now();

const id = () => randomBytes(16).toString('hex');
const token = () => randomBytes(32).toString('hex');
const secretHash = value => createHash('sha256').update(value).digest();

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function fail(status, message) { throw new HttpError(status,message); }

function validString(value,pattern) { return typeof value === 'string' && pattern.test(value); }

function secretMatches(header, expected) {
  const match = typeof header === 'string' && /^Bearer ([a-f0-9]{64})$/.exec(header);
  return !!match && timingSafeEqual(secretHash(match[1]),expected || EMPTY) && !!expected;
}

function mailbox() { return { next: 1, ack: 0, delivered: 0, items: [] }; }

function createRelay({
  now = nowDefault, roomLifetimeMs = 12 * 60 * 60 * 1000, hostIdleMs = 120_000, peerIdleMs = 120_000,
  inviteMs = 10 * 60 * 1000, maxRooms = 100, maxPeers = 5, maxInvites = 10,
  maxRoomBytes = ROOM_BYTES, trustingLocalProxy = false,
} = {}) {
  const rooms = new Map(), invites = new Map(), traffic = new Map();
  let aggregate = 0;
  const maxAggregate = Math.min(64 * 1024 * 1024, maxRooms * maxRoomBytes);
  const sweep = setInterval(() => prune(now()),10_000);
  sweep.unref();

  function discard(room,items) {
    let bytes = 0;
    for (const item of items) bytes += item.envelope.length;
    room.bytes -= bytes; aggregate -= bytes;
  }
  function removeInvite(key) {
    const invite = invites.get(key);
    if (invite) invite.room.invites.delete(key);
    invites.delete(key);
  }
  function revoke(room,peerId) {
    const peer = room.peers.get(peerId);
    if (!peer) return;
    discard(room,peer.mail.items);
    // Unacknowledged host-directed messages from the revoked peer are dropped.
    const removed = room.mail.items.filter(x => x.peerId === peerId);
    discard(room,removed);
    room.mail.items = room.mail.items.filter(x => x.peerId !== peerId);
    room.peers.delete(peerId);
  }
  function removeRoom(room) {
    for (const key of room.invites) removeInvite(key);
    aggregate -= room.bytes;
    room.bytes = 0;
    rooms.delete(room.id);
  }
  function prune(at) {
    for (const room of rooms.values()) {
      if (at >= room.expires || at - room.touched >= hostIdleMs) removeRoom(room);
      else for (const peer of room.peers.values()) if (at - peer.touched >= peerIdleMs) revoke(room,peer.id);
    }
    for (const [key,inv] of invites) if (inv.expires <= at) removeInvite(key);
    for (const [key,value] of traffic) if (value.until <= at) traffic.delete(key);
  }
  function address(req) {
    const remote = req.socket.remoteAddress;
    const real = req.headers['x-real-ip'];
    if (trustingLocalProxy && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(remote)
      && typeof real === 'string' && require('node:net').isIP(real)) return real;
    return remote || 'unknown';
  }
  function throttle(key, at, limit, windowMs) {
    let bucket = traffic.get(key);
    if (!bucket || bucket.until <= at) {
      if (!bucket && traffic.size >= 8192) fail(429,'Relay is busy. Try again later.');
      traffic.set(key,bucket = { hits:0,until:at + windowMs });
    }
    if (++bucket.hits > limit) fail(429,'Too many relay requests. Try again shortly.');
  }
  function authRoom(req,body,at) {
    const room = validString(body.roomId,HEX32) ? rooms.get(body.roomId) : undefined;
    if (!secretMatches(req.headers.authorization,room?.token)) fail(404,'Session is no longer available.');
    room.touched = at;
    return room;
  }
  function authPeer(req,body,at) {
    const room = validString(body.roomId,HEX32) ? rooms.get(body.roomId) : undefined;
    const peer = validString(body.peerId,HEX32) && room ? room.peers.get(body.peerId) : undefined;
    if (!secretMatches(req.headers.authorization,peer?.token)) fail(404,'Session is no longer available.');
    peer.touched = at;
    return {room,peer};
  }
  function send(room,box,peer,envelope) {
    if (typeof envelope !== 'string' || envelope.length < 39 || envelope.length > MAX_ENVELOPE_CHARS ||
        !/^[A-Za-z0-9_-]+$/.test(envelope)) fail(400,'Invalid encrypted message.');
    if (box.items.length >= MAX_MESSAGES || room.bytes+envelope.length > maxRoomBytes ||
        aggregate+envelope.length > maxAggregate) fail(429,'Session message queue is full.');
    box.items.push({cursor:box.next++,peerId:peer.id,inviteId:peer.inviteId,envelope});
    room.bytes += envelope.length; aggregate += envelope.length;
    return {};
  }
  function poll(room,box,ack) {
    if (!Number.isSafeInteger(ack) || ack < 0 || ack > box.delivered) fail(400,'Invalid message cursor.');
    if (ack > box.ack) {
      discard(room,box.items.filter(x => x.cursor <= ack));
      box.items = box.items.filter(x => x.cursor > ack);
      box.ack = ack;
    }
    let bytes = 0;
    const entries = [];
    for (const item of box.items) {
      bytes += item.envelope.length;
      if (bytes > POLL_BYTES) break;
      entries.push(item);
      box.delivered = Math.max(box.delivered,item.cursor);
    }
    return { entries };
  }
  function operate(route, req, body, at, ip) {
    if (route === 'start') {
      throttle('start:'+ip,at,12,60_000);
      if (rooms.size >= maxRooms) fail(503,'Relay is full. Try again later.');
      const roomId = id(), hostToken = token();
      rooms.set(roomId,{id:roomId,token:secretHash(hostToken),touched:at,expires:at+roomLifetimeMs,
        bytes:0,peers:new Map(),invites:new Set(),mail:mailbox()});
      return { roomId, hostToken, expiresAt:at+roomLifetimeMs };
    }
    if (route === 'join') {
      throttle('join:'+ip,at,20,60_000);
      const invite = validString(body.inviteId,HEX64) ? invites.get(body.inviteId) : undefined;
      if (!invite || invite.expires <= at) fail(404,'Invite is expired, used or invalid.');
      const room = invite.room;
      if (at - room.touched >= HOST_PRESENT_MS) fail(425,'The host is temporarily offline.');
      if (room.peers.size >= maxPeers) fail(429,'This session is full.');
      removeInvite(body.inviteId);
      const peerId = id(), peerToken = token();
      room.peers.set(peerId,{id:peerId,token:secretHash(peerToken),touched:at,inviteId:body.inviteId,mail:mailbox()});
      return { roomId:room.id, peerId, peerToken, expiresAt:room.expires };
    }
    if (route.startsWith('guest-') || route === 'leave') {
      const {room,peer} = authPeer(req,body,at);
      throttle('peer:'+peer.id,at,240,60_000);
      const hostPresent = at - room.touched < HOST_PRESENT_MS;
      if (route === 'guest-poll') return {...poll(room,peer.mail,body.ack),hostPresent};
      if (route === 'guest-send') {
        if (!hostPresent) fail(425,'The host is temporarily offline.');
        return send(room,room.mail,peer,body.envelope);
      }
      revoke(room,peer.id); return {};
    }
    const room = authRoom(req,body,at);
    throttle('host:'+room.id,at,500,60_000);
    if (route === 'end') { removeRoom(room); return {}; }
    if (route === 'invite') {
      if (!validString(body.inviteId,HEX64)) fail(400,'Invalid invite identifier.');
      if (invites.has(body.inviteId)) fail(409,'Invite already exists.');
      if (room.invites.size >= maxInvites) fail(429,'Too many pending invitations.');
      const expiresAt = Math.min(at+inviteMs,room.expires);
      invites.set(body.inviteId,{room,expires:expiresAt});
      room.invites.add(body.inviteId); return { expiresAt };
    }
    if (route === 'host-poll') return {...poll(room,room.mail,body.ack),peerIds:[...room.peers.keys()]};
    if (!validString(body.peerId,HEX32)) fail(400,'Invalid guest identifier.');
    const peer = room.peers.get(body.peerId);
    if (route === 'revoke') { revoke(room,body.peerId); return {}; }
    if (!peer) fail(404,'Guest is no longer connected.');
    return send(room,peer.mail,peer,body.envelope);
  }
  const server = http.createServer({ requestTimeout:9000,headersTimeout:5000,connectionsCheckingInterval:2000,keepAliveTimeout:3000,maxHeaderSize:2048 },
    async (req,res) => {
      const respond = (status,value) => {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
          'X-Content-Type-Options':'nosniff'});
        res.end(JSON.stringify(value));
      };
      try {
        const at = now(), remote = address(req);
        prune(at);
        throttle('all:'+remote,at,800,60_000);
        const route = req.url?.startsWith(PREFIX) ? req.url.slice(PREFIX.length) : '';
        if (!API.has(route) || req.method !== 'POST') fail(404,'Relay endpoint is unavailable.');
        if (req.headers['content-type'] !== 'application/json') fail(415,'Expected JSON.');
        if (Number(req.headers['content-length']) > MAX_BODY) fail(413,'Request is too large.');
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
          if ((size += chunk.length) > MAX_BODY) {
            res.setHeader('Connection','close'); respond(413,{error:'Request is too large.'}); return;
          }
          chunks.push(chunk);
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { fail(400,'Invalid JSON request.'); }
        if (!body || Array.isArray(body) || typeof body !== 'object') fail(400,'Invalid relay request.');
        const current = now();
        prune(current);
        respond(200,operate(route,req,body,current,remote));
      } catch (error) {
        respond(error instanceof HttpError ? error.status : 500,{error:error instanceof HttpError ? error.message : 'Relay request failed.'});
      }
    });
  server.maxConnections = 200;
  server.maxRequestsPerSocket = 1000;
  server.on('close',()=>clearInterval(sweep));
  return server;
}

if (require.main === module) {
  const port = Number(process.env.STATION_RELAY_PORT || 9785);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid relay port.');
  createRelay({trustingLocalProxy:process.env.STATION_RELAY_TRUST_LOCAL_PROXY === '1'}).listen(port,'127.0.0.1',()=>{
    console.log('Production Station relay listening on loopback at port '+port);
  });
}

module.exports = { createRelay };
