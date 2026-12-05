'use strict';
const {app,BrowserWindow,WebContentsView,ipcMain,dialog,protocol,net,Menu,clipboard,shell,nativeImage,safeStorage}=require('electron');
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {Store}=require('../core/store.cjs'),D=require('../core/domain.cjs'),A=require('../core/archive.cjs'),{renderSheet}=require('../core/sheet.cjs'),{headingFont}=require('./fonts.cjs');
const {startDesk}=require('../station/desk-runtime.cjs'),Link=require('../station/linked-project.cjs');
const {isDeepStrictEqual:equal}=require('node:util');

const {Diagnostics}=require('./diagnostics.cjs'),{openDraft}=require('./report-delivery.cjs');
const {CallSheetEmail}=require('./call-sheet-email.cjs');
const CalendarMoves=require('../web/calendar-moves.js'),TimeDisplay=require('../web/time-display.js');
const WeatherState=require('../web/weather-state.js'),Forecast=require('../core/weather.cjs');
const forecastRequests=new Map();
const ROOT=path.resolve(__dirname,'..');
const DESK_WEB=app.isPackaged?path.join(process.resourcesPath,'desk','web'):path.resolve(ROOT,'../desk/web');
let win,callView,desk,activeLink,font,logo,store,issueBusy=false,navBusy=false,sidebarWidth=212;
let placementReview,placementBusy=false;
let windowsUpdates,allowClose=false;
const windows=process.platform==='win32';
let collaboration,collabPanel=false,collabPlanningCommit,collabDailyBusy=false;
let presenceSharing=true,presencePanel=false,presenceSurface='planning';
const stationScript=(contents,expression,arg)=>contents.executeJavaScript(expression+'('+JSON.stringify(arg)+')');
const metadata=require('../package.json');
const inactiveUpdates={enabled:false,status:'disabled',reason:'Production Station is a local test build.',automatic:false};
const updateStatus=()=>windowsUpdates?.status()||inactiveUpdates;
protocol.registerSchemesAsPrivileged(['callsheet','production-station'].map(scheme=>({
 scheme,privileges:{standard:true,secure:true,supportFetchAPI:true,allowServiceWorkers:false,stream:true}
})));
// The test bundle uses one fixed application-owned profile. A dedicated
// package-time QA bundle uses its own ID and equally isolated profile.
const qa=metadata.stationQA===true||(!app.isPackaged&&process.env.STATION_COLLAB_QA==='1');
const collaborationBeta=metadata.stationCollaborationCloudflareQA===true;
const cloudflareTransport=collaborationBeta?require('../station/collab-cloudflare/client.cjs'):undefined;
const {createSession}=collaborationBeta?require('../station/collab-session.cjs'):{};
const {createProjectAdapter}=collaborationBeta?require('../station/collab-project.cjs'):{};
const {createCollabHistory}=collaborationBeta?require('../station/collab-history.cjs'):{};
const testSeat=qa&&/^[a-zA-Z0-9_-]{1,60}$/.test(process.env.STATION_QA_SEAT||'')?' '+process.env.STATION_QA_SEAT:'';
const vaultQa=collaborationBeta&&Boolean(testSeat)&&process.env.STATION_QA_BETA_VAULT==='1';
const qaSignalEndpoint=process.env.STATION_QA_SIGNAL_ENDPOINT;
const vaultLoopback=vaultQa&&process.env.STATION_QA_SIGNAL_LOOPBACK==='1'&&
 /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(qaSignalEndpoint||'');
const vaultCanary=vaultQa&&testSeat.startsWith(' live-vault-')&&process.env.STATION_QA_HOSTED_CANARY==='1'&&
 /^https:\/\/station-vault-canary-[a-f0-9]{12}\.relay-review\.example\.invalid\/?$/.test(qaSignalEndpoint||'');
const installQa=metadata.stationInstallEnrollmentQA===true;
const macCapacityQa=installQa&&metadata.stationMacCapacityQA===true;
const hostedQa=metadata.stationHostedEnrollmentQA===true;
const syncQa=metadata.stationProjectSyncQA===true;
if(syncQa&&(!qa||!collaborationBeta||hostedQa||!/^ sync-[a-f0-9]{12}-(host|guest)$/.test(testSeat)||
 process.env.STATION_QA_SIGNAL_LOOPBACK!=='1'||!/^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(qaSignalEndpoint||'')||
 process.env.STATION_QA_SIGNAL_STUN==='1')){
 process.stderr.write('Shared project sync requires a disposable loopback test seat.\n');
 process.exit(64);
}
const oneRoomQa=hostedQa&&metadata.stationOneRoomSignedQA===true;
const macOneRoom=oneRoomQa&&metadata.stationMacOneRoomQA===true;
const oneRoomRole=process.platform==='darwin'?(macOneRoom&&testSeat.endsWith('-guest')?'win':'mac'):windows&&!macOneRoom?'win':undefined;
const hostedEndpoint=hostedQa?require('../station/collab-cloudflare/hosted-qa-origin.cjs'):undefined;
const hostedSeat=oneRoomQa?Boolean(oneRoomRole)&&new RegExp('^ one-room-[a-f0-9]{12}-orchid-'+(oneRoomRole==='win'?'guest':'host')+'$').test(testSeat):
 /^ hosted-enroll-[a-f0-9]{12}-(orchid|cobalt)-(host|guest)$/.test(testSeat)&&
 process.env.STATION_QA_NATIVE_DRIVER==='1'&&process.env.STATION_QA_BACKGROUND==='1';
if(hostedQa&&(!vaultQa||!hostedSeat||
 oneRoomQa&&process.env.STATION_QA_NATIVE_DRIVER==='1'||
 (qaSignalEndpoint!==undefined&&qaSignalEndpoint!==hostedEndpoint)||
 process.env.STATION_QA_SIGNAL_LOOPBACK==='1'||process.env.STATION_QA_SIGNAL_STUN==='1')){
 process.stderr.write('The hosted canary build requires an isolated QA seat and its pinned HTTPS origin.\n');
 process.exit(64);
}
const installSeat=macCapacityQa?process.platform==='darwin'&&/^ install-enroll-[a-f0-9]{12}-(host|guest[1-5])$/.test(testSeat)&&
 process.env.STATION_QA_NATIVE_DRIVER!=='1':/^ install-enroll-[a-f0-9]{12}-(host|guest[1-4])$/.test(testSeat)&&
 process.env.STATION_QA_NATIVE_DRIVER==='1'&&process.env.STATION_QA_BACKGROUND==='1';
