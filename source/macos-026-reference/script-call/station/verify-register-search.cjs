'use strict';

const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict');
const path=require('node:path');

const version=require('./electron-builder.json').extraMetadata.version;
const executablePath=path.resolve('../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const title='Synthetic Register '+Date.now();
const saved=call=>expect(call.locator('#save-state')).toHaveText('Saved on this device');
const tab=(call,name)=>call.locator(`[data-master="${name}"]`).click();
const open=card=>card.evaluate(node=>node.open);
const query=(call,type)=>call.getByRole('searchbox',{name:'Search '+type,exact:true});
const filtered=call=>call.locator('#roster-list > details:visible > summary');
const read=call=>call.evaluate(async()=>api.request('get',{id:project.id}));
const lookups=app=>app.evaluate(()=>globalThis.stationRegisterMapLookups);

async function production(app,desk){
 const button=desk.locator('[data-call-view="production"]');
 await button.click();
 await expect(button).toHaveAttribute('aria-current','page');
 const call=app.windows().find(win=>win.url().startsWith('callsheet:'));
 assert(call);
 call.setDefaultTimeout(10000);
 return call;
}
async function newSceneFixture(desk){
 await desk.locator('[data-view="workspace"]').click();
 await desk.locator('#import-open').click();
 await desk.locator('#paste-script').fill('INT. CLOCK LOFT - DAY #1#\n\nThe fictional clock ticks.\n\nEXT. FOG DOCK - NIGHT #2A#\n\nA fictional buoy swings.\n\nINT. TUNNEL - DAY #10#\n\nA light glows.');
 await desk.locator('#import-submit').click();
 await expect(desk.locator('#scene-picker option')).toHaveCount(3);
 const ids=await desk.locator('#scene-picker option').evaluateAll(options=>options.map(o=>o.value));
 for(const [index,location,note] of [[0,'Boreal Studios','Calibration of a prop clock'],[1,'Harbor Set','A silver signal lamp flashes']]){
  await desk.locator('#scene-picker').selectOption(ids[index]);
  await desk.locator('[data-prop="6"]').fill(location);
  await desk.locator('[data-field="description"]').fill(note);
 }
 await desk.locator('[data-view="schedule"]').click();
 await desk.locator('.board-toolbar [data-action="add-day"]').click();
 await desk.locator('[data-view="workspace"]').click();
 await desk.locator('#scene-picker').selectOption(ids[1]);
 await desk.locator('#move-target').selectOption('0');
 await desk.locator('[data-action="move-scene"]').click();
 await desk.locator('[data-view="shots"]').click();
 await desk.locator('#add-scene').click();
 await desk.locator('#new-shot-scene').selectOption(ids[1]);
 await desk.locator('#new-shot-description').fill('Synthetic fog dock tracking shot');
 await desk.locator('#new-shot-save').click();
 await expect(desk.locator('#modal')).toBeHidden();
 return ids;
}
async function run(){
 const app=await electron.launch({executablePath,env:{...process.env,STATION_QA_BACKGROUND:'1'},timeout:30000});
 try{
  await app.evaluate(()=>{
   const fetch=globalThis.fetch;
   globalThis.stationRegisterMapLookups=0;
   globalThis.fetch=async(input,options)=>{
    if(new URL(input).hostname==='maps.app.goo.gl'){
     globalThis.stationRegisterMapLookups++;
     return new Response('',{status:503});
    }
    return fetch(input,options);
   };
  });
  const desk=await app.firstWindow();
  const info=await app.evaluate(({app,BrowserWindow})=>({version:app.getVersion(),profile:app.getPath('userData'),visible:BrowserWindow.getAllWindows().some(win=>win.isVisible())}));
  assert(info.version===version&&info.profile.endsWith('Production Station QA '+version)&&!info.visible);
  await expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:15000});
  const hide=desk.getByRole('button',{name:'Hide crash notification'});
  if(await hide.isVisible())await hide.click();
  await desk.locator('#new-open').click();
  await desk.locator('[data-field="modal-value"]').fill(title);
  await desk.locator('#modal-ok').click();

  const call=await production(app,desk),status=call.locator('#roster-status');
  await tab(call,'locations');
  await expect(query(call,'locations')).toBeVisible();
  await expect(status).toHaveText('No locations.');
  await tab(call,'scenes');
  await expect(query(call,'scenes')).toBeVisible();
  await expect(status).toHaveText('No scenes.');
  const ids=await newSceneFixture(desk);
  await production(app,desk);
  await tab(call,'locations');

  const boreal=call.locator('[data-location-card]').filter({has:call.locator('summary').getByText('Boreal Studios',{exact:true})});
  const harbor=call.locator('[data-location-card]').filter({has:call.locator('summary').getByText('Harbor Set',{exact:true})});
  const locationSearch=query(call,'locations');
  await expect(locationSearch).toHaveAttribute('aria-controls','roster-list');
  await expect(filtered(call)).toHaveText(['Boreal Studios','Harbor Set']);
  const borealId=await boreal.getAttribute('data-location-card');
  await call.evaluate(async id=>{
   Object.assign(project.locations.find(location=>location.id===id),{
    address:'11 Fictional Oak Road, Example',
    parking:'12 Fictional Cedar Circle, Example',
    basecampAddress:'13 Fictional Spruce Lane, Example',
    hospital:'14 Fictional Aspen Garden, Example',
    mapsUrl:'https://maps.app.goo.gl/review-fixture',
    parkingMapsUrl:'https://maps.app.goo.gl/review-fixture',
    basecampMapsUrl:'https://maps.app.goo.gl/review-fixture',
    hospitalMapsUrl:'https://maps.app.goo.gl/review-fixture'
   });
   mark();await flush();renderProduction();
  },borealId);
  await boreal.locator(':scope>summary').click();
  const advanced=boreal.locator('.location-advanced');
  await advanced.locator(':scope>summary').click();
  const before=await read(call);
  assert.deepEqual(before.project.days[0].schedule.map(row=>row.sceneId),[ids[1]]);
  assert.equal(before.project.scenes.find(scene=>scene.id===ids[1]).shots.length,1);
  for(const [search,names] of [
   ['BOREAL',['Boreal Studios']],['OAK road',['Boreal Studios']],['cedAR',['Boreal Studios']],
   ['spruCE',['Boreal Studios']],['asPEN garden',['Boreal Studios']],['harbor',['Harbor Set']],['Unmatched',[]]
  ]){
   await locationSearch.fill(search);
   await expect(locationSearch).toBeFocused();
   await expect(filtered(call)).toHaveText(names);
  }
  await expect(status).toHaveText('No matching locations.');
  await locationSearch.press('Tab');
  const clearLocation=call.getByRole('button',{name:'Clear locations search'});
  await expect(clearLocation).toBeFocused();
  await clearLocation.press('Enter');
  await expect(locationSearch).toBeFocused();
  await expect(filtered(call)).toHaveText(['Boreal Studios','Harbor Set']);
  assert(await open(boreal)&&await open(advanced)&&!(await open(harbor)));
  await locationSearch.fill('harbor');

  await tab(call,'scenes');
  const sceneSearch=query(call,'scenes'),fog=call.locator(`[data-scene-card="${ids[1]}"]`);
  await expect(sceneSearch).toHaveValue('');
  await expect(filtered(call)).toHaveText([/^1 .*CLOCK LOFT/,/^2A .*FOG DOCK/,/^10 .*TUNNEL/]);
  await fog.locator(':scope>summary').click();
  for(const search of ['2a','Fog DocK','SiLvEr lamp','NIGHT','Harbor SET']){
   await sceneSearch.fill(search);
   await expect(sceneSearch).toBeFocused();
   await expect(filtered(call)).toHaveText([/^2A .*FOG DOCK/]);
  }
  await sceneSearch.fill('not a scene');
  await expect(filtered(call)).toHaveCount(0);
  await expect(status).toHaveText('No matching scenes.');
  await sceneSearch.press('Escape');
  await expect(sceneSearch).toBeFocused();
  await expect(filtered(call)).toHaveCount(3);
  assert(await open(fog));
  await sceneSearch.fill('silver lamp');
  await tab(call,'locations');
  await expect(locationSearch).toHaveValue('harbor');
  await tab(call,'scenes');
  await expect(sceneSearch).toHaveValue('silver lamp');
  assert(await open(fog));
  assert.deepEqual(await read(call),before);
  assert.equal(await lookups(app),0);
  console.log('PASS four address fields, scene number/heading/synopsis/day-night/location, accessible Clear and Escape, empty states, independent queries, normal order, open and advanced cards, zero Google Maps requests, and identical saved schedule/shot records after filtering');

  await tab(call,'locations');
  await locationSearch.fill('cedar');
  const parking=boreal.locator('[data-bind$=".parking"]');
  await parking.fill('12 Fictional Juniper Walk, Example');
  await expect(parking).toBeFocused();
  await expect(boreal).toBeVisible();
  await locationSearch.focus();
  await expect(status).toHaveText('No matching locations.');
  await locationSearch.fill('JUNIPER');
  await expect(filtered(call)).toHaveText(['Boreal Studios']);
  await saved(call);
  await call.getByRole('button',{name:'+ Add location',exact:true}).click();
  await expect(locationSearch).toHaveValue('');
  const newName=call.locator('[data-location-card]').last().locator('[data-bind$=".name"]');
  await expect(newName).toBeFocused();
  await newName.fill('Synthetic Spare Lot');
  await saved(call);
  await locationSearch.fill('spare lot');
  await expect(filtered(call)).toHaveText(['Synthetic Spare Lot']);
  await call.locator('[data-location-card]:visible [data-record-delete]').click();
  await call.locator('#modal').getByRole('button',{name:'Delete Location',exact:true}).click();
  await expect(status).toHaveText('No matching locations.');
  await call.getByRole('button',{name:'Deleted locations (1)',exact:true}).click();
  await call.getByRole('button',{name:'Restore Synthetic Spare Lot',exact:true}).click();
  await expect(filtered(call)).toHaveText(['Synthetic Spare Lot']);

  await desk.locator('[data-view="workspace"]').click();
  await desk.locator('#add-scene').click();
  await desk.locator('[data-field="modal-value"]').fill('20B');
  await desk.locator('#modal-ok').click();
  await expect(desk.locator('#scene-picker option')).toHaveCount(4);
  await production(app,desk);
  await tab(call,'scenes');
  await expect(sceneSearch).toHaveValue('silver lamp');
  await expect(filtered(call)).toHaveText([/^2A .*FOG DOCK/]);
  await sceneSearch.fill('20b');
  await expect(filtered(call)).toHaveText([/^20B .*UNTITLED SET/]);
  const after=await read(call);
  assert.deepEqual(after.project.days[0].schedule,before.project.days[0].schedule);
  assert.deepEqual(after.project.scenes.find(scene=>scene.id===ids[1]).shots,before.project.scenes.find(scene=>scene.id===ids[1]).shots);
  assert.equal(after.project.locations.find(location=>location.id===borealId).parking,'12 Fictional Juniper Walk, Example');
  assert.equal(await lookups(app),0);
  console.log('PASS address edits stay in focus and persist, location add/delete/restore, scene adds through linked Planning, and no change to shooting schedule or shot assignment');
 }finally{
  for(const win of app.windows())if(win.url().startsWith('callsheet:'))await win.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
  const timer=setTimeout(()=>app.process().kill(),7000);
  try{await app.close();}finally{clearTimeout(timer);}
 }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
