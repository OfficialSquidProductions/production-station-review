'use strict';

const {randomUUID}=require('node:crypto');
const {appendFileSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');

const MAX_EVENTS=1024;
const checks=new Set([
  'host_approval_requested','host_approval_acknowledged','host_approval_failed',
  'guest_join_validated','guest_relay_offer_seen','guest_relay_accept_acknowledged',
  'guest_transport_direct','guest_transport_websocket','socket_connecting',
  'snapshot_send_failed','snapshot_ack_failed','snapshot_acknowledged',
  'field_lease_requested','field_lease_available','field_lease_rejected','relay_data_acknowledged',
]);
const counted=new Set(['snapshot_sent','snapshot_received','workspace_applied']);
const http=new Set(['join','guest_poll','relay_offer','relay_accept','relay_ticket_guest','relay_ticket_host','offer','answer']);
function diagnosticValue(event,value){
  if(checks.has(event)&&value===undefined)return {};
  if(counted.has(event)&&Number.isInteger(value)&&value>=0&&value<=10_000)return {targetCount:value};
  if(event==='presence_frames_sent'&&Number.isInteger(value)&&value>0&&value<=10_000)return {frameCount:value};
  if(event==='guest_admission_phase'&&Number.isInteger(value)&&value>=0&&value<=4)return {phase:value};
  if(event.startsWith('http_')&&http.has(event.slice(5))&&Number.isInteger(value)&&value>=0&&value<=5)
    return {httpClass:value};
  return undefined;
}
const events=new Set([
  'process_started','process_stopping','process_suspended','process_resumed',
  'grant_received','grant_renewed','lease_opened','lease_synced','lease_paused','lease_ended',
  'lease_access_denied','lease_quota','lease_unavailable','lease_fault','lease_expired',
  'socket_opened','socket_ping','socket_pong','socket_pong_timeout','socket_poll_gap',
  'socket_local_close','socket_closed_normal','socket_closed_unclean','socket_closed_policy',
  'socket_closed_internal','socket_closed_other','socket_io_error','socket_setup_rejected',
  'socket_invalid_message','socket_send_failed','socket_lane_removed',
  'stream_transport_closed','stream_invalid_auth','stream_sequence_lost','stream_remote_end',
]);

function createConnectionTrace(profile,{admission=false}={}){
  const path=join(profile,'connection-observation-'+randomUUID()+'.jsonl');
  try{writeFileSync(path,'',{flag:'wx',mode:0o600});}catch{return;}
  const started=performance.now();
  let count=0;
  const last=new Map();
  return (event,value)=>{
    if(count>=MAX_EVENTS||typeof event!=='string')return;
    let extra=admission?diagnosticValue(event,value):undefined;
    if(extra){
      if(event.startsWith('http_')||event==='guest_admission_phase'){
        if(last.has(event)&&last.get(event)===value)return;
        last.set(event,value);
      }
    }else{
      if(!events.has(event))return;
      if(value!==undefined&&(!Number.isSafeInteger(value)||value<0||value>86_400_000))return;
      extra={ms:value};
    }
    const row={utc:new Date().toISOString(),elapsedMs:Math.round(performance.now()-started),event,...extra};
    try{
      appendFileSync(path,JSON.stringify(row)+'\n',{flag:'a'});
      count++;
    }catch{count=MAX_EVENTS;}
  };
}

module.exports={createConnectionTrace};
