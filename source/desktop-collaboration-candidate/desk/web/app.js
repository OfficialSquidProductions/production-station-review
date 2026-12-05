import {scenicProject} from './scenic-project.mjs';
import {dayIds, shootingDates, moveShootingDay, isDayOff, validShootingDate, monthGrid, shiftMonth, removeFromScenario, placeStrip, sceneDayPlacement, unavailableElements} from './station-schedule.mjs';
import {createStripDrag} from './strip-drag.js';
import {createScriptPDF} from './script-pdf.js';
import {mergeProductions,loadScriptIntoProduction} from './project-file.js';
import {breakdownCSV} from './breakdown-csv.js';
import {STRIP_PALETTE, validStripColor, stripTextColor, applyStripColors} from './strip-colors.js';
import {createShotDesk} from './shots.js';
import {repairShotAssociations} from './shot-identifiers.js';
import {createLinedDesk,removeCoverage,clearCoverageScene} from './lined-script.js';
import {nativeAPI, nativePrint} from './native-platform.js';
import {resolveMacStoreExport} from './mac-store-exports.js';
import {isEditing} from './lined-shortcuts.js';
import {createAppSettings} from './settings.js';
import {createElementActions} from './element-actions.js';
import './station-collab-editor.js';
import {createGuestWorkspace} from './station-collab-workspace.js';
const isIPadApp = !!window.webkit?.messageHandlers?.scheduler;
if (window.productionDeskWindows) window.print = () => window.productionDeskWindows.print();
const savedLabel = '✓ Saved';
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
if (window.productionDeskWindows) {
  $('#undo').title = 'Undo (Ctrl+Z)';
  $('#redo').title = 'Redo (Ctrl+Shift+Z)';
}
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const id = () => crypto.randomUUID();
const stamp = () => new Date().toISOString();
const clone = value => structuredClone(value);
let workspace, project, selected, view = 'workspace', report = 'oneline', scenarioIndex = 0;
let stationView = '', stationBusy = false, calendarMonth = '', planningClock = '24';
const collapsedDays = new Set(), holdingQueries = new Map();
const sceneNumberOrder = new Intl.Collator('en',{numeric:true,sensitivity:'base'});
const boardScope = () => project.id + ':' + activeScenario()?.id;
const Calendar = window.StationCalendar;
const {weekdays: weekdayNames, monthLabel} = Calendar;
let titlePending = false, saveMessage = 'Loading local files…', textPage = null;
let history = [], future = [], revision = 0, savedRevision = 0, saving = false, saveTimer;
let workspaceTag, workspaceConflict = false;
let search = '', elementSearch = '', elementCategory = '', toastTimer;
let editorReady;
// The desktop window asks for a disk flush before quitting.
window.slateDesktop = {undoEdit:forward=>{
  const target=document.activeElement;
  if(isEditing(target)){if(target?.isContentEditable||/INPUT|TEXTAREA/.test(target?.tagName))document.execCommand(forward?'redo':'undo');return;}
  if(!document.querySelector('dialog[open]'))undo(!!forward);
},ready:new Promise(resolve=>{editorReady=resolve;}), importScript:()=>importModal(), saveAs:()=>saveProjectFile('files'), importProjectFile:file=>importProjectFile(file), print:()=>action('print'), prepareForUpdate:async()=>{
  // Dialog drafts are committed only by their Save/Add action. Leave them intact.
  if($('#modal').open||applyingCollaboration)return false;
  return await window.slateDesktop.flush();
}, flush:async()=>{
  commitProductionTitle();
  clearTimeout(saveTimer);
  const deadline=Date.now()+15000;
  while(saving && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
  if(saving)return false;
  await save();
  while(saving && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
  return !workspaceConflict&&savedRevision===revision;
}};

window.slateDesktop.placeCallSheetScene=async ({projectId,scenarioId,sceneId,dayId,expectedFrom})=>{
  if(stationView!=='daily'||stationBusy||project?.id!==projectId||activeScenario()?.id!==scenarioId)
    throw Error('Return to the selected shooting day before placing this scene.');
  if(!await window.slateDesktop.flush())throw Error('Save the stripboard before placing this scene.');
  const {scenario,target,from}=sceneDayPlacement(project,scenarioId,sceneId,dayId);
  if(from!==expectedFrom)throw Error('The scene placement changed. Review it again.');
  const before=historySnapshot(),undoStack=history.slice(),redoStack=future;
  mutate(()=>placeStrip(scenario,sceneId,target));
  if(await window.slateDesktop.flush())return true;
  workspace=before;
  history=undoStack;future=redoStack;
  useProject();mark();render();updateUndo();
  await window.slateDesktop.flush();
  throw Error('The placement could not be saved. Check the shooting schedule before retrying.');
};

let applyingCollaboration=false, guestState, guestWorkspace;
window.slateDesktop.collaborationPages=async({digest,count,includePreview})=>{
  if(!/^[a-f0-9]{64}$/.test(digest)||!Number.isInteger(count)||count<0||count>200||
    project._linedScript?.activePdf!==digest) throw Error('Choose the active script revision before hosting.');
  const lib=await import('./vendor/pdfjs/legacy/build/pdf.min.mjs');
  lib.GlobalWorkerOptions.workerSrc='/vendor/pdfjs/legacy/build/pdf.worker.min.mjs';
  const response=await fetch('/api/pdf/'+digest);
  if(!response.ok) throw Error('The original script pages are unavailable.');
  const task=lib.getDocument({data:new Uint8Array(await response.arrayBuffer()),isEvalSupported:false,useWasm:false,
    cMapUrl:'/vendor/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/vendor/pdfjs/standard_fonts/'});
  try {
    const document=await task.promise;
    const text=[], preview=[];
    const canvas=includePreview?window.document.createElement('canvas'):undefined;
    let previewBytes=0, previewAvailable=!!canvas;
    for(let page=1;page<=count;page++){
      const source=await document.getPage(page), content=await source.getTextContent();
      text.push(content.items.map(item=>item.str+(item.hasEOL?'\n':' ')).join('').trim().slice(0,1400));
      if(previewAvailable){
        try {
          const size=source.getViewport({scale:1});
          if(!Number.isFinite(size.width)||!Number.isFinite(size.height)||size.width<1||size.height<1||Math.max(size.width,size.height)>10000)
            throw Error('Unsupported collaboration preview page size.');
          const viewport=source.getViewport({scale:Math.min(1,900/Math.max(size.width,size.height))});
          canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
          await source.render({canvas,canvasContext:canvas.getContext('2d',{alpha:false}),viewport,
            annotationMode:lib.AnnotationMode.DISABLE,background:'#ffffff'}).promise;
          const jpeg=canvas.toDataURL('image/jpeg',.58).slice('data:image/jpeg;base64,'.length);
          previewBytes+=Math.ceil(jpeg.length*3/4);
          if(!jpeg||previewBytes>1700000) throw Error('Collaboration preview exceeds its byte limit.');
          preview.push({width:size.width,height:size.height,jpeg});
        } catch {
          previewAvailable=false;
          preview.length=0;
        }
      }
      source.cleanup();
    }
    return {text,preview:previewAvailable?preview:undefined};
  } finally {await task.destroy();}
};
window.slateDesktop.collaborationContext=async()=>{
  if(!project||!activeScenario()||!await window.slateDesktop.flush()) throw Error('Save the active production before hosting.');
  return {projectId:project.id,scenarioId:activeScenario().id};
};
window.slateDesktop.applyCollaboration=async command=>{
  if(applyingCollaboration||stationBusy||$('#modal').open) throw Error('Finish the current planning action first.');
  applyingCollaboration=true;
  stationSelection();
  try {
    const {projectId,scenarioId,operationId}=command;
    const matches=()=>project.id===projectId&&activeScenario()?.id===scenarioId;
    if(!matches()||!await window.slateDesktop.flush()||!matches()) throw Error('Save the active production before approving changes.');
    const previous=historySnapshot();
    const committed=await window.stationCollaboration.commit(operationId);
    workspace=committed.workspace;
    workspaceTag='"'+committed.revision+'"';
    history.push(previous);
    if(history.length>40) history.shift();
    future=[];
    revision++;
    savedRevision=revision;
    saveStatus(savedLabel);
    useProject();
    const oldView=historyViews.get(previous);
    if((view==='lined'&&linedDesk.refreshHistory(oldView))||(view==='shots'&&shotDesk.refreshHistory(oldView)))updateUndo();
    else render();
  } finally {
    applyingCollaboration=false;
    stationSelection();
  }
};

async function api(path, data, headers = {}) {
  if (isIPadApp) return nativeAPI(path, data, headers);
  const options = data === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json','X-Slate-Local':'1',...headers}, body: typeof data === 'string' || data instanceof File ? data : JSON.stringify(data)};
  const response = await fetch(path, options);
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error || 'Local operation failed.'),{status:response.status});
  if (path==='/api/workspace') {
    const etag=response.headers.get('etag');
    if (!/^"[0-9a-f]{64}"$/.test(etag||'')) throw Error('The local workspace response is missing its revision.');
    return {value,etag};
  }
  return await resolveMacStoreExport(value);
}
async function writeWorkspace(value) {
  try {
    const result=await api('/api/workspace',value,isIPadApp?{}:{'If-Match':workspaceTag});
    if(!isIPadApp)workspaceTag=result.etag;
  } catch(error) {
    if(error.status===412||error.status===428){workspaceConflict=true;saveStatus();}
    throw error;
  }
}
function toast(message) { $('#toast').textContent = message; $('#toast').classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 3500); }
function scriptSelection() {
  const root=$('#script-text'),selection=getSelection();
  if (!root||!selection||selection.rangeCount!==1||selection.isCollapsed) return null;
  const {startContainer,endContainer}=selection.getRangeAt(0);
  const endpoints=[startContainer,endContainer].map(node=>node.nodeType===Node.ELEMENT_NODE?node:node.parentElement);
  if (!endpoints.every(node=>node&&root.contains(node)&&!node.closest('[hidden]'))) return null;
  const text=selection.toString().trim();
  if (!text) return null;
  const [start,end]=endpoints.map(node=>node.closest('[data-script-scene]'));
  if (start||end) return {text,sceneId:start===end?start.dataset.scriptScene:null};
  // Original PDF pages intentionally use the scene chosen in the breakdown picker.
  if (endpoints.every(node=>node.closest('.script-pdf-text'))) return {text,sceneId:selected};
  return null;
}
function clearScriptSelection() {
  const root=$('#script-text'),selection=getSelection();
  if (root&&selection?.rangeCount&&selection.getRangeAt(0).intersectsNode(root)) selection.removeAllRanges();
}
document.addEventListener('pointerdown',event=>{
  if (!event.target.closest('#script-text,#tag-category,#tag-selection,#extra-category,[data-action="extra-element"],[data-category-add]') &&
      !event.target.matches('.script-scroll,.breakdown-scroll')) clearScriptSelection();
});
function tagScriptSelection(ucid) {
  if (!category(ucid)||ucid<100) return false;
  const picked=scriptSelection();
  if (!picked) return false;
  const scene=breakdown(picked.sceneId);
  if (scene?.type!=='scene') toast('Select text from one scene at a time.');
  else if (picked.text.length>120) toast('Select a shorter name (up to 120 characters).');
  else {
    mutateBreakdownElements(()=>addElement(scene,ucid,picked.text));
    toast(`Tagged “${picked.text}”${scene.id===selected?'':' in Scene '+scene.scene}`);
  }
  return true;
}

