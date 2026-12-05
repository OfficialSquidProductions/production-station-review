'use strict';

const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {PDFDocument,StandardFonts}=require('../../desk/web/vendor/pdf-lib/dist/pdf-lib.min.js');

const version=require('./electron-builder.json').extraMetadata.version;
const executablePath=path.resolve('../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const out=path.resolve('../evidence',version,'shots-'+Date.now());
const title='Synthetic Shared Page '+Date.now();
const selection=page=>page.locator('#shot-scene');
const rows=page=>page.locator('#shot-list .shot-row');
const labels=page=>rows(page).locator('.shot-row-top > strong');
const days=page=>rows(page).locator('.shot-day');
const row=(page,number)=>rows(page).filter({has:page.getByText(number,{exact:true})});
const saved=page=>expect(page.locator('#save-status')).toHaveText('✓ Saved',{timeout:13000});

async function launch(){
 const app=await electron.launch({executablePath,env:{...process.env,STATION_QA_BACKGROUND:'1'},timeout:30000});
 const desk=await app.firstWindow();
 desk.setDefaultTimeout(9000);
 const info=await app.evaluate(({app,BrowserWindow})=>({
  profile:app.getPath('userData'),version:app.getVersion(),shown:BrowserWindow.getAllWindows().some(w=>w.isVisible())
 }));
 assert(info.version===version&&info.profile.endsWith('Production Station QA '+version)&&!info.shown);
 await saved(desk);
 return {app,desk,profile:info.profile};
}
async function view(desk,key){
 const button=desk.locator(`[data-view="${key}"]`);
 await button.click();
 await expect(button).toHaveAttribute('aria-current','page');
}
async function move(desk,sceneId,day){
 await view(desk,'workspace');
 await desk.locator('#scene-picker').selectOption(sceneId);
 await desk.locator('#move-target').selectOption(day);
 await desk.locator('[data-action="move-scene"]').click();
 await saved(desk);
}
async function download(app,click,destination){
 await app.evaluate(({session},destination)=>{
  session.defaultSession.prependOnceListener('will-download',(_,item)=>item.setSavePath(destination));
 },destination);
 await click();
 await expect.poll(()=>fs.stat(destination).then(s=>s.size).catch(()=>0),{timeout:14000}).toBeGreaterThan(0);
 return fs.readFile(destination);
}

async function run(){
 await fs.mkdir(out,{recursive:true});
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Courier);
 pdf.addPage().drawText('SYNTHETIC TEST SCRIPT',{x:90,y:650,size:12,font});
 const script=pdf.addPage();
 script.drawText('EXT. GARDEN - DAY\nA fictional winding path.\n\nINT. CONTROL ROOM - DAY\nAn empty synthetic control room.',{
  x:90,y:680,size:12,font,lineHeight:20
 });
 const source=path.join(out,'synthetic-shared-page.pdf');
 await fs.writeFile(source,await pdf.save());
 let {app,desk,profile}=await launch();
 try{
  const notice=desk.getByRole('button',{name:'Hide crash notification'});
  if(await notice.isVisible())await notice.click();
  await desk.locator('#new-open').click();
  await desk.locator('[data-field="modal-value"]').fill(title);
  await desk.locator('#modal-ok').click();
  await desk.locator('#import-open').click();
  await desk.locator('#paste-script').fill('EXT. GARDEN - DAY #1#\n\nA winding path.\n\nINT. CONTROL ROOM - DAY #2#\n\nAn empty room.\n\nINT. WORKSHOP - DAY #2A#\n\nA synthetic workshop.\n\nEXT. RAMP - DAY #10#\n\nA loading ramp.\n\nEXT. SIDE GATE - DAY #02#\n\nA side gate.');
  await desk.locator('#import-submit').click();
  await expect(desk.locator('#scene-picker option')).toHaveCount(5);
  await view(desk,'schedule');
  await desk.locator('.board-panel [data-action="calendar-settings"]').click();
  await desk.locator('[data-field="start-date"]').fill('2026-11-30');
  await desk.locator('#settings-submit').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await view(desk,'lined');
  await desk.locator('#lined-file').setInputFiles(source);
  await expect(desk.locator('#lined-canvas')).toBeVisible({timeout:18000});
  await saved(desk);
  const workspaceFile=path.join(profile,'planning','workspace.json');
  const read=async()=>JSON.parse(await fs.readFile(workspaceFile,'utf8'));
  const fixture=await read(),project=fixture.projects.find(p=>p.project===title);
  assert(project&&fixture.activeProject===project.id);
  const scene=number=>project.breakdowns.find(b=>b.type==='scene'&&b.scene===number).id;
  await move(desk,scene('2'),'0');
  const ready=await read(),legacy=ready.projects.find(p=>p.id===project.id);
  await app.close();

  // Inject data written by the previous build into the isolated, closed QA profile.
  for(const breakdown of legacy.breakdowns)breakdown.scriptPage='2';
  const legacyShots=[
   ['shot-one','1','.1','First scene wide','Ready'],
   ['shot-two-a','1','2.1','Control room wide','Ready'],
   ['shot-two-b','1','2.2','Console detail','Planned'],
   ['shot-suffix','10','2a.1','Workshop setup','Planned'],
   ['shot-ten','2A','10.1','Ramp setup','Done'],
   ['shot-custom','02','VFX.01','Custom dotted label','Planned'],
   ['shot-legacy','02','A','Legacy alpha label','Planned']
  ];
  legacy._shots=legacyShots.map(([id,parent,number,description,status])=>({
   id,created:'2026-11-30T12:00:00.000Z',sceneId:scene(parent),number,description,status,
   camera:'B',lens:'40',size:'Wide',movement:'Pan',equipment:'Dolly',setupMinutes:3,shootMinutes:8,actualMinutes:12,
   takes:3,circleTake:'2',priority:'Preferred',notes:'Retain synthetic metadata'
  }));
  legacy._linedScript.numbering={[scene('1')]:'2.2'};
  const document=legacy._linedScript.documents[0];
  document.marks=legacyShots.slice(0,3).map(([id],i)=>({
   id:'mark-'+id,type:'coverage',shotId:id,page:1,space:'page',style:i===2?'wavy':'solid',
   start:[0.26+i*0.18,0.16+i*0.1],end:[0.26+i*0.18,0.28+i*0.1],
   color:'#a11334',width:3,note:'Synthetic timing '+i
  }));
  assert.equal(await fs.stat(workspaceFile).then(stat=>stat.isFile()),true);
  await fs.writeFile(workspaceFile,JSON.stringify(ready));
  ({app,desk,profile}=await launch());
  await expect(desk.locator('#production-title')).toHaveValue(title);
  const migrated=await read(),persisted=migrated.projects.find(p=>p.id===project.id);
  const expected=structuredClone(ready),expectedProject=expected.projects.find(p=>p.id===project.id);
  const assignments=new Map([['shot-two-a',['2','.1']],['shot-two-b',['2','.2']],['shot-suffix',['2A','.1']],['shot-ten',['10','.1']]]);
  for(const shot of expectedProject._shots){
   const pair=assignments.get(shot.id);
   if(pair)Object.assign(shot,{sceneId:scene(pair[0]),number:pair[1]});
  }
  expectedProject._linedScript.numbering={[scene('2')]:'.2'};
  assert.deepEqual(migrated,expected);
  await view(desk,'shots');
  await expect(labels(desk)).toHaveText(['1.1','2.1','2.2','2A.1','10.1','VFX.01','02A']);
  await selection(desk).selectOption(scene('1'));
  await expect(labels(desk)).toHaveText(['1.1']);
  await selection(desk).selectOption(scene('2'));
  await expect(labels(desk)).toHaveText(['2.1','2.2']);
  await expect(days(desk)).toHaveText(['Day 1','Day 1']);
  await expect(desk.locator('#shot-editor [data-shot-field="sceneId"]')).toHaveValue(scene('2'));
  await expect(desk.locator('.shot-coverage')).toContainText('p. 2');
  await expect(desk.locator('.shot-coverage')).toContainText('Synthetic timing 1');
  await selection(desk).selectOption(scene('10'));
  await expect(labels(desk)).toHaveText(['10.1']);
  await selection(desk).selectOption(scene('2A'));
  await expect(labels(desk)).toHaveText(['2A.1']);
  await selection(desk).selectOption(scene('02'));
  await expect(labels(desk)).toHaveText(['VFX.01','02A']);
  console.log('PASS legacy repair after launching bundled Mac executable, exact 1/10/2A/02 scene filters, same page links and unchanged metadata');

  await selection(desk).selectOption('all');
  const dayFilter=desk.locator('#shot-day');
  await dayFilter.selectOption('0');
  await expect(labels(desk)).toHaveText(['2.1','2.2']);
  const statuses=desk.locator('#shot-status');
  await statuses.selectOption('Ready');
  await expect(labels(desk)).toHaveText(['2.1']);
  await statuses.selectOption('all');
  const search=desk.locator('#shot-search');
  await search.fill('Synthetic timing 2');
  await expect(labels(desk)).toHaveText(['2.2']);
  await search.fill('');
  await desk.screenshot({path:path.join(out,'day-one-shots.png')});
  const csv=String(await download(app,()=>desk.locator('[data-shot-action="csv"]').click(),path.join(out,'day-one.csv')));
  assert.match(csv,/"Day 1","2","2\.1","Control room wide"/);
  assert.match(csv,/"Day 1","2","2\.2","Console detail"/);
  assert.doesNotMatch(csv,/"1\.1"/);
  await desk.locator('#export-open').click();
  const scenic=JSON.parse(await download(app,()=>desk.locator('#export-scenic').click(),path.join(out,'synthetic.scenic')));
  assert.deepEqual(scenic.scenes.find(s=>s.title==='Scene 2').shotList.map(s=>[s.scene,s.number,s.day]),
   [['2','2.1','Day 1'],['2','2.2','Day 1']]);
  assert.deepEqual(scenic.scenes.find(s=>s.title==='Scene 1').shotList.map(s=>s.number),['1.1']);
  await desk.locator('#modal').press('Escape');
  await expect(desk.locator('#modal')).toBeHidden();

  await view(desk,'schedule');
  await desk.locator('[data-action="new-scenario"]').click();
  await desk.locator('[data-field="modal-value"]').fill('Synthetic alternate');
  await desk.locator('#modal-ok').click();
  await expect(desk.locator('#scenario-picker')).toHaveValue('1');
  await move(desk,scene('2'),'1');
  await view(desk,'shots');
  await dayFilter.selectOption('1');
  await expect(labels(desk)).toHaveText(['2.1','2.2']);
  await expect(days(desk)).toHaveText(['Day 2','Day 2']);
  await desk.locator('#scenario-picker').selectOption('0');
  await expect(labels(desk)).toHaveCount(0);
  await dayFilter.selectOption('0');
  await expect(labels(desk)).toHaveText(['2.1','2.2']);
  await desk.locator('#scenario-picker').selectOption('1');
  await expect(labels(desk)).toHaveCount(0);
  await move(desk,scene('2'),'unscheduled');
  await view(desk,'shots');
  await dayFilter.selectOption('unscheduled');
  await selection(desk).selectOption(scene('2'));
  await expect(labels(desk)).toHaveText(['2.1','2.2']);
  await expect(days(desk)).toHaveText(['Unscheduled','Unscheduled']);
  await desk.locator('#scenario-picker').selectOption('0');
  await expect(labels(desk)).toHaveCount(0);
  await dayFilter.selectOption('all');
  await expect(days(desk)).toHaveText(['Day 1','Day 1']);
  console.log('PASS day/status/search filters, schedule variants, scene move, unscheduling, CSV day and Scenic grouping');

  const numberInput=desk.locator('[data-shot-field="number"]');
  await row(desk,'2.2').locator('[data-shot-select]').click();
  await numberInput.fill('1.8');
  await numberInput.press('Tab');
  await expect(desk.locator('#toast')).toContainText('starts with scene 1');
  await expect(numberInput).toHaveValue('.2');
  await numberInput.fill('2.5');
  await numberInput.press('Enter');
  await expect(labels(desk)).toHaveText(['2.1','2.5']);
  await desk.locator('#add-scene').click();
  await expect(desk.locator('#new-shot-scene')).toHaveValue(scene('2'));
  await desk.locator('#new-shot-description').fill('Synthetic extra shot');
  await desk.locator('#new-shot-number').fill('10.3');
  await desk.locator('#new-shot-save').click();
  await expect(desk.locator('#modal-error')).toContainText('starts with scene 10');
  await desk.locator('#new-shot-scene').selectOption(scene('10'));
  await desk.locator('#new-shot-number').fill('10.3');
  await desk.locator('#new-shot-save').click();
  await expect(desk.locator('#modal')).toBeHidden();
  await selection(desk).selectOption(scene('10'));
  await expect(labels(desk)).toHaveText(['10.1','10.3']);
  await row(desk,'10.3').locator('[data-shot-select]').click();
  await desk.locator('[data-shot-field="sceneId"]').selectOption(scene('2A'));
  await expect(labels(desk)).toHaveText(['10.1']);
  await selection(desk).selectOption(scene('2A'));
  await expect(labels(desk)).toHaveText(['2A.1','2A.3']);
  await saved(desk);

  await view(desk,'lined');
  await expect(desk.locator('#lined-canvas')).toBeVisible({timeout:18000});
  if(await desk.locator('#lined-continuous').isChecked())await desk.locator('#lined-continuous').uncheck();
  if(await desk.locator('#lined-next').isEnabled())await desk.locator('#lined-next').click();
  const mark=desk.locator('[data-lined-mark="mark-shot-two-b"]');
  await expect(mark).toHaveAttribute('aria-label',/^Coverage line 2\.5/);
  await mark.locator('.lined-hit').first().click();
  await expect(desk.locator('#lined-shot')).toHaveValue('shot-two-b');
  await desk.locator('#lined-renumber').click();
  await desk.locator('#lined-renumber-value').fill('10.8');
  await desk.locator('#lined-renumber-save').click();
  await expect(desk.locator('#modal-error')).toContainText('starts with scene 10');
  await desk.locator('#lined-renumber-value').fill('2.7');
  await desk.locator('#lined-renumber-save').click();
  await expect(desk.locator('#modal')).toBeHidden();
  await expect(mark).toHaveAttribute('aria-label',/^Coverage line 2\.7/);
  await desk.locator('#lined-new-shot').click();
  await desk.locator('#lined-new-scene').selectOption(scene('2'));
  await expect(desk.locator('#lined-new-number')).toHaveValue('.8');
  await desk.locator('#lined-new-number').fill('1.9');
  await desk.locator('#lined-create-shot').click();
  await expect(desk.locator('#modal-error')).toContainText('starts with scene 1');
  await desk.locator('#modal-cancel').click();
  const lined=await download(app,()=>desk.locator('#lined-export').click(),path.join(out,'lined-export.pdf'));
  assert.equal((await PDFDocument.load(lined)).getPageCount(),2);
  await saved(desk);
  const finalProject=(await read()).projects.find(p=>p.id===persisted.id);
  assert.deepEqual(finalProject._linedScript.documents,persisted._linedScript.documents);
  assert.equal(finalProject._shots.find(s=>s.id==='shot-two-b').number,'.7');
  console.log('PASS creation, scene move via Shot List, renumbering in both views, exact linked line identities, and lined PDF export');
  console.log('Synthetic evidence:',out);
 }catch(error){
  console.error(error);
  await desk.screenshot({path:path.join(out,'failure.png'),timeout:1800}).catch(()=>{});
  await desk.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
  throw error;
 }finally{
  const timer=setTimeout(()=>app.process().kill(),7000);
  try{await app.close();}catch{}finally{clearTimeout(timer);}
 }
}
run().catch(()=>{process.exitCode=1;});
