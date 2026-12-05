'use strict';
const api=window.CallSheet,$=id=>document.getElementById(id);
function captureFailure(kind,error){api.request('diagnosticCapture',{kind,error:{name:error?.name,stack:error?.stack,code:error?.code}}).catch(()=>{});}
window.addEventListener('error',event=>captureFailure('renderer-error',event.error));
window.addEventListener('unhandledrejection',event=>captureFailure('renderer-unhandled-rejection',event.reason));
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const Calendar=window.StationCalendar;
const Days=window.ShootingDays,Layouts=window.LayoutPresets,CalendarMoves=window.CalendarMoves,Availability=window.Availability,Records=window.RecordRecovery,PageLength=window.PageLength,ScheduleNotes=window.ScheduleNotes,TimeDisplay=window.TimeDisplay,CallDefaults=window.CallDefaults,Details=window.ProductionDetails,Temperature=window.TemperatureDisplay,Lunch=window.LunchTiming;
const Departments=window.DepartmentInstructions;
const clone=x=>JSON.parse(JSON.stringify(x)),uid=()=>crypto.randomUUID();
let project,version,revisions=[],projects=[],dayId,view='daily',section='overview',master='general',dirty=0,saved=0,saveTimer,savePromise,previewTimer,previewSerial=0,previewBusy=false,previewQueued=false,toastTimer,boot,modalAction,lockedDisplay={},transitionQueue=Promise.resolve();
let savedTemplates=[],layoutDrag,layoutPointer;
const layoutRecallUndo=new Map();
let calendarMonth,visibleWeek,weekPage=0,undoDays=[],redoDays=[],productionBusy=false,calendarDrag,calendarReview;
const readPreference=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}};
function writePreference(key,value){try{localStorage.setItem(key,JSON.stringify(value));}catch{toast('The app preference could not be saved on this device.');}}
function rememberDays(){if(project)writePreference('shooting-days:'+project.id,{dayId,visibleWeek,weekPage,calendarMonth});}
function revealDay(){const g=Days.weeks(project.days).find(g=>g.days.some(d=>d.id===dayId));visibleWeek=g?.key;weekPage=Math.floor(Math.max(0,g?.days.findIndex(d=>d.id===dayId)??0)/7);rememberDays();}
function selectDay(id){dayId=id;if(Days.validDate(day()?.date))calendarMonth=day().date.slice(0,7);revealDay();render();}
const day=()=>project.days.find(d=>d.id===dayId)||project.days[0];
const di=()=>project.days.findIndex(d=>d.id===dayId);
const locked=()=>!!day()?.lockedRevisionId;
const sheetLabels={header:'Company header / office contact',director:'Director',producer:'Producer',upm:'UPM',firstAD:'1st AD',secondAD:'2nd AD',breakfast:'Courtesy breakfast',shootingCall:'Shooting call',scriptColor:'Script revision color',scheduleColor:'Schedule revision color',safety:'Safety banner',walkies:'Walkie channels',departmentNotes:'Special instructions by department',hospitalNotes:'Hospital / route notes',parkingNotes:'Parking instructions',high:'High temperature (°C)',low:'Low temperature (°C)',weatherIcon:'Weather symbol'};
const detailLabels={basecampNotes:'Basecamp notes / directions',...Object.fromEntries(Details.positions.map(([k,label])=>[k+'PersonId',label+' phone source']))};
const sheetBase=()=>Object.fromEntries([...Object.keys(sheetLabels),'basecamp'].map(k=>[k,k==='safety'?'SAFETY FIRST | NO SMOKING ON SET | CHECK IN WITH PRODUCTION':k==='weatherIcon'?'None':'']));
const labels={overview:'Overview',logistics:'Locations & safety',schedule:'Schedule',cast:'Cast calls',crew:'Crew calls',notes:'Notes & advanced',background:'Stand-ins & background',weather:'Weather & sun'};
const sectionLabel={logistics:'Locations & emergency',schedule:'Daily schedule',cast:'Cast calls',crew:'Crew calls',notes:'Production notes',advance:'Advance schedule'};
function toast(t){$('toast').textContent=String(t).replace(/^Error invoking remote method[^:]+: Error: /,'');$('toast').classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').classList.remove('show'),4500);}
function error(e){toast(e.message||e);}
function at(path){return path.split('.').reduce((a,k)=>a?.[k],project);}
function put(path,value){const keys=path.split('.');let obj=project;for(const k of keys.slice(0,-1))obj=obj[k];obj[keys.at(-1)]=value;}
function mark(){dirty++;refreshAvailabilityWarnings();refreshCastLoseFields();$('save-state').textContent='Saving…';clearTimeout(saveTimer);saveTimer=setTimeout(()=>flush().catch(error),400);schedulePreview();}
async function flush(){
 clearTimeout(saveTimer);if(savePromise){await savePromise;if(saved<dirty)return flush();return;}
 savePromise=(async()=>{while(saved<dirty){const target=dirty,payload=clone(project);try{const result=await api.request('save',{project:payload,version});version=result.version;revisions=result.revisions;saved=target;projects=projects.map(p=>p.id===payload.id?{...p,title:payload.title,version:result.version}:p);const option=[...$('production').options].find(o=>o.value===payload.id);if(option)option.textContent=payload.title+(payload.demo?' · Demo':'');$('save-state').textContent='Saved on this device';}catch(e){$('save-state').textContent='Save failed - click Save to retry';throw e;}}})();
 try{await savePromise;}finally{savePromise=null;}
}
async function useState(state){const changed=project?.id!==state.project.id;project=state.project;const pref=readPreference('shooting-days:'+project.id,{});if(changed){calendarMonth=pref.calendarMonth;dayId=pref.dayId;visibleWeek=pref.visibleWeek;weekPage=Number.isSafeInteger(pref.weekPage)?pref.weekPage:0;undoDays=[];redoDays=[];layoutRecallUndo.clear();resetAvailabilityUI();}project.sheetDefaults={...sheetBase(),...project.sheetDefaults};project.days.forEach(d=>{d.sheetOverrides||={};d.background||=[];d.layout.sceneColors??=true;});version=state.version;revisions=state.revisions;dirty=0;saved=0;dayId=project.days.find(d=>d.id===dayId)?.id||project.days[0]?.id;projects=await api.request('list');render();}
function transition(fn){const run=async()=>{try{commitPageLengths();await flush();await fn();}catch(e){error(e);renderSide();}};transitionQueue=transitionQueue.then(run,run);return transitionQueue;}
function effective(k){if(Object.hasOwn(day().overrides,k))return day().overrides[k];return project.defaults[k]??'';}
function selectedLocation(){return project.locations.find(l=>l.id===effective('primaryLocationId'));}
function primaryLocation(){const loc=selectedLocation();return loc&&!Records.deleted(project,'locations',loc.id)?loc:undefined;}
const activePeople=()=>Records.active(project,'people'),activeLocations=()=>Records.active(project,'locations'),activeScenes=()=>Records.active(project,'scenes');
function effectiveZone(){return Availability.dayZone(project,day());}
function options(items,value,empty='Select…'){return (empty!==null?`<option value="">${esc(empty)}</option>`:'')+items.map(x=>`<option value="${esc(typeof x==='string'?x:x.id)}" ${(typeof x==='string'?x:x.id)===value?'selected':''}>${esc(typeof x==='string'?x:x.name||x.label)}</option>`).join('');}
const tempMode=()=>Temperature.mode(project,day());
const timeMode=()=>TimeDisplay.mode(project,day());
function deskOwns(path) {
 if (!project?.stationLink) return false;
 const [group,i,field,rowIndex,key]=path.split('.');
 if (['title','scenes'].includes(group)) return true;
 if (group==='locations') return field==='name'&&project.locations[i]?.sourceId===project.locations[i]?.id;
 if (group==='people') return ['character','castNumber','type'].includes(field)&&!!project.people[i]?.sourceId;
 if (group!=='days') return false;
 return ['date','unit','label'].includes(field)||field==='schedule'&&project.days[i]?.schedule[rowIndex]?.sourceId&&
  (['type','duration'].includes(key)||key==='description'&&project.days[i].schedule[rowIndex].type!=='scene');
}
const showTime=value=>TimeDisplay.format(value,timeMode());
function field(label,path,type='text',config={}){
 const value=config.value!==undefined?config.value:at(path),disabled=config.disabled||deskOwns(path)||locked()&&view!=='production';
 const attrs=`data-bind="${path}" ${disabled?'disabled':''} ${config.extra||''}`;
 if(type==='date'&&!disabled)return Calendar.dateField({id:'sheet-shoot-date',label,value,attributes:attrs});
 const input=type==='temperature'?`<input ${attrs} type="text" inputmode="decimal" data-temperature="${path}" data-temperature-saved="${esc(value??'')}" value="${esc(Temperature.format(value,tempMode()))}" aria-describedby="temperature-error-${path}" autocomplete="off"><small class="page-length-error" role="alert" id="temperature-error-${path}"></small>`:type==='time'?`<input ${attrs} type="text" data-clock-time="${path}" data-time-saved="${esc(value||'')}" value="${esc(showTime(value))}" aria-describedby="time-help-${path} time-error-${path}" autocomplete="off" maxlength="16">`:type==='textarea'?`<textarea ${attrs} rows="${config.rows||3}">${esc(value)}</textarea>`:type==='select'?`<select ${attrs}>${options(config.items||[],value,config.empty===undefined?'Select…':config.empty)}</select>`:type==='checkbox'?`<input type="checkbox" ${attrs} ${value?'checked':''}>`:`<input ${attrs} type="${type==='date'?'text':type}" value="${esc(value)}" ${type==='number'?'step="any"':''}>`;
 return `<label class="field ${config.wide?'wide':''}">${esc(label)}${input}${config.note?`<small>${config.note}</small>`:''}${type==='time'?`<small id="time-help-${path}">${esc(TimeDisplay.hint(timeMode()))}</small><small id="time-error-${path}" class="page-length-error" role="alert"></small>`:''}</label>`;
}
function inherited(label,key,type='text',config={}){
 const inherited=!Object.hasOwn(day().overrides,key),path=`days.${di()}.overrides.${key}`;
 return field(label,path,type,{...config,value:effective(key),note:`${inherited?'Production default':'Day override'}${!inherited&&!locked()?` <button data-reset="${key}" type="button">Reset to default</button>`:''}`});
}
function shell(title,body,toolbar=''){return `<div class="panel"><div class="panel-header"><span class="panel-title">${esc(title)}</span>${toolbar}</div><div class="panel-body">${body}</div></div>`;}
function renderSide(){
 $('production').innerHTML=options(projects.map(p=>({id:p.id,name:p.title+(p.demo?' · Demo':'')})),project?.id,null);
 $('undo-day').disabled=!undoDays.length;$('redo-day').disabled=!redoDays.length;$('deleted-days').textContent=`Deleted days (${project.deletedDays?.length||0})`;
 rememberDays();
 document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
}
function renderHeader(){
 document.body.dataset.projectId=project.id;
 document.body.dataset.callView=view;
 $('eyebrow').hidden=view==='production';
 $('subtitle').hidden=view==='production';
 const d=day();$('email-call-sheet').hidden=view!=='daily';for(const id of ['duplicate-day','export-pdf','email-call-sheet','issue'])$(id).disabled=!d;if(!d){$('breadcrumb').textContent=`Workspace / ${project.title}`;$('heading').textContent=({calendar:'Shooting Days',production:'Production Info',layout:'Template & Layout',revisions:'Issued revisions'})[view]||'No shooting days';$('subtitle').textContent='Add a day in Shooting Days to create a Daily Sheet.';$('summary').innerHTML='';$('previous').disabled=true;$('next').disabled=true;$('project-notice').hidden=true;return;}const loc=primaryLocation(),r=revisions.find(r=>r.id===d.lockedRevisionId),frozen=lockedDisplay[project.id+':'+d.lockedRevisionId];
 $('breadcrumb').textContent=`Workspace / ${project.title} / ${d.label}`;$('heading').textContent=view==='calendar'?'Shooting Days':view==='production'?'Production Info':view==='revisions'?'Issued revisions':view==='layout'?'Template & Layout':`${d.label}${d.unit?' - Unit '+d.unit:''}`;
 $('eyebrow').textContent=view==='calendar'?'PRODUCTION CALENDAR':view==='revisions'?'PRESERVED ISSUED ARTIFACTS':'DAILY CALL SHEET';
 $('subtitle').textContent=view==='calendar'?'Every shooting date, unit and scheduled scene. Select a day to open its daily sheet.':view==='revisions'?'Original PDFs remain unchanged as your production evolves.':`${d.date||'Set a shooting date'} / ${locked()?(frozen?.zone||'Issued timezone in preview'):effectiveZone()||'Choose a timezone'}`;
 const stats=[['GENERAL CALL',showTime(locked()?(frozen?.generalCall||'Issued preview'):effective('generalCall'))||'Required'],['LOCATION',locked()?(frozen?.location||'Issued preview'):loc?.name||'Required'],['TEMPLATE',({gcasper:'G-Casper-style',narrative:'Original Narrative',compact:'Compact Crew',commercial:'Commercial / Documentary'})[locked()?d.layout.preset:Layouts.draftPreset(d.layout.preset)]],['STATE',r?'Issued R'+r.number:'Draft']];
 $('summary').innerHTML=stats.map(([a,b])=>`<div class="summary-stat"><small>${a}</small><strong>${esc(b)}</strong></div>`).join('')+`<p class="summary-note">${activeScenes().length} scenes / ${project.days.length} shooting days${project.productionDesk?'<br><button data-action="source-details">Source details</button>':''}</p>`;
 const ordered=Days.ordered(project.days),position=ordered.findIndex(d=>d.id===dayId);$('previous').disabled=position<=0;$('next').disabled=position===ordered.length-1;$('issue').textContent=locked()?'Create new draft':'Review & issue';
 $('project-notice').hidden=!project.demo;$('project-notice').textContent=project.demo?'This saved production contains fictional example data. Review all people, calls, locations and emergency details before operational use.':'';
}
function sheetResetLabel(key){
 if(['high','low'].includes(key))return 'Reset to saved default / forecast';
 return Details.dailyFields.includes(key)?'Reset daily value':'Reset to production';
}
function sheetField(key,production=false){const value=production?project.sheetDefaults[key]:key==='walkies'?Details.walkies(project,day()):Object.hasOwn(day().sheetOverrides,key)?day().sheetOverrides[key]:project.sheetDefaults[key],path=production?'sheetDefaults.'+key:`days.${di()}.sheetOverrides.${key}`,type=['breakfast','shootingCall'].includes(key)?'time':['high','low'].includes(key)?'temperature':['header','safety','walkies','departmentNotes','hospitalNotes','parkingNotes','basecampNotes'].includes(key)?'textarea':['weatherIcon','scriptColor','scheduleColor'].includes(key)?'select':'text';return field(['high','low'].includes(key)?(key==='high'?'High':'Low')+' temperature (°'+tempMode()+')':sheetLabels[key]||detailLabels[key]||key,path,type,{value:!production&&['high','low'].includes(key)?Details.temperature(project,day(),primaryLocation(),effectiveZone(),key):
 !production&&key==='weatherIcon'&&!Object.hasOwn(day().sheetOverrides,'weatherIcon')&&value==='None'?'':value,wide:type==='textarea',items:key==='weatherIcon'?[{id:'',name:'Automatic'},'None',...WeatherState.labels]:['','White','Blue','Pink','Yellow','Green','Goldenrod','Buff','Salmon','Cherry','Tan','Gray','Ivory'],empty:null,note:production?'':Object.hasOwn(day().sheetOverrides,key)?`Day override <button data-sheet-reset="${key}" type="button">${sheetResetLabel(key)}</button>`:!production&&['high','low'].includes(key)&&Details.temperature(project,day(),primaryLocation(),effectiveZone(),key)!==''&&!project.sheetDefaults[key]?'Forecast for this shoot date (°'+tempMode()+'); editing creates a manual day override':Details.dailyFields.includes(key)?(value&&!(key==='weatherIcon'&&value==='None')?'Saved legacy default · edit for this day':'This shooting day'):'Production default'});}
function overview(){
 const d=day();return `<div class="form-grid">${field('Shooting day label',`days.${di()}.label`)}${field('Unit',`days.${di()}.unit`)}${field('Shoot date',`days.${di()}.date`,'date',{note:'Rescheduling preserves day identity. Weather approval resets.'})}${inherited('General crew call','generalCall','time')}${sheetField('breakfast')}${sheetField('shootingCall')}${sheetField('scriptColor')}${sheetField('scheduleColor')}${lunchField()}${inherited('Estimated wrap','wrap','time')}${inherited('Primary location','primaryLocationId','select',{items:activeLocations(),wide:true})}</div><p class="inline-notice">${locked()?'This day is issued. Create a new draft to edit it.':'Common production values are inherited until you change them here. A blank override stays blank.'}</p>`;
}
function logistics(){
 const loc=primaryLocation();
 const picker=inherited('Primary location','primaryLocationId','select',{items:activeLocations(),wide:true});
 const missing=selectedLocation()?'This location is deleted. Restore it in Production Info → Locations or choose a replacement.':'Choose a primary location or add one in Production Info.';
 const boxes=[['parking','Parking',loc?.parking,'parkingNotes'],['basecamp','Basecamp',loc?.basecampAddress,'basecampNotes'],['hospital','Hospital / emergency facility',loc?.hospital,'hospitalNotes']];
 const legacyBasecamp=[...new Set([day().sheetOverrides.basecamp,project.sheetDefaults.basecamp].filter(value=>value?.trim()&&value!==loc?.basecampAddress))];
 const legacy=legacyBasecamp.length?`<details><summary>Saved legacy Basecamp address</summary><p class="tiny">Copy this address into Production Info → Locations if it should print on the call sheet.</p>${legacyBasecamp.map(text=>`<p class="pre">${esc(text)}</p>`).join('')}</details>`:'';
 return `<div class="form-grid">${picker}</div>${loc?`<h3>${esc(loc.name)}</h3><p class="pre">${esc(loc.address)}</p>`:`<p class="empty">${missing}</p>`}<button data-action="edit-locations">Edit production locations</button>${boxes.map(([kind,label,address,note])=>`<fieldset class="location-place"><legend>${label}</legend><p class="pre">${esc(address||(loc?'Address not entered':'Choose a primary location'))}</p>${kind==='hospital'&&loc?`<p>${esc(loc.emergencyPhone)} · ${loc.verified?'Reviewed by production':'Verification required before issue'}</p>`:''}${sheetField(note)}${kind==='basecamp'?legacy:''}</fieldset>`).join('')}`;
}
function schedule(){
 const d=day(),linked=!!project.stationLink,prefix=`days.${di()}.schedule`;
 return `${d.schedule.some(s=>s.type==='scene'&&Records.deleted(project,'scenes',s.sceneId))?'<p class="inline-notice">Deleted scene schedule links are retained for Restore in Production Info → Scenes. Their times and personal calls remain stored; deleted scenes are omitted from draft output.</p>':''}${!locked()?`<div class="toolbar">${linked?'<button class="primary" data-action="add-linked-scene">+ Add scene</button>':`<select id="add-scene-select" aria-label="Scene to add">${options(activeScenes().map(s=>({id:s.id,name:s.number+' · '+s.slug})),'')}</select><button data-action="add-scene">Add scene & cast</button>`}<button data-action="add-break">+ Break / move</button></div>`:''}${d.schedule.some(s=>s.type!=='scene'||!Records.deleted(project,'scenes',s.sceneId))?d.schedule.map((s,i)=>{if(s.type==='scene'&&Records.deleted(project,'scenes',s.sceneId))return '';const sc=project.scenes.find(a=>a.id===s.sceneId),p=prefix+'.'+i;return `<article class="row-card" data-schedule-row="${esc(s.id)}"><div class="row-title"><strong>${esc(sc?sc.number+' · '+sc.slug:s.type.toUpperCase())}</strong>${!locked()&&!(linked&&s.sourceId)?`<button data-move="schedule:${i}:-1" ${Records.scheduleNeighbor(project,d.schedule,i,-1)<0?'disabled':''} aria-label="Move schedule item up">↑</button><button data-move="schedule:${i}:1" ${Records.scheduleNeighbor(project,d.schedule,i,1)<0?'disabled':''} aria-label="Move schedule item down">↓</button><button data-remove="schedule:${i}" aria-label="Remove schedule item">×</button>`:''}</div><div class="form-grid">${sc?field('AD / call-sheet notes',p+'.notes','textarea',{wide:true,value:ScheduleNotes.resolve(s),rows:4,note:'Notes for this scheduled row.'}):field('Start',p+'.start','time')+field('Day offset',p+'.offset','number',{extra:'min="0" max="3" step="1"'})+field('Minutes',p+'.duration','number',{extra:'min="0" max="1440" step="1"'})+field('Type',p+'.type','select',{items:['meal','move','break','note'],empty:null})}${field('Description override',p+'.description','textarea',{wide:true,note:sc?esc(sc.synopsis):''})}</div>${sc?`<button class="text-button" data-script="${sc.id}">View scene & source details</button>`:''}</article>`;}).join(''):'<p class="empty">Build the day from your production scene register. Add breaks and company moves as needed.</p>'}`;
}
function addLinkedSceneDialog(){
 const selected=day(),owner=project;
 if(locked()||!selected)return;
 const scenes=activeScenes();
 const dayLabelByScene=new Map();
 for(const planned of project.days)for(const row of planned.schedule){
  if(row.type!=='scene')continue;
  const status=planned.id===selected.id?'On this day':planned.label;
  const matches=dayLabelByScene.get(row.sceneId)||[];
  if(!matches.includes(status))matches.push(status);
  dayLabelByScene.set(row.sceneId,matches);
 }
 modal('Add scene',`<p>Place a production scene on ${esc(CalendarMoves.dayLabel(selected))}.</p>
  <label class="field">Search scenes<input id="schedule-scene-search" type="search" placeholder="Scene number, heading or synopsis" aria-controls="schedule-scene-pick"></label>
  <label class="field">Production scene<select id="schedule-scene-pick" size="7"></select></label>
  <p id="schedule-scene-count" class="tiny" role="status"></p>
  <div id="schedule-scene-review" aria-live="polite"></div>`,
  [{label:'Add scene',primary:true,run:confirm}]);
 const search=$('schedule-scene-search'),picker=$('schedule-scene-pick'),result=$('schedule-scene-review');
 const submit=$('modal-actions').querySelector('[data-modal-action]');
 let serial=0,review;
 const active=()=>result.isConnected&&$('modal').open&&project===owner&&day()?.id===selected.id;
 const list=items=>'<ul>'+items.map(text=>'<li>'+esc(text)+'</li>').join('')+'</ul>';
 function filter(){
  const tokens=registerSearchText(search.value).split(/\s+/).filter(Boolean),previous=picker.value;
  const matching=scenes.filter(scene=>{
   const fields=[scene.number,scene.slug,scene.synopsis].map(registerSearchText);
   return tokens.every(token=>fields.some(field=>field.includes(token)));
  });
  picker.innerHTML=options(matching.map(scene=>({id:scene.id,name:CalendarMoves.sceneLabel(scene)+' · '+(dayLabelByScene.get(scene.id)?.join(', ')||'Unscheduled')})),previous,null);
  picker.value=previous;
  $('schedule-scene-count').textContent=matching.length?matching.length+' of '+scenes.length+' shown':'No matching scenes.';
  if(picker.value!==previous||!review)void refreshReview();
 }
 async function refreshReview(){
  const attempt=++serial,id=picker.value;
  review=undefined;submit.disabled=true;submit.textContent='Add scene';
  result.innerHTML='';$('modal-error').textContent='';
  if(!id)return;
  try{
   await flush();
   if(!active()||serial!==attempt)return;
   const plan=await api.request('reviewScenePlacement',{projectId:owner.id,dayId:selected.id,sceneId:id,version});
   if(!active()||serial!==attempt)return;
   const showWarnings=plan.conflicts.length&&readPreference(calendarWarningPreference,true)!==false;
   const action=plan.from?'Move scene':'Add scene';
   result.innerHTML=`<p><b>${esc(plan.scene)}</b> ${plan.from?'will move from '+esc(plan.from)+' to ':'will be added to '}${esc(plan.target)}.</p>
    ${plan.issuedSource?'<p>The source day will become a draft. Its issued PDF stays available under Issued revisions.</p>':''}
    ${showWarnings?`<h3>Scheduling conflicts</h3>${list(plan.conflicts)}<label class="check"><input type="checkbox" id="placement-hide-warnings"> Don’t show calendar conflict warnings again</label>`:plan.conflicts.length?'<p class="tiny">Calendar conflict warnings are hidden. Settings &amp; Help can reset them.</p>':''}
    ${plan.unknown.length?`<details><summary>Missing or uncertain information (${plan.unknown.length})</summary>${list(plan.unknown)}</details>`:''}`;
   review=plan;submit.textContent=showWarnings?action+' anyway':action;submit.disabled=false;
  }catch(error){
   if(active()&&serial===attempt)$('modal-error').textContent=error.message.replace(/^Error invoking remote method[^:]+: Error: /,'');
  }
 }
 async function confirm(){
  if(!active()||!review)return;
  const plan=review,suppress=$('placement-hide-warnings')?.checked;
  productionBusy=true;
  search.disabled=true;picker.disabled=true;
  let next;
  try{
   next=await api.request('commitScenePlacement',{projectId:owner.id,token:plan.token});
   if(suppress&&plan.conflicts.length)writePreference(calendarWarningPreference,false);
  }catch(error){
   review=undefined;picker.selectedIndex=-1;result.textContent='';
   throw error;
  }finally{productionBusy=false;search.disabled=false;picker.disabled=false;}
  closeModal();
  await useState(next);
  document.querySelector('[data-action="add-linked-scene"]')?.focus({preventScroll:true});
  toast(plan.from?'Scene moved on the shooting schedule.':'Scene added to the shooting schedule.');
 }
 search.addEventListener('input',filter);
 picker.addEventListener('change',refreshReview);
 filter();search.focus();
}

function castLose(d,who,c){
 const release=!c.loseAt&&!locked()?Availability.castRelease(project,d,who,c):null;
 const note=c.loseAt?'Manual release. Clear to use automatic timing.':release?
  'Automatic · '+(release.source==='wrap'?'estimated wrap':'end of availability')+(release.offset>(c.offset||0)?' · next day':'')+'. Type to override.':
  'Leave blank to use estimated wrap or the end of recorded availability when known.';
 return {value:c.loseAt||release?.time||'',note};
}
function castLoseField(d,who,c,path){
 const {value,note}=castLose(d,who,c);
 return field('Lose at',path+'.loseAt','time',{value,note:`<span data-cast-release-note>${esc(note)}</span>`,extra:'data-cast-release'});
}
function refreshCastLoseFields(){
 for(const input of document.querySelectorAll('[data-cast-release]')){
  const path=input.dataset.clockTime;
  if(clockDrafts.has(clockKey(path)))continue;
  const c=at(path.slice(0,-'.loseAt'.length));
  const who=c&&project.people.find(p=>p.id===c.personId);
  if(!who||!day())continue;
  const {value,note}=castLose(day(),who,c);
  input.value=showTime(value);
  input.dataset.timeSaved=value;
  input.closest('label').querySelector('[data-cast-release-note]').textContent=note;
 }
}
function calls(type){
 const d=day(),people=activePeople().filter(p=>p.type===type);return `<p class="tiny">New ${type==='cast'?'cast':'crew'} calls default to ${type==='cast'?'the shooting call':'the general crew call'} (${esc(showTime(CallDefaults.base(project,d,type==='cast'?'shooting':'crew'))||'not entered')}). Existing personal calls stay unchanged. Advanced contains preparation, release and day offset.</p>${people.length?people.map(who=>{const i=d.calls.findIndex(c=>c.personId===who.id),c=d.calls[i],p=`days.${di()}.calls.${i}`;return `<details class="row-card call-card" data-call-card="${esc(who.id)}" data-availability-person="${who.id}" ${readPreference('call-cards:'+callScope(type),{})[who.id]!==false?'open':''}><summary class="row-title"><strong>${esc(who.name)}<small class="tiny"> / ${esc(who.character||who.role||who.department)}</small></strong><label class="check"><input type="checkbox" data-attend="${who.id}" ${c?'checked':''} ${locked()?'disabled':''}> Called</label></summary><div class="call-card-body"><div class="call-availability"></div>${c?`<div class="form-grid">${field('Personal call',p+'.call','time',{note:c.call?'Personal call':CallDefaults.resolve(project,d,who,c)?'Inherits '+esc(showTime(CallDefaults.resolve(project,d,who,c)))+' ('+(c.callBasis==='shooting'?'shooting call':'general crew call')+')':'No base time entered; choose a personal call'})}<details class="call-advanced field wide" data-call-advanced="${esc(who.id)}" ${readPreference('call-advanced:'+callScope(type),{})[who.id]?'open':''}><summary>Advanced · other call times</summary><div class="form-grid">${field('Day offset',p+'.offset','number',{extra:'min="0" max="3" step="1"'})}${type==='cast'?field('Pickup',p+'.pickup','time')+field('Makeup',p+'.makeup','time')+field('Wardrobe',p+'.wardrobe','time')+field('Blocking / rehearsal',p+'.block','time')+field('Ready / on set',p+'.ready','time')+castLoseField(d,who,c,p):field('Release / end',p+'.loseAt','time',{note:'Optional release. Earlier than call means next local day; availability warnings check Personal Call/start only.'})}</div></details>${field(type==='cast'?'Status':'Status / call label (e.g. O/C)',p+'.status')}${field('Day notes',p+'.notes','textarea',{wide:true})}</div>`:''}</div></details>`;}).join(''):'<p class="empty">Add '+type+' in Production Info first.</p>'}`;
}
function notes(){return `${field('Display key-position phone numbers beneath their positions',`days.${di()}.layout.includeKeyPhones`,'checkbox',{wide:true,note:'Off by default. Uses an explicitly linked crew record or one unique exact-name match. Other cast/crew contact printing remains separate.'})}<details class="phone-links"><summary>Choose crew records for key-position phones</summary><p class="tiny">Links follow stable crew IDs. Position names remain editable below; an empty position stays hidden. Unlinked or ambiguous names do not print a guessed phone number.</p><div class="form-grid">${Details.positions.map(([key,label])=>field(label+' phone source',`days.${di()}.sheetOverrides.${key}PersonId`,'select',{value:Object.hasOwn(day().sheetOverrides,key+'PersonId')?day().sheetOverrides[key+'PersonId']:project.sheetDefaults[key+'PersonId']||'',items:activePeople().filter(p=>p.type==='crew'),empty:'Unique matching position name'})).join('')}</div></details><div class="form-grid">${inherited('Production notes','notes','textarea',{wide:true,rows:6})}${sheetField('safety')}${departmentGrid()}${['director','producer','upm','firstAD','secondAD'].map(k=>sheetField(k)).join('')}</div>`;}
function background(){const p=`days.${di()}.background`;return `<p class="tiny">Daily quantities feed the front sheet and catering totals.</p><button data-action="add-background">+ Add stand-ins / background</button>${day().background.map((b,i)=>`<article class="row-card"><div class="form-grid">${field('Type',p+`.${i}.type`,'select',{items:['stand-in','background'],empty:null})}${field('Quantity',p+`.${i}.quantity`,'number',{extra:'min="0" max="10000" step="1"'})}${field('Description',p+`.${i}.description`)}${field('Call',p+`.${i}.call`,'time')}${field('Instructions',p+`.${i}.notes`,'textarea',{wide:true})}</div><button data-remove="background:${i}">Remove</button></article>`).join('')}`;}
const forecastAttempts=new Map();
let forecastReady=false;
function weatherContext(){
 const selected=day(),location=primaryLocation(),zone=effectiveZone();
 const key=WeatherState.key(selected,location,zone);
 return {selected,location,zone,key,id:JSON.stringify([project.id,selected.id,key])};
}
function weatherStatus(){
 const {selected,location,zone,id,key}=weatherContext(),current=selected.weather;
 const attempt=forecastAttempts.get(id);
 if(attempt?.owner===project&&attempt.pending)return 'Getting the National Weather Service forecast…';
 const manual=WeatherState.manual(current);
 if(attempt?.owner===project&&attempt.reason)return attempt.reason+(manual?' Manual weather kept.':'');
 if(manual)return 'Manual weather. Automatic forecasts are paused for this sheet.';
 const unavailable=WeatherState.unavailable(selected,location,zone);
 if(unavailable)return unavailable;
 if(WeatherState.fresh(current,key)){
  const coverage=current.highC===null?' Night only.':current.lowC===null?' Daytime only.':'';
  return 'National Weather Service forecast saved.'+coverage+' Review it for this date and location.';
 }
 return 'Waiting for the National Weather Service forecast.';
}
function weatherSummary(){
 const {selected,key}=weatherContext(),current=selected.weather;
 if(current.mode==='nws'&&!WeatherState.fresh(current,key)||!WeatherState.hasSummary(current)&&!WeatherState.manual(current))return '';
 return Temperature.summary(current.summary,tempMode());
}
function conditionMarkup(){
 const {selected,location,zone}=weatherContext(),label=Details.weatherIcon(project,selected,location,zone);
 return label==='None'?'':WeatherState.icon(label)+' '+esc(label);
}
function refreshWeatherEditor(){
 if(!$('weather-status'))return;
 $('weather-status').textContent=weatherStatus();
 $('weather-condition').innerHTML=conditionMarkup();
 const retry=document.querySelector('[data-action="forecast"]');
 if(retry)retry.textContent=WeatherState.manual(day().weather)?'Use automatic forecast…':'Refresh forecast';
 const prefix=`days.${di()}`,summary=document.querySelector(`[data-bind="${prefix}.weather.summary"]`);
 if(summary&&summary!==document.activeElement)summary.value=weatherSummary();
 const approved=document.querySelector(`[data-bind="${prefix}.weather.approved"]`);
 if(approved)approved.checked=day().weather.approved;
 for(const key of ['high','low']){
  const path=prefix+'.sheetOverrides.'+key,input=document.querySelector(`[data-temperature="${path}"]`);
  if(!input||input===document.activeElement||temperatureDrafts.has(project.id+':'+path))continue;
  const value=Details.temperature(project,day(),primaryLocation(),effectiveZone(),key);
  input.dataset.temperatureSaved=value;
  input.value=Temperature.format(value,tempMode());
 }
}
async function requestForecast({force=false,replaceManual=false}={}){
 if(!forecastReady||view!=='daily'||!day()||locked()||document.body.inert)return;
 const ctx=weatherContext(),owner=project,oldWeather=JSON.stringify(ctx.selected.weather);
 const unavailable=WeatherState.unavailable(ctx.selected,ctx.location,ctx.zone);
 const existing=forecastAttempts.get(ctx.id);
 if(unavailable||(!replaceManual&&WeatherState.manual(ctx.selected.weather))||existing?.owner===owner&&existing.pending||
    !force&&(existing?.owner===owner&&existing.reason||WeatherState.fresh(ctx.selected.weather,ctx.key)&&Object.hasOwn(ctx.selected.weather,'condition'))){
  refreshWeatherEditor();
  return;
 }
 const attempt={owner,pending:true,reason:''};
 forecastAttempts.set(ctx.id,attempt);
 const current=()=>forecastReady&&project===owner&&view==='daily'&&!document.body.inert&&day()?.id===ctx.selected.id&&!locked()&&
  weatherContext().key===ctx.key&&JSON.stringify(day().weather)===oldWeather&&forecastAttempts.get(ctx.id)===attempt;
 refreshWeatherEditor();
 try{
  await flush();
  if(!current())return;
  const result=await api.request('forecast',{projectId:owner.id,dayId:ctx.selected.id,context:ctx.key,force,replaceManual});
  if(!current()||result.key!==ctx.key)return;
  const {fromCache,...weather}=result;
  if(!fromCache){ctx.selected.weather=weather;mark();}
 }catch(error){
  if(current())attempt.reason='Forecast unavailable. '+String(error.message).replace(/^Error invoking remote method[^:]+: Error: /,'')+' Retry when available.';
 }finally{
  attempt.pending=false;
  if(!attempt.reason&&forecastAttempts.get(ctx.id)===attempt)forecastAttempts.delete(ctx.id);
  if(project===owner&&view==='daily'&&day()?.id===ctx.selected.id)refreshWeatherEditor();
 }
}
function weather(){
 const p=`days.${di()}.weather`,manual=WeatherState.manual(day().weather);
 return `<p class="tiny">Daily Sheet can request forecasts using the shooting coordinates. Sunrise, sunset and twilight calculate offline.</p>
 <p id="weather-status" class="inline-notice" role="status">${esc(weatherStatus())}</p><p id="weather-condition">${conditionMarkup()}</p>
 <div class="form-grid">${field('Weather summary',p+'.summary','textarea',{wide:true,rows:4,value:weatherSummary()})}
 ${['high','low','weatherIcon'].map(k=>sheetField(k)).join('')}${field('Weather reviewed for this date / location',p+'.approved','checkbox',{wide:true})}</div>
 <div class="toolbar"><button data-action="forecast">${manual?'Use automatic forecast…':'Refresh forecast'}</button><button data-action="manual-weather">Use manual / offline</button></div>
 <p class="tiny">The National Weather Service uses the shooting coordinates for supported U.S. locations and roughly seven days of forecasts.</p>${solarEditor()}`;
}
function layoutRow(key,layout,sequence,custom){
 const index=sequence.indexOf(key),item=custom.get(key),title=item?.title||sectionLabel[key]||'Untitled custom section';
 const show=item?'':`<label><input data-hide="${key}" type="checkbox" ${!layout.hidden.includes(key)?'checked':''} ${key==='logistics'?'disabled':''}> Show</label>`;
 if(index<0)return `<div><span>${esc(title)}</span><small>${key==='crew'?'Fixed on back':'Fixed in header'}</small>${show}</div>`;
 return `<div data-layout-row="${esc(key)}" draggable="true"><span data-layout-order-name>${esc(title)}</span>${show}<button data-layout-move="${esc(key)}:up" ${index===0?'disabled':''} aria-label="Move ${esc(title)} up">↑</button><button data-layout-move="${esc(key)}:down" ${index===sequence.length-1?'disabled':''} aria-label="Move ${esc(title)} down">↓</button></div>`;
}
function layout(){
 const d=day(),l=d.layout,p=`days.${di()}.layout`,selected=currentLayoutPreset(l);
 const custom=new Map(l.custom.map(c=>[layoutCustomKey(c),c])),keys=Layouts.order(l,layoutCustomKey),sequence=keys.filter(k=>Layouts.movable(l,k));
 const row=k=>layoutRow(k,l,sequence,custom);
 const chooser=`<div class="layout-preset-controls"><label class="field">Presets<select id="layout-preset"><optgroup label="Built-in presets">${options(Layouts.builtIns,selected,null)}</optgroup>${savedTemplates.length?`<optgroup label="Saved templates">${options(savedTemplates,selected,null)}</optgroup>`:''}</select></label><button data-action="reload-layout-preset">Reload Preset</button><div class="layout-preset-status"><span id="layout-modified" class="tiny" role="status" hidden>Modified. Use Save Template to keep these layout changes.</span><button class="text-button" data-action="undo-layout-preset" hidden>Undo preset change</button></div></div>`;
 const controls=`<div class="form-grid">${chooser}${field('D/N and INT/EXT scene strip colors',p+'.sceneColors','checkbox')}${field('Include personal phone / email in PDF',p+'.includeContacts','checkbox')}</div>`;
 const ordered=`<h3>Section order &amp; visibility</h3><p class="tiny layout-section-help">Drag a section above or below another, or use its up and down buttons.</p>${l.preset==='gcasper'?'<h4 class="layout-page-heading">Front page</h4>':''}<div class="section-order">${l.preset==='gcasper'?row('logistics'):''}${sequence.map(row).join('')}</div>${l.preset==='gcasper'?`<h4 class="layout-page-heading">Back page</h4><div class="section-order">${row('crew')}</div>`:''}`;
 const editors=l.custom.map((c,i)=>`<article class="row-card" data-layout-custom="${esc(layoutCustomKey(c))}"><div class="form-grid">${field('Heading',p+`.custom.${i}.title`,'text',{wide:true})}${field('Text',p+`.custom.${i}.text`,'textarea',{wide:true})}</div><button class="text-button" data-remove="custom:${i}">Remove section</button></article>`).join('');
 const unplaced=d.unplacedCustom?.length?`<details class="layout-unplaced"><summary>Unplaced custom sections (${d.unplacedCustom.length})</summary><p class="tiny">These draft notes are kept here until you add them to the sheet or recall their template.</p>${d.unplacedCustom.map(item=>`<article class="row-card"><strong>${esc(item.title||'Untitled custom section')}</strong><pre>${esc(item.text)}</pre><button data-restore-layout-section="${esc(item.id)}" ${l.custom.length>=20?'disabled':''}>Add to sheet</button></article>`).join('')}</details>`:'';
 return `${controls}<p class="inline-notice">Hidden sections remain editable. Emergency logistics always prints.</p>${ordered}<h3 class="row-card">Custom sections</h3>${editors}<button data-action="custom-section" ${l.custom.length>=20?'disabled':''}>+ Add custom section</button>${unplaced}<div class="layout-save"><button class="primary" data-action="save-layout-template">Save Template…</button></div>`;
}
function currentLayoutPreset(layout){return savedTemplates.some(item=>item.id===layout.templateId)?layout.templateId:Layouts.draftPreset(layout.preset);}
function presetSource(value){
 const custom=savedTemplates.find(item=>item.id===value);
 if(custom)return {template:custom.layout,id:custom.id};
 if(Layouts.builtIns.some(item=>item.id===value))return {template:Layouts.defaults(value)};
 throw Error('Choose an available preset.');
}
function layoutDraft(d){return {layout:d.layout,unplacedCustom:d.unplacedCustom||[]};}
function putLayoutDraft(d,state){
 d.layout=state.layout;
 if(state.unplacedCustom.length)d.unplacedCustom=state.unplacedCustom;
 else delete d.unplacedCustom;
}
function refreshPresetControls(){
 const edited=$('layout-modified');
 if(!edited||view!=='layout'||locked())return;
 const d=day(),undo=layoutRecallUndo.get(layoutScopeId());
 edited.hidden=Layouts.matches(d.layout,presetSource(currentLayoutPreset(d.layout)).template);
 document.querySelector('[data-action="undo-layout-preset"]').hidden=!undo||undo.after!==JSON.stringify(layoutDraft(d));
}
function chooseLayoutPreset(value){
 if(view!=='layout'||locked())return;
 const d=day(),before=clone(layoutDraft(d));
 try{
  const {template,id}=presetSource(value),next=Layouts.recall(d,template,id,layoutCustomKey),after=JSON.stringify(next);
  if(JSON.stringify(before)===after)return refreshPresetControls();
  putLayoutDraft(d,next);
  layoutRecallUndo.set(layoutScopeId(),{before,after});
  mark();renderDaily();
 }catch(e){error(e);renderDaily();}
}
function undoLayoutPreset(){
 if(view!=='layout'||locked())return;
 const d=day(),scope=layoutScopeId(),undo=layoutRecallUndo.get(scope);
 if(!undo||undo.after!==JSON.stringify(layoutDraft(d)))return;
 putLayoutDraft(d,undo.before);
 layoutRecallUndo.delete(scope);mark();renderDaily();$('layout-preset').focus({preventScroll:true});
}
function restoreLayoutSection(id){
 if(view!=='layout'||locked())return;
 const d=day(),item=d.unplacedCustom?.find(item=>item.id===id);
 if(!item||d.layout.custom.length>=20)return;
 const unplacedCustom=d.unplacedCustom.filter(item=>item.id!==id);
 const layout={...d.layout,custom:[...d.layout.custom,{...item}]};
 if(layout.sectionOrder)layout.sectionOrder=[...layout.sectionOrder,Layouts.customKey(item)];
 putLayoutDraft(d,{layout,unplacedCustom});mark();renderDaily();
}
function saveLayoutTemplate(){
 if(view!=='layout'||locked())return;
 const projectId=project.id,selectedDay=day(),selectedLayout=selectedDay.layout,dayId=selectedDay.id;
 modal('Save Template',`<label class="field">Template name<input id="layout-template-name" maxlength="120" autocomplete="off" required></label><p>Save the paper, appearance, section order, visibility and custom headings for use in any production on this device. Written section text and contact-printing preferences stay with the draft.</p>`,[{label:'Save Template',primary:true,run:async()=>{
  const input=$('layout-template-name'),{display:name}=Layouts.name(input.value);
  await flush();
  if(!$('modal').open||$('layout-template-name')!==input)return;
  if(project.id!==projectId||day()?.id!==dayId||day().layout!==selectedLayout||locked())throw Error('The draft changed. Open Save Template again.');
  productionBusy=true;
  try{
   const template=await api.request('saveLayoutPreset',{projectId,dayId,version,name});
   savedTemplates.push(template);
   savedTemplates.sort((a,b)=>a.name.localeCompare(b.name));
   for(const [i,item] of selectedLayout.custom.entries())if(!item.id)item.id=template.layout.custom[i].id;
   selectedLayout.templateId=template.id;
   mark();await flush();
  }finally{productionBusy=false;}
  closeModal();renderDaily();toast('Template saved: '+name);
 }}]);
 const input=$('layout-template-name');
 input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('modal-actions').querySelector('[data-modal-action]').click();}});
 input.focus();
}
const callListQueries=new Map();
function callListTools(type){return `<div class="call-list-tools"><label>Search ${type}<input type="search" data-call-search="${type}" value="${esc(callListQueries.get(callScope(type))||'')}" placeholder="Find a name, character or role"></label><div class="toolbar"><button data-call-collapse="all">Collapse all</button><button data-call-expand="all">Expand all</button><span data-call-count role="status"></span></div></div>`;}
function filterCallRows(){const pane=document.querySelector('[data-call-scope]');if(!pane)return;const query=(callListQueries.get(pane.dataset.callScope)||'').normalize('NFKC').trim().toLowerCase();let count=0;for(const row of pane.querySelectorAll('[data-availability-person]')){const who=project.people.find(p=>p.id===row.dataset.availabilityPerson);row.hidden=!!query&&![who?.name,who?.character,who?.role,who?.department].join(' ').normalize('NFKC').toLowerCase().includes(query);if(!row.hidden)count++;}const status=pane.parentElement.querySelector('[data-call-count]');if(status)status.textContent=count+' of '+pane.querySelectorAll('[data-availability-person]').length;}
document.addEventListener('input',e=>{if(!e.target.dataset.callSearch)return;callListQueries.set(callScope(e.target.dataset.callSearch),e.target.value);filterCallRows();document.querySelector('[data-call-scope]').scrollTop=0;});
document.addEventListener('toggle',e=>{const el=e.target;if(!el.matches?.('[data-call-card]')||!el.isConnected)return;const scope=el.closest('[data-call-scope]')?.dataset.callScope;if(!scope)return;const key='call-cards:'+scope,pref=readPreference(key,{});if(pref[el.dataset.callCard]!==el.open){pref[el.dataset.callCard]=el.open;writePreference(key,pref);}},true);
const callScope=type=>project.id+':'+day().id+':'+type;
function captureCallView(scope,personId){const pane=document.querySelector('[data-call-scope]');if(!pane||pane.dataset.callScope!==scope)return null;const rows=[...pane.querySelectorAll('[data-availability-person]')],box=pane.getBoundingClientRect(),active=document.activeElement,focusRow=active?.closest('[data-availability-person]'),visible=row=>{const r=row.getBoundingClientRect();return !row.hidden&&r.bottom>box.top&&r.top<box.bottom;},anchor=rows.find(row=>row.dataset.availabilityPerson===personId)||rows.find(row=>row===focusRow&&visible(row))||rows.find(visible);let focus=null;if(personId)focus={personId,kind:'attend'};else if(focusRow&&pane.contains(active)){if(active.dataset.attend)focus={personId:focusRow.dataset.availabilityPerson,kind:'attend'};else if(active.matches('[data-call-card]>summary'))focus={personId:focusRow.dataset.availabilityPerson,kind:'card-summary'};else if(active.matches('[data-call-advanced]>summary'))focus={personId:focusRow.dataset.availabilityPerson,kind:'summary'};else if(active.dataset.bind)focus={personId:focusRow.dataset.availabilityPerson,kind:'field',field:active.dataset.bind.split('.').at(-1),start:active.selectionStart,end:active.selectionEnd};}return {scope,top:pane.scrollTop,left:pane.scrollLeft,x:window.scrollX,y:window.scrollY,anchor:anchor?.dataset.availabilityPerson,anchorTop:anchor?.getBoundingClientRect().top,relativeTop:anchor?anchor.getBoundingClientRect().top-box.top:0,focus};}
function restoreCallView(state){if(!state)return;const pane=document.querySelector('[data-call-scope]');if(!pane||pane.dataset.callScope!==state.scope)return;const rows=[...pane.querySelectorAll('[data-availability-person]')],anchor=rows.find(row=>row.dataset.availabilityPerson===state.anchor);pane.querySelector(':scope>[data-call-scroll-tail]')?.remove();pane.scrollTop=state.top;pane.scrollLeft=state.left;if(anchor){const wanted=Math.max(0,pane.scrollTop+anchor.getBoundingClientRect().top-pane.getBoundingClientRect().top-state.relativeTop),maximum=pane.scrollHeight-pane.clientHeight;if(wanted>maximum){const tail=document.createElement('div');tail.dataset.callScrollTail='';tail.setAttribute('aria-hidden','true');tail.style.height=Math.ceil(wanted-maximum+1)+'px';pane.append(tail);}pane.scrollTop=wanted;}window.scrollTo(state.x,state.y);if(anchor)window.scrollTo(state.x,window.scrollY+anchor.getBoundingClientRect().top-state.anchorTop);const row=rows.find(row=>row.dataset.availabilityPerson===state.focus?.personId),control=state.focus?.kind==='attend'?row?.querySelector('[data-attend]'):state.focus?.kind==='summary'?row?.querySelector('[data-call-advanced]>summary'):state.focus?.kind==='card-summary'?row?.querySelector(':scope>summary'):[...(row?.querySelectorAll('[data-bind]')||[])].find(el=>el.dataset.bind.split('.').at(-1)===state.focus?.field);if(control){control.focus({preventScroll:true});if(state.focus.kind==='field'&&typeof state.focus.start==='number'&&control.setSelectionRange)control.setSelectionRange(state.focus.start,state.focus.end);}}
// Keep the acted row anchored when the final expanded form shrinks. Drop the
// temporary empty scroll room once the user is back within the natural range.
document.addEventListener('scroll',event=>{const pane=event.target;if(!pane.matches?.('[data-call-scope]'))return;const tail=pane.querySelector(':scope>[data-call-scroll-tail]');if(tail&&pane.scrollTop<pane.scrollHeight-pane.clientHeight-tail.offsetHeight-1)tail.remove();},true);
function refreshCallList(position){const pane=document.querySelector('[data-call-scope]');if(!pane||!['cast','crew'].includes(section)||view!=='daily'){mark();return render();}pane.innerHTML=calls(section);bindFields();filterCallRows();mark();restoreCallView(position);}
document.addEventListener('toggle',event=>{const el=event.target;if(!el.matches?.('[data-call-advanced]'))return;const scope=el.closest('[data-call-scope]')?.dataset.callScope;if(!scope)return;const key='call-advanced:'+scope,pref=readPreference(key,{});if(pref[el.dataset.callAdvanced]!==el.open){pref[el.dataset.callAdvanced]=el.open;writePreference(key,pref);}},true);
const layoutCustomKeys=new WeakMap();
function layoutCustomKey(custom){
 if(custom.id)return Layouts.customKey(custom);
 if(!layoutCustomKeys.has(custom))layoutCustomKeys.set(custom,uid());
 return 'custom:'+layoutCustomKeys.get(custom);
}
function layoutControlKey(el){
 const custom=el.closest('[data-layout-custom]')?.dataset.layoutCustom;
 if(custom)return custom+':'+(el.dataset.bind?.split('.').at(-1)||'remove');
 return el.dataset.bind||el.dataset.layoutMove||el.dataset.hide||el.dataset.action||(el.id==='layout-preset'?el.id:null);
}
function captureLayoutView(scope){
 const pane=document.querySelector('[data-layout-scope]');
 if(pane?.dataset.layoutScope!==scope)return null;
 const active=document.activeElement;
 return {top:pane.scrollTop,x:window.scrollX,y:window.scrollY,unplacedOpen:pane.querySelector('.layout-unplaced')?.open||false,
  focus:pane.contains(active)?layoutControlKey(active):null,
  selection:typeof active.selectionStart==='number'?[active.selectionStart,active.selectionEnd,active.selectionDirection]:null,
  textareas:new Map([...pane.querySelectorAll('textarea')].map(el=>[layoutControlKey(el),{height:el.style.height,top:el.scrollTop}]))};
}
function restoreLayoutView(state){
 if(!state)return;
 const pane=document.querySelector('[data-layout-scope]'),unplaced=pane.querySelector('.layout-unplaced');
 if(unplaced)unplaced.open=state.unplacedOpen;
 for(const el of pane.querySelectorAll('input,select,textarea,button')){
  const key=layoutControlKey(el),textarea=state.textareas.get(key);
  if(textarea){el.style.height=textarea.height;el.scrollTop=textarea.top;}
  if(key&&key===state.focus){
   const control=el.disabled&&el.dataset.layoutMove?el.parentElement.querySelector('[data-layout-move]:not(:disabled)'):el;
   control?.focus({preventScroll:true});
   if(state.selection&&control?.setSelectionRange)control.setSelectionRange(...state.selection);
  }
 }
 pane.scrollTop=state.top;
 window.scrollTo(state.x,state.y);
}
function renderDaily(layoutPositionOverride){
 const scope=project.id+':'+day().id;
 const priorPreview=$('preview');
 const previewTop=priorPreview?.dataset.scope===scope?priorPreview.parentElement.scrollTop:0;
 const priorPages=priorPreview?.dataset.scope===scope?[...priorPreview.children]:[];
 const dedicated=view==='layout',current=section,callList=!dedicated&&!locked()&&['cast','crew'].includes(current);
 const layoutScope=dedicated?project.id+':'+day().id:'';
 const position=callList?captureCallView(callScope(current)):null,layoutPosition=dedicated?(layoutPositionOverride||captureLayoutView(layoutScope)):null;
 const body=locked()?'<div class="inline-notice"><h3>Issued snapshot</h3><p>The preview shows the approved values from this revision. Its original PDF exports unchanged. Production registers may continue to evolve.</p><p>Create a new draft to edit this day using current production records.</p></div>':dedicated?layout():({overview,logistics,schedule,cast:()=>calls('cast'),crew:()=>calls('crew'),notes,background,weather}[current])();
 const navigation=dedicated?'':`<aside class="panel"><div class="panel-header"><span class="panel-title">Sheet sections</span></div><div class="section-nav">${Object.entries(labels).map(([k,t])=>`<button data-section="${k}" class="${k===current?'active':''}">${t}</button>`).join('')}</div></aside>`;
 const editorScope=dedicated?`data-layout-scope="${esc(layoutScope)}"`:callList?`data-call-scope="${esc(callScope(current))}"`:'';
 $('content').innerHTML=`${locked()?`<div class="locked"><span>Issued revision is frozen. Its original PDF will export unchanged.</span><button data-action="new-draft">Create new draft</button></div>`:''}<div id="availability-alerts" aria-live="polite"></div><div class="workspace${dedicated?' layout-workspace':''}">${navigation}<div class="panel${callList?' call-list-panel':''}"><div class="panel-header"><span class="panel-title">${dedicated?'Template &amp; Layout':esc(labels[current])}</span><span class="tiny">${locked()?'READ ONLY':'AUTOSAVE'}</span></div>${callList?callListTools(current):''}<div class="panel-body editor-scroll" ${editorScope}>${body}</div></div><section class="panel preview-panel"><div class="panel-header"><span class="panel-title">Print preview</span><div class="preview-tools"><button data-action="refresh-preview">Refresh</button><button data-action="pdf">PDF</button></div></div><div class="preview-wrap" tabindex="0" aria-label="Call sheet print preview"><div id="preview" data-scope="${esc(scope)}"></div></div><p class="tiny panel-body" id="preview-note">Loading local preview…</p></section></div>`;
 const preview=$('preview');
 preview.replaceChildren(...priorPages);
 preview.parentElement.scrollTop=previewTop;
 bindFields();filterCallRows();refreshAvailabilityWarnings();refreshPreview();refreshPresetControls();restoreCallView(position);restoreLayoutView(layoutPosition);
 if(view==='daily')void requestForecast();
}
function layoutScopeId(){return project?.id+':'+day()?.id;}
function moveLayoutSection(source,target,edge,position){
 if(view!=='layout'||locked())return;
 const l=Layouts.move(day().layout,source,target,edge,layoutCustomKey);
 if(!l)return;
 day().layout=l;mark();renderDaily(position);
}
function stepLayoutSection(value){
 const split=value.lastIndexOf(':'),source=value.slice(0,split),up=value.slice(split+1)==='up';
 const l=day().layout,keys=Layouts.order(l,layoutCustomKey).filter(key=>Layouts.movable(l,key));
 const index=keys.indexOf(source),target=keys[index+(up?-1:1)];
 if(index>=0&&target)moveLayoutSection(source,target,up?'before':'after');
}
const layoutDragType='application/x-script-call-layout';
function clearLayoutDrop(){
 if(layoutDrag?.target){layoutDrag.target.classList.remove('layout-insert-before','layout-insert-after');layoutDrag.target=null;}
}
document.addEventListener('pointerdown',e=>{
 const row=e.target.closest('[data-layout-row]');
 layoutPointer=row?{row,position:captureLayoutView(layoutScopeId()),interactive:!!e.target.closest('button,input,label,select,textarea')}:null;
});
document.addEventListener('dragstart',e=>{
 const row=e.target.closest('[data-layout-row]');
 if(!row)return;
 if(view!=='layout'||locked()||layoutPointer?.row!==row||layoutPointer.interactive){e.preventDefault();return;}
 layoutDrag={row,key:row.dataset.layoutRow,scope:layoutScopeId(),dirty,token:uid(),position:layoutPointer.position};
 e.dataTransfer.effectAllowed='move';e.dataTransfer.setData(layoutDragType,layoutDrag.token);
});
function layoutDrop(e,drag){
 const target=e.target.closest('[data-layout-row]');
 if(!target||target===drag.row||drag.scope!==layoutScopeId()||dirty!==drag.dirty||!target.closest('[data-layout-scope]'))return null;
 const rect=target.getBoundingClientRect(),edge=e.clientY<rect.top+rect.height/2?'before':'after';
 return {target,edge};
}
document.addEventListener('dragover',e=>{
 const drag=layoutDrag;
 if(!drag||!e.dataTransfer.types.includes(layoutDragType))return;
 const drop=layoutDrop(e,drag);
 clearLayoutDrop();
 if(!drop)return;
 e.preventDefault();e.dataTransfer.dropEffect='move';
 drag.target=drop.target;drop.target.classList.add('layout-insert-'+drop.edge);
});
document.addEventListener('dragleave',e=>{if(layoutDrag?.target&&!layoutDrag.target.contains(e.relatedTarget))clearLayoutDrop();});
function layoutDragPosition(drag){
 const current=captureLayoutView(drag.scope);
 if(current&&drag.position?.focus)Object.assign(current,{focus:drag.position.focus,selection:drag.position.selection});
 return current;
}
function finishLayoutDrag(){
 clearLayoutDrop();layoutDrag=null;layoutPointer=null;
}
document.addEventListener('dragend',()=>{
 if(!layoutDrag)return;
 const drag=layoutDrag;finishLayoutDrag();
 if(view==='layout'&&dirty===drag.dirty)restoreLayoutView(layoutDragPosition(drag));
});
document.addEventListener('drop',e=>{
 const drag=layoutDrag;
 if(!drag||e.dataTransfer.getData(layoutDragType)!==drag.token)return;
 e.preventDefault();
 const drop=layoutDrop(e,drag),position=layoutDragPosition(drag);finishLayoutDrag();
 if(drop)moveLayoutSection(drag.key,drop.target.dataset.layoutRow,drop.edge,position);
 else restoreLayoutView(position);
});
function lunchField(){const lunch=Lunch.resolve(project,day());return field('Lunch',`days.${di()}.overrides.meal`,'time',{value:lunch.time,note:`<span id="lunch-hint">${lunchHint()}</span>`})+field('Lunch date',`days.${di()}.mealOffset`,'select',{value:lunch.offset,disabled:lunch.automatic,extra:'data-lunch-offset',items:[{id:0,name:'Shoot date'},{id:1,name:'Following date (+1 day)'}],empty:null});}
function lunchHint(){const lunch=Lunch.resolve(project,day());if(lunch.shortShift)return esc(lunch.reason);return lunch.automatic?'Automatic · crew call + 6 hours'+(lunch.offset?' · following date (+1 day)':'')+(lunch.reason?' · '+esc(lunch.reason):lunch.time?'':' · enter a crew call first'):'Manual / retained legacy lunch. <button data-action="lunch-auto" type="button" '+(locked()?'disabled':'')+'>Use crew call + 6 hours</button>';}
function refreshLunchHint(){if($('lunch-hint'))$('lunch-hint').innerHTML=lunchHint();const offset=document.querySelector('[data-lunch-offset]');if(offset){const lunch=Lunch.resolve(project,day());offset.disabled=locked()||lunch.automatic;offset.value=String(lunch.offset);}}
function refreshLunchFields(){
 const d=day();if(!d)return;
 const lunch=Lunch.resolve(project,d),path=`days.${di()}.overrides.meal`;
 const input=document.querySelector(`[data-clock-time="${path}"]`);
 if(lunch.automatic&&input){
  input.dataset.timeSaved=lunch.time;
  if(!clockDrafts.has(clockKey(path)))input.value=showTime(lunch.time);
 }
 refreshLunchHint();
}
function companyImageEditor(){const image=project.companyImage,custom=image?.mode==='image',none=image?.mode==='none',src=custom?'data:image/png;base64,'+image.chunks.join(''):'assets/SP_PURPLE.png';return `<fieldset class="company-image-editor"><legend>Company / header image</legend>${none?'<p>No image will print.</p>':`<img class="company-image-preview" src="${esc(src)}" alt="${custom?'Current company header image':'Default SP image'}">`}<p>${custom?esc(image.name):none?'Image explicitly removed':'Default SP image'}</p><div class="toolbar"><button data-action="company-image">${custom?'Replace':'Choose'} image…</button><button data-action="company-image-remove" ${none?'disabled':''}>Remove image</button><button data-action="company-image-default" ${!custom&&!none?'disabled':''}>Restore SP image</button></div><p class="tiny">PNG or JPEG, up to 5 MB / 24 megapixels. Images fit proportionally inside the header box. Stored in this production and portable exports; never uploaded. Issued PDFs keep their original image.</p></fieldset>`;}
async function setCompanyImage(image){project.companyImage=image;mark();await flush();renderProduction();}
async function chooseCompanyImage(){return transition(async()=>{const id=project.id,button=document.querySelector('[data-action="company-image"]');if(button)button.disabled=true;try{const result=await api.request('chooseCompanyImage',{projectId:id});if(project.id!==id||result.canceled)return;if(!result.image)throw Error('No usable image was returned.');await setCompanyImage(result.image);}finally{if(button?.isConnected)button.disabled=false;}});}
const solarLabels={sunrise:'Sunrise',sunset:'Sunset',dawn:'Civil dawn',dusk:'Civil twilight (evening)'};
function solarEditor(){return `<fieldset><legend>Sun & civil twilight</legend><div id="solar-summary" aria-live="polite">Calculating for the selected shooting date and location…</div><p class="tiny">Calculated offline using SunCalc. Civil dawn / twilight use the sun’s center 6° below the horizon. Estimates vary with terrain and atmosphere. Uses this day’s time zone and the selected time display.</p><div class="toolbar"><button data-action="solar-edit" ${locked()?'disabled':''}>Manual solar times…</button><button data-action="solar-reset" ${locked()||!day().solarOverrides?'disabled':''}>Use calculated times</button></div></fieldset>`;}
function solarTime(s,key){if(!s?.[key])return 'No event / not available';const date=new Intl.DateTimeFormat('en-CA',{timeZone:s.zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(s[key])),parts=new Intl.DateTimeFormat('en-GB',{timeZone:s.zone,hourCycle:'h23',hour:'2-digit',minute:'2-digit'}).format(new Date(s[key]));return showTime(parts)+(date!==s.date?' · '+date:'')+(s.manualKeys?.includes(key)?' · manual':'');}
function refreshSolarSummary(s){if(!$('solar-summary')||!s)return;$('solar-summary').innerHTML=`<p>${esc(s.date)} · ${esc(s.zone)} · ${esc(s.status)}</p>${Object.keys(solarLabels).map(key=>'<p><b>'+esc(solarLabels[key])+'</b> '+esc(solarTime(s,key))+'</p>').join('')}${s.overrideStale?'<p class="inline-notice">Retained manual solar times belong to a different date, location or timezone. Current calculated times are shown. Review and reapply with Manual solar times, or clear them with Use calculated times.</p>':''}`;}
async function solarDialog(){if(locked())return;const id=project.id,did=dayId,result=await api.request('preview',{projectId:id,dayId:did});if(project.id!==id||dayId!==did)return;const s=result.solar,old=day().solarOverrides?.values||{},mode=timeMode();modal('Manual solar times',`<p>${esc(s.date)} · ${esc(s.zone)}. Unchecked events remain calculated. Blank checked fields explicitly mark no event. Changing date, location or timezone retains these values for review instead of applying them to a new context.</p>${Object.keys(solarLabels).map(key=>{const value=old[key];return `<fieldset><legend>${esc(solarLabels[key])}</legend><label class="check"><input type="checkbox" id="solar-use-${key}" ${value?'checked':''}> Override calculated time (${esc(solarTime(s,key))})</label><label class="field">Manual time<input id="solar-time-${key}" value="${esc(value?TimeDisplay.format(value.time,mode):'')}" placeholder="${esc(TimeDisplay.hint(mode))}"></label><label class="field">Date<select id="solar-offset-${key}"><option value="0" ${value?.offset!==1?'selected':''}>Shoot date</option><option value="1" ${value?.offset===1?'selected':''}>Following date (+1 day)</option></select></label></fieldset>`;}).join('')}`,[{label:'Save solar times',primary:true,run:async()=>{if(project.id!==id||dayId!==did||locked())throw Error('The selected draft changed. Close and reopen this editor.');const values={};for(const key of Object.keys(solarLabels))if($('solar-use-'+key).checked)values[key]={time:TimeDisplay.parse($('solar-time-'+key).value,mode),offset:Number($('solar-offset-'+key).value)};if(Object.keys(values).length)day().solarOverrides={context:s.context,values};else delete day().solarOverrides;mark();await flush();closeModal();renderDaily();}}]);}
function walkieRows(rows) {
 return rows.map((row,index)=>`<div class="walkie-row">
  <input data-walkie="channel" aria-label="Channel, row ${index+1}" value="${esc(row.channel)}">
  <div><input data-walkie="department" aria-label="Department, row ${index+1}" value="${esc(row.department)}">
  <button type="button" data-walkie-remove aria-label="Remove walkie row ${index+1}">×</button></div>
 </div>`).join('');
}
function walkieGrid() {
 const legacy=project.sheetDefaults.walkies;
 return `<fieldset id="walkie-grid" class="wide">
  <legend>Walkie Channels</legend>
  <div class="walkie-row walkie-header" aria-hidden="true"><b>Channel</b><b>Department</b></div>
  <div id="walkie-rows">${walkieRows(project.walkieChannels??Details.defaultWalkieRows())}</div>
  <button type="button" id="walkie-add">+ Add channel</button>
  ${legacy?`<details class="walkie-legacy"><summary>Saved channel notes</summary><p>${esc(legacy)}</p></details>`:''}
 </fieldset>`;
}
function bindWalkieGrid() {
 const grid=$('walkie-grid');
 if(!grid)return;
 const list=$('walkie-rows'),add=$('walkie-add');
 function readRows(){
  return [...list.children].map(row=>({
   channel:row.querySelector('[data-walkie="channel"]').value,
   department:row.querySelector('[data-walkie="department"]').value
  }));
 }
 function store(rows){
  project.walkieChannels=rows;
  mark();
 }
 grid.addEventListener('input',event=>{if(event.target.hasAttribute('data-walkie'))store(readRows());});
 grid.addEventListener('click',event=>{
  const remove=event.target.closest('[data-walkie-remove]');
  if(!remove&&event.target!==add)return;
  const rows=readRows();
  if(!remove&&rows.length>=3000)return;
  const index=remove?[...list.children].indexOf(remove.closest('.walkie-row')):rows.length;
  if(remove)rows.splice(index,1);
  else rows.push({channel:'',department:''});
  store(rows);
  list.innerHTML=walkieRows(rows);
  add.disabled=rows.length>=3000;
  const target=list.children[Math.min(index,rows.length-1)]?.querySelector('[data-walkie="channel"]')||add;
  target.focus();
 });
}
function departmentGridRows(result){
 const disabled=locked()?'disabled':'';
 const rows=result.rows.map((row,index)=>{
  const label=row.name||'row '+(index+1);
  return `<div class="instruction-row" data-instruction-row="${esc(row.id)}">
   <div><input data-instruction-name data-saved-name="${esc(row.name)}" aria-label="Department for ${esc(label)}" aria-describedby="instruction-name-error-${index}" maxlength="1000" value="${esc(row.name)}" ${disabled}>
   <small class="page-length-error" role="alert" id="instruction-name-error-${index}"></small></div>
   <div><textarea data-instruction-note aria-label="Notes for ${esc(label)}" rows="2" maxlength="100000" ${disabled}>
${esc(row.note)}</textarea>
   ${locked()?'':`<div class="instruction-actions">${row.local?'':`<button type="button" data-instruction-reset ${row.edited?'':'disabled'} aria-label="Reset ${esc(label)} to inherited instructions">Reset</button>`}
    <button type="button" data-instruction-remove aria-label="Remove ${esc(label)} instruction row">Remove</button></div>`}</div>
  </div>`;
 }).join('');
 const removed=result.all.filter(row=>row.removed);
 return `<div class="instruction-row instruction-head" aria-hidden="true"><b>Department</b><b>Notes</b></div>
 ${rows||'<p class="empty">No departments to display for this day.</p>'}
 ${locked()?'':`<div class="toolbar"><button type="button" data-instruction-add ${result.onlyBreakdown?'disabled':''}>+ Add department</button>
 ${result.onlyBreakdown?'<small>Show all departments to add a row.</small>':''}</div>
 ${removed.length?`<details><summary>Removed departments (${removed.length})</summary><div class="toolbar">${removed.map(row=>`<button type="button" data-instruction-restore="${esc(row.id)}">Restore ${esc(row.name||'unnamed department')}</button>`).join('')}</div></details>`:''}`}`;
}
function departmentGrid(){
 const result=Departments.resolve(project,day());
 return `<fieldset id="department-grid" class="wide">
  <legend>Special Instructions by Department</legend>
  <label class="check"><input type="checkbox" id="instructions-breakdown-only" ${result.onlyBreakdown?'checked':''} ${locked()?'disabled':''}> Only display departments from Breakdown</label>
  <div id="department-rows">${departmentGridRows(result)}</div>
  ${result.legacy.length?`<details class="department-legacy"><summary>Earlier saved instructions</summary>
   <p class="tiny">Review the original text here. Copy any unassigned instructions into a department row to include them on the sheet.</p>
   ${result.legacy.map(item=>`<label class="field">${esc(item.label)}<textarea rows="4" readonly>
${esc(item.text)}</textarea></label>`).join('')}</details>`:''}
 </fieldset>`;
}
function bindDepartmentGrid(){
 const grid=$('department-grid');
 if(!grid||locked())return;
 const selected=day(),list=$('department-rows'),checkbox=$('instructions-breakdown-only');
 const state=()=>selected.departmentInstructions??={onlyBreakdown:false,rows:[]};
 const rows=()=>Departments.resolve(project,selected);
 const edit=(id,changes)=>{
  const saved=state().rows;
  const row=saved.find(item=>item.id===id);
  if(row)Object.assign(row,changes);
  else saved.push({id,...changes});
  mark();
 };
 const rowId=element=>element.closest('[data-instruction-row]')?.dataset.instructionRow;
 const redraw=(focusId)=>{
  list.innerHTML=departmentGridRows(rows());
  if(focusId){
   const name=list.querySelector(`[data-instruction-row="${CSS.escape(focusId)}"] [data-instruction-name]`);
   (name||list.querySelector('[data-instruction-add]:enabled')||checkbox).focus();
  }
 };
 const validateName=input=>{
  const id=rowId(input),all=rows().all,current=all.find(row=>row.id===id);
  if(!current)return;
  const proposed=Departments.department(input.value);
  const message=!proposed.name&&!current.local?'Enter a department name.':
   proposed.name&&all.some(row=>row.id!==id&&Departments.department(row.name).id===proposed.id)?'This department already has a row.':'';
  input.setAttribute('aria-invalid',String(!!message));
  $(input.getAttribute('aria-describedby')).textContent=message;
  if(message)return;
  input.value=proposed.name;
  input.dataset.savedName=proposed.name;
  if(current.name!==proposed.name){
   edit(id,{name:proposed.name});
   const card=input.closest('[data-instruction-row]'),label=proposed.name||'unnamed department';
   input.setAttribute('aria-label','Department for '+label);
   card.querySelector('[data-instruction-note]').setAttribute('aria-label','Notes for '+label);
   card.querySelector('[data-instruction-remove]').setAttribute('aria-label','Remove '+label+' instruction row');
   const reset=card.querySelector('[data-instruction-reset]');
   if(reset){reset.disabled=false;reset.setAttribute('aria-label','Reset '+label+' to inherited instructions');}
  }
 };
 checkbox.addEventListener('change',()=>{
  state().onlyBreakdown=checkbox.checked;
  mark();redraw();
 });
 list.addEventListener('input',event=>{
  if(!event.target.matches('[data-instruction-note]'))return;
  const card=event.target.closest('[data-instruction-row]');
  edit(card.dataset.instructionRow,{name:card.querySelector('[data-instruction-name]').dataset.savedName,note:event.target.value});
  const reset=event.target.parentElement.querySelector('[data-instruction-reset]');
  if(reset)reset.disabled=false;
 });
 list.addEventListener('focusout',event=>{
  if(event.target.matches('[data-instruction-name]'))validateName(event.target);
 });
 list.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&event.target.matches('[data-instruction-name]')){event.preventDefault();validateName(event.target);}
 });
 list.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button)return;
  if(button.matches('[data-instruction-add]')){
   if(state().onlyBreakdown||state().rows.length>=3000)return;
   const id='local:'+uid();
   edit(id,{name:'',note:''});redraw(id);return;
  }
  const id=button.dataset.instructionRestore||rowId(button);
  if(!id)return;
  if(button.hasAttribute('data-instruction-restore')){
   const entry=state().rows.find(row=>row.id===id);
   if(!entry)return;
   delete entry.removed;
   if(Object.keys(entry).length===1)state().rows=state().rows.filter(row=>row!==entry);
   mark();redraw(id);return;
  }
  if(button.hasAttribute('data-instruction-remove')){
   const result=rows(),position=result.rows.findIndex(row=>row.id===id),row=result.rows[position];
   edit(id,{removed:true,name:row.name});
   redraw(result.rows[position+1]?.id||result.rows[position-1]?.id||id);return;
  }
  if(button.hasAttribute('data-instruction-reset')){
   state().rows=state().rows.filter(row=>row.id!==id);
   mark();redraw(id);
  }
 });
}
function masterGeneral(){
 const general=field('Default general call','defaults.generalCall','time')+sheetField('shootingCall',true);
 const lunch=field('Default Lunch Time','defaults.meal','time',{note:'Inherited by days using manual lunch.'})+sheetField('breakfast',true);
 const wrap=field('Default estimated wrap','defaults.wrap','time');
 const fields=Object.keys(sheetLabels).filter(k=>!Details.dailyFields.includes(k)&&!['shootingCall','breakfast','walkies'].includes(k));
 return `${companyImageEditor()}<div class="form-grid">${field('Production title','title','text',{wide:true})}${field('Company','company','text',{wide:true})}<div class="production-times wide"><div>${general}</div><div>${lunch}</div><div>${wrap}</div></div>${field('Default location','defaults.primaryLocationId','select',{items:activeLocations(),wide:true})}${field('Recurring production notes','defaults.notes','textarea',{wide:true,rows:5})}${fields.map(k=>sheetField(k,true)).join('')}${walkieGrid()}</div><div class="inline-notice">Changes feed every inheriting draft immediately. Issued PDFs retain their approved values. A daily override takes precedence.</div>`;
}
function recordTrashButton(entity,type=''){const count=Records.entries(project,entity).filter(x=>!type||project[entity].find(p=>p.id===x.id)?.type===type).length;return `<button data-record-trash="${entity}:${type}">Deleted ${entity==='scenes'?'scenes':entity==='locations'?'locations':type==='cast'?'cast':type==='crew'?'crew':'members'} (${count})</button>`;}
async function runRecordChange(command,selected){
 if(productionBusy)return;await flush();if(project.id!==selected.projectId||version!==selected.version)throw Error('Production changed. Close this dialog and review the record.');
 productionBusy=true;const controls=[...$('modal').querySelectorAll('button')];controls.forEach(b=>b.disabled=true);
 try{const next=await api.request('recordChange',{projectId:selected.projectId,version:selected.version,command});clearTimeout(saveTimer);clearTimeout(previewTimer);previewSerial++;productionBusy=false;closeModal();resetAvailabilityUI();await useState(next);toast(command.kind==='delete'?'Record moved to Deleted records. Its data and links remain available for Restore.':'Record restored with its original identity and retained links.');return next;}finally{productionBusy=false;controls.forEach(b=>b.disabled=false);}
}
async function deleteRecordDialog(entity,id){
 if(!['people','locations','scenes'].includes(entity))throw Error('Choose a supported record.');await flush();const record=project[entity].find(x=>x.id===id);if(!record||Records.deleted(project,entity,id))throw Error('Record is no longer active.');const selected={projectId:project.id,version},label=entity==='scenes'?'Scene':entity==='locations'?'Location':record.type==='cast'?'Cast':'Crew',name=entity==='scenes'?record.number+' · '+record.slug:record.name||record.character||'Unnamed record';
 const days=[...project.days,...(project.deletedDays||[])],calls=entity==='people'?days.reduce((n,d)=>n+d.calls.filter(c=>c.personId===id).length,0):0,scenes=project.scenes.filter(s=>entity==='people'?s.castIds.includes(id):s.locationId===id).length;
 const scope=entity==='scenes'?`${days.reduce((n,d)=>n+d.schedule.filter(s=>s.type==='scene'&&s.sceneId===id).length,0)} linked schedule entries retain their original IDs, times and order for Restore. The full scene, script, shots, cast membership, location and page length stay stored. This scene leaves active lists, draft schedules, advance schedules and page totals. Personal cast/crew calls are independent and remain unchanged; review them explicitly if needed. Other scenes and schedule times are not changed.`:entity==='people'?`${calls} linked calls and ${scenes} scene memberships, availability and original IDs stay stored for Restore. This person leaves active cast/crew lists, availability grids and future draft call-sheet output. Schedules, call times, other members and locations are not deleted.`:`${scenes} linked scenes and all default/day references stay stored for Restore. This location leaves active location lists and draft output. Drafts still selecting it require Restore or an explicit replacement. Its saved timezone continues to govern linked days; another location is never chosen automatically.`;
 modal(`Delete ${label}?`,`<p>Delete <b>${esc(name)}</b> from active production records?</p><p>${esc(scope)}</p><p>The complete record is retained in <b>Deleted ${entity==='scenes'?'scenes':entity==='locations'?'locations':record.type}</b> here and in <b>Settings & help → ${entity==='scenes'?'Deleted scenes':'Deleted members & locations'}</b>, including after reopening/export. Restore reactivates its retained current links without overwriting later edits to other records. Issued snapshots and original PDF bytes are unchanged. A local backup is made first. Nothing is permanently erased.</p>`,[{label:`Delete ${label}`,danger:true,run:()=>runRecordChange({kind:'delete',entity,id},selected)}]);
}
function showDeletedRecords(entity,type){
 const selected={projectId:project.id,version},entries=['people','locations','scenes'].filter(k=>entity?k===entity:k!=='scenes').flatMap(k=>Records.entries(project,k).map(t=>({entity:k,record:project[k].find(p=>p.id===t.id),deletedAt:t.deletedAt}))).filter(x=>!type||x.record.type===type);
 modal(entity==='scenes'?'Deleted scenes':'Deleted members & locations',`<p>Retained records, availability and links stay in this production and its portable archive. Restoring keeps original IDs. Other edits and issued PDFs remain unchanged.</p>${entries.map(x=>`<article class="deleted-day"><div><strong>${esc(x.entity==='scenes'?x.record.number+' · '+x.record.slug:x.record.name||x.record.character||'Unnamed record')}</strong><p>${x.entity==='scenes'?'Scene':x.entity==='locations'?'Location':esc(x.record.type)} · Deleted ${esc(new Date(x.deletedAt).toLocaleString())}</p></div><button data-restore-record="${x.entity}:${esc(x.record.id)}">Restore ${esc(x.entity==='scenes'?x.record.number+' · '+x.record.slug:x.record.name||x.record.character||'record')}</button></article>`).join('')||'<p class="empty">No deleted records.</p>'}`);
 $('modal-body').onclick=async event=>{const b=event.target.closest('[data-restore-record]');if(!b||productionBusy)return;const [entity,id]=b.dataset.restoreRecord.split(':');try{await runRecordChange({kind:'restore',entity,id},selected);}catch(e){$('modal-error').textContent=e.message;}};
}
document.addEventListener('toggle',event=>{const el=event.target;if(!project||!el.matches?.('[data-location-card],[data-scene-card]'))return;const scene=!!el.dataset.sceneCard,id=el.dataset.sceneCard||el.dataset.locationCard,key=(scene?'scene-cards:':'location-cards:')+project.id,pref=readPreference(key,{});if(pref[id]!==el.open){pref[id]=el.open;writePreference(key,pref);}},true);

