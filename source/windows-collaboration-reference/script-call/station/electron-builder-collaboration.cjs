'use strict';

const base=require('./electron-builder.json');
module.exports={
  ...base,
  appId:'org.squidproductions.productionstation.collaboration.qa',
  productName:'Production Station Collaboration QA',
  executableName:'Production Station Collaboration QA',
  directories:{output:'../build/collaboration-qa'},
  extraMetadata:{
    name:'production-station-collaboration-qa',
    description:'Production Station collaboration pilot for isolated testing',
    version:'0.2.6-collaboration.2',
    stationQA:true,
    stationCollaborationBeta:true
  },
  protocols:[{name:'Production Station Collaboration Invitation',schemes:['production-station']}],
  files:[...base.files,
    'station/collab-project.cjs','station/collab-session.cjs','station/collab-state.cjs',
    'station/collab-relay/client.cjs','station/collab-relay/crypto.cjs'
  ]
};
