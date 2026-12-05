import {ROOM_MS,check} from './worker.mjs';

export class ActiveSessionLeases {
  constructor(db,first){
    this.db=db;
    this.first=first;
    db.exec(`CREATE TABLE IF NOT EXISTS station_active_rooms(
      id TEXT PRIMARY KEY, until INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS station_active_guests(
      id TEXT PRIMARY KEY, until INTEGER NOT NULL
    );`);
  }

  prune(){
    this.db.exec(`DELETE FROM station_active_guests WHERE id NOT IN (SELECT id FROM peers);
      DELETE FROM station_active_rooms WHERE id NOT IN (SELECT id FROM rooms);`);
  }

  started(roomId,now){
    this.db.exec('INSERT OR IGNORE INTO station_active_rooms VALUES(?,?)',roomId,now+ROOM_MS);
  }

  room(roomId){
    return this.first('SELECT until FROM station_active_rooms WHERE id=?',roomId);
  }

  joined(peerId,grantUntil){
    this.db.exec('INSERT OR IGNORE INTO station_active_guests VALUES(?,?)',peerId,grantUntil);
  }

  hostPoll(roomId,grantUntil,hardLimit){
    const expiresAt=Math.min(grantUntil,hardLimit);
    this.db.exec('UPDATE rooms SET until=? WHERE id=? AND until<?',expiresAt,roomId,expiresAt);
    const active=this.first('SELECT until FROM rooms WHERE id=?',roomId).until;
    for(const guest of this.db.exec('SELECT id FROM peers WHERE room=?',roomId))this.refreshPeer(guest.id,active);
    return active;
  }

  guestPoll(roomId,peerId,grantUntil){
    check(this.first('SELECT until FROM station_active_guests WHERE id=?',peerId),404,'This join request ended.');
    this.db.exec('UPDATE station_active_guests SET until=? WHERE id=? AND until<?',grantUntil,peerId,grantUntil);
    const room=this.first('SELECT until FROM rooms WHERE id=?',roomId);
    this.refreshPeer(peerId,room.until);
    return this.first('SELECT until FROM peers WHERE id=?',peerId).until;
  }

  refreshPeer(peerId,hostUntil){
    const guest=this.first('SELECT until FROM station_active_guests WHERE id=?',peerId);
    if(!guest)return;
    const expiresAt=Math.min(hostUntil,guest.until);
    const relay=this.first('SELECT accepted,closed FROM relays WHERE peer=?',peerId);
    if(relay){
      if(!relay.accepted||relay.closed)return;
      this.db.exec('UPDATE relays SET until=? WHERE peer=? AND until<?',expiresAt,peerId,expiresAt);
    }else if(this.first('SELECT phase FROM peers WHERE id=?',peerId)?.phase!==4)return;
    this.db.exec('UPDATE peers SET until=? WHERE id=? AND until<?',expiresAt,peerId,expiresAt);
  }
}