const registerLists={
 cast:{records:'people',card:'rosterPerson',label:'cast members',name:'Cast roster',hint:'Character, name or cast ID',fields:['character','name','castNumber']},
 crew:{records:'people',card:'rosterPerson',label:'crew members',name:'Crew roster',hint:'Name, role or department',fields:['name','role','department']},
 locations:{records:'locations',card:'locationCard',label:'locations',name:'Locations',hint:'Location name or address',fields:['name',...Object.values(Details.places).map(place=>place.address)]},
 scenes:{records:'scenes',card:'sceneCard',label:'scenes',name:'Scenes',hint:'Scene number, heading, synopsis or location',fields:['number','slug','synopsis','dayNight']}
};
const registerQueries=new Map();
const registerScope=type=>project.id+':'+type;
const registerSearchText=value=>String(value??'').normalize('NFKC').trim().toLowerCase();
function rosterTitle(person){
 const name=person.name?.trim()||'';
 if(person.type==='crew')return name||'New person';
 return [person.character?.trim(),name].filter(Boolean).join(' - ')||'Unnamed cast member';
}
function rosterCard(person,index){
 const type=person.type,path='people.'+index;
 const badge=type==='crew'?`<span class="badge">${esc(person.role||'crew')}</span>`:'';
 return `<article class="master-card" data-roster-person="${esc(person.id)}">
  <div class="master-head"><h3>${esc(rosterTitle(person))}</h3>${badge}</div>
  <div class="form-grid">
   ${field('Name',path+'.name')}${field(type==='cast'?'Character':'Role',path+(type==='cast'?'.character':'.role'))}
   ${field('Department',path+'.department','text',type==='crew'?{extra:'list="crew-departments" autocomplete="off"',note:'Choose a suggestion or type your own department.'}:{})}
   ${field('Email',path+'.email','email')}${field('Phone',path+'.phone','tel')}${type==='cast'?field('Cast ID / number',path+'.castNumber'):''}
   ${field('Catering category / food preference',path+'.diet','text',{note:'Optional. Daily PDF shows category counts, without names.'})}
  </div>
  <div class="record-actions"><button class="danger" data-record-delete="people:${esc(person.id)}" aria-label="Delete ${type==='cast'?'Cast':'Crew'}: ${esc(person.name||person.character||'Unnamed member')}">Delete ${type==='cast'?'Cast':'Crew'}</button></div>
 </article>`;
}
function masterPeople(type){
 const label=type==='cast'?'cast member':'crew member',noun=type==='cast'?'Cast':'Crew';
 const suggestions=type==='crew'?'<datalist id="crew-departments">'+window.CrewDepartments.map(name=>'<option value="'+esc(name)+'"></option>').join('')+'</datalist>':'';
 const toolbar=`<div class="toolbar"><button class="primary" data-action="add-${type}">+ Add ${label}</button><button data-action="availability-${type}">${noun} availability</button>${recordTrashButton('people',type)}</div>`;
 const cards=project.people.map((person,index)=>person.type===type&&!Records.deleted(project,'people',person.id)?rosterCard(person,index):'').join('');
 return suggestions+searchableRegister(type,toolbar,cards);
}
function searchableRegister(type,toolbar,cards,notice=''){
 const {name,hint}=registerLists[type],query=registerQueries.get(registerScope(type))||'';
 return `<div class="roster-controls">${toolbar}
  <div class="roster-search">
   <label for="roster-query">Search ${type}</label>
   <input id="roster-query" type="search" data-register-search="${type}" value="${esc(query)}" placeholder="${hint}" aria-controls="roster-list">
   <button type="button" id="roster-clear" aria-label="Clear ${type} search">Clear</button>
  </div>
  <p class="tiny roster-status" id="roster-status" role="status"></p>${notice}
 </div>
 <div id="roster-list" role="region" aria-label="${name}">${cards}</div>`;
}
function filterRegister(input,list){
 const type=input.dataset.registerSearch,config=registerLists[type],query=registerSearchText(input.value);
 const tokens=query.split(/\s+/).filter(Boolean);
 const records=new Map(project[config.records].map(record=>[record.id,record]));
 const locations=type==='scenes'?new Map(activeLocations().map(location=>[location.id,location.name])):null;
 const cards=list.children;
 let shown=0;
 for(const card of cards){
  const record=records.get(card.dataset[config.card]);
  const values=config.fields.map(field=>record?.[field]);
  if(locations)values.push(locations.get(record?.locationId));
  const fields=values.map(registerSearchText);
  card.hidden=!tokens.every(token=>fields.some(field=>field.includes(token)));
  if(!card.hidden)shown++;
 }
 $('roster-status').textContent=!query&&cards.length?'':shown?`${shown} of ${cards.length} shown`:(query?'No matching ':'No ')+config.label+'.';
 $('roster-clear').disabled=!input.value;
}
function bindRegisterSearch(){
 const input=$('roster-query'),list=$('roster-list');
 const update=()=>{
  registerQueries.set(registerScope(input.dataset.registerSearch),input.value);
  filterRegister(input,list);
  list.scrollTop=0;
 };
 const clear=()=>{input.value='';input.focus({preventScroll:true});update();};
 input.addEventListener('input',update);
 input.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&input.value){event.preventDefault();clear();}
 });
 $('roster-clear').addEventListener('click',clear);
 list.addEventListener('focusout',event=>{
  const card=event.target.closest('.master-card');
  if(card?.parentElement===list&&!card.contains(event.relatedTarget)&&input.value)filterRegister(input,list);
 });
 filterRegister(input,list);
}
const mapLookups=new Map();
const mapField=(loc,kind)=>loc.id+':'+kind;
const mapKey=(loc,kind,owner=project)=>owner.id+':'+mapField(loc,kind);
const mapSnapshot=(loc,kind)=>window.LocationMaps.capture(loc,Details.places[kind]);
const sameMap=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const mapCard=id=>document.querySelector(`[data-location-card="${CSS.escape(id)}"]`);
const activeMapLocation=id=>project.locations.find(loc=>loc.id===id&&!Records.deleted(project,'locations',id));
function mapState(loc,kind){
 const state=mapLookups.get(mapKey(loc,kind));
 return state?.owner===project&&sameMap(state.snapshot,mapSnapshot(loc,kind))?state:null;
}
function mapStatus(loc,kind){
 const state=mapState(loc,kind),key=esc(mapField(loc,kind));
 const spec=Details.places[kind],current=loc[spec.address]||'',candidate=state?.address;
 const replacement=candidate&&candidate!==current?`<p class="tiny">Resolved address: ${esc(candidate)}</p><button type="button" data-map-replace="${key}">Replace address</button>`:'';
 const coordinates=state?.coordinateOffer?`<button type="button" data-map-coordinates="${key}">Use Maps coordinates (${esc(state.result.coordinates.latitude)}, ${esc(state.result.coordinates.longitude)})</button>`:'';
 return `<p class="tiny coordinate-status">${esc(state?.message||'')}</p>${replacement}${coordinates}`;
}
function refreshMapStatus(loc,kind){
 const key=CSS.escape(mapField(loc,kind));
 const target=mapCard(loc.id)?.querySelector(`[data-map-status="${key}"]`);
 if(target)target.innerHTML=mapStatus(loc,kind);
}
function refreshMapValue(loc,field,focus=false){
 const input=mapCard(loc.id)?.querySelector(`[data-bind$=".${field}"]`);
 if(input){
  input.value=loc[field]??'';
  if(focus)input.focus();
 }
}
function invalidateMap(loc,kind){mapLookups.delete(mapKey(loc,kind));}
function applyShootingCoordinates(loc,result,expected,force=false){
 const update=window.LocationMaps.applyCoordinates(loc,result,expected,{force});
 if(expected.latitude!==loc.latitude||expected.longitude!==loc.longitude){
  for(const day of project.days)day.weather.approved=false;
 }
 if(update.applied){
  refreshMapValue(loc,'latitude');
  refreshMapValue(loc,'longitude');
 }
 return update;
}
async function lookupLocationMap(loc,kind,{force=false}={}){
 const owner=project,key=mapKey(loc,kind,owner),snapshot=mapSnapshot(loc,kind);
 if(!window.LocationMaps.inspect(snapshot.mapsUrl).url||(!force&&mapState(loc,kind)))return;
 const spec=Details.places[kind],shooting=kind==='shoot';
 const state={owner,snapshot,message:shooting?'Resolving address and coordinates…':'Resolving address…'};
 // Each request owns its result until the same role changes or resolves again.
 mapLookups.set(key,state);
 refreshMapStatus(loc,kind);
 const current=()=>{
  if(project!==owner||mapLookups.get(key)!==state)return null;
  const location=activeMapLocation(loc.id);
  return location&&sameMap(snapshot,mapSnapshot(location,kind))?location:null;
 };
 try{
  await flush();
  if(!current())return;
  const result=await api.request('resolveLocationCoordinates',{projectId:owner.id,locationId:loc.id,url:snapshot.mapsUrl,kind});
  const resolved=current();
  if(!resolved)return;
  const coordinates=shooting?applyShootingCoordinates(resolved,result,snapshot):null;
  const address=window.LocationMaps.cleanAddress(result.address);
  const addressAdded=!!address&&!snapshot.address.trim();
  if(addressAdded){
   resolved[spec.address]=address;
   refreshMapValue(resolved,spec.address);
  }
  const message=addressAdded?(result.addressSource==='maps-place'
   ?'Filled the address from the selected Google Maps place.':'Filled the address from the link.')
   :address?'Existing address kept.':(result.addressReason||'This link did not provide a numbered street address.')+' Enter the address manually.';
  Object.assign(state,{result,address,message:[message,coordinates?.reason].filter(Boolean).join(' '),
   coordinateOffer:shooting&&result.status==='resolved'&&!coordinates.applied,snapshot:mapSnapshot(resolved,kind)});
  if(!sameMap(snapshot,state.snapshot))mark();
  refreshMapStatus(resolved,kind);
 }catch(error){
  const resolved=current();
  if(resolved){
   state.message=error.message+(snapshot.address.trim()?' Existing address kept.':' Enter the address manually or retry.');
   refreshMapStatus(resolved,kind);
  }
 }
}
function applyMapChoice(loc,kind,choice){
 const state=mapState(loc,kind);
 if(!state?.result)throw Error('Resolve the current link first.');
 const spec=Details.places[kind];
 if(choice==='address'&&state.address){
  loc[spec.address]=state.address;
  refreshMapValue(loc,spec.address,true);
  state.message='Replaced the address with the resolved address.';
 }else if(choice==='coordinates'&&state.coordinateOffer&&kind==='shoot'){
  const result=applyShootingCoordinates(loc,state.result,state.snapshot,true);
  state.coordinateOffer=false;
  state.message=result.reason;
 }else return;
 state.snapshot=mapSnapshot(loc,kind);
 mark();
 refreshMapStatus(loc,kind);
}
function locationMapInfo(loc,kind){
 const spec=Details.places[kind],info=window.LocationMaps.inspect(loc[spec.link]),key=esc(mapField(loc,kind));
 const address=loc[spec.address]||'';
 const label=kind==='shoot'?'Resolve address and coordinates':'Resolve address';
 const message=info.status==='invalid'?'Use a valid HTTPS Google Maps link.':'';
 return `${message?`<p class="tiny">${message}</p>`:''}<div class="toolbar">
 <button type="button" data-map-resolve="${key}" ${info.url?'':'disabled'}>${label}</button>
 <button type="button" data-map-open="${key}" ${info.status==='invalid'||!info.url&&!address.trim()?'disabled':''}>Open ${esc(spec.label.toLowerCase())} in Google Maps ↗</button>
 </div><div data-map-status="${key}" aria-live="polite">${mapStatus(loc,kind)}</div>`;
}
function locationMapFields(loc,i,kind){
 const spec=Details.places[kind],path=`locations.${i}`;
 return `<fieldset class="location-place" data-location-role="${kind}"><legend>${spec.label}</legend><div class="form-grid">
 ${field('Google Maps link',path+'.'+spec.link,'text',{wide:true,extra:`inputmode="url" spellcheck="false" data-map-link="${kind}"`})}
 <div class="wide" data-map-info="${esc(mapField(loc,kind))}">${locationMapInfo(loc,kind)}</div>
 ${field(spec.label+' address',path+'.'+spec.address,'textarea',{wide:true,rows:2,note:'Daily notes are separate in Locations & safety.'})}
 </div></fieldset>`;
}
function mapFieldEdited(path,input,event){
 const match=path.match(/^locations\.(\d+)\.(\w+)$/);
 if(!match)return;
 const [,index,field]=match,loc=project.locations[Number(index)];
 const shootingCoordinate=field==='latitude'||field==='longitude';
 const kind=shootingCoordinate?'shoot':Object.keys(Details.places).find(kind=>{
  const spec=Details.places[kind];
  return field===spec.link||field===spec.address;
 });
 if(!kind)return;
 if(shootingCoordinate)loc.coordinateSource={kind:'manual'};
 invalidateMap(loc,kind);
 const info=mapCard(loc.id)?.querySelector(`[data-map-info="${CSS.escape(mapField(loc,kind))}"]`);
 if(info)info.innerHTML=locationMapInfo(loc,kind);
 if(input.dataset.mapLink&&event.inputType==='insertFromPaste')void lookupLocationMap(loc,kind);
}
function masterLocations(){
 const toolbar=`<div class="toolbar"><button class="primary" data-action="add-location">+ Add location</button><button data-location-collapse="all">Collapse all</button><button data-location-expand="all">Expand all</button>${recordTrashButton('locations')}</div>`;
 const notice='<p class="tiny roster-notice">Paste a Google Maps link to fill an empty address. Resolving a selected place sends its link to Google. Use Resolve to check again and choose whether to replace an existing address.</p>';
 const cards=project.locations.map((l,i)=>{if(Records.deleted(project,'locations',l.id))return '';const p=`locations.${i}`;return `<details class="master-card location-card" data-location-card="${esc(l.id)}" ${readPreference('location-cards:'+project.id,{})[l.id]?'open':''}><summary><span>${esc(l.name||'New location')}</span></summary><div class="location-card-body"><p class="tiny">${l.verified?'Reviewed':'Needs review'}</p><div class="form-grid">${field('Location name',p+'.name')}</div>${locationMapFields(l,i,'shoot')}${locationMapFields(l,i,'parking')}${locationMapFields(l,i,'basecamp')}${locationMapFields(l,i,'hospital')}<div class="form-grid">${field('Emergency contact',p+'.emergencyPhone')}${field('Facility details verified by production',p+'.verified','checkbox')}</div><details class="location-advanced"><summary>Advanced · latitude and longitude</summary><p class="tiny">Coordinates are optional and never inferred from the map camera position. Shooting coordinates still drive solar/weather. Parking, basecamp and hospital coordinates are independent manual fields. Only shooting coordinates drive solar/weather.</p><div class="form-grid">${field('Shooting latitude',p+'.latitude','number',{extra:'min="-90" max="90"',note:'Blank is unknown, not 0°.'})}${field('Shooting longitude',p+'.longitude','number',{extra:'min="-180" max="180"'})}${field('Parking latitude',p+'.parkingLatitude','number',{extra:'min="-90" max="90"'})}${field('Parking longitude',p+'.parkingLongitude','number',{extra:'min="-180" max="180"'})}${['basecamp','hospital'].map(kind=>field(Details.places[kind].label+' latitude',p+'.'+kind+'Latitude','number',{extra:'min="-90" max="90"'})+field(Details.places[kind].label+' longitude',p+'.'+kind+'Longitude','number',{extra:'min="-180" max="180"'})).join('')}</div></details><div class="record-actions"><button class="danger" data-record-delete="locations:${esc(l.id)}" aria-label="Delete Location: ${esc(l.name||'Unnamed location')}">Delete Location</button></div></div></details>`;}).join('');
 return searchableRegister('locations',toolbar,cards,notice);
}

