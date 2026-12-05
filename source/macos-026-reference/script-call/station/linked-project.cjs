'use strict';

const D = require('../core/domain.cjs');
const Desk = require('../core/productiondesk.cjs');
const Records = require('../web/record-recovery.js');
const {isDeepStrictEqual: equal} = require('node:util');
const {isDepartment}=require('../web/department-instructions.js');

const catalog = {
  people: ['id','sourceId','type','character','castNumber'],
  locations: ['id','sourceId','name'],
  scenes: null
};
const scheduleFields = ['id','sourceId','type','sceneId','duration'];
const dayFields = ['id','sourceId','label','date','unit','sourceScenarioId','sourceDayIndex','stationSignature','stationLocation','stationConflicts'];
const values = (record, fields) => fields ? fields.map(key=>record[key]) : record;
const index = list => new Map(list.map(record=>[record.id, record]));
const isSource = record => record.sourceId === record.id;
const byID = (a,b) => a.id.localeCompare(b.id);

const linkedId=(projectId,scenarioId)=>'station-'+D.hash([projectId,scenarioId]).slice(0,32);

function projectSource(source, scenarioId, schedule) {
  const scenario = source.stripboards.find(item=>item.id===scenarioId);
  const board = scenario?.boards[0];
  if (!board || !Array.isArray(board._stationDayIds)) throw Error('The active schedule has no saved day identities.');
  const calendar = source.calendars.find(item=>item.id===scenario.calendar);
  const dates = schedule.shootingDates(calendar, board);
  const groups = board.breakdownIds.filter(Array.isArray);
  if (board._stationDayIds.length !== groups.length) throw Error('The schedule changed. Save it again before opening Daily Sheet.');
  const days = board._stationDayIds.map((id,i)=>({id,date:dates[i]}));
  // Use the existing Production Desk importer for the shared conceptual model.
  const {project} = Desk.map({source},scenarioId,days);
  project.id = linkedId(source.id,scenario.id);
  project.stationLink = {projectId:source.id,scenarioId:scenario.id,scenario:scenario.name};
  project.recordTrash={schema:1,people:[],locations:[],scenes:[]};
  project.deletedDays=[];
  const breakdowns = index(source.breakdowns);
  const cast = index(project.people);
  const scenes = index(project.scenes);
  const locations = index(project.locations);
  for (const [i, day] of project.days.entries()) {
    const used = new Set(groups[i].flatMap(id=>breakdowns.get(id)?.elements || []));
    const weekday = day.date ? new Date(day.date+'T12:00Z').getUTCDay() : -1;
    day.stationConflicts = source.elements.filter(element=>day.date && used.has(element.id) && (
      element.daysOff?.includes(weekday) || element.events?.some(event=>event.type==='dayOff' && event.date.slice(0,10)===day.date)
    )).map(element=>element.name).sort();
    day.stationLocation = day.overrides.primaryLocationId;
    day.stationCast=day.calls.map(call=>call.personId);
    day.stationDetachedCalls=[];
    const scheduled = day.schedule.filter(row=>row.type==='scene').map(row=>scenes.get(row.sceneId));
    day.stationSignature = D.hash({
      title:project.title,company:project.company,scriptColor:project.sheetDefaults.scriptColor,scheduleColor:project.sheetDefaults.scheduleColor,
      label:day.label,date:day.date,unit:day.unit,location:day.stationLocation,
      conflicts:day.stationConflicts, schedule:day.schedule,
      scenes:scheduled.map(scene=>[scene.id,scene.number,scene.slug,scene.synopsis,scene.eighths,scene.locationId,scene.castIds]),
      locations:[...new Set(scheduled.map(scene=>scene.locationId))].filter(Boolean).map(id=>locations.get(id).name),
      cast:day.calls.map(call=>cast.get(call.personId)).sort(byID).map(person=>values(person,catalog.people))
    });
  }
  const signatures = project.days.map(day=>day.stationSignature);
  for (const [i, day] of project.days.entries()) {
    day.stationSignature = D.hash([signatures[i], project.days.length,
      ...project.days.slice(i+1,i+3).map(next=>[next.id,next.date,next.label,next.schedule])]);
  }
  return project;
}

