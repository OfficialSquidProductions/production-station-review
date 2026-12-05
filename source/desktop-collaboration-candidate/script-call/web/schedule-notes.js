'use strict';
// Current draft rows contain AD notes independently of the source breakdown.
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.ScheduleNotes=factory();})(globalThis,()=>{
 const resolve=row=>row.notes??'';
 const print=(row,scene,snapshot)=>snapshot.schedulePresentation==='ad-notes'||Object.hasOwn(row,'notes')?resolve(row):scene?.sheetNotes??scene?.notes??'';
 const hasData=p=>[...p.days,...(p.deletedDays||[])].some(d=>d.schedule.some(s=>Object.hasOwn(s,'notes')));
 // Frozen revisions without this marker retain their historical timed layout.
 const notesFirst=r=>!r.revision||['scene-notes','ad-notes'].includes(r.schedulePresentation);
 return {resolve,print,hasData,notesFirst};
});
