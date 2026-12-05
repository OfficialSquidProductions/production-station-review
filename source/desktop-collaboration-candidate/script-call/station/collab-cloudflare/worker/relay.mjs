import limits from '../relay-limits.cjs';

const {PROTOCOL,PING,PONG,CHUNK,OUTSTANDING,BYTE_LIMIT,FRAME_LIMIT,WINDOW_LIMIT,LIFETIME,TICKET_MS,WIRE,
  GUEST_LIMIT,MAX_SOCKETS,MAX_ATTEMPTS,ROOM_ATTEMPTS,PRESENCE_SIZE,PRESENCE_FRAMES}=limits;
const LANE=/^[a-f0-9]{32}$/;
const roomTag=room=>'room:'+room;
const peerTag=peer=>'peer:'+peer;
const counter=now=>({bytes:0,frames:0,pending:0,windowAt:now,windowCount:0});
const CONTROL_PER_SECOND=32, CONTROL_PER_SOCKET=128;

export class Relay {
  constructor(owner,env){
    this.ctx=owner.ctx;
    this.db=owner.db;
    this.first=owner.first.bind(owner);
    this.enabled=env.STATION_RELAY_ENABLED==='1';
    this.socketLimit=Math.min(MAX_SOCKETS,owner.roomLimit*(GUEST_LIMIT+1));
    if(this.enabled)this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING,PONG));
    const limit=Number(env.STATION_RELAY_ATTEMPT_LIMIT);
    this.limit=Number.isInteger(limit)&&limit>0&&limit<=MAX_ATTEMPTS?limit:4;
    this.reserveAttempt=owner.reserveRelayAttempt?.bind(owner)??(()=>{
      return Boolean(this.first(`INSERT INTO relay_budget VALUES(1,1)
        ON CONFLICT(id) DO UPDATE SET spent=spent+1 WHERE spent<? RETURNING spent`,this.limit));
    });
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS relays(peer TEXT PRIMARY KEY, room TEXT, marker TEXT, until INTEGER, accepted INTEGER DEFAULT 0,
        closed INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS relays_room ON relays(room);
      CREATE TABLE IF NOT EXISTS relay_budget(id INTEGER PRIMARY KEY CHECK(id=1), spent INTEGER);
      CREATE TABLE IF NOT EXISTS relay_room_budget(room TEXT PRIMARY KEY, spent INTEGER);
      CREATE TABLE IF NOT EXISTS relay_hosts(room TEXT PRIMARY KEY, hash TEXT UNIQUE, admission TEXT, until INTEGER,
        consumed INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS tickets(hash TEXT PRIMARY KEY, peer TEXT, side TEXT, admission TEXT, until INTEGER,
        consumed INTEGER DEFAULT 0, UNIQUE(peer,side));
    `);
  }
  current(peer,at){
    return this.first('SELECT * FROM relays WHERE peer=? AND closed=0 AND until>?',peer,at);
  }
  offer(b,room,peer,now,until,check){
    check(this.enabled,503,'Encrypted forwarding is unavailable.');
    const existing=this.current(peer.id,now);
    if(existing?.marker===b.frame)return {expiresAt:existing.until};
    check(!this.first('SELECT peer FROM relays WHERE peer=?',peer.id)&&peer.phase>=2,409,'This relay attempt already ended.');
    check(this.first('SELECT COUNT(*) AS count FROM relays WHERE room=? AND closed=0 AND until>?',room.id,now).count<GUEST_LIMIT,
      429,'This session has reached its relayed guest limit.');
    check((this.first('SELECT spent FROM relay_room_budget WHERE room=?',room.id)?.spent||0)<ROOM_ATTEMPTS,
      429,'This session has used its relay attempts.');
    check(this.reserveAttempt(now),429,'The service has reached its encrypted relay limit.');
    this.db.exec('INSERT INTO relay_room_budget VALUES(?,1) ON CONFLICT(room) DO UPDATE SET spent=spent+1',room.id);
    const expiresAt=Math.min(now+LIFETIME,until,room.until);
    this.db.exec('INSERT INTO relays(peer,room,marker,until) VALUES(?,?,?,?)',peer.id,room.id,b.frame,expiresAt);
    this.db.exec('UPDATE peers SET until=? WHERE id=?',expiresAt,peer.id);
    return {expiresAt};
  }
  accept(peer,now,until,check){
    const relay=this.current(peer.id,now);
    check(this.enabled&&relay,404,'The relay is unavailable.');
    const expiresAt=Math.min(relay.until,until);
    if(!relay.accepted){
      this.db.exec('UPDATE relays SET accepted=1,until=? WHERE peer=?',expiresAt,peer.id);
      this.db.exec('UPDATE peers SET until=? WHERE id=?',expiresAt,peer.id);
    }
    return {expiresAt};
  }
  ticket(b,side,admission,room,peer,now,admissionUntil,check){
    check(this.enabled&&this.current(peer.id,now)?.accepted,404,'Wait for both devices to approve the connection.');
    if(side==='host'){
      check(!this.host(room.id),409,'This session already has a host relay connection.');
      const existing=this.first('SELECT * FROM relay_hosts WHERE room=? AND until>? AND consumed=0',room.id,now);
      if(existing?.hash===b.ticketHash)return {presence:true};
      check(!existing,409,'Wait for the host relay ticket to expire.');
      this.db.exec('DELETE FROM relay_hosts WHERE room=?',room.id);
      this.db.exec('INSERT INTO relay_hosts(room,hash,admission,until) VALUES(?,?,?,?)',
        room.id,b.ticketHash,admission,Math.min(now+TICKET_MS,room.until,admissionUntil));
      return {presence:true};
    }
    const existing=this.first('SELECT * FROM tickets WHERE peer=? AND side=?',peer.id,side);
    if(existing?.hash===b.ticketHash&&!existing.consumed&&existing.until>now)return {presence:true};
    check(!existing,409,'This device already requested an encrypted connection.');
    this.db.exec('INSERT INTO tickets(hash,peer,side,admission,until) VALUES(?,?,?,?,?)',
      b.ticketHash,peer.id,side,admission,Math.min(now+TICKET_MS,admissionUntil));
    return {presence:true};
  }
  publicPeer(peer,now){
    const relay=this.current(peer.id,now);
    return relay?{marker:relay.marker,accepted:relay.accepted===1}:undefined;
  }
  host(room){return this.ctx.getWebSockets(roomTag(room)).find(ws=>ws.readyState===1);}
  guest(peer){return this.ctx.getWebSockets(peerTag(peer)).find(ws=>ws.readyState===1);}
  socket(ticketHash,admission,now,check){
    const host=this.first('SELECT * FROM relay_hosts WHERE hash=? AND admission=? AND consumed=0 AND until>?',
      ticketHash,admission,now);
    const ticket=!host&&this.first('SELECT * FROM tickets WHERE hash=? AND admission=? AND consumed=0 AND until>?',
      ticketHash,admission,now);
    const relay=ticket&&this.current(ticket.peer,now);
    check(this.enabled&&(host?!this.host(host.room):relay?.accepted&&!this.guest(ticket.peer)),403,
      'The relay ticket expired or was used.');
    check(this.ctx.getWebSockets('relay-socket').length<this.socketLimit,429,'All encrypted relay sockets are in use.');
    const [client,server]=Object.values(new WebSocketPair());
    if(host){
      this.db.exec('UPDATE relay_hosts SET consumed=1 WHERE hash=?',ticketHash);
      this.ctx.acceptWebSocket(server,[roomTag(host.room),'relay-socket']);
      server.serializeAttachment({side:'host',room:host.room,ticket:ticketHash,lanes:{}});
    }else{
      this.db.exec('UPDATE tickets SET consumed=1 WHERE hash=?',ticketHash);
      this.ctx.acceptWebSocket(server,[peerTag(relay.peer),'relay-socket']);
      server.serializeAttachment({side:'guest',room:relay.room,peer:relay.peer,counter:counter(now)});
      this.ready(this.host(relay.room),server);
    }
    return new Response(null,{status:101,webSocket:client,headers:{'sec-websocket-protocol':PROTOCOL}});
  }
  ready(host,guest){
    if(!host||!guest)return;
    const state=host.deserializeAttachment();
    const peer=guest.deserializeAttachment().peer;
    const lane=state.lanes[peer];
    if(!lane||lane.ready)return;
    lane.ready=true;
    host.serializeAttachment(state);
    host.send(peer+':!ready');
    guest.send('!ready');
  }
  close(peer,code=1000){
    const relay=this.first('SELECT room FROM relays WHERE peer=?',peer);
    const host=relay&&this.host(relay.room);
    const state=host?.deserializeAttachment();
    if(state?.lanes[peer]){
      delete state.lanes[peer];
      host.serializeAttachment(state);
      try{host.send(peer+':!closed');}catch{}
    }
    const guest=this.guest(peer);
    if(guest)try{guest.close(code,code===1000?'Station session closed':'Station relay limit or interruption');}catch{}
    this.db.exec('UPDATE relays SET closed=1 WHERE peer=?',peer);
    this.db.exec('DELETE FROM tickets WHERE peer=?',peer);
  }
  closeRoom(room){
    for(const {peer} of this.db.exec('SELECT peer FROM relays WHERE room=? AND closed=0',room))this.close(peer);
    const host=this.host(room);
    if(host)try{host.close(1000,'Station session closed');}catch{}
    this.db.exec('DELETE FROM relay_hosts WHERE room=?',room);
    this.db.exec('DELETE FROM relay_room_budget WHERE room=?',room);
  }
  prune(now){
    for(const {peer} of this.db.exec('SELECT peer FROM relays WHERE closed=0 AND until<=?',now))this.close(peer);
    for(const {room} of this.db.exec('SELECT room FROM relay_hosts WHERE room NOT IN (SELECT id FROM rooms)'))this.closeRoom(room);
    this.db.exec('DELETE FROM relay_room_budget WHERE room NOT IN (SELECT id FROM rooms)');
    this.db.exec('DELETE FROM relays WHERE NOT EXISTS (SELECT 1 FROM peers WHERE peers.id=relays.peer)');
  }
  message(ws,message){
    const state=ws.deserializeAttachment();
    const fromHost=state?.side==='host';
    const peer=fromHost&&typeof message==='string'&&message[32]===':'?message.slice(0,32):state?.peer;
    if(!state||!LANE.test(peer||'')){ws.close(1008,'Unknown relay seat');return;}
    if(fromHost)message=message.slice(33);
    try {
      const now=Date.now(), relay=this.current(peer,now);
      if(fromHost&&(!relay||relay.room!==state.room||message==='!bind'||message==='!drop')){
        const control=state.control??={at:now,hits:0,total:0};
        if(now-control.at>=1000){control.at=now;control.hits=0;}
        if(++control.hits>CONTROL_PER_SECOND||++control.total>CONTROL_PER_SOCKET){
          ws.close(1008,'Station relay control limit');
          return;
        }
        ws.serializeAttachment(state);
      }
      if(!this.enabled||!relay?.accepted||relay.room!==state.room){
        if(fromHost&&state.lanes[peer])this.close(peer);
        else if(fromHost)ws.send(peer+':!closed');
        else ws.close(1008,'Station relay channel closed');
        return;
      }
      if(fromHost&&message==='!drop'){this.close(peer);return;}
      const guest=fromHost?this.guest(peer):ws;
      const host=fromHost?ws:this.host(state.room);
      if(!host){this.close(peer,1008);return;}
      const hostState=fromHost?state:host.deserializeAttachment();
      if(fromHost&&message==='!bind'){
        hostState.lanes[peer]??={ready:false,counter:counter(now)};
        host.serializeAttachment(hostState);
        this.ready(host,guest);
        return;
      }
      if(!guest||!hostState.lanes[peer]?.ready){this.close(peer,1008);return;}
      const guestState=fromHost?guest.deserializeAttachment():state;
      const hostCounter=hostState.lanes[peer].counter;
      const from=fromHost?hostCounter:guestState.counter;
      const to=fromHost?guestState.counter:hostCounter;
      if(typeof message==='string'&&message[0]==='~'){
        // Optional encrypted cursor traffic cannot spend edit frames or require edit ACKs.
        if(message.length>PRESENCE_SIZE+1||!/^~[A-Za-z0-9_-]+$/.test(message)||
           (from.presenceFrames||0)>=PRESENCE_FRAMES||now-(from.presenceAt||0)<750){
          from.presenceDiscarded=(from.presenceDiscarded||0)+1;
          if(from.presenceDiscarded>16){this.close(peer,1008);return;}
          (fromHost?host:guest).serializeAttachment(fromHost?hostState:guestState);
          return;
        }
        from.presenceAt=now;from.presenceFrames=(from.presenceFrames||0)+1;
        (fromHost?host:guest).serializeAttachment(fromHost?hostState:guestState);
        if(fromHost)guest.send(message);
        else host.send(peer+':'+message);
        return;
      }
      if(message==='!ack'){
        if(to.pending<=0){this.close(peer,1008);return;}
        to.pending--;
      }else{
        if(now-from.windowAt>=1_000){from.windowAt=now;from.windowCount=0;}
        if(typeof message!=='string'||message.length>CHUNK+1||!WIRE.test(message)||
          ++from.frames>FRAME_LIMIT||++from.windowCount>WINDOW_LIMIT||from.pending>=OUTSTANDING||
          (from.bytes+=message.length)>BYTE_LIMIT){
          this.close(peer,1008);return;
        }
        from.pending++;
      }
      host.serializeAttachment(hostState);
      guest.serializeAttachment(guestState);
      // Hibernation attachments hold bounded metadata and counters only.
      if(fromHost)guest.send(message);
      else host.send(peer+':'+message);
    }catch{
      try{this.close(peer,1011);}catch{}
    }
  }
  disconnected(ws){
    const state=ws.deserializeAttachment();
    if(!state)return;
    try{
      if(state.side==='guest'){this.close(state.peer);return;}
      const existing=this.first('SELECT hash FROM relay_hosts WHERE room=?',state.room);
      if(existing?.hash!==state.ticket)return;
      this.db.exec('DELETE FROM relay_hosts WHERE room=? AND hash=?',state.room,state.ticket);
      for(const {peer} of this.db.exec('SELECT peer FROM relays WHERE room=? AND closed=0',state.room))this.close(peer);
    }catch{}
  }
}
