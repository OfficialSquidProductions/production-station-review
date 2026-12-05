'use strict';

const qa=require('./electron-builder-collaboration.cjs');
module.exports={
  ...qa,
  appId:'org.squidproductions.productionstation.cloudflare.qa',
  productName:'Production Station Cloudflare QA',
  executableName:'Production Station Cloudflare QA',
  directories:{output:'../build/cloudflare-relay-qa'},
  extraMetadata:{
    ...qa.extraMetadata,
    name:'production-station-cloudflare-qa',
    description:'Production Station collaboration QA',
    version:'0.2.6-cloudflare.2',
    stationCollaborationCloudflareQA:true,
  },
  files:[...qa.files.filter(file=>!file.startsWith('station/collab-relay/')),
    'station/collab-relay/crypto.cjs',
    'station/collab-cloudflare/client.cjs','station/collab-cloudflare/identity.cjs',
    'station/collab-cloudflare/stream.cjs','station/collab-cloudflare/websocket.cjs',
    'station/collab-cloudflare/relay-limits.cjs','station/collab-cloudflare/rtc.*'],
};
