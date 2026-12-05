import {DurableObject} from 'cloudflare:workers';
import {Relay} from './relay.mjs';
import limits from '../relay-limits.cjs';

const HEX32=/^[a-f0-9]{32}$/;
const HEX64=/^[a-f0-9]{64}$/;
const KEY=/^[A-Za-z0-9_-]{59}$/;
const FRAME=/^[A-Za-z0-9_-]+$/;
const MAX_BODY=24*1024;
const INVITE_MS=120_000;
const HANDSHAKE_MS=120_000;
const ROOM_MS=30*60_000;
const PHASES=['welcome','introduce','offer','answer'];
const FIELDS={
  start:['roomId'], invite:['roomId','lookup','commitment'], join:['lookup','key'],
  'host-poll':['roomId'], 'guest-poll':['roomId','peerId'],
  welcome:['roomId','peerId','key'], introduce:['roomId','peerId','frame'],
  offer:['roomId','peerId','frame'], answer:['roomId','peerId','frame'],
  'relay-offer':['roomId','peerId','frame'], 'relay-accept':['roomId','peerId'],
  'relay-ticket-host':['roomId','peerId','ticketHash'], 'relay-ticket-guest':['roomId','peerId','ticketHash'],
  revoke:['roomId','peerId'], leave:['roomId','peerId'], end:['roomId']
};
const GUEST=new Set(['join','guest-poll','introduce','answer','relay-accept','relay-ticket-guest','leave']);

export {FIELDS,GUEST,Rejected,check,json,failure,sha,valid,schema,MAX_BODY,ROOM_MS};

class Rejected extends Error {
  constructor(status,message){super(message);this.status=status;}
}
function check(ok,status,message){if(!ok)throw new Rejected(status,message);}
const json=(data,status=200,headers={})=>Response.json(data,{status,headers:{
  'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer',...headers
}});
const failure=error=>error instanceof Rejected?json({error:error.message},error.status,
  error.retryAfter?{'retry-after':String(error.retryAfter)}:undefined):json({error:'Session service temporarily unavailable.'},503);
const sha=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),
  byte=>byte.toString(16).padStart(2,'0')).join('');
const valid=(rule,value)=>typeof value==='string'&&rule.test(value);

export async function readInput(request,maxBytes=MAX_BODY){
  check(request.headers.get('content-type')==='application/json',415,'Expected JSON.');
  check(request.body&&!(Number(request.headers.get('content-length'))>maxBytes),413,'Request too large.');
  const reader=request.body.getReader();
  const bytes=new Uint8Array(maxBytes);
  let size=0;
  try {
    for(;;){
      const part=await reader.read();
      if(part.done)break;
      if(size+part.value.byteLength>bytes.length){void reader.cancel();throw new Rejected(413,'Request too large.');}
      bytes.set(part.value,size);
      size+=part.value.byteLength;
    }
    try {
      const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size));
      return {raw,body:JSON.parse(raw)};
    }
    catch {throw new Rejected(400,'Invalid JSON.');}
  } finally {reader.releaseLock();}
}

const input=async request=>(await readInput(request)).body;

function schema(op,body){
  check(body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).length===FIELDS[op].length,
    400,'Invalid connection setup.');
  for(const key of FIELDS[op]){
    const val=body[key];
    if(key==='frame'){
      check(valid(FRAME,val)&&val.length>=39&&val.length<=(['introduce','relay-offer'].includes(op)?768:22*1024),400,'Invalid connection frame.');
    } else {
      const rule=key==='key'?KEY:key==='lookup'||key==='commitment'||key==='ticketHash'?HEX64:HEX32;
      check(valid(rule,val),400,'Invalid connection setup.');
    }
  }
}

function same(a,b) {
  if(!valid(HEX64,a)||!valid(HEX64,b))return false;
  let different=0;
  for(let i=0;i<64;i++)different|=a.charCodeAt(i)^b.charCodeAt(i);
  return different===0;
}

