import {moveShootingDay, placeStrip, sceneDayPlacement, shootingDates} from './station-schedule.mjs';

export const shotFields = Object.freeze({
  lens: ['Lens',100], camera: ['Camera',100], size: ['Shot size',100],
  movement: ['Camera movement',500], equipment: ['Equipment',500], description: ['Shot description',2000]
});
export const dailyFields = Object.freeze({generalCall:'General crew call',wrap:'Estimated wrap'});
const maxTargets = 500;
const limit = (value, size) => String(value ?? '').slice(0,size);
const field = (workspace,itemId,key,label) => ({workspace,itemId,field:key,label});

export function targetId(target) {
  return [target.workspace,target.itemId,target.field].join(':');
}

export function scheduleSource(project,scenarioId) {
  const scenario = project.stripboards.find(item=>item.id===scenarioId);
  const board = scenario?.boards[0];
  if (!Array.isArray(board?._stationDayIds)) throw Error('Save the active shooting schedule first.');
  const calendar = project.calendars.find(item=>item.id===scenario.calendar);
  return {scenario,board,calendar,dates:shootingDates(calendar,board),groups:board.breakdownIds.filter(Array.isArray)};
}

export function planningTargets(project,scenarioId,pageCount) {
  const rows = [];
  const lining = project._linedScript;
  if (lining?.activePdf) {
    for (let page=0; page<Math.min(pageCount,200); page++) {
      rows.push(field('lined',lining.activePdf,String(page),`Lined script · Page ${page+1} · Coverage`));
    }
  }
  for (const shot of project._shots || []) {
    for (const [key,[label]] of Object.entries(shotFields)) {
      rows.push(field('shots',shot.id,key,`Shot ${limit(shot.number,24)} · ${label}`));
      if (rows.length>=maxTargets) break;
    }
    if (rows.length>=maxTargets) break;
  }
  const {board,groups} = scheduleSource(project,scenarioId);
  board._stationDayIds.slice(0,100).forEach((key,index)=>rows.push(field('schedule',key,'date',`Day ${index+1} · Shooting date`)));
  const scheduled = new Set(groups.flat());
  for (const scene of project.breakdowns.filter(item=>item.type==='scene'&&scheduled.has(item.id)).slice(0,100)) {
    rows.push(field('schedule',scene.id,'day',`Scene ${limit(scene.scene,24)} · Shooting day`));
  }
  return rows;
}

function linedPage(project,target) {
  const lining = project._linedScript;
  const document = lining?.activePdf===target.itemId && lining.documents.find(doc=>doc.sha256===target.itemId);
  if (!document) throw Error('This script revision is no longer active. Re-anchor the suggestion to the current script.');
  const page = Number(target.field);
  if (!Number.isInteger(page)||page<0||page>=200) throw Error('This script page is unavailable.');
  return {document,page};
}

export function lineGeometry(mark) {
  return {id:mark.id,x1:mark.start[0],y1:mark.start[1],x2:mark.end[0],y2:mark.end[1]};
}

export function overlappingLines(lines,line) {
  if (!line || typeof line.x1!=='number') return [];
  const top=value=>Math.min(value.y1,value.y2), bottom=value=>Math.max(value.y1,value.y2);
  return lines.filter(value=>Math.abs(value.x1-line.x1)<=.025 && Math.min(bottom(value),bottom(line))-Math.max(top(value),top(line))>.001);
}

function linedValue(project,target) {
  const {document,page} = linedPage(project,target);
  const marks = document.marks.filter(mark=>mark.type==='coverage'&&mark.page===page&&mark.space!=='document');
  if (marks.length>100) throw Error('This page has too many coverage lines for the collaboration pilot.');
  return {lines:marks.map(lineGeometry), baseline:marks};
}

function shotRecord(project,target) {
  const shot = project._shots?.find(item=>item.id===target.itemId);
  if (!shot||!Object.hasOwn(shotFields,target.field)) throw Error('This shot field is unavailable.');
  return shot;
}

