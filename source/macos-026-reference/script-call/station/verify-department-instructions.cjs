'use strict';
const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const version=require('./electron-builder.json').extraMetadata.version;
const binary=path.resolve('../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const out=path.resolve('../evidence',version,'department-instructions-'+Date.now());
const official='Synthetic Department Instructions '+Date.now();
const saved=page=>expect(page.locator('#save-state')).toHaveText('Saved on this device',{timeout:13000});
const preview=page=>page.locator('#preview canvas').evaluateAll(pages=>pages.map(node=>node.getAttribute('aria-label')).join(' '));
const row=(page,name)=>page.locator('[data-instruction-row]').filter({has:page.getByRole('textbox',{name:'Department for '+name,exact:true})});
const note=(page,name)=>row(page,name).locator('[data-instruction-note]');
const name=(page,initial)=>row(page,initial).locator('[data-instruction-name]');
async function route(app,desk,type){
 const button=desk.locator('[data-call-view="'+type+'"]');
 await button.click();await expect(button).toHaveAttribute('aria-current','page');
 const page=app.windows().find(item=>item.url().startsWith('callsheet:'));
 assert(page);page.setDefaultTimeout(11000);return page;
}
async function exportPDF(app,page,filename,button){
 const file=path.join(out,filename+'.pdf');
 await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},file);
 await button.click();
 await expect.poll(()=>fs.stat(file).then(stat=>stat.size).catch(()=>0),{timeout:22000}).toBeGreaterThan(500);
 return fs.readFile(file);
}
function pdfText(page,buffer){
 return page.evaluate(async bytes=>{
  const {getDocument,GlobalWorkerOptions}=await import('./vendor/pdfjs/legacy/build/pdf.min.mjs');
  GlobalWorkerOptions.workerSrc='/vendor/pdfjs/legacy/build/pdf.worker.min.mjs';
  const task=getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useWasm:false});
  try{
   const pdf=await task.promise,pages=[];
   for(let n=1;n<=pdf.numPages;n++)pages.push((await (await pdf.getPage(n)).getTextContent()).items.map(item=>item.str).join(' '));
   return pages.join('\n');
  }finally{await task.destroy();}
 },[...buffer]);
}
async function run(){
 await fs.mkdir(out,{recursive:true});
 const app=await electron.launch({executablePath:binary,env:{...process.env,STATION_QA_BACKGROUND:'1'},timeout:30000});
 try{
  const desk=await app.firstWindow();
  const meta=await app.evaluate(({app,BrowserWindow})=>({version:app.getVersion(),qa:app.getPath('userData').endsWith('Production Station QA '+app.getVersion()),visible:BrowserWindow.getAllWindows().some(w=>w.isVisible())}));
  assert(meta.version===version&&meta.qa&&!meta.visible);
  await expect(desk.locator('#save-status')).toHaveText('✓ Saved');
  await app.evaluate(({app})=>{
   globalThis.stationPrintTurns=[];
   app.on('web-contents-created',(_,contents)=>{
    const print=contents.printToPDF.bind(contents);
    contents.printToPDF=async options=>{
     if(contents.getURL().startsWith('data:text/html')){
      const data=await contents.executeJavaScript("Array.from(document.querySelectorAll('td.strip-time')).map(cell=>{const word=cell.textContent.split(' ')[0],range=document.createRange();range.setStart(cell.firstChild,0);range.setEnd(cell.firstChild,word.length);return {word,lines:range.getClientRects().length,advance:!!cell.closest('.advance-day'),fit:range.getBoundingClientRect().right<=cell.getBoundingClientRect().right};})");
      if(data.length)globalThis.stationPrintTurns.push(data);
     }
     return print(options);
    };
   });
  });
  await desk.locator('#new-open').click();await desk.locator('[data-field="modal-value"]').fill(official);await desk.locator('#modal-ok').click();
  await desk.locator('#import-open').click();
  await desk.locator('#paste-script').fill('INT. FIXTURE STAGE - DAY #1#\n\nA light rises.\n\nEXT. LOT - NIGHT #2#\n\nThe gate closes.\n\nEXT. FRONT LOT - EVENING #3#\n\nThe crew waits.');
  await desk.locator('#import-submit').click();await expect(desk.locator('#scene-picker option')).toHaveCount(3);
  const ids=await desk.locator('#scene-picker option').evaluateAll(nodes=>nodes.map(node=>node.value));
  const lines=[
   'SFPX: Fixture Fog Cue\nCAMERA: Fixture Camera Cue\nRoutine scene note',
   'COSTUME: Fixture Costume Cue\nVFX: Fixture VFX Cue',
   'SOUND: Separate Date Marker'
  ];
  for(const [index,id] of ids.entries()){
   await desk.locator('#scene-picker').selectOption(id);
   const location=desk.locator('[data-prop="6"]');
   await location.fill('Synthetic Stage');
   await location.press('Tab');
   const comments=desk.locator('[data-field="comments"]');
   await comments.fill(lines[index]);
   await comments.press('Tab');
   await expect(desk.locator('#save-status')).toHaveText('✓ Saved');
  }
  await desk.locator('#scene-picker').selectOption(ids[0]);
  await desk.locator('#extra-category').selectOption({label:'Animals'});
  await desk.locator('[data-action="extra-element"]').click();
  await desk.locator('[data-field="modal-value"]').fill('Fixture Puppet Tag');
  await desk.locator('#modal-ok').click();
  await desk.locator('[data-view="schedule"]').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await desk.locator('[data-view="workspace"]').click();
  for(const [index,id] of ids.entries()){
   await desk.locator('#scene-picker').selectOption(id);
   await desk.locator('#move-target').selectOption(index===2?'1':'0');
   await desk.locator('[data-action="move-scene"]').click();
  }
  const page=await route(app,desk,'production');
  await page.evaluate(async()=>{
   Object.assign(project.locations[0],{address:'31 Fiction Avenue',hospital:'41 Fiction Avenue',emergencyPhone:'555-0143',verified:true});
   project.defaults.generalCall='07:00';
   project.walkieChannels=[{channel:'4',department:'Fixture Radio'}];
   project.sheetDefaults.departmentNotes='SFX: Legacy Special Effects Cue\nUnassigned production reference';
   project.days[0].sheetOverrides.departmentNotes='Camera: Legacy Camera Cue\nProps\nScene 99: Stale Generated Marker\nUnassigned day reference';
   project.days[1].sheetOverrides.walkies='3 Historical Radio';
   mark();await flush();
  });
  await route(app,desk,'daily');
  await page.locator('[data-section="notes"]').click();
  const packet=await page.evaluate(()=>({day:day().label,scenes:project.scenes.map(scene=>[scene.number,scene.notes]),schedule:day().schedule.map(row=>row.sceneId)}));
  assert(packet.scenes.some(item=>item[1].includes('Fixture Fog Cue')),JSON.stringify(packet));
  assert(packet.schedule.includes(ids[0]),JSON.stringify(packet));
  const filter=page.getByRole('checkbox',{name:'Only display departments from Breakdown'});
  await expect(page.locator('[data-bind$=".walkies"]')).toHaveCount(0);
  await expect(note(page,'Special Effects')).toHaveValue(/Scene 1: Fixture Fog Cue\nLegacy Special Effects Cue/);
  await expect(note(page,'Visual Effects')).toHaveValue(/Scene 2: Fixture VFX Cue/);
  await expect(note(page,'Costume')).toHaveValue(/Scene 2: Fixture Costume Cue/);
  await expect(note(page,'Animals')).toHaveValue(/Scene 1: Fixture Puppet Tag/);
  await page.getByText('Earlier saved instructions',{exact:true}).click();
  await expect(page.getByRole('textbox',{name:'Saved daily instructions'})).toHaveValue(/Stale Generated Marker[\s\S]*Unassigned day reference/);
  await page.getByText('Earlier saved instructions',{exact:true}).click();
  const first=await exportPDF(app,page,'source-departments',page.locator('#export-pdf'));
  const base=(await pdfText(page,first)).replace(/\s+/g,' ');
  for(const token of ['Fixture Fog Cue','Fixture VFX Cue','Fixture Camera Cue','Legacy Camera Cue','Fixture Costume Cue','Fixture Puppet Tag','Fixture Radio']){
   assert.equal(base.split(token).length,2,token+(base.includes(token)?'':' missing from '+base.slice(0,3800)));
  }
  assert.doesNotMatch(base,/Separate Date Marker|Stale Generated Marker|Unassigned day reference|Routine scene note|SFPX/);
  const geometry=await app.evaluate(()=>globalThis.stationPrintTurns.at(-1));
  for(const [word,advance] of [['Day',false],['Night',false],['Evening',true]]){
   const cell=geometry.find(item=>item.word.toLowerCase()===word.toLowerCase()&&item.advance===advance);
   assert(cell&&cell.lines===1&&cell.fit,JSON.stringify(geometry));
  }

  await note(page,'Camera').fill('');
  await expect(note(page,'Camera')).toBeFocused();
  await row(page,'Special Effects').getByRole('button',{name:'Remove Special Effects instruction row'}).click();
  await page.getByRole('button',{name:'+ Add department',exact:true}).click();
  const newName=page.locator('[data-instruction-row^="local:"] [data-instruction-name]');
  await expect(newName).toBeFocused();
  await newName.fill('Custom Workshop');await newName.press('Enter');
  const long=Array.from({length:145},(_,i)=>'LongMarker '+String(i+1).padStart(3,'0')+' keep this fixture assembly note and preserve pagination.').join('\n');
  await note(page,'Custom Workshop').fill(long);
  await name(page,'Custom Workshop').fill('Custom Rigging');await name(page,'Custom Workshop').press('Enter');
  await filter.check();
  await expect(note(page,'Custom Rigging')).toHaveCount(0);
  await expect(note(page,'Camera')).toHaveValue('');
  await expect(note(page,'Transportation')).toHaveCount(0);
  await route(app,desk,'production');
  await route(app,desk,'daily');
  await page.locator('[data-section="notes"]').click();
  await expect(filter).toBeChecked();
  await filter.uncheck();
  await expect(note(page,'Custom Rigging')).toHaveValue(long);
  await expect(note(page,'Special Effects')).toHaveCount(0);
  const exported=await exportPDF(app,page,'long-departments',page.locator('#export-pdf'));
  const text=await pdfText(page,exported);
  for(const number of [1,32,64,96,112,145])assert(text.includes('LongMarker '+String(number).padStart(3,'0')),String(number));
  assert.doesNotMatch(text,/Fixture Camera Cue|Legacy Camera Cue|Fixture Fog Cue|Separate Date Marker/);

  await page.locator('#issue').click();
  await expect(page.locator('#modal')).toBeVisible();
  if(await page.locator('#ack-warnings').count())await page.locator('#ack-warnings').check();
  await page.getByRole('button',{name:'Issue revision',exact:true}).click();
  await expect(page.locator('#issue')).toHaveText('Create new draft',{timeout:25000});
  const issued=await exportPDF(app,page,'issued-departments',page.locator('#export-pdf'));
  await page.locator('#email-call-sheet').click();
  await expect(page.locator('#sheet-email-format')).toHaveValue('pdf');
  const attachment=await exportPDF(app,page,'issued-email',page.getByRole('button',{name:'Export attachments…',exact:true}));
  assert(attachment.equals(issued));await page.locator('#modal-close').click();

  await desk.locator('[data-view="workspace"]').click();
  await desk.locator('#scene-picker').selectOption(ids[0]);
  await desk.locator('[data-field="comments"]').fill(lines[0]+'\nVFX: Fresh Source VFX Cue');
  await desk.locator('[data-field="comments"]').press('Tab');
  await expect(desk.locator('#save-status')).toHaveText('✓ Saved');
  await desk.locator('#scene-picker').selectOption(ids[1]);
  await desk.locator('#move-target').selectOption('1');
  await desk.locator('[data-action="move-scene"]').click();
  await route(app,desk,'daily');await page.locator('[data-section="notes"]').click();
  await expect(page.locator('#issue')).toHaveText('Review & issue');
  await expect(note(page,'Visual Effects')).toHaveValue(/Fresh Source VFX Cue/);
  assert(!(await note(page,'Visual Effects').inputValue()).includes('Fixture VFX Cue'));
  await expect(note(page,'Camera')).toHaveValue('');
  await expect(note(page,'Special Effects')).toHaveCount(0);
  await expect(note(page,'Custom Rigging')).toHaveValue(long);
  await page.locator('#next').click();
  await expect(note(page,'Sound')).toHaveValue(/Separate Date Marker/);
  await expect(note(page,'Visual Effects')).toHaveValue(/Fixture VFX Cue/);
  await expect.poll(()=>preview(page),{timeout:24000}).toContain('Historical Radio');
  const revisions=await route(app,desk,'revisions');
  const archived=await exportPDF(app,revisions,'after-reschedule',revisions.locator('[data-revision-export]').first());
  assert(archived.equals(issued),'Issued PDF must retain the original bytes after source and schedule edits');
  const state=await page.evaluate(()=>api.request('get',{id:project.id}));
  assert.equal(state.project.days[1].sheetOverrides.walkies,'3 Historical Radio');
  assert.equal(state.project.walkieChannels[0].channel,'4');
  console.log('PASS packaged department rows, canonical aliases, scheduled scene isolation, legacy recovery, blank/removal/add/rename/filter, same-day source refresh, reschedule, long PDF and immutable email attachment; walkie precedence and Day/Night/Evening geometry.');
  console.log('Synthetic evidence:',out);
 }finally{
  for(const window of app.windows())if(window.url().startsWith('callsheet:'))await window.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
  const timer=setTimeout(()=>app.process().kill(),8000);
  try{await app.close();}finally{clearTimeout(timer);}
 }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
