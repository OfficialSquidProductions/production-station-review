'use strict';

const {_electron: electron, expect}=require('playwright/test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {zipSync,strToU8}=require('fflate');
const {PDFDocument,StandardFonts}=require('../../desk/web/vendor/pdf-lib/dist/pdf-lib.min.js');

const stationVersion=require('./electron-builder.json').extraMetadata.version;
const output=path.resolve('../evidence',stationVersion,'run-'+Date.now());
const title='Fictional Aurora & Co.';
const scenicRoot=process.env.STATION_SCENIC_WEB || path.join(process.env.HOME,'Applications/Scenic.app/Contents/Resources/web');
const executablePath=path.resolve('../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const testSceneText=['A brass telescope awaits.','Blue lantern lights the control desk.','The operator checks the prism on page two.','The third scene starts here.'];

async function fixtures() {
 await fs.mkdir(output,{recursive:true});
 const pdf=await PDFDocument.create();
 pdf.setCreator('Synthetic PDF fixture with Fade In-style screenplay pagination');
 const courier=await pdf.embedFont(StandardFonts.Courier);
 function draw(lines) {
  const page=pdf.addPage([612,792]);
  page.drawText(lines.join('\n'),{x:85,y:718,size:12,lineHeight:18,font:courier});
 }
 draw(['INT. OBSERVATORY - DAY #11#','',testSceneText[0],'','INT. CONTROL ROOM - NIGHT #12#','',testSceneText[1]]);
 draw([testSceneText[2],'','EXT. ROOF - DAWN #13#','',testSceneText[3]]);
 const pdfFile=path.join(output,'synthetic-fade-in-style.pdf');
 await fs.writeFile(pdfFile,await pdf.save());
 const fountain=path.join(output,'synthetic-fade-in-export.fountain');
 await fs.writeFile(fountain,'Title: Synthetic Fountain\n\nINT. KITCHEN - DAY #21#\n\nLEA\nThe lantern is ready.\n\n===\n\nEXT. GARDEN - NIGHT #22#\n\nFountain scene two.\n');
 const fdx=path.join(output,'synthetic-final-draft.fdx');
 const fadeFdx=path.join(output,'synthetic-fade-in-export.fdx');
 const fdxParagraphs='<Paragraph Type="Scene Heading" Number="31"><Text>INT. LAB - DAY</Text></Paragraph><Paragraph Type="Character"><Text>MIRA</Text></Paragraph><Paragraph Type="Dialogue"><Text>Final Draft </Text><Text Style="Italic">dialogue.</Text></Paragraph><Paragraph Type="Scene Heading" Number="32"><Text>EXT. ROAD - NIGHT</Text></Paragraph><Paragraph Type="Action"><Text>FDX scene two.</Text></Paragraph>';
 await fs.writeFile(fdx,`<?xml version="1.0"?><FinalDraft DocumentType="Script" Template="No" Version="1"><Content>${fdxParagraphs}</Content></FinalDraft>`);
 await fs.writeFile(fadeFdx,`<?xml version="1.0" encoding="UTF-8"?><FinalDraft DocumentType="Script" Version="1" Template="No"><Content>${fdxParagraphs.replace('Final Draft ','Fade In ').replace('FDX scene two.','Fade In interchange.')}</Content></FinalDraft>`);
 const native=path.join(output,'synthetic-native.fadein');
 const osf='<?xml version="1.0" encoding="UTF-8"?><document type="Open Screenplay Format document" version="40"><styles><style name="Lab Heading" basestyle="Scene Heading"/></styles><paragraphs><para number="41" page_number="1"><style basestyle="Lab Heading"/><text>INT. STUDIO - DAY</text></para><para><style basestyle="Character"/><text>NOVA</text></para><para><style basestyle="Dialogue"/><text>OSF </text><text italic="1">dialogue.</text></para><para scene_number="42" page_number="2"><style basestyle="Scene Heading"/><text>EXT. FIELD - NIGHT</text></para><para><style basestyle="Action"/><text>Native scene two.</text></para></paragraphs></document>';
 await fs.writeFile(native,zipSync({'document.xml':strToU8(osf)}));
 const bad=path.join(output,'synthetic-invalid.fadein');
 await fs.writeFile(bad,zipSync({'document.xml':strToU8('<!DOCTYPE document [<!ENTITY text "blocked">]>')}));
 return {pdfFile,fountain,fdx,fadeFdx,native,bad};
}
const input=desk=>desk.locator('#production-title');
const script=desk=>desk.locator('#script-text');
async function newProject(desk,name) {
 await desk.locator('#new-open').click();
 await desk.locator('[data-field="modal-value"]').fill(name);
 await desk.locator('#modal-ok').click();
 await expect(input(desk)).toHaveValue(name);
}
async function importFile(desk,file) {
 await desk.locator('#import-open').click();
 await desk.locator('#import-file').setInputFiles(file);
 await desk.locator('#import-submit').click();
}
async function changeView(desk,attribute,key) {
 const button=desk.locator('['+attribute+'="'+key+'"]');
 await button.click();
 await expect(button).toHaveAttribute('aria-current','page');
}
const saved=desk=>expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:12000});
const view = (desk,name) => changeView(desk,'data-view',name);
const callView = (desk,name) => changeView(desk,'data-call-view',name);
async function waitOutput(file) {
 for(let n=0;n<100;n++){
  try{return await fs.readFile(file,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;}
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 throw Error('Download did not complete: '+file);
}
async function download(app,desk,selector,file) {
 await app.evaluate(({session},target)=>session.defaultSession.prependOnceListener('will-download',(_,item)=>item.setSavePath(target)),file);
 await desk.locator(selector).click();
 return waitOutput(file);
}
async function theme(desk,mode) {
 await desk.locator('#app-settings-open').click();
 await desk.locator('[data-theme-choice="'+mode+'"]').click();
 await expect(desk.locator('html')).toHaveAttribute('data-theme',mode);
 await expect(desk.locator('[data-theme-choice="'+mode+'"]')).toBeEnabled();
 await expect(desk.locator('#settings-status')).toBeEmpty();
 await desk.locator('#modal-close').click();
}
const style=(desk,selector,property)=>desk.locator(selector).evaluate((node,key)=>getComputedStyle(node)[key],property);

async function verifyLined(desk,mode) {
 await view(desk,'lined');
 await expect(desk.locator('#page-subtitle')).toBeHidden();
 await expect(desk.locator('.lined-top h2')).toHaveText('Lined script');
 assert.equal(await style(desk,'.lined-top h2','fontSize'),'30px');
 assert.equal(await style(desk,'.lined-top','paddingTop'),'12px');
 await expect(desk.locator('.lined-top p')).toHaveCount(0);
 await expect(desk.locator('#lined-inspector > .field').first()).toContainText('Find shot number');
 await expect(desk.locator('#lined-shot')).toBeVisible();
 await expect(desk.locator('#lined-new-shot')).toBeVisible();
 await expect(desk.locator('#lined-movement')).toBeVisible();
 await expect(desk.locator('#lined-style')).toBeVisible();
 await expect(desk.locator('#lined-inspector')).not.toContainText(/Shot coverage|New line, new shot|How to mark the page/i);
 await expect(desk.locator('#lined-document')).toBeVisible();
 await expect(desk.locator('#lined-zoom')).toBeVisible();
 await expect(desk.locator('#lined-canvas')).toBeVisible();
 const width=desk.locator('#lined-width');
 for (const value of ['1','10','24']) {
  await width.selectOption(value);
  await expect(width).toHaveValue(value);
  await expect(width.locator('option:checked')).toHaveText(value);
  const space=await width.evaluate(select=>{
   const rect=select.getBoundingClientRect(),css=getComputedStyle(select);
   const width=rect.width-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight)-22;
   const height=rect.height-parseFloat(css.paddingTop)-parseFloat(css.paddingBottom)-2;
   return {width,height,font:parseFloat(css.fontSize)};
  });
  assert(space.width>=space.font*2&&space.height>=space.font*1.25,
    'Width select needs room to display both numeric characters and its native arrow');
 }
 await desk.screenshot({path:path.join(output,'lined-'+mode+'.png')});
 await view(desk,'workspace');
}

async function main() {
 const files=await fixtures();
 const app=await electron.launch({executablePath,timeout:30000});
 const desk=await app.firstWindow();
 try {
  desk.setDefaultTimeout(8000);
  await saved(desk);
  const appDetails=await app.evaluate(({app})=>({path:app.getPath('userData'),version:app.getVersion()}));
  assert(appDetails.path.endsWith('Production Station QA '+stationVersion));
  assert.equal(appDetails.version,stationVersion);
  console.log('Signed QA app and evidence:',appDetails.version,output);
  const notice=desk.getByRole('button',{name:'Hide crash notification'});
  if(await notice.isVisible())await notice.click();
  if(await desk.locator('html').getAttribute('data-theme')==='dark') await theme(desk,'light');
  await newProject(desk,'Fictional title before edit '+Date.now());
  await expect(desk.locator('#page-subtitle')).toBeHidden();
  await expect(desk.locator('.brand-edition')).toHaveText('Mac Version');
  await expect(desk.locator('.sidebar-save')).toHaveCount(0);
  await expect(desk.locator('#summary')).not.toContainText('USS');
  await expect(desk.locator('#station-nav').locator('[data-call-view="settings"]')).toHaveCount(0);
  await expect(desk.locator('.sidebar-bottom #call-settings-open')).toBeVisible();
  await expect(desk.locator('.station-caption')).toHaveText('PRODUCTION SCHEDULE');
  assert.equal(await style(desk,'#project-picker','marginBottom'),'19px');
  assert.equal(await style(desk,'.sidebar','backgroundColor'),'rgb(255, 255, 255)');
  assert.equal(await style(desk,'#navigation .active','backgroundColor'),'rgb(255, 240, 244)');
  await input(desk).fill(title);
  await expect(desk.locator('#save-status')).toHaveText('Editing title…');
  await input(desk).press('Enter');
  await saved(desk);
  await expect(desk.locator('#breadcrumb')).toHaveText(title);
  await expect(desk.locator('#project-picker option:checked')).toHaveText(title);
  const fullTitleFits=await input(desk).evaluate(field=>{
   const css=getComputedStyle(field), canvas=document.createElement('canvas');
   const ctx=canvas.getContext('2d');
   ctx.font=[css.fontWeight,css.fontSize,css.fontFamily].join(' ');
   return field.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight)>ctx.measureText(field.value).width;
  });
  assert(fullTitleFits,'The full production title fits at the normal window width');
  await input(desk).fill('Canceled change');
  await input(desk).press('Escape');
  await expect(input(desk)).toHaveValue(title);
  console.log('PASS heading edit, pending and saved states, canceled rename, sidebar text and light reference palette');

  await importFile(desk,files.pdfFile);
  await expect(desk.locator('#modal')).toBeHidden();
  await expect(desk.locator('#scene-picker option')).toHaveCount(3);
  await expect(desk.locator('#breakdown-one-scene')).toBeChecked();
  await expect(script(desk)).toContainText(testSceneText[0]);
  await expect(script(desk)).not.toContainText(testSceneText[1]);
  await desk.locator('[data-action="next"]').click();
  await expect(script(desk)).toContainText(testSceneText[1]);
  await expect(script(desk)).toContainText(testSceneText[2]);
  await expect(script(desk)).not.toContainText(testSceneText[0]);
  await expect(script(desk)).not.toContainText(testSceneText[3]);
  await script(desk).evaluate(node=>{
   const phrase='Blue lantern';
   const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT),parts=[];
   let all='';
   for(let part=walker.nextNode();part;part=walker.nextNode()){
    parts.push({part,offset:all.length});all+=part.textContent;
   }
   const start=all.indexOf(phrase),end=start+phrase.length;
   const a=parts.find(({part,offset})=>start>=offset&&start<offset+part.length);
   const b=parts.find(({part,offset})=>end>offset&&end<=offset+part.length);
   const range=document.createRange();
   range.setStart(a.part,start-a.offset);range.setEnd(b.part,end-b.offset);
   const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
   document.dispatchEvent(new Event('selectionchange'));
  });
  await desk.locator('#tag-category').selectOption('104');
  await desk.locator('#tag-selection').click();
  await expect(desk.locator('#toast')).toContainText('Tagged “Blue lantern”');
  await desk.locator('[data-action="next"]').click();
  await expect(script(desk)).toContainText(testSceneText[3]);
  await desk.locator('[data-action="next"]').click();
  await expect(script(desk)).toContainText(testSceneText[0]);
  await desk.locator('#breakdown-continuous').check();
  await expect(desk.locator('#breakdown-one-scene')).not.toBeChecked();
  await expect(desk.locator('.script-pdf-page:visible')).toHaveCount(2,{timeout:12000});
  await expect(script(desk)).toContainText(testSceneText[3]);
  await desk.locator('#breakdown-continuous').uncheck();
  await expect(desk.locator('#breakdown-one-scene')).not.toBeChecked();
  await expect(desk.locator('.script-pdf-page:visible')).toHaveCount(1,{timeout:12000});
  await expect(desk.locator('.script-pdf-page[data-page="1"] canvas')).toHaveAttribute('data-ready','true');
  await expect(desk.locator('.script-pdf-page:visible')).toContainText(testSceneText[1]);
  await desk.locator('#script-pdf-next').click();
  await expect(desk.locator('#script-pdf-page')).toHaveValue('2');
  await expect(desk.locator('.script-pdf-page:visible')).toContainText(testSceneText[3]);
  await desk.locator('#breakdown-one-scene').check();
  await expect(desk.locator('#breakdown-continuous')).not.toBeChecked();
  await desk.screenshot({path:path.join(output,'one-scene-light.png')});
  console.log('PASS shared-page isolation, cross-page scene continuation, scene wrap, tag selection, fixed PDF page and continuous modes');

  await view(desk,'schedule');
  await desk.locator('.board-panel [data-action="calendar-settings"]').click();
  await desk.locator('[data-field="start-date"]').fill('2026-12-01');
  await desk.locator('#settings-submit').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  const holding=desk.locator('#holding-search');
  const visible=desk.locator('.boneyard[data-index="1"] > [data-strip]:visible');
  await expect(visible).toHaveCount(3);
  await holding.fill('12');
  await expect(visible).toHaveCount(1);
  await expect(visible).toContainText('CONTROL ROOM');
  await holding.fill('observatory');
  await expect(visible).toHaveCount(1);
  await holding.fill('checks the prism');
  await expect(visible).toHaveCount(1);
  await holding.fill('no possible synthetic match');
  await expect(desk.locator('#holding-no-match')).toBeVisible();
  await holding.fill('');
  await view(desk,'workspace');
  await desk.locator('#move-target').selectOption('0');
  await desk.locator('[data-action="move-scene"]').click();
  await view(desk,'schedule');
  const first=desk.locator('.day-block').first();
  const dateButton=first.locator('[data-station-date]');
  const chosenId=await dateButton.getAttribute('data-station-date');
  await first.locator('[data-toggle-day]').click();
  await expect(first.locator('[data-toggle-day]')).toHaveAttribute('aria-expanded','false');
  await expect(first.locator('.drop-zone')).toBeHidden();
  await expect(first.locator('.day-total')).toContainText('1 scenes');
  await dateButton.click();
  await expect(desk.locator('#station-new-date-calendar [data-picker-grid]')).toBeVisible();
  await expect(desk.locator('[data-picker-date="2026-12-02"]')).toBeDisabled();
  await desk.locator('[data-picker-date="2026-12-07"]').click();
  await expect(desk.locator('#station-new-date')).toHaveValue('2026-12-07');
  await desk.locator('#station-date-save').click();
  const moved=desk.locator('.day-block').last();
  await expect(moved.locator('[data-toggle-day]')).toHaveAttribute('aria-expanded','false');
  await moved.locator('[data-toggle-day]').click();
  await expect(moved.locator('[data-strip]')).toContainText('OBSERVATORY');
  await moved.locator('[data-station-date]').click();
  await desk.locator('#station-new-date').fill('2026-12-08');
  await desk.locator('#station-date-save').click();
  await saved(desk);
  await desk.screenshot({path:path.join(output,'schedule-light.png')});
  await callView(desk,'calendar');
  const day=desk.locator('[data-station-cell="2026-12-08"]');
  await expect(day.locator('.station-calendar-scene')).toContainText('11 · INT. OBSERVATORY');
  await expect(day.locator('[data-station-day]')).toHaveAttribute('data-station-day',chosenId);
  await day.locator('[data-station-day]').click();
  await expect(desk.locator('[data-call-view="daily"]')).toHaveAttribute('aria-current','page');
  const call=app.windows().find(p=>p.url().startsWith('callsheet:'));
  assert(call);
  await expect(call.locator('#breadcrumb')).toContainText(title);
  await expect(call.locator('#subtitle')).toContainText('2026-12-08');
  await call.locator('[data-section="schedule"]').click();
  await expect(call.locator('#content')).toContainText('11 · INT. OBSERVATORY');
  await expect(call.locator('#preview canvas').first()).toHaveAttribute('aria-label',new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')),{timeout:18000});
  await callView(desk,'settings');
  await expect(call.locator('#modal-title')).toHaveText('Settings & help');
  await call.locator('#modal-close').click();
  console.log('PASS searched number, set and script text, day collapse persisted across move, picked and typed dates reached Shooting Days and Call Sheet');

  await view(desk,'workspace');
  await theme(desk,'dark');
  assert.equal(await style(desk,'.sidebar','backgroundColor'),'rgb(33, 26, 32)');
  assert.equal(await style(desk,'#navigation .active','backgroundColor'),'rgb(74, 33, 50)');
  assert.equal(await style(desk,'#navigation .active','color'),'rgb(255, 148, 173)');
  await desk.screenshot({path:path.join(output,'one-scene-dark.png')});
  await verifyLined(desk,'dark');
  await callView(desk,'daily');
  await expect(call.locator('html')).toHaveAttribute('data-theme','dark');
  await view(desk,'workspace');
  await theme(desk,'light');
  await verifyLined(desk,'light');
  console.log('PASS compact Lined Script inspector, original PDF controls and widths 1, 10 and 24 in both themes');
  console.log('PASS pinned Production Desk light and dark colors and Call Sheet appearance');

  await view(desk,'shots');
  await desk.locator('#add-scene').click();
  await desk.locator('#new-shot-description').fill('Synthetic camera move');
  await desk.locator('#new-shot-save').click();
  await expect(desk.getByText('Synthetic camera move',{exact:true}).first()).toBeVisible();
  await desk.locator('#export-open').click();
  const scenicFile=path.join(output,'aurora.scenic');
  const scenicText=await download(app,desk,'#export-scenic',scenicFile);
  const scenic=require(path.join(scenicRoot,'project-file.js'));
  const shotImporter=require(path.join(scenicRoot,'shot-list.js'));
  const incoming=scenic.parse(scenicText);
  const existing={...structuredClone(incoming),name:'Existing Scenic production',projectId:randomUUID()};
  const prepared=scenic.prepareImport(incoming,{version:2,activeProject:existing.projectId,projects:[existing]},randomUUID);
  for(const canonical of [prepared.project.name,prepared.project.productionName,prepared.project.project.title]) assert.equal(canonical,title);
  assert.equal(scenic.parse(scenic.serialize(prepared.project)).name,title);
  assert.equal(prepared.project.scenes.length,3);
  assert.equal(prepared.project.scenes.flatMap(s=>s.shotList).filter(s=>s.description==='Synthetic camera move').length,1);
  assert.equal(prepared.workspace.projects[0].name,'Existing Scenic production');
  const csv=await download(app,desk,'#export-shots',path.join(output,'aurora-shots.csv'));
  const groups=shotImporter.importCSV(csv,randomUUID);
  const merged=shotImporter.mergeImport({...existing,scenes:existing.scenes.map(s=>({...s,shotList:[]}))},groups);
  assert(merged.scenes.flatMap(s=>s.shotList).some(s=>s.description==='Synthetic camera move'));
  assert.equal(existing.name,'Existing Scenic production');
  await desk.locator('#modal-close').click();
  const deskExport=JSON.parse(await download(app,desk,'#save-as-open',path.join(output,'aurora.productiondesk')));
  assert.equal(deskExport.workspace.projects[0].project,title);
  assert.equal(deskExport.workspace.projects[0].name,'Shooting schedule');
  assert.equal(Object.keys(deskExport.workspace._pdfDocuments).length,1);
  console.log('PASS real stock Scenic parser, project import preparation, export serialization and shot-list importer with unchanged target name');

  await view(desk,'workspace');
  for(const [name,file,firstScene,line] of [
   ['Synthetic Fountain',files.fountain,'21','The lantern is ready.'],
   ['Synthetic Final Draft',files.fdx,'31','Final Draft dialogue.'],
   ['Synthetic Fade In FDX',files.fadeFdx,'31','Fade In dialogue.'],
   ['Synthetic native Fade In',files.native,'41','OSF dialogue.']
  ]){
   await newProject(desk,name+' '+Date.now());
   await importFile(desk,file);
   await expect(desk.locator('#modal')).toBeHidden();
   await expect(desk.locator('#scene-picker option')).toHaveCount(2);
   await expect(desk.locator('#scene-picker option').first()).toContainText(firstScene);
   await expect(script(desk)).toContainText(line);
   console.log('PASS packaged import:',name);
  }
  await importFile(desk,files.bad);
  await expect(desk.locator('#modal-error')).toContainText('XML entities');
  await desk.locator('#modal-cancel').click();
  await expect(desk.locator('#scene-picker option')).toHaveCount(2);
  console.log('PASS malformed native archive rejected without changing screenplay');
 } catch(error) {
  console.error(error);
  await desk.screenshot({path:path.join(output,'failure.png'),timeout:1500}).catch(()=>{});
  for(const page of app.windows()) {
   const modal=await page.locator('#modal-error').textContent({timeout:400}).catch(()=>'');
   const toast=await page.locator('#toast').textContent({timeout:400}).catch(()=>'');
   console.log('App state:',{modal,toast});
   await page.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
  }
  throw error;
 } finally {
  const timer=setTimeout(()=>app.process().kill(),5000);
  try {await app.close();}finally{clearTimeout(timer);}
 }
}
main().catch(()=>{process.exitCode=1;});