if(installQa&&(!vaultLoopback||!installSeat||
 process.env.STATION_QA_SIGNAL_STUN==='1')){
 process.stderr.write('The installation enrollment build requires a private local QA seat.\n');
 process.exit(64);
}
// Electron uses the application name to scope the macOS Safe Storage item.
app.setName(syncQa?'Production Station Sync QA'+testSeat:vaultQa?'Production Station Relay Vault QA'+testSeat:'Production Station');
const qaProfile=qa&&!collaborationBeta&&process.env.STATION_QA_PROFILE;
if(qaProfile&&!path.isAbsolute(qaProfile))throw Error('Use an absolute path for the synthetic QA profile.');
const profileName=collaborationBeta?'Production Station Cloudflare QA '+app.getVersion()+testSeat:
 qa?'Production Station QA'+(windows?'':' '+app.getVersion()):'Production Station';
const profile=qaProfile||path.join(app.getPath('appData'),profileName);
const nativeDriver=!oneRoomQa&&!macCapacityQa&&(vaultLoopback||vaultCanary||hostedQa)&&process.env.STATION_QA_NATIVE_DRIVER==='1'?
 require('../station/vault-native-driver.cjs').createNativeDriver({app,profile}):undefined;
if(windows)app.setAppUserModelId('org.squidproductions.productionstation.windows'+(collaborationBeta?'.cloudflare.qa':qa?'.qa':''));
fs.mkdirSync(profile,{recursive:true,mode:0o700});
app.setPath('userData',profile);
app.setAppLogsPath(path.join(profile,'logs'));
app.setPath('crashDumps',path.join(profile,'crash-dumps'));
const primaryInstance=app.requestSingleInstanceLock();if(!primaryInstance)app.quit();
const diagnostics=new Diagnostics({directory:path.join(profile,'diagnostics'),version:app.getVersion(),notify:state=>{if(win&&!win.isDestroyed())callView?.webContents.send('diagnostic-status',state);}});
if(primaryInstance){
 diagnostics.safe(()=>diagnostics.begin());
 // Monitoring does not suppress Node's fatal uncaught-exception behavior.
 process.on('uncaughtExceptionMonitor',error=>diagnostics.capture('main-uncaught-exception',error));
 process.on('unhandledRejection',error=>diagnostics.capture('main-unhandled-rejection',error));
 app.on('child-process-gone',(_,details)=>{if(['crashed','oom','abnormal-exit','integrity-failure'].includes(details.reason))diagnostics.capture('utility-crash',undefined,details);});
}
app.on('second-instance',()=>{if(win){win.show();win.focus();}});
const safeName=s=>String(s).replace(/[^a-zA-Z0-9_.-]+/g,'_').slice(0,120)||'CallSheet';
async function pdf(snapshot,{draftPreview=false}={}){
 const errors=D.printErrors(snapshot);if(!draftPreview&&errors.length)throw Error(errors.join('\n'));
 const output=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
 output.webContents.setWindowOpenHandler(()=>({action:'deny'}));output.webContents.on('will-navigate',e=>e.preventDefault());
 try{await output.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(renderSheet(snapshot,logo,font?fs.readFileSync(font).toString('base64'):'')));
  await output.webContents.executeJavaScript('document.fonts.ready.then(()=>true)');
  return await output.webContents.printToPDF({printBackground:true,preferCSSPageSize:true,displayHeaderFooter:true,headerTemplate:'<span></span>',footerTemplate:`<div style="font-family:Arial;font-size:8px;width:100%;text-align:center;color:#64555e">${safeName(snapshot.day.label)} / ${snapshot.revision?'R'+snapshot.revision.number:'DRAFT'} / <span class="pageNumber"></span> of <span class="totalPages"></span></div>`});
 }finally{output.destroy();}
}
async function saveFile(bytes,defaultPath,filter,beforeWrite){const r=await dialog.showSaveDialog(win,{defaultPath,filters:[filter]});if(r.canceled)return {canceled:true};beforeWrite?.();const target=r.filePath,tmp=target+'.'+D.id()+'.tmp';try{fs.writeFileSync(tmp,bytes,{flag:'wx',mode:0o600});fs.renameSync(tmp,target);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}return {path:target};}
const sheetEmail=new CallSheetEmail({
 getProject:id=>store.get(id),
 getRevision:(projectId,revisionId)=>store.revision(projectId,revisionId),
 printPDF:pdf,
 savePDF:(bytes,name,beforeWrite)=>saveFile(bytes,name,{name:'PDF document',extensions:['pdf']},beforeWrite),
 chooseFolder:async()=>{
  const result=await dialog.showOpenDialog(win,{title:'Export call sheet PNG pages',properties:['openDirectory','createDirectory']});
  return result.canceled?null:result.filePaths[0];
 },
 copy:text=>clipboard.writeText(text),
 filename:safeName,
 ...(windows?{
  mailClient:'windows',
  nativeOpen:async file=>!(await shell.openPath(file)),
  renderPNGs:require('../station/windows/pdf-pages.cjs').renderPNGs
 }:{})
});
const actions={
 bootstrap(){return {projects:[linkedSummary()],fontAvailable:!!font,version:app.getVersion(),dataDirectory:store.dir,updates:updateStatus(),diagnostics:diagnostics.status(),station:true};},
 diagnosticStatus:()=>diagnostics.status(),diagnosticDismiss:()=>diagnostics.dismiss(),
 diagnosticCapture:a=>{if(['renderer-error','renderer-unhandled-rejection'].includes(a.kind))diagnostics.capture(a.kind,a.error);return {recorded:true};},
 reportPreview:a=>diagnostics.preview(a),
 reportCopy:a=>{clipboard.writeText(diagnostics.draft(a.id).text);return {copied:true};},
 reportExport:a=>saveFile(Buffer.from(diagnostics.draft(a.id).text),'Script-Call-Bug-Report.txt',{name:'Reviewed bug report',extensions:['txt']}),
 reportMail:a=>openDraft(diagnostics.draft(a.id),{app,shell}),
 emailReview:a=>sheetEmail.review(a.projectId,a.dayId),
 emailCancel:a=>sheetEmail.cancel(a.token),
 emailCopy:a=>sheetEmail.copyReview(a.token,a.part),
 emailExport:a=>sheetEmail.export(a.token,a.format),
 emailOpen:a=>sheetEmail.open(a.token,a.format),
 updateStatus,
 updateCheck:()=>windowsUpdates?.check()||updateStatus(),
 updateDownload:()=>windowsUpdates?.download()||updateStatus(),
 updatePreferences:a=>windowsUpdates?.preferences(a.automatic)||updateStatus(),
 updateInstall:()=>windowsUpdates?.install()||updateStatus(),
 async chooseCompanyImage(a){store.get(a.projectId);const selected=await dialog.showOpenDialog(win,{properties:['openFile'],filters:[{name:'Company header image (PNG or JPEG)',extensions:['png','jpg','jpeg']}]});if(selected.canceled)return {canceled:true};const imageTools=require('../core/company-image.cjs'),fd=fs.openSync(selected.filePaths[0],'r');let bytes;try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>imageTools.MAX_INPUT)throw Error('Choose a regular PNG or JPEG file under 5 MB.');bytes=Buffer.alloc(stat.size);let n=0;while(n<bytes.length){const count=fs.readSync(fd,bytes,n,bytes.length-n,null);if(!count)throw Error('Image changed while reading.');n+=count;}}finally{fs.closeSync(fd);}imageTools.inspectInput(bytes);let image=nativeImage.createFromBuffer(bytes);if(image.isEmpty())throw Error('This image could not be decoded; choose a valid PNG or JPEG.');const size=image.getSize(),scale=Math.min(1,imageTools.MAX_SIDE/size.width,imageTools.MAX_SIDE/size.height);if(scale<1)image=image.resize({width:Math.max(1,Math.round(size.width*scale)),height:Math.max(1,Math.round(size.height*scale)),quality:'best'});let encoded=image.toPNG();while(encoded.length>imageTools.MAX_PNG&&Math.max(image.getSize().width,image.getSize().height)>128){const size=image.getSize();image=image.resize({width:Math.max(1,Math.floor(size.width*.75)),height:Math.max(1,Math.floor(size.height*.75)),quality:'best'});encoded=image.toPNG();}return {image:imageTools.encode(encoded,path.basename(selected.filePaths[0]))};},
 list:()=>[linkedSummary()],get:a=>store.get(a.id),
 save:a=>{const current=store.get(a.project.id);return store.save(Link.userSave(current.project,a.project),a.version);},
 reviewScenePlacement,commitScenePlacement,
 layoutPresets:()=>store.layoutPresets(),saveLayoutPreset:a=>store.saveLayoutPreset(a),
 recordChange:a=>{if(issueBusy)throw Error('Finish issuing before changing deleted records.');const project=store.get(a.projectId).project;
  const {entity,id}=a.command;
  if (['people','locations','scenes'].includes(entity)&&project[entity].some(record=>record.id===id&&record.sourceId===record.id)) throw Error('Manage shared records in Production Desk.');
  return store.changeRecord(a.projectId,a.version,a.command);},
 async resolveLocationCoordinates(a){
  const maps=require('../web/location-maps.js'),records=require('../web/record-recovery.js');
  const {places}=require('../web/production-details.js'),kind=a.kind??'shoot';
  if(!Object.hasOwn(places,kind))throw Error('Choose a location map.');
  const fields=places[kind];
  const activeLocation=project=>project.locations.find(loc=>loc.id===a.locationId&&!records.deleted(project,'locations',loc.id));
  const loc=activeLocation(store.get(a.projectId).project);
  if(!loc||loc[fields.link]!==a.url)throw Error('Location changed before lookup.');
  const expected=maps.capture(loc,fields);
  const found=await require('../core/map-coordinates.cjs').resolve(a.url);
  const current=activeLocation(store.get(a.projectId).project);
  if(!current||!equal(maps.capture(current,fields),expected))throw Error('Location changed during lookup.');
  return found;
 },
 async openLocationMap(a){if(!['shoot','parking','basecamp','hospital'].includes(a.kind))throw Error('Choose a location map.');const loc=store.get(a.projectId).project.locations.find(l=>l.id===a.locationId);if(!loc||require('../web/record-recovery.js').deleted(store.get(a.projectId).project,'locations',loc.id))throw Error('Location no longer exists or is deleted.');const fields=require('../web/production-details.js').places[a.kind];const url=require('../web/location-maps.js').openURL(loc[fields.link],loc[fields.address]||'');await shell.openExternal(url);return {opened:true};},
 async preview(a){
  const state=store.get(a.projectId),day=state.project.days.find(d=>d.id===a.dayId);
  if(!day)throw Error('Day not found.');
  const issued=day.lockedRevisionId?store.revision(a.projectId,day.lockedRevisionId):null;
  const r=issued?.snapshot||D.resolve(state.project,a.dayId);
  const result={display:{generalCall:r.values.generalCall,location:r.location?.name||'Required',zone:r.values.zone},
   review:D.review(state.project,a.dayId),solar:r.solar,lunch:r.lunch};
  if(a.pages)result.pdf=issued?.pdf||await pdf(r,{draftPreview:true});
  else result.html=renderSheet(r,logo,font?fs.readFileSync(font).toString('base64'):'');
  return result;
 },
 recovery:a=>{D.guard(a.project);const raw=JSON.stringify({format:'callsheet-recovery',schema:1,project:a.project},null,2);if(Buffer.byteLength(raw)>10*1024*1024)throw Error('Recovery copy exceeds 10 MB.');return saveFile(Buffer.from(raw),'CallSheet-Recovery.json',{name:'Unsaved recovery data',extensions:['json']});},
 review:a=>D.review(store.get(a.projectId).project,a.dayId),
 async issue(a){
  if(issueBusy)throw Error('An issue is already rendering.');issueBusy=true;try{
   const state=store.get(a.projectId);if(state.version!==a.version)throw Error('Save and review the latest changes first.');
   assertIssueInputs(state,a.dayId);const review=D.review(state.project,a.dayId);if(review.errors.length)throw Error(review.errors.join('\n'));if(review.warnings.length&&!a.acknowledgeWarnings)throw Error('Review and acknowledge the remaining warnings.');
   const day=state.project.days.find(d=>d.id===a.dayId);if(day.lockedRevisionId)throw Error('Create a new draft first.');
   const r=D.resolve(state.project,a.dayId),number=1+Math.max(0,...state.revisions.filter(r=>r.dayId===a.dayId).map(r=>r.number));r.revision={id:D.id(),number,issued:new Date().toISOString()};
   const bytes=await pdf(r);assertIssueInputs(state,a.dayId);return store.issue(a.projectId,a.dayId,a.version,r,bytes);
  }finally{issueBusy=false;}
 },
 revision:a=>{const r=store.revision(a.projectId,a.revisionId);return {id:r.id,number:r.number,issued:r.issued,hash:r.hash,html:renderSheet(r.snapshot,logo,font?fs.readFileSync(font).toString('base64'):'')};},
 async exportPDF(a){const s=store.get(a.projectId),day=s.project.days.find(d=>d.id===a.dayId);const rev=a.revisionId||day?.lockedRevisionId;const r=rev?store.revision(a.projectId,rev):null;const bytes=r?r.pdf:await pdf(D.resolve(s.project,a.dayId));return saveFile(bytes,safeName(s.project.title+'_'+(r?.snapshot.day||day).label+'_'+(r?'R'+r.number:'DRAFT'))+'.pdf',{name:'PDF document',extensions:['pdf']});},
 exportProject:a=>saveFile(A.exportArchive(store,a.projectId),safeName(store.get(a.projectId).project.title)+'.callsheet',{name:'Call Sheet project',extensions:['callsheet']}),
 backup:()=>({path:store.backup()}),
 async forecast(a){
  const state=store.get(a.projectId),r=D.resolve(state.project,a.dayId);
  if(r.day.lockedRevisionId)throw Error('Create a draft before refreshing weather.');
  const key=WeatherState.key(r.day,r.location,r.values.zone);
  if(a.context!==key)throw Error('The shooting date or location changed.');
  if(WeatherState.manual(r.weather)&&a.replaceManual!==true)throw Error('Manual weather is active.');
  const lookup=JSON.stringify([a.projectId,a.dayId,key,!!a.force]);
  if(!forecastRequests.has(lookup)){
   const request=Forecast.forecast(r,{consent:true,force:a.force===true}).finally(()=>forecastRequests.delete(lookup));
   forecastRequests.set(lookup,request);
  }
  return forecastRequests.get(lookup);
 }
};
function linkedSummary() {
 const active=store.get(activeLink);
 return {id:active.project.id,title:active.project.title,version:active.version,demo:active.project.demo};
}
function fromFrame(event,contents) {
 return contents&&event.sender===contents&&event.senderFrame===contents.mainFrame;
}
function protect(contents) {
 contents.setWindowOpenHandler(()=>({action:'deny'}));
 contents.on('will-navigate',event=>event.preventDefault());
 contents.on('will-frame-navigate',(event,details)=>{if(details?.isMainFrame)event.preventDefault();});
 contents.on('will-attach-webview',event=>event.preventDefault());
}
function assertIssueInputs(state,dayId) {
 const link=state.project.stationLink;
 const before=state.project.days.find(day=>day.id===dayId);
 const after=Link.projectSource(desk.read(link.projectId),link.scenarioId,desk.schedule).days.find(day=>day.id===dayId);
 if(!before||!after||before.stationSignature!==after.stationSignature)
  throw Error('The shooting schedule changed. Reopen Daily Sheet and review the new preview before issuing.');
}
function layoutCall() {
 if (!callView) return;
 const [width,height]=win.getContentSize();
 callView.setBounds({x:sidebarWidth,y:0,width:Math.max(1,width-sidebarWidth),height});
}
function setSidebarWidth(width) {
 if (Number.isInteger(width)&&width>=120&&width<=350) {sidebarWidth=width;layoutCall();}
}
async function leaveCall() {
 if (!callView||(!callView.getVisible()&&!collabPanel)) return;
 if (issueBusy||sheetEmail.busy||placementBusy) throw Error('Finish the call sheet action before switching views.');
 if (!await callView.webContents.executeJavaScript('window.StationCall.flushAndLeave()')) {
  throw Error('Close the open Script Call dialog or finish saving before switching views.');
 }
}
function resumeCall() {
 return callView?.getVisible() ? callView.webContents.executeJavaScript('window.StationCall.resume()').catch(()=>{}) : undefined;
}
function bindCallAvailabilityShortcuts(contents) {
 contents.on('before-input-event',(event,input)=>{
  const shortcut=windows?input.control&&!input.meta:input.meta&&!input.control;
  if(input.type!=='keyDown'||input.key.toLowerCase()!=='z'||!shortcut||input.alt)return;
  event.preventDefault();
  const action=input.shift?'redo':'undo';
  contents.executeJavaScript(`window.StationCall?.availabilityShortcut(${JSON.stringify(action)})===true`).catch(()=>false)
   .then(handled=>{if(!handled&&!contents.isDestroyed())contents[action]();});
 });
}
async function navigate(options) {
 if (navBusy||placementBusy||collabDailyBusy||collabPlanningCommit) throw Error('Finish the current action before opening another view.');
 const {view,projectId,scenarioId,dayId,width,theme}=options;
 const views=['daily','production','layout','revisions','settings'];
 if (view!=='planning'&&!views.includes(view)) throw Error('Unknown view.');
 navBusy=true;
 try {
  await leaveCall();
  collaboration?.presence(null);
  placementReview=undefined;
  if (view==='planning') {presenceSurface='planning';callView?.setVisible(false);return;}
  if (![projectId,scenarioId].every(value=>typeof value==='string'&&/^[a-zA-Z0-9_.-]{1,100}$/.test(value))) throw Error('Choose a saved production and scenario.');
  const incoming=Link.projectSource(desk.read(projectId),scenarioId,desk.schedule);
  if (dayId&&!incoming.days.some(day=>day.id===dayId)) throw Error('That shooting day no longer exists.');
  const exists=store.list().some(item=>item.id===incoming.id);
  if (exists) {
   const before=store.get(incoming.id), next=Link.reconcile(before.project,incoming);
   if (!equal(before.project,next)) store.save(next,before.version);
  } else store.create(incoming);
  const previous=activeLink;
  activeLink=incoming.id;
  try {
   if (!callView) {
    callView=new WebContentsView({webPreferences:{preload:path.join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,spellcheck:false}});
    callView.setVisible(false);
    win.contentView.addChildView(callView);
    protect(callView.webContents);
    bindCallAvailabilityShortcuts(callView.webContents);
    await callView.webContents.loadURL('callsheet://app/index.html');
   }
   await callView.webContents.executeJavaScript('window.StationCall.open('+JSON.stringify({view,dayId,theme:theme==='dark'?'dark':'light'})+')');
  } catch (error) {
   activeLink=previous;
   const failed=callView;
   callView=undefined;
   if (failed) {win.contentView.removeChildView(failed);failed.webContents.close();}
   throw error;
  }
  presenceSurface=view;
  setSidebarWidth(width);
  layoutCall();
  callView.setVisible(!collabPanel);
  if(collaboration){
   const state=await collaboration.request('status');
   callView.webContents.send('station:collaboration-state',(oneRoomQa||macCapacityQa)?{...state,invite:undefined}:state);
  }
  if(!collabPanel)callView.webContents.focus();
 } catch (error) {
  await resumeCall();
  throw error;
 } finally {navBusy=false;}
}
function planningCalendarReview({projectId,scenarioId,move}) {
 if (![projectId,scenarioId].every(value=>typeof value==='string'&&/^[a-zA-Z0-9_.-]{1,100}$/.test(value))) throw Error('Choose the active schedule.');
 const incoming=Link.projectSource(desk.read(projectId),scenarioId,desk.schedule);
 const saved=store.list().some(item=>item.id===incoming.id)?store.get(incoming.id).project:null;
 if (!move) return Link.scheduleStatus(saved,incoming);
 const project=Link.reconcile(saved,incoming);
 const source=project.days.find(day=>day.sourceId===move.key);
 if (!source) throw Error('The source shooting day was removed.');
 const command=move.kind==='scene'?{
  kind:'scene',id:source.id,targetId:project.days.find(day=>day.sourceId===move.target)?.id,
  rowId:source.schedule.find(row=>row.type==='scene'&&row.sourceId===move.scene)?.id
 }:{kind:'date',id:source.id,date:move.target};
 // The original planner refuses edits on issued days. Review the candidate
 // schedule on its private projection, and let reconciliation open a revision draft.
 if (move.kind==='scene') for (const day of project.days) day.lockedRevisionId=null;
 const {conflicts,unknown}=CalendarMoves.plan(project,command);
 return {conflicts,unknown};
}