const clockDrafts=new Map();
const clockKey=path=>project.id+':'+path;
function clockError(input,path,message=''){
 if(!input)return;
 input.setAttribute('aria-invalid',String(!!message));
 $('time-error-'+path).textContent=message;
}
function commitClockInput(input,path,draft=clockDrafts.get(clockKey(path))){
 if(!draft)return true;
 let value;
 try{value=TimeDisplay.parse(draft.value,draft.mode);}
 catch(error){
  clockError(input,path,error.message+' The saved time is unchanged. Correct it or press Escape to cancel.');
  return false;
 }
 const lunchPath=path.match(/^days\.(\d+)\.overrides\.meal$/);
 if(lunchPath){
  const selected=project.days[Number(lunchPath[1])];
  if(selected.lunchMode!=='manual'||selected.overrides.meal!==value){
   Lunch.manual(selected,value,Lunch.resolve(project,selected).offset);
   mark();
   refreshLunchHint();
  }
 }else if(input?.hasAttribute('data-cast-release')&&!value&&!at(path)){
  // Clearing an automatic value does not create a blank manual override.
 }else if(at(path)!==value){
  put(path,value);
  mark();
 }
 clockDrafts.delete(clockKey(path));
 if(input){
  const formatted=TimeDisplay.format(value,draft.mode);
  if(input.value!==formatted)input.value=formatted;
  input.dataset.timeSaved=value;
  clockError(input,path);
 }
 if(/(?:overrides|defaults)\.(?:generalCall|wrap)$/.test(path))refreshLunchFields();
 if(input?.hasAttribute('data-cast-release'))refreshCastLoseFields();
 if(view==='daily'&&path===`days.${di()}.overrides.generalCall`)renderHeader();
 return true;
}
const temperatureDrafts=new Map();
function commitTemperature(input,path,text){const key=project.id+':'+path;try{const saved=input?.dataset.temperatureSaved??at(path)??'',display=Temperature.format(saved,tempMode()),entered=String(text).trim();const parsed=Temperature.parse(entered,tempMode());if(!(entered!==''&&display!==''&&Number(entered)===Number(display))&&entered!==display){put(path,parsed);if(input){input.dataset.temperatureSaved=parsed;const note=input.closest('label')?.querySelector('small:not(.page-length-error)');if(note)note.innerHTML=path.includes('.sheetOverrides.')?'Manual day override <button data-sheet-reset="'+path.split('.').at(-1)+'" type="button">Reset to inherited / forecast</button>':'Reusable manual production value';}mark();}if(input){input.value=Temperature.format(input.dataset.temperatureSaved,tempMode());input.removeAttribute('aria-invalid');const message=$('temperature-error-'+path);if(message)message.textContent='';}temperatureDrafts.delete(key);return true;}catch(e){if(input){input.setAttribute('aria-invalid','true');const message=$('temperature-error-'+path);if(message)message.textContent=e.message;}return false;}}
function bindTemperatures(){document.querySelectorAll('[data-temperature]').forEach(input=>{const path=input.dataset.temperature,key=project.id+':'+path;if(temperatureDrafts.has(key))input.value=temperatureDrafts.get(key);input.addEventListener('input',()=>{temperatureDrafts.set(key,input.value);input.removeAttribute('aria-invalid');});input.addEventListener('blur',()=>{if(temperatureDrafts.has(key))commitTemperature(input,path,input.value);});input.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();temperatureDrafts.delete(key);input.value=Temperature.format(input.dataset.temperatureSaved,tempMode());input.removeAttribute('aria-invalid');$('temperature-error-'+path).textContent='';}else if(e.key==='Enter'){e.preventDefault();commitTemperature(input,path,input.value);}});});}
function commitTemperatures(){let bad;for(const [key,text] of temperatureDrafts){if(!key.startsWith(project.id+':'))continue;const path=key.slice(project.id.length+1),input=document.querySelector(`[data-temperature="${path}"]`);if(!commitTemperature(input,path,text)&&!bad)bad=input;}if(bad){bad.focus();throw Error('A temperature needs correction; use a number in the displayed unit or Escape to keep its saved value.');}}
function commitClockTimes(){if(!project)return;let bad;for(const [key,draft] of clockDrafts){if(!key.startsWith(project.id+':'))continue;const path=key.slice(project.id.length+1),input=document.querySelector(`[data-clock-time="${path}"]`);if(!commitClockInput(input,path,draft)&&!bad)bad=input;}if(bad){const panel=bad.closest('details');if(panel)panel.open=true;bad.focus();throw Error('A time needs correction. Use the displayed format or press Escape to keep the saved time.');}}
function bindClockTimes(){
 document.querySelectorAll('[data-clock-time]').forEach(input=>{
  const path=input.dataset.clockTime;
  input.addEventListener('input',()=>{
   // A partial edit (including deleting old text) never changes the saved time.
   clockDrafts.set(clockKey(path),{value:input.value,mode:timeMode()});
   clockError(input,path);
  });
  input.addEventListener('blur',()=>commitClockInput(input,path));
  input.addEventListener('keydown',event=>{
   if(event.isComposing)return;
   if(event.key==='Enter'){
    event.preventDefault();
    commitClockInput(input,path);
   }else if(event.key==='Escape'){
    event.preventDefault();
    event.stopPropagation();
    clockDrafts.delete(clockKey(path));
    input.value=showTime(input.dataset.timeSaved||'');
    clockError(input,path);
   }
  });
 });
}

