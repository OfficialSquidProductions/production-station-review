'use strict';

const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {version,executablePath:bin,env}=require('./verify-target.cjs');
const out=path.resolve('../evidence',version,'production-info-'+Date.now());
const title='Synthetic Paper Lantern '+Date.now();
const firstCompany='Orchard Film Unit',secondCompany='Riverstone Camera Unit';
const field=(call,key)=>call.locator(`[data-bind="${key}"]`);
const dayField=(call,key)=>call.locator(`[data-bind$=".overrides.${key}"]`).first();
const textOfPreview=call=>call.locator('#preview canvas').evaluateAll(pages=>pages.map(page=>page.getAttribute('aria-label')).join(' '));
const draft=call=>expect(call.locator('#save-state')).toHaveText('Saved on this device',{timeout:14000});
const plan=(desk,key)=>select(desk,'data-view',key);

async function open() {
 const app=await electron.launch({executablePath:bin,timeout:30000});
 const desk=await app.firstWindow();
 desk.setDefaultTimeout(9000);
 const info=await app.evaluate(({app})=>({profile:app.getPath('userData'),version:app.getVersion()}));
 assert(info.profile.endsWith('Production Station QA '+version)&&info.version===version);
 await expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:15000});
 return {app,desk};
}
async function select(desk,attr,key) {
 const button=desk.locator(`[${attr}="${key}"]`);
 await button.click();
 await expect(button).toHaveAttribute('aria-current','page');
}
async function showCall(desk,app,view) {
 await select(desk,'data-call-view',view);
 const call=app.windows().find(page=>page.url().startsWith('callsheet:'));
 assert(call);
 call.setDefaultTimeout(9000);
 return call;
}
async function useClock(desk,app,mode) {
 const call=await showCall(desk,app,'settings');
 const choice=call.locator(`[name="time-display"][value="${mode}"]`);
 await choice.check();
 await expect(choice).toBeEnabled();
 await draft(call);
 await call.locator('#modal-close').click();
 return call;
}
async function setClock(input,value) {
 await input.fill(value);
 await input.press('Tab');
 await expect(input).toHaveAttribute('aria-invalid','false');
}
async function exportPDF(app,call,name,button='#export-pdf') {
 const target=path.join(out,name+'.pdf');
 await app.evaluate(({dialog},target)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:target});},target);
 await call.locator(button).click();
 await expect.poll(()=>fs.stat(target).then(stat=>stat.size).catch(()=>0),{timeout:16000}).toBeGreaterThan(500);
 return fs.readFile(target);
}
async function printedPages(call,buffer){
 return call.evaluate(async bytes=>{
  const {getDocument,GlobalWorkerOptions}=await import('./vendor/pdfjs/legacy/build/pdf.min.mjs');
  GlobalWorkerOptions.workerSrc='/vendor/pdfjs/legacy/build/pdf.worker.min.mjs';
  const task=getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useWasm:false});
  try {
   const pdf=await task.promise, pages=[];
   for(let i=1;i<=pdf.numPages;i++){
    const page=await pdf.getPage(i),text=(await page.getTextContent()).items.map(item=>item.str||'').join(' ');
    pages.push(`Page ${i} of ${pdf.numPages}. ${text}`);
   }
   return pages.join(' ');
  } finally {await task.destroy();}
 },[...buffer]);
}
async function printAndMatch(app,call,name,company,expected,omitLunch=false) {
 await expect.poll(()=>textOfPreview(call),{timeout:18000}).toContain(company);
 const pdfText=await printedPages(call,await exportPDF(app,call,name));
 assert(pdfText.includes(company)&&pdfText.includes(title));
 if(expected)assert.match(pdfText,expected);
 if(omitLunch)assert.doesNotMatch(pdfText,/\bLunch\b|\bMEAL\b/);
 await expect.poll(()=>textOfPreview(call),{timeout:18000}).toBe(pdfText);
}
async function checkGuidance(call) {
 const hints=await call.locator('[id^="time-help-"]:visible').allTextContents();
 assert(hints.length>0);
 assert(hints.every(hint=>hint.includes('12:00 AM is midnight')&&hint.includes('12:00 PM is noon')));
 assert(!hints.some(hint=>hint.includes('24-hour')||hint.includes('HH:MM')));
}
async function issue(call) {
 await call.locator('#issue').click();
 const dialog=call.locator('#modal');
 await expect(dialog).toBeVisible();
 const issues=await dialog.locator('.issues.errors').allTextContents();
 assert.equal(issues.join(''),'',issues.join(' '));
 const warnings=call.locator('#ack-warnings');
 if(await warnings.count())await warnings.check();
 await dialog.getByRole('button',{name:'Issue revision',exact:true}).click();
 await expect(call.locator('#issue')).toHaveText('Create new draft',{timeout:15000});
}