function reviewScenePlacement({projectId,dayId,sceneId,version}){
 if(navBusy||placementBusy||issueBusy||sheetEmail.busy||!callView?.getVisible())throw Error('Finish the current action and return to Daily Sheet.');
 placementReview=undefined;
 const state=store.get(projectId);
 if(state.version!==version)throw Error('The call sheet changed. Reopen Daily Sheet to review the current schedule.');
 const {projectId:deskId,scenarioId}=state.project.stationLink;
 const saved=desk.read(deskId),candidate=D.clone(saved);
 const placement=desk.schedule.sceneDayPlacement(candidate,scenarioId,sceneId,dayId);
 const day=state.project.days.find(day=>day.id===dayId);
 if(!day||day.lockedRevisionId)throw Error('Open a draft for the selected day before placing a scene.');
 if(placement.from&&!desk.schedule.validShootingDate(day.date))throw Error('Set this shooting day’s date before moving a scheduled scene.');
 desk.schedule.placeStrip(placement.scenario,sceneId,placement.target);
 const draft=Link.reconcile(state.project,Link.projectSource(candidate,scenarioId,desk.schedule));
 const target=draft.days.find(day=>day.id===dayId),row=target.schedule.find(row=>row.type==='scene'&&row.sceneId===sceneId);
 if(!row)throw Error('The scene placement could not be reviewed.');
 const {scene,conflicts,unknown}=CalendarMoves.assess(draft,target,row);
 const stripConflicts=desk.schedule.unavailableElements(saved,[sceneId],target.date).map(name=>name+' is unavailable on '+target.date+'.');
 const origin=state.project.days.find(day=>day.id===placement.from);
 const token=D.id();
 placementReview={token,projectId,version,hash:D.hash(saved),
  command:{projectId:deskId,scenarioId,sceneId,dayId,expectedFrom:placement.from}};
 return {token,scene:CalendarMoves.sceneLabel(scene),target:CalendarMoves.dayLabel(target),
  from:origin?CalendarMoves.dayLabel(origin):null,issuedSource:!!origin?.lockedRevisionId,
  conflicts:[...new Set([...stripConflicts,...conflicts])],unknown};
}
async function commitScenePlacement({projectId,token}){
 if(placementBusy||navBusy||issueBusy||sheetEmail.busy||!callView?.getVisible())throw Error('Finish the current action and return to Daily Sheet.');
 const review=placementReview;
 if(!review||review.projectId!==projectId||token!==review.token)throw Error('Review the scene placement again.');
 placementReview=undefined;
 const state=store.get(projectId),cmd=review.command;
 if(state.version!==review.version||D.hash(desk.read(cmd.projectId))!==review.hash)throw Error('The schedule changed during review. Select the scene again.');
 placementBusy=true;
 try{
  const committed=await win.webContents.executeJavaScript('window.slateDesktop.placeCallSheetScene('+JSON.stringify(cmd)+')');
  if(!committed)throw Error('The scene placement was not saved to the shooting schedule.');
  const incoming=Link.projectSource(desk.read(cmd.projectId),cmd.scenarioId,desk.schedule);
  if(!incoming.days.find(day=>day.id===cmd.dayId)?.schedule.some(row=>row.type==='scene'&&row.sceneId===cmd.sceneId))
   throw Error('The scene placement was not saved to the shooting schedule.');
  const updated=Link.reconcile(state.project,incoming);
  return store.save(updated,state.version);
 }finally{placementBusy=false;}
}