const pageLengthDrafts=new Map();
const pageLengthKey=id=>project.id+':'+id;
function pageLengthField(scene){const draft=pageLengthDrafts.get(pageLengthKey(scene.id)),hint='length-help-'+scene.id,errorId='length-error-'+scene.id;return `<label class="field">Length (pages)<input type="text" maxlength="100" autocomplete="off" spellcheck="false" data-page-length="${esc(scene.id)}" aria-describedby="${esc(hint)} ${esc(errorId)}" aria-invalid="${draft?.error?'true':'false'}" value="${esc(draft?.value??PageLength.format(scene.eighths))}"><small id="${esc(hint)}">Pages, not eighth counts: 2 3/8, 3/8, 2 or 2.375. Exact eighths only. Commit with Tab/Enter; Escape cancels this edit.</small><small class="page-length-error" id="${esc(errorId)}" role="alert">${esc(draft?.error||'')}</small></label>`;}
function commitPageLength(scene,input,draft=pageLengthDrafts.get(pageLengthKey(scene.id))){
 if(!draft)return true;try{const eighths=PageLength.parse(draft.value);if(scene.eighths!==eighths){scene.eighths=eighths;mark();}pageLengthDrafts.delete(pageLengthKey(scene.id));if(input){input.value=PageLength.format(eighths);input.setAttribute('aria-invalid','false');document.getElementById('length-error-'+scene.id).textContent='';}return true;}
 catch(e){draft.error=e.message+' Current saved length '+PageLength.format(scene.eighths)+' pages is unchanged. Correct the text or press Escape to cancel.';if(input){input.setAttribute('aria-invalid','true');document.getElementById('length-error-'+scene.id).textContent=draft.error;}$('save-state').textContent='Page length not saved — correct or press Escape';return false;}
}
function commitPageLengths(){if(!project)return;commitTemperatures();commitClockTimes();let bad;for(const scene of activeScenes()){const input=document.querySelector(`[data-page-length="${scene.id}"]`);if(!commitPageLength(scene,input)&&!bad)bad=input;}if(bad){bad.closest('[data-scene-card]').open=true;bad.focus();throw Error('A scene page length needs correction. Its saved value has not changed; correct the text or press Escape to cancel.');}}
function bindPageLengths(){document.querySelectorAll('[data-page-length]').forEach(input=>{const scene=project.scenes.find(s=>s.id===input.dataset.pageLength);input.addEventListener('input',()=>{pageLengthDrafts.set(pageLengthKey(scene.id),{value:input.value,error:''});input.setAttribute('aria-invalid','false');document.getElementById('length-error-'+scene.id).textContent='';});input.addEventListener('blur',()=>commitPageLength(scene,input));input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();commitPageLength(scene,input);}if(event.key==='Escape'){event.preventDefault();event.stopPropagation();pageLengthDrafts.delete(pageLengthKey(scene.id));input.value=PageLength.format(scene.eighths);input.setAttribute('aria-invalid','false');document.getElementById('length-error-'+scene.id).textContent='';$('save-state').textContent=saved<dirty?'Saving…':'Saved on this device';}});});}
// Validate only on commit/navigation, never on each slash/space keystroke.
document.addEventListener('click',event=>{if(!event.target.closest('button,summary'))return;try{commitPageLengths();}catch(e){event.preventDefault();event.stopImmediatePropagation();error(e);}},true);
document.addEventListener('keydown',event=>{if(!['Enter',' '].includes(event.key)||!event.target.matches('summary'))return;try{commitPageLengths();}catch(e){event.preventDefault();event.stopImmediatePropagation();error(e);}},true);

