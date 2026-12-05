'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
module.exports=async ({appOutDir,packager})=>{
 const contents=path.join(appOutDir,packager.appInfo.productFilename+'.app','Contents');
 const deps=path.resolve(__dirname,'../../build/station-release-deps');
 const headers=process.env.STATION_NODE_HEADERS;
 if(!headers||!fs.existsSync(path.join(headers,'node_api.h')))throw Error('Set STATION_NODE_HEADERS to the pinned Node toolchain include/node directory.');
 for(const name of ['Sparkle.framework','Python3.framework']){
  execFileSync('/usr/bin/ditto',[path.join(deps,name),path.join(contents,'Frameworks',name)],{stdio:'inherit'});
 }
 // The addon and the framework share Contents/Frameworks. Electron and the
 // addon are signed with the same team; no library-validation bypass needed.
 execFileSync('xcrun',['clang++','-std=c++17','-arch','arm64','-mmacosx-version-min=13.0','-fobjc-arc','-fmodules',
  '-bundle','-undefined','dynamic_lookup','-I',headers,'-F',path.join(contents,'Frameworks'),'-framework','AppKit',
  '-framework','Sparkle','-Wl,-rpath,@loader_path',path.join(__dirname,'station-sparkle.mm'),
  '-o',path.join(contents,'Frameworks','StationSparkle.node')],{stdio:'inherit'});
};
