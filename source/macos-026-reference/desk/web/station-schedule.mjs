import * as SharedCalendar from './station-calendar.js';
const Calendar = SharedCalendar.default || globalThis.StationCalendar;
export const {validDate: validShootingDate, monthGrid, shiftMonth} = Calendar;
const DAY = 86400000;
const dayStamp = value => Date.parse(value + 'T12:00:00Z');
const dateFrom = value => new Date(value).toISOString().slice(0, 10);
export function isDayOff(calendar, date) {
  return (calendar?.daysOff || []).includes(new Date(dayStamp(date)).getUTCDay()) ||
    !!calendar?.events?.some(event => event.type === 'dayOff' && event.date.slice(0, 10) === date);
}
export function shootingDates(calendar, board) {
  const start = calendar?.events?.find(event => event.type === 'start')?.date.slice(0, 10);
  let cursor = validShootingDate(start) ? dayStamp(start) : NaN;
  return board._stationDayIds.map(dayId => {
    const explicit = board._stationDates?.[dayId];
    if (validShootingDate(explicit)) {
      cursor = dayStamp(explicit) + DAY;
      return explicit;
    }
    if (!Number.isFinite(cursor)) return null;
    for (let i = 0; i < 3660; i++, cursor += DAY) {
      const date = dateFrom(cursor);
      if (!validShootingDate(date)) break;
      if (!isDayOff(calendar, date)) {
        cursor += DAY;
        return date;
      }
    }
    return null;
  });
}
export function dayIds(board, uuid) {
  const count = board.breakdownIds.filter(Array.isArray).length;
  const ids = board._stationDayIds;
  if (Array.isArray(ids) && ids.length === count && new Set(ids).size === count &&
      ids.every(id => typeof id === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(id))) return false;
  board._stationDayIds = Array.from({length:count}, uuid);
  delete board._stationDates;
  return true;
}
export function moveShootingDay(board, calendar, id, to) {
  if (!validShootingDate(to)) throw Error('Enter a valid shooting date.');
  if (isDayOff(calendar, to)) throw Error('That date is a calendar day off. Change calendar settings to shoot that day.');
  const days = board.breakdownIds.filter(Array.isArray);
  const ids = board._stationDayIds;
  const from = ids.indexOf(id);
  if (from < 0) throw Error('The shooting day was removed.');
  const dates = shootingDates(calendar, board);
  if (dates[from] === to) return false;
  if (dates.some((date, index) => date === to && index !== from)) throw Error('That date already has a shooting day.');
  if (dates.some((date, index) => !date && index !== from)) throw Error('Set the first shooting date before moving days.');
  dates[from] = to;
  const order = ids.map((_, index) => index).sort((a,b) => dates[a].localeCompare(dates[b]));
  let day = 0;
  board.breakdownIds = board.breakdownIds.map(group => Array.isArray(group) ? days[order[day++]] : group);
  board._stationDayIds = order.map(index => ids[index]);
  board._stationDates = Object.fromEntries(ids.map((key, index) => [key, dates[index]]));
  return true;
}

// Both planning and Daily Sheet placement use the same strip instances.
export function removeFromScenario(scenario, sceneId) {
  for (const board of scenario.boards) for (let i=board.breakdownIds.length-1;i>=0;i--) {
    const group=board.breakdownIds[i];
    if (Array.isArray(group)) {
      for (let j=group.length-1;j>=0;j--) if (group[j]===sceneId) group.splice(j,1);
    } else if (group===sceneId) board.breakdownIds.splice(i,1);
  }
}
export function placeStrip(scenario, sceneId, target, position=target.length) {
  const previous=target.indexOf(sceneId);
  const insertion=previous!==-1&&previous<position?position-1:position;
  removeFromScenario(scenario,sceneId);
  target.splice(Math.max(0,insertion),0,sceneId);
}
export function sceneDayPlacement(project,scenarioId,sceneId,dayId){
  const scenario=project.stripboards.find(item=>item.id===scenarioId);
  const board=scenario?.boards[0];
  const groups=board?.breakdownIds.filter(Array.isArray)||[];
  const at=board?._stationDayIds?.indexOf(dayId)??-1;
  if(at<0||!groups[at])throw Error('The destination shooting day no longer exists.');
  const scene=project.breakdowns.find(item=>item.id===sceneId&&item.type==='scene');
  if(!scene)throw Error('The scene no longer exists in the production.');
  const assignments=groups.flatMap((group,i)=>group.filter(id=>id===sceneId).map(()=>board._stationDayIds[i]));
  if(assignments.length>1)throw Error('This scene has several scheduled strips. Resolve them in Shooting schedule first.');
  if(assignments[0]===dayId)throw Error('This scene is already on the selected shooting day.');
  return {scenario,scene,target:groups[at],from:assignments[0]||null};
}
export function unavailableElements(project,sceneIds,date){
  if(!date)return [];
  const weekday=new Date(date+'T12:00:00Z').getUTCDay();
  const chosen=new Set(sceneIds);
  const elements=new Set(project.breakdowns.filter(record=>chosen.has(record.id)).flatMap(record=>record.elements));
  return project.elements.filter(element=>elements.has(element.id)&&(
    element.daysOff?.includes(weekday)||element.events?.some(event=>event.type==='dayOff'&&event.date.slice(0,10)===date)
  )).map(element=>element.name);
}