function sceneElements(scene){
 const groups=new Map();for(const e of scene.breakdownElements||[]){const key=e.category; if(!groups.has(key))groups.set(key,{name:e.categoryName,elements:[]});groups.get(key).elements.push(e.name);}
 return groups.size?`<details class="source-elements"><summary>Imported breakdown elements</summary><dl>${[...groups.values()].map(g=>`<dt>${esc(g.name)}</dt><dd>${esc(g.elements.join(', '))}</dd>`).join('')}</dl><p class="tiny">Source tags are retained here. Edit operational instructions in Department notes.</p></details>`:'';
}
function calendarDay(d){
 const revision=revisions.find(r=>r.id===d.lockedRevisionId),scenes=d.schedule.filter(row=>row.type==='scene'&&!Records.deleted(project,'scenes',row.sceneId)).map(row=>({row,scene:project.scenes.find(s=>s.id===row.sceneId)})).filter(x=>x.scene);
 const sceneRows=scenes.map(({row,scene})=>`<button data-script="${esc(scene.id)}" data-calendar-row="${esc(row.id)}" class="calendar-scene" ${d.lockedRevisionId?'':`draggable="true" data-drag-scene="${esc(row.id)}" aria-keyshortcuts="Shift+F10" title="Drag to another shooting day or press Shift+F10 to move"`}><b>${esc(scene.number)}</b> ${esc(scene.slug)}<small>${esc(scene.synopsis)}</small></button>`).join('');
 return `<article class="calendar-day ${d.id===dayId?'selected-day':''}" data-calendar-day="${esc(d.id)}">
  <div class="calendar-day-heading">
   <button data-day="${esc(d.id)}" draggable="true" data-drag-day="${esc(d.id)}" class="day-row ${d.id===dayId?'active':''}" aria-current="${d.id===dayId?'date':'false'}" aria-keyshortcuts="Shift+F10" title="Drag to another date or press Shift+F10 for actions"><strong>${esc(d.label)}</strong><small>Unit ${esc(d.unit||'—')} · ${revision?'Issued R'+revision.number:'Draft'}</small></button>
   <button data-day-options="${esc(d.id)}" aria-label="Actions for ${esc(d.label)}" title="Change date or delete">⋯</button>
  </div>
  <div class="calendar-scenes">${sceneRows||'<p class="tiny">No scenes scheduled</p>'}</div>
  <button data-open-daily="${esc(d.id)}" class="calendar-open">Open Daily Sheet →</button>
 </article>`;
}
function renderCalendar(){
 const months=Days.months(project.days);if(!Days.validDate(calendarMonth+'-01'))calendarMonth=Days.validDate(day()?.date)?day().date.slice(0,7):months[0]||new Date().toISOString().slice(0,7);
 const label=new Date(calendarMonth+'-01T12:00Z').toLocaleDateString('en',{month:'long',year:'numeric',timeZone:'UTC'});
 $('week-navigation').innerHTML=`<button data-month-step="-1" aria-label="Previous month" ${calendarMonth==='1900-01'?'disabled':''}>←</button><h2>${esc(label)}</h2><button data-month-step="1" aria-label="Next month" ${calendarMonth==='2100-12'?'disabled':''}>→</button><label>Production month <select id="calendar-month" aria-label="Production month">${[...new Set([...months,calendarMonth])].sort().map(m=>`<option value="${m}" ${m===calendarMonth?'selected':''}>${m}${months.includes(m)?' · shoot':''}</option>`).join('')}</select></label>`;
 const dated=Days.ordered(project.days).filter(d=>Days.validDate(d.date)),undated=project.days.filter(d=>!Days.validDate(d.date));
 $('calendar-range').textContent=`${project.days.length} shooting days · ${dated.length?dated[0].date+' – '+dated.at(-1).date:'No production dates entered'}${undated.length?' · '+undated.length+' dates needed':''}`;
 const byDate=new Map();for(const d of dated){if(!byDate.has(d.date))byDate.set(d.date,[]);byDate.get(d.date).push(d);}
 const container=$('days'),previous=container.querySelector('.calendar-month-body:not(.drag-parked)');
 if(previous&&calendarDrag&&previous.contains(calendarDrag.element)){
  previous.classList.add('drag-parked');previous.inert=true;previous.setAttribute('aria-hidden','true');
 }else previous?.remove();
 container.insertAdjacentHTML('beforeend',`<div class="calendar-month-body"><div class="calendar-grid">${Calendar.weekdays.map(n=>`<div class="calendar-weekday">${n}</div>`).join('')}${Days.monthGrid(calendarMonth).map(date=>`<section class="calendar-cell ${Calendar.weekend(date)?'calendar-weekend':''} ${date.slice(0,7)!==calendarMonth?'outside-month':''}" aria-label="${date}"><div class="calendar-date"><time datetime="${date}">${Number(date.slice(8))}</time>${Days.validDate(date)?`<button data-add-date="${date}" aria-label="Add shooting day on ${date}">+</button>`:''}</div>${(byDate.get(date)||[]).map(calendarDay).join('')}</section>`).join('')}</div>${undated.length?`<section class="calendar-undated"><h2>Dates needed</h2><p class="tiny">These source days have no dates. Use a day’s actions to set one.</p><div>${undated.map(calendarDay).join('')}</div></section>`:''}</div>`);
 rememberDays();
}
function masterScenes(){
 const toolbar=`<div class="toolbar"><button class="primary" data-action="add-scene-master">+ Add scene</button><button data-scene-collapse="all">Collapse all</button><button data-scene-expand="all">Expand all</button>${recordTrashButton('scenes')}</div>`;
 const notice='<p class="tiny roster-notice">Length is in pages, stored exactly at eighth-page precision. Draft schedules omit deleted scenes; retained personal calls are reviewed independently.</p>';
 const cards=project.scenes.map((s,i)=>{if(Records.deleted(project,'scenes',s.id))return '';const p=`scenes.${i}`,used=project.days.filter(d=>d.schedule.some(item=>item.sceneId===s.id));return `<details class="master-card location-card scene-card" data-scene-card="${esc(s.id)}" ${readPreference('scene-cards:'+project.id,{})[s.id]?'open':''}><summary><span>${esc(s.number)} · ${esc(s.slug||'Untitled scene')}</span></summary><div class="location-card-body"><div class="master-head"><span class="badge">${used.length?used.map(d=>esc(d.label)).join(', '):'Unscheduled'}</span><button data-script="${s.id}" class="text-button">Scene & shots</button></div><div class="form-grid">${field('Scene number',p+'.number')}${field('Title / slugline',p+'.slug')}${pageLengthField(s)}${field('Location',p+'.locationId','select',{items:activeLocations(),note:Records.deleted(project,'locations',s.locationId)?'This scene refers to a deleted location. Restore it or explicitly reassign.':''})}${field('Script day',p+'.scriptDay')}${field('Day / night code',p+'.dayNight')}${field('Department notes',p+'.notes','textarea',{wide:true})}${field('Synopsis',p+'.synopsis','textarea',{wide:true})}</div>${sceneElements(s)}<p class="tiny">Cast: ${activePeople().filter(p=>p.type==='cast').map(who=>`<label class="check"><input type="checkbox" data-scene-cast="${i}:${who.id}" ${s.castIds.includes(who.id)?'checked':''}> ${esc(who.character||who.name)}</label>`).join('')}</p><div class="record-actions"><button class="danger" data-record-delete="scenes:${esc(s.id)}" aria-label="Delete Scene: ${esc(s.number+' · '+s.slug)}">Delete Scene</button></div></div></details>`;}).join('');
 return searchableRegister('scenes',toolbar,cards,notice);
}

