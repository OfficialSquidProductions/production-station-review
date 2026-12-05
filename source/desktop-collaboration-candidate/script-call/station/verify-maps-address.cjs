'use strict';

const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');

const version=require('./electron-builder.json').extraMetadata.version;
const executablePath=path.resolve('../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const out=path.resolve('../evidence',version,'maps-address-'+Date.now());
const title='Synthetic Location Lookup '+Date.now();
const shortLandmark='https://maps.app.goo.gl/review-fixture';
const postal='101 Independence Ave SE, Washington, DC 20540';
const explicit='125 Scenario Road, Example, NY 10001';
const auxiliaries={parking:'126 Fixture Drive, Example, NY 10001',basecamp:'127 Fixture Lane, Example, NY 10001',hospital:'128 Fixture Street, Example, NY 10001'};
const retryShort='https://maps.app.goo.gl/review-fixture';
const retryPlace='https://www.google.com/maps/place/RetrySynthetic/data=!4m5!1s0xcc:0xdd!8m2!3d41!4d-71';
const firstCandidate='33 Renewed Road, Example, NY 10001',secondCandidate='34 Renewed Road, Example, NY 10001';
const mockShort='https://maps.app.goo.gl/review-fixture';
const mockPlace='https://www.google.com/maps/place/Synthetic/data=!4m5!1s0xaa:0xbb!8m2!3d40!4d-72';
const mockVenue='https://maps.google.com/?q=Station+Fixture+Venue';
const searchLink=value=>'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(value);
const closeTest=async app=>{
 const timer=setTimeout(()=>app.process().kill(),7000);
 try{await app.close();}catch{}finally{clearTimeout(timer);}
};
const saved=call=>expect(call.locator('#save-state')).toHaveText('Saved on this device',{timeout:12000});

async function launch(){
 const app=await electron.launch({executablePath,env:{...process.env,STATION_QA_BACKGROUND:'1'},timeout:30000});
 const desk=await app.firstWindow();
 desk.setDefaultTimeout(9000);
 const info=await app.evaluate(({app,BrowserWindow})=>({version:app.getVersion(),profile:app.getPath('userData'),visible:BrowserWindow.getAllWindows().some(win=>win.isVisible())}));
 assert(info.version===version&&info.profile.endsWith('Production Station QA '+version)&&!info.visible);
 await expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:15000});
 return {app,desk};
}
async function view(app,desk,name){
 const button=desk.locator(`[data-call-view="${name}"]`);
 await button.click();
 await expect(button).toHaveAttribute('aria-current','page');
 const call=app.windows().find(page=>page.url().startsWith('callsheet:'));
 assert(call);
 call.setDefaultTimeout(9000);
 return call;
}
const role=(card,kind='shoot')=>card.locator(`[data-location-role="${kind}"]`);
const maps=place=>place.locator('[data-map-link]');
const address=place=>place.locator('textarea');
const status=place=>place.locator('.coordinate-status');
const resolveButton=place=>place.locator('[data-map-resolve]');
async function pasteInput(input,value){
 await input.focus();
 await input.evaluate((node,text)=>{
  node.value=text;
  node.dispatchEvent(new InputEvent('input',{data:text,inputType:'insertFromPaste',bubbles:true}));
 },value);
}
async function createLocation(call,name){
 await call.locator('[data-action="add-location"]').click();
 const added=call.locator('[data-location-card]').last();
 const summary=added.locator('summary').first();
 if(!await added.evaluate(node=>node.open))await summary.click();
 await added.locator('[data-bind$=".name"]').fill(name);
 return added;
}
async function setupMockFetch(app){
 await app.evaluate((_,fixtures)=>{
  const real=globalThis.fetch;
  globalThis.stationMapFixture={started:0,released:0,retries:0};
  globalThis.fetch=async (url,options)=>{
   if(url===fixtures.short){
    globalThis.stationMapFixture.started++;
    await new Promise(resolve=>setTimeout(resolve,900));
    globalThis.stationMapFixture.released++;
    return new Response('',{status:302,headers:{location:fixtures.place}});
   }
   if(url===fixtures.place){
    const href='/maps/preview/place?pb='+encodeURIComponent('!1s0xaa:0xbb!2sSynthetic');
    return new Response(`<link rel="preload" as="fetch" href="${href}">`);
   }
   if(new URL(url).pathname==='/maps/preview/place'&&new URL(url).searchParams.get('pb')?.includes('0xaa:0xbb')){
    const place=Array(40).fill(null);
    place[2]=['14 Synthetic Road','Example, NY 10001'];place[10]='0xaa:0xbb';place[39]='14 Synthetic Road, Example, NY 10001';
    return new Response(")]}'\n"+JSON.stringify([null,null,null,null,null,null,place]));
   }
   if(url===fixtures.retry){
    const request=++globalThis.stationMapFixture.retries;
    return request>=3?new Response('',{status:503}):new Response('',{status:302,headers:{location:fixtures.retryPlace}});
   }
   if(url===fixtures.retryPlace){
    const href='/maps/preview/place?pb='+encodeURIComponent('!1s0xcc:0xdd!2sRetry');
    return new Response(`<link rel="preload" as="fetch" href="${href}">`);
   }
   if(new URL(url).pathname==='/maps/preview/place'&&new URL(url).searchParams.get('pb')?.includes('0xcc:0xdd')){
    const place=Array(40).fill(null),number=globalThis.stationMapFixture.retries===1?33:34;
    place[2]=[number+' Renewed Road','Example, NY 10001'];place[10]='0xcc:0xdd';place[39]=place[2].join(', ');
    return new Response(")]}'\n"+JSON.stringify([null,null,null,null,null,null,place]));
   }
   if(url===fixtures.venue)return new Response('<title>Synthetic Venue</title>');
   return real(url,options);
  };
 },{short:mockShort,place:mockPlace,venue:mockVenue,retry:retryShort,retryPlace});
}
const counters=app=>app.evaluate(()=>globalThis.stationMapFixture);

