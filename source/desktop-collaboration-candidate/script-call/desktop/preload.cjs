'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('CallSheet',{request:(action,args={})=>ipcRenderer.invoke('callsheet',action,args),onUpdates:cb=>ipcRenderer.on('update-status',(_,state)=>cb(state)),onOpenLayout:cb=>ipcRenderer.on('open-layout',()=>cb()),onCheckUpdates:cb=>ipcRenderer.on('check-updates',()=>cb()),onSave:cb=>ipcRenderer.on('menu-save',()=>cb()),onBeforeClose:cb=>ipcRenderer.on('before-close',()=>cb()),closeReady:()=>ipcRenderer.send('close-ready')});
contextBridge.exposeInMainWorld('ScriptCallReports',{onOpen:cb=>ipcRenderer.on('report-bug',()=>cb()),onStatus:cb=>ipcRenderer.on('diagnostic-status',(_,state)=>cb(state))});
contextBridge.exposeInMainWorld('StationCollaborationEditor',{
  request:(action,data)=>ipcRenderer.invoke('station:collaboration',action,{...data,localEditor:true}),
  presence:packet=>ipcRenderer.send('station:collaboration-presence',packet),
  onPresence:callback=>ipcRenderer.on('station:collaboration-presence',(_,packet)=>callback(packet)),
  onState:callback=>ipcRenderer.on('station:collaboration-state',(_,state)=>callback(state))
});
