'use strict';

const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');

const version=process.env.STATION_QA_VERSION||require('./electron-builder.json').extraMetadata.version;
const executablePath=path.resolve(process.env.STATION_QA_BINARY||'../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const out=path.resolve('../evidence','cast-release-'+Date.now());
const title='Fictional Cast Release '+Date.now();
let profile;
const date='2026-12-02', actor='Fictional Release Performer';
const saved=call=>expect(call.locator('#save-state')).toHaveText('Saved on this device',{timeout:12000});
const clock=(call,suffix)=>call.locator(`[data-clock-time$="${suffix}"]`);
const section=(call,name)=>call.locator(`[data-section="${name}"]`).click();
const preview=call=>call.locator('#preview canvas').evaluateAll(pages=>pages.map(node=>node.getAttribute('aria-label')).join(' '));
const persisted=call=>call.evaluate(async()=>{
 const selected=day().id,state=await api.request('get',{id:project.id});
 return state.project.days.find(d=>d.id===selected);
});
async function open(){
 profile??=await fs.mkdtemp(path.join(os.tmpdir(),'station-cast-release-qa-'));
 const app=await electron.launch({executablePath,env:{...process.env,STATION_QA_PROFILE:profile,STATION_QA_BACKGROUND:'1'},timeout:30000});
 const desk=await app.firstWindow();
 desk.setDefaultTimeout(9000);
 const settings=await app.evaluate(({app,BrowserWindow})=>({profile:app.getPath('userData'),version:app.getVersion(),shown:BrowserWindow.getAllWindows().some(w=>w.isVisible())}));
 assert(settings.version===version&&path.resolve(settings.profile)===path.resolve(profile)&&!settings.shown);
 await expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:15000});
 return {app,desk};
}
async function show(desk,app,name){
 const link=desk.locator(`[data-call-view="${name}"]`);
 await link.click();
 await expect(link).toHaveAttribute('aria-current','page');
 const page=app.windows().find(win=>win.url().startsWith('callsheet:'));
 assert(page);page.setDefaultTimeout(9000);
 return page;
}
async function enter(input,value){await input.fill(value);await input.press('Enter');await expect(input).toHaveAttribute('aria-invalid','false');}
async function availability(desk,app,state,windows=[]){
 const call=await show(desk,app,'production');
 await call.locator('[data-master="cast"]').click();
 await call.locator('[data-action="availability-cast"]').click();
 const jump=call.locator('#availability-jump');
 await jump.fill('12/02/2026');await jump.press('Enter');
 await call.locator(`[data-av-person][data-av-date="${date}"]`).click();
 await call.locator('#availability-state').selectOption(state);
 if(state==='windows') for (const [i,[start,end]] of windows.entries()){
  if(i)await call.locator('#availability-add-window').click();
  await call.locator('[data-av-start]').nth(i).fill(start);
  await call.locator('[data-av-end]').nth(i).fill(end);
 }
 await call.locator('#availability-cell-save').click();
 await expect(call.locator('#availability-editor')).toBeHidden();
 await call.locator('#modal-close').click();
}
async function castSection(desk,app){
 const call=await show(desk,app,'daily');
 await section(call,'cast');
 const advance=call.locator('[data-call-advanced]');
 if(await advance.count() && await advance.getAttribute('open')===null)await advance.locator('summary').click();
 return call;
}
async function assertLose(call,value,note){
 await expect(call.locator('[data-cast-release]')).toHaveValue(value);
 await expect(call.locator('[data-cast-release-note]')).toContainText(note);
}
async function renderMatches(call,time){
 const expr=new RegExp(actor+'[^\\n]{0,160}'+time+String.raw`\b`);
 await expect.poll(()=>preview(call),{timeout:18000}).toMatch(expr);
}
async function exportPDF(app,call,filename){
 const target=path.join(out,filename);
 await app.evaluate(({dialog},target)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:target});},target);
 await call.locator('#export-pdf').click();
 await expect.poll(()=>fs.stat(target).then(s=>s.size).catch(()=>0),{timeout:18000}).toBeGreaterThan(500);
 const body=await fs.readFile(target);
 assert(body.subarray(0,5).equals(Buffer.from('%PDF-')));
 return call.evaluate(async bytes=>{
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
  }finally{await task.destroy();}
 },[...body]);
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
  await desk.locator('[data-field="start-date"]').fill(date);
  await desk.locator('#settings-submit').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await desk.locator('[data-view="workspace"]').click();
  await desk.locator('#import-open').click();
  await desk.locator('#paste-script').fill('INT. STUDIO - DAY #1#\n\nROWAN\nThe release time is synthetic.');
  await desk.locator('#import-submit').click();
  await expect(desk.locator('#scene-picker option')).toHaveCount(1);
  await desk.locator('#move-target').selectOption('0');
  await desk.locator('[data-action="move-scene"]').click();
  let call=await show(desk,app,'production');
  await call.locator('[data-master="cast"]').click();
  await call.locator('.master-card').filter({hasText:'ROWAN'}).locator('[data-bind$=".name"]').fill(actor);
  await saved(call);
  await availability(desk,app,'all-day');
  call=await show(desk,app,'layout');
  await call.locator('#layout-preset').selectOption('gcasper');
  await saved(call);
  call=await show(desk,app,'daily');
  await section(call,'overview');
  await enter(clock(call,'overrides.generalCall'),'08:00');
  await enter(clock(call,'overrides.wrap'),'20:00');
  await section(call,'cast');
  await call.locator('input[data-attend]').check();
  await enter(clock(call,'calls.0.call'),'09:00');
  await call.locator('[data-call-advanced] summary').click();
  await assertLose(call,'20:00','estimated wrap');
  await saved(call);
  assert.equal((await persisted(call)).calls[0].loseAt||'','');
  await renderMatches(call,'20:00');
  console.log('PASS all-day availability uses estimated wrap in Advanced and rendered cast row, without persisting an override');
  await section(call,'overview');
  await enter(clock(call,'overrides.wrap'),'');
  await section(call,'cast');
  await assertLose(call,'','Leave blank');
  await section(call,'overview');
  await enter(clock(call,'overrides.wrap'),'20:00');
  await saved(call);
  await availability(desk,app,'windows',[['08:00','12:00'],['13:00','22:00']]);
  call=await castSection(desk,app);
  await assertLose(call,'12:00','end of availability');
  await renderMatches(call,'12:00');
  await enter(call.locator('[data-cast-release]'),'16:37');
  await assertLose(call,'16:37','Manual release');
  await saved(call);
  assert.equal((await persisted(call)).calls[0].loseAt,'16:37');
  await renderMatches(call,'16:37');
  const pdf=await exportPDF(app,call,'manual.pdf');
  assert.match(pdf,/LOSE\s*@/);
  assert.match(pdf,new RegExp(actor+'[^\\n]{0,160}16:37'+String.raw`\b`));
  await expect.poll(()=>preview(call),{timeout:18000}).toBe(pdf);
  await enter(call.locator('[data-cast-release]'),'');
  await assertLose(call,'12:00','end of availability');
  await saved(call);
  assert.equal((await persisted(call)).calls[0].loseAt,'');
  await renderMatches(call,'12:00');
  const auto=await exportPDF(app,call,'automatic.pdf');
  assert.match(auto,new RegExp(actor+'[^\\n]{0,160}12:00'+String.raw`\b`));
  assert.doesNotMatch(auto,/16:37/);
  await expect.poll(()=>preview(call),{timeout:18000}).toBe(auto);
  console.log('PASS blank when wrap is unset, split-window cap, manual override, clear to automatic, matching G-Casper LOSE @ PDF and preview');
  await app.close();
  ({app,desk}=await open());
  await expect(desk.locator('#production-title')).toHaveValue(title);
  call=await castSection(desk,app);
  await assertLose(call,'12:00','end of availability');
  await renderMatches(call,'12:00');
  console.log('PASS reopened isolated packaged app with the correct automatic release and no saved manual override');
 }finally{await app.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
