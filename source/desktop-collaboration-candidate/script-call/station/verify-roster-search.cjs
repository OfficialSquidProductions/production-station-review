'use strict';

const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict');
const path=require('node:path');
const version=require('./electron-builder.json').extraMetadata.version;
const executablePath=path.resolve('../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const title='Synthetic Roster '+Date.now();

async function callView(app,desk,view){
 const button=desk.locator(`[data-call-view="${view}"]`);
 await button.click();
 await expect(button).toHaveAttribute('aria-current','page');
 const call=app.windows().find(win=>win.url().startsWith('callsheet:'));
 assert(call);
 call.setDefaultTimeout(10000);
 return call;
}
const saved=call=>expect(call.locator('#save-state')).toHaveText('Saved on this device');
const roster=(call,type)=>call.locator(`[data-master="${type}"]`).click();
const visible=call=>call.locator('[data-roster-person]:visible h3');
const person=(call,name)=>call.locator('[data-roster-person]').filter({has:call.getByRole('heading',{name,exact:true})});
const read=call=>call.evaluate(async()=>api.request('get',{id:project.id}));

async function run(){
 const app=await electron.launch({executablePath,env:{...process.env,STATION_QA_BACKGROUND:'1'},timeout:30000});
 try{
  const desk=await app.firstWindow();
  const info=await app.evaluate(({app,BrowserWindow})=>({profile:app.getPath('userData'),version:app.getVersion(),shown:BrowserWindow.getAllWindows().some(w=>w.isVisible())}));
  assert(info.version===version&&info.profile.endsWith('Production Station QA '+version)&&!info.shown);
  await expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:15000});
  await desk.locator('#new-open').click();
  await desk.locator('[data-field="modal-value"]').fill(title);
  await desk.locator('#modal-ok').click();
  await desk.locator('#import-open').click();
  await desk.locator('#paste-script').fill('INT. FIXTURE STAGE - DAY #1#\n\nMIRA\nA fictional line.\n\nCAL\nAnother fictional line.');
  await desk.locator('#import-submit').click();
  await expect(desk.locator('#scene-picker option')).toHaveCount(1);
  await desk.locator('[data-view="schedule"]').click();
  await desk.locator('.board-toolbar [data-action="add-day"]').click();
  await desk.locator('[data-view="workspace"]').click();
  await desk.locator('#move-target').selectOption('0');
  await desk.locator('[data-action="move-scene"]').click();

  const call=await callView(app,desk,'production');
  await roster(call,'cast');
  await expect(visible(call)).toHaveText(['MIRA','CAL']);
  const linked=person(call,'MIRA');
  await linked.locator('[data-bind$=".name"]').fill('Avery Fixture');
  await expect(visible(call).first()).toHaveText('MIRA - Avery Fixture');
  await saved(call);

  // Seed additional synthetic cast cases that cannot be created from the
  // linked Planning roster, plus enough crew to exercise long-list scrolling.
  await call.evaluate(async()=>{
   const member=(id,type,fields)=>({id,type,name:'',role:'',character:'',department:'',email:'',phone:'',...fields});
   project.people.push(
    member('qa-cast-mixed','cast',{character:'Écho Prime',name:'Riley & Finch',castNumber:'X-42'}),
    member('qa-cast-performer','cast',{name:'Performer Only'}),
    member('qa-cast-blank','cast',{}),
    member('qa-crew-light','crew',{name:'Drew Fixture',role:'Best Boy',department:'Lighting'}),
    ...Array.from({length:12},(_,i)=>member('qa-crew-'+i,'crew',{name:'Workperson '+(i+1),role:'Recordist',department:'Sound'}))
   );
   mark();await flush();renderProduction();
  });
  await expect(visible(call)).toHaveText(['MIRA - Avery Fixture','CAL','Écho Prime - Riley & Finch','Performer Only','Unnamed cast member']);
  const before=await read(call);
  const search=call.getByRole('searchbox',{name:'Search cast',exact:true});
  await expect(search).toHaveAttribute('aria-controls','roster-list');
  for(const [query,names] of [
   ['mIrA',['MIRA - Avery Fixture']],['avery fixture',['MIRA - Avery Fixture']],['éCHO FINCH',['Écho Prime - Riley & Finch']],
   ['X-42',['Écho Prime - Riley & Finch']],['performer only',['Performer Only']],['xyzzy',[]]
  ]){
   await search.fill(query);
   await expect(search).toBeFocused();
   await expect(visible(call)).toHaveText(names);
  }
  await expect(call.locator('#roster-status')).toHaveText('No matching cast members.');
  await call.getByRole('button',{name:'Clear cast search'}).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(visible(call)).toHaveCount(5);
  await search.pressSequentially('CAL');
  await expect(visible(call)).toHaveText(['CAL']);
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(visible(call)).toHaveCount(5);
  assert.deepEqual(await read(call),before);
  await search.fill('MIRA');
  await call.getByRole('button',{name:'Cast availability'}).click();
  await expect(call.locator('#availability-table-wrap')).toBeVisible();
  assert.equal(await call.locator('[data-av-person][data-av-col="0"]').count(),5);
  await call.locator('#modal-close').click();
  await expect(search).toHaveValue('MIRA');

  await roster(call,'crew');
  const crew=call.getByRole('searchbox',{name:'Search crew',exact:true}),list=call.locator('#roster-list');
  await expect(crew).toHaveValue('');
  await expect(visible(call)).toHaveCount(13);
  await expect.poll(()=>list.evaluate(el=>el.scrollHeight-el.clientHeight)).toBeGreaterThan(100);
  await list.evaluate(el=>el.scrollTop=300);
  const scroll=await list.evaluate(el=>el.scrollTop);
  assert(scroll>0);
  await expect(crew).toBeInViewport();
  for(const [query,names] of [['DREW',['Drew Fixture']],['beST boy',['Drew Fixture']],['lIgHTing',['Drew Fixture']]]){
   await crew.fill(query);
   await expect(crew).toBeFocused();
   await expect(visible(call)).toHaveText(names);
  }
  assert.equal(await list.evaluate(el=>el.scrollTop),0);
  const drew=person(call,'Drew Fixture'),department=drew.locator('[data-bind$=".department"]');
  await department.fill('Grip');
  await expect(department).toBeFocused();
  await expect(drew).toBeVisible();
  await crew.focus();
  await expect(call.locator('#roster-status')).toHaveText('No matching crew members.');
  await crew.fill('Grip');
  await expect(visible(call)).toHaveText(['Drew Fixture']);
  await roster(call,'cast');
  await expect(search).toHaveValue('MIRA');
  await roster(call,'crew');
  await expect(crew).toHaveValue('Grip');
  await call.getByRole('button',{name:'Crew availability'}).click();
  await expect(call.locator('#availability-table-wrap')).toBeVisible();
  await expect(call.locator('#availability-table-wrap')).toContainText('Workperson 1');
  await call.locator('#modal-close').click();

  await call.getByRole('button',{name:'+ Add crew member',exact:true}).click();
  await expect(crew).toHaveValue('');
  const added=person(call,'New crew member').locator('[data-bind$=".name"]');
  await expect(added).toBeFocused();
  await added.fill('Added Fixture');
  await saved(call);
  await crew.fill('Added Fixture');
  await expect(visible(call)).toHaveText(['Added Fixture']);
  const card=person(call,'Added Fixture'),id=await card.getAttribute('data-roster-person');
  await card.getByRole('button',{name:'Delete Crew: Added Fixture'}).click();
  await call.locator('#modal').getByRole('button',{name:'Delete Crew',exact:true}).click();
  await expect(call.locator('#modal')).toBeHidden();
  await expect(crew).toHaveValue('Added Fixture');
  await expect(call.locator('#roster-status')).toHaveText('No matching crew members.');
  await call.getByRole('button',{name:'Deleted crew (1)',exact:true}).click();
  await call.getByRole('button',{name:'Restore Added Fixture',exact:true}).click();
  await expect(visible(call)).toHaveText(['Added Fixture']);
  assert.equal(await card.getAttribute('data-roster-person'),id);
  console.log('PASS Cast and Crew fields, casing, case-insensitive matching, no-match state, clear/Escape, focus and independent tab state, long roster scrolling, availability, adding and restoring the same crew ID');

  const daily=await callView(app,desk,'daily');
  await daily.locator('[data-section="cast"]').click();
  await expect(daily.locator('[data-call-card]>summary').filter({hasText:'Avery Fixture'})).toContainText(/Avery Fixture.*MIRA/);
  await expect(daily.locator('#preview canvas').first()).toBeVisible({timeout:16000});
  const print=await daily.locator('#preview canvas').evaluateAll(pages=>pages.map(p=>p.getAttribute('aria-label')).join(' '));
  assert(print.includes('Avery Fixture')&&print.includes('MIRA')&&!print.includes('MIRA - Avery Fixture'));
  console.log('PASS Character-first labels are confined to the Production Info roster. The Daily Sheet card and print preview retain their separate name and character presentation');
 }finally{
  for(const win of app.windows())if(win.url().startsWith('callsheet:'))await win.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
  const timer=setTimeout(()=>app.process().kill(),7000);
  try{await app.close();}finally{clearTimeout(timer);}
 }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