function combineCatalog(project, incoming, kind, now) {
  const existing = index(project[kind]), indices = index(incoming[kind]);
  const fields = catalog[kind];
  project.recordTrash ||= {schema:1,people:[],locations:[]};
  const previous = index(Records.entries(project,kind));
  const retired = project[kind].filter(record=>!indices.has(record.id));
  for (const record of retired) {
    if (isSource(record) && !previous.has(record.id)) previous.set(record.id,{id:record.id,deletedAt:now});
  }
  const active = incoming[kind].map(record=>{
    previous.delete(record.id);
    const local = existing.get(record.id);
    if (!local || !fields) return record;
    return {...local,...Object.fromEntries(fields.map(field=>[field,record[field]]))};
  });
  project[kind] = [...active,...retired];
  project.recordTrash[kind] = [...previous.values()];
}

function scheduleStatus(current,incoming) {
  const existing=new Map((current?.days||[]).map(day=>[day.sourceId,day]));
  return incoming.days.filter(day=>day.sourceId).map(day=>{
    const old=existing.get(day.sourceId);
    return {id:day.sourceId,status:old?.lockedRevisionId&&old.stationSignature===day.stationSignature?'Issued':'Draft'};
  });
}

function uniqueSceneRows(days) {
  const rows=new Map();
  for (const day of days) for (const row of day.schedule) {
    if (row.type==='scene'&&row.sourceId) rows.set(row.sourceId,rows.has(row.sourceId)?null:row);
  }
  return rows;
}

function scheduledNotes(day,scenes) {
  return day.schedule.filter(row=>row.type==='scene').map(row=>{
    const scene=scenes.get(row.sceneId);
    return [row.sceneId,scene?.notes||'',(scene?.breakdownElements||[]).filter(isDepartment).map(element=>[element.categoryName,element.name])];
  });
}