export default {
  async fetch(request,env){
    try {
      const url=new URL(request.url);
      const op=url.pathname.slice('/station/v1/'.length);
      const upgrade=op==='relay-socket';
      check(url.pathname==='/station/v1/'+op&&!url.search&&
        (upgrade?request.method==='GET'&&request.headers.get('upgrade')?.toLowerCase()==='websocket':
          request.method==='POST'&&Object.hasOwn(FIELDS,op)),404,'Unavailable.');
      const now=Date.now();
      const cutoff=Number(env.STATION_PILOT_UNTIL);
      check(Number.isSafeInteger(cutoff)&&cutoff>now&&cutoff<=now+3_600_000,503,'The collaboration pilot is closed.');
      let raw, ticket;
      if(upgrade){
        check(env.STATION_RELAY_ENABLED==='1',404,'Encrypted forwarding is unavailable.');
        const fields=(request.headers.get('sec-websocket-protocol')||'').split(',').map(value=>value.trim());
        check(fields.length===3&&fields[0]===limits.PROTOCOL,403,'Invalid relay upgrade.');
        raw=/^admission\.([a-f0-9]{64})$/.exec(fields[1])?.[1];
        ticket=/^ticket\.([a-f0-9]{64})$/.exec(fields[2])?.[1];
        check(raw&&ticket,403,'Invalid relay upgrade.');
      }else raw=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization')||'')?.[1];
      check(raw&&env.STATION_ADMISSIONS,403,'This device is not admitted to the collaboration pilot.');
      const admission=await sha(raw), admissions=JSON.parse(env.STATION_ADMISSIONS);
      check(Array.isArray(admissions)&&admissions.length<=512,403,'This device is not admitted to the collaboration pilot.');
      const grant=admissions.find(entry=>same(entry.hash,admission)&&Number.isSafeInteger(entry.until)&&
        entry.until>now&&entry.until<=cutoff&&(upgrade||entry.roles?.includes(GUEST.has(op)?'guest':'host')));
      check(grant,403,'This device is not admitted to the collaboration pilot.');
      const object=env.RENDEZVOUS.getByName('isolated-pilot-v1');
      if(upgrade)return object.fetch('https://rendezvous.internal/relay-socket',{
        headers:{upgrade:'websocket','x-station-ticket':await sha(ticket),'x-station-admission':admission}
      });
      const token=request.headers.get('x-station-session')||'';
      check(valid(HEX64,token),403,'Invalid session credential.');
      const body=await input(request);
      schema(op,body);
      return object.fetch('https://rendezvous.internal/'+op,{
        method:'POST',body:JSON.stringify({body,admission,credential:await sha(token),until:grant.until})
      });
    }catch(error){return failure(error);}
  }
};

