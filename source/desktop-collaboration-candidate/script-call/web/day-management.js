'use strict';
// Shared by the editor and Node tests. Dates affect presentation, never source IDs
// or the source schedule's array order. Equal dates retain that original order.
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory(require('../../desk/web/station-calendar.js'));else root.ShootingDays=factory(root.StationCalendar);})(globalThis,Calendar=>{
 const copy=x=>structuredClone(x);
 const {validDate,weekRange,monthGrid,shiftMonth}=Calendar;
 const ordered=days=>days.map((day,index)=>({day,index})).sort((a,b)=>(validDate(a.day.date)?a.day.date:'9999').localeCompare(validDate(b.day.date)?b.day.date:'9999')||a.index-b.index).map(x=>x.day);
 // Appending follows production sequence, not sidebar calendar sorting or selection.
 function nextDayDate(days,today=new Date().toISOString().slice(0,10)){
  const previous=days.at(-1)?.date;if(!validDate(previous))return today;
  const date=new Date(previous+'T12:00Z');date.setUTCDate(date.getUTCDate()+1);const next=date.toISOString().slice(0,10);
  return validDate(next)?next:today;
 }
 function weeks(days){
  const groups=[];
  for(const day of ordered(days)){
   const {key,end}=validDate(day.date)?weekRange(day.date):{key:'undated',end:''};
   let group=groups.at(-1);
   if(group?.key!==key){group={key,end,days:[]};groups.push(group);}
   group.days.push(day);
  }
  return groups;
 }
 function months(days){return [...new Set(ordered(days).filter(d=>validDate(d.date)).map(d=>d.date.slice(0,7)))];}
 function moveScene(p,{id,targetId,rowId,beforeId}){
  const source=p.days.find(d=>d.id===id),target=p.days.find(d=>d.id===targetId);
  if(!source||!target||source===target)throw Error('Choose a different shooting day.');
  if(source.lockedRevisionId||target.lockedRevisionId)throw Error('Start a new draft of the issued day before moving scenes.');
  const index=source.schedule.findIndex(row=>row.id===rowId&&row.type==='scene'),row=source.schedule[index];
  if(!row||!p.scenes.some(scene=>scene.id===row.sceneId)||p.recordTrash?.scenes?.some(entry=>entry.id===row.sceneId))throw Error('This scheduled scene is no longer available.');
  if(target.schedule.some(other=>other.id===rowId||other.type==='scene'&&other.sceneId===row.sceneId))throw Error('The destination already has this scene or schedule row.');
  const destination=beforeId?target.schedule.findIndex(other=>other.id===beforeId):target.schedule.length;
  if(destination<0)throw Error('The insertion point changed. Choose the destination again.');
  const inverse={kind:'scene',id:targetId,targetId:id,rowId,beforeId:source.schedule[index+1]?.id};
  source.schedule.splice(index,1);
  target.schedule.splice(destination,0,row);
  return inverse;
 }
 function apply(p,command){
  if(command.kind==='scene')return moveScene(p,command);
  const {kind,id}=command;const index=p.days.findIndex(d=>d.id===id);
  if(kind==='date'){
   if(index<0)throw Error('Shooting day not found.');if(!validDate(command.date)&&!(command.weather&&typeof command.date==='string'))throw Error('Choose a valid date between 1900 and 2100.');
   const d=p.days[index],inverse={kind,id,date:d.date,weather:copy(d.weather)};d.date=command.date;
   d.weather=command.weather?copy(command.weather):{...d.weather,approved:false};return inverse;
  }
  if(kind==='delete'){
   p.deletedDays||=[];
   if(index<0)throw Error('Shooting day not found.');const [d]=p.days.splice(index,1);p.deletedDays.push(d);return {kind:'restore',id,index};
  }
  if(kind==='restore'){
   if(index>=0)throw Error('A shooting day with this identity already exists.');const at=(p.deletedDays||[]).findIndex(d=>d.id===id);if(at<0)throw Error('Deleted shooting day not found.');
   const [d]=p.deletedDays.splice(at,1);p.days.splice(Math.max(0,Math.min(command.index??p.days.length,p.days.length)),0,d);return {kind:'delete',id};
  }
  throw Error('Unknown shooting day change.');
 }
 return {validDate,nextDayDate,ordered,weeks,monthGrid,shiftMonth,months,apply};
});