function reconcile(current, incoming) {
  if (!current) return incoming;
  const project = D.clone(current);
  const now = new Date().toISOString();
  for (const kind of Object.keys(catalog)) combineCatalog(project,incoming,kind,now);
  const activeBefore = index(project.days);
  const beforeScenes=index(current.scenes),afterScenes=index(project.scenes);
  const previous = index([...project.days,...(project.deletedDays||[])]);
  const previousSceneRows = uniqueSceneRows(project.days), nextSceneRows = uniqueSceneRows(incoming.days);
  for(const row of project.stationDetachedRows||[]){
    if(!previousSceneRows.has(row.sourceId))previousSceneRows.set(row.sourceId,row);
  }
  const detached=[...previousSceneRows].filter(([sourceId,row])=>row&&!nextSceneRows.has(sourceId)).map(([,row])=>row);
  if(detached.length)project.stationDetachedRows=detached;
  else delete project.stationDetachedRows;
  const retained = new Set(incoming.days.map(day=>day.id));
  project.deletedDays = [...previous.values()].filter(day=>!retained.has(day.id));
  project.stationLink = incoming.stationLink;
  project.title = incoming.title;
  if (!current.stationCompanyOverride) project.company = incoming.company;
  project.days = incoming.days.map(source=>{
    const old = previous.get(source.id);
    const currentRows = index(old?.schedule||[]);
    const draft = {
      ...(old||source),
      ...Object.fromEntries(dayFields.map(key=>[key,source[key]])),
      schedule:source.schedule.map(row=>{
        const local=currentRows.get(row.id)||(nextSceneRows.get(row.sourceId)===row?previousSceneRows.get(row.sourceId):undefined);
        if (!local) return row;
        const result={...row,start:local.start,offset:local.offset,description:row.type==='scene'?local.description:row.description};
        if(row.type==='scene'&&nextSceneRows.get(row.sourceId)===row&&previousSceneRows.get(row.sourceId)===local)result.id=local.id;
        if (Object.hasOwn(local,'notes')) result.notes=local.notes;
        return result;
      })
    };
    if (!old) return draft;
    const localRows = old.schedule.filter(row=>!row.sourceId);
    for (const row of localRows) {
      const oldIndex = old.schedule.indexOf(row);
      const next = old.schedule.slice(oldIndex+1).find(item=>item.sourceId && draft.schedule.some(x=>x.id===item.id));
      if (next) draft.schedule.splice(draft.schedule.findIndex(x=>x.id===next.id),0,row);
      else draft.schedule.push(row);
    }
    if ((old.overrides.primaryLocationId||'') === old.stationLocation) draft.overrides.primaryLocationId=source.stationLocation;
    const previousCast = new Set(old.stationCast || old.calls.filter(call=>call.sourceId).map(call=>call.personId));
    const upcomingCast = new Set(source.calls.map(call=>call.personId));
    const kept = old.calls.filter(call=>!call.sourceId || upcomingCast.has(call.personId));
    const called = new Set(kept.map(call=>call.personId));
    const removed = new Map((old.stationDetachedCalls || []).map(call=>[call.personId,call]));
    for (const call of old.calls) if (call.sourceId && !upcomingCast.has(call.personId)) removed.set(call.personId,call);
    draft.calls = [...kept,...source.calls.filter(call=>!called.has(call.personId)&&!previousCast.has(call.personId)).map(call=>removed.get(call.personId)||call)];
    draft.stationCast = [...upcomingCast];
    draft.stationDetachedCalls = [...removed.values()].filter(call=>!upcomingCast.has(call.personId));
    const changedNotes=old.lockedRevisionId&&!equal(scheduledNotes(old,beforeScenes),scheduledNotes(draft,afterScenes));
    if (!activeBefore.has(source.id) || old.stationSignature !== source.stationSignature || changedNotes) {
      if (old.date !== source.date || old.stationLocation !== source.stationLocation) draft.weather.approved=false;
      if (old.lockedRevisionId) {
        draft.lockedRevisionId=null;
        draft.stationRevisionPending=true;
      }
    }
    return draft;
  });
  // Preserve a call sheet edit to production defaults. Source-owned design
  // colors are seeds for new productions and remain editable on the sheet.
  D.validateProject(project);
  return project;
}

function sourceRows(day) {
  return day.schedule.filter(row=>row.sourceId).map(row=>[
    ...values(row,scheduleFields),row.type==='scene' ? null : row.description
  ]);
}
function assertUserSave(current, draft) {
  const check = (a,b) => {
    if (!equal(a,b)) throw Error('Edit shared production data in Production Desk or Shooting Days.');
  };
  check([current.id,current.title,current.sourceId,current.stationLink,current.deletedDays,current.stationDetachedRows],
        [draft.id,draft.title,draft.sourceId,draft.stationLink,draft.deletedDays,draft.stationDetachedRows]);
  for (const [kind,fields] of Object.entries(catalog)) {
    const owned = p=>p[kind].filter(isSource).map(record=>[values(record,fields),Records.deleted(p,kind,record.id)]);
    check(owned(current),owned(draft));
  }
  check(current.days.map(day=>values(day,dayFields)),draft.days.map(day=>values(day,dayFields)));
  for (const [i,day] of current.days.entries()) {
    const next=draft.days[i];
    check(sourceRows(day),sourceRows(next));
    check([day.stationCast,day.stationDetachedCalls,day.stationRevisionPending,day.baseRevisionId],
          [next.stationCast,next.stationDetachedCalls,next.stationRevisionPending,next.baseRevisionId]);
    if (next.lockedRevisionId !== null) check(day.lockedRevisionId,next.lockedRevisionId);
  }
}

function userSave(current,draft) {
  assertUserSave(current,draft);
  const saved={...draft};
  if (current.stationCompanyOverride===true||draft.company!==current.company) saved.stationCompanyOverride=true;
  else delete saved.stationCompanyOverride;
  return saved;
}

module.exports = {linkedId,projectSource,reconcile,assertUserSave,userSave,scheduleStatus};
