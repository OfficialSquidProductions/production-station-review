'use strict';

const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {PDFDocument,StandardFonts}=require('../../desk/web/vendor/pdf-lib/dist/pdf-lib.min.js');
const {env,executablePath,profile,version,windows}=require('./verify-target.cjs');

const output=path.resolve(process.env.STATION_VERIFY_PARITY_EVIDENCE||'../evidence/parity-'+process.platform);
const title='Fictional Signal Station';
const dayOne='2027-05-17',dayTwo='2027-05-18';
const ad='AD SIGNAL HANDOFF',department='SYNTHETIC CAMERA FILTER';
const locations=[
 ['address','mapsUrl','99 Fictional Station Road'],['parking','parkingMapsUrl','101 Fictional Parking Road'],
 ['basecampAddress','basecampMapsUrl','103 Fictional Basecamp Road'],['hospital','hospitalMapsUrl','105 Fictional Hospital Road']
].map(([field,link,value])=>[field,link,value,'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(value)]);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const saved=desk=>expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:18000});
const button=(call,name)=>call.locator('#modal').getByRole('button',{name,exact:true});
const shotLabels=desk=>desk.locator('#shot-list .shot-row-top > strong');
const shotDays=desk=>desk.locator('#shot-list .shot-day');

async function launch(){
 const app=await electron.launch({executablePath,env,timeout:35000});
 const desk=await app.firstWindow();
 desk.setDefaultTimeout(14000);
 const actual=await app.evaluate(({app,BrowserWindow})=>{
  BrowserWindow.getAllWindows()[0].setContentSize(1320,900);
  return {profile:app.getPath('userData'),version:app.getVersion()};
 });
 assert.deepEqual(actual,{profile,version});
 await saved(desk);
 await expect(desk.locator('[data-platform-label]')).toHaveText(windows?'Windows Version':'Mac Version');
 return {app,desk};
}

async function close(app){
 for(const page of app.windows())await page.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
 const timeout=setTimeout(()=>app.process().kill(),9000);
 try{await app.close();}finally{clearTimeout(timeout);}
}

async function route(app,desk,view){
 const link=desk.locator(`[data-call-view="${view}"]`);
 await link.click();
 await expect(link).toHaveAttribute('aria-current','page');
 const call=app.windows().find(page=>page.url().startsWith('callsheet:'));
 assert(call);
 call.setDefaultTimeout(14000);
 return call;
}

async function exportPDF(app,control,name){
 const file=path.join(output,name+'.pdf');
 await fs.rm(file,{force:true});
 await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},file);
 await control.click();
 await expect.poll(()=>fs.stat(file).then(s=>s.size).catch(()=>0),{timeout:24000}).toBeGreaterThan(500);
 return fs.readFile(file);
}

async function inspectPDF(call,bytes){
 const layout=await call.evaluate(async data=>{
  const {getDocument,GlobalWorkerOptions}=await import('./vendor/pdfjs/legacy/build/pdf.min.mjs');
  GlobalWorkerOptions.workerSrc='/vendor/pdfjs/legacy/build/pdf.worker.min.mjs';
  const task=getDocument({data:Uint8Array.fromBase64(data),isEvalSupported:false,useWasm:false});
  try{
   const pdf=await task.promise,pages=[];
   for(let n=1;n<=pdf.numPages;n++){
    const page=await pdf.getPage(n);
    const text=(await page.getTextContent()).items.filter(item=>item.str).map(item=>({
     text:item.str,x:Math.round(item.transform[4]),y:Math.round(item.transform[5])
    }));
    const links=(await page.getAnnotations()).flatMap(item=>item.url?[item.url]:[]);
    pages.push({box:page.view,text,links});
   }
   return pages;
  }finally{await task.destroy();}
 },bytes.toString('base64'));
 const text=layout.flatMap(page=>page.text.map(item=>item.text)).join(' ');
 assert(text.includes(ad)&&text.includes(department));
 assert(!text.includes('UNSCOPED BREAKDOWN COMMENT'));
 for(const [, ,address,url] of locations)assert(layout.some(page=>page.links.includes(url)),address);
 for(const page of layout)assert.deepEqual(page.box.map(Math.round),[0,0,595,842]);
 return layout;
}

