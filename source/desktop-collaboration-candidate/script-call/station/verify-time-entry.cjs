'use strict';

const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');

const version=require('./electron-builder.json').extraMetadata.version;
const executablePath=path.resolve('../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const out=path.resolve('../evidence',version,'time-entry-'+Date.now());
const title='Synthetic Clock Entry '+Date.now();
const saved=call=>expect(call.locator('#save-state')).toHaveText('Saved on this device',{timeout:12000});
const clock=(call,suffix)=>call.locator(`[data-clock-time$="${suffix}"]`);
const section=(call,name)=>call.locator(`[data-section="${name}"]`).click();
const preview=call=>call.locator('#preview canvas').evaluateAll(pages=>pages.map(node=>node.getAttribute('aria-label')).join(' '));
const errorFor=(call,suffix)=>call.locator(`[id^="time-error-"][id$=".${suffix}"]`);
async function open(){
 const app=await electron.launch({executablePath,env:{...process.env,STATION_QA_BACKGROUND:'1'},timeout:30000});
 const desk=await app.firstWindow();
 desk.setDefaultTimeout(9000);
 const settings=await app.evaluate(({app,BrowserWindow})=>({profile:app.getPath('userData'),version:app.getVersion(),shown:BrowserWindow.getAllWindows().some(w=>w.isVisible())}));
 assert(settings.version===version&&settings.profile.endsWith('Production Station QA '+version)&&!settings.shown);
 await expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:15000});
 return {app,desk};
}
async function show(desk,app,name){
 const link=desk.locator(`[data-call-view="${name}"]`);
 await link.click();
 await expect(link).toHaveAttribute('aria-current','page');
 const page=app.windows().find(win=>win.url().startsWith('callsheet:'));
 assert(page);
 page.setDefaultTimeout(9000);
 return page;
}
async function changeMode(desk,app,mode){
 const call=await show(desk,app,'settings');
 const radio=call.locator(`[name="time-display"][value="${mode}"]`);
 await radio.check();
 await expect(radio).toBeEnabled();
 await saved(call);
 await call.locator('#modal-close').click();
 return call;
}
async function typeTime(input,raw,formatted,key='Enter'){
 await input.fill(raw);
 await expect(input).toHaveValue(raw);
 await input.press(key);
 await expect(input).toHaveValue(formatted);
 await expect(input).toHaveAttribute('aria-invalid','false');
}
async function persisted(call){
 return call.evaluate(async()=>{
  const selected=day().id,state=await api.request('get',{id:project.id});
  return state.project.days.find(d=>d.id===selected);
 });
}
async function comparePDF(app,call){
 const target=path.join(out,'synthetic-draft.pdf');
 await app.evaluate(({dialog},target)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:target});},target);
 await call.locator('#export-pdf').click();
 await expect.poll(()=>fs.stat(target).then(stat=>stat.size).catch(()=>0),{timeout:18000}).toBeGreaterThan(500);
 const body=await fs.readFile(target);
 const text=await call.evaluate(async bytes=>{
  const {getDocument,GlobalWorkerOptions}=await import('./vendor/pdfjs/legacy/build/pdf.min.mjs');
  GlobalWorkerOptions.workerSrc='/vendor/pdfjs/legacy/build/pdf.worker.min.mjs';
  const task=getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useWasm:false});
  try {
   const pdf=await task.promise,pages=[];
   for(let number=1;number<=pdf.numPages;number++){
    const text=(await (await pdf.getPage(number)).getTextContent()).items.map(item=>item.str||'').join(' ');
    pages.push(`Page ${number} of ${pdf.numPages}. ${text}`);
   }
   return pages.join(' ');
  } finally{await task.destroy();}
 },[...body]);
 assert.match(text,/GENERAL CREW CALL\s+8:00 AM/);
 assert.match(text,/Courtesy Breakfast\s+12:00 AM/);
 assert.match(text,/Shooting Call\s+2:30 PM/);
 assert.match(text,/Lunch\s+12:00 PM/);
 assert.match(text,/Est\. Wrap\s+9:00 PM/);
 await expect.poll(()=>preview(call),{timeout:18000}).toBe(text);
}
async function run(){
 await fs.mkdir(out,{recursive:true});
 let {app,desk}=await open();
 try{
  const hide=desk.getByRole('button',{name:'Hide crash notification'});
  if(await hide.isVisible())await hide.click();
  await desk.locator('#new-open').click();
  await desk.locator('[data-field="modal-value"]').fill(title);
  await desk.locator('#modal-ok').click();
  await expect(desk.locator('#production-title')).toHaveValue(title);
  await desk.locator('[data-view="schedule"]').click();
  await desk.locator('.board-panel [data-action="calendar-settings"]').click();
  await desk.locator('[data-field="start-date"]').fill('2026-11-30');
  await desk.locator('#settings-submit').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  let call=await show(desk,app,'production');
  await call.locator('[data-master="crew"]').click();
  await call.locator('[data-action="add-crew"]').click();
  await call.locator('.master-card [data-bind$=".name"]').fill('Synthetic Lighting Crew');
  await saved(call);
  await changeMode(desk,app,'12');
  await show(desk,app,'daily');
  await call.locator('#next').click();
  await expect(call.locator('#heading')).toHaveText(/Day 02/);
  await section(call,'overview');

  const crew=()=>clock(call,'overrides.generalCall'),breakfast=()=>clock(call,'sheetOverrides.breakfast');
  const shoot=()=>clock(call,'sheetOverrides.shootingCall'),lunch=()=>clock(call,'overrides.meal'),wrap=()=>clock(call,'overrides.wrap');
  const inheritedDate=await call.locator('[data-bind$=".date"]').inputValue();
  const primary=await call.locator('[data-bind$=".overrides.primaryLocationId"]').inputValue();
  await typeTime(crew(),'8am','8:00 AM','Tab');
  await typeTime(wrap(),'9PM','9:00 PM');
  await expect(lunch()).toHaveValue('2:00 PM');
  await saved(call);
  const prior=await persisted(call);
  assert.equal(prior.lunchMode,'auto');
  await crew().press('Meta+a');
  await crew().press('Backspace');
  await expect(crew()).toHaveValue('');
  // Wait beyond the former per-keystroke save delay to catch an accidental clear.
  await new Promise(resolve=>setTimeout(resolve,650));
  await expect(call.locator('#save-state')).toHaveText('Saved on this device');
  assert.equal((await persisted(call)).overrides.generalCall,'08:00');
  await call.keyboard.type('2');
  await crew().press('Tab');
  await expect(crew()).toHaveAttribute('aria-invalid','true');
  await expect(errorFor(call,'overrides.generalCall')).toContainText('saved time is unchanged');
  assert.deepEqual(await persisted(call),prior);
  await crew().press('Escape');
  await expect(crew()).toHaveValue('8:00 AM');

  await lunch().fill('12:64pm');
  await lunch().press('Enter');
  await expect(lunch()).toHaveAttribute('aria-invalid','true');
  assert.deepEqual(await persisted(call),prior);
  await lunch().press('Escape');
  await expect(lunch()).toHaveValue('2:00 PM');
  await expect(call.locator('#lunch-hint')).toContainText('Automatic');
  await typeTime(breakfast(),'12am','12:00 AM','Tab');
  await typeTime(shoot(),'2pm','2:00 PM');
  await saved(call);
  await shoot().fill('2:30pm');
  await expect(shoot()).toHaveValue('2:30pm');
  await expect(shoot()).toBeFocused();
  assert.equal((await persisted(call)).sheetOverrides.shootingCall,'14:00');
  await shoot().press('Enter');
  await expect(shoot()).toHaveValue('2:30 PM');
  await expect(shoot()).toBeFocused();
  await typeTime(lunch(),'12pm','12:00 PM','Tab');
  await expect(call.locator('#lunch-hint')).toContainText('Manual');
  await saved(call);
  let dayState=await persisted(call);
  assert.deepEqual([dayState.overrides.generalCall,dayState.sheetOverrides.breakfast,dayState.sheetOverrides.shootingCall,
    dayState.overrides.meal,dayState.overrides.wrap],['08:00','00:00','14:30','12:00','21:00']);
  await expect(call.locator('[data-bind$=".date"]')).toHaveValue(inheritedDate);
  await expect(call.locator('[data-bind$=".overrides.primaryLocationId"]')).toHaveValue(primary);
  await comparePDF(app,call);
  await call.screenshot({path:path.join(out,'overview.png')});
  console.log('PASS all five Overview fields, shorthand and AM/PM boundaries, delayed commit, invalid/cancel safety, auto/manual lunch, and matching live/exported PDF');

  await section(call,'crew');
  await call.locator('input[data-attend]').check();
  await typeTime(clock(call,'calls.0.call'),'7:45PM','7:45 PM','Tab');
  await call.locator('[data-call-advanced] summary').click();
  await typeTime(clock(call,'calls.0.loseAt'),'12am','12:00 AM');
  await section(call,'background');
  await call.locator('[data-action="add-background"]').click();
  await typeTime(clock(call,'background.0.call'),'3pm','3:00 PM');
  await section(call,'schedule');
  await call.locator('[data-action="add-break"]').click();
  await typeTime(clock(call,'schedule.0.start'),'10:15am','10:15 AM','Tab');
  const durationField=call.locator('[data-bind$=".schedule.0.duration"]');
  await expect(durationField).toHaveAttribute('type','number');
  await durationField.fill('35');
  await section(call,'weather');
  await call.locator('[data-action="solar-edit"]').click();
  await call.locator('#solar-use-sunrise').check();
  await call.locator('#solar-time-sunrise').fill('7am');
  await call.getByRole('button',{name:'Save solar times'}).click();
  await expect(call.locator('#modal')).toBeHidden();
  await call.locator('[data-action="solar-edit"]').click();
  await expect(call.locator('#solar-time-sunrise')).toHaveValue('7:00 AM');
  await call.locator('#modal-close').click();
  await section(call,'overview');
  await show(desk,app,'production');
  await call.locator('[data-master="general"]').click();
  await typeTime(clock(call,'defaults.generalCall'),'6 am','6:00 AM');
  await show(desk,app,'daily');
  await section(call,'overview');
  await typeTime(breakfast(),'','');
  await saved(call);
  assert(Object.hasOwn((await persisted(call)).sheetOverrides,'breakfast'));
  assert.equal((await persisted(call)).sheetOverrides.breakfast,'');
  await typeTime(breakfast(),'12am','12:00 AM');
  await saved(call);
  console.log('PASS shared Production Info, crew call/release, background, break and solar editors, untouched duration behavior and intentional blank override');

  await app.close();
  ({app,desk}=await open());
  await expect(desk.locator('#production-title')).toHaveValue(title);
  call=await show(desk,app,'daily');
  await expect(call.locator('#heading')).toHaveText(/Day 02/);
  await section(call,'overview');
  await expect(crew()).toHaveValue('8:00 AM');
  await expect(breakfast()).toHaveValue('12:00 AM');
  await expect(shoot()).toHaveValue('2:30 PM');
  await expect(lunch()).toHaveValue('12:00 PM');
  await expect(wrap()).toHaveValue('9:00 PM');
  dayState=await persisted(call);
  assert.equal(dayState.calls[0].call,'19:45');
  assert.equal(dayState.calls[0].loseAt,'00:00');
  assert.equal(dayState.background[0].call,'15:00');
  assert.equal(dayState.schedule[0].start,'10:15');
  assert.equal(dayState.schedule[0].duration,35);
  await changeMode(desk,app,'24');
  await expect(crew()).toHaveValue('08:00');
  await expect(breakfast()).toHaveValue('00:00');
  await expect(shoot()).toHaveValue('14:30');
  await expect(lunch()).toHaveValue('12:00');
  await expect(wrap()).toHaveValue('21:00');
  await shoot().fill('2pm');
  await shoot().press('Enter');
  await expect(shoot()).toHaveAttribute('aria-invalid','true');
  assert.deepEqual(await persisted(call),dayState);
  await shoot().press('Escape');
  await typeTime(shoot(),'6:05','06:05');
  await saved(call);
  assert.equal((await persisted(call)).sheetOverrides.shootingCall,'06:05');
  await expect.poll(()=>preview(call),{timeout:18000}).toMatch(/Shooting Call\s+06:05/);
  console.log('PASS reopening, canonical times preserved across mode changes, and 24-hour parsing and PDF display');
  console.log('Synthetic evidence:',out);
 }catch(error){
  console.error(error);
  for(const page of app.windows()){
   const name=page.url().startsWith('callsheet:')?'call':'planning';
   await page.screenshot({path:path.join(out,'failure-'+name+'.png'),timeout:1700}).catch(()=>{});
   await page.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
  }
  throw error;
 }finally{
  const timer=setTimeout(()=>app.process().kill(),6500);
  try{await app.close();}catch{}finally{clearTimeout(timer);}
 }
}
run().catch(()=>{process.exitCode=1;});
