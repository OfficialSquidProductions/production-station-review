'use strict';
const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const version=require('./electron-builder.json').extraMetadata.version;
const binary=path.resolve('../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const out=path.resolve('../evidence',version,'schedule-placement-'+Date.now());
const official='Synthetic Schedule Placement '+Date.now();
const saved=page=>expect(page.locator('#save-state')).toHaveText('Saved on this device',{timeout:13000});
const preview=page=>page.locator('#preview canvas').evaluateAll(pages=>pages.map(node=>node.getAttribute('aria-label')).join(' '));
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
  assert.deepEqual(meta,{version,qa:true,visible:false});
  await expect(desk.locator('#save-status')).toHaveText('✓ Saved');
  await app.evaluate(({app})=>{
   globalThis.printedRows=[];
   app.on('web-contents-created',(_,contents)=>{
    const print=contents.printToPDF.bind(contents);
    contents.printToPDF=async options=>{
     if(contents.getURL().startsWith('data:text/html')){
      const rows=await contents.executeJavaScript("Array.from(document.querySelectorAll('tr')).map(row=>Array.from(row.cells,cell=>cell.textContent));");
      globalThis.printedRows.push(rows);
     }
     return print(options);
    };
   });
  });
  await desk.locator('#new-open').click();await desk.locator('[data-field="modal-value"]').fill(official);await desk.locator('#modal-ok').click();
  await desk.locator('#import-open').click();
  await desk.locator('#paste-script').fill('INT. LAB - DAY #1#\n\nA lantern glows.\n\nEXT. AIRLOCK - NIGHT #2A#\n\nThe gate closes.\n\nEXT. COURTYARD - DAY #4#\n\nThe crew waits.');
  await desk.locator('#import-submit').click();await expect(desk.locator('#scene-picker option')).toHaveCount(3);
  const ids=await desk.locator('#scene-picker option').evaluateAll(nodes=>nodes.map(node=>node.value));
  for(const [index,id] of ids.entries()){
   await desk.locator('#scene-picker').selectOption(id);
   const location=desk.locator('[data-prop="6"]');
   await location.fill('Synthetic Stage');await location.press('Tab');
   if(index===1){
    const comments=desk.locator('[data-field="comments"]');
    await comments.fill('Camera: MAIN CAMERA CUE\nMAIN EXCLUDED NOTE');await comments.press('Tab');
   }
   await expect(desk.locator('#save-status')).toHaveText('✓ Saved');
  }
  await desk.locator('[data-view="schedule"]').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  async function deskPlace(id,dayPosition){
   await desk.locator('[data-view="workspace"]').click();
   await desk.locator('#scene-picker').selectOption(id);
   await desk.locator('#move-target').selectOption(dayPosition);
   await desk.locator('[data-action="move-scene"]').click();
   await expect(desk.locator('#save-status')).toHaveText('✓ Saved');
  }
  await deskPlace(ids[0],'0');await deskPlace(ids[2],'1');
  const page=await route(app,desk,'production');
  await page.evaluate(async()=>{
   Object.assign(project.locations[0],{address:'31 Fiction Avenue',hospital:'41 Fiction Avenue',emergencyPhone:'555-0143',verified:true});
   project.defaults.generalCall='07:00';
   mark();await flush();
  });
  const read=()=>page.evaluate(()=>api.request('get',{id:project.id}));
  const initial=await read(),[first,last]=initial.project.days.map(day=>day.id);
  const selected=()=>page.evaluate(()=>day().id);
  const rowBy=(state,dayId,sceneId)=>state.project.days.find(day=>day.id===dayId).schedule.find(row=>row.sceneId===sceneId);
  const card=rowId=>page.locator('[data-schedule-row="'+rowId+'"]');
  const schedule=()=>page.locator('[data-section="schedule"]').click();
  const next=async()=>{await page.locator('#next').click();await expect.poll(selected).toBe(last);};
  const modal=page.locator('#modal');
  const confirm=name=>modal.getByRole('button',{name,exact:true});
  async function pick(id,query){
   await page.locator('[data-action="add-linked-scene"]').click();
   const search=page.getByRole('searchbox',{name:'Search scenes'});
   await expect(search).toBeFocused();
   await search.fill(query);
   await expect(page.locator('#schedule-scene-pick option')).toHaveCount(1);
   await page.locator('#schedule-scene-pick').selectOption(id);
  }
  await route(app,desk,'daily');await schedule();
  await next();await pick(ids[1],'2A airlock');
  await expect(confirm('Add scene')).toBeEnabled();
  assert.equal(rowBy(await read(),last,ids[1]),undefined);
  await confirm('Add scene').click();await expect(modal).toBeHidden();
  let state=await read();
  let linked=rowBy(state,last,ids[1]);assert(linked);
  const linkedId=linked.id;
  const notes=card(linkedId).getByRole('textbox',{name:'AD / call-sheet notes'});
  await expect(notes).toHaveValue('');
  assert(state.project.scenes.find(scene=>scene.id===ids[1]).notes.includes('MAIN EXCLUDED NOTE'));
  await pick(ids[1],'airlock');
  await expect(page.locator('#modal-error')).toContainText(/already on/i);
  await expect(confirm('Add scene')).toBeDisabled();
  await page.locator('#modal-close').click();
  await pick(ids[0],'lab');
  await expect(confirm('Move scene')).toBeEnabled();
  await expect(page.locator('#schedule-scene-review')).toContainText(/will move from Day 0?1/i);
  await page.locator('#modal-close').click();
  assert(rowBy(await read(),first,ids[0]));
  await pick(ids[0],'lab');
  await confirm('Move scene').click();await expect(modal).toBeHidden();
  state=await read();assert(rowBy(state,last,ids[0]));assert(!rowBy(state,first,ids[0]));
  assert.equal(rowBy(state,last,ids[0]).id,rowBy(initial,first,ids[0]).id);
  console.log('PASS packaged searchable placement, duplicate prevention, cancel, and confirmed canonical move');

  const text='AD DOOR HANDOFF\nCheck north gate';
  await notes.fill(text);await notes.press('Tab');
  const description=card(linkedId).getByRole('textbox',{name:'Description override'});
  await description.fill('Local scene description');await description.press('Tab');await saved(page);
  await expect.poll(()=>preview(page),{timeout:24000}).toMatch(/AD DOOR HANDOFF/);
  const draft=await exportPDF(app,page,'draft-ad-notes',page.locator('#export-pdf'));
  const printed=(await pdfText(page,draft)).replace(/\s+/g,' ');
  assert.match(printed,/AD DOOR HANDOFF\s+Check north gate/);
  assert.match(printed,/MAIN CAMERA CUE/);assert.doesNotMatch(printed,/MAIN EXCLUDED NOTE/);
  const printedRows=await app.evaluate(()=>globalThis.printedRows.at(-1));
  const sceneRow=printedRows.find(row=>row[0]==='2A'&&row[2].includes('Local scene description'));
  assert(sceneRow,JSON.stringify(printedRows.slice(0,25)));
  assert.equal(sceneRow[5],text);
  assert(!printedRows.some(row=>row[0]==='4'&&row.includes(text)));
  await page.locator('#email-call-sheet').click();
  await expect(page.locator('#sheet-email-format')).toHaveValue('pdf');
  const attachment=await exportPDF(app,page,'draft-email',confirm('Export attachments…'));
  assert.match((await pdfText(page,attachment)).replace(/\s+/g,' '),/AD DOOR HANDOFF\s+Check north gate/);
  await page.locator('#modal-close').click();

  const layout=await route(app,desk,'layout');
  const builtIns=layout.locator('#layout-preset optgroup[label="Built-in presets"] option');
  assert.deepEqual(await builtIns.evaluateAll(list=>list.map(option=>option.value)),['gcasper','narrative']);
  for(const preset of ['compact','commercial']){
   await page.evaluate(async preset=>{
    const current=day();
    current.layout.preset=preset;
    current.layout.mono=true;
    current.layout.custom=[{id:'synthetic-custom',title:'Set access',text:'PRESERVE CUSTOM TEXT'}];
    current.layout.sectionOrder=['logistics','custom:synthetic-custom',...current.layout.order.slice(1)];
    mark();await flush();renderDaily();
   },preset);
   await expect(page.locator('#layout-preset')).toHaveValue('narrative');
   const current=(await read()).project.days.find(day=>day.id===last).layout;
   assert.equal(current.preset,preset);assert.equal(current.sectionOrder[1],'custom:synthetic-custom');
   assert.equal(current.custom[0].text,'PRESERVE CUSTOM TEXT');assert(current.mono);
   await expect.poll(()=>preview(page),{timeout:24000}).toContain('PRESERVE CUSTOM TEXT');
  }
  await page.locator('[data-action="save-layout-template"]').click();
  const templateName='Synthetic Narrative Layout '+Date.now();
  await page.locator('#layout-template-name').fill(templateName);
  await confirm('Save Template').click();await expect(modal).toBeHidden();
  const customOption=page.locator('#layout-preset option').filter({hasText:templateName});
  const templateId=await customOption.getAttribute('value');assert(templateId);
  await page.locator('#layout-preset').selectOption('gcasper');
  await page.locator('#layout-preset').selectOption(templateId);
  await expect(page.locator('#layout-preset')).toHaveValue(templateId);
  await saved(page);
  assert.equal((await read()).project.days.find(day=>day.id===last).layout.custom[0]?.text,'PRESERVE CUSTOM TEXT');
  await page.locator('[data-action="reload-layout-preset"]').click();
  await expect(page.locator('#layout-preset')).toHaveValue(templateId);
  await page.locator('#layout-preset').selectOption('gcasper');
  await page.locator('[data-action="undo-layout-preset"]').click();
  await expect(page.locator('#layout-preset')).toHaveValue(templateId);
  await saved(page);
  console.log('PASS packaged two built-ins, legacy ID fallback, custom text and order, saved preset recall, reload and undo');

  await route(app,desk,'daily');await schedule();
  await expect.poll(selected).toBe(last);
  await page.locator('#issue').click();
  await expect(modal).toBeVisible();
  if(await page.locator('#ack-warnings').count())await page.locator('#ack-warnings').check();
  await confirm('Issue revision').click();
  await expect(page.locator('#issue')).toHaveText('Create new draft',{timeout:25000});
  const issued=await exportPDF(app,page,'issued-previous',page.locator('#export-pdf'));

  await desk.locator('[data-view="schedule"]').click();
  await expect(desk.locator('.day-block').nth(1).locator('[data-strip="'+ids[1]+'"]')).toHaveCount(1);
  await expect(desk.locator('.day-block').nth(1).locator('[data-strip="'+ids[0]+'"]')).toHaveCount(1);
  await deskPlace(ids[1],'0');
  await route(app,desk,'daily');await schedule();
  if(await selected()===last)await page.locator('#previous').click();
  await expect.poll(selected).toBe(first);
  await expect(notes).toHaveValue(text);
  await expect(description).toHaveValue('Local scene description');
  state=await read();assert.equal(rowBy(state,first,ids[1]).id,linkedId);assert(!rowBy(state,last,ids[1]));
  await notes.fill('');await notes.press('Tab');await saved(page);
  await route(app,desk,'production');await route(app,desk,'daily');await schedule();
  await expect(notes).toHaveValue('');
  const cleared=await exportPDF(app,page,'clear-after-move',page.locator('#export-pdf'));
  const clearedText=await pdfText(page,cleared);
  assert.doesNotMatch(clearedText,/AD DOOR HANDOFF|MAIN EXCLUDED NOTE/);
  assert.match(clearedText,/MAIN CAMERA CUE/);
  const revisions=await route(app,desk,'revisions');
  const archived=await exportPDF(app,revisions,'archived-after-move',revisions.locator('[data-revision-export]').first());
  assert(archived.equals(issued));
  console.log('PASS packaged reverse stripboard sync, row identity and overrides, live preview, schedule-cell placement, draft email PDF, saved clear, and immutable issued PDF.');
  console.log('Synthetic evidence:',out);
 }finally{
  for(const win of app.windows())if(win.url().startsWith('callsheet:'))await win.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
  const timer=setTimeout(()=>app.process().kill(),8000);
  try{await app.close();}finally{clearTimeout(timer);}
 }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