async function checkReopen(app,desk,issuedHash){
 await expect(desk.locator('#production-title')).toHaveValue(title);
 await desk.locator('[data-view="shots"]').click();
 await desk.locator('#shot-day').selectOption('1');
 await expect(shotLabels(desk)).toHaveText(['1.1','2.1','2.2']);
 await expect(shotDays(desk)).toHaveText(['Day 2','Day 2','Day 2']);
 const revision=await route(app,desk,'revisions');
 const archive=await exportPDF(app,revision.locator('[data-revision-export]').first(),'archived-after-reopen');
 assert.equal(hash(archive),issuedHash);
}

async function run(){
 await fs.mkdir(output,{recursive:true});
 if(process.env.STATION_VERIFY_UPGRADE==='1'){
  const previous=JSON.parse(await fs.readFile(path.join(output,'summary.json'),'utf8'));
  const {app,desk}=await launch();
  try{await checkReopen(app,desk,previous.issuedSha256);}
  finally{await close(app);}
  console.log(`PASS installed upgrade ${previous.version} → ${version} preserved planning, shots and issued PDF SHA-256`);
  return;
 }
 const source=path.join(output,'screenplay.pdf');
 const fixture=await PDFDocument.create(),font=await fixture.embedFont(StandardFonts.Courier);
 const paper=fixture.addPage([612,792]);
 for(const [text,x,y] of [
  ['EXT. RADIO GARDEN - DAY',80,735],['The path approaches an antenna.',80,710],
  ['INT. SIGNAL ROOM - DAY',80,665],['A light flashes above the console.',80,640],
  ['ROWAN',270,615],['The receiver is ready.',185,592]
 ])paper.drawText(text,{x,y,font,size:12});
 await fs.writeFile(source,await fixture.save());
 let {app,desk}=await launch(),issuedSha256;
 try{
  await desk.locator('#new-open').click();
  await desk.locator('[data-field="modal-value"]').fill(title);
  await desk.locator('#modal-ok').click();
  await desk.locator('#import-open').click();
  await desk.locator('#import-file').setInputFiles(source);
  await desk.locator('#import-submit').click();
  await expect(desk.locator('#scene-picker option')).toHaveCount(2);
  const ids=await desk.locator('#scene-picker option').evaluateAll(options=>options.map(option=>option.value));
  for(const id of ids){
   await desk.locator('#scene-picker').selectOption(id);
   const location=desk.locator('[data-prop="6"]');
   await location.fill('Fictional Signal Stage');await location.press('Tab');await saved(desk);
  }
  const comments=desk.locator('[data-field="comments"]');
  await comments.fill('Camera: '+department+'\nUNSCOPED BREAKDOWN COMMENT');
  await comments.press('Tab');await saved(desk);
  await desk.screenshot({path:path.join(output,'breakdown.png')});
  const workspace=JSON.parse(await fs.readFile(path.join(profile,'planning','workspace.json'),'utf8'));
  const project=workspace.projects.find(project=>project.id===workspace.activeProject);
  assert.deepEqual(project.breakdowns.filter(scene=>scene.type==='scene').map(scene=>String(scene.scriptPage)),['1','1']);

  await desk.locator('[data-view="schedule"]').click();
  await desk.locator('.board-panel [data-action="calendar-settings"]').click();
  await desk.locator('[data-field="start-date"]').fill(dayOne);
  await desk.locator('#settings-submit').click();
  for(let i=0;i<2;i++)await desk.locator('.board-toolbar [data-action="add-day"]').click();
  for(const [index,id] of ids.entries()){
   await desk.locator('[data-view="workspace"]').click();
   await desk.locator('#scene-picker').selectOption(id);
   await desk.locator('#move-target').selectOption(index===0?'1':'0');
   await desk.locator('[data-action="move-scene"]').click();await saved(desk);
  }
  await desk.locator('[data-view="shots"]').click();
  for(const [index,number,description] of [[0,'1.1','Garden wide'],[1,'2.1','Console wide'],[1,'2.2','Receiver insert']]){
   await desk.locator('#add-scene').click();
   await desk.locator('#new-shot-scene').selectOption(ids[index]);
   await desk.locator('#new-shot-number').fill(number);
   await desk.locator('#new-shot-description').fill(description);
   await desk.locator('#new-shot-save').click();await expect(desk.locator('#modal')).toBeHidden();
  }
  const scene=desk.locator('#shot-scene'),shootDay=desk.locator('#shot-day');
  await scene.selectOption(ids[0]);await expect(shotLabels(desk)).toHaveText(['1.1']);
  await scene.selectOption(ids[1]);await expect(shotLabels(desk)).toHaveText(['2.1','2.2']);
  await scene.selectOption('all');await expect(shotLabels(desk)).toHaveText(['1.1','2.1','2.2']);
  await shootDay.selectOption('0');await expect(shotLabels(desk)).toHaveText(['2.1','2.2']);
  await expect(shotDays(desk)).toHaveText(['Day 1','Day 1']);
  await desk.screenshot({path:path.join(output,'day-one-shots.png')});
  await shootDay.selectOption('1');await expect(shotLabels(desk)).toHaveText(['1.1']);
  console.log('PASS shared screenplay page, both scene filters, both day filters and All Scenes');

  let call=await route(app,desk,'production');
  await call.evaluate(async locations=>{
   for(const [field,link,address,url] of locations)Object.assign(project.locations[0],{[field]:address,[link]:url});
   Object.assign(project.locations[0],{emergencyPhone:'555-0143',verified:true});
   project.defaults.generalCall='07:00';
   const actor=project.people.find(person=>person.character==='ROWAN'||person.name==='ROWAN');
   if(!actor)throw Error('Synthetic cast member missing after PDF import.');
   Object.assign(actor,{performer:'Fictional Performer',email:'rowan@example.invalid'});
   mark();await flush();
  },locations);
  call=await route(app,desk,'daily');
  await expect.poll(()=>call.evaluate(()=>day().date)).toBe(dayOne);
  await call.locator('[data-section="schedule"]').click();
  const note=call.getByRole('textbox',{name:'AD / call-sheet notes'});
  await note.fill(ad);await note.press('Tab');
  await expect(call.locator('#save-state')).toHaveText('Saved on this device');
  const firstLayout=await inspectPDF(call,await exportPDF(app,call.locator('#export-pdf'),'day-one-fresh'));
  await call.screenshot({path:path.join(output,'day-one-daily.png')});
  await call.locator('#issue').click();
  if(await call.locator('#ack-warnings').count())await call.locator('#ack-warnings').check();
  await button(call,'Issue revision').click();
  await expect(call.locator('#issue')).toHaveText('Create new draft',{timeout:20000});
  const issued=await exportPDF(app,call.locator('#export-pdf'),'day-one-issued');
  issuedSha256=hash(issued);

  await call.locator('#email-call-sheet').click();
  await expect(call.locator('#modal-body')).toContainText('1 Bcc recipient');
  const emailPDF=await exportPDF(app,button(call,'Export attachments…'),'email-issued');
  assert.deepEqual(emailPDF,issued);
  await app.evaluate(({dialog},directory)=>{
   dialog.showOpenDialog=async()=>({canceled:false,filePaths:[directory]});
  },output);
  const format=call.locator('#sheet-email-format');
  await format.selectOption('png');
  await button(call,'Export attachments…').click();
  const status=call.locator('#sheet-email-status');
  const pngSaved=status.filter({hasText:/^Attachments saved to .*?-pages-[\w-]+$/});
  const exportError=call.locator('#modal-error').filter({hasText:/\S/});
  await expect(pngSaved.or(exportError)).toBeVisible({timeout:25000});
  assert.equal(await call.locator('#modal-error').textContent(),'');
  const directory=(await status.textContent()).replace('Attachments saved to ','');
  const files=await fs.readdir(directory);
  assert.equal(files.length,firstLayout.length);
  for(const [index,file] of files.entries()){
   const png=await fs.readFile(path.join(directory,file));
   assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
   const [, ,width,height]=firstLayout[index].box;
   assert(Math.abs(png.readUInt32BE(16)-width*2)<=1);
   assert(Math.abs(png.readUInt32BE(20)-height*2)<=1);
  }
  if(!windows){
   const portable=await app.evaluate(async({},{file,base64})=>{
    const renderer=process.mainModule.require(file);
    return (await renderer.renderPNGs(Buffer.from(base64,'base64'))).map(page=>({
     png:page.subarray(0,8).toString('hex'),width:page.readUInt32BE(16),height:page.readUInt32BE(20)
    }));
   },{file:path.join(__dirname,'windows','pdf-pages.cjs'),base64:issued.toString('base64')});
   assert.equal(portable.length,files.length);
   for(const [index,page] of portable.entries()){
    const [, ,width,height]=firstLayout[index].box;
    assert.deepEqual(page,{png:'89504e470d0a1a0a',width:Math.ceil(width*2),height:Math.ceil(height*2)});
   }
   console.log('PASS portable PDF.js attachment renderer under packaged Electron on Mac');
  }
  if(windows&&process.env.STATION_TEST_MAIL!=='1'){
   await app.evaluate(({shell})=>{shell.openPath=async file=>{globalThis.fixtureDraft=file;return '';};});
   await format.selectOption('pdf');
   await button(call,'Open in mail app').click();
   await expect(status).toContainText('Opened the message');
   const mime=await fs.readFile(await app.evaluate(()=>globalThis.fixtureDraft),'utf8');
   assert.match(mime,/^X-Unsent: 1\r\n/);
   assert.match(mime,/\r\nBcc: rowan@example\.invalid\r\n/);
   assert.doesNotMatch(mime,/^(?:To|Cc):/mi);
   assert(mime.replaceAll('\r\n','').includes(issued.toString('base64')));
  }else if(process.env.STATION_TEST_MAIL==='1'){
   await format.selectOption('pdf');
   await button(call,windows?'Open in mail app':'Open in Apple Mail').click();
   console.log('Native mail handoff:',await status.innerText());
  }
  await call.locator('#modal-close').click();
  console.log('PASS clickable addresses and issued PDF/PNG email attachments');

  await call.locator('#next').click();
  await expect.poll(()=>call.evaluate(()=>day().date)).toBe(dayTwo);
  await call.locator('[data-section="schedule"]').click();
  await call.locator('[data-action="add-linked-scene"]').click();
  await call.getByRole('searchbox',{name:'Search scenes'}).fill('Signal Room');
  await call.locator('#schedule-scene-pick').selectOption(ids[1]);
  await expect(call.locator('#schedule-scene-review')).toContainText(/Day 0?1/);
  await button(call,'Move scene').click();await expect(call.locator('#modal')).toBeHidden();
  await expect(call.getByRole('textbox',{name:'AD / call-sheet notes'}).last()).toHaveValue(ad);
  const secondLayout=await inspectPDF(call,await exportPDF(app,call.locator('#export-pdf'),'day-two-fresh'));
  await call.screenshot({path:path.join(output,'day-two-daily.png')});
  await desk.locator('[data-view="shots"]').click();
  await shootDay.selectOption('0');await expect(shotLabels(desk)).toHaveCount(0);
  await shootDay.selectOption('1');await expect(shotLabels(desk)).toHaveText(['1.1','2.1','2.2']);
  await scene.selectOption(ids[1]);await expect(shotDays(desk)).toHaveText(['Day 2','Day 2']);
  await desk.screenshot({path:path.join(output,'day-two-shots.png')});
  const revision=await route(app,desk,'revisions');
  const archive=await exportPDF(app,revision.locator('[data-revision-export]').first(),'archived-after-move');
  assert.deepEqual(archive,issued);
  await fs.writeFile(path.join(output,'summary.json'),JSON.stringify({
   version,platform:process.platform,issuedSha256,firstLayout,secondLayout
  },null,2));
  console.log('PASS Daily Sheet move carries Scene 2 shots and AD notes, preserves department notes and issued PDF',issuedSha256);
 }finally{await close(app);}
 ({app,desk}=await launch());
 try{await checkReopen(app,desk,issuedSha256);console.log('PASS reopen and persistent planning, linked shots and archive');}
 finally{await close(app);}
}

run().catch(error=>{console.error(error);process.exitCode=1;});
