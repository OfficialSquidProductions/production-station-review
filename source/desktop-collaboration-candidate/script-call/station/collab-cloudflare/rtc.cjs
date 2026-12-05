'use strict';

const { BrowserWindow, session } = require('electron');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { MAX_ENVELOPE_CHARS } = require('../collab-relay/crypto.cjs');

const DIRECT_TYPES = ['host','prflx','srflx'];
const safeStun=/^stun:stun\.cloudflare\.com:3478$/;

function description(value,type) {
  if (!value || value.type!==type || typeof value.sdp!=='string' || value.sdp.length>15_000 ||
      /[^\x09\x0a\x0d\x20-\x7e]/.test(value.sdp)) throw Error('Invalid peer connection description.');
  const lines=value.sdp.split(/\r?\n/);
  const media=lines.filter(line=>line.startsWith('m='));
  const candidates=lines.filter(line=>line.startsWith('a=candidate:'));
  if (media.length!==1 || !/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[0]) ||
      !lines.some(line=>/^a=fingerprint:sha-256 (?:[\dA-F]{2}:){31}[\dA-F]{2}$/i.test(line)) ||
      !candidates.length || candidates.length>32 || candidates.some(line=>!DIRECT_TYPES.includes(line.split(/ +/)[7]))) {
    throw Error('The connection description is outside the permitted WebRTC route.');
  }
  return {type,sdp:value.sdp};
}

function createRtc({host,iceServers=[],iceTransportPolicy='all'}) {
  if(!Array.isArray(iceServers)||iceServers.length>1||
     iceServers.some(server=>typeof server.urls!=='string'||!safeStun.test(server.urls)))
    throw Error('Invalid connection server configuration.');
  const partition='station-peer-'+randomUUID();
  const browsing=session.fromPartition(partition);
  browsing.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  browsing.setPermissionCheckHandler(()=>false);
  browsing.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},
    (_details,callback)=>callback({cancel:true}));
  const endpoint=new BrowserWindow({show:false, title:'Production Station Peer Transport', webPreferences:{
    partition,sandbox:true,contextIsolation:true,nodeIntegration:false, backgroundThrottling:false,
  }});
  endpoint.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  endpoint.webContents.on('will-navigate',event=>event.preventDefault());
  const loaded=endpoint.loadFile(path.join(__dirname,'rtc.html')).then(()=>
    endpoint.webContents.executeJavaScript('window.stationRtc.start('+JSON.stringify({host,limit:MAX_ENVELOPE_CHARS,iceServers,iceTransportPolicy})+')'));
  loaded.catch(()=>{});
  async function run(method,value=null) {
    await loaded;
    if (endpoint.isDestroyed()) throw Error('The peer connection closed.');
    return endpoint.webContents.executeJavaScript('window.stationRtc.'+method+'('+JSON.stringify(value)+')');
  }
  const destroy=()=>{if(!endpoint.isDestroyed()) endpoint.destroy();};
  return {
    async offer(){return description(await run('offer'),'offer');},
    async answer(offer){return description(await run('answer',description(offer,'offer')),'answer');},
    accept(answer){return run('accept',description(answer,'answer'));},
    send(envelope){return run('send',envelope);},
    offerPresence(envelope){return run('offerPresence',envelope);},
    async poll(){
      if (endpoint.isDestroyed()) return {closed:true,frames:[]};
      return run('poll');
    },
    close:destroy,
  };
}

module.exports={createRtc,description};