function renderProduction(){
 const tabs={general:'Production',cast:'Cast',crew:'Crew',locations:'Locations',scenes:'Scenes'},body=master==='general'?masterGeneral():master==='locations'?masterLocations():master==='scenes'?masterScenes():masterPeople(master);
 const searchable=Object.hasOwn(registerLists,master);
 $('content').innerHTML=`<section class="panel production-register"><div class="master-tabs">${Object.entries(tabs).map(([k,v])=>`<button data-master="${k}" class="${k===master?'active':''}">${v}</button>`).join('')}</div><div class="panel-body master-list${searchable?' roster-master':''}">${body}</div></section>`;
 bindFields();
 if(searchable)bindRegisterSearch();
}
function renderRevisions(){
 $('content').innerHTML=shell('Issued revisions',revisions.length?revisions.map(r=>{const d=[...project.days,...(project.deletedDays||[])].find(d=>d.id===r.dayId);return `<article class="revision-card"><div><h3>${esc(d?.label||'Shooting day')} / R${r.number}</h3><p>${esc(r.issued)}</p><p>SHA-256 ${esc(r.hash.slice(0,20))}…</p></div><div><button data-revision-preview="${r.id}">View snapshot</button> <button data-revision-export="${r.id}">Export original PDF</button></div></article>`;}).join(''):'<p class="empty">No issued sheets yet. Finish a draft, review it, then issue a numbered revision.</p>');
}
function render(){previewSerial++;renderSide();renderHeader();
 $('content').dataset.stationView=view==='daily'&&project.stationLink?'daily':'';
 const notice=$('station-revision-note'), d=day();
 notice.hidden=!project.stationLink||view!=='daily'||(!d?.stationRevisionPending&&!d?.stationConflicts?.length);
 notice.textContent=[
  d?.stationRevisionPending?'The shooting schedule changed. Review this draft to issue a new revision. Earlier PDFs remain available in Issued revisions.':'',
  d?.stationConflicts?.length?'Shooting schedule conflicts: '+d.stationConflicts.join(', ')+'.':''
 ].filter(Boolean).join(' ');$('shooting-calendar').hidden=view!=='calendar';$('content').hidden=view==='calendar';document.querySelector('.heading-actions').hidden=view==='calendar';$('summary').hidden=view==='calendar';if(view==='calendar')renderCalendar();else if(view==='production')renderProduction();else if(view==='revisions')renderRevisions();else if(day())renderDaily();else $('content').innerHTML=shell('Shooting days','<p class="empty">This production has no active shooting days. Add a day in Shooting Days to create a Daily Sheet.</p>');}