function activeScenario() { return project.stripboards[scenarioIndex] || project.stripboards[0]; }
function calendar() { return project.calendars.find(c => c.id === activeScenario()?.calendar); }
function activeBoard() { return activeScenario()?.boards[0]; }
function boneyard() { return activeScenario()?.boards[1]; }
function breakdown(sceneId = selected) { return project.breakdowns.find(b => b.id === sceneId); }
function category(ucid) { return project.categories.find(c => c.ucid === ucid); }
function items(b, ucid) { const cat = category(ucid); return cat ? project.elements.filter(e => e.category === cat.id && b?.elements.includes(e.id)) : []; }
function prop(b, ucid) { return items(b, ucid).map(e => e.name).join(', '); }
function slug(b) { return `${prop(b,1) || 'INT'}. ${prop(b,0) || 'UNTITLED SET'} — ${prop(b,2) || 'Day'}`; }
function pages(value) { if (!value) return '0'; const eighths = Math.round(value * 8), whole = Math.floor(eighths / 8), rem = eighths % 8; return rem ? `${whole ? whole + ' ' : ''}${rem}/8` : String(whole); }
function minutes(value) { const m = Math.round((value || 0)/60000); return m >= 60 ? `${Math.floor(m/60)}h${m%60 ? ' '+m%60+'m' : ''}` : `${m}m`; }
function customStripAttrs(b){return validStripColor(b._stripColor)?`data-strip-color="${b._stripColor}"`:'';}
function stripClass(b) { const tod = prop(b,2).toLowerCase(); return tod.includes('night') ? 'night' : /dusk|dawn|evening/.test(tod) ? 'dusk' : prop(b,1).includes('EXT') ? 'ext' : ''; }
function sceneList() { return project.breakdowns.filter(b => b.type === 'scene'); }
const productionTitle = p => p.project || p.name;
const titleInput = $('#production-title');
function saveStatus(text = saveMessage) {
  saveMessage = text;
  $('#save-status').textContent = workspaceConflict ? 'Workspace changed · recover edits' :
    titlePending ? 'Editing title…' : saveMessage;
}
function syncProductionTitle() {
  const title = productionTitle(project);
  titleInput.value = title;
  $('#breadcrumb').textContent = title;
  const option = $('#project-picker').selectedOptions[0];
  if (option?.value === project.id) option.textContent = title;
}
function commitProductionTitle() {
  if(guestState)return;
  if (!project || !titlePending) return;
  const value = titleInput.value.trim();
  titlePending = false;
  if (!value) toast('Enter a production title.');
  if (value && value !== productionTitle(project)) mutate(()=>{project.project=value;},false);
  syncProductionTitle();
  saveStatus();
}
titleInput.oninput = () => {
  titlePending = !!project && titleInput.value !== productionTitle(project);
  saveStatus();
};
titleInput.onblur = commitProductionTitle;
titleInput.onkeydown = event => {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    titlePending = false;
    syncProductionTitle();
    saveStatus();
    titleInput.blur();
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    titleInput.blur();
  }
};
function mark() { revision++; saveStatus('Saving to disk…'); clearTimeout(saveTimer); saveTimer = setTimeout(save, 300); }
async function save() {
  if (workspaceConflict || saving || savedRevision === revision) return;
  saving = true;
  const target = revision, snapshot = clone(workspace);
  try { await writeWorkspace(snapshot); savedRevision = target; saveStatus(savedRevision===revision?savedLabel:'Saving to disk…'); }
  catch(e) { saveStatus('Save failed · click to retry'); toast(e.message); }
  finally { saving = false; if (savedRevision === target && revision > target) save(); }
}
const historyViews=new WeakMap();
const checkedShotAssociations=new WeakSet();
function historySnapshot(){
  const snapshot=clone(workspace);
  // Undo restores data already checked on open without repeating the repair.
  for(const [index,copy] of snapshot.projects.entries()){
    if(checkedShotAssociations.has(workspace.projects[index]))checkedShotAssociations.add(copy);
  }
  if(view==='lined')historyViews.set(snapshot,linedDesk.captureState());
  if(view==='shots')historyViews.set(snapshot,shotDesk.captureState());
  return snapshot;
}
function mutate(fn, redraw = true) {
  history.push(historySnapshot()); if (history.length > 40) history.shift(); future = [];
  fn(); mark(); if (redraw) render(); updateUndo();
}
function updateUndo() { $('#undo').disabled = !history.length; $('#redo').disabled = !future.length; }
function undo(forward = false) {
  if(guestState)return;
  const source = forward ? future : history, destination = forward ? history : future;
  if (!source.length) return;
  destination.push(historySnapshot()); workspace = source.pop(); const state=historyViews.get(workspace); useProject(); mark();
  if((view==='lined'&&linedDesk.refreshHistory(state))||(view==='shots'&&shotDesk.refreshHistory(state)))updateUndo();else render();
}
function normalize(p) {
  p._shots ||= []; p._shotSettings ||= {startTime:'07:00'};
  p.categories ||= []; p.elements ||= []; p.breakdowns ||= []; p.calendars ||= []; p.stripboards ||= [];
  for (const key of ['author','company','description','episode','episodeName','project','schedColor','schedDate','scriptColor','scriptDate','season']) p[key] ??= null;
  for (const e of p.elements) {
    Object.assign(e, {created:e.created || p.created, daysOff:e.daysOff || [], dropDayCount:e.dropDayCount ?? 0, elementId:e.elementId ?? null, events:e.events || [], isDood:e.isDood ?? true, isDrop:e.isDrop ?? true, isHold:e.isHold ?? true, isIdLock:e.isIdLock ?? false, linkedElements:e.linkedElements || []});
  }
  for (const b of p.breakdowns) for (const key of ['bannerText','comments','description','pages','scene','scriptPage','duration']) b[key] ??= null;
  for (const s of p.stripboards) {
    if (!s.boards.length) s.boards.push({id:id(),name:'stripboard',breakdownIds:[]});
    if (s.boards.length === 1) s.boards.push({id:id(),name:'boneyard',breakdownIds:[]});
  }
  return p;
}
function useProject() {
  project = workspace.projects.find(p => p.id === workspace.activeProject) || workspace.projects[0];
  workspace.activeProject = project.id; normalize(project);
  const seeded = project.stripboards.map(s => dayIds(s.boards[0], id)).some(Boolean);
  let repaired=0;
  if(!checkedShotAssociations.has(project)){
    checkedShotAssociations.add(project);
    repaired=repairShotAssociations(project);
  }
  if (seeded||repaired) mark();
  if (scenarioIndex >= project.stripboards.length) scenarioIndex = 0;
  if (!breakdown()) selected = sceneList()[0]?.id || project.breakdowns[0]?.id;
}
function addElement(b, ucid, name) {
  name = name.trim(); if (!name) return;
  let cat = category(ucid);
  if (!cat) { const names = {0:'Set',1:'INT/EXT',2:'Day/Night',3:'Script Day',4:'Unit',6:'Location',100:'Cast Members'}; cat = {id:id(),ucid,name:names[ucid] || 'Category',created:stamp()}; project.categories.push(cat); }
  let e = project.elements.find(e => e.category === cat.id && e.name.toLowerCase() === name.toLowerCase());
  if (!e) { e = {id:id(), category:cat.id, created:stamp(), name, daysOff:[],dropDayCount:0,elementId:ucid === 100 ? String(project.elements.filter(e=>e.category === cat.id).length+1) : null,events:[],isDood:ucid===100,isDrop:true,isHold:true,isIdLock:false,linkedElements:[]}; project.elements.push(e); }
  if (!b.elements.includes(e.id)) b.elements.push(e.id);
}
function setProp(b, ucid, name) { const cat = category(ucid); if (cat) b.elements = b.elements.filter(eid => project.elements.find(e=>e.id === eid)?.category !== cat.id); addElement(b,ucid,name); }
function dates() {
  const board = activeBoard();
  return board ? shootingDates(calendar(), board) : [];
}
function dateLabel(date) { return date ? new Date(date+'T12:00:00Z').toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'}) : 'Set start date'; }
function scheduleGroups(board = activeBoard()) { return board?.breakdownIds || []; }
function totals(ids) { return ids.map(x=>breakdown(x)).filter(Boolean).reduce((a,b)=>({pages:a.pages+(b.pages||0),duration:a.duration+(b.duration||0),scenes:a.scenes+(b.type==='scene'?1:0)}),{pages:0,duration:0,scenes:0}); }
function allScheduled() { return activeBoard()?.breakdownIds.flat() || []; }

function render() {
  if(guestState){renderGuest();return;}
  $('#content').dataset.stationView=view;
  commitProductionTitle();
  clearScriptSelection();
  scriptPDF.stop();stripDrag.stop();
  elementActions.close();
  useProject();
  document.body.classList.toggle('view-breakdown',view==='workspace');
  document.body.classList.toggle('view-shots',view==='shots');
  document.body.classList.toggle('view-lined',view==='lined');
  document.body.classList.toggle('view-schedule',view==='schedule');
  $('#project-picker').innerHTML = workspace.projects.map(p=>`<option value="${esc(p.id)}" ${p.id===project.id?'selected':''}>${esc(p.project || p.name)}</option>`).join('');
  titleInput.disabled = false;
  syncProductionTitle();
  $('#project-eyebrow').hidden = view==='schedule';
  const subtitles = {elements:'Every person, place, and thing your production needs.',reports:'A clear picture of the days ahead.',shots:'Scene by scene. Setup by setup. Every shot accounted for.',calendar:'Manage shooting dates and check availability across the schedule.'};
  $('#page-subtitle').hidden = !subtitles[view];
  $('#page-subtitle').textContent = subtitles[view] || '';
  stationSelection();
  if(activeScenario())window.stationCollaboration?.activeProject(project.id,activeScenario().id);
  const scenes = sceneList(), t = totals(scenes.map(b=>b.id)), scheduled = allScheduled().filter(x=>breakdown(x)?.type==='scene').length;
  const dayCount = scheduleGroups().filter(Array.isArray).length;
  $('#summary').innerHTML = `<div class="summary-stat"><strong>${scenes.length}</strong><span>scenes</span></div><div class="summary-stat"><strong>${pages(t.pages)}</strong><span>pages</span></div><div class="summary-stat"><strong>${dayCount}</strong><span>shoot days</span></div><div class="summary-stat"><strong>${scenes.length-scheduled}</strong><span>unscheduled</span></div>`;
  $('#add-scene').textContent=['shots','lined'].includes(view)?'＋ New shot':'＋ New scene';
  $('#content').innerHTML = view === 'lined' ? linedDesk.render() : view === 'shots' ? shotDesk.render() : view === 'workspace' ? workspaceView() : view === 'schedule' ? scheduleView() : view === 'calendar' ? calendarView() : view === 'elements' ? elementsView() : reportsView();
  bindContent(); scriptPDF.bind(); applyStripColors(); updateUndo();
}
function emptyPanel(message) { return `<div class="empty-state"><h3>A story starts here.</h3>${message}<br><button class="primary" data-action="import">Import your script</button></div>`; }
function workspaceView() {
  return `<div class="workspace workspace-breakdown">${scriptPanel()}${breakdownPanel()}</div>`;
}
function breakdownMode() {
  const preferences = project._breakdownSettings;
  if (preferences?.continuousScroll === true) return 'continuous';
  return preferences?.oneScene === false ? 'page' : 'scene';
}
const breakdownContinuous = () => breakdownMode() === 'continuous';
function breakdownModeControl() {
  const mode = breakdownMode();
  return `<div class="breakdown-mode-options" role="group" aria-label="Script viewing mode">
    <label class="breakdown-continuous-choice"><input id="breakdown-one-scene" type="checkbox" ${mode==='scene'?'checked':''}>One Scene</label>
    <label class="breakdown-continuous-choice"><input id="breakdown-continuous" type="checkbox" ${mode==='continuous'?'checked':''}>Continuous Scroll</label>
  </div>`;
}
function setBreakdownMode(mode) {
  textPage = null;
  mutate(()=>{project._breakdownSettings={...project._breakdownSettings,oneScene:mode==='scene',continuousScroll:mode==='continuous'};});
}
function textPageGroups() {
  const groups = new Map();
  for (const scene of sceneList()) {
    const page = Number.parseInt(scene.scriptPage,10) || 1;
    if (!groups.has(page)) groups.set(page,[]);
    groups.get(page).push(scene);
  }
  return [...groups].sort(([a],[b])=>a-b);
}
function scriptViewContent(scene, mode) {
  if (!scene) return `<div class="script-scroll">${emptyPanel('Import a screenplay or add your first scene.')}</div>`;
  if (scene.type==='banner') return '<div class="script-scroll"><div class="empty-state">Select a scene to read its script.</div></div>';
  const pdf = scriptPDF.document();
  if (pdf) return mode==='scene' ? scriptPDF.renderScene() : scriptPDF.render();
  let controls = '', scenes = [scene];
  if (mode==='continuous') scenes = sceneList();
  if (mode==='page') {
    const groups = textPageGroups();
    const index = Math.max(0,groups.findIndex(([page,items])=>textPage===null ? items.includes(scene) : page===textPage));
    const [page,items] = groups[index];
    scenes = items;
    controls = `<div class="script-text-page-toolbar"><button data-text-page="${groups[index-1]?.[0]||''}" aria-label="Previous script page" ${index===0?'disabled':''}>‹</button><span>Script page ${page}</span><button data-text-page="${groups[index+1]?.[0]||''}" aria-label="Next script page" ${index===groups.length-1?'disabled':''}>›</button></div>`;
  }
  const sections = scenes.map(item=>scriptSceneSection(item,mode==='scene')).join('');
  return `${controls}<div class="script-scroll"><article class="script-page ${mode==='scene'?'script-formatted-scene':''}" id="script-text">${sections}</article></div>`;
}
function scriptPanel() {
  const b = breakdown(), mode = breakdownMode(), filtered = sceneList().filter(s=>`${s.scene} ${slug(s)} ${s.description}`.toLowerCase().includes(search.toLowerCase()));
  const scenesVisible = mode!=='page';
  return `<section class="panel"><div class="panel-header"><div class="panel-title"><span class="symbol">▤</span>Script <span class="count">${sceneList().length} scenes</span></div><button class="text-button" data-action="import">Import script</button><button class="text-button" data-action="edit-script" ${b?.type==='scene'?'':'disabled'}>Edit text</button></div>
    <div class="script-toolbar"><input class="scene-search" id="scene-search" placeholder="Search scenes, sets, descriptions…" value="${esc(search)}" aria-label="Search scenes">${scenesVisible?'<button class="icon-btn" data-action="prev" aria-label="Previous scene">‹</button>':''}<select id="scene-picker" aria-label="Choose scene">${filtered.map(s=>`<option value="${esc(s.id)}" ${s.id===selected?'selected':''}>${esc(s.scene)} · ${esc(prop(s,0))}</option>`).join('')}</select>${scenesVisible?'<button class="icon-btn" data-action="next" aria-label="Next scene">›</button>':''}${breakdownModeControl()}</div>
    <div class="script-selection"><span>Select script text, then click a category’s + to tag it.</span><div class="tag-row"><select id="tag-category" aria-label="Tag category">${project.categories.filter(c=>c.ucid>=100).map(c=>`<option value="${c.ucid}">${esc(c.name)}</option>`).join('')}</select><button id="tag-selection">＋ Tag selection</button></div></div>
    ${scriptViewContent(b,mode)}<div class="panel-footer"><span>${esc(project._scriptFilename || 'Scene script')}</span><span>${b?`p. ${esc(b.scriptPage || '—')}`:''}</span></div></section>`;
}
function scriptSceneSection(scene, structured = false) {
  const scope=scene._scriptText?` data-script-scene="${esc(scene.id)}"`:'';
  return `<section class="script-scene"${scope}>${scriptHTML(scene,structured)}</section>`;
}
function scriptHTML(b, structured) {
  if (!b._scriptText) return `<p class="slug">${esc(slug(b))}</p><p class="action">Script text is not included in this scene. Use Edit text to add it. USS files carry breakdown data; full script text is retained in Production Desk backups.</p>`;
  const lines=b._scriptText.split('\n');
  const roles=structured&&Array.isArray(b._scriptRoles)&&b._scriptRoles.length===lines.length?b._scriptRoles:null;
  const allowedRoles=new Set(['slug','character','dialogue','paren','action','transition']);
  let dialogue = false;
  return lines.map((line,i)=> {
    const cue=line.trim(),heading=/^(?:\d+[A-Z]?\s+)?\.?((INT|EXT)[./]|I\/E)/i.test(cue);
    const role=roles?.[i];
    const montage=structured&&/^(?:(?:BEGIN|END)\s+(?:OF\s+)?)?(?:MONTAGE|SERIES OF SHOTS|INTERCUT)\b/i.test(cue);
    let cls='action';
    if(allowedRoles.has(role))cls=role;
    else if(heading){cls='slug';dialogue=false;}
    else if(!cue||montage)dialogue=false;
    else if(/^[A-Z][A-Z0-9 .()'’\-/]+$/.test(cue)&&cue.length<40&&!cue.endsWith(':')&&
      (!structured||(!dialogue&&!!lines[i+1]?.trim()))){cls='character';dialogue=true;}
    else if(cue.startsWith('(')&&(!structured||dialogue))cls='paren';
    else if(dialogue)cls='dialogue';
    return `<p class="${cls}">${esc(line)}</p>`;
  }).join('');
}
function field(label, key, value, type='text', wide=false, attributes='') { return `<label class="field ${wide?'wide':''}">${label}<input data-field="${key}" type="${type}" value="${esc(value)}" ${attributes}></label>`; }
function propertyField(label, ucid, b, choices) { const val=prop(b,ucid); return `<label class="field">${label}${choices ? `<select data-prop="${ucid}">${[...new Set([...choices,...(val?[val]:[])])].map(v=>`<option ${v===val?'selected':''}>${esc(v)}</option>`).join('')}</select>` : `<input data-prop="${ucid}" value="${esc(val)}">`}</label>`; }
function breakdownPanel() {
  const b=breakdown();
  if (!b) return `<section class="panel"><div class="panel-header"><div class="panel-title">Breakdown sheet</div></div>${emptyPanel('Your scene details and production elements will live here.')}</section>`;
  if (b.type==='banner') return `<section class="panel"><div class="panel-header"><div class="panel-title">Banner</div></div><div class="sheet-bottom">${field('Banner text','bannerText',b.bannerText)}<button data-action="delete-scene" class="danger">Delete banner</button></div></section>`;
  const visibleCats=project.categories.filter(c=>c.ucid>=100 && ([100,101,102,103,104,106,107,105,119,121].includes(c.ucid) || project.elements.some(e=>e.category===c.id&&b.elements.includes(e.id))));
  return `<section class="panel"><div class="panel-header"><div class="panel-title"><span class="symbol">◇</span>Breakdown sheet</div><span class="tiny">SCENE ${esc(b.scene)}</span></div><div class="breakdown-scroll">
    <div class="scene-strip-preview ${stripClass(b)} ${validStripColor(b._stripColor)?'custom-color':''}" ${customStripAttrs(b)}><span class="scene-big-number">${esc(b.scene)}</span><div><div class="preview-heading">${esc(slug(b))}</div><div class="preview-desc">${pages(b.pages)} pages · ${minutes(b.duration)} estimated</div></div></div>
    ${b._needsReview?'<div class="notice">Imported page count and cast are estimates. Review this sheet, then mark it reviewed below.</div>':''}
    <div class="fields"><div class="form-grid">${field('Scene number','scene',b.scene)}${field('Script page','scriptPage',b.scriptPage)}${propertyField('INT / EXT',1,b,['INT','EXT','I/E'])}${propertyField('Time of day',2,b,['Day','Night','Dawn','Dusk'])}${propertyField('Set',0,b)}${propertyField('Shoot location',6,b)}${field('Pages (decimal eighths)','pages',b.pages,'number',false,'min="0" step="0.125"')}${field('Shoot time (minutes)','duration',(b.duration||0)/60000,'number',false,'min="0" step="5"')}${propertyField('Script day',3,b)}${propertyField('Unit',4,b)}<label class="field wide">Synopsis<textarea data-field="description">${esc(b.description)}</textarea></label></div></div>
    <div class="divider-title">PRODUCTION ELEMENTS <span id="tagged-count">${b.elements.filter(eid=>project.categories.find(c=>c.id===project.elements.find(e=>e.id===eid)?.category)?.ucid>=100).length} tagged</span></div>
    <div class="category-list">${visibleCats.map(c=>categoryCard(c,b)).join('')}<div class="element-entry"><select id="extra-category" aria-label="Additional element category">${project.categories.filter(c=>c.ucid>=100&&!visibleCats.includes(c)).map(c=>`<option value="${c.ucid}">${esc(c.name)}</option>`).join('')}</select><button data-action="extra-element" aria-label="Add element to selected additional category">＋</button></div></div>
    <div class="sheet-bottom"><label class="field">Production notes<textarea data-field="comments">${esc(b.comments)}</textarea></label><label class="check-label"><input type="checkbox" id="reviewed" ${b._needsReview?'':'checked'}>Breakdown reviewed</label><label class="check-label"><input type="checkbox" data-field="_completed" ${b._completed?'checked':''}>Scene completed</label><div class="sheet-actions"><select id="move-target" aria-label="Move scene to shooting day"><option value="unscheduled">Unscheduled</option>${scheduleGroups().map((g,i)=>Array.isArray(g)?`<option value="${i}">Shoot day ${dayOrdinal(i)}</option>`:'').join('')}</select><button data-action="move-scene">Move scene</button><button data-action="delete-scene" class="danger" title="Delete selected scene" aria-label="Delete selected scene">×</button></div></div>
    </div></section>`;
}
function categoryChips(c,b) {
  return items(b,c.ucid).map(e=>`<span class="chip">${e.elementId?esc(e.elementId)+' · ':''}${esc(e.name)}<button data-remove-element="${esc(e.id)}" aria-label="Remove ${esc(e.name)}">×</button></span>`).join('');
}
function categoryOptions(c) {
  return project.elements.filter(e=>e.category===c.id).map(e=>`<option value="${esc(e.name)}">`).join('');
}
function categoryCard(c,b) {
  return `<div class="category-card" data-category-card="${c.ucid}"><div class="category-heading"><span class="category-dot"></span>${esc(c.name)}<span class="tiny" data-category-count>${items(b,c.ucid).length || '—'}</span></div><div class="chips">${categoryChips(c,b)}</div><form class="element-entry" data-add-category="${c.ucid}"><input placeholder="Add ${esc(c.name.toLowerCase())}…" aria-label="Add ${esc(c.name)}" list="elements-${c.ucid}"><datalist id="elements-${c.ucid}">${categoryOptions(c)}</datalist><button type="submit" data-category-add aria-label="Add element to ${esc(c.name)}">＋</button></form></div>`;
}
// Element edits keep the script, pane controls, fields and entry forms mounted.
// Replacing #content here loses WebKit's selection, keyboard session and scroll.
function mutateBreakdownElements(fn) {
  mutate(fn,false);
  const b=breakdown(), list=$('.category-list');
  if(!b || !list)return;
  const scrolls=[];
  for(let node=list.parentElement;node;node=node.parentElement)scrolls.push([node,node.scrollTop,node.scrollLeft]);
  for(const c of project.categories.filter(c=>c.ucid>=100)) {
    let card=$(`[data-category-card="${c.ucid}"]`,list);
    if(!card && items(b,c.ucid).length) {
      list.lastElementChild.insertAdjacentHTML('beforebegin',categoryCard(c,b));
      card=$(`[data-category-card="${c.ucid}"]`,list);
    }
    if(card) {
      $('[data-category-count]',card).textContent=items(b,c.ucid).length || '—';
      $('.chips',card).innerHTML=categoryChips(c,b);
      $('datalist',card).innerHTML=categoryOptions(c);
    }
  }
  $('#tagged-count').textContent=b.elements.filter(eid=>project.categories.find(c=>c.id===project.elements.find(e=>e.id===eid)?.category)?.ucid>=100).length+' tagged';
  const extra=$('#extra-category'), value=extra.value;
  extra.innerHTML=project.categories.filter(c=>c.ucid>=100&&!$(`[data-category-card="${c.ucid}"]`,list)).map(c=>`<option value="${c.ucid}">${esc(c.name)}</option>`).join('');
  if([...extra.options].some(option=>option.value===value))extra.value=value;
  for(const [node,top,left] of scrolls){node.scrollTop=top;node.scrollLeft=left;}
}
function dayOrdinal(index) { return scheduleGroups().slice(0,index+1).filter(Array.isArray).length; }
function scenarioSelect() { return `<select id="scenario-picker" aria-label="Schedule scenario">${project.stripboards.map((s,i)=>`<option value="${i}" ${i===scenarioIndex?'selected':''}>${esc(s.name)}</option>`).join('')}</select>`; }
function boardPanel(full=false) {
  return `<section class="panel board-panel"><div class="panel-header"><div class="panel-title"><span class="symbol">▦</span>Stripboard <span class="count">${allScheduled().length} strips</span></div><div><button class="text-button" data-action="open-calendar">Shooting Days</button><button class="text-button" data-action="calendar-settings">Calendar settings</button></div></div><div class="board-toolbar">${scenarioSelect()}<button data-action="new-scenario" title="Duplicate this scenario" aria-label="Duplicate scenario">⧉</button><button data-action="add-day">＋ Day</button><button data-action="add-banner">＋ Banner</button></div><div class="board-scroll"><div class="main-strip-board drop-zone" data-zone="main" data-index="0">${boardHTML()}</div>${full?'':boneyardHTML()}</div>${legend()}<div class="panel-footer"><span>Drag a strip or its handle · top half before / bottom half after</span><span>${pages(totals(allScheduled()).pages)} pages scheduled</span></div></section>`;
}
function legend() { return '<div class="board-legend"><span><i></i>INT / DAY</span><span class="ext"><i></i>EXT / DAY</span><span class="night"><i></i>NIGHT</span><span class="dusk"><i></i>DAWN / DUSK</span></div>'; }
function boardHTML() {
  const groups=scheduleGroups(), shootingDates=dates(groups.filter(Array.isArray).length); let ordinal=0;
  if (!groups.length) return '<div class="empty-state"><h3>Make room for day one.</h3>Add a shooting day, then drag in scenes from Unscheduled.<br><button data-action="add-day">＋ Add first day</button></div>';
  return groups.map((group,i)=>{
    if (!Array.isArray(group)) return stripHTML(group,'main',i);
    const key=activeBoard()._stationDayIds[ordinal], date=shootingDates[ordinal++], t=totals(group), conflict=availabilityConflicts(group,date);
    const collapsed=collapsedDays.has(boardScope()+':'+key);
    return `<section class="day-block" data-board-position="${i}">
      <div class="day-header"><div class="station-day-heading"><strong>DAY ${String(ordinal).padStart(2,'0')}</strong><span aria-hidden="true">/</span>
      <button class="station-day-date" data-station-date="${esc(key)}" aria-label="Change shooting date for Day ${ordinal}">${esc(dateLabel(date))}</button></div>
      <div><button data-toggle-day="${esc(key)}" aria-controls="station-day-strips-${i}" aria-expanded="${!collapsed}" aria-label="Toggle scenes for Day ${ordinal}"><span aria-hidden="true">▾</span></button><button data-sort-day="${i}" title="Sort by set" aria-label="Sort day ${ordinal} by set">↕</button><button data-remove-day="${i}" title="Remove day; return scenes to Unscheduled" aria-label="Remove day ${ordinal}">×</button></div></div>
      <div id="station-day-strips-${i}" class="drop-zone station-day-strips" data-zone="day" data-index="${i}" ${collapsed?'hidden':''}>${group.map((bid,n)=>stripHTML(bid,'day',i,n)).join('')}${group.length?'':'<div class="empty-drop">Drop scenes here</div>'}</div><div class="day-total ${conflict.length?'warn':''}">${conflict.length?`Unavailable: ${esc(conflict.join(', '))} · `:''}${t.scenes} scenes · ${pages(t.pages)} pages · ${minutes(t.duration)}</div></section>`;
  }).join('');
}
function stripHTML(bid, zone, index, position) {
  const b=breakdown(bid); if(!b) return '';
  const grip=`<button class="strip-move-button strip-grab-handle" draggable="true" title="Drag to move; click for placement options" data-move-strip="${esc(b.id)}" aria-label="Move ${b.type==='banner'?'banner':'scene '+esc(b.scene)}">⠿</button>`;
  const attrs=`draggable="true" tabindex="0" data-station-target="schedule:${esc(b.id)}:day" data-strip="${esc(b.id)}" data-origin="${zone}" data-index="${index}" ${position!==undefined?`data-position="${position}"`:''}`;
  if(b.type==='banner') return `<div class="strip banner ${b.id===selected?'selected':''} ${validStripColor(b._stripColor)?'custom-color':''}" ${attrs} ${customStripAttrs(b)}>${grip}<div class="strip-heading">${esc(b.bannerText)}</div>${stripColorButton(b)}</div>`;
  return `<div class="strip ${stripClass(b)} ${b.id===selected?'selected':''} ${b._completed?'completed':''} ${validStripColor(b._stripColor)?'custom-color':''}" ${attrs} ${customStripAttrs(b)}>${grip}<span class="strip-number">${esc(b.scene)}</span><div><div class="strip-heading">${esc(slug(b))}</div><div class="strip-description">${esc(b.description || 'Add a scene synopsis')}</div><div class="strip-meta">CAST ${items(b,100).map(e=>esc(e.elementId || e.name)).join(', ') || '—'} ${b._completed?' · COMPLETE':''}</div></div><span class="strip-pages">${pages(b.pages)}</span>${stripColorButton(b)}</div>`;
}
function moveStripModal(bid){
  const b=breakdown(bid),targets=[{zone:'main',index:0,name:'Between shooting days',ids:activeBoard().breakdownIds}];
  scheduleGroups().forEach((g,index)=>{if(Array.isArray(g))targets.push({zone:'day',index,name:'Shoot day '+dayOrdinal(index),ids:g});});
  activeScenario().boards.slice(1).forEach((board,i)=>targets.push({zone:'board',index:i+1,name:i===0?'Unscheduled':board.name,ids:board.breakdownIds.flat()}));
  const initial=targets.findIndex(t=>t.ids.includes(bid));
  modal('Move '+(b.type==='banner'?'banner':'scene '+esc(b.scene)),`<p>Choose a destination and where the strip should appear.</p><label class="field">Destination<select id="strip-move-target">${targets.map((t,i)=>`<option value="${i}" ${i===initial?'selected':''}>${esc(t.name)}</option>`).join('')}</select></label><label class="field">Position<select id="strip-move-before"></select></label>`,'<button id="modal-cancel">Cancel</button><button id="strip-move-save" class="primary">Move strip</button>');
  const positions=()=>{const target=targets[Number($('#strip-move-target').value)],before=$('#strip-move-before');before.closest('label').hidden=target.zone==='board'&&target.index===1;if(before.closest('label').hidden){before.value='';return;}before.innerHTML='<option value="">At the end</option>'+target.ids.map((x,i)=>{if(x===bid)return '';const item=typeof x==='string'?breakdown(x):null,label=Array.isArray(x)?'shoot day '+target.ids.slice(0,i+1).filter(Array.isArray).length:item.type==='banner'?item.bannerText:'scene '+item.scene+' · '+prop(item,0);return `<option value="${i}">Before ${esc(label)}</option>`;}).join('');};
  $('#strip-move-target').onchange=positions;positions();
  $('#strip-move-save').onclick=()=>{const target=targets[Number($('#strip-move-target').value)],before=$('#strip-move-before').value;if(target.zone==='board'&&target.index===1&&target.ids.includes(bid)){$('#modal').close();return;}mutate(()=>moveScene(bid,target.zone,target.index,before===''?undefined:Number(before)));$('#modal').close();toast('Strip moved.');};
}
function stripColorButton(b){return `<button class="strip-color-button" data-color-strip="${esc(b.id)}" title="Change strip color" aria-label="Change color for ${b.type==='banner'?'banner':`scene ${esc(b.scene)}`}">◐</button>`;}
function boneyardHTML(showUnscheduledHeading = true) {
  const boards=activeScenario()?.boards || [];
  return boards.slice(1).map((board,i)=>{
    const strips=board.breakdownIds.flat().map((bid,position)=>({bid,position,number:String(breakdown(bid)?.scene??'').trim()}));
    if(i===0)strips.sort((a,b)=>(Number(!a.number)-Number(!b.number))||sceneNumberOrder.compare(a.number,b.number));
    const header=i||showUnscheduledHeading
      ? `<div class="boneyard-header" data-holding-index="${i+1}"><span>${i===0?'UNSCHEDULED':esc(board.name.toUpperCase())}</span><span>${strips.length} strips</span></div>`:'';
    return `${header}<div class="boneyard drop-zone" data-zone="board" data-index="${i+1}" ${i===0?'data-sorted-strips':''}>${strips.map(({bid,position})=>stripHTML(bid,'board',i+1,position)).join('')}${strips.length?'':'<div class="empty-drop">Drop scenes here to unschedule</div>'}</div>`;
  }).join('');
}
function calendarView() {
  const board = activeBoard();
  const groups = scheduleGroups().filter(Array.isArray);
  const days = dates();
  const display = calendarMonth || days.find(Boolean)?.slice(0,7) || stamp().slice(0,7);
  const heading = monthLabel(display);
  const card = (group, index) => {
    const date = days[index], key = board._stationDayIds[index];
    const conflicts = availabilityConflicts(group,date);
    const scenes = group.map(bid=>breakdown(bid)).filter(b=>b?.type==='scene');
    const unit=[...new Set(scenes.map(scene=>prop(scene,4)).filter(Boolean))].join(', ');
    return `<article class="station-day" data-calendar-day="${esc(key)}" draggable="true">
      <header class="station-card-heading"><div><strong>Day ${String(index+1).padStart(2,'0')}</strong>
      <small>${unit?'Unit '+esc(unit)+' · ':''}<span data-day-status>Draft</span></small></div>
      <button data-station-date="${esc(key)}" aria-label="Move Day ${index+1}" title="Change shooting date">⋯</button></header>
      ${conflicts.length?`<p class="station-conflicts">Unavailable: ${esc(conflicts.join(', '))}</p>`:''}
      <div class="station-calendar-scenes">${scenes.map(scene=>`<button class="station-calendar-scene" data-calendar-scene="${esc(scene.id)}" draggable="true" title="Move scene ${esc(scene.scene)}">
        <strong>${esc(scene.scene)} · ${esc(slug(scene))}</strong>
        ${scene.description?`<small>${esc(scene.description)}</small>`:''}</button>`).join('')||'<small>No scenes</small>'}</div>
      <button class="station-calendar-open" data-station-day="${esc(key)}" aria-label="Open daily sheet for Day ${index+1}">Open Daily Sheet</button></article>`;
  };
  const cells = monthGrid(display).map(date => {
    const index = days.indexOf(date);
    return `<div class="station-date ${date.slice(0,7)!==display?'dim':''} ${Calendar.weekend(date)?'calendar-weekend':''}" role="group" aria-label="${esc(Calendar.dateLabel(date))}" data-station-cell="${esc(date)}"><time datetime="${esc(date)}">${Number(date.slice(8))}</time>
      ${index>=0?card(groups[index],index):isDayOff(calendar(),date)?'<span class="tiny"> · Off</span>':''}</div>`;
  }).join('');
  const undated = groups.map((group,index)=>days[index]?'':card(group,index)).join('');
  return `<section class="panel station-calendar-panel"><div class="panel-header station-calendar-header"><h2>${esc(heading)}</h2>
    <button data-station-month="-1" aria-label="Previous month" ${display==='1900-01'?'disabled':''}>‹</button><button data-station-month="1" aria-label="Next month" ${display==='2100-12'?'disabled':''}>›</button>
    ${scenarioSelect()}<button data-action="add-day">＋ Day</button><button data-action="calendar-settings">Calendar settings</button><button data-action="open-stripboard">Stripboard</button></div>
    <div class="station-calendar">${weekdayNames.map(d=>'<b class="weekday">'+d+'</b>').join('')}${cells}</div>
    ${undated?'<div class="station-calendar-help"><b>Undated shooting days</b>'+undated+'</div>':''}</section>`;
}
function scheduleReview(options={}) {
  return window.Station.calendarReview({projectId:project.id,scenarioId:activeScenario().id,...options});
}
const calendarWarningsKey='station-calendar-warnings';
function reviewCalendarMove(readMove, description, confirm, focusSelector) {
  const dialog=$('#modal'), output=$('#station-move-review'), submit=$('#station-date-save');
  const sequence=revision, owner=project, board=activeBoard();
  let serial=0, verified;
  const active=()=>dialog.open&&owner===project&&board===activeBoard()&&sequence===revision&&output.isConnected;
  const list=items=>`<ul>${items.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`;
  async function refresh() {
    const attempt=++serial;
    verified=undefined;
    submit.disabled=true;
    submit.textContent=description;
    output.textContent='';
    $('#modal-error').textContent='';
    try {
      const request=readMove();
      if (!request) return;
      if (!await window.slateDesktop.flush()) throw Error('Save the shooting schedule before moving a card.');
      if (!active()||attempt!==serial) return;
      const {conflicts,unknown}=await scheduleReview({move:request.move});
      if (!active()||attempt!==serial) return;
      const warnings=[...new Set([...request.conflicts,...conflicts])];
      const visible=warnings.length&&localStorage.getItem(calendarWarningsKey)!=='off';
      output.innerHTML=`${visible?`<div class="station-move-conflicts"><strong>Scheduling conflicts</strong>${list(warnings)}<label><input type="checkbox" id="station-suppress-warnings"> Don't show calendar conflict warnings again</label></div>`:warnings.length?`<p>Calendar warnings are hidden. <button id="station-restore-warnings" type="button">Restore warnings</button></p>`:''}
        ${unknown.length?`<details><summary>Missing or uncertain information (${unknown.length})</summary>${list(unknown)}</details>`:''}`;
      $('#station-restore-warnings')?.addEventListener('click',()=>{
        localStorage.removeItem(calendarWarningsKey);
        refresh();
      });
      verified=request;
      submit.textContent=visible?description+' anyway':description;
      submit.disabled=false;
    } catch (error) {
      if (active()&&attempt===serial) $('#modal-error').textContent=error.message;
    }
  }
  submit.onclick=()=>{
    if (!active()||!verified) return;
    if ($('#station-suppress-warnings')?.checked) localStorage.setItem(calendarWarningsKey,'off');
    Promise.resolve(confirm(verified)).then(()=>{
      dialog.close();
      $(focusSelector)?.focus();
    }).catch(error=>{$('#modal-error').textContent=error.message;});
    return;
  };
  return refresh;
}
function calendarDayMove(board,key,target) {
  const index=board._stationDayIds.indexOf(key), updated=clone(board);
  if (!moveShootingDay(updated,calendar(),key,target)) return null;
  const group=board.breakdownIds.filter(Array.isArray)[index];
  return {move:{kind:'date',key,target},updated,
    conflicts:availabilityConflicts(group,target).map(name=>name+' is unavailable on '+target+'.')};
}
function calendarSceneMove(board,key,scene,target,before) {
  const groups=board.breakdownIds.filter(Array.isArray), dayDates=dates();
  const from=board._stationDayIds.indexOf(key), ordinal=board._stationDayIds.indexOf(target);
  if (!groups[from]?.includes(scene)||breakdown(scene)?.type!=='scene') throw Error('The scene is no longer on its original shooting day.');
  if (from===ordinal) return null;
  const group=groups[ordinal], date=dayDates[ordinal];
  if (!group||!date) throw Error('Choose a shooting day with a date.');
  const beforeIndex=before?group.indexOf(before):-1;
  return {move:{kind:'scene',key,scene,target},index:board.breakdownIds.indexOf(group),
    position:beforeIndex<0?group.length:beforeIndex,month:date.slice(0,7),
    conflicts:availabilityConflicts([scene],date).map(name=>name+' is unavailable on '+date+'.')};
}
function commitCalendarMove(board,request) {
  const owner=project, seq=revision;
  const commit=()=>{
    if(owner!==project||seq!==revision||activeBoard()!==board)throw Error('The shooting schedule changed. Review the move again.');
    applyCalendarMove(board,request);
  };
  const move=request.move, key=move.kind==='date'?`schedule:${move.key}:date`:`schedule:${move.scene}:day`;
  return window.StationCollaborationFields?.guard(key,commit,window.slateDesktop.flush)??Promise.resolve().then(commit);
}
function applyCalendarMove(board,request) {
  mutate(()=>{
    const {move}=request;
    if (move.kind==='date') {
      Object.assign(board,request.updated);
      calendarMonth=move.target.slice(0,7);
    } else {
      moveScene(move.scene,'day',request.index,request.position);
      calendarMonth=request.month;
    }
  });
}
async function moveCalendarDrop(root,source,hovered) {
  const board=activeBoard(), sequence=revision, owner=project;
  const active=()=>root.isConnected&&project===owner&&activeBoard()===board&&revision===sequence;
  try {
    const request=source.scene
      ? calendarSceneMove(board,source.key,source.scene,hovered.closest('[data-calendar-day]').dataset.calendarDay,hovered.dataset.calendarScene)
      : calendarDayMove(board,source.key,hovered.dataset.stationCell);
    if (!request) return;
    if (!await window.slateDesktop.flush()) throw Error('Save the shooting schedule before moving a card.');
    if (!active()) return;
    const {conflicts}=await scheduleReview({move:request.move});
    if (!active()) return;
    await commitCalendarMove(board,request);
    const warnings=[...new Set([...request.conflicts,...conflicts])];
    const moved=request.move.kind==='scene'?'Scene moved.':'Shooting day moved.';
    if (warnings.length&&localStorage.getItem(calendarWarningsKey)!=='off') {
      const more=warnings.length-1;
      toast(moved+' Scheduling conflict: '+warnings[0]+(more?' + '+more+' more.':''));
    } else toast(moved);
  } catch (error) {
    if (active()) toast(error.message);
  }
}
function chooseDayDate(key) {
  const board = activeBoard(), index = board._stationDayIds.indexOf(key), previous = dates()[index];
  if (index < 0) return;
  const occupied = new Set(dates().filter((date,i)=>date && i!==index));
  modal('Move Day '+(index+1), `<p>Scenes and call sheet details follow this day.</p>
    ${Calendar.dateField({id:'station-new-date',label:'New shooting date',value:previous,expanded:true})}
    <div id="station-move-review" aria-live="polite"></div>`,
    '<button id="modal-cancel">Cancel</button><button id="station-date-save" class="primary" disabled>Move day</button>',
    {dismissOnBackdrop:true});
  const input = $('#station-new-date');
  Calendar.connectPicker(input.closest('[data-date-field]'), {
    initialDate: dates().find(Boolean),
    unavailable: date=>isDayOff(calendar(),date)?'Calendar day off':occupied.has(date)?'Already has a shooting day':''
  });
  const refresh=reviewCalendarMove(()=>{
    const target=input.value;
    return target?calendarDayMove(board,key,target):null;
  },'Move day',request=>commitCalendarMove(board,request),`[data-station-date="${CSS.escape(key)}"]`);
  input.addEventListener('input',refresh);
  refresh();
}
function chooseCalendarScene(key,scene) {
  const board=activeBoard(), groups=board.breakdownIds.filter(Array.isArray), dayDates=dates();
  const from=board._stationDayIds.indexOf(key), item=breakdown(scene);
  if (from<0||!groups[from].includes(scene)||item?.type!=='scene') return;
  const choices=board._stationDayIds.map((id,index)=>({id,index,date:dayDates[index]})).filter(day=>day.id!==key&&day.date);
  if (!choices.length) return toast('Add another shooting day with a date to move this scene.');
  modal('Move scene '+esc(item.scene),`<p>${esc(slug(item))}</p>
    <label class="field">Destination shooting day<select id="station-scene-destination"><option value="">Choose a shooting day</option>
    ${choices.map(day=>`<option value="${esc(day.id)}">Day ${day.index+1} · ${esc(dateLabel(day.date))}</option>`).join('')}</select></label>
    <div id="station-move-review" aria-live="polite"></div>`,
    '<button id="modal-cancel">Cancel</button><button id="station-date-save" class="primary" disabled>Move scene</button>',
    {dismissOnBackdrop:true});
  const select=$('#station-scene-destination');
  const refresh=reviewCalendarMove(()=>{
    const target=select.value;
    if (!target) return null;
    return calendarSceneMove(board,key,scene,target);
  },'Move scene',request=>commitCalendarMove(board,request),`[data-calendar-scene="${CSS.escape(scene)}"]`);
  select.onchange=refresh;
  refresh();
}
function bindScheduleSuggestion(button,targetId,label) {
  if(!window.StationCollaborationFields)return;
  button.dataset.stationTarget=targetId;
  const container=document.createElement('div');
  container.hidden=true;
  button.after(container);
  window.StationCollaborationFields.review(container,targetId,label);
}
function bindShootingCalendar() {
  const root=$('.station-calendar-panel');
  if (!root) return;
  let drag, highlighted;
  const clear=()=>{highlighted?.classList.remove('station-calendar-target');highlighted=undefined;};
  root.addEventListener('dragstart',event=>{
    const scene=event.target.closest('[data-calendar-scene]'), day=event.target.closest('[data-calendar-day]');
    if (!day||(!scene&&event.target.closest('button'))) {event.preventDefault();return;}
    drag={key:day.dataset.calendarDay,scene:scene?.dataset.calendarScene};
    event.dataTransfer.effectAllowed='move';
    event.dataTransfer.setData('application/x-production-station-calendar','move');
  });
  root.addEventListener('dragend',()=>{clear();drag=undefined;});
  const target=element=>{
    if (!drag) return null;
    if (!drag.scene) return element.closest('[data-station-cell]');
    const day=element.closest('[data-calendar-day]')||element.closest('[data-station-cell]')?.querySelector('[data-calendar-day]');
    if (!day||day.dataset.calendarDay===drag.key) return null;
    return element.closest('[data-calendar-scene]')||day;
  };
  root.addEventListener('dragover',event=>{
    const hovered=target(event.target);
    if (!hovered) {clear();return;}
    event.preventDefault();
    event.dataTransfer.dropEffect='move';
    if (hovered!==highlighted){clear();highlighted=hovered;highlighted.classList.add('station-calendar-target');}
  });
  root.addEventListener('dragleave',event=>{if (!root.contains(event.relatedTarget)) clear();});
  root.addEventListener('drop',event=>{
    const hovered=target(event.target), source=drag;
    if (!hovered) return;
    event.preventDefault();clear();drag=undefined;
    void moveCalendarDrop(root,source,hovered);
  });
  root.querySelectorAll('[data-calendar-scene]').forEach(button=>{
    button.onclick=()=>chooseCalendarScene(button.closest('[data-calendar-day]').dataset.calendarDay,button.dataset.calendarScene);
    bindScheduleSuggestion(button,`schedule:${button.dataset.calendarScene}:day`,'scene move');
  });
  const requested=revision;
  window.slateDesktop.flush().then(ready=>ready&&root.isConnected&&scheduleReview()).then(statuses=>{
    if (!root.isConnected||requested!==revision||!statuses) return;
    for (const day of statuses) {
      const badge=$(`[data-calendar-day="${CSS.escape(day.id)}"] [data-day-status]`,root);
      if (badge) badge.textContent=day.status;
    }
  }).catch(()=>{});
}
function scheduleView() {
  return `<div class="schedule-layout">${boardPanel(true)}<section class="panel">
    <div class="panel-header"><div class="panel-title">Unscheduled <span id="holding-result-count" class="count" role="status"></span></div></div>
    <div class="holding-search"><input type="search" id="holding-search" aria-label="Search unscheduled scenes" placeholder="Search scenes…" value="${esc(holdingQueries.get(boardScope())||'')}"></div>
    <div class="board-scroll">${boneyardHTML(false)}<p id="holding-no-match" class="empty-drop" hidden>No unscheduled scenes match your search.</p></div><div class="panel-footer">Select a strip to open its breakdown.</div></section></div>`;
}
function bindHoldingSearch() {
  const input = $('#holding-search');
  if (!input) return;
  const scope = boardScope();
  const rows = $$('.boneyard[data-index="1"] > [data-strip]').map(row=>{
    const b=breakdown(row.dataset.strip);
    const haystack=[b.scene,b.type==='scene'?slug(b):b.bannerText,b.description,b.comments,b._scriptText,prop(b,100)].join(' ').toLocaleLowerCase();
    return {row,haystack};
  });
  const filter = () => {
    holdingQueries.set(scope,input.value);
    const terms = input.value.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    let visible = 0;
    for (const {row,haystack} of rows) {
      row.hidden=!terms.every(term=>haystack.includes(term));
      if (!row.hidden) visible++;
    }
    $('#holding-result-count').textContent = terms.length ? `${visible} of ${rows.length}` : `${rows.length} strips`;
    $('#holding-no-match').hidden = !terms.length || visible > 0;
  };
  input.oninput=filter;
  filter();
}
const availabilityConflicts=(ids,date)=>unavailableElements(project,ids,date);
function elementsView() {
  const filtered=project.elements.filter(e=> (!elementCategory || e.category===elementCategory) && e.name.toLowerCase().includes(elementSearch.toLowerCase()));
  return `<section class="panel wide-panel"><div class="panel-header"><div class="panel-title">Production elements <span class="count">${project.elements.length}</span></div><button class="text-button" data-action="new-element">＋ New element</button></div><div class="table-tools"><input id="element-search" placeholder="Search production elements…" value="${esc(elementSearch)}"><select id="element-filter"><option value="">All categories</option>${project.categories.map(c=>`<option value="${esc(c.id)}" ${c.id===elementCategory?'selected':''}>${esc(c.name)}</option>`).join('')}</select></div><div class="table-wrap"><table><thead><tr><th>Board ID</th><th>Element</th><th>Category</th><th>In scenes</th><th>Availability</th><th class="element-actions-heading">Actions</th></tr></thead><tbody>${filtered.map(e=>`<tr data-production-element="${esc(e.id)}"><td><input data-element-id="${esc(e.id)}" value="${esc(e.elementId)}" aria-label="Board ID for ${esc(e.name)}"></td><td><input class="element-name" data-element-name="${esc(e.id)}" value="${esc(e.name)}" aria-label="Name for ${esc(e.name)}"></td><td>${esc(project.categories.find(c=>c.id===e.category)?.name)}</td><td>${sceneList().filter(b=>b.elements.includes(e.id)).map(b=>esc(b.scene)).join(', ') || '—'}</td><td><button class="text-button" data-availability="${esc(e.id)}">${(e.daysOff?.length || e.events?.length)?'Manage days off':'Set days off'} ↗</button></td><td class="element-actions-cell"><button data-element-menu aria-label="Actions for ${esc(e.name)}" title="Element actions">⋯</button></td></tr>`).join('')}</tbody></table>${filtered.length?'':'<div class="view-empty">No matching elements.</div>'}</div><div class="panel-footer">Renaming an element updates it in every scene. Right-click an element or use ⋯ to delete it. You can undo deletions.</div></section>`;
}
function reportsView() {
  const t=totals(allScheduled()), dayCount=scheduleGroups().filter(Array.isArray).length;
  return `<div class="overview-cards"><div class="overview-card"><strong>${pages(t.pages)}</strong><span>Pages on the shooting board</span></div><div class="overview-card"><strong>${minutes(t.duration)}</strong><span>Total estimated shoot time</span></div><div class="overview-card"><strong>${dayCount?pages(t.pages/dayCount):'—'}</strong><span>Average pages per shooting day</span></div></div><section class="panel"><div class="report-tabs"><button data-report="oneline" class="${report==='oneline'?'active':''}">One-line schedule</button><button data-report="dood" class="${report==='dood'?'active':''}">Cast workdays</button><button data-report="breakdowns" class="${report==='breakdowns'?'active':''}">Scene breakdowns</button><button data-action="print" class="print-btn">Print / Save PDF</button></div><div class="table-wrap" id="report-table">${reportHTML()}</div><div class="report-note">${report==='dood'?'SW = first workday · W = workday · WF = last workday · SWF = works one day · — = no scheduled work. This report lists workdays only; hold, drop, and pickup rules are not calculated.':'Times are estimates entered in your scene breakdowns. Review your board before issuing a production schedule.'}</div></section>`;
}
function reportHTML() {
  if(report==='dood') {
    const groups=scheduleGroups().filter(Array.isArray), ds=dates(groups.length), cast=project.elements.filter(e=>e.category===category(100)?.id);
    return `<table><thead><tr><th>Cast</th>${groups.map((g,i)=>`<th>Day ${i+1}<br>${esc(dateLabel(ds[i]))}</th>`).join('')}<th>Days</th></tr></thead><tbody>${cast.map(e=>{const work=groups.map(g=>g.some(bid=>breakdown(bid)?.elements.includes(e.id)));const first=work.indexOf(true),last=work.lastIndexOf(true);return `<tr><td>${esc(e.elementId || '')} · ${esc(e.name)}</td>${work.map((yes,i)=>`<td class="dood-cell">${yes?(first===last?'SWF':i===first?'SW':i===last?'WF':'W'):'—'}</td>`).join('')}<td>${work.filter(Boolean).length}</td></tr>`;}).join('')}</tbody></table>`;
  }
  if(report==='breakdowns') return `<table><thead><tr><th>Scene</th><th>Heading</th><th>Synopsis</th><th>Pages</th><th>Elements / notes</th></tr></thead><tbody>${sceneList().map(b=>`<tr><td>${esc(b.scene)}</td><td>${esc(slug(b))}</td><td>${esc(b.description)}</td><td>${pages(b.pages)}</td><td>${project.categories.filter(c=>c.ucid>=100).map(c=>{const names=project.elements.filter(e=>e.category===c.id&&b.elements.includes(e.id)).map(e=>esc(e.name));return names.length?`<b>${esc(c.name)}:</b> ${names.join(', ')}<br>`:'';}).join('')}${b.comments?`<br>${esc(b.comments)}`:''}</td></tr>`).join('')}</tbody></table>`;
  const groups=scheduleGroups(), ds=dates(groups.filter(Array.isArray).length); let day=0;
  return `<table><thead><tr><th>Day / Date</th><th>Scene</th><th>Heading / Synopsis</th><th>Pages</th><th>Est. time</th><th>Cast</th><th>Location</th></tr></thead><tbody>${groups.map(g=>{let label='Unassigned'; if(Array.isArray(g)) label=`Day ${++day} / ${dateLabel(ds[day-1])}`;return (Array.isArray(g)?g:[g]).map(bid=>{const b=breakdown(bid); if(!b)return '';return `<tr><td>${esc(label)}</td><td>${esc(b.scene || '—')}</td><td><b>${esc(b.type==='banner'?b.bannerText:slug(b))}</b><br>${esc(b.description)}</td><td>${b.type==='scene'?pages(b.pages):''}</td><td>${b.type==='scene'?minutes(b.duration):''}</td><td>${esc(prop(b,100))}</td><td>${esc(prop(b,6))}</td></tr>`;}).join('');}).join('')}</tbody></table>`;
}

function moveScene(bid, zone, index, position) {
  const s=activeScenario(); let target;
  if(zone==='day') target=activeBoard().breakdownIds[index];
  else if(zone==='board') { const board=s.boards[index]; board.breakdownIds=board.breakdownIds.flat(); target=board.breakdownIds; }
  else target=activeBoard().breakdownIds;
  if(!Array.isArray(target)) return;
  placeStrip(s,bid,target,position);
}
function bindContent() {
  bindHoldingSearch();
  bindShootingCalendar();
  $$('[data-toggle-day]').forEach(button=>button.onclick=()=>{
    const key=boardScope()+':'+button.dataset.toggleDay;
    const expanded=collapsedDays.delete(key);
    if (!expanded) collapsedDays.add(key);
    button.setAttribute('aria-expanded',String(expanded));
    document.getElementById(button.getAttribute('aria-controls')).hidden=!expanded;
  });
  for (const [selector,mode] of [['#breakdown-one-scene','scene'],['#breakdown-continuous','continuous']]) {
    const checkbox = $(selector);
    if (checkbox) checkbox.onchange = () => {setBreakdownMode(checkbox.checked?mode:'page');$(selector)?.focus();};
  }
  $$('[data-text-page]').forEach(button=>button.onclick=()=>{textPage=Number(button.dataset.textPage);render();});
  if(view==='shots')shotDesk.bind();
  if(view==='lined')linedDesk.bind();
  $$('[data-action]').forEach(b=>b.addEventListener('click',()=>action(b.dataset.action)));
  $('#scene-picker')?.addEventListener('change',e=>{selected=e.target.value;textPage=null;render();});
  $('#scene-search')?.addEventListener('input',e=>{search=e.target.value;const value=search,caret=e.target.selectionStart;render();const input=$('#scene-search');input.focus();input.setSelectionRange(caret,caret);});
  $('#scenario-picker')?.addEventListener('change',async e=>{
    scenarioIndex=Number(e.target.value);
    calendarMonth='';
    if(view==='shots') {
      const scenario=activeScenario(),owner=project;
      try {
        const clock=await shotClockPreference();
        if(view!=='shots'||project!==owner||activeScenario()!==scenario)return;
        planningClock=clock;
      } catch(error) {toast(error.message);}
    }
    render();
  });
  $$('[data-station-month]').forEach(button=>button.onclick=()=>{
    const month=calendarMonth||dates().find(Boolean)?.slice(0,7)||stamp().slice(0,7);
    const direction=button.dataset.stationMonth;
    calendarMonth=shiftMonth(month,Number(direction));render();
    const counterpart=$(`[data-station-month="${direction}"]`);
    (counterpart.disabled ? $('[data-station-month]:enabled') : counterpart)?.focus();
  });
  $$('[data-station-date]').forEach(button=>{
    button.onclick=()=>chooseDayDate(button.dataset.stationDate);
    bindScheduleSuggestion(button,`schedule:${button.dataset.stationDate}:date`,'shooting date');
  });
  $$('[data-station-day]').forEach(button=>button.onclick=()=>stationNavigate('daily',button.dataset.stationDay));
  // Save text as it is entered. Avoid replacing the focused input on blur,
  // which can swallow a click on the next field or scene-navigation button.
  const notes=$('[data-field="comments"]');
  if(notes&&breakdown()?.type==='scene')
    window.StationCollaborationFields?.bind(notes,`workspace:${breakdown().id}:costumeNote`,window.slateDesktop.flush,'Costume note');
  $$('[data-field], [data-prop]').forEach(input=>{
    let editing=false;
    const update=()=>{
      if(input.readOnly||!input.checkValidity())return;
      if(!editing){history.push(historySnapshot());if(history.length>40)history.shift();future=[];editing=true;}
      const b=breakdown();
      if(input.dataset.prop)setProp(b,Number(input.dataset.prop),input.value);
      else {let value=input.type==='checkbox'?input.checked:input.value;if(['pages','duration'].includes(input.dataset.field))value=Number(value)*(input.dataset.field==='duration'?60000:1);b[input.dataset.field]=value;}
      mark();updateUndo();syncReadouts();
    };
    input.addEventListener('input',update);
    input.addEventListener('change',()=>{update();editing=false;});
    input.addEventListener('blur',()=>{editing=false;});
  });
  $('#reviewed')?.addEventListener('change',e=>mutate(()=>breakdown()._needsReview=!e.target.checked));
  const breakdownWorkspace=$('.workspace-breakdown');
  // Keep the native highlight in Script while a category button handles the click.
  breakdownWorkspace?.addEventListener('mousedown',event=>{
    const button=event.target.closest('[data-category-add],#tag-selection,[data-action="extra-element"]');
    if (event.button!==0||!button||button.form?.querySelector('input')?.value.trim()) return;
    if (scriptSelection()) event.preventDefault();
  });
  // Delegate within the retained list so newly visible categories work too.
  $('.category-list')?.addEventListener('submit',e=>{
    const form=e.target.closest('[data-add-category]');if(!form)return;
    e.preventDefault();
    const input=$('input',form),name=input.value,ucid=Number(form.dataset.addCategory);
    if (!name.trim()) {
      if (document.activeElement!==input) tagScriptSelection(ucid);
      return;
    }
    mutateBreakdownElements(()=>addElement(breakdown(),ucid,name));
    input.value='';input.focus({preventScroll:true});
  });
  $('.category-list')?.addEventListener('click',e=>{
    const button=e.target.closest('[data-remove-element]');if(!button)return;
    const input=$('input',button.closest('.category-card')),focused=document.activeElement===button;
    mutateBreakdownElements(()=>{breakdown().elements=breakdown().elements.filter(x=>x!==button.dataset.removeElement);});
    if(focused)input.focus({preventScroll:true});
  });
  $('#tag-selection')?.addEventListener('click',()=>{
    if (!tagScriptSelection(Number($('#tag-category').value))) toast('Select a name or object in the script first.');
  });
  $$('[data-color-strip]').forEach(button=>button.addEventListener('click',e=>{e.stopPropagation();stripColorModal(button.dataset.colorStrip);}));
  $$('[data-move-strip]').forEach(button=>button.addEventListener('click',e=>{e.stopPropagation();if(!stripDrag.consumeClick(button.dataset.moveStrip,e))moveStripModal(button.dataset.moveStrip);}));
  $$('[data-strip]').forEach(strip=>{
    strip.addEventListener('click',e=>{if(e.target.closest('[data-color-strip],[data-move-strip]')||stripDrag.consumeClick(strip.dataset.strip,e))return;selected=strip.dataset.strip;if(view==='schedule')view='workspace';render();});
    strip.addEventListener('keydown',e=>{if(e.target.closest('[data-color-strip],[data-move-strip]'))return;if(e.key==='Enter'){selected=strip.dataset.strip;view='workspace';render();}});
  });
  stripDrag.bind($('#content'));
  $$('[data-remove-day]').forEach(button=>button.addEventListener('click',()=>mutate(()=>{const board=activeBoard(),index=Number(button.dataset.removeDay),ordinal=dayOrdinal(index)-1;
    const group=board.breakdownIds.splice(index,1)[0], [key]=board._stationDayIds.splice(ordinal,1);
    if (board._stationDates) delete board._stationDates[key];
    boneyard().breakdownIds.push(...group);})));
  $$('[data-sort-day]').forEach(button=>button.addEventListener('click',()=>mutate(()=>activeBoard().breakdownIds[Number(button.dataset.sortDay)].sort((a,b)=>slug(breakdown(a)).localeCompare(slug(breakdown(b)),undefined,{numeric:true})))));
  $('#element-search')?.addEventListener('input',e=>{elementSearch=e.target.value;const caret=e.target.selectionStart;render();$('#element-search').focus();$('#element-search').setSelectionRange(caret,caret);});
  $('#element-filter')?.addEventListener('change',e=>{elementCategory=e.target.value;render();});
  $$('[data-element-name], [data-element-id]').forEach(input=>{
    const key=input.dataset.elementName?'name':'elementId';
    const element=project.elements.find(e=>e.id===(input.dataset.elementName||input.dataset.elementId));
    let editing=false;
    const update=()=>{
      const value=key==='name'?input.value.trim():input.value||null;
      input.setCustomValidity(key==='name'&&!value?'Enter an element name.':'');
      if(!input.checkValidity()||element[key]===value)return;
      if(!editing){history.push(historySnapshot());if(history.length>40)history.shift();future=[];editing=true;}
      element[key]=value;mark();updateUndo();
    };
    input.addEventListener('input',update);
    input.addEventListener('change',()=>{update();editing=false;});
    input.addEventListener('blur',()=>{editing=false;input.value=element[key]??'';input.setCustomValidity('');});
  });
  if(view==='elements')elementActions.bind($('#content'));
  $$('[data-availability]').forEach(button=>button.addEventListener('click',()=>availabilityModal(button.dataset.availability)));
  $$('[data-report]').forEach(button=>button.addEventListener('click',()=>{report=button.dataset.report;render();}));
}

function syncReadouts(){
  const b=breakdown();
  if($('.preview-heading'))$('.preview-heading').textContent=slug(b);
  if($('.preview-desc'))$('.preview-desc').textContent=`${pages(b.pages)} pages · ${minutes(b.duration)} estimated`;
  if($('.scene-big-number'))$('.scene-big-number').textContent=b.scene;
  $$('[data-strip]').forEach(strip=>{const s=breakdown(strip.dataset.strip);if(!s||s.type==='banner')return;$('.strip-number',strip).textContent=s.scene;$('.strip-heading',strip).textContent=slug(s);$('.strip-description',strip).textContent=s.description || 'Add a scene synopsis';$('.strip-pages',strip).textContent=pages(s.pages);});
}

function action(name) {
  if(name==='import')return importModal();
  if(name==='prev'||name==='next') {const scenes=sceneList(),i=scenes.findIndex(b=>b.id===selected);selected=scenes[(i+(name==='next'?1:-1)+scenes.length)%scenes.length]?.id;render();}
  if(name==='add-day')mutate(()=>{const board=activeBoard();board.breakdownIds.push([]);board._stationDayIds.push(id());});
  if(name==='open-calendar')return stationNavigate('calendar');
  if(name==='open-stripboard')return stationNavigate('schedule');
  if(name==='calendar-settings')settingsModal();
  if(name==='move-scene'){const value=$('#move-target').value;mutate(()=>moveScene(selected,value==='unscheduled'?'board':'day',value==='unscheduled'?1:Number(value)));toast('Scene moved.');}
  if(name==='delete-scene')confirmModal('Delete this '+(breakdown().type==='banner'?'banner':'scene')+'?', 'This removes its breakdown, linked shots, and strips from every scenario. You can undo this change.',()=>mutate(()=>{for(const s of project.stripboards)removeFromScenario(s,selected);removeCoverage(project,project._shots.filter(s=>s.sceneId===selected).map(s=>s.id));clearCoverageScene(project,selected);project._shots=project._shots.filter(s=>s.sceneId!==selected);project.breakdowns=project.breakdowns.filter(b=>b.id!==selected);selected=sceneList()[0]?.id;}));
  if(name==='new-scenario')textModal('Duplicate schedule','Scenario name',activeScenario().name+' · alternate',value=>mutate(()=>{const s=clone(activeScenario());s.id=id();s.name=value;s.boards.forEach(b=>b.id=id());project.stripboards.push(s);scenarioIndex=project.stripboards.length-1;}));
  if(name==='add-banner')textModal('Add a board banner','Banner text','Company move',value=>mutate(()=>{const b={id:id(),bannerText:value,comments:null,created:stamp(),description:null,elements:[],pages:null,scene:null,scriptPage:null,duration:null,type:'banner'};project.breakdowns.push(b);for(const s of project.stripboards)s.boards[1].breakdownIds.push(b.id);selected=b.id;}));
  if(name==='edit-script')scriptEditModal();
  if(name==='extra-element'){const ucid=Number($('#extra-category').value);if(!ucid||tagScriptSelection(ucid))return;const c=category(ucid);textModal('Add '+c.name,'Element name','',value=>mutateBreakdownElements(()=>addElement(breakdown(),ucid,value)));}
  if(name==='new-element')newElementModal();
  if(name==='print'&&view==='shots')return shotDesk.print();
  if(name==='print'){ $('#print-area').innerHTML=`<h1>${esc(project.project || project.name)}</h1><p>${esc(activeScenario().name)} · ${report==='dood'?'Cast workdays':report==='breakdowns'?'Scene breakdowns':'One-line shooting schedule'}</p>${reportHTML()}`;applyStripColors($('#print-area'));window.print(); }
}

function modal(title, body, footer='', {dismissOnBackdrop=false}={}) {
  $('#modal-content').innerHTML=`<div class="modal-header"><h2>${title}</h2><button id="modal-close" aria-label="Close dialog">×</button></div><div class="modal-body">${body}<div id="modal-error" class="modal-error" role="alert"></div></div>${footer?`<div class="modal-footer">${footer}</div>`:''}`;
  const dialog=$('#modal');
  window.StationDialog.bindBackdrop(dialog,{enabled:()=>dismissOnBackdrop});
  $('#modal-close').onclick=()=>$('#modal').close();
  if(!$('#modal').open)$('#modal').showModal();
  $('#modal-cancel')?.addEventListener('click',()=>$('#modal').close());
}
function textModal(title,label,initial,callback) {
  modal(title,field(label,'modal-value',initial),'<button id="modal-cancel">Cancel</button><button id="modal-ok" class="primary">Create</button>');
  const input=$('[data-field="modal-value"]');input.focus();input.select();
  const submit=()=>{const value=input.value.trim();if(!value)return;callback(value);$('#modal').close();};
  $('#modal-ok').onclick=submit;input.addEventListener('keydown',e=>{if(e.key==='Enter')submit();});
}
function confirmModal(title,message,callback) { modal(title,`<p>${esc(message)}</p>`,'<button id="modal-cancel">Cancel</button><button id="modal-ok" class="danger">Delete</button>');$('#modal-ok').onclick=()=>{callback();$('#modal').close();}; }
let importSession;
function importModal() {
  if(document.querySelector('dialog[open]')){toast('Save or cancel the open dialog before importing.');return;}
  modal('Import a production or script',`<p>Scripts load into the current production. Existing scene numbers keep their shot links, breakdowns and schedule positions. Production Desk project files, backups and USS schedules import as separate productions.</p><label class="file-drop"><strong>Choose a project, script or schedule</strong><span>Production Desk · PDF · Fade In · Final Draft · Fountain · TXT · USS</span><input type="file" id="import-file" accept=".productiondesk,.pdf,.fadein,.fdx,.fountain,.txt,.uss,.json"><span>Use a native Fade In file, a Fountain or FDX export, or a PDF with selectable text.</span></label><div class="or-divider">OR PASTE A SCREENPLAY</div><textarea id="paste-script" class="paste-script" placeholder="INT. KITCHEN - DAY&#10;&#10;The kettle whistles."></textarea><p class="tiny">All parsing happens on this computer. Older JSON backups and USS schedules are also supported. Complete production imports with duplicate names receive an imported copy suffix. Review script scene lengths and cast after importing.</p>`,'<button id="modal-cancel">Cancel</button><button id="import-submit" class="primary">Import locally</button>');
  const session={cancelled:false,committing:false,busy:false};importSession=session;
  const dialog=$('#modal');
  const cancel=()=>{if(!session.committing)session.cancelled=true;};
  dialog.onclose=()=>{if(!dialog.open)cancel();};
  for(const control of [$('#modal-close'),$('#modal-cancel')])control.onclick=()=>{if(!session.committing){cancel();dialog.close();}};
  dialog.oncancel=event=>{
    // File inputs also emit a bubbling cancel event when their picker closes.
    // That cancels file selection, not the still-open import dialog/session.
    if(event.target!==dialog)return;
    if(session.committing)event.preventDefault();else cancel();
  };
  $('#import-submit').onclick=async()=>{
    const file=$('#import-file').files[0],text=$('#paste-script').value;
    if(!file&&!text.trim()){ $('#modal-error').textContent='Choose a file or paste script text.';return; }
    try{await importProjectFile(file,text,session);}catch(e){if(!session.cancelled)$('#modal-error').textContent=e.message;}
  };
}
async function importProjectFile(file,text='',session) {
  if(!session){
    if(document.querySelector('dialog[open]')&&!$('#import-submit'))throw Error('Save or cancel the open dialog before importing.');
    if(!$('#modal').open)importModal();
    session=importSession;
  }
  if(session.busy)return false;
  session.busy=true;
  const button=$('#import-submit');button.disabled=true;button.textContent='Saving current work…';
  try{
    document.activeElement?.blur?.();
    if(!await window.slateDesktop.flush())throw Error('Your current work could not be saved. Retry saving before importing. Your production is unchanged.');
    if(session.cancelled||!$('#modal').open||importSession!==session)return false;
    button.textContent='Reading import…';
    const result=await api('/api/import',file||text,{'X-Filename':encodeURIComponent(file?.name||'Pasted script.txt')});
    if(session.cancelled||!$('#modal').open||importSession!==session)return false;
    const incoming=result.workspace?.projects||[result.project];
    if(!incoming.length||!incoming[0])throw Error('This file has no productions.');
    const isScript=result.kind==='script';
    const merged=isScript?loadScriptIntoProduction(workspace,result.project):mergeProductions(workspace,incoming,result.workspace?.activeProject);
    // Cancellation is available throughout parsing. During the final atomic disk
    // save, keep the dialog open so a cancellation cannot race a committed import.
    session.committing=true;button.textContent='Saving imported production…';
    for(const control of $$('#modal button,#modal input,#modal textarea'))control.disabled=true;
    await writeWorkspace(merged.workspace);
    mutate(()=>{workspace=merged.workspace;scenarioIndex=0;selected=undefined;textPage=null;view='workspace';},false);
    clearTimeout(saveTimer);savedRevision=revision;saveStatus(savedLabel);
    render();
    $('#modal').close();toast(isScript?'Script loaded into the current production.':'Imported a separate production. Your existing work is preserved.');return true;
  }finally{
    session.busy=false;session.committing=false;
    if(!session.cancelled&&$('#modal').open){for(const control of $$('#modal button,#modal input,#modal textarea'))control.disabled=false;button.textContent='Import locally';}
  }
}
async function saveProjectFile(destination='files') {
  if(document.querySelector('dialog[open]')&&!$('#save-project-file')){toast('Save or cancel the open editor before exporting your production.');return;}
  document.activeElement?.blur?.();
  if (!await window.slateDesktop.flush()) {toast('Retry saving before exporting your production.');return;}
  const snapshot=clone(project),name=(snapshot.project||snapshot.name||'Production').replace(/[^a-zA-Z0-9 ._-]/g,'-').slice(0,140);
  try {
    const result=await api('/api/project-file',{workspace:{version:1,activeProject:snapshot.id,projects:[snapshot]},filename:name+'.productiondesk',destination});
    if(result.cancelled)return;
    if(!result.native){const a=document.createElement('a');a.href=result.url;a.download=name+'.productiondesk';document.body.append(a);a.click();a.remove();toast('Choose where to save your Production Desk file.');}
    else toast(window.productionDeskMacStore?'Project saved.':destination==='share'?'Project shared.':'Project saved to Files.');
  }catch(e){toast('Could not save project: '+e.message);}
}
function stripColorModal(bid){
  const b=breakdown(bid);if(!b)return;
  let chosen=validStripColor(b._stripColor)?b._stripColor.toUpperCase():null;
  modal('Strip color · '+esc(b.type==='banner'?'Banner':`Scene ${b.scene}`),`<p>Choose a color for this strip. The same scene uses this color in every schedule scenario. Automatic restores the usual INT/EXT and time-of-day colors.</p><div class="strip-palette">${STRIP_PALETTE.map(([name,color])=>`<button class="strip-swatch" data-swatch-color="${color}" aria-label="${name}" title="${name}" aria-pressed="${chosen===color}"><span data-strip-color="${color}">${chosen===color?'✓':''}</span>${name}</button>`).join('')}</div><div class="strip-custom-fields"><label class="field">Custom color<input id="strip-color-picker" type="color" value="${chosen||'#E60026'}"></label><label class="field">Hex color<input id="strip-color-hex" value="${chosen||'#E60026'}" maxlength="7" pattern="#[a-fA-F0-9]{6}" aria-label="Hex color"></label></div><div class="strip-color-preview" id="strip-color-preview"><strong>${esc(b.type==='banner'?b.bannerText:`SCENE ${b.scene}`)}</strong><span>${esc(b.type==='banner'?'Board banner':slug(b))}</span></div>`,'<button id="strip-color-auto">Automatic</button><button id="modal-cancel">Cancel</button><button class="primary" id="strip-color-save">Apply color</button>');
  const preview=$('#strip-color-preview');
  const update=(color)=>{chosen=color.toUpperCase();$('#strip-color-picker').value=chosen;$('#strip-color-hex').value=chosen;$('#modal-error').textContent='';preview.style.backgroundColor=chosen;preview.style.color=stripTextColor(chosen);$$('[data-swatch-color]').forEach(button=>{const active=button.dataset.swatchColor===chosen;button.setAttribute('aria-pressed',active);$('span',button).textContent=active?'✓':'';});};
  applyStripColors($('#modal-content'));update(chosen||'#E60026');
  $$('[data-swatch-color]').forEach(button=>button.onclick=()=>update(button.dataset.swatchColor));
  $('#strip-color-picker').oninput=e=>update(e.target.value);
  $('#strip-color-hex').oninput=e=>{if(validStripColor(e.target.value))update(e.target.value);};
  $('#strip-color-save').onclick=()=>{const hex=$('#strip-color-hex').value.trim();if(!validStripColor(hex)){$('#modal-error').textContent='Enter a six-digit hex color, such as #E60026.';return;}mutate(()=>b._stripColor=hex.toUpperCase());$('#modal').close();};
  $('#strip-color-auto').onclick=()=>{mutate(()=>delete b._stripColor);$('#modal').close();};
}

function scriptEditModal() {const b=breakdown();modal('Edit scene text',`<p>Editing this text does not change your breakdown fields or retag elements. Use the breakdown sheet to update those separately.</p><textarea id="edit-text" class="paste-script">${esc(b._scriptText || slug(b))}</textarea>`,'<button id="modal-cancel">Cancel</button><button id="edit-submit" class="primary">Save scene text</button>');$('#edit-submit').onclick=()=>{const text=$('#edit-text').value;if(text!==b._scriptText)mutate(()=>{b._scriptText=text;b._scriptTextEdited=true;delete b._scriptRoles;});$('#modal').close();};}
function newScene() {
  textModal('Add a scene','Scene number',String(sceneList().length+1),number=>mutate(()=>{
    const b={id:id(),bannerText:null,comments:null,created:stamp(),description:'',elements:[],pages:.125,scene:number,scriptPage:'1',duration:3600000,type:'scene',_scriptText:'',_needsReview:false};
    project.breakdowns.push(b);addElement(b,1,'INT');addElement(b,2,'Day');addElement(b,0,'UNTITLED SET');
    for(const s of project.stripboards)s.boards[1].breakdownIds.push(b.id);
    selected=b.id;view='workspace';
  }));
}
function newElementModal() {
  modal('New production element',`<div class="form-grid"><label class="field wide">Category<select id="new-element-category">${project.categories.map(c=>`<option value="${c.ucid}">${esc(c.name)}</option>`).join('')}</select></label>${field('Element name','new-element-name','', 'text',true)}</div>`,'<button id="modal-cancel">Cancel</button><button class="primary" id="new-element-submit">Create element</button>');
  $('#new-element-submit').onclick=()=>{const name=$('[data-field="new-element-name"]').value.trim(),ucid=Number($('#new-element-category').value);if(!name)return;mutate(()=>addElement({elements:[]},ucid,name));$('#modal').close();};
}
function settingsModal() {
  const c=calendar(),start=c?.events.find(e=>e.type==='start')?.date.slice(0,10) || '';
  modal('Production settings',`<div class="form-grid">${field('Production title','title',project.project || project.name,'text',true)}${field('Schedule name','schedule-name',project.name)}${field('Author','author',project.author)}${field('Company','company',project.company)}${Calendar.dateField({id:'start-date',label:'First shooting date',value:start,attributes:'data-field="start-date"'})}</div><div class="section-label">WEEKLY DAYS OFF</div><div class="weekday-row">${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day,i)=>`<label><input type="checkbox" name="days-off" value="${i}" ${(c?.daysOff || []).includes(i)?'checked':''}>${day}</label>`).join('')}</div><div class="section-label">ADDITIONAL DAYS OFF</div><p class="tiny">Add holidays or turnaround days, one date per line (YYYY-MM-DD). Changing calendar dates recalculates shooting dates in stripboard order.</p><textarea id="calendar-days" rows="3" placeholder="2026-12-25">${esc((c?.events || []).filter(e=>e.type==='dayOff').map(e=>e.date.slice(0,10)).join('\n'))}</textarea>`,'<button id="modal-cancel">Cancel</button><button class="primary" id="settings-submit">Save settings</button>',{dismissOnBackdrop:true});
  Calendar.connectFields($('#modal'));
  $('#settings-submit').onclick=()=>{
    const title=$('[data-field="title"]').value.trim(),startValue=$('[data-field="start-date"]').value,off=$$('[name="days-off"]:checked').map(x=>Number(x.value));
    const extra=$('#calendar-days').value.split(/\s+/).filter(Boolean);
    if(!title||!validShootingDate(startValue)){$('#modal-error').textContent='Enter a title and a valid first shooting date (YYYY-MM-DD).';return;}
    if(off.length===7){$('#modal-error').textContent='Leave at least one weekday available to shoot.';return;}
    if(extra.some(d=>!/^\d{4}-\d{2}-\d{2}$/.test(d)||!validDate(d))){$('#modal-error').textContent='Enter valid dates, one per line, such as 2026-12-25.';return;}
    const calendarChanged = start !== startValue || JSON.stringify(c?.daysOff?.slice().sort()) !== JSON.stringify(off.slice().sort()) ||
      JSON.stringify((c?.events||[]).filter(e=>e.type==='dayOff').map(e=>e.date.slice(0,10)).sort()) !== JSON.stringify([...new Set(extra)].sort());
    const name=$('[data-field="schedule-name"]').value.trim(),author=$('[data-field="author"]').value,company=$('[data-field="company"]').value;
    mutate(()=>{
      project.project=title;project.name=name||'Shooting schedule';project.author=author||null;project.company=company||null;
      let cal=c;if(!cal){cal={id:id(),name:'Production calendar',daysOff:[],events:[]};project.calendars.push(cal);activeScenario().calendar=cal.id;}
      cal.daysOff=off;cal.events=cal.events.filter(e=>e.type!=='dayOff'&&e.type!=='start');cal.events.unshift({id:id(),date:startValue+'T12:00:00.000Z',type:'start',name:null});
      for(const date of new Set(extra))cal.events.push({id:id(),date:date+'T12:00:00.000Z',type:'dayOff',name:'dayOff'});
      if (calendarChanged) for (const scenario of project.stripboards.filter(s=>s.calendar===cal.id)) delete scenario.boards[0]._stationDates;
      if (calendarChanged) calendarMonth='';
    });$('#modal').close();
  };
  const deletion=document.createElement('section');deletion.className='production-delete';
  deletion.innerHTML='<h3>Delete production</h3><p>Remove this production, including its script, breakdowns, schedules, and shots. You can undo this change.</p><button id="delete-production" class="danger">Delete production…</button>';
  $('.modal-body').append(deletion);
  $('#delete-production').onclick=deleteProductionModal;
}
function deleteProductionModal() {
  const target=project,title=target.project||target.name,last=workspace.projects.length===1;
  modal('Delete production?',`<p>Delete “${esc(title)}” and all of its script, breakdowns, schedules, and shots? Other productions will be kept. You can undo this change.</p>${last?'<p>A new blank production will replace this last production.</p>':''}`,'<button id="modal-cancel">Cancel</button><button id="confirm-delete-production" class="danger">Delete production</button>');
  $('#modal-cancel').focus();
  $('#confirm-delete-production').onclick=async e=>{
    const button=e.currentTarget;button.disabled=true;
    try {
      const replacement=last?await api('/api/new',{title:'Untitled production'}):null;
      mutate(()=>{
        workspace.projects=workspace.projects.filter(p=>p.id!==target.id);
        if(replacement)workspace.projects.push(replacement);
        workspace.activeProject=workspace.projects[0].id;
        scenarioIndex=0;selected=undefined;search='';elementSearch='';elementCategory='';view='workspace';
      });
      $('#modal').close();toast(`Deleted “${title}”. Undo restores it.`);
    } catch(error) { $('#modal-error').textContent=error.message;button.disabled=false; }
  };
}
function validDate(date){const d=new Date(date+'T12:00:00Z');return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===date;}
function availabilityModal(eid) {
  const e=project.elements.find(e=>e.id===eid);
  modal('Availability · '+esc(e.name),`<p>Days off will be flagged on any shooting day that needs this element.</p><div class="section-label">WEEKLY DAYS OFF</div><div class="weekday-row">${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day,i)=>`<label><input type="checkbox" name="availability-day" value="${i}" ${(e.daysOff||[]).includes(i)?'checked':''}>${day}</label>`).join('')}</div><label class="field">Specific dates off<textarea id="availability-dates" rows="5" placeholder="YYYY-MM-DD, one per line">${esc((e.events||[]).filter(x=>x.type==='dayOff').map(x=>x.date.slice(0,10)).join('\n'))}</textarea></label>`,'<button id="modal-cancel">Cancel</button><button class="primary" id="availability-submit">Save availability</button>');
  $('#availability-submit').onclick=()=>{
    const days=$$('[name="availability-day"]:checked').map(x=>Number(x.value)),extra=$('#availability-dates').value.split(/\s+/).filter(Boolean);
    if(extra.some(d=>!/^\d{4}-\d{2}-\d{2}$/.test(d)||!validDate(d))){$('#modal-error').textContent='Enter valid dates as YYYY-MM-DD.';return;}
    mutate(()=>{e.daysOff=days;e.events=(e.events||[]).filter(x=>x.type!=='dayOff');for(const date of new Set(extra))e.events.push({id:id(),date:date+'T12:00:00.000Z',type:'dayOff',name:'dayOff'});});$('#modal').close();
  };
}
async function download(filename,data,type='application/json',encoding) {
  try{const result=await api('/api/export',{filename,content:data,mime:type,encoding});if(result.cancelled)return null;if(!result.native){const a=document.createElement('a');a.href=result.url;a.download=filename;document.body.append(a);a.click();a.remove();}toast(window.productionDeskMacStore?'Export saved.':'Export file is ready.');return true;}
  catch(e){toast('Export failed: '+e.message);return false;}
}
async function saveWorkspaceBackup(filename) {
  const result=await api('/api/backup',{workspace:clone(workspace),filename});
  if(result.cancelled)return false;
  if(!result.native) {
    const link=document.createElement('a');link.href=result.url;link.download=filename;
    document.body.append(link);link.click();link.remove();
  }
  return true;
}
function recoverWorkspace() {
  if($('dialog[open]')||guestState)return;
  commitProductionTitle();
  modal('Workspace changed on disk',
    '<p>Your unsaved edits are still open. Save a recovery backup and verify the file before opening the saved workspace. You can import the backup as separate productions.</p>',
    '<button id="modal-cancel">Keep edits open</button><button id="recovery-backup">Save recovery backup…</button><button class="primary" id="recovery-open" disabled>Open saved workspace</button>');
  const backup=$('#recovery-backup'), open=$('#recovery-open');
  const showError=error=>{if(open.isConnected&&$('#modal').open)$('#modal-error').textContent=error.message;};
  let backedUpRevision;
  backup.onclick=async()=>{
    backup.disabled=true;
    const snapshotRevision=revision;
    try {
      if(await saveWorkspaceBackup('Production-Desk-recovery-'+stamp().replace(/[:.]/g,'-')+'.json')&&
         open.isConnected&&$('#modal').open&&snapshotRevision===revision){
        backedUpRevision=snapshotRevision;
        open.disabled=false;
        toast('Verify the recovery file before opening the saved workspace.');
      }
    }catch(error){showError(error);}
    finally{backup.disabled=false;}
  };
  open.onclick=async()=>{
    if(backedUpRevision!==revision)return;
    open.disabled=backup.disabled=true;
    try {
      if(stationView)await window.Station.navigate({view:'planning'});
      const latest=await api('/api/workspace');
      if(!open.isConnected||!$('#modal').open||backedUpRevision!==revision||guestState)return;
      clearTimeout(saveTimer);
      workspace=latest.value;workspaceTag=latest.etag;workspaceConflict=false;
      history=[];future=[];savedRevision=++revision;
      selected=undefined;textPage=null;scenarioIndex=0;calendarMonth='';search='';stationView='';view='workspace';
      saveStatus(savedLabel);
      $('#modal').close();render();
    }catch(error){showError(error);}
    finally{open.disabled=false;backup.disabled=false;}
  };
}
function exportModal() {
  modal('Take your work with you',`<p>Exports are files on your computer. Save As makes one shareable Production Desk file for the current production. Full backup keeps every production.</p><div class="export-options"><button id="save-project-file"><strong>Save As… (.productiondesk)</strong><span>One complete production: breakdowns and tags, cast, scripts and original PDFs, lined annotations and gutter positions, shots, project settings and every schedule. Send this file to another Production Desk user.</span></button><button id="export-scenic"><strong>Scenic production (.scenic)</strong><span>Start a Scenic production with this title, scenes and planned shots.</span></button><button id="export-breakdown-csv"><strong>Scene breakdowns (.csv)</strong><span>Every scene and banner, with scene details, cast and all tagged element categories. Opens in spreadsheet apps, including unscheduled scenes.</span></button><button id="export-backup"><strong>Full Production Desk backup (.json)</strong><span>All productions, shot lists, original PDFs, lined-script marks, scene text, notes, and schedules. Import to restore.</span></button><button id="export-csv"><strong>One-line schedule (.csv)</strong><span>The current shooting schedule for spreadsheets.</span></button><button id="export-shots"><strong>Shot list (.csv)</strong><span>Shots in the current shot-list view, including camera details and takes.</span></button><button id="export-print"><strong>Print / Save as PDF</strong><span>A clean one-line schedule, using your browser’s print dialog.</span></button></div>`);
  const filename=((project.project||project.name).replace(/[^\w -]/g,'').trim()||'production').slice(0,150);
  $('#save-project-file').onclick=()=>saveProjectFile('files');
  $('#export-breakdown-csv').onclick=()=>download(filename+'-breakdowns.csv',breakdownCSV(project),'text/csv;charset=utf-8');
  $('#export-backup').onclick=async()=>{const filename='Production-Desk-backup-'+new Date().toISOString().slice(0,10)+'.json';try{if(await saveWorkspaceBackup(filename))toast('Full backup with original PDFs is ready.');}catch(e){toast('Backup failed: '+e.message);}};
  $('#export-csv').onclick=()=>{const rows=[['Day','Date','Scene','INT/EXT','Set','Day/Night','Synopsis','Pages','Minutes','Cast','Location']];let day=0;const ds=dates(scheduleGroups().filter(Array.isArray).length);for(const g of scheduleGroups()){if(Array.isArray(g))day++;for(const bid of Array.isArray(g)?g:[g]){const b=breakdown(bid);if(!b)continue;rows.push([day||'',day?ds[day-1]:'',b.scene,prop(b,1),b.type==='banner'?b.bannerText:prop(b,0),prop(b,2),b.description,b.pages,(b.duration||0)/60000,prop(b,100),prop(b,6)]);}}const safe=v=>{const s=String(v??'');return /^[=+@\-\t\r]/.test(s)?"'"+s:s;};download(filename+'-schedule.csv',rows.map(row=>row.map(v=>'"'+safe(v).replace(/"/g,'""')+'"').join(',')).join('\r\n'),'text/csv;charset=utf-8');};
  $('#export-shots').onclick=()=>shotDesk.csv();
  $('#export-scenic').onclick=async()=>{
    try {
      if (!await window.slateDesktop.flush()) throw Error('Retry saving before exporting to Scenic.');
      const title=productionTitle(project);
      const scenes=sceneList().map(scene=>({id:scene.id,title:'Scene '+scene.scene,subtitle:slug(scene),notes:scene.description||''}));
      const value=scenicProject({title,scenes,shots:shotDesk.scenicShots(),makeId:id});
      const payload=JSON.stringify(value);
      if (new TextEncoder().encode(payload).length>60*1024*1024) throw Error('This Scenic project exceeds the 60 MB file limit.');
      await download(filename+'.scenic',payload);
    } catch (error) {toast('Scenic export failed: '+error.message);}
  };
  $('#export-print').onclick=()=>{report='oneline';$('#modal').close();action('print');};
}
function helpModal() {modal('Your local production desk',`<ol class="help-steps"><li><strong>Import a PDF, Fade In, Final Draft or Fountain script.</strong> Scene headings become editable breakdown sheets. Imports create separate productions.</li><li><strong>Break down each scene.</strong> Select script text to tag cast, props, wardrobe, or other elements. Fill in sets, locations, page eighths, and time estimates.</li><li><strong>Build the shooting board.</strong> Open Shooting schedule. Add days, then drag scenes into them. Drop on the top or bottom half of a strip to insert before or after it. The blue marker previews placement; Escape cancels. Click a grab handle for precise placement options. Use Move scene for a keyboard-friendly alternative. Click the ◐ button on a strip to choose a preset or custom color; Automatic restores its default time-of-day color.</li><li><strong>Plan around availability.</strong> Set the start date and days off in Production settings. Manage cast availability in Elements.</li><li><strong>Plan and track your shots.</strong> Open Shot list, choose a scene, and add numbered shots with camera setups and time estimates. Drag to reorder; track takes, actual time, and completion. Shots follow their scene’s shooting day.</li><li><strong>Line the original script.</strong> Open Lined script and attach the original PDF. Link coverage to shots, draw marks, add camera movements, and export a lined PDF. Full backups preserve editable marks and original PDFs.</li><li><strong>Save and share as files.</strong> Every change saves locally. Choose Save As to make a .productiondesk file, then Import it on another device. Full backup keeps every production.</li></ol><p>Undo: ⌘Z / Ctrl+Z · Redo: ⌘⇧Z / Ctrl+Shift+Z · Save: ⌘S / Ctrl+S.<br>Your local server must be running to use the app. No internet connection is needed.</p>`);}

const stripDrag=createStripDrag({project:()=>project,scenario:activeScenario,label:bid=>{const b=breakdown(bid);return b?.type==='banner'?'banner '+b.bannerText:'scene '+(b?.scene||'?');},commit:(bid,boards)=>{
  const positions=$$('.board-scroll').map(node=>[node.scrollTop,node.scrollLeft]),page=document.scrollingElement,top=page.scrollTop,left=page.scrollLeft;
  mutate(()=>{activeScenario().boards.forEach((board,i)=>board.breakdownIds=boards[i]);selected=bid;});
  $$('.board-scroll').forEach((node,i)=>{if(positions[i]){node.scrollTop=positions[i][0];node.scrollLeft=positions[i][1];}});page.scrollTop=top;page.scrollLeft=left;
  $$('[data-strip]').find(node=>node.dataset.strip===bid)?.focus({preventScroll:true});toast('Strip moved. Undo restores its previous position.');
}});
const scriptPDF=createScriptPDF({esc,continuous:breakdownContinuous,project:()=>project,scene:()=>breakdown(),scenes:sceneList,clearSelection:clearScriptSelection,fallback:structured=>scriptSceneSection(breakdown(),structured)});
const linedDesk=createLinedDesk({esc,id,stamp,api,collabFlush:window.slateDesktop.flush,preferences:()=>appSettings.get(),project:()=>project,selectedScene:()=>selected,isActive:()=>view==='lined',mutate,render,toast,modal,download,edit:(fn,begin)=>{if(begin){history.push(historySnapshot());if(history.length>40)history.shift();future=[];}fn();mark();updateUndo();}});
const shotContext={
  esc,id,stamp,project:()=>project,timeMode:()=>planningClock,selectedScene:()=>selected,slug,groups:scheduleGroups,dates,dateLabel,scenarioSelect,scenarioName:()=>activeScenario().name,
  mutate,render,toast,modal,confirm:confirmModal,download,collabFlush:window.slateDesktop.flush,
  edit:(fn,begin)=>{if(begin){history.push(historySnapshot());if(history.length>40)history.shift();future=[];}fn();mark();updateUndo();}
};
const shotDesk=createShotDesk({...shotContext,isActive:()=>view==='shots'});
const appSettings=createAppSettings({api,modal,toast,isIPad:isIPadApp});
const elementActions=createElementActions({project:()=>project,mutate,confirm:confirmModal,toast});
$('#app-settings-open').onclick=()=>appSettings.open();



function renderGuest(route) {
  guestWorkspace ||= createGuestWorkspace({root:$('#content'),title:titleInput,subtitle:$('#page-subtitle'),
    summary:$('#summary'),esc,id,stamp,preferences:()=>appSettings.get(),toast});
  document.body.classList.add('station-guest');
  $('main').inert=false;
  titleInput.readOnly=true;
  guestWorkspace.set(guestState,route);
  $('#breadcrumb').textContent=guestState.projectTitle||'Shared production';
  for(const button of $$('#navigation button,#station-nav button')){
    const key=button.dataset.view||button.dataset.callView;
    const active=key===guestWorkspace.view();
    button.classList.toggle('active',active);
    button.toggleAttribute('data-guest-hidden',!guestWorkspace.scopes().includes(key));
    if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
  }
}
window.addEventListener('station-collab-state',event=>{
  const next=event.detail;
  if(next.mode==='guest'){
    const entering=!guestState;
    guestState=next;
    if(entering&&stationView) {
      void window.Station.navigate({view:'planning'}).then(()=>{stationView='';renderGuest();}).catch(error=>toast(error.message));
    } else renderGuest();
  } else if(guestState){
    guestState=undefined;guestWorkspace?.leave();
    titleInput.readOnly=false;
    document.body.classList.remove('station-guest');
    for(const button of $$('[data-guest-hidden]'))button.removeAttribute('data-guest-hidden');
    render();
  }
});
function stationSelection() {
  for (const button of $$('#navigation button,#station-nav button,#call-settings-open')) {
    const active = stationView ? button.dataset.callView===stationView :
      view==='calendar' ? button.dataset.callView==='calendar' : button.dataset.view===view;
    button.classList.toggle('active',active);
    if (active) button.setAttribute('aria-current','page'); else button.removeAttribute('aria-current');
  }
  document.body.classList.toggle('station-call-active',!!stationView);
  for (const selector of ['#app-settings-open','#help-open']) $(selector).disabled=!!stationView;
  $('main').inert=!!stationView||stationBusy||applyingCollaboration;
  $('.sidebar').inert=applyingCollaboration;
  $('#new-open').disabled=!!stationView;
}
function stationBounds() {
  const width=Math.round($('.sidebar').getBoundingClientRect().width);
  document.body.style.setProperty('--station-sidebar-width',width+'px');
  window.Station?.resize(width);
  return width;
}
new ResizeObserver(stationBounds).observe($('.sidebar'));
function shotClockPreference() {
  return window.Station.timeDisplay({projectId:project.id,scenarioId:activeScenario().id});
}
async function stationNavigate(next, dayId, changeProject) {
  if(guestState){if(!changeProject)renderGuest(next);return;}
  if (applyingCollaboration || stationBusy || !project || $('dialog[open]')) return;
  commitProductionTitle();
  stationBusy=true;stationSelection();
  try {
    if (!await window.slateDesktop.flush()) throw Error('Save the current production before changing views.');
    if (changeProject && stationView) await window.Station.navigate({view:'planning'});
    if (changeProject) {
      stationView='';
      mutate(()=>{workspace.activeProject=changeProject;scenarioIndex=0;selected=undefined;search='';calendarMonth='';textPage=null;view='workspace';});
    } else if (['daily','production','layout','revisions','settings'].includes(next)) {
      if (!activeScenario()) throw Error('Create a schedule before opening Script Call.');
      await window.Station.navigate({view:next,projectId:project.id,scenarioId:activeScenario().id,dayId,theme:appSettings.get().theme,width:stationBounds()});
      stationView=next;stationSelection();
    } else {
      await window.Station.navigate({view:'planning'});
      stationView='';
      if(next==='shots')planningClock=await shotClockPreference();
      view=next;render();
    }
  } catch(error) {
    toast(error.message.replace(/^Error invoking remote method[^:]+: Error: /,''));
    $('#project-picker').value=project.id;
  } finally { stationBusy=false;stationSelection();$('#project-picker').value=project.id; }
}
$('#navigation').addEventListener('click',e=>{const b=e.target.closest('[data-view]');if(b)stationNavigate(b.dataset.view);});
$('#call-settings-open').onclick=()=>stationNavigate('settings');
$('#station-nav').addEventListener('click',e=>{const b=e.target.closest('[data-call-view]');if(b)stationNavigate(b.dataset.callView);});
$('#project-picker').onchange=e=>stationNavigate('workspace',undefined,e.target.value);
window.print=()=>window.Station?.print().catch(error=>toast(error.message));
$('#undo').onclick=()=>undo();$('#redo').onclick=()=>undo(true);
$('#save-status').onclick=()=>workspaceConflict?recoverWorkspace():window.slateDesktop.flush();
$('#save-as-open').onclick=()=>saveProjectFile('files');
$('#import-open').onclick=()=>importModal();
$('#help-open').onclick=helpModal;$('#export-open').onclick=exportModal;$('#add-scene').onclick=()=>view==='lined'?linedDesk.newShot():view==='shots'?shotDesk.add():newScene();
$('#new-open').onclick=()=>textModal('New production','Production title','Untitled production',async title=>{try{const p=await api('/api/new',{title});mutate(()=>{workspace.projects.push(p);workspace.activeProject=p.id;scenarioIndex=0;selected=undefined;view='workspace';});}catch(e){toast(e.message);}});
document.addEventListener('keydown',e=>{const editing=isEditing(document.activeElement)||isEditing(e.target);if(!guestState&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'){e.preventDefault();if(e.shiftKey)saveProjectFile();else window.slateDesktop.flush();}if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'&&!editing&&!document.querySelector('dialog[open]')&&!e.isComposing){e.preventDefault();undo(e.shiftKey);}});
window.addEventListener('beforeunload',e=>{if(titlePending||savedRevision!==revision){e.preventDefault();e.returnValue='Your latest change is still saving.';}});
if(isIPadApp){
  document.body.classList.add('ipad-app');
  $('.brand-edition').textContent='IPAD EDITION';
  // Keep instructions shared with the desktop while identifying native actions.
  const updateCopy=()=>{
    for(const el of $$('.modal-body p'))el.innerHTML=el.innerHTML.replaceAll('on this computer','on this iPad').replaceAll('on your computer','on your iPad').replace('Your local server must be running to use the app.','This app saves directly on your iPad.');
    const print=$('#export-print span');if(print)print.textContent='Share a PDF or print with AirPrint.';
  };
  new MutationObserver(updateCopy).observe($('#modal-content'),{childList:true});
  window.print=()=>nativePrint().catch(e=>toast('PDF export failed: '+e.message));

}
try {
  const loaded=await api('/api/workspace');
  workspace=isIPadApp?loaded:loaded.value;workspaceTag=loaded.etag;
  saveStatus(savedLabel);render();await appSettings.init();editorReady(true);
}
catch(e){editorReady(false);titleInput.value='Could not open local workspace';$('#page-subtitle').hidden=false;$('#page-subtitle').textContent=e.message;saveStatus(isIPadApp?'Local files unavailable':'Local server unavailable');$('#content').innerHTML=isIPadApp?'<div class="panel empty-state">Your saved files have been preserved. In Files → On My iPad → Scheduler, keep workspace.json and workspace.previous.json safe before restoring a backup.</div>':'<div class="panel empty-state">Start the app with Start Production Desk.command, then reload this page. If the data file is damaged, recover data/workspace.previous.json before changing anything.</div>';}
