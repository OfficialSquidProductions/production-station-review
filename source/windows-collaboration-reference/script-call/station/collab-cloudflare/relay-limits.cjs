'use strict';

// Shared by the main process and Wrangler. Values count encrypted wire bytes.
module.exports=Object.freeze({
  PROTOCOL:'station-relay-v2',
  GUEST_LIMIT:2,
  MAX_ATTEMPTS:240,
  ROOM_ATTEMPTS:4,
  PING:'!ping',
  PONG:'!pong',
  CHUNK:32*1024,
  OUTSTANDING:16,
  BYTE_LIMIT:10*1024*1024,
  FRAME_LIMIT:1200,
  WINDOW_LIMIT:96,
  LIFETIME:10*60_000,
  TICKET_MS:20_000,
  WIRE:/^[+.][A-Za-z0-9_-]+$/,
});
