'use strict';
// Presentation only. Canonical stored times always remain HH:MM, without zone conversion.
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.TimeDisplay=factory();})(globalThis,()=>{
 const canonical=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
 function format(value,mode='24'){if(!value)return '';if(!canonical.test(value))return value;const [h,m]=value.split(':').map(Number);return mode==='12'?`${h%12||12}:${String(m).padStart(2,'0')} ${h>=12?'PM':'AM'}`:value;}
 function parse(value,mode='24'){
  if(typeof value!=='string')throw Error('Enter a time.');
  const text=value.trim();
  if(!text)return '';
  const twelveHour=mode==='12';
  const match=twelveHour
   ? text.match(/^(0?[1-9]|1[0-2])(?::([0-5]\d))?\s*(AM|PM)$/i)
   : text.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if(!match)throw Error(twelveHour?'Use a time with AM or PM, such as 8am or 2:30 PM.':'Use 24-hour time, such as 17:30.');
  const hour=Number(match[1]);
  const canonicalHour=twelveHour?hour%12+(match[3].toUpperCase()==='PM'?12:0):hour;
  return String(canonicalHour).padStart(2,'0')+':'+(match[2]||'00');
 }
 const mode=(p,d)=>p.timeDisplayClock||d?.layout?.clock||'24';
 const hint=m=>m==='12'?'12-hour time; AM or PM required (12:00 AM is midnight, 12:00 PM is noon). E.g. 8am or 2:30pm.':'24-hour time (00:00 is midnight, 12:00 is noon).';
 return {format,parse,mode,hint,canonical};
});
