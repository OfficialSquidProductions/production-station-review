'use strict';
const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const PDF=require('../../desk/web/vendor/pdf-lib/dist/pdf-lib.min.js');
const Availability=require('../web/availability.js');
const version=require('./electron-builder.json').extraMetadata.version;
const bin=path.resolve('../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const out=path.resolve('../evidence',version,'daily-links-weather-'+Date.now());
const title='Synthetic Daily Links '+Date.now();
const zone='America/New_York';
const date=Availability.addDate(Availability.parts(Date.now(),zone).date,2);
const distant=Availability.addDate(date,12);
const addresses={
 address:'101 Independence Ave SE, Washington, DC 20540',
 parking:'92 Fictional Parking Road, Example, NY 10001\nFollow the marked delivery entrance to the far side of the property.',
 basecampAddress:'93 Fictional Basecamp Lane, Example, NY 10001',
 hospital:'94 Fictional Hospital Avenue, Example, NY 10001'
};
const urls={
 mapsUrl:'https://maps.app.goo.gl/review-fixture',
 parkingMapsUrl:'https://www.google.com/maps/search/?api=1&query=92%20Fictional%20Parking%20Road',
 basecampMapsUrl:'https://maps.app.goo.gl/review-fixture',
 hospitalMapsUrl:'https://maps.google.com/?q=94%20Fictional%20Hospital%20Avenue'
};
const preview=page=>page.locator('#preview canvas').evaluateAll(pages=>pages.map(page=>page.getAttribute('aria-label')).join(' '));
const saved=call=>expect(call.locator('#save-state')).toHaveText('Saved on this device',{timeout:12000});
const forecastStatus=call=>call.locator('#weather-status');
const draftWeather=call=>call.evaluate(async()=>{
 const state=await api.request('get',{id:project.id});
 return state.project.days.find(item=>item.id===day().id).weather;
});
const readouts=app=>app.evaluate(()=>globalThis.stationQAWeather.requests);

async function launch(){
 const app=await electron.launch({executablePath:bin,env:{...process.env,STATION_QA_BACKGROUND:'1'},timeout:30000});
 const desk=await app.firstWindow();
 desk.setDefaultTimeout(10000);
 const info=await app.evaluate(({app,BrowserWindow})=>({version:app.getVersion(),profile:app.getPath('userData'),visible:BrowserWindow.getAllWindows().some(w=>w.isVisible())}));
 assert(info.version===version&&info.profile.endsWith('Production Station QA '+version)&&!info.visible);
 await expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:16000});
 return {app,desk};
}
async function show(app,desk,view){
 const button=desk.locator(`[data-call-view="${view}"]`);
 await button.click();
 await expect(button).toHaveAttribute('aria-current','page');
 const call=app.windows().find(page=>page.url().startsWith('callsheet:'));
 assert(call);
 call.setDefaultTimeout(10000);
 return call;
}
const section=(call,key)=>call.locator(`[data-section="${key}"]`).click();
async function setupWeather(app){
 const stamp=(offset,time)=>new Date(Availability.epoch(Availability.addDate(date,offset),time,zone)).toISOString();
 const periods=[
  {name:'Previous Night',startTime:stamp(-1,'18:00'),endTime:stamp(0,'06:00'),isDaytime:false,temperature:23,shortForecast:'Thunderstorms'},
  {name:'Overnight',startTime:stamp(0,'02:00'),endTime:stamp(0,'06:00'),isDaytime:false,temperature:24,shortForecast:'Heavy Snow'},
  {name:'Selected Day',startTime:stamp(0,'06:00'),endTime:stamp(0,'18:00'),isDaytime:true,temperature:68,shortForecast:'Cloudy'},
  {name:'Selected Night',startTime:stamp(0,'18:00'),endTime:stamp(1,'06:00'),isDaytime:false,temperature:42,shortForecast:'Clear'},
  {name:'Following Day',startTime:stamp(1,'06:00'),endTime:stamp(1,'18:00'),isDaytime:true,temperature:99,shortForecast:'Thunderstorms'}
 ].map(period=>({...period,temperatureUnit:'F',windSpeed:'5 mph',windDirection:'NE'}));
 await app.evaluate(({app},periods)=>{
  const fetch=globalThis.fetch;
  const fixture={mode:'live',requests:[],printing:[]};
  globalThis.stationQAWeather=fixture;
  app.on('web-contents-created',(_,contents)=>{
   const print=contents.printToPDF.bind(contents);
   contents.printToPDF=async options=>{
    if(contents.getURL().startsWith('data:text/html')){
     const metrics=await contents.executeJavaScript(`(() => {
      const icon=document.querySelector('.weather-art');
      if(!icon)return null;
      const figure=icon.getBoundingClientRect(),cell=icon.parentElement.getBoundingClientRect();
      return {width:figure.width,height:figure.height,inside:figure.left>=cell.left&&figure.right<=cell.right&&figure.top>=cell.top&&figure.bottom<=cell.bottom,text:icon.parentElement.textContent};
     })()`);
     if(metrics)fixture.printing.push(metrics);
    }
    return print(options);
   };
  });
  globalThis.fetch=async(input,options)=>{
   const url=new URL(input);
   if(url.hostname!=='api.weather.gov')return fetch(input,options);
   fixture.requests.push({path:url.pathname,mode:fixture.mode,agent:options.headers['User-Agent'],
    query:url.search,credentials:options.credentials});
   if(fixture.mode==='live')return fetch(input,options);
   if(fixture.mode==='offline')return new Response('',{status:503});
   if(url.pathname.startsWith('/points/'))return Response.json({properties:{forecast:'https://api.weather.gov/gridpoints/LWX/1,1/forecast'}});
   const mode=fixture.mode;
   if(mode.startsWith('deferred'))await new Promise(resolve=>{fixture.release=resolve;});
   const kind=mode==='rain'?'Rain showers':mode==='storm'||mode.startsWith('deferred')?'Showers and Thunderstorms':'Cloudy';
   const local=periods.filter(p=>!(mode==='adjacent-only'&&p.name.startsWith('Selected')||
    mode==='day-only'&&p.name==='Selected Night'||mode==='night-only'&&p.name==='Selected Day'))
    .map(p=>p.name==='Selected Day'?{...p,shortForecast:kind}:p);
   return Response.json({properties:{updated:new Date().toISOString(),periods:local}});
  };
 },periods);
}
const mock=(app,mode)=>app.evaluate((_,mode)=>{globalThis.stationQAWeather.mode=mode;},mode);
async function pdfFile(app,call,name,button){
 const file=path.join(out,name+'.pdf');
 await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},file);
 await button.click();
 await expect.poll(()=>fs.stat(file).then(s=>s.size).catch(()=>0),{timeout:15000}).toBeGreaterThan(500);
 const bytes=await fs.readFile(file);
 const document=await PDF.PDFDocument.load(bytes),found=[];
 for(const page of document.getPages()){
  const annotations=page.node.Annots();
  if(!annotations)continue;
  for(let index=0;index<annotations.size();index++){
   const link=annotations.lookup(index,PDF.PDFDict);
   if(link.get(PDF.PDFName.of('Subtype'))?.toString()!=='/Link')continue;
   const action=link.lookup(PDF.PDFName.of('A'),PDF.PDFDict);
   assert.equal(action.get(PDF.PDFName.of('S')).toString(),'/URI');
   const rect=link.lookup(PDF.PDFName.of('Rect'),PDF.PDFArray).asArray().map(n=>n.asNumber());
   assert(rect[2]>rect[0]&&rect[3]>rect[1]);
   found.push(action.get(PDF.PDFName.of('URI')).decodeText());
  }
 }
 return {bytes,urls:[...new Set(found)].sort()};
}
async function attachment(app,call,name){
 await call.locator('#email-call-sheet').click();
 await expect(call.locator('#sheet-email-format')).toHaveValue('pdf');
 await expect(call.locator('#sheet-email-format option').first()).toContainText('clickable Maps links');
 const file=await pdfFile(app,call,name,call.getByRole('button',{name:'Export attachments…',exact:true}));
 await call.locator('#modal-close').click();
 return file;
}
async function pdfText(call,bytes){
 return call.evaluate(async data=>{
  const {getDocument,GlobalWorkerOptions}=await import('./vendor/pdfjs/legacy/build/pdf.min.mjs');
  GlobalWorkerOptions.workerSrc='/vendor/pdfjs/legacy/build/pdf.worker.min.mjs';
  const task=getDocument({data:new Uint8Array(data),isEvalSupported:false,useWasm:false});
  try{
   const pdf=await task.promise;
   const first=await pdf.getPage(1);
   return (await first.getTextContent()).items.map(item=>item.str||'').join(' ');
  }finally{await task.destroy();}
 },[...bytes]);
}
async function issue(call){
 await call.locator('#issue').click();
 const modal=call.locator('#modal');
 await expect(modal).toBeVisible();
 await expect(modal.locator('.issues.errors')).toHaveCount(0);
 const ack=modal.locator('#ack-warnings');
 if(await ack.count())await ack.check();
 await modal.getByRole('button',{name:'Issue revision',exact:true}).click();
 await expect(call.locator('#issue')).toHaveText('Create new draft');
}