export function planningField(project,scenarioId,target) {
  if (target.workspace==='lined') {
    const {lines,baseline}=linedValue(project,target);
    return {value:{lines},baseline};
  }
  if (target.workspace==='shots') {
    const shot=shotRecord(project,target), value=shot[target.field]??'';
    return {value,baseline:[shot.created,shot.sceneId,shot.number,value]};
  }
  const {board,dates,groups} = scheduleSource(project,scenarioId);
  if (target.field==='date') {
    const index=board._stationDayIds.indexOf(target.itemId);
    if(index<0) throw Error('This shooting day is unavailable.');
    return {value:dates[index]||'',baseline:[board._stationDayIds,dates,groups[index]]};
  }
  const indexes=groups.map((group,index)=>group.includes(target.itemId)?index:-1).filter(index=>index!==-1);
  if(indexes.length!==1 || groups[indexes[0]].filter(id=>id===target.itemId).length!==1)
    throw Error('This scene needs one scheduled strip before it can be shared.');
  const index=indexes[0], value=board._stationDayIds[index];
  const options=board._stationDayIds.flatMap((id,i)=>dates[i]?[{id,label:`Day ${i+1} · ${dates[i]}`}]:[]);
  return {value,options,baseline:[value,groups[index],board._stationDayIds,dates]};
}

export function validateValue(target,value) {
  if(target.workspace==='lined') {
    const coordinates=['x1','y1','x2','y2'];
    if(Array.isArray(value?.start)&&Array.isArray(value?.end)) {
      value={x1:value.start[0],y1:value.start[1],x2:value.end[0],y2:value.end[1]};
    }
    if(!value || !coordinates.every(key=>typeof value[key]==='number'&&value[key]>=0&&value[key]<=1) ||
      value.x1!==value.x2 || Math.abs(value.y1-value.y2)<.005) throw Error('Choose a vertical line within the script page.');
    return Object.fromEntries(coordinates.map(key=>[key,value[key]]));
  }
  const max=target.workspace==='shots'?shotFields[target.field]?.[1]:target.workspace==='schedule'&&target.field==='day'?100:10;
  if(typeof value!=='string'||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)) throw Error('Enter a valid field value.');
  if(target.workspace==='daily'&&!(target.field==='wrap'&&value==='')&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw Error('Enter a time in HH:MM format.');
  return value;
}

export function applyPlanningField(project,scenarioId,target,value,{resolution,restore,markId}={}) {
  if(target.workspace==='lined') {
    const {document,page}=linedPage(project,target);
    if(restore){
      document.marks=document.marks.filter(mark=>mark.id!==restore.id);
      if(restore.mark) document.marks.splice(restore.index,0,restore.mark);
      return;
    }
    const line=validateValue(target,value);
    const conflicts=overlappingLines(linedValue(project,target).lines,line);
    const replacement=resolution?.choice==='replace'&&conflicts.find(mark=>mark.id===resolution.id);
    const index=replacement?document.marks.findIndex(mark=>mark.id===replacement.id):-1;
    const previous=index>=0?document.marks[index]:null;
    const mark={...(previous||{id:markId,type:'coverage',page,color:'#a11334',width:2,style:'solid',draft:{}}),start:[line.x1,line.y1],end:[line.x2,line.y2]};
    if(index>=0) document.marks[index]=mark;
    else document.marks.push(mark);
    return {id:mark.id,index,mark:previous};
  }
  if(target.workspace==='shots') {
    shotRecord(project,target)[target.field]=validateValue(target,value);
    return;
  }
  const {board,calendar,dates}=scheduleSource(project,scenarioId);
  if(target.field==='date') {
    if(restore?.board) Object.assign(board,restore.board);
    else {
      const undo={board:structuredClone(board)};
      if(!moveShootingDay(board,calendar,target.itemId,validateValue(target,value))) throw Error('Choose a different shooting date.');
      return undo;
    }
    return;
  }
  const placement=sceneDayPlacement(project,scenarioId,target.itemId,validateValue(target,value));
  if(!dates[board._stationDayIds.indexOf(value)]) throw Error('Choose a shooting day with a date.');
  const position=restore?.position;
  const origin=placement.from, group=board.breakdownIds.filter(Array.isArray)[board._stationDayIds.indexOf(origin)];
  const undo={position:group?.indexOf(target.itemId)};
  placeStrip(placement.scenario,target.itemId,placement.target,position);
  return undo;
}
