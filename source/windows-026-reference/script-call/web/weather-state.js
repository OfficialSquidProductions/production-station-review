'use strict';
(function(root,factory){
 if(typeof module==='object'&&module.exports)module.exports=factory(require('./availability.js'));
 else root.WeatherState=factory(root.Availability);
})(globalThis,availability=>{
 const lifetime=3600000;
 const labels=['Sunny','Clear night','Partially cloudy','Cloudy','Cloudy night','Light rain','Rain','Thunderstorms','Snow','Wintry mix','Fog','Windy','Haze','Smoke'];
 // A new key discards older cache contents that included the previous evening.
 const key=(day,loc,zone)=>JSON.stringify([day.date,loc?.id,loc?.latitude,loc?.longitude,zone,'shoot-date-v2']);
 function unavailable(day,loc,zone,now=Date.now()){
  if(!loc||!Number.isFinite(loc.latitude)||Math.abs(loc.latitude)>90||!Number.isFinite(loc.longitude)||Math.abs(loc.longitude)>180)
   return 'Set shooting location coordinates in Production Info → Locations.';
  if(!availability.dateOK(day.date)||!availability.zoneOK(zone))return 'Set a shooting date and time zone first.';
  const today=availability.parts(now,zone).date;
  if(day.date<today||day.date>availability.addDate(today,7))return 'This shoot date is outside the NWS forecast horizon (about seven days).';
  return '';
 }
 function fresh(weather,expected,now=Date.now()){
  const age=now-Date.parse(weather.fetchedAt);
  return weather.mode==='nws'&&weather.key===expected&&age>=0&&age<lifetime;
 }
 const hasSummary=weather=>!!weather.summary.trim()&&weather.summary!=='Unavailable — enter and review weather.';
 const manual=weather=>weather.mode==='manual'&&(weather.autoDisabled===true||hasSummary(weather)||weather.approved);
 const weatherRules=[
  ['Thunderstorms',/thunder|t-?storms?/i],['Wintry mix',/freezing rain|sleet|wintry|ice pellets|snow and rain|rain and snow/i],
  ['Snow',/snow|flurries|blizzard/i],['Rain',/\b(?:rain|showers)\b/i],['Light rain',/drizzle|light rain/i],
  ['Fog',/fog|mist/i],['Smoke',/smoke/i],['Haze',/haze/i],['Windy',/windy|breezy/i]
 ];
 function condition(periods){
  for(const [label,rule] of weatherRules)if(periods.some(({shortForecast})=>
   rule.test(label==='Rain'?shortForecast.replace(/\blight rain\b/gi,''):shortForecast)))return label;
  const period=periods.find(p=>p.isDaytime===true)||periods[0];
  if(!period)return '';
  const text=period.shortForecast;
  if(/partly|partially|mostly sunny|mostly clear/i.test(text))return period.isDaytime?'Partially cloudy':'Cloudy night';
  if(/cloud|overcast/i.test(text))return period.isDaytime?'Cloudy':'Cloudy night';
  if(/sunny|clear|fair/i.test(text))return period.isDaytime?'Sunny':'Clear night';
  return '';
 }
 function icon(label){
  if(!labels.includes(label))return '';
  const sun='<circle cx="13" cy="11" r="5" fill="#ffd761"/><path d="M13 2v2m0 14v2M4 11h2m14 0h2M7 5l2 2m8 8 2 2M7 17l2-2M17 7l2-2"/>';
  const moon='<path d="M20 3a8 8 0 1 0 7 11A8 8 0 0 1 20 3Z" fill="#f9d87e"/>';
  const cloud='<path d="M10 22h18a4 4 0 0 0 0-8 7 7 0 0 0-13-3 6 6 0 0 0-5 11Z" fill="white"/>';
  const rain='<path d="m14 25-1 3m8-3-1 3m8-3-1 3" stroke="#2671a8"/>';
  const snow='<path d="M12 26h4m-2-2v4m7-2h4m-2-2v4"/>';
  const storm='<path d="m21 20-4 5h4l-2 5 7-7h-5l2-3Z" fill="#ffd761"/>';
  const bands='<path d="M7 19h22M11 23h16M8 27h20"/>';
  const wind='<path d="M4 10h23a3 3 0 1 0-3-3M7 15h24M4 20h19a3 3 0 1 1-3 3"/>';
  const images={Sunny:sun,'Clear night':moon,'Partially cloudy':sun+cloud,Cloudy:cloud,'Cloudy night':moon+cloud,
   'Light rain':cloud+rain,Rain:cloud+rain,Thunderstorms:cloud+storm,Snow:cloud+snow,'Wintry mix':cloud+rain+snow,
   Fog:bands,Smoke:bands,Haze:sun+bands,Windy:wind};
  return `<svg class="weather-art" viewBox="0 0 36 31" width="30" height="26" aria-hidden="true" xmlns="http://www.w3.org/2000/svg"><g stroke="#222" stroke-width="1.4" stroke-linecap="round" fill="none">${images[label]}</g></svg>`;
 }
 return {labels,key,unavailable,fresh,manual,hasSummary,condition,icon};
});
