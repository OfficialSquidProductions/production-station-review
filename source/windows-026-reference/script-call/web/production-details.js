'use strict';
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory(require('./department-groups.js'),require('./weather-state.js'));else root.ProductionDetails=factory(root.DepartmentGroups,root.WeatherState);})(globalThis,(groups,weather)=>{
 const positions=[['director','Director'],['producer','Producer'],['upm','UPM'],['firstAD','1st AD'],['secondAD','2nd AD']];
 const extraFields=['basecampNotes',...positions.map(([k])=>k+'PersonId')];
 const dailyFields=['basecamp','basecampNotes','hospitalNotes','parkingNotes','high','low','weatherIcon'];
 const places={shoot:{label:'Shooting location',link:'mapsUrl',address:'address'},parking:{label:'Parking',link:'parkingMapsUrl',address:'parking'},basecamp:{label:'Basecamp',link:'basecampMapsUrl',address:'basecampAddress'},hospital:{label:'Hospital',link:'hospitalMapsUrl',address:'hospital'}};
 const norm=s=>String(s||'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
 function keyPositions(p,d){const x={...p.sheetDefaults,...d.sheetOverrides},trash=new Set((p.recordTrash?.people||[]).map(r=>r.id)),people=p.people.filter(w=>w.type==='crew'&&!trash.has(w.id));return positions.filter(([key])=>String(x[key]||'').trim()).map(([key,label])=>{const name=x[key],link=x[key+'PersonId'],matches=link?people.filter(w=>w.id===link):people.filter(w=>norm(w.name)===norm(name)),person=matches.length===1?matches[0]:null;return {key,label,name,personId:person?.id||'',phone:d.layout.includeKeyPhones===true?person?.phone||'':'',ambiguous:matches.length>1};});}
 function temperature(p,d,loc,zone,key,now=Date.now()){
  if(Object.hasOwn(d.sheetOverrides||{},key))return d.sheetOverrides[key];
  if(p.sheetDefaults?.[key])return p.sheetDefaults[key];
  return weather.fresh(d.weather,weather.key(d,loc,zone),now)&&Number.isFinite(d.weather[key+'C'])?String(d.weather[key+'C']):'';
 }
 function weatherIcon(p,d,loc,zone,now=Date.now()){
  const override=d.sheetOverrides?.weatherIcon,defaultIcon=p.sheetDefaults?.weatherIcon;
  if(override)return override;
  if(!Object.hasOwn(d.sheetOverrides||{},'weatherIcon')&&defaultIcon&&defaultIcon!=='None')return defaultIcon;
  return weather.fresh(d.weather,weather.key(d,loc,zone),now)?d.weather.condition||'None':'None';
 }
 function logistics(r){const x=r.sheet||{},l=r.location||{},over=r.day.sheetOverrides||{};return {parking:{address:l.parking||'',notes:x.parkingNotes||''},basecamp:{address:Object.hasOwn(over,'basecamp')?over.basecamp:x.basecamp||l.basecampAddress||l.address||'',notes:x.basecampNotes||''},hospital:{address:l.hospital||'',notes:x.hospitalNotes||'',phone:l.emergencyPhone||''}};}
 const defaultWalkieRows=()=>Array.from({length:9},(_,i)=>({channel:String(i+1),department:''}));
 function walkies(p,d) {
  if(Object.hasOwn(d?.sheetOverrides||{},'walkies'))return d.sheetOverrides.walkies;
  const legacy=p.sheetDefaults?.walkies||'';
  const assignments=(p.walkieChannels||[]).filter(row=>row.channel.trim()&&row.department.trim())
   .map(row=>row.channel.trim()+' '+row.department.trim()).join('\n');
  return legacy&&assignments?legacy+'\n'+assignments:legacy||assignments;
 }
 const department=groups.normalize;
 function hasData(p){return p.temperatureUnit!==undefined||p.locations.some(l=>['basecampAddress','basecampMapsUrl','hospitalMapsUrl','basecampLatitude','basecampLongitude','hospitalLatitude','hospitalLongitude'].some(k=>Object.hasOwn(l,k)))||[p.sheetDefaults,...p.days.map(d=>d.sheetOverrides),...(p.deletedDays||[]).map(d=>d.sheetOverrides)].some(x=>x&&extraFields.some(k=>Object.hasOwn(x,k)))||[...p.days,...(p.deletedDays||[])].some(d=>Object.hasOwn(d.layout,'includeKeyPhones')||Object.hasOwn(d.weather,'highC')||Object.hasOwn(d.weather,'lowC'));}
 return {positions,extraFields,dailyFields,places,keyPositions,temperature,weatherIcon,logistics,defaultWalkieRows,walkies,department,hasData};
});