async function main() {
 await fs.mkdir(out,{recursive:true});
 let {app,desk}=await open();
 try {
  const notice=desk.getByRole('button',{name:'Hide crash notification'});
  if(await notice.isVisible())await notice.click();
  await expect(desk.locator('#settings-open')).toHaveCount(0);
  await expect(desk.locator('#app-settings-open')).toBeVisible();
  await expect(desk.locator('#call-settings-open')).toBeVisible();
  await desk.locator('#new-open').click();
  await desk.locator('[data-field="modal-value"]').fill(title);
  await desk.locator('#modal-ok').click();
  await expect(desk.locator('#production-title')).toHaveValue(title);
  await desk.locator('#import-open').click();
  await desk.locator('#paste-script').fill('INT. STAGE - DAY #1#\n\nA fictional studio panel waits.');
  await desk.locator('#import-submit').click();
  await expect(desk.locator('#scene-picker option')).toHaveCount(1);
  await desk.locator('[data-prop="6"]').fill('Orchard Test Stage');
  await plan(desk,'schedule');
  await desk.locator('.board-panel [data-action="calendar-settings"]').click();
  await desk.locator('[data-field="start-date"]').fill('2026-11-09');
  await desk.locator('[data-field="company"]').fill('Planning Seed Studio');
  await desk.locator('#settings-submit').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await plan(desk,'workspace');
  await desk.locator('#move-target').selectOption('0');
  await desk.locator('[data-action="move-scene"]').click();
  await plan(desk,'shots');
  await desk.locator('#add-scene').click();
  await desk.locator('#new-shot-description').fill('Synthetic insert');
  await desk.locator('#new-shot-save').click();

  let call=await showCall(desk,app,'production');
  await expect(call.locator('#heading')).toHaveText('Production Info');
  await expect(call.locator('#eyebrow')).toBeHidden();
  await expect(call.locator('#subtitle')).toBeHidden();
  await expect(call.locator('.help-panel')).toHaveCount(0);
  const formLayout=await call.locator('.production-times').evaluate(group=>{
   const rects=[...group.children].map(node=>node.getBoundingClientRect());
   const width=group.closest('.production-register').getBoundingClientRect().width;
   return {sameRow:rects.every(rect=>rect.top===rects[0].top),width,viewport:innerWidth,
    heading:parseFloat(getComputedStyle(document.querySelector('#heading')).fontSize)};
  });
  assert(formLayout.sameRow&&formLayout.viewport-formLayout.width<=65&&formLayout.heading>34,JSON.stringify(formLayout));
  const grouped=await call.locator('.production-times').evaluate(group=>{
   const place=key=>group.querySelector(`[data-bind="${key}"]`).getBoundingClientRect();
   const general=place('defaults.generalCall'),lunch=place('defaults.meal'),wrap=place('defaults.wrap');
   const shoot=place('sheetDefaults.shootingCall'),breakfast=place('sheetDefaults.breakfast');
   return general.top===lunch.top&&lunch.top===wrap.top&&shoot.left===general.left&&
    breakfast.left===lunch.left&&shoot.top>general.top&&breakfast.top>lunch.top;
  });
  assert(grouped);
  await expect(call.locator('.production-register')).not.toContainText('Reusable across inheriting days');
  await expect(field(call,'sheetDefaults.shootingCall')).toHaveCount(1);
  await expect(field(call,'sheetDefaults.breakfast')).toHaveCount(1);
  await field(call,'defaults.generalCall').focus();
  await call.keyboard.press('Tab');
  await expect(field(call,'sheetDefaults.shootingCall')).toBeFocused();
  await call.keyboard.press('Tab');
  await expect(field(call,'defaults.meal')).toBeFocused();
  const resize=options=>app.evaluate(({BrowserWindow},options)=>{
   const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('production-station:'));
   win.setMinimumSize(...options.minimum);
   win.setSize(...options.size);
  },options);
  const columns=()=>call.locator('.production-times').evaluate(node=>getComputedStyle(node).gridTemplateColumns.split(' ').length);
  await resize({minimum:[800,690],size:[805,720]});
  await expect.poll(columns).toBe(1);
  await resize({minimum:[1050,690],size:[1460,960]});
  await expect.poll(columns).toBe(3);
  console.log('PASS wider Production Info, removed duplicate navigation and copy, and responsive time-field row');
  await expect(field(call,'title')).toBeDisabled();
  await expect(field(call,'title')).toHaveValue(title);
  await expect(field(call,'company')).toHaveValue('Planning Seed Studio');
  await field(call,'company').fill(firstCompany);
  await expect(call.getByRole('textbox',{name:/Default Lunch Time/})).toBeVisible();
  const rows=()=>call.locator('#walkie-rows .walkie-row');
  const channel=index=>rows().nth(index).locator('[data-walkie="channel"]');
  const department=index=>rows().nth(index).locator('[data-walkie="department"]');
  await expect(rows()).toHaveCount(9);
  assert.deepEqual(await rows().locator('[data-walkie="channel"]').evaluateAll(inputs=>inputs.map(input=>input.value)),
   ['1','2','3','4','5','6','7','8','9']);
  await expect(field(call,'sheetDefaults.walkies')).toHaveCount(0);
  const legacy='Radio check via the south gate.\n  Supervisor only; keep this free text.';
  await call.evaluate(async text=>{project.sheetDefaults.walkies=text;mark();await flush();renderProduction();},legacy);
  await expect(call.locator('.walkie-legacy summary')).toHaveText('Saved channel notes');
  await call.locator('.walkie-legacy summary').click();
  assert.equal(await call.locator('.walkie-legacy p').textContent(),legacy);
  await channel(0).fill('12');
  await call.keyboard.press('Tab');
  await expect(department(0)).toBeFocused();
  await department(0).fill('Camera Team');
  for(let i=8;i>=1;i--)await rows().nth(i).locator('[data-walkie-remove]').click();
  await expect(rows()).toHaveCount(1);
  await call.locator('#walkie-add').click();
  await expect(channel(1)).toBeFocused();
  await channel(1).fill('14');
  await department(1).fill('Sound Cart');
  await setClock(field(call,'sheetDefaults.shootingCall'),'07:20');
  await setClock(field(call,'sheetDefaults.breakfast'),'06:15');
  await draft(call);
  await call.screenshot({path:path.join(out,'production-info.png')});
  await useClock(desk,app,'12');
  await checkGuidance(call);
  await setClock(field(call,'defaults.generalCall'),'12:00 AM');
  await setClock(field(call,'defaults.meal'),'12:00 PM');
  await setClock(field(call,'defaults.wrap'),'5:59 AM');
  await field(call,'defaults.wrap').fill('05:59');
  await field(call,'defaults.wrap').press('Tab');
  await expect(call.locator('[id="time-error-defaults.wrap"]')).toContainText('AM or PM');
  await field(call,'defaults.wrap').press('Escape');
  await expect(field(call,'defaults.wrap')).toHaveValue('5:59 AM');

  await call.locator('[data-master="locations"]').click();
  const venue=call.locator('[data-location-card]').filter({hasText:'Orchard Test Stage'});
  await venue.locator('summary').first().click();
  for(const [suffix,value] of Object.entries({address:'80 Fictional Turnaround Road',
   hospital:'Example Medical Center, 40 Practice Road',emergencyPhone:'555-0102'})){
   await venue.locator(`[data-bind$=".${suffix}"]`).first().fill(value);
  }
  await venue.locator('[data-bind$=".verified"]').check();
  await draft(call);
  await showCall(desk,app,'daily');
  await checkGuidance(call);
  await call.locator('[data-section="weather"]').click();
  await call.locator('[data-action="solar-edit"]').click();
  const solar=call.locator('#solar-time-sunrise');
  await expect(solar).toHaveAttribute('placeholder',/12:00 AM is midnight.*12:00 PM is noon/);
  await call.locator('#modal-close').click();
  await call.locator('[data-section="overview"]').click();
  const lunch=dayField(call,'meal'),wrap=dayField(call,'wrap'),callTime=dayField(call,'generalCall');
  await expect(callTime).toHaveValue('12:00 AM');
  await expect(wrap).toHaveValue('5:59 AM');
  await expect(lunch).toHaveValue('');
  await expect(call.locator('#lunch-hint')).toContainText('less than six hours');
  await setClock(callTime,'');
  await call.locator('#issue').click();
  await expect(call.locator('#modal-body')).toContainText('12:00 AM is midnight');
  await expect(call.locator('#modal-body')).not.toContainText('HH:MM');
  await call.locator('#modal-close').click();
  await setClock(callTime,'12:00 AM');
  await printAndMatch(app,call,'short-shoot',firstCompany,/12:00 AM/,true);
  const content=await textOfPreview(call);
  assert.match(content,/Radio check via the south gate/);
  assert.match(content,/12 Camera Team/);
  assert.match(content,/14 Sound Cart/);
  assert.match(content,/7:20 AM/);
  assert.match(content,/6:15 AM/);
  const notesButton=call.locator('[data-section="notes"]');
  await notesButton.click();
  await expect(call.locator('[data-bind$=".sheetOverrides.walkies"]')).toHaveCount(0);
  // Older saved per-day overrides remain readable after editing moved to Production Info.
  const historicalWalkies=value=>call.evaluate(async value=>{
   if(value)day().sheetOverrides.walkies=value;
   else delete day().sheetOverrides.walkies;
   mark();await flush();renderDaily();
  },value);
  await historicalWalkies('7 Override Logistics');
  await expect.poll(()=>textOfPreview(call),{timeout:18000}).toContain('7 Override Logistics');
  assert.doesNotMatch(await textOfPreview(call),/Camera Team|Radio check via/);
  const overridePDF=await printedPages(call,await exportPDF(app,call,'walkies-override'));
  assert.match(overridePDF,/7 Override Logistics/);
  assert.doesNotMatch(overridePDF,/Camera Team/);
  await historicalWalkies('');
  await expect.poll(()=>textOfPreview(call),{timeout:18000}).toContain('12 Camera Team');
  await call.locator('[data-section="overview"]').click();
  console.log('PASS editable walkie rows, legacy text and historical per-day override precedence in preview/PDF');
  await setClock(wrap,'6:00 AM');
  await expect(lunch).toHaveValue('6:00 AM');
  await printAndMatch(app,call,'six-hours',firstCompany,/Lunch\s+6:00 AM/);

  await setClock(callTime,'10:00 PM');
  await setClock(wrap,'3:59 AM');
  await expect(lunch).toHaveValue('');
  await expect(call.locator('#lunch-hint')).toContainText('less than six hours');
  await setClock(wrap,'4:00 AM');
  await expect(lunch).toHaveValue('4:00 AM');
  await expect(call.locator('[data-lunch-offset]')).toHaveValue('1');
  await printAndMatch(app,call,'overnight-six-hours',firstCompany,/Lunch\s+4:00 AM\s+\+1 day/);
  await setClock(wrap,'3:59 AM');
  await setClock(lunch,'12:00 PM');
  await expect(call.locator('#lunch-hint')).toContainText('Manual');
  await printAndMatch(app,call,'manual-lunch-short-day',firstCompany,/Lunch\s+12:00 PM/);
  console.log('PASS 5h59 suppression, exact 6h, overnight and manual lunch; 12h midnight/noon and matching printed pages');

  await plan(desk,'shots');
  const start=desk.locator('#shot-start');
  await desk.locator('#shot-day').selectOption('0');
  await expect(start).toHaveValue('7:00 AM');
  await start.fill('12:00 AM');
  await start.press('Tab');
  await expect(start).toHaveValue('12:00 AM');
  await expect(desk.locator('#shot-list')).toContainText('12:00 AM');
  await useClock(desk,app,'24');
  await plan(desk,'shots');
  await expect(start).toHaveValue('00:00');
  await expect(desk.locator('#shot-list')).toContainText('00:00');
  await showCall(desk,app,'daily');
  await expect(callTime).toHaveValue('22:00');
  await expect(lunch).toHaveValue('12:00');
  await expect(wrap).toHaveValue('03:59');
  await expect(call.locator('[id$="overrides.generalCall"]').first()).toHaveText(/24-hour/);
  console.log('PASS 12/24-hour display round trip in Shot List and Daily Sheet, saved canonical times preserved');

  await issue(call);
  const issued=await exportPDF(app,call,'issued-before-company');
  assert((await printedPages(call,issued)).includes(firstCompany));
  await showCall(desk,app,'production');
  await call.locator('[data-master="general"]').click();
  await expect(field(call,'company')).toHaveValue(firstCompany);
  await field(call,'company').fill(secondCompany);
  await department(0).fill('Updated Camera');
  await draft(call);
  await plan(desk,'schedule');
  await showCall(desk,app,'daily');
  await expect(call.locator('#issue')).toHaveText('Create new draft');
  await expect.poll(()=>textOfPreview(call),{timeout:16000}).toContain(firstCompany);
  assert((await exportPDF(app,call,'issued-after-company')).equals(issued));
  await call.locator('#issue').click();
  await expect(call.locator('#issue')).toHaveText('Review & issue');
  await printAndMatch(app,call,'updated-company-draft',secondCompany,/Lunch\s+12:00/);
  await app.close();
  ({app,desk}=await open());
  await expect(desk.locator('#production-title')).toHaveValue(title);
  call=await showCall(desk,app,'production');
  await expect(field(call,'title')).toHaveValue(title);
  await expect(field(call,'company')).toHaveValue(secondCompany);
  await expect(rows()).toHaveCount(2);
  await expect(channel(0)).toHaveValue('12');
  await expect(department(0)).toHaveValue('Updated Camera');
  await expect(channel(1)).toHaveValue('14');
  await expect(department(1)).toHaveValue('Sound Cart');
  await expect(field(call,'sheetDefaults.shootingCall')).toHaveValue('07:20');
  await expect(field(call,'sheetDefaults.breakfast')).toHaveValue('06:15');
  console.log('PASS Company persistence, canonical title, linked navigation and reopen, and exact original issued PDF bytes');
  console.log('Synthetic evidence:',out);
 }catch(error){
  console.error(error);
  for(const window of app.windows()){
   const label=window.url().startsWith('callsheet:')?'call':'planning';
   await window.screenshot({path:path.join(out,'failure-'+label+'.png'),timeout:1500}).catch(()=>{});
   const messages=await window.locator('#modal-error').textContent({timeout:350}).catch(()=>'');
   if(messages)console.log(label+' error',messages);
   await window.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
  }
  throw error;
 }finally{
  const timer=setTimeout(()=>app.process().kill(),5000);
  try{await app.close();}finally{clearTimeout(timer);}
 }
}
main().catch(()=>{process.exitCode=1;});