function authorizeLinked(action,args) {
 if (!args||typeof args!=='object'||!activeLink) throw Error('Open a shared production first.');
 const id = args.projectId ?? args.project?.id ?? (action==='get' ? args.id : activeLink);
 if (id!==activeLink) throw Error('This call sheet belongs to a different production.');
}
async function prepareWindowsUpdate(){
 if(issueBusy||sheetEmail.busy||placementBusy||navBusy||!win||win.isDestroyed())throw Error('Finish the current action before installing.');
 win.setEnabled(false);
 try{
  await leaveCall();
  if(!await win.webContents.executeJavaScript('window.slateDesktop.prepareForUpdate()'))throw Error('Finish the open planning dialog or retry saving.');
  store.backup();
  const source=path.join(profile,'planning');
  const recovery=path.join(profile,'windows-update-recovery');
  const pending=recovery+'.pending';
  fs.rmSync(pending,{recursive:true,force:true});
  fs.cpSync(source,pending,{recursive:true,errorOnExist:true,force:false});
  fs.rmSync(recovery,{recursive:true,force:true});
  fs.renameSync(pending,recovery);
 }catch(error){
  win.setEnabled(true);
  await resumeCall();
  throw error;
 }
 return installed=>{
  if(installed){allowClose=true;app.quit();}
  else{win.setEnabled(true);resumeCall();}
 };
}