async function run(){
 await fs.mkdir(out,{recursive:true});
 let {app,desk}=await launch();
 try{
  const hide=desk.getByRole('button',{name:'Hide crash notification'});
  if(await hide.isVisible())await hide.click();
  await desk.locator('#new-open').click();
  await desk.locator('[data-field="modal-value"]').fill(title);
  await desk.locator('#modal-ok').click();
  await expect(desk.locator('#production-title')).toHaveValue(title);
  await desk.locator('#import-open').click();
  await desk.locator('#paste-script').fill('INT. PUBLIC EXAMPLE STAGE - DAY #1#\n\nFictional scene for location lookup.');
  await desk.locator('#import-submit').click();
  await expect(desk.locator('#scene-picker option')).toHaveCount(1);
  await desk.locator('[data-prop="6"]').fill('Public Landmark Fixture');
  await desk.locator('[data-view="schedule"]').click();
  await desk.locator('.board-panel [data-action="calendar-settings"]').click();
  await desk.locator('[data-field="start-date"]').fill('2026-11-30');
  await desk.locator('#settings-submit').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await desk.locator('[data-view="workspace"]').click();
  await desk.locator('#move-target').selectOption('0');
  await desk.locator('[data-action="move-scene"]').click();
  let call=await view(app,desk,'production');
  await call.locator('[data-master="locations"]').click();
  const direct=role(await createLocation(call,'Synthetic Direct Location'));
  await pasteInput(maps(direct),searchLink(explicit));
  await expect(address(direct)).toHaveValue(explicit);
  await expect(maps(direct)).toBeFocused();
  await expect(status(direct)).toContainText('Filled the address from the link');

  const live=call.locator('[data-location-card]').filter({hasText:'Public Landmark Fixture'});
  if(!await live.evaluate(node=>node.open))await live.locator('summary').first().click();
  await live.locator('.location-advanced summary').click();
  const latitude=live.locator('[data-bind$=".latitude"]'),longitude=live.locator('[data-bind$=".longitude"]');
  await latitude.fill('38.889');
  await longitude.fill('-77.002');
  await saved(call);
  // Simulate a previously saved short link whose address predates this update.
  const liveId=await live.getAttribute('data-location-card'),shooting=role(live);
  await call.evaluate(async ({id,url})=>{
   project.locations.find(location=>location.id===id).mapsUrl=url;
   mark();await flush();renderProduction();
  },{id:liveId,url:shortLandmark});
  await expect(address(shooting)).toHaveValue('');
  await resolveButton(shooting).click();
  await expect(address(shooting)).toHaveValue(postal,{timeout:17000});
  await expect(status(shooting)).toContainText('from the selected Google Maps place');
  await expect(latitude).toHaveValue('38.889');
  await expect(longitude).toHaveValue('-77.002');
  await saved(call);
  await call.screenshot({path:path.join(out,'public-landmark-address.png')});
  console.log('PASS new explicit link and existing live public selected-place short link, exact street/city/state/ZIP and unchanged manual coordinates');

  await setupMockFetch(app);
  for(const [kind,value] of Object.entries(auxiliaries)){
   const place=role(live,kind);
   await pasteInput(maps(place),searchLink(value));
   await expect(address(place)).toHaveValue(value);
   await expect(maps(place)).toBeFocused();
  }
  const parking=role(live,'parking');
  const manualParking='Hand-entered parking directions. Use the opposite gate.';
  await address(parking).fill(manualParking);
  await pasteInput(maps(parking),retryShort);
  await expect(parking.getByText('Resolved address: '+firstCandidate,{exact:true})).toBeVisible();
  await expect(address(parking)).toHaveValue(manualParking);
  await expect(maps(parking)).toBeFocused();
  // The test input dispatches the paste event; explicitly exercise the native
  // change notification that follows when focus leaves a pasted link.
  await maps(parking).evaluate(node=>node.dispatchEvent(new Event('change',{bubbles:true})));
  await maps(parking).press('Tab');
  await expect.poll(async()=>(await counters(app)).retries).toBe(1);
  await resolveButton(parking).click();
  await expect(parking.getByText('Resolved address: '+secondCandidate,{exact:true})).toBeVisible();
  await expect(address(parking)).toHaveValue(manualParking);
  await parking.getByRole('button',{name:'Replace address',exact:true}).click();
  await expect(address(parking)).toHaveValue(secondCandidate);
  await saved(call);
  await resolveButton(parking).click();
  await expect(status(parking)).toContainText('Existing address kept.');
  await expect(address(parking)).toHaveValue(secondCandidate);
  await expect(parking.getByRole('button',{name:'Replace address',exact:true})).toHaveCount(0);
  await expect.poll(async()=>(await counters(app)).retries).toBe(3);
  await call.locator('[data-master="general"]').click();
  await call.locator('[data-master="locations"]').click();
  await expect(address(parking)).toHaveValue(secondCandidate);
  assert.equal((await counters(app)).retries,3);
  const raw=await call.evaluate(async id=>{
   const state=await api.request('get',{id:project.id});
   return state.project.locations.find(location=>location.id===id);
  },liveId);
  assert.deepEqual([raw.address,raw.parking,raw.basecampAddress,raw.hospital],[postal,secondCandidate,auxiliaries.basecamp,auxiliaries.hospital]);
  assert.deepEqual([raw.latitude,raw.longitude,raw.parkingLatitude??null,raw.parkingLongitude??null],[38.889,-77.002,null,null]);
  console.log('PASS all four independently pasted roles, fresh same-link results, explicit replacement, failed retry preservation and no lookup on render');

  const stale=role(await createLocation(call,'Synthetic Stale Lookup'));
  await pasteInput(maps(stale),mockShort);
  await expect.poll(async()=>(await counters(app)).started).toBe(1);
  const manual='Hand-entered directions\nUse the side gate.';
  await address(stale).fill(manual);
  await expect.poll(async()=>(await counters(app)).released).toBe(1);
  await saved(call);
  await expect(address(stale)).toHaveValue(manual);
  await resolveButton(stale).click();
  await expect(status(stale)).toContainText('Existing address kept.',{timeout:6000});
  await expect(address(stale)).toHaveValue(manual);
  await address(stale).fill('');
  await resolveButton(stale).click();
  await expect.poll(async()=>(await counters(app)).started).toBe(3);
  await pasteInput(maps(stale),mockVenue);
  await expect(status(stale)).toContainText('Enter the address manually');
  await expect.poll(async()=>(await counters(app)).released).toBe(3);
  await expect(address(stale)).toHaveValue('');
  await expect(stale.getByRole('button',{name:'Replace address',exact:true})).toHaveCount(0);
  await expect(status(stale)).toContainText('Enter the address manually');
  console.log('PASS saved directions, delayed address/URL races, and editable fallback for unnumbered venue text');

  await view(app,desk,'daily');
  await call.locator('[data-section="logistics"]').click();
  for(const value of [postal,secondCandidate,auxiliaries.basecamp,auxiliaries.hospital])await expect(call.locator('#content')).toContainText(value);
  const preview=page=>page.locator('#preview canvas').evaluateAll(pages=>pages.map(canvas=>canvas.getAttribute('aria-label')).join(' '));
  for(const value of [postal,secondCandidate,auxiliaries.basecamp,auxiliaries.hospital])await expect.poll(()=>preview(call),{timeout:18000}).toContain(value);
  await app.close();
  ({app,desk}=await launch());
  await expect(desk.locator('#production-title')).toHaveValue(title);
  call=await view(app,desk,'daily');
  await call.locator('[data-section="logistics"]').click();
  await expect(call.locator('#content')).toContainText(postal);
  for(const value of [postal,secondCandidate,auxiliaries.basecamp,auxiliaries.hospital])await expect.poll(()=>preview(call),{timeout:18000}).toContain(value);
  console.log('PASS saved addresses for shooting, parking, basecamp and hospital all appear in the Daily Sheet preview after reopening');
  console.log('Synthetic evidence:',out);
 }catch(error){
  console.error(error);
  for(const page of app.windows()){
   const name=page.url().startsWith('callsheet:')?'call':'planning';
   await page.screenshot({path:path.join(out,'failure-'+name+'.png'),timeout:1600}).catch(()=>{});
   await page.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
  }
  throw error;
 }finally{await closeTest(app);}
}
run().catch(()=>{process.exitCode=1;});