export class Rendezvous extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);
    this.db=ctx.storage.sql;
    const roomLimit=Number(env.STATION_ROOM_LIMIT);
    this.roomLimit=Number.isInteger(roomLimit)&&roomLimit>0&&roomLimit<=100?roomLimit:2;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY, admission TEXT, secret TEXT, until INTEGER);
      CREATE TABLE IF NOT EXISTS invites(lookup TEXT PRIMARY KEY, room TEXT UNIQUE, commitment TEXT, until INTEGER);
      CREATE TABLE IF NOT EXISTS peers(id TEXT PRIMARY KEY, room TEXT, lookup TEXT UNIQUE, admission TEXT,
        secret TEXT, until INTEGER, guest_key TEXT, commitment TEXT, phase INTEGER DEFAULT 0, frames TEXT DEFAULT '{}');
      CREATE INDEX IF NOT EXISTS peers_room ON peers(room);
      CREATE TABLE IF NOT EXISTS budget(actor TEXT, bucket TEXT, until INTEGER, hits INTEGER, PRIMARY KEY(actor,bucket));
    `);
    this.relay=new Relay(this,env);
  }
  first(query,...args){return this.db.exec(query,...args).toArray()[0];}
  prune(now) {
    this.db.exec('DELETE FROM peers WHERE until<=? OR room IN (SELECT id FROM rooms WHERE until<=?)',now,now);
    this.db.exec('DELETE FROM invites WHERE until<=? OR room IN (SELECT id FROM rooms WHERE until<=?)',now,now);
    this.db.exec('DELETE FROM rooms WHERE until<=?',now);
    this.db.exec('DELETE FROM budget WHERE until<=?',now);
    this.relay.prune(now);
  }
  rate(actor,bucket,now,limit){
    const result=this.first(`INSERT INTO budget VALUES(?,?,?,1)
      ON CONFLICT(actor,bucket) DO UPDATE SET hits=hits+1 WHERE hits<?
      RETURNING hits`,actor,bucket,now+60_000,limit);
    return Boolean(result);
  }
  operate(op,b,admission,credential,now,admissionUntil){
    if(op==='start'){
      const previous=this.first('SELECT * FROM rooms WHERE id=?',b.roomId);
      if(previous&&same(previous.secret,credential)&&same(previous.admission,admission))return {expiresAt:previous.until};
      check(!previous,409,'Session identifier unavailable.');
      check(this.first('SELECT COUNT(*) AS count FROM rooms').count<this.roomLimit,503,'The pilot is full.');
      const until=Math.min(now+ROOM_MS,admissionUntil);
      this.db.exec('INSERT INTO rooms VALUES(?,?,?,?)',b.roomId,admission,credential,until);
      return {expiresAt:until};
    }
    if(op==='join'){
      const joinResult=peer=>({roomId:peer.room,peerId:peer.id,commitment:peer.commitment,
        expiresAt:Math.min(admissionUntil,this.first('SELECT until FROM rooms WHERE id=?',peer.room).until)});
      const previous=this.first('SELECT * FROM peers WHERE lookup=?',b.lookup);
      if(previous&&same(previous.secret,credential)&&same(previous.admission,admission)&&previous.guest_key===b.key)
        return joinResult(previous);
      const invite=this.first('SELECT * FROM invites WHERE lookup=?',b.lookup);
      check(invite&&!previous,404,'The code expired, was used, or is invalid.');
      check(this.first('SELECT COUNT(*) AS count FROM peers WHERE room=?',invite.room).count<limits.GUEST_LIMIT,429,'The session is full.');
      const peerId=crypto.randomUUID().replaceAll('-','');
      const roomUntil=this.first('SELECT until FROM rooms WHERE id=?',invite.room).until;
      const joinUntil=Math.min(now+HANDSHAKE_MS,admissionUntil,roomUntil);
      this.db.exec('INSERT INTO peers(id,room,lookup,admission,secret,until,guest_key,commitment) VALUES(?,?,?,?,?,?,?,?)',
        peerId,invite.room,b.lookup,admission,credential,joinUntil, b.key,invite.commitment);
      this.db.exec('DELETE FROM invites WHERE lookup=?',b.lookup);
      return joinResult({room:invite.room,id:peerId,commitment:invite.commitment});
    }
    const room=this.first('SELECT * FROM rooms WHERE id=?',b.roomId);
    const peer=b.peerId?this.first('SELECT * FROM peers WHERE id=? AND room=?',b.peerId,b.roomId):undefined;
    const owner=GUEST.has(op)?peer:room;
    check(room&&owner&&same(owner.secret,credential)&&same(owner.admission,admission),404,'This session is unavailable.');
    if(op==='invite'){
      check(this.first('SELECT COUNT(*) AS count FROM peers WHERE room=?',b.roomId).count<limits.GUEST_LIMIT,429,'The session is full.');
      const existing=this.first('SELECT * FROM invites WHERE lookup=?',b.lookup);
      if(existing?.room===b.roomId&&existing.commitment===b.commitment)return {expiresAt:existing.until};
      check(!existing&&!this.first('SELECT id FROM peers WHERE lookup=?',b.lookup),409,'Choose a fresh code.');
      const until=Math.min(now+INVITE_MS,room.until);
      this.db.exec('DELETE FROM invites WHERE room=?',b.roomId);
      this.db.exec('INSERT INTO invites VALUES(?,?,?,?)',b.lookup,b.roomId,b.commitment,until);
      return {expiresAt:until};
    }
    const publicPeer=row=>({peerId:row.id,inviteId:row.lookup,guestKey:row.guest_key,phase:row.phase,expiresAt:row.until,frames:JSON.parse(row.frames),relay:this.relay.publicPeer(row,now)});
    if(op==='host-poll')return {peers:this.db.exec('SELECT * FROM peers WHERE room=?',b.roomId).toArray().map(publicPeer)};
    if(op==='guest-poll')return {peer:publicPeer(peer)};
    if(op==='end'){
      this.relay.closeRoom(b.roomId);
      this.db.exec('DELETE FROM peers WHERE room=?',b.roomId);
      this.db.exec('DELETE FROM invites WHERE room=?',b.roomId);
      this.db.exec('DELETE FROM rooms WHERE id=?',b.roomId);
      return {};
    }
    check(peer,404,'The join request is unavailable.');
    if(op==='revoke'||op==='leave'){
      this.relay.close(peer.id);
      this.db.exec('DELETE FROM peers WHERE id=?',b.peerId);
      return {};
    }
    if(op==='relay-offer')return this.relay.offer(b,room,peer,now,admissionUntil,check);
    if(op==='relay-accept')return this.relay.accept(peer,now,admissionUntil,check);
    if(op==='relay-ticket-host'||op==='relay-ticket-guest')
      return this.relay.ticket(b,GUEST.has(op)?'guest':'host',admission,room,peer,now,admissionUntil,check);
    const frames=JSON.parse(peer.frames);
    const index=PHASES.indexOf(op);
    const frame=op==='welcome'?b.key:b.frame;
    if(peer.phase>index&&frames[op]===frame)return {};
    check(peer.phase===index,409,'The connection setup step expired.');
    frames[op]=frame;
    // Keep an answered direct seat reserved for its lifetime, even when the pair stops polling.
    const expiresAt=op==='answer'&&!this.relay.current(peer.id,now)?Math.min(admissionUntil,room.until):peer.until;
    this.db.exec('UPDATE peers SET phase=?,frames=?,until=? WHERE id=?',index+1,JSON.stringify(frames),expiresAt,b.peerId);
    return {};
  }
  async fetch(request){
    try {
      const op=new URL(request.url).pathname.slice(1);
      if(op==='relay-socket')return this.relay.socket(request.headers.get('x-station-ticket'),
        request.headers.get('x-station-admission'),Date.now(),check);
      const {body,admission,credential,until}=await request.json();
      const now=Date.now();
      if(await this.ctx.storage.getAlarm()===null)await this.ctx.storage.setAlarm(now+60_000);
      return this.ctx.storage.transactionSync(()=>{
        this.prune(now);
        const bucket=op==='join'?'join':['start','invite'].includes(op)?'create':'session';
        if(!this.rate(admission,bucket,now,bucket==='join'?12:bucket==='create'?20:180))return json({error:'Too many requests. Try again in a minute.'},429);
        // Count failed admission-scoped requests too.
        try {return json(this.operate(op,body,admission,credential,now,until));}
        catch(error){if(error instanceof Rejected)return failure(error);throw error;}
      });
    }catch(error){return failure(error);}
  }
  webSocketMessage(socket,message){this.relay.message(socket,message);}
  webSocketClose(socket){this.relay.disconnected(socket);}
  webSocketError(socket){this.relay.disconnected(socket);}
  async alarm(){
    this.ctx.storage.transactionSync(()=>this.prune(Date.now()));
    if(this.first('SELECT 1 FROM rooms LIMIT 1')||this.first('SELECT 1 FROM budget LIMIT 1'))
      await this.ctx.storage.setAlarm(Date.now()+60_000);
  }
}
