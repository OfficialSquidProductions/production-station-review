'use strict';
const Calendar=require('../web/availability.js'),Weather=require('../web/weather-state.js');
const forecastTime=value=>typeof value==='string'&&/(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;

function shootPeriods(periods,date,zone){
 if(!Array.isArray(periods))return [];
 return periods.flatMap(period=>{
  if(!period||!['F','C'].includes(period.temperatureUnit)||!Number.isFinite(period.temperature)||typeof period.isDaytime!=='boolean')return [];
  const start=forecastTime(period.startTime),end=forecastTime(period.endTime);
  const shortForecast=typeof period.shortForecast==='string'?period.shortForecast.trim().replace(/\s+/g,' '):'';
  const celsius=period.temperatureUnit==='C'?period.temperature:(period.temperature-32)*5/9;
  if(!Number.isFinite(start)||!(end>start)||Math.abs(celsius)>100||!shortForecast)return [];
  const local=Calendar.parts(start,zone);
  // Night is assigned to the evening that begins it, even when the provider
  // clips an in-progress overnight period to an early-morning start time.
  if(local.date!==date||!period.isDaytime&&local.time<'12:00')return [];
  return [{start,celsius,shortForecast,isDaytime:period.isDaytime}];
 }).sort((a,b)=>a.start-b.start);
}

async function forecast(r,{consent=false,force=false,fetchImpl=globalThis.fetch,now=Date.now()}={}){
 if(consent!==true)throw Error('Explicit permission is required for each online forecast request.');
 const loc=r.location,zone=r.values.zone,date=r.day.date;
 const blocked=Weather.unavailable(r.day,loc,zone,now);
 if(blocked)throw Error(blocked);
 const key=Weather.key(r.day,loc,zone);
 if(!force&&Object.hasOwn(r.weather,'condition')&&Weather.fresh(r.weather,key,now))return {...r.weather,fromCache:true};
 const signal=AbortSignal.timeout(15000);
 const json=async url=>{
  const u=new URL(url);if(u.protocol!=='https:'||u.hostname!=='api.weather.gov'||u.port||u.username||u.password||u.hash)throw Error('Unexpected weather provider URL.');
  const response=await fetchImpl(url,{headers:{'User-Agent':'ScriptCall (https://station-service.example.invalid; public forecast)','Accept':'application/geo+json'},signal,credentials:'omit',redirect:'error'});
  if(!response.ok)throw Error('NWS is unavailable ('+response.status+'). Manual and cached weather remain available.');
  let text='';if(response.body?.getReader){const reader=response.body.getReader();let bytes=0;const decoder=new TextDecoder();while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>2*1024*1024){await reader.cancel();throw Error('Weather response too large.');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();}else text=await response.text();
  if(text.length>2*1024*1024)throw Error('Weather response too large.');return JSON.parse(text);
 };
 const point=await json(`https://api.weather.gov/points/${loc.latitude.toFixed(4)},${loc.longitude.toFixed(4)}`);if(!point.properties?.forecast)throw Error('NWS has no forecast for these coordinates.');
 const forecastURL=new URL(point.properties.forecast);
 if(!/^\/gridpoints\/[A-Z]{3}\/-?\d+,-?\d+\/forecast$/.test(forecastURL.pathname)||forecastURL.search)throw Error('Unexpected weather provider URL.');
 const data=await json(forecastURL.href);
 const periods=shootPeriods(data.properties?.periods,date,zone);
 if(!periods.length)throw Error('No forecast is available for this local date.');
 const daylight=periods.filter(p=>p.isDaytime),night=periods.filter(p=>!p.isDaytime);
 const dayText=daylight[0]?.shortForecast,nightText=night[0]?.shortForecast;
 const summary=dayText===nightText?dayText:[dayText&&'Daytime · '+dayText,nightText&&'Night · '+nightText].filter(Boolean).join(' / ');
 return {mode:'nws',condition:Weather.condition(periods),highC:daylight.length?Math.max(...daylight.map(p=>p.celsius)):null,lowC:night.length?Math.min(...night.map(p=>p.celsius)):null,summary,fetchedAt:new Date(now).toISOString(),providerIssuedAt:data.properties.updated||null,key,approved:false,attribution:'National Weather Service'};
}
module.exports={forecast};
