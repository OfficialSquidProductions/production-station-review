'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const M=require('../web/location-maps.js'),R=require('../core/map-coordinates.cjs'),D=require('../core/domain.cjs'),A=require('../core/archive.cjs'),P=require('../core/productiondesk.cjs'),{Store}=require('../core/store.cjs'),{forecast}=require('../core/weather.cjs'),{renderSheet}=require('../core/sheet.cjs');
const pin='https://www.google.com/maps/search/?api=1&query=38.8895,-77.0353';
const place='https://www.google.com/maps/place/Public+Fixture/@10,20,12z/data=!4m6!3m5!1sopaque!8m2!3d38.8895!4d-77.0353!16sopaque';
test('Maps selected-place data outranks camera viewport; explicit pins resolve while ambiguous/opaque/invalid links never invent coordinates',()=>{
 for(const url of [pin,place])assert.deepEqual(M.coordinates(url).coordinates,{latitude:38.8895,longitude:-77.0353});
 assert.equal(M.coordinates(place).kind,'maps-place');assert.equal(M.coordinates(pin).kind,'maps-query');
 for(const url of ['https://www.google.com/maps/place/Fixture/@10,20,12z','https://maps.google.com/?q=place_id:abc','https://maps.google.com/?q=10,20&query_place_id=abc','https://maps.google.com/?q=10,20&q=30,40','https://maps.google.com/?q=91,20',place+'!3d12!4d13','https://maps.app.goo.gl/review-fixture?q=10,20','https://maps.google.com/?q=Untrusted!3d10!4d20',place.replace('38.8895','%ZZ')])assert.equal(M.coordinates(url).status,'unresolved',url);
 for(const url of ['file:///tmp/pin','http://maps.google.com/?q=10,20','https://127.0.0.1/maps','https://localhost/maps','https://google.com.evil.invalid/maps','https://example.invalid/?q=10,20','https://maps.google.com:8443/?q=10,20'])assert.equal(M.coordinates(url).status,'invalid');
});
test('bounded Maps resolver supports allowlisted short redirects and canonical destinations without arbitrary URL fetches or HTML execution',async()=>{
 const sent=[];let result=await R.resolve(pin,{fetchImpl:()=>{throw Error('No network needed');}});assert.equal(result.networkUsed,false);
 result=await R.resolve('https://maps.app.goo.gl/review-fixture',{fetchImpl:async(url,opts)=>{sent.push(url);assert.equal(opts.redirect,'manual');return new Response('',{status:302,headers:{location:place}});}});assert.equal(sent.length,1);assert.deepEqual(result.coordinates,M.coordinates(place).coordinates);
 result=await R.resolve('https://goo.gl/maps/review-fixture',{fetchImpl:async()=>new Response('<link rel="canonical" href="'+pin.replaceAll('&','&amp;')+'"><script>throw 1</script>')});assert.deepEqual(result.coordinates,M.coordinates(pin).coordinates);
 const unsafe=['http://maps.google.com/?q=10,20','https://127.0.0.1/maps','https://evil.invalid/maps','file:///tmp/test','https://www.google.com/url?q=10,20'];for(const target of unsafe){let calls=0;await assert.rejects(()=>R.resolve('https://maps.app.goo.gl/review-fixture',{fetchImpl:async()=>{calls++;return new Response('',{status:302,headers:{location:target}});}}),/unsafe/);assert.equal(calls,1);}
 await assert.rejects(()=>R.resolve('https://maps.app.goo.gl/review-fixture',{fetchImpl:async()=>new Response('',{status:302,headers:{location:'https://maps.app.goo.gl/review-fixture'}})}),/loop/);
 let n=0;await assert.rejects(()=>R.resolve('https://maps.app.goo.gl/0',{fetchImpl:async()=>new Response('',{status:302,headers:{location:'https://maps.app.goo.gl/'+(++n)}})}),/redirect limit/);assert.equal(n,6);
 await assert.rejects(()=>R.resolve('https://maps.app.goo.gl/review-fixture',{fetchImpl:async()=>new Response('x'.repeat(262145))}),/safe lookup limit/);
 await assert.rejects(()=>R.resolve('https://maps.app.goo.gl/review-fixture',{fetchImpl:async()=>{throw Error('Offline fixture');}}),/Offline/);
 assert.equal((await R.resolve('https://maps.app.goo.gl/review-fixture',{fetchImpl:async()=>new Response('No reliable coordinate data')})).status,'unresolved');
});
test('Maps street addresses use explicit numbered URL text or the exact selected-place metadata',async()=>{
 const explicit='https://www.google.com/maps/search/?api=1&query=12+Sample+Ave%2C+Exampleville';
 const never=()=>{throw Error('Unexpected fetch');};
 const fromLink=await R.resolve(explicit,{fetchImpl:never});
 assert.equal(fromLink.address,'12 Sample Ave, Exampleville');
 assert.equal(fromLink.addressSource,'maps-url');
 assert.equal(fromLink.networkUsed,false);
 for(const query of ['Sample Avenue','123 Cafe','2nd Street','123 Test Venue, Exampleville','123 Avenue Theater','40.12,-72.1']){
  assert.equal(M.inspect('https://maps.google.com/?q='+encodeURIComponent(query)).address,'');
 }
 const id='0xaa:0xbb',short='https://maps.app.goo.gl/review-fixture';
 const place='https://www.google.com/maps/place/Fixture/data=!4m5!1s'+id+'!8m2!3d40!4d-72';
 const url='/maps/preview/place?authuser=0&hl=en&pb='+encodeURIComponent('!1s'+id+'!2sFixture');
 const street='12 Scenario Road',city='Example, NY 10001',address=street+', '+city;
 const metadata=(feature=id,streetLine=street)=>{
  const record=Array(40).fill(null);
  record[2]=[streetLine,city];record[10]=feature;record[39]=streetLine+', '+city;
  return ")]}'\n"+JSON.stringify([null,null,null,null,null,null,record]);
 };
 const preload=href=>'<link as="fetch" rel="preload" href="'+href.replaceAll('&','&amp;')+'">';
 for(const [html,body,expected,requests] of [
  [preload(url),metadata(),address,3],
  [preload(url),metadata('0xaa:0xcc'),undefined,3],
  [preload(url),metadata(id,'Scenario Road'),undefined,3],
  [preload('https://unrelated.invalid'+url),metadata(),undefined,2],
  [preload(url.replace('0xbb','0xcc')),metadata(),undefined,2],
  [preload(url)+preload(url+'&q=other'),metadata(),undefined,2]
 ]){
  const sent=[];
  const found=await R.resolve(short,{fetchImpl:async(address,options)=>{
   sent.push(address);
   assert.equal(options.credentials,'omit');
   if(address===short)return new Response('',{status:302,headers:{location:place}});
   if(address===place)return new Response(html);
   assert.equal(options.redirect,'error');
   assert.equal(new URL(address).origin,'https://www.google.com');
   assert(!new URL(address).searchParams.has('authuser'));
   return new Response(body);
  }});
  assert.equal(sent.length,requests);
  assert.deepEqual(found.coordinates,{latitude:40,longitude:-72});
  assert.equal(found.address,expected);
  assert.equal(found.addressSource,expected?'maps-place':undefined);
 }
});
test('automatic Maps coordinates protect manual values, partial entries, changed links and asynchronous edits; replacement is explicit',()=>{
 let loc={mapsUrl:pin,latitude:null,longitude:null};const found={...M.coordinates(pin),inputURL:pin};assert(M.applyCoordinates(loc,found,M.capture(loc)).applied);assert.equal(loc.coordinateSource.kind,'maps-query');
 loc.mapsUrl='https://maps.google.com/?q=40,-75';assert(M.applyCoordinates(loc,M.coordinates(loc.mapsUrl),M.capture(loc)).applied);assert.equal(loc.latitude,40);
 loc.latitude=41;const before=D.clone(loc);assert(!M.applyCoordinates(loc,found,M.capture(loc)).applied);assert.deepEqual(loc,before);
 loc={mapsUrl:pin,latitude:0,longitude:null};assert(!M.applyCoordinates(loc,found,M.capture(loc)).applied);assert(M.applyCoordinates(loc,found,M.capture(loc),{force:true}).applied);
 for(const change of [x=>x.mapsUrl='https://maps.google.com/?q=9,8',x=>x.latitude=50,x=>x.address='Manual directions',x=>x.coordinateSource={kind:'manual'}]){loc={mapsUrl:pin,latitude:null,longitude:null};const captured=M.capture(loc);change(loc);const current=D.clone(loc);assert(!M.applyCoordinates(loc,found,captured).applied);assert.deepEqual(loc,current);}
});
function weatherFixture(zone='America/New_York',date='2026-10-26'){const p=D.newProject('Synthetic forecast'),d=p.days[0];d.date=date;p.defaults.zone=zone;p.locations=[{id:'public-coordinate',name:'Public coordinate fixture',address:'',parking:'',hospital:'',emergencyPhone:'',verified:false,latitude:38.8895,longitude:-77.0353,zone}];p.defaults.primaryLocationId=p.locations[0].id;return D.resolve(p,d.id);}
function weatherFetch(periods,point='https://api.weather.gov/gridpoints/LWX/1,1/forecast'){const sent=[];return {sent,fetchImpl:async(url,opts)=>{sent.push(url);assert.equal(opts.redirect,'error');assert(opts.headers['User-Agent']);return new Response(JSON.stringify(url.includes('/points/')?{properties:{forecast:point}}:{properties:{periods,updated:'2026-10-25T12:00Z'}}));}};}
const period=(start,end,isDaytime=true)=>({name:'Provider period name',startTime:start,endTime:end,temperature:60,temperatureUnit:'F',isDaytime,shortForecast:'Clear fixture',windSpeed:'5 mph',windDirection:'N'});
test('NWS selection uses shoot-local start dates at the UTC date boundary and on DST change days',async()=>{
 const cases=[
  ['America/New_York','2026-10-26','2026-10-25T12:00Z','2026-10-26T13:00Z','2026-10-26T22:00Z',true],
  ['Pacific/Honolulu','2026-10-24','2026-10-25T02:00Z','2026-10-25T04:00Z','2026-10-25T16:00Z',false],
  ['Pacific/Kiritimati','2026-10-26','2026-10-25T12:00Z','2026-10-25T16:00Z','2026-10-26T04:00Z',true],
  ['America/New_York','2026-11-01','2026-10-31T12:00Z','2026-11-01T18:00-05:00','2026-11-02T06:00-05:00',false],
 ];
 for(const [zone,date,now,start,end,daytime] of cases){
  const r=weatherFixture(zone,date),f=weatherFetch([period(start,end,daytime)]);
  const w=await forecast(r,{consent:true,now:Date.parse(now),fetchImpl:f.fetchImpl});
  assert.equal(w.summary,(daytime?'Daytime':'Night')+' · Clear fixture');
  assert.equal(w.approved,false);
  assert.equal(f.sent.length,2);
 }
});
test('NWS horizon, cache, invalid provider, outside-date/invalid forecast and network failures stay explicit without invented data',async()=>{
 const r=weatherFixture(),now=Date.parse('2026-10-25T12:00Z'),f=weatherFetch([period('2026-10-26T06:00-04:00','2026-10-26T18:00-04:00')]);await assert.rejects(()=>forecast(r,{consent:false,now,fetchImpl:f.fetchImpl}),/permission/);assert.equal(f.sent.length,0);
 for(const date of ['2026-10-24','2026-11-02']){r.day.date=date;await assert.rejects(()=>forecast(r,{consent:true,now,fetchImpl:f.fetchImpl}),/horizon/);}assert.equal(f.sent.length,0);r.day.date='2026-10-26';r.weather=await forecast(r,{consent:true,now,fetchImpl:f.fetchImpl});assert((await forecast(r,{consent:true,now,fetchImpl:f.fetchImpl})).fromCache);assert.equal(f.sent.length,2);r.weather.fetchedAt=new Date(now+60000).toISOString();await forecast(r,{consent:true,now,fetchImpl:f.fetchImpl});assert.equal(f.sent.length,4);
 for(const target of ['https://evil.invalid/forecast','http://api.weather.gov/forecast','https://example.invalid/forecast','https://api.weather.gov:999/forecast']){const bad=weatherFetch([],target);r.weather={mode:'manual'};await assert.rejects(()=>forecast(r,{consent:true,now,fetchImpl:bad.fetchImpl}),/provider URL/);assert.equal(bad.sent.length,1);}
 for(const periods of [[],[period('2026-10-25T00:00-04:00','2026-10-26T00:00-04:00')],[period('bad','bad')]]){const bad=weatherFetch(periods);await assert.rejects(()=>forecast(r,{consent:true,now,fetchImpl:bad.fetchImpl}),/No forecast/);}
 await assert.rejects(()=>forecast(r,{consent:true,now,fetchImpl:async()=>{throw Error('Offline');}}),/Offline/);
});
test('coordinate source metadata survives legacy/import/save/portable round trips without overwriting manual locations; stale output cannot present old NWS weather as current',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'maps-weather-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));let store=new Store(dir);t.after(()=>store.close());const parsed=P.read(fs.readFileSync(path.join(__dirname,'fixtures/fictional-review-production.productiondesk'))),p=P.map(parsed).project,loc=p.locations[0];loc.mapsUrl=pin;loc.latitude=null;loc.longitude=null;M.applyCoordinates(loc,M.coordinates(pin),M.capture(loc));const manual=D.clone(loc);assert.deepEqual(P.merge(p,P.map(parsed).project).project.locations[0],manual);let s=store.create(p);const bytes=A.exportArchive(store,p.id);assert.equal(A.readArchive(bytes).project.locations[0].coordinateSource.kind,'maps-query');assert.deepEqual(A.importAsCopy(store,bytes).project.locations[0],manual);store.close();store=new Store(dir);assert.deepEqual(store.get(s.project.id).project.locations[0],manual);
 const d=s.project.days[0];d.weather={mode:'nws',summary:'OLD FORECAST SHOULD NOT DISPLAY',fetchedAt:'2020-01-01T00:00Z',approved:true,key:'old'};for(const preset of ['gcasper','narrative']){d.layout.preset=preset;const r=D.resolve(s.project,d.id),html=renderSheet(r,'');assert(!html.includes('OLD FORECAST SHOULD NOT DISPLAY'));assert(html.includes('cached forecast is stale'));assert.equal(d.weather.summary,'OLD FORECAST SHOULD NOT DISPLAY');delete r.schedulePresentation;r.revision={number:1};assert(renderSheet(r,'').includes('OLD FORECAST SHOULD NOT DISPLAY'));}
});
test('missing or future forecast timestamps are stale rather than silently trusted',()=>{const p=D.newProject('Synthetic stale forecast'),d=p.days[0];for(const fetchedAt of [undefined,'invalid',new Date(Date.now()+3600000).toISOString()]){d.weather={mode:'nws',summary:'Old summary',approved:true,fetchedAt};const r=D.resolve(p,d.id);assert(r.weather.stale);assert.equal(r.weather.approved,false);}});
