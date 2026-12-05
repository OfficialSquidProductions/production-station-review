'use strict';

const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

const windows=process.platform==='win32';
const version=process.env.STATION_VERIFY_VERSION||
 (windows?'0.2.5':require('./electron-builder.json').extraMetadata.version);
const executablePath=path.resolve(process.env.STATION_VERIFY_EXECUTABLE||(
 windows?'../build/windows-qa/win-unpacked/Production Station QA.exe':'../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station'
));
const root=process.env.STATION_VERIFY_PROFILE_ROOT||fs.mkdtempSync(path.join(os.tmpdir(),'station-qa-'));
const profile=process.env.STATION_VERIFY_PROFILE||path.resolve(root,'Production Station QA '+version);
const env={...process.env,STATION_QA_BACKGROUND:windows?'0':'1',STATION_QA_PROFILE:profile};
const modifier=windows?'Control':'Meta';

module.exports={windows,version,executablePath,profile,env,modifier};