function bindFields(){
 if(view==='daily'&&!locked()&&day()){
  for(const field of ['generalCall','wrap']){
   const input=document.querySelector(`[data-bind="days.${di()}.overrides.${field}"]`);
   window.StationCollaborationFields?.bind(input,`daily:${day().id}:${field}`,flush);
  }
 }

 bindWalkieGrid();
 bindDepartmentGrid();
 Calendar.connectFields($('content'));
 if (project.stationLink) {
  document.querySelectorAll('[data-action="add-scene-master"],[data-action="add-cast"],[data-record-trash^="scenes:"],[data-scene-cast],[data-page-length]').forEach(el=>{
   if (el.tagName==='BUTTON') el.hidden=true; else el.disabled=true;
  });
  document.querySelectorAll('[data-record-delete]').forEach(el=>{
   const [kind,id]=el.dataset.recordDelete.split(':');
   if (project[kind]?.some(record=>record.id===id&&record.sourceId===id)) el.hidden=true;
  });
 }
 bindPageLengths();bindClockTimes();bindTemperatures();
 document.querySelectorAll('[data-map-link]').forEach(input=>{
  input.addEventListener('change',()=>{
   const id=input.closest('[data-location-card]').dataset.locationCard,loc=activeMapLocation(id);
   if(loc)void lookupLocationMap(loc,input.dataset.mapLink);
  });
  input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();input.blur();}});
 });
 document.querySelectorAll('[data-bind]').forEach(el=>{if(el.disabled||el.dataset.clockTime||el.dataset.temperature)return;el.addEventListener('input',event=>{
  if(!el.checkValidity()){el.reportValidity();return;}
  const path=el.dataset.bind;let value=/^days\.\d+\.mealOffset$/.test(el.dataset.bind)?Number(el.value):el.type==='checkbox'?el.checked:el.type==='number'?(el.value===''&&/(?:latitude|longitude|parkingLatitude|parkingLongitude|basecampLatitude|basecampLongitude|hospitalLatitude|hospitalLongitude)$/.test(path)?null:Number(el.value)):el.value;
  if(/^days\.\d+\.date$/.test(path)){if(!Days.validDate(value))return;const inverse=Days.apply(project,{kind:'date',id:day().id,date:value});undoDays.push(inverse);redoDays=[];revealDay();mark();renderHeader();renderSide();void requestForecast();return;}
  put(path,value);if(path==='timeDisplayClock')writePreference('default-time-display',value);if(path==='temperatureUnit')writePreference('default-temperature-unit',value);if(/^scenes\.\d+\.(number|slug)$/.test(path)){const sc=project.scenes[Number(path.split('.')[1])],title=document.querySelector(`[data-scene-card="${sc.id}"]>summary span`);if(title)title.textContent=sc.number+' · '+(sc.slug||'Untitled scene');}if(/^locations\.\d+\.name$/.test(path)){const loc=project.locations[Number(path.split('.')[1])];const title=document.querySelector(`[data-location-card="${loc.id}"]>summary span`);if(title)title.textContent=value||'New location';}if(path.includes('.sheetOverrides.')){const note=el.closest('label').querySelector('small');if(note)note.innerHTML=`Day override <button data-sheet-reset="${path.split('.').at(-1)}" type="button">${sheetResetLabel(path.split('.').at(-1))}</button>`;}
  if(/(\.date|\.zone|latitude|longitude|primaryLocationId)$/.test(path)){for(const d of project.days)d.weather.approved=false;}
  if(/weather\.summary$/.test(path)){
   forecastAttempts.delete(weatherContext().id);
   day().weather={mode:'manual',summary:value,approved:false,autoDisabled:true};
  }
  const editedSection=el.closest('[data-layout-custom]');
  if(editedSection&&path.endsWith('.title')){
   const key=editedSection.dataset.layoutCustom;
   const row=document.querySelector(`[data-layout-row="${key}"]`);
   if(row){const title=value||'Untitled custom section';row.querySelector('[data-layout-order-name]').textContent=title;for(const button of row.querySelectorAll('[data-layout-move]'))button.setAttribute('aria-label','Move '+title+(button.dataset.layoutMove.endsWith(':up')?' up':' down'));}
  }
  const card=el.closest('[data-roster-person]');
  if(card&&/^people\.\d+\.(name|character|role)$/.test(path)){
   const person=project.people[Number(path.split('.')[1])];
   card.querySelector('h3').textContent=rosterTitle(person);
   if(person.type==='crew')card.querySelector('.badge').textContent=person.role||'crew';
   const remove=card.querySelector('[data-record-delete]');
   remove.setAttribute('aria-label','Delete '+(person.type==='cast'?'Cast':'Crew')+': '+(person.name||person.character||'Unnamed member'));
  }
  mark();mapFieldEdited(path,el,event);renderHeader();refreshPresetControls();
  if(view==='daily'&&path.endsWith('.primaryLocationId')){
   if(section==='logistics')renderDaily();
   else void requestForecast();
  }
  if(view==='daily'&&(path.includes('.weather.')||path.endsWith('.sheetOverrides.weatherIcon')))refreshWeatherEditor();
 });});
}
function schedulePreview(){
 previewSerial++;
 clearTimeout(previewTimer);
 previewTimer=setTimeout(refreshPreview,350);
}
async function refreshPreview(){
 clearTimeout(previewTimer);
 const preview=$('preview'),selected=day();
 if(!preview||!selected||document.body.inert)return;
 if(previewBusy){previewQueued=true;return;}
 previewBusy=true;
 const serial=++previewSerial,projectId=project.id,selectedDay=selected.id;
 const current=()=>serial===previewSerial && preview===$('preview') && projectId===project.id && selectedDay===day()?.id;
 try {
  await flush();
  if(!current())return;
  const result=await api.request('preview',{projectId,dayId:selectedDay,pages:true});
  if(!current())return;
  const {renderPreviewPages}=await import('./preview-pages.mjs');
  const pages=await renderPreviewPages(result.pdf,current);
  if(!current()||!pages)return;
  if(locked()){lockedDisplay[projectId+':'+selected.lockedRevisionId]=result.display;renderHeader();}
  const scroller=preview.parentElement,top=scroller.scrollTop;
  preview.replaceChildren(pages);
  scroller.scrollTop=top;
  refreshSolarSummary(result.solar);
  $('preview-note').textContent=locked()?'Preserved issued values / original PDF retained':`Draft preview / ${day().layout.paper} / ${result.review.errors.length} required fixes / ${result.review.warnings.length} review notes`;
 }catch(e){
  if(current())$('preview-note').textContent='Preview not updated: '+e.message;
 }finally{
  previewBusy=false;
  if(previewQueued){previewQueued=false;refreshPreview();}
 }
}
function modal(title,body,actions=[]){cancelEmailReview();$('modal-body').onclick=null;$('modal-body').onchange=null;$('modal-body').onkeydown=null;$('modal-title').textContent=title;$('modal-body').innerHTML=body;$('modal-error').textContent='';$('modal-actions').innerHTML='<button data-modal-cancel>Cancel</button>'+actions.map((a,i)=>`<button data-modal-action="${i}" class="${a.primary?'primary':''} ${a.danger?'danger':''}">${esc(a.label)}</button>`).join('');modalAction=actions;if(!$('modal').open)$('modal').showModal();Calendar.connectFields($('modal-body'));}
let emailReviewToken;
function cancelEmailReview(){
 if(!emailReviewToken)return;
 const token=emailReviewToken;
 emailReviewToken=null;
 api.request('emailCancel',{token}).catch(()=>{});
}
$('modal').addEventListener('cancel',cancelEmailReview);
async function emailCallSheet(){
 const review=await api.request('emailReview',{projectId:project.id,dayId});
 const args={token:review.token};
 const status=text=>{if(emailReviewToken===review.token)$('sheet-email-status').textContent=text;};
 const copy=async(part,label)=>{
  await api.request('emailCopy',{...args,part});
  status(label);
 };
 const exportFiles=async()=>{
  const result=await api.request('emailExport',{...args,format:$('sheet-email-format').value});
  status(result.canceled?'Export canceled.':'Attachments saved to '+result.path);
 };
 const open=async()=>{
  const result=await api.request('emailOpen',{...args,format:$('sheet-email-format').value});
  status(result.reason);
 };
 const attachmentOptions='<option value="pdf">PDF · all pages, retains clickable Maps links if present</option>'+(review.canRenderPNGs?'<option value="png">PNG · one image per page</option>':'');
 const issues=(label,items)=>items.length?'<li>'+label+' ('+items.length+') · '+items.map(esc).join(', ')+'</li>':'';
 const recipients=review.recipients.length;
 const windowsMail=review.mailClient==='windows';
 const actions=[
  {label:'Copy subject',run:()=>copy('subject','Subject copied.')},
  {label:'Copy body',run:()=>copy('body','Message body copied.')},
  ...(recipients?[{label:'Copy Bcc addresses',run:()=>copy('addresses','Addresses copied. Paste into Bcc and leave To and Cc empty.')}]:[]),
  {label:'Export attachments…',run:exportFiles},
  ...(recipients&&review.canOpenMail&&!review.printedEmail?[{label:windowsMail?'Open in mail app':'Open in Apple Mail',primary:true,run:open}]:[])
 ];
 modal('Email Call Sheet',`<p><strong>${esc(review.revisionLabel)}</strong> · ${review.counts.cast} listed cast · ${review.counts.crew} listed crew</p>
 <p><strong>${recipients} Bcc ${recipients===1?'recipient':'recipients'}</strong>${review.counts.duplicates?' · '+review.counts.duplicates+' duplicate '+(review.counts.duplicates===1?'address':'addresses')+' combined':''}</p>
 ${recipients?'<details><summary>Review Bcc addresses</summary><ul>'+review.recipients.map(address=>'<li>'+esc(address)+'</li>').join('')+'</ul></details>':'<p class="inline-notice">No valid email addresses. You can export attachments or copy the message.</p>'}
 <ul class="issues">${issues('Missing email',review.missing)}${issues('Invalid email',review.invalid)}</ul>
 ${review.printedEmail?'<p class="inline-notice">This attachment prints personal email addresses. Turn off personal contacts on a draft to share a private copy.</p>':''}
 <label class="field">Attachment format<select id="sheet-email-format">${attachmentOptions}</select></label>
 <label class="field">Subject<input readonly value="${esc(review.subject)}"></label>
 <label class="field">Message<textarea readonly rows="7">${esc(review.body)}</textarea></label>
 ${recipients&&review.canOpenMail&&!review.printedEmail?(windowsMail
  ?'<p>Open the unsent message and its attachments in the Windows app associated with .eml files.</p>'
  :'<p>In Apple Mail, choose <strong>Message → Send Again</strong> to make an editable, unsent draft with attachments.</p>'):''}
 <p class="tiny">For manual composition, export the attachments, copy the subject and body, and paste any copied addresses into Bcc. Leave To and Cc empty.</p>
 <p id="sheet-email-status" role="status"></p>`,actions);
 emailReviewToken=review.token;
}
function closeModal(){if(!productionBusy&&!availabilityClosingBlocked()){cancelEmailReview();$('modal').close();}}
$('modal').addEventListener('cancel',e=>{if(productionBusy)e.preventDefault();});
function addCall(personId){if(Records.deleted(project,'people',personId))return;if(day().calls.some(c=>c.personId===personId))return;day().calls.push({id:uid(),personId,...CallDefaults.initial(project,day(),project.people.find(p=>p.id===personId)),offset:0,pickup:'',makeup:'',ready:'',notes:''});}
function addDayData(date,label){return {id:uid(),label,date,unit:day()?.unit||'A',lunchMode:'auto',overrides:{},sheetOverrides:{},background:[],schedule:[],calls:[],weather:{mode:'manual',summary:'',approved:false},layout:clone(day()?.layout||Layouts.defaults()),baseRevisionId:null};}
function dayDialog(duplicate=false,date){const initialDate=date||(duplicate?(day()?.date||new Date().toISOString().slice(0,10)):Days.nextDayDate(project.days));modal(duplicate?'Duplicate shooting day':'Add shooting day',`<div class="form-grid"><label class="field">Day label<input id="new-day-label" value="Day ${String(project.days.length+1).padStart(2,'0')}"></label>${Calendar.dateField({id:'new-day-date',label:'Date',value:initialDate})}</div><p>${duplicate?'A separate draft will copy calls, schedule and layout. Weather approval and issued state reset.':'Days have stable identities independent of their dates. Multiple units can share one date.'}</p>`,[{label:duplicate?'Create copy':'Add day',primary:true,run:async()=>{const date=$('new-day-date').value;if(!Days.validDate(date))throw Error('Choose a shooting date.');let d=duplicate?clone(day()):addDayData(date,$('new-day-label').value);d.id=uid();d.label=$('new-day-label').value||'New day';d.date=date;d.lockedRevisionId=null;d.baseRevisionId=null;d.weather={mode:'manual',summary:'',approved:false};d.calls.forEach(c=>c.id=uid());d.schedule.forEach(c=>c.id=uid());project.days.push(d);dayId=d.id;calendarMonth=d.date.slice(0,7);revealDay();mark();await flush();closeModal();render();}}]);}
function weekLabel(g){return g.key==='undated'?'Dates needed':`${g.key} – ${g.end}`;}
function chooseWeek(key){const g=Days.weeks(project.days).find(g=>g.key===key);if(!g)return;visibleWeek=key;weekPage=0;selectDay(g.days[0].id);}
function daysOverview(){const groups=Days.weeks(project.days),selected=groups.find(g=>g.days.some(d=>d.id===dayId));modal('All shooting days',`<p>Calendar weeks run Sunday–Saturday. Gaps are retained; weeks without shooting days are skipped. Equal dates keep production order. Choose a day to reveal it in the calendar, or open its daily sheet there.</p><div class="weeks-overview">${groups.map((g,i)=>`<section class="shoot-week ${g===selected?'selected-week':''}"><header><h3>Week ${i+1} · ${esc(weekLabel(g))}</h3><button data-choose-week="${g.key}">Choose week ${i+1}</button></header><div class="week-strip">${g.days.map(d=>`<button class="overview-day ${d.id===dayId?'selected-day':''}" data-day="${d.id}" aria-current="${d.id===dayId?'date':'false'}"><strong>${esc(d.label)}</strong><span>${esc(d.date||'Date needed')}</span><small>Unit ${esc(d.unit||'—')} · ${d.schedule.length} schedule items${d.lockedRevisionId?' · Issued':''}</small></button>`).join('')}</div></section>`).join('')||'<p class="empty">No shooting days. Add a day with + or restore a deleted day.</p>'}</div>`,[]);}
async function changeDay(command,stack=undoDays){
 const before=clone(project),oldSelected=dayId;const oldOrder=Days.ordered(project.days),index=oldOrder.findIndex(d=>d.id===dayId);
 const inverse=Days.apply(project,command);if(!project.days.some(d=>d.id===dayId))dayId=Days.ordered(project.days)[Math.min(Math.max(index,0),project.days.length-1)]?.id;
 mark();try{await flush();}catch(e){project=before;dayId=oldSelected;mark();render();throw e;}
 stack.push(inverse);
 const changedDate=command.kind==='date'&&command.id===dayId?day()?.date:command.kind==='scene'?project.days.find(d=>d.id===command.targetId)?.date:null;
 if(Days.validDate(changedDate))calendarMonth=changedDate.slice(0,7);
 revealDay();render();return inverse;
}
const calendarWarningPreference='confirm-calendar-conflicts';
function calendarFocus(kind,id,rowId){
 const root=$('days').querySelector('.calendar-month-body:not(.drag-parked)');
 const card=[...root?.querySelectorAll('[data-calendar-day]')||[]].find(el=>el.dataset.calendarDay===id);
 const control=kind==='scene'?[...card?.querySelectorAll('[data-drag-scene]')||[]].find(el=>el.dataset.dragScene===rowId):card?.querySelector('[data-day]');
 (control||$('days-overview')).focus();
}
function restoreCalendarFocus(session){
 if(view!=='calendar'||project.id!==session.projectId)return;
 const month=session.destinationMonth||session.originMonth;
 if(calendarMonth!==month){calendarMonth=month;renderCalendar();}
 if(!session.destinationId&&session.originScroll!==undefined)window.scrollTo(0,session.originScroll);
 calendarFocus(session.kind,session.destinationId||session.id,session.rowId);
}
$('modal').addEventListener('close',()=>{
 if($('modal').open||!calendarReview)return;
 const session=calendarReview;calendarReview=null;
 restoreCalendarFocus(session);
});
function calendarReviewDialog(data){
 const source=project.days.find(d=>d.id===data.id);
 if(!source)return;
 const movingScene=data.kind==='scene';
 const row=source.schedule.find(r=>r.id===data.rowId),scene=project.scenes.find(s=>s.id===row?.sceneId);
 if(movingScene&&!scene)return;
 const session={...data,projectId:project.id,version,dirty,originMonth:data.originMonth||calendarMonth};
 const dayChoices=Days.ordered(project.days).filter(d=>d.id!==source.id&&Days.validDate(d.date)&&(!data.targetDate||d.date===data.targetDate));
 const inputId=movingScene?'calendar-scene-destination':'change-day-date';
 const description=movingScene
  ? `Move <b>${esc(CalendarMoves.sceneLabel(scene))}</b> from ${esc(CalendarMoves.dayLabel(source))}. Personal calls stay as entered on both days. The scene keeps its timing, notes, and cast links.`
  : `<b>${esc(CalendarMoves.dayLabel(source))}</b> keeps its identity, calls, schedule and layout. Weather approval resets for the new date. Issued PDFs retain their original date and bytes.`;
 const input=movingScene
  ? `<label class="field">Destination shooting day<select id="${inputId}">${options(dayChoices.map(d=>({id:d.id,name:CalendarMoves.dayLabel(d)+(d.lockedRevisionId?' · Issued':'')})),data.targetId,'Choose a shooting day and unit…')}</select></label>`
  : Calendar.dateField({id:inputId,label:'New shooting date',value:data.date||source.date});
 const action={label:movingScene?'Move Scene':'Change Date',primary:true,run:confirm};
 modal(movingScene?'Move scheduled scene':'Change shooting date',`<p>${description}</p>${input}<div id="calendar-move-review" aria-live="polite"></div>`,[action]);
 calendarReview=session;
 const field=$(inputId),button=$('modal-actions').querySelector('[data-modal-action]');
 const focus=()=>field.focus();
 function command(){
  const value=field.value;
  if(movingScene)return {kind:'scene',id:data.id,rowId:data.rowId,targetId:value,beforeId:value===data.targetId?data.beforeId:undefined};
  return {kind:'date',id:data.id,date:value};
 }
 function refresh(){
  $('modal-error').textContent='';button.disabled=true;button.textContent=action.label;
  const output=$('calendar-move-review');output.innerHTML='';
  if(!field.value){
   if(!movingScene){$('modal-error').textContent='Choose a valid date between 1900 and 2100.';button.disabled=false;}
   return;
  }
  if(!movingScene&&field.value===source.date)return;
  try{
   const plan=CalendarMoves.plan(project,command()),suppressed=readPreference(calendarWarningPreference,true)===false;
   const list=items=>'<ul class="issues">'+items.map(item=>'<li>'+esc(item)+'</li>').join('')+'</ul>';
   const insertion=movingScene&&command().beforeId?plan.target.schedule.find(r=>r.id===command().beforeId):null;
   const next=project.scenes.find(s=>s.id===insertion?.sceneId);
   output.innerHTML=`${movingScene?`<p>${next?'Insert before '+esc(CalendarMoves.sceneLabel(next))+' on ':'Append to '}${esc(CalendarMoves.dayLabel(plan.target))}.</p>`:''}${plan.occupied.length?`<h3>Already on this date</h3>${list(plan.occupied)}<p>The moved day will remain a separate shooting day.</p>`:''}${plan.conflicts.length&&!suppressed?`<h3>Scheduling conflicts (${plan.conflicts.length})</h3>${list(plan.conflicts)}<label class="check"><input id="suppress-calendar-warning" type="checkbox"> Don't show this warning again</label><p class="tiny">Settings &amp; Help → Reset Warnings restores calendar conflict warnings.</p>`:suppressed?'<p class="tiny">Calendar conflict warnings are hidden on this device. Restore them in Settings &amp; Help → Reset Warnings.</p>':''}${plan.unknown.length?`<details class="calendar-review-details"><summary>Missing or uncertain information (${plan.unknown.length})</summary>${list(plan.unknown)}</details>`:''}`;
   if(plan.conflicts.length&&!suppressed)button.textContent=movingScene?'Move Scene Anyway':'Change Date Anyway';
   button.disabled=false;
  }catch(e){$('modal-error').textContent=e.message;}
 }
 async function confirm(){
  const active=()=>calendarReview===session&&$('modal').open&&view==='calendar'&&project.id===session.projectId;
  const selected=command(),suppress=$('suppress-calendar-warning')?.checked;
  field.disabled=true;
  try{
   await flush();
   if(!active())return;
   const current=await api.request('get',{id:session.projectId});
   if(!active())return;
   if(dirty!==session.dirty||version!==session.version||current.version!==session.version)throw Error('The production changed during review. Close this dialog and review the move again.');
   const plan=CalendarMoves.plan(project,selected);
   productionBusy=true;
   try{
    await changeDay(selected);
    redoDays=[];renderSide();
    if(suppress&&plan.conflicts.length)writePreference(calendarWarningPreference,false);
    session.destinationId=plan.target.id;
    session.destinationMonth=plan.target.date.slice(0,7);
   }finally{productionBusy=false;}
   closeModal();
   toast(movingScene?'Scene moved.':'Shooting date changed.');
  }finally{field.disabled=false;}
 }
 field.addEventListener('input',refresh);field.addEventListener('change',refresh);
 refresh();
 focus();
}
function dayActions(id){const d=project.days.find(d=>d.id===id);if(!d)return;modal('Shooting day actions',`<p><b>${esc(d.label)}</b> · ${esc(d.date||'Date needed')} · Unit ${esc(d.unit)}</p>`,[{label:'Change Date',run:async()=>calendarReviewDialog({kind:'date',id})},{label:'Delete',run:async()=>deleteDay(id)}]);}
async function deleteDay(id){const d=project.days.find(d=>d.id===id);if(!d)return;const remove=async suppress=>{await changeDay({kind:'delete',id});redoDays=[];if(suppress)writePreference('confirm-day-deletion',false);closeModal();renderSide();toast('Day moved to Deleted days. Restore it there or use Undo day change.');};if(readPreference('confirm-day-deletion',true)===false)return remove(false);
 modal('Delete shooting day?',`<p>Move <b>${esc(d.label)}</b> (${esc(d.date||'Date needed')}, Unit ${esc(d.unit)}) to Deleted days?</p><p>Only this day leaves the active schedule. Its calls, schedule, layout and IDs are retained for restoration, including after reopening. Production cast, crew, scenes, locations, other shooting days and all original issued PDFs remain. Restore from Deleted days or use Undo day change.</p><label class="check"><input id="suppress-day-warning" type="checkbox"> Don't show again</label><p class="tiny">Settings → Reset Warnings restores this confirmation.</p>`,[{label:'Delete shooting day',primary:true,run:async()=>remove($('suppress-day-warning').checked)}]);
}
function showDeletedDays(){modal('Deleted shooting days',`<p>Days are retained in this project and its exported archive. Restoring retains the original day ID, contents and issued links.</p>${(project.deletedDays||[]).map(d=>`<article class="deleted-day"><div><strong>${esc(d.label)}</strong><p>${esc(d.date||'Date needed')} · Unit ${esc(d.unit)} · ${d.schedule.length} schedule items · ${d.calls.length} calls</p></div><button data-restore-day="${d.id}">Restore ${esc(d.label)}</button></article>`).join('')||'<p class="empty">No deleted shooting days.</p>'}`,[]);}
$('days-overview').onclick=()=>transition(async()=>daysOverview());$('deleted-days').onclick=()=>transition(async()=>showDeletedDays());
async function replayCalendarChange(source,destination,buttonID){
 const command=source.at(-1);if(!command)return;
 const keepFocus=document.activeElement===$(buttonID);
 await changeDay(command,destination);source.pop();renderSide();
 if(keepFocus){
  const button=$(buttonID),alternative=buttonID==='undo-day'?'redo-day':'undo-day';
  (button.disabled?$(alternative):button).focus();
 }
}
$('undo-day').onclick=()=>transition(()=>replayCalendarChange(undoDays,redoDays,'undo-day'));
$('redo-day').onclick=()=>transition(()=>replayCalendarChange(redoDays,undoDays,'redo-day'));
function calendarDragSource(target){
 const element=target.closest('[data-drag-day],[data-drag-scene]');
 if(!element)return;
 return {element,kind:element.dataset.dragDay?'date':'scene',id:element.closest('[data-calendar-day]').dataset.calendarDay,rowId:element.dataset.dragScene};
}
function calendarActionMenu(e){
 const source=calendarDragSource(e.target),overflow=e.target.closest('[data-day-options]');
 if(source||overflow){
  e.preventDefault();
  transition(async()=>source?.kind==='scene'?calendarReviewDialog(source):dayActions(source?.id||overflow.dataset.dayOptions));
 }
}
$('days').addEventListener('contextmenu',calendarActionMenu);
$('days').addEventListener('keydown',e=>{if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10')calendarActionMenu(e);});

const calendarDragType='application/x-script-call-calendar';
function clearDragTarget(){
 if(!calendarDrag)return;
 clearTimeout(calendarDrag.monthTimer);calendarDrag.monthTimer=null;calendarDrag.monthButton=null;
 calendarDrag.target?.classList.remove('calendar-drop-target');calendarDrag.target=null;
}
function finishCalendarDrag(restore){
 const drag=calendarDrag;if(!drag)return;
 clearDragTarget();
 calendarDrag=null;
 $('shooting-calendar').classList.remove('calendar-dragging');
 $('days').querySelector('.drag-parked')?.remove();
 if(restore)restoreCalendarFocus(drag);
}
function dropTarget(element,drag){
 const cell=element.closest('.calendar-cell'),date=cell?.getAttribute('aria-label'),card=element.closest('[data-calendar-day]');
 if(drag.kind==='date'){
  if(!Days.validDate(date)||project.days.find(d=>d.id===drag.id)?.date===date)return;
  return {element:cell,date};
 }
 if(!Days.validDate(date))return;
 const source=project.days.find(d=>d.id===drag.id),row=source?.schedule.find(r=>r.id===drag.rowId);
 const eligible=d=>d.id!==drag.id&&!d.lockedRevisionId&&!d.schedule.some(r=>r.id===drag.rowId||r.type==='scene'&&r.sceneId===row?.sceneId);
 if(card){
  const target=project.days.find(d=>d.id===card.dataset.calendarDay);
  if(!target||!eligible(target))return;
  const insertion=element.closest('[data-calendar-row]');
  return {element:insertion||card,targetId:target.id,beforeId:insertion?.dataset.calendarRow};
 }
 const possible=project.days.filter(d=>d.date===date&&eligible(d));
 if(possible.length)return {element:cell,targetDate:date};
}
$('days').addEventListener('dragstart',e=>{
 const source=calendarDragSource(e.target);
 if(!source||$('modal').open){e.preventDefault();return;}
 finishCalendarDrag(false);
 calendarDrag={...source,token:uid(),projectId:project.id,dirty,originMonth:calendarMonth,originScroll:window.scrollY};
 e.dataTransfer.effectAllowed='move';e.dataTransfer.setData(calendarDragType,calendarDrag.token);
 $('shooting-calendar').classList.add('calendar-dragging');
});
$('shooting-calendar').addEventListener('dragover',e=>{
 const drag=calendarDrag;
 if(!drag||drag.projectId!==project.id||drag.dirty!==dirty||!e.dataTransfer.types.includes(calendarDragType))return;
 const month=e.target.closest('[data-month-step]:not([disabled])');
 if(month){
  if(drag.monthButton!==month){
   clearDragTarget();drag.monthButton=month;month.classList.add('calendar-drop-target');
   drag.target=month;
   drag.monthTimer=setTimeout(()=>{
    if(calendarDrag!==drag||drag.monthButton!==month)return;
    clearDragTarget();
    calendarMonth=Days.shiftMonth(calendarMonth,Number(month.dataset.monthStep));renderCalendar();window.scrollTo(0,0);
   },650);
  }
  e.preventDefault();e.dataTransfer.dropEffect='move';return;
 }
 const target=dropTarget(e.target,drag);
 if(drag.target!==target?.element){clearDragTarget();drag.target=target?.element;drag.target?.classList.add('calendar-drop-target');}
 if(target){e.preventDefault();e.dataTransfer.dropEffect='move';}
});
$('shooting-calendar').addEventListener('dragleave',e=>{if(!e.relatedTarget||!$('shooting-calendar').contains(e.relatedTarget))clearDragTarget();});
$('shooting-calendar').addEventListener('drop',e=>{
 const drag=calendarDrag;
 if(!drag||e.dataTransfer.getData(calendarDragType)!==drag.token)return;
 e.preventDefault();
 const target=dropTarget(e.target,drag);
 const valid=target&&project.id===drag.projectId&&drag.dirty===dirty;
 finishCalendarDrag(!valid);
 if(!valid)return;
 transition(async()=>{
  if(view!=='calendar'||project.id!==drag.projectId||drag.dirty!==dirty||$('modal').open){restoreCalendarFocus(drag);return;}
  calendarReviewDialog({...drag,...target});
 });
});
window.addEventListener('dragend',()=>finishCalendarDrag(true));
document.addEventListener('dragover',e=>{if(calendarDrag&&!$('shooting-calendar').contains(e.target))clearDragTarget();});

async function issue(){
 await flush();const reviewedVersion=version;if(locked()){day().lockedRevisionId=null;mark();await flush();render();toast('New draft created. Earlier issued PDFs remain unchanged.');return;}
 const check=await api.request('review',{projectId:project.id,dayId});
 modal('Review before issue',`<p>Issue a frozen snapshot and preserve its original PDF. Future edits start a new draft.</p>${check.errors.length?'<h3>Required fixes</h3><ul class="issues errors">'+check.errors.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul>':'<p>No blocking errors.</p>'}${check.warnings.length?'<h3>Review notes</h3><ul class="issues">'+check.warnings.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><label class="check"><input type="checkbox" id="ack-warnings"> I reviewed these warnings and approve this revision.</label>':''}`,check.errors.length?[]:[{label:'Issue revision',primary:true,run:async()=>{const ack=!check.warnings.length||$('ack-warnings')?.checked;if(!ack)throw Error('Acknowledge the review notes before issuing.');const state=await api.request('issue',{projectId:project.id,dayId,version:reviewedVersion,acknowledgeWarnings:ack});closeModal();await useState(state);toast('Revision issued and original PDF preserved locally.');}}]);
}
function forecastAction(){
 if(locked())return;
 if(!WeatherState.manual(day().weather))return requestForecast({force:true});
 modal('Resume automatic weather?', '<p>A new forecast replaces the manual summary. Your temperature and weather symbol overrides stay saved.</p>',
  [{label:'Resume automatic forecast',primary:true,run:async()=>{closeModal();await requestForecast({force:true,replaceManual:true});}}]);
}
function useManualWeather(){
 if(locked())return;
 const {selected,id,key}=weatherContext(),old=selected.weather;
 forecastAttempts.delete(id);
 selected.weather={mode:'manual',summary:old.mode==='manual'||WeatherState.fresh(old,key)?old.summary:'',approved:false,autoDisabled:true};
 mark();
 renderDaily();
}
async function pdfExport(revisionId){await flush();const result=await api.request('exportPDF',{projectId:project.id,dayId,revisionId});if(!result.canceled)toast('PDF saved: '+result.path);}
const actions={
 'availability-cast':()=>transition(async()=>showAvailability('cast')),'availability-crew':()=>transition(async()=>showAvailability('crew')),
 'company-image':chooseCompanyImage,'company-image-remove':()=>setCompanyImage({mode:'none'}),'company-image-default':()=>setCompanyImage({mode:'default'}),
 'lunch-auto':()=>transition(async()=>{if(locked())return;Lunch.automatic(day());mark();await flush();renderDaily();}),
 'solar-edit':()=>transition(async()=>solarDialog()),'solar-reset':()=>{if(locked())return;delete day().solarOverrides;mark();refreshPreview();},
 'source-details':()=>{const p=project.productionDesk;if(!p)return;modal('Production Desk source details',`<p>Source ID: ${esc(p.sourceId)}<br>Scenario: ${esc(p.scenarioId)}<br>File SHA-256: ${esc(p.hash)}</p><p>All source categories, breakdowns, script, shots, calendars, scenarios, availability and annotation metadata are retained below. PDF bytes stay in the original .productiondesk file. This view is read-only.</p><pre>${esc(JSON.stringify(p.model,null,2))}</pre>`,[]);},
 'edit-locations':()=>{view='production';master='locations';render();},
 'new-draft':issue,'pdf':()=>pdfExport(),'refresh-preview':refreshPreview,
 'forecast':forecastAction,'manual-weather':useManualWeather,
 'add-linked-scene':()=>transition(async()=>addLinkedSceneDialog()),
 'add-scene':()=>{const id=$('add-scene-select').value,s=project.scenes.find(s=>s.id===id);if(!s||Records.deleted(project,'scenes',s.id))return toast('Choose an active scene to add.');day().schedule.push({id:uid(),type:'scene',sceneId:id,description:'',start:'',offset:0,duration:s.durationMinutes||60});s.castIds.forEach(addCall);mark();render();},
 'add-break':()=>{day().schedule.push({id:uid(),type:'meal',sceneId:'',description:'Meal break',start:'12:30',offset:0,duration:30});mark();render();},
 'custom-section':()=>{const l=day().layout;if(l.custom.length>=20)return;const item={id:uid(),title:'Additional information',text:''};l.custom.push(item);l.sectionOrder?.push(layoutCustomKey(item));mark();renderDaily();},
 'save-layout-template':saveLayoutTemplate,
 'reload-layout-preset':()=>chooseLayoutPreset(currentLayoutPreset(day().layout)),
 'undo-layout-preset':undoLayoutPreset,
 'add-background':()=>{day().background.push({id:uid(),type:'background',quantity:1,description:'',call:'',notes:''});mark();render();},
 'add-cast':()=>addPerson('cast'),'add-crew':()=>addPerson('crew'),
 'add-location':()=>{const locationId=uid();const expanded=readPreference('location-cards:'+project.id,{});expanded[locationId]=true;writePreference('location-cards:'+project.id,expanded);project.locations.push({id:locationId,name:'New location',address:'',latitude:null,longitude:null,zone:'',parking:'',hospital:'',emergencyPhone:'',verified:false});showNewRegisterCard('locations',`locations.${project.locations.length-1}.name`);},
 'add-scene-master':()=>{const sceneId=uid(),pref=readPreference('scene-cards:'+project.id,{});pref[sceneId]=true;writePreference('scene-cards:'+project.id,pref);project.scenes.push({id:sceneId,number:String(project.scenes.length+1),slug:'INT. NEW SET - DAY',synopsis:'',eighths:0,castIds:[],locationId:'',script:'',shots:[],durationMinutes:60});showNewRegisterCard('scenes',`scenes.${project.scenes.length-1}.number`);}
};
function addPerson(type){
 const index=project.people.length;
 project.people.push({id:uid(),name:'New '+(type==='cast'?'performer':'crew member'),type,role:'',department:type==='cast'?'Cast':'Production',character:'',email:'',phone:''});
 showNewRegisterCard(type,`people.${index}.name`);
}
function showNewRegisterCard(type,path){
 registerQueries.delete(registerScope(type));
 mark();render();
 document.querySelector(`[data-bind="${path}"]`)?.focus();
}
document.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;
 try{
  if(b.hasAttribute('data-modal-cancel'))return closeModal();
  if(b.dataset.modalAction!==undefined){b.disabled=true;try{await modalAction[Number(b.dataset.modalAction)].run();}catch(err){$('modal-error').textContent=err.message;}finally{b.disabled=false;}return;}
  const mapAction=b.dataset.mapResolve||b.dataset.mapReplace||b.dataset.mapCoordinates||b.dataset.mapOpen;
  if(mapAction){
   const [id,kind]=mapAction.split(':'),loc=activeMapLocation(id);
   if(!loc||!Object.hasOwn(Details.places,kind))throw Error('Location no longer exists.');
   if(b.dataset.mapResolve)return lookupLocationMap(loc,kind,{force:true});
   if(b.dataset.mapReplace)return applyMapChoice(loc,kind,'address');
   if(b.dataset.mapCoordinates)return applyMapChoice(loc,kind,'coordinates');
   const owner=project;
   await flush();
   if(project===owner)return await api.request('openLocationMap',{projectId:owner.id,locationId:id,kind});
   return;
  }
  if(b.dataset.recordDelete){const [entity,id]=b.dataset.recordDelete.split(':');return transition(async()=>deleteRecordDialog(entity,id));}
  if(b.dataset.recordTrash){const [entity,type]=b.dataset.recordTrash.split(':');return transition(async()=>showDeletedRecords(entity,type));}
  if(b.dataset.sceneCollapse||b.dataset.sceneExpand){commitPageLengths();const open=!!b.dataset.sceneExpand,pref=readPreference('scene-cards:'+project.id,{});for(const scene of activeScenes())pref[scene.id]=open;writePreference('scene-cards:'+project.id,pref);document.querySelectorAll('[data-scene-card]').forEach(el=>el.open=open);return;}
  if(b.dataset.locationCollapse||b.dataset.locationExpand){const open=!!b.dataset.locationExpand,pref=readPreference('location-cards:'+project.id,{});for(const loc of activeLocations())pref[loc.id]=open;writePreference('location-cards:'+project.id,pref);document.querySelectorAll('[data-location-card]').forEach(el=>el.open=open);return;}
  if(b.dataset.callCollapse||b.dataset.callExpand){const position=captureCallView(callScope(section));for(const card of document.querySelectorAll('[data-call-card]'))if(!card.hidden)card.open=!!b.dataset.callExpand;restoreCallView(position);return;}

  if(b.dataset.monthStep)return transition(async()=>{calendarMonth=Days.shiftMonth(calendarMonth,Number(b.dataset.monthStep));renderCalendar();});
  if(b.hasAttribute('data-calendar-selected'))return transition(async()=>{if(Days.validDate(day()?.date))calendarMonth=day().date.slice(0,7);renderCalendar();document.querySelector('.calendar-day.selected-day')?.scrollIntoView({block:'nearest'});});
  if(b.dataset.addDate)return transition(async()=>dayDialog(false,b.dataset.addDate));
  if(b.dataset.openDaily)return transition(async()=>{view='daily';selectDay(b.dataset.openDaily);});
  if(b.dataset.dayOptions)return transition(async()=>dayActions(b.dataset.dayOptions));
  if(b.dataset.chooseWeek)return transition(async()=>{chooseWeek(b.dataset.chooseWeek);closeModal();});
  if(b.dataset.restoreDay)return transition(async()=>{await changeDay({kind:'restore',id:b.dataset.restoreDay});redoDays=[];selectDay(b.dataset.restoreDay);showDeletedDays();});
  if(b.dataset.day)return transition(async()=>{
   selectDay(b.dataset.day);
   if($('modal').open)closeModal();
   if(b.hasAttribute('data-drag-day'))calendarFocus('date',b.dataset.day);
  });
  if(b.dataset.view)return transition(async()=>{view=b.dataset.view;render();});
  if(b.dataset.section)return transition(async()=>{view='daily';section=b.dataset.section;render();});
  if(b.dataset.master){master=b.dataset.master;await flush();return renderProduction();}
  if(b.dataset.sheetReset){delete day().sheetOverrides[b.dataset.sheetReset];mark();return render();}
  if(b.dataset.reset){delete day().overrides[b.dataset.reset];mark();return render();}
  if(b.dataset.action){await actions[b.dataset.action]?.();return;}
  if(b.dataset.restoreLayoutSection)return restoreLayoutSection(b.dataset.restoreLayoutSection);
  if(b.dataset.layoutMove)return stepLayoutSection(b.dataset.layoutMove);
  if(b.dataset.move){const [,a,delta]=b.dataset.move.split(':'),i=Number(a),list=day().schedule,j=Records.scheduleNeighbor(project,list,i,Number(delta));if(j<0||j>=list.length)return;[list[i],list[j]]=[list[j],list[i]];mark();return render();}
  if(b.dataset.remove){
   const [kind,i]=b.dataset.remove.split(':');
   if(kind==='custom'){const l=day().layout;day().layout=Layouts.remove(l,layoutCustomKey(l.custom[Number(i)]),layoutCustomKey);}
   else (kind==='background'?day().background:day().schedule).splice(Number(i),1);
   mark();return render();
  }
  if(b.dataset.script){const s=project.scenes.find(s=>s.id===b.dataset.script);
   const source=calendarDragSource(b),sceneActions=source?[{label:'Move Scene',run:()=>transition(async()=>calendarReviewDialog(source))}]:[];
   modal(s.number+' · '+s.slug,`<p>${esc(s.synopsis)}</p><p class="tiny">Local scene ID: ${esc(s.id)}<br>Source ID: ${esc(s.sourceId||'User-created')}</p>${s.script?'<pre>'+esc(s.script)+'</pre>':'<p>No screenplay text supplied by this source.</p>'}${s.shots?.length?'<h3>Source shots & camera setups</h3>'+s.shots.map(shot=>'<article class="row-card"><p><b>'+esc(shot.number)+' · '+esc(shot.name)+'</b><br>'+esc(shot.description||'')+'</p><p>'+esc(shot.size)+' / Camera '+esc(shot.camera||'—')+' / '+esc(shot.lens)+' mm / '+esc(shot.movement||'')+' / '+esc(shot.equipment||'')+'</p><p>'+esc(shot.day||'Unscheduled')+' · '+esc(shot.status||'')+' · takes '+esc(shot.takes??'')+' · circle '+esc(shot.circleTake||'—')+'<br>Setup '+esc(shot.setupMinutes??'—')+' min / shoot '+esc(shot.shootMinutes??'—')+' min / actual '+esc(shot.actualMinutes||'—')+' min</p><p class="tiny">Shot ID: '+esc(shot.id)+'<br>Source shot ID: '+esc(shot.sourceId||'Not supplied')+'<br>Camera object: '+esc(shot.cameraObjectId||'Not supplied')+'</p><p>'+esc(shot.notes)+'</p></article>').join(''):''}`,sceneActions);return;}
  if(b.dataset.revisionExport)return pdfExport(b.dataset.revisionExport);
  if(b.dataset.revisionPreview){const r=await api.request('revision',{projectId:project.id,revisionId:b.dataset.revisionPreview});modal('Issued R'+r.number,`<p>Issued ${esc(r.issued)}. SHA-256 ${esc(r.hash)}</p><iframe id="revision-frame" sandbox="allow-same-origin" title="Issued revision preview" width="100%" height="500"></iframe>`,[]);$('revision-frame').srcdoc=r.html;}
 }catch(err){error(err);}
});
document.addEventListener('change',e=>{const el=e.target;
 if(el.id==='layout-preset')return chooseLayoutPreset(el.value);
 if(el.id==='calendar-month'){calendarMonth=el.value;renderCalendar();return;}
 if(el.dataset.attend){const position=captureCallView(callScope(section),el.dataset.attend);if(el.checked)addCall(el.dataset.attend);else day().calls=day().calls.filter(c=>c.personId!==el.dataset.attend);refreshCallList(position);}
 if(el.dataset.hide){const k=el.dataset.hide;day().layout.hidden=day().layout.hidden.filter(x=>x!==k);if(!el.checked)day().layout.hidden.push(k);mark();refreshPresetControls();}
 if(el.dataset.sceneCast){const [i,id]=el.dataset.sceneCast.split(':');project.scenes[i].castIds=project.scenes[i].castIds.filter(x=>x!==id);if(el.checked)project.scenes[i].castIds.push(id);mark();}
});
$('production').onchange=()=>transition(async()=>useState(await api.request('get',{id:$('production').value})));
$('save').onclick=()=>Promise.resolve().then(()=>{commitPageLengths();return flush();}).then(()=>toast('Saved on this device.')).catch(error);
$('new-production').onclick=()=>transition(async()=>modal('New production','<label class="field">Production title<input id="new-production-title" value="Untitled production"></label>',[{label:'Create production',primary:true,run:async()=>{let state=await api.request('create',{title:$('new-production-title').value});const clock=readPreference('default-time-display',null),unit=readPreference('default-temperature-unit',null);if(['12','24'].includes(clock))state.project.timeDisplayClock=clock;if(['C','F'].includes(unit))state.project.temperatureUnit=unit;if(['12','24'].includes(clock)||['C','F'].includes(unit))state=await api.request('save',{project:state.project,version:state.version});closeModal();view='production';master='general';await useState(state);}}]));
$('add-day').onclick=()=>transition(async()=>dayDialog());$('duplicate-day').onclick=()=>transition(async()=>dayDialog(true));
$('previous').onclick=()=>transition(async()=>{const days=Days.ordered(project.days);selectDay(days[days.findIndex(d=>d.id===dayId)-1].id);});$('next').onclick=()=>transition(async()=>{const days=Days.ordered(project.days);selectDay(days[days.findIndex(d=>d.id===dayId)+1].id);});
$('email-call-sheet').onclick=()=>transition(emailCallSheet);
$('issue').onclick=()=>issue().catch(error);$('export-pdf').onclick=()=>pdfExport().catch(error);
$('export-project').onclick=()=>transition(async()=>{const r=await api.request('exportProject',{projectId:project.id});if(!r.canceled)toast('Portable project saved: '+r.path);});
$('import-project').onclick=()=>transition(async()=>{const r=await api.request('importProject');if(!r.canceled){view='daily';await useState(r);toast('Imported as a separate production. Existing files were preserved.');}});
let productionDeskPreview=null;
function showProductionDeskPreview(r){
 productionDeskPreview=r;const s=r.summary;
 modal(r.targetId?(r.duplicate?'Production already imported':'Review Production Desk update'):'Preview Production Desk import',`<p><b>${esc(s.title)}</b><br>Source production: ${esc(s.sourceId)}</p><label class="field">Schedule scenario<select id="pd-scenario">${options(r.scenarios,r.scenarioId,null)}</select></label><p>${s.scenes} scenes · ${s.locations} shoot locations · ${s.cast} characters · ${s.shots} shots · ${s.days.length} shooting days</p><table><thead><tr><th>Day / date</th><th>Scenes in source order</th></tr></thead><tbody>${s.days.map((d,i)=>'<tr><td>Day '+(i+1)+' / '+esc(d.date||'Date required')+'</td><td>'+esc(d.scenes.join(', '))+'</td></tr>').join('')}</tbody></table><p>Unscheduled: ${esc(s.unscheduled.join(', ')||'None')}</p><p>Mapping: Shoot Location → Production Info locations; characters → cast register and daily cast rows; headings, eighths, script, all categorized elements and comments → scenes; department elements → daily department instructions; selected stripboard → daily schedule; production company, notes and revision colors → defaults. Other scenarios and source metadata remain available in Source details.</p><ul class="issues">${r.warnings.map(w=>'<li>'+esc(w)+'</li>').join('')}</ul>${r.locationCleanup.length?'<h3>Unused imported locations to remove ('+r.locationCleanup.length+')</h3><ul class="issues">'+r.locationCleanup.slice(0,50).map(loc=>'<li>'+esc(loc.name||loc.id)+'</li>').join('')+'</ul>':''}${r.conflicts.length?'<h3>Local values retained ('+r.conflicts.length+')</h3><ul class="issues">'+r.conflicts.slice(0,50).map(w=>'<li>'+esc(w)+'</li>').join('')+'</ul>':''}<p>${r.duplicate?'This exact file is already linked. Opening it makes no data changes.':r.targetId?'Updates unchanged source fields in the linked production. Local edits and issued days are preserved.':'Creates a separate linked production with the G-Casper-style template.'} Import stays local. No sheet is issued or sent. A database recovery backup is created before changes.</p>`,[{label:r.duplicate?'Open existing':r.targetId?'Apply reviewed update':'Import production',primary:true,run:async()=>{const state=await api.request('commitProductionDesk',{token:r.token});closeModal();view='daily';section='overview';dayId=state.project.days[0]?.id;await useState(state);toast(state.duplicate?'Opened existing linked production.':state.importBackup?'Production Desk import saved. Recovery backup: '+state.importBackup:'Production Desk import saved.');}}]);
 $('pd-scenario').onchange=async()=>{try{showProductionDeskPreview(await api.request('previewProductionDesk',{token:r.token,scenarioId:$('pd-scenario').value,currentProjectId:project.id}));}catch(e){$('modal-error').textContent=e.message;}};
}
$('import-productiondesk').onclick=()=>transition(async()=>{const r=await api.request('chooseProductionDesk',{currentProjectId:project.id});if(!r.canceled)showProductionDeskPreview(r);});
$('modal-close').onclick=closeModal;
function diagnosticNotice(state){
 if(boot)boot.diagnostics=state;const notice=$('diagnostic-notice');notice.hidden=!state.pending&&state.available;
 $('diagnostic-summary').textContent=state.pending?'A failure or interrupted session was recorded locally. An interruption may be a crash, force quit or power loss. Nothing has been sent.':'Local diagnostic recording is unavailable. You can still report a bug manually.';
 $('dismiss-diagnostics').hidden=!state.pending;
}
function reportBug(form={description:'',steps:'',includeDiagnostics:true}){
 modal('Report a Bug',`<p>To: <b>review@example.invalid</b></p><p>Describe what went wrong without adding private production details. App version and OS are included. Project/script/media contents, raw error messages, contacts, secrets and personal paths are excluded from automatic diagnostics. Common paths and credentials in your description are redacted; review the result before sharing.</p><label class="field">Description<textarea id="report-description" maxlength="3000" rows="4">${esc(form.description)}</textarea></label><label class="field">Steps to reproduce<textarea id="report-steps" maxlength="3000" rows="3">${esc(form.steps)}</textarea></label><label class="check"><input id="report-diagnostics" type="checkbox" ${form.includeDiagnostics?'checked':''}>Include sanitized diagnostic summary (up to 5 recent failures)</label><p class="tiny">Event log: at most 40 events / 32 KB, retained for 14 days. No memory dumps or automatic uploads. Copy/export remain available without a mail client.</p>`,[{label:'Review report',primary:true,run:async()=>{const values={description:$('report-description').value,steps:$('report-steps').value,includeDiagnostics:$('report-diagnostics').checked};const draft=await api.request('reportPreview',values);reportReview(values,draft);}}]);$('report-description').focus();
}
function reportReview(form,draft){
 modal('Review bug report',`<p>Recipient: <b>${esc(draft.to)}</b></p><label class="field">Full report to share<textarea id="report-preview" readonly rows="12">${esc(draft.text)}</textarea></label><p>Only this reviewed text will be copied, exported or handed to your default mail client. Opening a draft does not confirm delivery. No email is sent automatically.</p><p id="report-result" role="status" aria-live="polite"></p>`,[
  {label:'Edit details',run:()=>reportBug(form)},
  {label:'Copy report',run:async()=>{await api.request('reportCopy',{id:draft.id});$('report-result').textContent='Reviewed report copied. Paste it in your email client and send when ready.';}},
  {label:'Export report',run:async()=>{const r=await api.request('reportExport',{id:draft.id});$('report-result').textContent=r.canceled?'Export canceled.':'Reviewed report exported. Nothing was sent.';}},
  {label:'Open mail draft',primary:true,run:async()=>{const r=await api.request('reportMail',{id:draft.id});$('report-result').textContent=r.reason;}}
 ]);$('report-preview').focus();
}
$('report-bug').onclick=()=>reportBug();$('review-diagnostics').onclick=()=>reportBug();$('dismiss-diagnostics').onclick=async()=>{try{diagnosticNotice(await api.request('diagnosticDismiss'));}catch(e){error(e);}};
window.ScriptCallReports.onOpen(()=>reportBug());window.ScriptCallReports.onStatus(diagnosticNotice);
function settingsChoice(label,name,value,choices,help){
 return `<div class="settings-row"><div><strong id="${name}-label">${label}</strong><small id="${name}-help">${help}</small></div><div class="settings-options" role="radiogroup" aria-labelledby="${name}-label" aria-describedby="${name}-help">${choices.map(([id,title])=>`<label><input type="radio" name="${name}" value="${id}" ${value===id?'checked':''}>${title}</label>`).join('')}</div></div>`;
}
const zoneNames={
 'America/New_York':'Eastern Time','America/Chicago':'Central Time','America/Denver':'Mountain Time',
 'America/Los_Angeles':'Pacific Time','America/Anchorage':'Alaska Time','Pacific/Honolulu':'Hawaii Time','Etc/UTC':'UTC'
};
function zoneLabel(zone,date){
 if(!zone||!Availability.zoneOK(zone))return zone||'Time zone needed';
 if(!zoneNames[zone]||zone==='Etc/UTC')return zoneNames[zone]||zone;
 const instant=Days.validDate(date)?new Date(date+'T12:00Z'):new Date();
 const abbreviation=new Intl.DateTimeFormat('en-US',{timeZone:zone,timeZoneName:'short'}).formatToParts(instant).find(part=>part.type==='timeZoneName').value;
 return `${zoneNames[zone]} (${abbreviation})`;
}
function settingsZonePicker(scope){
 const d=day(),daily=scope==='day',value=daily?d.overrides.zone:project.defaults.zone;
 const zones=[...new Set([...Object.keys(zoneNames),...(value?[value]:[]),...Intl.supportedValuesOf('timeZone')])];
 const fallback=daily?Availability.dayZone(project,{...d,overrides:{primaryLocationId:d.overrides.primaryLocationId}}):'';
 const items=zones.map(id=>({id,name:zoneLabel(id,d?.date)}));
 if(daily)items.unshift({id:'inherit',name:`Inherit · ${zoneLabel(fallback,d.date)}`});
 const legacyDay=d&&!locked()?`<small>Selected day uses ${esc(zoneLabel(effectiveZone(),d.date))}.</small>`:'';
 return `<label class="field">Time zone<select id="settings-time-zone">${options(items,value??'inherit',daily?null:'Choose a time zone')}</select></label>${legacyDay}`;
}
function settingsZoneRow(){
 const d=day();
 return `<div class="settings-row"><div><strong>Time zone</strong><small>Production time sets the availability calendar. Save the production time zone for inheriting shooting days. Individual day choices take precedence.</small></div><div class="settings-zone">${d&&!locked()?`<label class="field">Apply time zone to<select id="settings-zone-scope"><option value="production">Production default</option><option value="day">${esc(d.label)} · ${esc(d.unit)}</option></select></label>`:''}<div id="settings-zone-picker">${settingsZonePicker('production')}</div><button id="save-settings-zone" type="button">Save time zone</button></div></div>`;
}
async function saveSettingsZone(){
 const scope=$('settings-zone-scope')?.value||'production',value=$('settings-time-zone').value;
 if(!(scope==='day'&&value==='inherit')&&!Availability.zoneOK(value))throw Error('Choose a valid time zone.');
 const draftDays=project.days.filter(d=>!d.lockedRevisionId);
 const previous=draftDays.map(d=>Availability.dayZone(project,d));
 if(scope==='day'){
  if(!day()||locked())throw Error('Choose an editable shooting day.');
  if(value==='inherit')delete day().overrides.zone;
  else day().overrides.zone=value;
 }else{
  project.defaults.zone=value;
  project.productionZoneSelected=true;
 }
 draftDays.forEach((d,i)=>{if(Availability.dayZone(project,d)!==previous[i])d.weather.approved=false;});
 mark();await flush();render();
 if($('settings-zone-picker'))$('settings-zone-picker').innerHTML=settingsZonePicker(scope);
 toast('Time zone saved.');
}
function settingsDialog(){modal('Settings & help',`<p><b>${boot?.station?'Production Station':'Script Call'} ${esc(boot?.version||'')}</b></p><p>Production Info stays on this computer. Export project includes preserved issued PDFs; Open project imports a separate copy. Production Desk imports are reviewed before applying changes.</p><p>Data: ${esc(boot?.dataDirectory)}</p><p>Font discovery: Reross ${boot?.fontAvailable?'available':'using fallback'}. G-Casper uses bundled Montserrat and Nunito.</p><div class="settings-display">${settingsChoice('Time display','time-display',timeMode(),[['24','24-hour (military)'],['12','12-hour (AM/PM)']],'Applies to this schedule’s editors, shot list and draft PDFs. Issued PDFs retain their original format.')}${settingsChoice('Temperature display','temperature-display',tempMode(),[['C','Celsius (°C)'],['F','Fahrenheit (°F)']],'Applies to this production and new productions on this device. Stored temperatures and issued PDFs stay as saved.')}${settingsZoneRow()}</div>`,[{label:'Check for Updates',run:()=>updateDialog(true)},{label:'Delete Production',danger:true,run:deleteProductionDialog},{label:'Deleted productions',run:showDeletedProductions},{label:'Deleted members & locations',run:()=>showDeletedRecords()},{label:'Deleted scenes',run:()=>showDeletedRecords('scenes')},{label:'Reset Warnings',run:async()=>{writePreference('confirm-day-deletion',true);writePreference(calendarWarningPreference,true);toast('Shooting day deletion and calendar conflict warnings restored.');}},{label:'Toggle light / dark',run:async()=>{const dark=document.documentElement.dataset.theme!=='dark';document.documentElement.dataset.theme=dark?'dark':'light';localStorage.setItem('callsheet-theme',dark?'dark':'light');}}]);$('modal-body').onchange=async event=>{const radio=event.target;if(radio.id==='settings-zone-scope'){$('settings-zone-picker').innerHTML=settingsZonePicker(radio.value);return;}if(!['time-display','temperature-display'].includes(radio.name)||!radio.checked)return;const controls=[...$('modal-body').querySelectorAll('[name="time-display"],[name="temperature-display"]')];controls.forEach(el=>el.disabled=true);try{commitPageLengths();const temperature=radio.name==='temperature-display';project[temperature?'temperatureUnit':'timeDisplayClock']=radio.value;mark();await flush();writePreference(temperature?'default-temperature-unit':'default-time-display',radio.value);render();toast(temperature?'Temperature display saved. Stored Celsius values are unchanged.':'Time display saved. Stored times are unchanged.');}catch(e){$('modal-error').textContent=e.message;}finally{controls.forEach(el=>el.disabled=false);}};
 $('save-settings-zone').onclick=async event=>{
  const button=event.currentTarget;
  button.disabled=true;$('modal-error').textContent='';
  try{commitPageLengths();await saveSettingsZone();}
  catch(e){$('modal-error').textContent=e.message;}
  finally{button.disabled=false;}
 };
}
async function productionChange(run){
 if(productionBusy)return;productionBusy=true;const controls=[...$('modal').querySelectorAll('button')];controls.forEach(b=>b.disabled=true);
 try{const result=await run();clearTimeout(saveTimer);clearTimeout(previewTimer);previewSerial++;productionBusy=false;closeModal();view='daily';section='overview';master='general';await useState(result.state);$('save-state').textContent='Saved on this device';return result;}finally{productionBusy=false;controls.forEach(b=>b.disabled=false);}
}
async function deleteProductionDialog(){
 await flush();const selected={id:project.id,version,title:project.title};
 modal('Delete production?',`<p>Delete <b>${esc(selected.title)}</b> from the active productions list?</p><p>This includes all of its shooting days (including deleted days), cast and crew, scenes, schedules, calls, availability, layouts, import links and issued revisions/PDFs.</p><p>The complete production is retained in <b>Settings & help → Deleted productions</b> in this app profile. Restore it there with its original IDs and PDFs, including after reopening. A local backup is made before deletion.</p><p>Other productions, app settings and external imported/exported files are unchanged. If this is the last active production, a new blank production opens.</p>`,[{label:'Delete Production',primary:true,run:async()=>{if(productionBusy)return;if(project.id!==selected.id||version!==selected.version||project.title!==selected.title)throw Error('Selected production changed. Close this dialog and review the selected production.');const result=await productionChange(async()=>{await flush();if(project.id!==selected.id||version!==selected.version)throw Error('Production changed. Close this dialog and review it before deleting.');return api.request('deleteProduction',{id:selected.id,version:selected.version});});if(result)toast('Production moved to Deleted productions. Restore it in Settings & help.');}}]);
}
async function showDeletedProductions(){
 const entries=await api.request('deletedProductions');
 modal('Deleted productions',`<p>Complete productions and their original issued PDFs stay in this local profile until restored. They are not included when exporting a different production. Restoring keeps the original production, person, scene, day and import IDs.</p>${entries.map(p=>`<article class="deleted-day"><div><strong>${esc(p.title)}</strong><p>${p.dayCount} shooting days · ${p.issuedRevisions} issued revisions<br>Deleted ${esc(new Date(p.deletedAt).toLocaleString())}</p></div><button data-restore-production="${esc(p.id)}">Restore ${esc(p.title)}</button></article>`).join('')||'<p class="empty">No deleted productions.</p>'}`);
 $('modal-body').onclick=async e=>{const button=e.target.closest('[data-restore-production]');if(!button||productionBusy)return;const selected=entries.find(p=>p.id===button.dataset.restoreProduction);if(!selected)return;try{await flush();const result=await productionChange(()=>api.request('restoreProduction',{id:selected.id,version:selected.version}));if(result)toast('Production restored with its original IDs and issued PDFs.');}catch(e){$('modal-error').textContent=e.message;}};
}
$('settings').onclick=()=>transition(async()=>settingsDialog());

