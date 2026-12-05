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
