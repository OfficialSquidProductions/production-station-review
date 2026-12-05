'use strict';
let avHistory={},avView={},avEditorSession=null,avSaving=false;
function resetAvailabilityUI(){avHistory={};avView={};if(document.getElementById('availability-editor')?.open)document.getElementById('availability-editor').close();}
function availabilityBadge(result){if(!result)return '';const icon=result.status==='conflict'?'⚠':result.status==='available'?'✓':'?';return result.status==='available'?`<p class="availability-advice ${result.restrictedDates?.length?'restricted':result.onCallDates?.length?'on-call':'available'}" role="status" aria-label="${esc(result.message)}">${result.restrictedDates?.length?'✓ Personal call within restricted hours':result.onCallDates?.length?'O/C — On Call · available, not on set ('+esc(result.onCallDates.join(', '))+')':'✓ Personal call within full-day availability'}</p>`:`<details class="availability-advice ${result.status}" ${result.status==='conflict'?'open':''}><summary>${icon} ${result.status==='conflict'?'Outside availability':'Availability unknown'}</summary><p>${esc(result.message)}</p></details>`;}
function refreshAvailabilityWarnings(){
 if(!project||!day())return;const results=Availability.assessDay(project,day()),byId=new Map(results.map(r=>[r.personId,r]));
 document.querySelectorAll('[data-availability-person]').forEach(row=>{const result=byId.get(row.dataset.availabilityPerson);row.classList.toggle('availability-conflict',result?.status==='conflict');const target=row.querySelector('.call-availability');if(target)target.innerHTML=availabilityBadge(result);});
 const box=$('availability-alerts');if(!box)return;const conflicts=results.filter(r=>r.status==='conflict'),unknown=results.filter(r=>r.status==='unknown');
 box.innerHTML=[{items:conflicts,kind:'conflict',icon:'⚠',label:'conflict'},{items:unknown,kind:'unknown',icon:'?',label:'unknown'}].filter(group=>group.items.length).map(group=>`<details class="availability-advice ${group.kind}" ${group.kind==='conflict'?'open':''}><summary>${group.icon} Availability: ${group.items.length} ${group.label}${group.label==='conflict'&&group.items.length!==1?'s':''}</summary><p>Advisory only. Personal Call/start is compared in the production timezone (${esc(project.defaults.zone||'not set')}). Current records do not change preserved issued PDFs.</p><ul>${group.items.map(r=>'<li>'+esc(r.message)+'</li>').join('')}</ul></details>`).join('');
}
const availabilityDate=date=>Calendar.formatDate(date,'mdy');
const availabilityLimit=(date)=>date<'1900-01-01'?'1900-01-01':date>'2100-12-31'?'2100-12-31':date;
const availabilityHistory=type=>avHistory[type]??={undo:[],redo:[]};
const availabilityChart=()=>$('modal').open&&$('availability-table-wrap');
const availabilityClosingBlocked=()=>avSaving&&!!availabilityChart();
function availabilityView(type) {
 if(!avView[type]) {
  const pref=readPreference('availability-view:'+project.id+':'+type,{});
  const previous=pref.date||pref.start;
  avView[type]={date:Availability.dateOK(previous)?previous:Availability.span(project).start,search:'',rowPage:0};
 }
 return avView[type];
}
function availabilityColumn(date,index,days,span) {
 const classes=[date<span.start||date>span.end?'outside-span':'',days.length?'scheduled-date':''];
 return `<th scope="col" class="${classes.join(' ')}" data-availability-date="${date}"><time datetime="${date}">${availabilityDate(date)}</time><small>${Calendar.weekdays[index]} · ${days.length?esc(days.map(d=>d.label).join(', ')):'No shoot'}</small></th>`;
}
function availabilityRow(type,person,row,dates,conflicts) {
 const name=person.name||person.character||'Unnamed '+type;
 return `<tr><th scope="row"><strong>${esc(name)}</strong><small>${esc(person.name?(person.character||person.role||person.department):(person.role||person.department))}</small></th>${dates.map((date,col)=>{
  const entry=Availability.record(project,person.id,date),conflict=conflicts.has(person.id+'|'+date);
  const label=Availability.summary(entry,timeMode()),supported=Availability.dateOK(date);
  return `<td><button data-av-person="${esc(person.id)}" data-av-date="${date}" data-av-row="${row}" data-av-col="${col}" class="availability-cell ${entry.state} ${conflict?'has-conflict':''}" ${supported?'':'disabled'} aria-label="${esc(name+', '+availabilityDate(date)+': '+(supported?label:'Outside supported dates')+(conflict?'. Call conflict':''))}">${supported?(entry.state==='unknown'?'? Unknown':entry.state==='unavailable'?'× '+esc(label):esc(label)):'—'}${conflict?'<small>⚠ Call conflict</small>':''}</button></td>`;
 }).join('')}</tr>`;
}
function availabilityPeople(type,state) {
 return project.people.filter(person=>person.type===type&&!RecordRecovery.deleted(project,'people',person.id)
  &&[person.name,person.character,person.role].join(' ').toLowerCase().includes(state.search.toLowerCase()));
}
function availabilityPeopleCount(state,count) {
 return `People ${count?state.rowPage*50+1:0}–${Math.min(count,state.rowPage*50+50)} of ${count}`;
}
function availabilityRows(type,people,dates,conflicts) {
 return people.map((person,row)=>availabilityRow(type,person,row,dates,conflicts)).join('')||
  `<tr><td colspan="8">No ${type} matches. Add a person in Production Info or clear the search.</td></tr>`;
}
function availabilityTools(type,state,week,history,count) {
 return `<div class="availability-week-controls">
  <button data-av-step="-7" ${week.key<=Calendar.weekRange('1900-01-01').key?'disabled':''}>Last Week</button>
  <output aria-label="Week shown" id="availability-week">${availabilityDate(week.key)} – ${availabilityDate(week.end)}</output>
  <button data-av-step="7" ${week.key>=Calendar.weekRange('2100-12-31').key?'disabled':''}>Next Week</button>
 </div><div class="availability-date-controls">
  ${Calendar.dateField({id:'availability-jump',label:'Go to date',value:state.date,format:'mdy'})}
  <div class="availability-jump-actions"><button data-av-jump>Go</button><button data-av-span="start">First production date</button><button data-av-span="end">Last production date</button></div>
 </div><div class="availability-toolbar">
  <label>Find ${type}<input id="availability-search" type="search" value="${esc(state.search)}" placeholder="Name, character or role"></label>
  <button data-av-history="undo" ${history.undo.length?'':'disabled'}>Undo availability</button><button data-av-history="redo" ${history.redo.length?'':'disabled'}>Redo availability</button>
  <span id="availability-people">${availabilityPeopleCount(state,count)}</span>
  <button data-av-row-page="-1" ${state.rowPage?'':'disabled'} aria-label="Previous people">↑</button>
  <button data-av-row-page="1" ${state.rowPage*50+50<count?'':'disabled'} aria-label="Next people">↓</button>
 </div>`;
}
function showAvailability(type) {
 const state=availabilityView(type),span=Availability.span(project),week=Calendar.weekRange(state.date);
 const history=availabilityHistory(type),dates=Calendar.weekdays.map((_,index)=>Availability.addDate(week.key,index));
 const title=type==='cast'?'Cast availability':'Crew availability';
 const matches=availabilityPeople(type,state);
 state.rowPage=Math.max(0,Math.min(state.rowPage,Math.ceil(matches.length/50)-1));
 const people=matches.slice(state.rowPage*50,state.rowPage*50+50),conflicts=new Set();
 for(const d of project.days.filter(d=>Availability.dateOK(d.date)&&d.date>=Availability.addDate(week.key,-7)&&d.date<=Availability.addDate(week.end,2))){
  for(const assessment of Availability.assessDay(project,d))for(const conflict of assessment.conflicts){
   if(dates.includes(conflict.date))conflicts.add(assessment.personId+'|'+conflict.date);
  }
 }
 const previous=$('availability-table-wrap');
 const scroll=previous&&{left:previous.scrollLeft,top:previous.scrollTop};
 modal(title,`<div class="availability-grid">
  <p><b>Production span: ${availabilityDate(span.start)} – ${availabilityDate(span.end)}</b> · ${esc(project.defaults.zone||'Production timezone not set')}</p>
  ${availabilityTools(type,state,week,history,matches.length)}
  <p class="tiny">Select a cell to edit. Arrow keys move between cells. Overnight windows use “Ends next day”.</p>
  <div id="availability-table-wrap" tabindex="0" data-availability-type="${type}" aria-label="Scrollable ${type} availability table"><table class="availability-table">
   <caption class="availability-visually-hidden">${title} · ${availabilityDate(week.key)} – ${availabilityDate(week.end)}</caption>
   <thead><tr><th scope="col">Person</th>${dates.map((date,index)=>availabilityColumn(date,index,project.days.filter(d=>d.date===date),span)).join('')}</tr></thead>
   <tbody>${availabilityRows(type,people,dates,conflicts)}</tbody>
  </table></div><div id="availability-status" class="availability-visually-hidden" role="status"></div></div>`,[]);
 writePreference('availability-view:'+project.id+':'+type,{date:state.date});
 if(scroll){$('availability-table-wrap').scrollLeft=scroll.left;$('availability-table-wrap').scrollTop=scroll.top;}
 const body=$('modal-body'),input=$('availability-jump');
 const jump=date=>{
  if(avSaving)return;
  if(!Availability.dateOK(date)){
   $('modal-error').textContent='Enter a valid date in MM/DD/YYYY format.';
   input.setAttribute('aria-invalid','true');
   input.focus();
   return;
  }
  state.date=date;
  showAvailability(type);
  $('availability-jump').focus();
 };
 body.onclick=event=>{
  const button=event.target.closest('button');
  if(!button||avSaving)return;
  if(button.hasAttribute('data-av-jump'))return jump(Calendar.parseDate(input.value,'mdy'));
  if(button.dataset.avPerson)return editAvailability(button.dataset.avPerson,button.dataset.avDate);
  if(button.dataset.avStep){
   const step=button.dataset.avStep;
   state.date=availabilityLimit(Availability.addDate(week.key,Number(step)));
   showAvailability(type);
   (body.querySelector(`[data-av-step="${step}"]:enabled`)||$('availability-jump')).focus();
   return;
  }
  if(button.dataset.avSpan)return jump(span[button.dataset.avSpan]);
  if(button.dataset.avRowPage){state.rowPage+=Number(button.dataset.avRowPage);return showAvailability(type);}
  if(button.dataset.avHistory)return replayAvailability(type,button.dataset.avHistory);
 };
 input.addEventListener('datepicked',event=>jump(event.detail));
 input.addEventListener('input',()=>{input.removeAttribute('aria-invalid');$('modal-error').textContent='';});
 input.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.isComposing){event.preventDefault();jump(Calendar.parseDate(input.value,'mdy'));}
 });
 $('availability-search').oninput=event=>{
  state.search=event.target.value;
  state.rowPage=0;
  const matches=availabilityPeople(type,state);
  body.querySelector('tbody').innerHTML=availabilityRows(type,matches.slice(0,50),dates,conflicts);
  $('availability-people').textContent=availabilityPeopleCount(state,matches.length);
  body.querySelector('[data-av-row-page="-1"]').disabled=true;
  body.querySelector('[data-av-row-page="1"]').disabled=matches.length<=50;
 };
 body.onkeydown=event=>{
  const cell=event.target.closest('[data-av-person]');
  const delta={ArrowLeft:[0,-1],ArrowRight:[0,1],ArrowUp:[-1,0],ArrowDown:[1,0]}[event.key];
  if(!cell||!delta)return;
  const target=body.querySelector(`[data-av-row="${Number(cell.dataset.avRow)+delta[0]}"][data-av-col="${Number(cell.dataset.avCol)+delta[1]}"]:enabled`);
  if(target){event.preventDefault();target.focus();}
 };
}
async function saveAvailability(command) {
 const previous=project.availability?clone(project.availability):undefined;
 const before=Availability.set(project,command.personId,command.date,command.value);
 mark();
 try{await flush();}
 catch(error){if(previous)project.availability=previous;else delete project.availability;mark();throw error;}
 return {personId:command.personId,date:command.date,value:before};
}
async function replayAvailability(type,action) {
 const chart=availabilityChart();
 if(!chart||avSaving)return;
 const {undo,redo}=availabilityHistory(type);
 const [from,to]=action==='undo'?[undo,redo]:[redo,undo],command=from.at(-1);
 if(!command)return;
 const active=document.activeElement;
 const cell=active?.dataset.avPerson&&{person:active.dataset.avPerson,date:active.dataset.avDate};
 const historyFocus=active?.dataset.avHistory;
 avSaving=true;
 const controls=[...$('modal').querySelectorAll('[data-av-history]:enabled')];
 controls.forEach(control=>{control.disabled=true;});
 try{
  const inverse=await saveAvailability(command);
  from.pop();
  to.push(inverse);
  if(availabilityChart()!==chart)return;
  showAvailability(type);
  if(cell)$('modal-body').querySelector(`[data-av-person="${CSS.escape(cell.person)}"][data-av-date="${cell.date}"]`)?.focus({preventScroll:true});
  else if(historyFocus){
   const next=$('modal-body').querySelector(`[data-av-history="${historyFocus}"]:enabled`)||$('modal-body').querySelector('[data-av-history]:enabled');
   next?.focus({preventScroll:true});
  }
  $('availability-status').textContent=`Availability ${action==='undo'?'undone':'redone'} for ${availabilityDate(command.date)}.`;
 }catch(error){
  if(availabilityChart()===chart)$('modal-error').textContent=error.message;
 }finally{
  avSaving=false;
  controls.forEach(control=>{control.disabled=false;});
 }
}
function availabilityShortcut(action) {
 const chart=availabilityChart();
 if(!chart||$('availability-editor').open||document.activeElement?.closest('input,textarea,select,[contenteditable="true"]'))return false;
 if(action!=='undo'&&action!=='redo')return false;
 void replayAvailability(chart.dataset.availabilityType,action);
 return true;
}
function availabilityWindowRow(w={start:'09:00',end:'17:00',nextDay:false}){return `<div class="availability-window"><label>From (${timeMode()==='12'?'AM/PM':'24-hour'})<input type="text" data-av-start value="${esc(showTime(w.start))}" required></label><label>Until (${timeMode()==='12'?'AM/PM':'24-hour'})<input type="text" data-av-end value="${esc(showTime(w.end))}" required></label><label class="check"><input type="checkbox" data-av-next ${w.nextDay?'checked':''}> Ends next day</label><button data-av-remove-window aria-label="Remove time window">×</button></div>`;}
function editAvailability(personId,date){const person=project.people.find(p=>p.id===personId);if(!person||!Availability.dateOK(date)||RecordRecovery.deleted(project,'people',personId))return;avEditorSession={personId,date,type:person.type};const value=Availability.record(project,personId,date),editor=$('availability-editor');$('availability-editor-title').textContent=(person.name||person.character||'Unnamed '+person.type)+' · '+availabilityDate(date);$('availability-editor-body').innerHTML=`<p>Timezone: ${esc(project.defaults.zone||'Set production default timezone')}. Existing calls stay unchanged. O/C means available all day on this date, but not on set; it does not mark attendance or add/remove a call.</p><label class="field">Availability<select id="availability-state">${['unknown','all-day',...(person.type==='crew'||value.state==='on-call'?['on-call']:[]),'unavailable','windows'].map(state=>`<option value="${state}" ${value.state===state?'selected':''}>${{unknown:'Unknown / not entered','all-day':'Available all day','on-call':'O/C — On Call (available, not on set)',unavailable:'Unavailable',windows:'Specific time windows'}[state]}</option>`).join('')}</select></label><div id="availability-windows" ${value.state==='windows'?'':'hidden'}>${(value.windows.length?value.windows:[{start:'09:00',end:'17:00',nextDay:false}]).map(availabilityWindowRow).join('')}</div><button id="availability-add-window" ${value.state==='windows'?'':'hidden'}>+ Add time window</button><p class="tiny">A window such as ${esc(showTime('22:00'))}–${esc(showTime('02:00'))} with “Ends next day” includes the following morning. An explicitly unavailable following date overrides carry-in availability. Blank/unknown dates remain unknown.</p>`;$('availability-editor-error').textContent='';$('availability-state').onchange=()=>{const custom=$('availability-state').value==='windows';$('availability-windows').hidden=!custom;$('availability-add-window').hidden=!custom;};$('availability-add-window').onclick=()=>{if($('availability-windows').children.length<12)$('availability-windows').insertAdjacentHTML('beforeend',availabilityWindowRow());else $('availability-editor-error').textContent='Up to 12 time windows per date.';};editor.showModal();}
function initAvailabilityUI(){
 window.StationDialog.bindBackdrop($('modal'),{
  enabled:()=>!!availabilityChart()&&!avSaving&&!$('availability-editor').open,
  dismiss:()=>closeModal()
 });
 $('modal').addEventListener('cancel',event=>{if(availabilityClosingBlocked())event.preventDefault();});
 window.addEventListener('keydown',event=>{
  if((event.metaKey||event.ctrlKey)&&!event.altKey&&event.key.toLowerCase()==='z'&&
     availabilityShortcut(event.shiftKey?'redo':'undo'))event.preventDefault();
 });
 const editor=document.createElement('dialog');editor.id='availability-editor';editor.setAttribute('aria-labelledby','availability-editor-title');editor.innerHTML='<div class="modal-header"><h2 id="availability-editor-title"></h2><button data-av-editor-cancel aria-label="Close availability editor">×</button></div><div id="availability-editor-body" class="modal-body"></div><p id="availability-editor-error" class="modal-error" role="alert"></p><div class="modal-actions"><button data-av-editor-cancel>Cancel</button><button id="availability-cell-save" class="primary">Save availability</button></div>';document.body.append(editor);
 editor.addEventListener('cancel',event=>{if(avSaving)event.preventDefault();});editor.addEventListener('click',async event=>{const b=event.target.closest('button');if(!b)return;if(b.hasAttribute('data-av-editor-cancel')){if(!avSaving)editor.close();return;}if(b.hasAttribute('data-av-remove-window')){b.closest('.availability-window').remove();return;}if(b.id!=='availability-cell-save'||avSaving)return;
  avSaving=true;editor.querySelectorAll('button,input,select').forEach(el=>el.disabled=true);try{const state=$('availability-state').value,value={state,windows:state==='windows'?[...$('availability-windows').children].map(row=>({start:TimeDisplay.parse(row.querySelector('[data-av-start]').value,timeMode()),end:TimeDisplay.parse(row.querySelector('[data-av-end]').value,timeMode()),nextDay:row.querySelector('[data-av-next]').checked})):[]};Availability.validateRecord(value);const session=avEditorSession;const history=availabilityHistory(session.type);
  const old=Availability.record(project,session.personId,session.date);
  if(JSON.stringify(old)!==JSON.stringify(value)){
   history.undo.push(await saveAvailability({...session,value}));
   history.redo.length=0;
  }editor.close();showAvailability(session.type);$('modal-body').querySelector(`[data-av-person="${session.personId}"][data-av-date="${session.date}"]`)?.focus();}catch(e){$('availability-editor-error').textContent=e.message;}finally{avSaving=false;editor.querySelectorAll('button,input,select').forEach(el=>el.disabled=false);}
 });
}