function setupCollaboration() {
 if(!collaborationBeta) return;
 const admissionDiagnostics=process.platform==='darwin'&&(macOneRoom||macCapacityQa)&&
  metadata.stationAdmissionDiagnostics===true&&process.env.STATION_QA_ADMISSION_DIAGNOSTICS==='1';
 const trace=(admissionDiagnostics||((hostedQa&&!oneRoomQa||macCapacityQa)&&process.env.STATION_QA_CONNECTION_TRACE==='1'))?
  require('../station/collab-cloudflare/qa-connection-trace.cjs').createConnectionTrace(profile,{admission:admissionDiagnostics}):undefined;
 if(trace){
  const {powerMonitor}=require('electron');
  trace('process_started');
  powerMonitor.on('suspend',()=>trace('process_suspended'));
  powerMonitor.on('resume',()=>trace('process_resumed'));
  app.once('before-quit',()=>trace('process_stopping'));
 }
 const qaLoopback=!!testSeat&&process.env.STATION_QA_SIGNAL_LOOPBACK==='1';
 const endpoint=hostedEndpoint??process.env.STATION_QA_SIGNAL_ENDPOINT;
 const betaReceipt=qaLoopback&&process.env.STATION_QA_BETA_RECEIPT;
 const deviceVault=vaultLoopback||vaultCanary||hostedQa?
  require('../station/collab-cloudflare/device-vault.cjs').createDeviceVault({
   profile,safeStorage,endpoint,loopback:vaultLoopback,autoEnroll:installQa||hostedQa
  }):undefined;
 const oneRoomGate=oneRoomQa?require('../station/one-room-qa/desktop-gate.cjs').createDesktopGate({
  pinFile:process.env.STATION_QA_ONE_ROOM_PIN,releaseFile:process.env.STATION_QA_ONE_ROOM_RELEASE,
  operator:process.env.STATION_QA_ONE_ROOM_OPERATOR,profile,role:oneRoomRole,deviceVault,
 }):undefined;
 const transport=oneRoomGate?{
  startHost:options=>{oneRoomGate.checkNetwork('start');return cloudflareTransport.startHost(options);},
  joinHost:options=>{oneRoomGate.checkNetwork('join');return cloudflareTransport.joinHost(options);},
 }:cloudflareTransport;
 const createRtc=require('../station/collab-cloudflare/rtc.cjs').createRtc;
 const reviewStore=createCollabHistory({
  db:store.db,legacyDirectory:path.join(profile,'collaboration'),planningReceipts:desk.collaborationReceipts
 });
 const sharedFiles=syncQa?require('../station/collab-project-sync-files.cjs'):undefined;
 const projectSync=syncQa?{
  cache:require('../station/collab-project-sync-cache.cjs').createProjectSyncCache({profile,safeStorage}),
  selection:()=>sharedFiles.createSharedFileSelection({privateDirectory:app.getPath('appData')}),
  async choose() {
   const selected=await dialog.showOpenDialog(win,{title:'Choose a file to share with this session',properties:['openFile']});
   if(!selected.canceled)return selected.filePaths[0];
  },
  saveCopy:(name,bytes)=>sharedFiles.saveSharedFileCopy({name,bytes,directory:app.getPath('downloads'),
   showSaveDialog:options=>dialog.showSaveDialog(win,options)}),
 }:undefined;
 const controller=createSession({
  transport,
  projectSync,
  transportOptions:{
   trace,admissionTrace:admissionDiagnostics?trace:undefined,
   endpoint,admission:hostedQa?undefined:process.env.STATION_QA_SIGNAL_ADMISSION,loopback:qaLoopback,
   deviceAuthorization:vaultQa?(deviceVault?.authorize||(()=>{throw Error('Online setup is unavailable in this test profile.');})):
    betaReceipt?require('../station/collab-cloudflare/beta-device.cjs').betaDeviceAuthorization({
    endpoint,loopback:qaLoopback,privateKey:process.env.STATION_QA_BETA_PRIVATE_KEY,receipt:betaReceipt,
   }):undefined,
   stunServers:testSeat&&process.env.STATION_QA_SIGNAL_STUN==='1'?[{urls:'stun:stun.cloudflare.com:3478'}]:[],
   fallback:true,
   createRtc:testSeat&&process.env.STATION_QA_FORCE_FALLBACK==='1'?
    ()=>{throw Error('Direct address discovery is disabled for this synthetic test.');}:
    options=>createRtc({...options,iceTransportPolicy:(qaLoopback||vaultCanary||hostedQa)&&process.env.STATION_QA_BLOCK_DIRECT_ICE==='1'?'relay':'all'}),
  },
  notifyPresence:packet=>{
   if(!win.isDestroyed())win.webContents.send('station:collaboration-presence',packet);
   if(callView&&!callView.webContents.isDestroyed())callView.webContents.send('station:collaboration-presence',packet);
  },
  notify:state=>{
   oneRoomGate?.observeMode(state.mode);
   if(!win.isDestroyed()) win.webContents.send('station:collaboration-state',state);
   if(callView&&!callView.webContents.isDestroyed()) callView.webContents.send('station:collaboration-state',(oneRoomQa||macCapacityQa)?{...state,invite:undefined}:state);
  },
  readHistory:reviewStore.read,saveHistory:reviewStore.save,
  async project(projectId) {
   if(!/^[a-zA-Z0-9_.-]{1,100}$/.test(projectId||'')) throw Error('Open a saved production before hosting.');
   const context=await win.webContents.executeJavaScript('window.slateDesktop.collaborationContext()');
   if(context.projectId!==projectId) throw Error('The active production changed. Open Host Session again.');
   const source=desk.read(projectId), {scenarioId}=context, history=reviewStore.read(projectId);
   const fields=await import(pathToFileURL(path.join(DESK_WEB,'station-collab-fields.mjs')).href);
   const pdfLib=require(path.join(DESK_WEB,'vendor','pdf-lib','dist','pdf-lib.min.js'));
   const adapter=createProjectAdapter({desk,store,fields,pdfLib,profile,projectId,scenarioId,history,
    projectScriptPages:(digest,count,includePreview)=>stationScript(win.webContents,'window.slateDesktop.collaborationPages',{digest,count,includePreview}),
    dailySave:reviewStore.saveDaily,
    async planningApply(command,signal,prepareDecision) {
     if(collabPlanningCommit||navBusy||placementBusy||collabDailyBusy) throw Error('Finish the current planning action.');
     const {operationId,target,baseline,value,resolution,restore,markId}=command;
     let pending;
     async function commit() {
      signal.throwIfAborted();
      const {workspace,revision}=desk.collaborationWorkspace();
      const owner=workspace.projects.find(row=>row.id===projectId);
      if(!owner||workspace.activeProject!==projectId||
        !equal(fields.planningField(owner,scenarioId,target).baseline,baseline))
       throw Error('The approved field changed. Review it again.');
      const undo=fields.applyPlanningField(owner,scenarioId,target,value,{resolution,restore,markId});
      const next=fields.planningField(owner,scenarioId,target);
      const result={version:D.hash(next.baseline),value:next.value,restore:undo};
      const receipt={projectId,operationId,record:prepareDecision(result),restore:undo};
      const saved=await desk.commitCollaboration({workspace,revision,receipt,folded:reviewStore.foldedPlanning(projectId)});
      return {workspace:saved.workspace,revision:saved.revision,result};
     }
     collabPlanningCommit={id:operationId,run:()=>pending??=commit()};
     try {
      try {
       await stationScript(win.webContents,'window.slateDesktop.applyCollaboration',{projectId,scenarioId,operationId});
      } catch(error) {
       if(!pending) throw error;
      }
      if(!pending) throw Error('The collaboration decision was not sent to the workspace.');
      return (await pending).result;
     }
     finally {collabPlanningCommit=undefined;}
    },
    async dailyPrepare(linkedId) {
     if(activeLink!==linkedId||!callView) return ()=>{};
     collabDailyBusy=true;
     const contents=callView.webContents;
     try {
      if(!await contents.executeJavaScript('window.StationCall.prepareCollaboration()'))
       throw Error('Finish the open Daily Sheet dialog before approving this change.');
      return async()=>{collabDailyBusy=false;await contents.executeJavaScript('window.StationCall.resumeCollaboration()').catch(()=>{});};
     } catch(error) {collabDailyBusy=false;throw error;}
    },
    async dailyRefresh(linkedId,state) {
     if(activeLink===linkedId&&callView) await stationScript(callView.webContents,'window.StationCall.refreshCollaboration',state);
    },
    busy:()=>issueBusy||navBusy||placementBusy||sheetEmail.busy
   });
   return {projectId,scenarioId,title:String(source.project||source.name||'Shared production').slice(0,200),adapter,history};
  }
 });
 collaboration=controller;
 ipcMain.handle('station:collaboration',async(event,action,data)=>{
  const fromPlanning=fromFrame(event,win.webContents),fromDaily=fromFrame(event,callView?.webContents);
  if(!(fromPlanning||fromDaily)||typeof action!=='string'||!data||typeof data!=='object')
   throw Error('Unsupported collaboration request.');
  if(fromDaily&&!(data.localEditor&&['acquireField','renewField','releaseField','approveSuggestion','declineSuggestion','refreshSuggestion','revertSuggestion'].includes(action)))
   throw Error('Open Host/Join Session in the sidebar.');
  if(action==='prepareDevicePairing'||action==='completeDevicePairing'){
   if(!fromPlanning||!deviceVault||installQa&&(!macCapacityQa||action!=='prepareDevicePairing')||hostedQa&&action!=='prepareDevicePairing')
    throw Error('Manual online setup is unavailable in this profile.');
   return action==='prepareDevicePairing'?deviceVault.prepare():deviceVault.complete(data.eligibility);
  }
  if(oneRoomGate&&(action==='start'||action==='join')){
   const cutoff=await oneRoomGate.authorize(action);
   const closeAction=action==='start'?'end':'leave';
   const cleanup=setTimeout(()=>{void controller.request(closeAction).catch(()=>{});},Math.max(0,cutoff-Date.now()));
   cleanup.unref();
   try{return await controller.request(action,data);}
   catch(error){clearTimeout(cleanup);oneRoomGate.cancelOpening();throw error;}
  }
  return controller.request(action,data,fromDaily?'daily':'planning');
 });
 ipcMain.on('station:collaboration-workspace',(event,key)=>{
  if(fromFrame(event,win.webContents))controller.workspace(key);
 });
 ipcMain.on('station:collaboration-presence',(event,packet)=>{
  const daily=fromFrame(event,callView?.webContents)&&callView.getVisible()&&presenceSurface==='daily';
  const planning=fromFrame(event,win.webContents)&&presenceSurface==='planning';
  if(presencePanel||navBusy||!(daily||planning))return;
  const allowed=daily?!packet?.view||packet.view==='daily':packet?.view!=='daily';
  if(planning&&packet?.view==='daily'&&!callView?.getVisible()&&controller.isGuest()){
   controller.presence(presenceSharing?packet:{view:'daily'});return;
  }
  if(allowed)controller.presence(presenceSharing?packet:{view:packet?.view});
 });
 ipcMain.on('station:collaboration-presence-preference',(event,enabled)=>{
  if(!fromFrame(event,win.webContents)||typeof enabled!=='boolean')return;
  presenceSharing=enabled;
  if(!enabled)controller.presence(null);
 });
 ipcMain.handle('station:collaboration-script',(event,digest)=>{
  if(!fromFrame(event,win.webContents)||typeof digest!=='string')throw Error('Unsupported script request.');
  return controller.loadScript(digest);
 });
 ipcMain.handle('station:collaboration-copy',(event,text)=>{
  if(oneRoomQa||macCapacityQa||!fromFrame(event,win.webContents)||typeof text!=='string'||text.length!==8||
     !(/^[0-9A-HJKMNP-TV-Z]{8}$/).test(text))throw Error('Unsupported clipboard request.');
  clipboard.writeText(text);
 });
 ipcMain.handle('station:collaboration-panel',(event,visible)=>{
  if(!fromFrame(event,win.webContents)||typeof visible!=='boolean')throw Error('Unsupported panel request.');
  presencePanel=visible;
  if(visible)controller.presence(null);
  if(visible&&!collabPanel&&callView?.getVisible()) {
   collabPanel=true;
   callView.setVisible(false);
   win.webContents.focus();
  } else if(!visible&&collabPanel) {
   collabPanel=false;
   callView?.setVisible(true);
  }
 });
 ipcMain.handle('station:collaboration-commit',async(event,id)=>{
  if(!fromFrame(event,win.webContents)||!collabPlanningCommit||collabPlanningCommit.id!==id)
   throw Error('This approval is unavailable.');
  const {workspace,revision}=await collabPlanningCommit.run();
  return {workspace,revision};
 });
 ipcMain.on('station:collaboration-project',(event,projectId,scenarioId)=>{
  if(fromFrame(event,win.webContents)&&typeof projectId==='string'&&typeof scenarioId==='string')
   controller.changed(projectId,scenarioId);
 });
}