async function updateDialog(check=false){
 try{const state=await api.request(check?'updateCheck':'updateStatus');boot.updates=state;const actions=[];
  if(state.enabled&&!['checking','downloading','installing'].includes(state.status))actions.push({label:'Check again',run:()=>updateDialog(true)});
  if(state.status==='available')actions.push({label:'Download update',primary:true,run:async()=>{const result=await api.request('updateDownload');await updateDialog();if(result.status==='error')toast(result.reason);}});
  if(state.status==='downloaded')actions.push({label:'Save, back up & restart',primary:true,run:async()=>{await transitionQueue;await flush();if(boot.station)closeModal();const status=await api.request('updateInstall');if(boot.station&&status.status!=='installing')await updateDialog();}});
  if(state.enabled)actions.push({label:state.automatic?'Turn off automatic checks':'Turn on automatic checks',run:async()=>{await api.request('updatePreferences',{automatic:!state.automatic});await updateDialog();}});
  modal(boot?.station?'Production Station updates':'Script Call updates',`<p>Installed: <b>${esc(boot.version)}</b> · Stable channel</p><p>${esc(state.status)}${state.version?' · '+esc(state.version):''}</p><p>${esc(state.reason||'')}</p>${state.notes?'<p class="pre">'+esc(state.notes)+'</p>':''}<p>Updates verify signed release metadata and download checksums. Installation saves your work and creates a local recovery backup. Automatic checks ${state.automatic?'on':'off'}; downloads and restart require your choice.</p>`,actions);
 }catch(e){error(e);}
}
api.onOpenLayout(()=>transition(async()=>{view='layout';render();}));
api.onCheckUpdates(()=>updateDialog(true));api.onUpdates(state=>{if(boot)boot.updates=state;if(['available','downloaded'].includes(state.status))toast((boot?.station?'Production Station':'Script Call')+' '+state.version+(state.status==='available'?' is available.':' is ready to install.'));});
function saveFailure(e){error(e);modal('Unsaved changes remain','<p>The local save failed. Keep this window open to retry. You can save the current edits as a recovery JSON copy for repair; it does not include earlier issued PDF files.</p>',[{label:'Save recovery copy',primary:true,run:async()=>{const r=await api.request('recovery',{project});if(!r.canceled)toast('Recovery data saved: '+r.path);}}]);}
api.onSave(()=>Promise.resolve().then(()=>{commitPageLengths();return flush();}).catch(error));api.onBeforeClose(async()=>{try{commitPageLengths();}catch(e){error(e);return;}try{await flush();api.closeReady();}catch(e){saveFailure(e);}});
window.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'){e.preventDefault();Promise.resolve().then(()=>{commitPageLengths();return flush();}).catch(error);}});
initAvailabilityUI();
const opening=(async()=>{try{document.documentElement.dataset.theme=localStorage.getItem('callsheet-theme')||'light';boot=await api.request('bootstrap');document.body.classList.toggle('station-call',boot.station===true);savedTemplates=await api.request('layoutPresets');$('app-version').textContent='VERSION '+boot.version;diagnosticNotice(boot.diagnostics);projects=boot.projects;await useState(await api.request('get',{id:projects[0].id}));$('save-state').textContent='Saved on this device';}catch(e){$('save-state').textContent='Could not open local data';error(e);return e;}})();
window.StationCall={
 availabilityShortcut,
 async prepareCollaboration(){
  if(document.querySelector('dialog[open]')||productionBusy) return false;
  await transitionQueue;
  if(document.querySelector('dialog[open]')) return false;
  document.activeElement?.blur();
  document.body.inert=true;
  try {commitPageLengths();await flush();return true;}
  catch(error){document.body.inert=false;throw error;}
 },
 async refreshCollaboration(state){if(project?.id===state.project.id)await useState(state);},
 resumeCollaboration(){document.body.inert=false;},

 async flushAndLeave(){
  if (document.querySelector('dialog[open]') || productionBusy) return false;
  await transitionQueue;
  if (document.querySelector('dialog[open]')) return false;
  document.activeElement?.blur();
  document.body.inert=true;
  try {
   commitPageLengths();
   await flush();
   clearTimeout(previewTimer);
   previewSerial++;
   return true;
  } catch (error) {
   document.body.inert=false;
   throw error;
  }
 },
 resume(){document.body.inert=false;refreshPreview();},
 async open(route){
  const failure=await opening;
  if (failure) throw failure;
  if (boot.station) document.documentElement.dataset.theme=route.theme==='dark'?'dark':'light';
  const entries=await api.request('list');
  if (route.view==='daily' && route.dayId) { dayId=route.dayId;section='overview'; }
  if (route.view!=='settings') {view=route.view;forecastReady=route.view==='daily';}
  const state=await api.request('get',{id:entries[0].id});
  document.body.inert=false;
  await useState(state);
  if (route.dayId && route.view==='daily') selectDay(route.dayId);
  if (route.view==='settings') settingsDialog();
 }
};
