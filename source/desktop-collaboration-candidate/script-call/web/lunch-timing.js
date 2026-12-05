'use strict';
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory(require('./availability.js'));else root.LunchTiming=factory(root.Availability);})(globalThis,Calendar=>{
 const valid=x=>typeof x==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x);
 const sixHours=6*3600000;
 const at=(p,d,key)=>Object.hasOwn(d.overrides,key)?d.overrides[key]:p.defaults[key];
 const minutes=clock=>Number(clock.slice(0,2))*60+Number(clock.slice(3));
 const noEstimate=reason=>({time:'',offset:0,automatic:true,...(reason?{reason}:{})});
 const tooShort=()=>({...noEstimate('Estimated wrap is less than six hours after crew call.'),shortShift:true});
 function resolve(p,d){
  if(d.lunchMode!=='auto')return {time:at(p,d,'meal'),offset:d.mealOffset||0,automatic:false};
  const call=at(p,d,'generalCall'),wrap=at(p,d,'wrap');
  if(!valid(call))return noEstimate();
  const hasWrap=valid(wrap),overnight=hasWrap&&wrap<call;
  const zone=Calendar.dayZone(p,d);
  if(Calendar.dateOK(d.date)&&Calendar.zoneOK(zone)){
   const start=Calendar.epoch(d.date,call,zone);
   if(start===null)return noEstimate('Crew call is skipped or repeated by daylight saving; review it or enter a manual lunch.');
   if(hasWrap){
    const end=Calendar.epoch(Calendar.addDate(d.date,overnight?1:0),wrap,zone);
    if(end===null)return noEstimate('Estimated wrap falls at an ambiguous or skipped local time. Review it or enter a manual lunch.');
    if(end-start<sixHours)return tooShort();
   }
   const result=Calendar.parts(start+sixHours,zone);
   return {time:result.time,offset:result.date===d.date?0:1,automatic:true};
  }
  const callMinutes=minutes(call);
  if(hasWrap&&minutes(wrap)+(overnight?1440:0)-callMinutes<360)return tooShort();
  const total=callMinutes+360;
  return {time:String(Math.floor(total/60)%24).padStart(2,'0')+':'+String(total%60).padStart(2,'0'),offset:Math.floor(total/1440),automatic:true,reason:'Clock estimate only. Set a shoot date and timezone to account for daylight saving.'};
 }
 function manual(d,time,offset){if(time&&!valid(time))throw Error('Use a valid lunch time.');if(offset!==undefined){if(!Number.isInteger(offset)||offset<0||offset>1)throw Error('Use a valid lunch date.');d.mealOffset=offset;}d.overrides.meal=time;d.lunchMode='manual';}
 function automatic(d){d.lunchMode='auto';delete d.overrides.meal;delete d.mealOffset;}
 return {resolve,manual,automatic};
});