app.whenReady().then(async()=>{
 if (!primaryInstance) return;
 await nativeDriver?.stage('electron-ready');
 store=new Store(path.join(profile,'call-sheets'));store.backup();
 font=headingFont();
 logo='data:image/png;base64,'+fs.readFileSync(path.join(ROOT,'web/assets/SP_PURPLE.png')).toString('base64');
 desk=await startDesk({protocol,profile,packaged:app.isPackaged});
 await nativeDriver?.stage('desk-ready');
 protocol.handle('callsheet',request=>{
  const url=new URL(request.url), relative=url.pathname.slice(1)||'index.html';
  if (url.hostname!=='app'||request.method!=='GET'||!/^[-\w./]+$/.test(relative)||relative.split('/').some(x=>x.startsWith('.'))) return new Response('Not found',{status:404});
  if (relative==='fonts/heading.otf') return font?net.fetch(pathToFileURL(font).href):new Response('',{status:404});
  if (/^vendor\/pdfjs\/(?:standard_fonts|cmaps)\/[\w.-]+$/.test(relative)) {
   return net.fetch(pathToFileURL(path.join(DESK_WEB,relative)).href);
  }
  if (['station-calendar.js','station-calendar.css','station-time-display.js','station-dialog.js','station-collab-editor.js','station-collab-presence.js','station-collaboration.css','vendor/pdfjs/legacy/build/pdf.min.mjs','vendor/pdfjs/legacy/build/pdf.worker.min.mjs'].includes(relative)) {
   return net.fetch(pathToFileURL(path.join(DESK_WEB,relative)).href);
  }
  return net.fetch(pathToFileURL(path.join(ROOT,'web',relative)).href);
 });
 win=new BrowserWindow({width:1460,height:960,minWidth:1050,minHeight:690,title:collaborationBeta?'Production Station Collaboration QA':'Production Station',
  autoHideMenuBar:windows,show:oneRoomQa||macCapacityQa||!qa||process.env.STATION_QA_BACKGROUND!=='1',backgroundColor:'#a11334',webPreferences:{preload:path.join(ROOT,'station','desk-preload.cjs'),additionalArguments:collaborationBeta?['--station-collaboration-beta',...((oneRoomQa||macCapacityQa)?['--station-one-room-qa']:[])]:[],sandbox:true,contextIsolation:true,nodeIntegration:false,spellcheck:false}});
 protect(win.webContents);
 setupCollaboration();
 win.webContents.session.webRequest.onBeforeRequest((details,callback)=>{
  callback({cancel:/^https?:/.test(details.url)});
 });
 win.webContents.session.on('will-download',(event,item,contents)=>{
  if (contents!==win.webContents||!/^production-station:\/\/desk\/api\/download\/[a-f0-9]{32}$/.test(item.getURL())) event.preventDefault();
 });
 ipcMain.handle('station:navigate',(event,options)=>{
  if (!fromFrame(event,win.webContents)||!options||typeof options!=='object') throw Error('Unsupported request.');
  return navigate(options);
 });
 ipcMain.handle('station:calendar-review',(event,options)=>{
  if (!fromFrame(event,win.webContents)||callView?.getVisible()||!options||typeof options!=='object') throw Error('Open the planning schedule first.');
  return planningCalendarReview(options);
 });
 ipcMain.handle('station:time-display',(event,options)=>{
  if (!fromFrame(event,win.webContents)||callView?.getVisible()||!options||typeof options!=='object') throw Error('Open planning first.');
  const {projectId,scenarioId}=options,source=desk.read(projectId);
  if(!source.stripboards.some(scenario=>scenario.id===scenarioId))throw Error('Choose the active schedule.');
  const id=Link.linkedId(projectId,scenarioId);
  if(!store.list().some(project=>project.id===id))return '24';
  const {project}=store.get(id);
  return TimeDisplay.mode(project,project.days[0]);
 });
 ipcMain.on('station:resize',(event,width)=>{if(fromFrame(event,win.webContents))setSidebarWidth(width);});
 ipcMain.handle('station:print',async event=>{
  if (!fromFrame(event,win.webContents)||callView?.getVisible()) throw Error('Open the planning report first.');
  const bytes=await win.webContents.printToPDF({printBackground:true});
  return saveFile(bytes,'Production Station Report.pdf',{name:'PDF document',extensions:['pdf']});
 });
 ipcMain.handle('callsheet',async(event,action,args)=>{
  if (!fromFrame(event,callView?.webContents)||!Object.hasOwn(actions,action)) throw Error('Unsupported request.');
  authorizeLinked(action,args);
  if((placementBusy||collabDailyBusy&&action!=='save')&&['save','issue','recordChange'].includes(action))throw Error('Finish placing the scene before saving changes.');
  try {return await actions[action](args);}
  catch(error) {
   if (!action.startsWith('report')&&!action.startsWith('diagnostic')&&!action.startsWith('email')&&
       (error?.code||error instanceof TypeError||error instanceof RangeError||error instanceof ReferenceError||error instanceof SyntaxError)) diagnostics.capture('operation-failure',error);
   throw error;
  }
 });
 win.on('resize',layoutCall);
 let closing=false;
 win.on('close',event=>{
  if (allowClose) return;
  event.preventDefault();
  if (closing) return;
  closing=true;
  (async()=>{
   await leaveCall();
   const ready=await win.webContents.executeJavaScript('window.slateDesktop ? window.slateDesktop.prepareForUpdate() : true');
   if (!ready) throw Error('Finish the open planning dialog or retry saving.');
   collaboration?.close();
   allowClose=true;win.close();
  })().catch(async error=>{await resumeCall();await dialog.showMessageBox(win,{type:'warning',message:error.message});}).finally(()=>{closing=false;});
 });
 win.on('closed',()=>{if(callView&&!callView.webContents.isDestroyed())callView.webContents.close();});
 const applicationMenu=windows?{label:'Production Station',submenu:[{role:'quit'}]}:{role:'appMenu'};
 Menu.setApplicationMenu(Menu.buildFromTemplate([applicationMenu,{role:'editMenu'},{role:'windowMenu'}]));
 await win.loadURL('production-station://desk/');
 await nativeDriver?.stage('planning-loaded');
 if(nativeDriver)await nativeDriver.run(win);
 if(windows&&app.isPackaged&&metadata.stationWindowsUpdate){
  const {WindowsUpdates}=require('../station/windows/updater.cjs');
  windowsUpdates=new WindowsUpdates({
   app,config:metadata.stationWindowsUpdate,prepareInstall:prepareWindowsUpdate,
   installerWindow:()=>win.getNativeWindowHandle().readBigInt64LE().toString(),
   notify:state=>{if(callView&&!callView.webContents.isDestroyed())callView.webContents.send('update-status',state);}
  });
  windowsUpdates.start();
 }
}).catch(error=>{diagnostics.capture('startup-failure',error);dialog.showErrorBox('Production Station could not start',error.message);app.quit();});
app.on('window-all-closed',()=>app.quit());
app.on('will-quit',()=>{collaboration?.close();windowsUpdates?.close();sheetEmail.close();desk?.stop();if(store)store.close();if(primaryInstance)diagnostics.clean();});
