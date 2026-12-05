'use strict';

const {contextBridge,ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('Station',{
  platform:process.platform,
  navigate:options=>ipcRenderer.invoke('station:navigate',options),
  resize:width=>ipcRenderer.send('station:resize',width),
  timeDisplay:options=>ipcRenderer.invoke('station:time-display',options),
  calendarReview:options=>ipcRenderer.invoke('station:calendar-review',options),
  print:()=>ipcRenderer.invoke('station:print')
});

if(process.argv.includes('--station-collaboration-beta'))contextBridge.exposeInMainWorld('stationCollaboration',{
  request:(action,data={})=>ipcRenderer.invoke('station:collaboration',action,data),
  inviteDisplayOnly:process.argv.includes('--station-one-room-qa'),
  copy:text=>ipcRenderer.invoke('station:collaboration-copy',text),
  script:digest=>ipcRenderer.invoke('station:collaboration-script',digest),
  panelVisible:visible=>ipcRenderer.invoke('station:collaboration-panel',visible),
  commit:id=>ipcRenderer.invoke('station:collaboration-commit',id),
  activeProject:(projectId,scenarioId)=>ipcRenderer.send('station:collaboration-project',projectId,scenarioId),
  workspace:key=>ipcRenderer.send('station:collaboration-workspace',key),
  presence:packet=>ipcRenderer.send('station:collaboration-presence',packet),
  sharePresence:enabled=>ipcRenderer.send('station:collaboration-presence-preference',enabled),
  onPresence:callback=>ipcRenderer.on('station:collaboration-presence',(_,packet)=>callback(packet)),
  onState:callback=>{
    const receive=(_,state)=>callback(state);
    ipcRenderer.on('station:collaboration-state',receive);
    return ()=>ipcRenderer.removeListener('station:collaboration-state',receive);
  }
});
