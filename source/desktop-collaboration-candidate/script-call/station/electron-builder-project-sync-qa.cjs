'use strict';

const base=require('./electron-builder-cloudflare.cjs');
module.exports={
  ...base,
  appId:'org.squidproductions.productionstation.projectsync.qa',
  productName:'Production Station Sync QA',
  executableName:'Production Station Sync QA',
  directories:{output:'../build/project-sync-qa'},
  extraMetadata:{...base.extraMetadata,version:'0.2.6-project-sync.1',stationProjectSyncQA:true},
  win:{target:['dir'],signAndEditExecutable:false,icon:'station/windows/station.ico'},
  files:[...base.files,'station/collab-presence.cjs','station/vault-native-driver.cjs',
    'station/collab-cloudflare/beta-device.cjs','station/collab-cloudflare/device-proof.cjs',
    'station/collab-cloudflare/device-vault.cjs','station/collab-project-sync*.cjs','!station/*.test.cjs',
    'station/windows/pdf-pages.cjs'],
};