async function run(){
 await fs.mkdir(out,{recursive:true});
 const {app,desk}=await launch();
 try{
  const hidden=desk.getByRole('button',{name:'Hide crash notification'});
  if(await hidden.isVisible())await hidden.click();
  await setupWeather(app);
  await desk.locator('#new-open').click();
  await desk.locator('[data-field="modal-value"]').fill(title);
  await desk.locator('#modal-ok').click();
  await desk.locator('#import-open').click();
  await desk.locator('#paste-script').fill('INT. WEATHER FIXTURE - DAY #1#\n\nA fictional production tests a public venue.');
  await desk.locator('#import-submit').click();
  await expect(desk.locator('#scene-picker option')).toHaveCount(1);
  await desk.locator('[data-field="pages"]').fill('0.125');
  await desk.locator('[data-prop="6"]').fill('Public and synthetic logistics');
  await desk.locator('[data-view="schedule"]').click();
  await desk.locator('.board-panel [data-action="calendar-settings"]').click();
  await desk.locator('[data-field="start-date"]').fill(date);
  for(const checkbox of await desk.locator('input[name="days-off"]').all())await checkbox.uncheck();
  await desk.locator('#settings-submit').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await desk.locator('.day-block').nth(1).locator('[data-station-date]').click();
  await desk.locator('#station-new-date').fill(distant);
  await expect(desk.locator('#station-date-save')).toBeEnabled();
  await desk.locator('#station-date-save').click();
  await expect(desk.locator('#modal')).toBeHidden();
  await desk.locator('[data-view="workspace"]').click();
  await desk.locator('#move-target').selectOption('0');
  await desk.locator('[data-action="move-scene"]').click();
  let call=await show(app,desk,'production');
  await call.locator('[data-master="locations"]').click();
  await call.locator('[data-location-card]').first().locator('summary').first().click();
  const fields=call.locator('[data-location-card]').first();
  const id=await fields.getAttribute('data-location-card');
  // Save link strings without resolving them. PDF rendering must be offline.
  await call.evaluate(async ({id,addresses,urls})=>{
   Object.assign(project.locations.find(l=>l.id===id),addresses,urls,{emergencyPhone:'555-0125',verified:true});
   mark();await flush();renderProduction();
  },{id,addresses,urls});
  assert.equal((await readouts(app)).length,0);
  call=await show(app,desk,'daily');
  await section(call,'weather');
  await expect(forecastStatus(call)).toContainText('Set shooting location coordinates');
  assert.equal((await readouts(app)).length,0);

  await show(app,desk,'production');
  await call.locator('[data-master="locations"]').click();
  await fields.locator('.location-advanced summary').click();
  await fields.locator('[data-bind$=".latitude"]').fill('38.888684');
  await fields.locator('[data-bind$=".longitude"]').fill('-77.004719');
  await saved(call);
  assert.equal((await readouts(app)).length,0);
  await call.evaluate(async id=>{
   const d=day(),loc=project.locations.find(location=>location.id===id);
   d.weather={mode:'nws',condition:'Thunderstorms',summary:'Previous Night 23°F · old cached forecast',lowC:-5,highC:20,
    fetchedAt:new Date().toISOString(),approved:true,key:JSON.stringify([d.date,loc.id,loc.latitude,loc.longitude,effectiveZone()])};
   mark();await flush();
  },id);
  await mock(app,'adjacent-only');
  call=await show(app,desk,'daily');
  await section(call,'weather');
  await expect(forecastStatus(call)).toContainText('No forecast is available for this local date.');
  await expect(call.locator('[data-bind$=".weather.summary"]')).toHaveValue('');
  await expect(call.locator('[data-temperature$=".sheetOverrides.low"]')).toHaveValue('');
  await expect(call.locator('#weather-condition svg')).toHaveCount(0);
  await expect.poll(()=>preview(call),{timeout:18000}).toContain('cached forecast is stale');
  assert(!(await preview(call)).includes('Previous Night 23°F'));
  await app.evaluate(()=>{globalThis.stationQAWeather.requests=[];});
  await mock(app,'live');
  await call.getByRole('button',{name:'Refresh forecast',exact:true}).click();
  await expect(forecastStatus(call)).toContainText('forecast saved',{timeout:22000});
  await expect(call.locator('#solar-summary')).toContainText('Calculated offline');
  await expect(call.locator('#weather-condition svg')).toHaveCount(1);
  assert.match(await call.locator('#weather-condition').innerText(),/Rain|Cloud|Sun|Fog|Snow|Wind|Thunder|Smoke|Haze|Clear/);
  await expect.poll(()=>preview(call),{timeout:18000}).toMatch(/NWS|National Weather Service/);
  await saved(call);
  const live=await draftWeather(call),requests=await readouts(app);
  assert(live.mode==='nws'&&live.summary&&live.key.includes(date));
  assert.equal(requests.length,2);
  assert.match(requests[0].path,/^\/points\/38\.8887,-77\.0047$/);
  assert.match(requests[1].path,/^\/gridpoints\/[A-Z]{3}\/[-\d]+,[-\d]+\/forecast$/);
  assert(requests.every(r=>r.agent&&r.query===''&&r.credentials==='omit'));
  await section(call,'overview');
  await section(call,'weather');
  await expect(forecastStatus(call)).toContainText('forecast saved');
  assert.equal((await readouts(app)).length,2);
  console.log('PASS live NWS forecast at a public venue for the active local shoot date, offline sunrise/sunset, icon, automatic refresh and deduplication');

  const summary=call.locator('[data-bind$=".weather.summary"]'),low=call.locator('[data-temperature$=".sheetOverrides.low"]');
  await mock(app,'day-only');
  await call.getByRole('button',{name:'Refresh forecast',exact:true}).click();
  await expect(forecastStatus(call)).toContainText('Daytime only.');
  await expect(summary).toHaveValue('Daytime · Cloudy');
  await expect(low).toHaveValue('');
  await mock(app,'night-only');
  await call.getByRole('button',{name:'Refresh forecast',exact:true}).click();
  await expect(forecastStatus(call)).toContainText('Night only.');
  await expect(summary).toHaveValue('Night · Clear');
  await expect(call.locator('[data-temperature$=".sheetOverrides.high"]')).toHaveValue('');

  await mock(app,'storm');
  await call.getByRole('button',{name:'Refresh forecast',exact:true}).click();
  await expect(call.locator('#weather-condition')).toContainText('Thunderstorms');
  await expect(call.locator('#weather-condition svg')).toHaveCount(1);
  await expect.poll(()=>preview(call),{timeout:18000}).toContain('Thunderstorms');
  await mock(app,'rain');
  await call.getByRole('button',{name:'Refresh forecast',exact:true}).click();
  await expect(call.locator('#weather-condition')).toContainText('Rain');
  await mock(app,'cloud');
  await call.getByRole('button',{name:'Refresh forecast',exact:true}).click();
  await expect(call.locator('#weather-condition')).toContainText('Cloudy');
  await saved(call);
  await expect(call.locator('[data-temperature$=".sheetOverrides.high"]')).toHaveValue('20');
  await expect(summary).toHaveValue('Daytime · Cloudy / Night · Clear');
  const calls=await readouts(app);
  assert.equal(calls.filter(r=>r.mode!=='live').length,10);

  await show(app,desk,'settings');
  for(const [setting,value] of [['temperature-display','F'],['time-display','12']]){
   const choice=call.locator(`[name="${setting}"][value="${value}"]`);
   await choice.check();
   await expect(choice).toBeEnabled();
   await saved(call);
  }
  await call.locator('#modal-close').click();
  await show(app,desk,'daily');
  await section(call,'weather');
  const high=call.locator('[data-temperature$=".sheetOverrides.high"]');
  await expect(high).toHaveValue('68');
  await high.fill('72');
  await high.press('Enter');
  const symbol=call.locator('[data-bind$=".sheetOverrides.weatherIcon"]');
  await symbol.selectOption('Sunny');
  await call.getByRole('button',{name:'Refresh forecast',exact:true}).click();
  await expect(forecastStatus(call)).toContainText('forecast saved');
  await expect(high).toHaveValue('72');
  await expect(call.locator('#weather-condition')).toContainText('Sunny');
  const weatherPDF=await pdfFile(app,call,'weather-preferences',call.locator('#export-pdf'));
  const weatherText=await pdfText(call,weatherPDF.bytes);
  assert.match(weatherText,/Sunny\s*\/\s*Daytime · Cloudy\s*\/\s*Night · Clear/);
  assert.match(weatherText,/High\s+72°F/);
  assert.match(weatherText,/Low\s+42°F/);
  assert.match(weatherText,/Sunrise\s+\d{1,2}:\d\d\s*(?:AM|am)/);
  assert.match(weatherText,/TOTAL PAGES\s+1\/8/);
  assert.doesNotMatch(weatherText,/\b0\s+1\/8|Previous Night|Overnight|Following Day|Heavy Snow|23°F/);
  await expect.poll(()=>preview(call),{timeout:18000}).toContain('TOTAL PAGES 1/8');
  await expect.poll(()=>preview(call),{timeout:18000}).toContain('Daytime · Cloudy / Night · Clear');
  const metrics=await app.evaluate(()=>globalThis.stationQAWeather.printing.at(-1));
  assert(metrics.width===34&&metrics.height===30&&metrics.inside&&metrics.text.includes('Daytime · Cloudy'));
  console.log('PASS same-date NWS weather, legacy cache refresh, partial/no-forecast states, 42°F same-evening low, larger icon fits the printed weather cell, and 1/8 scene and total in the live preview/PDF');
  await symbol.selectOption('');
  await expect(call.locator('#weather-condition')).toContainText('Cloudy');

  // A delayed result belongs to the original date and selection, never the next sheet.
  await mock(app,'deferred-switch');
  await call.getByRole('button',{name:'Refresh forecast',exact:true}).click();
  await expect.poll(async()=>(await readouts(app)).filter(r=>r.mode==='deferred-switch').length).toBe(2);
  await call.locator('#next').click();
  await expect(call.locator('#heading')).toContainText('Day 02');
  await expect(forecastStatus(call)).toContainText('Set shooting location coordinates');
  await app.evaluate(()=>globalThis.stationQAWeather.release());
  assert.equal((await draftWeather(call)).summary,'');
  await call.locator('#previous').click();
  await expect(call.locator('#weather-condition')).toContainText('Cloudy');

  // When an automatic result is pending, editing a manual summary takes priority.
  await mock(app,'deferred');
  await call.getByRole('button',{name:'Refresh forecast',exact:true}).click();
  await expect.poll(async()=>(await readouts(app)).filter(r=>r.mode==='deferred').length).toBe(2);
  await call.locator('[data-bind$=".weather.summary"]').fill('Synthetic manual forecast text');
  await app.evaluate(()=>globalThis.stationQAWeather.release());
  await expect(forecastStatus(call)).toContainText('Manual weather');
  await saved(call);
  assert.equal((await draftWeather(call)).summary,'Synthetic manual forecast text');
  await expect.poll(()=>preview(call),{timeout:18000}).toContain('Synthetic manual forecast text');

  // Offline retry and an unsupported date leave solar available.
  await mock(app,'offline');
  await call.getByRole('button',{name:'Use automatic forecast…',exact:true}).click();
  await expect(call.locator('#modal')).toBeVisible();
  await call.getByRole('button',{name:'Resume automatic forecast',exact:true}).click();
  await expect(forecastStatus(call)).toContainText('unavailable');
  assert.equal((await draftWeather(call)).summary,'Synthetic manual forecast text');
  await expect(call.locator('#solar-summary')).toContainText('Calculated offline');
  await call.locator('#next').click();
  await expect(call.locator('#heading')).toContainText('Day 02');
  await expect(forecastStatus(call)).toContainText('Set shooting location coordinates');
  await call.locator('[data-section="logistics"]').click();
  await call.locator('[data-bind$=".overrides.primaryLocationId"]').selectOption(id);
  await section(call,'weather');
  await expect(forecastStatus(call)).toContainText('outside the NWS forecast horizon');
  await expect(call.locator('#solar-summary')).toContainText('Calculated offline');
  assert.equal((await readouts(app)).filter(r=>r.mode==='offline').length,1);
  await call.locator('#previous').click();
  await expect(call.locator('#heading')).toContainText('Day 01');
  await expect(forecastStatus(call)).toContainText('Manual weather');
  console.log('PASS storm/rain/cloud conditions, manual symbol and temperature overrides, PDF solar clock and temperature preferences, stale response guards and offline retry');

  await section(call,'overview');
  const general=call.locator('[data-bind$=".overrides.generalCall"]');
  await general.fill('8am');
  await general.press('Enter');
  const expected=Object.values(urls).sort();
  for(const preset of ['gcasper','narrative']){
   await show(app,desk,'layout');
   await call.locator('#layout-preset').selectOption(preset);
   await saved(call);
   await show(app,desk,'daily');
   const exported=await pdfFile(app,call,'draft-'+preset,call.locator('#export-pdf'));
   assert.deepEqual(exported.urls,expected,preset);
   await expect.poll(()=>preview(call),{timeout:18000}).toContain('Reviewed by production');
  }
  const email=await attachment(app,call,'email-draft');
  assert.deepEqual(email.urls,expected);
  await issue(call);
  const issued=await pdfFile(app,call,'issued',call.locator('#export-pdf'));
  assert.deepEqual(issued.urls,expected);
  const issuedEmail=await attachment(app,call,'issued-email');
  assert(issuedEmail.bytes.equals(issued.bytes));
  const beforeReopen=(await readouts(app)).length;
  await show(app,desk,'production');
  await call.locator('[data-master="locations"]').click();
  await call.evaluate(async id=>{
   const loc=project.locations.find(l=>l.id===id);
   loc.parkingMapsUrl='javascript:alert(1)';
   loc.hospitalMapsUrl='';
   mark();await flush();
  },id);
  await show(app,desk,'daily');
  await expect(call.locator('#issue')).toHaveText('Create new draft');
  assert.equal((await readouts(app)).length,beforeReopen);
  assert((await pdfFile(app,call,'issued-after-edit',call.locator('#export-pdf'))).bytes.equals(issued.bytes));
  await call.locator('#issue').click();
  await expect(call.locator('#issue')).toHaveText('Review & issue');
  const fresh=await pdfFile(app,call,'draft-search-fallback',call.locator('#export-pdf'));
  const search=text=>'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(text);
  assert.deepEqual(fresh.urls,[urls.mapsUrl,urls.basecampMapsUrl,search(addresses.parking),search(addresses.hospital)].sort());
  console.log('PASS genuine four-address URI annotations in every layout, safe search fallback, Email attachment PDFs and preserved issued bytes');
  console.log('Synthetic evidence:',out);
 }catch(error){
  console.error(error);
  for(const page of app.windows()){
   if(!/^(callsheet:|production-station:)/.test(page.url()))continue;
   const name=page.url().startsWith('callsheet:')?'call':'planning';
   await page.screenshot({path:path.join(out,'failure-'+name+'.png'),timeout:2100}).catch(()=>{});
   await page.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
  }
  throw error;
 }finally{
  const timer=setTimeout(()=>app.process().kill(),7000);
  try{await app.close();}catch{}finally{clearTimeout(timer);}
 }
}
run().catch(()=>{process.exitCode=1;});
