'use strict';

const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const version=require('./electron-builder.json').extraMetadata.version;
const bin=path.resolve('../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const out=path.resolve('../evidence',version,'availability-'+Date.now());
const title='Synthetic Calendars '+Date.now();
const thursday='2026-12-31',friday='2027-01-01',tuesday='2027-01-05';
const show=(desk,view)=>desk.locator(`[data-view="${view}"]`).click();
const save=desk=>expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:12000});

async function launch(){
 const app=await electron.launch({executablePath:bin,timeout:30000});
 const settings=await app.evaluate(({app})=>({version:app.getVersion(),profile:app.getPath('userData')}));
 assert(settings.version===version&&settings.profile.endsWith('Production Station QA '+version));
 const desk=await app.firstWindow();
 desk.setDefaultTimeout(9000);
 await save(desk);
 return {app,desk};
}
async function production(desk,app,type){
 await desk.locator('[data-call-view="production"]').click();
 await expect(desk.locator('[data-call-view="production"]')).toHaveAttribute('aria-current','page');
 const call=app.windows().find(page=>page.url().startsWith('callsheet:'));
 assert(call);
 call.setDefaultTimeout(9000);
 await call.locator(`[data-master="${type}"]`).click();
 return call;
}
function table(call){
 const modal=call.locator('#modal');
 const wrap=modal.locator('#availability-table-wrap');
 const date=modal.locator('#availability-jump');
 const columns=wrap.locator('th[data-availability-date]');
 const header=iso=>wrap.locator(`th[data-availability-date="${iso}"]`);
 const cell=iso=>wrap.locator(`button[data-av-date="${iso}"]`).first();
 const next=modal.getByRole('button',{name:'Next Week',exact:true});
 const last=modal.getByRole('button',{name:'Last Week',exact:true});
 const undo=modal.getByRole('button',{name:'Undo availability',exact:true});
 const redo=modal.getByRole('button',{name:'Redo availability',exact:true});
 const jump=async value=>{await date.fill(value);await date.press('Enter');};
 const change=async(iso,state)=>{
  await cell(iso).click();
  await call.locator('#availability-state').selectOption(state);
  await call.locator('#availability-cell-save').click();
  await expect(call.locator('#availability-editor')).toBeHidden();
  await expect(cell(iso)).toHaveClass(new RegExp(state));
 };
 return {modal,wrap,date,columns,header,cell,next,last,undo,redo,jump,change};
}
async function backdrop(call,modal){
 const box=await modal.boundingBox();
 assert(box&&box.y>4,JSON.stringify(box));
 return {x:Math.round(box.x+box.width/2),y:Math.round(box.y/2)};
}

async function run(){
 await fs.mkdir(out,{recursive:true});
 let {app,desk}=await launch();
 try{
  const notice=desk.getByRole('button',{name:'Hide crash notification'});
  if(await notice.isVisible())await notice.click();
  await desk.locator('#new-open').click();
  await desk.locator('[data-field="modal-value"]').fill(title);
  await desk.locator('#modal-ok').click();
  await desk.locator('#import-open').click();
  const scenes=[
   ['10','BACKLOT','Fictional crane passes.'],
   ['2B','VARIATION','Fictional slate.'],
   ['2','INTERVIEW','ROBIN\nThis is a synthetic test.'],
   ['1','STAGE','Fictional crane moves.'],
   ['2A','ANNEX','Fictional cart.'],
   ['02','ALLEY','Fictional truck.']
  ];
  await desk.locator('#paste-script').fill(scenes.map(([n,slug,text])=>`INT. ${slug} - DAY #${n}#\n\n${text}`).join('\n\n'));
  await desk.locator('#import-submit').click();
  await expect(desk.locator('#scene-picker option')).toHaveCount(scenes.length);
  await show(desk,'schedule');
  await expect(desk.locator('#project-eyebrow')).toBeHidden();
  await expect(desk.locator('#page-subtitle')).toBeHidden();
  const titleBox=desk.locator('#production-title');
  assert(await titleBox.evaluate(input=>parseFloat(getComputedStyle(input).fontSize))>40);
  await titleBox.fill(title+' Revised');
  await titleBox.press('Enter');
  await save(desk);
  const holding=desk.locator('.boneyard[data-index="1"]');
  const holdingNumbers=holding.locator('.strip-number');
  await expect(holdingNumbers).toHaveText(['1','2','02','2A','2B','10']);
  const originalIds=await holding.locator('[data-strip]').evaluateAll(rows=>Object.fromEntries(rows.map(row=>[row.querySelector('.strip-number').textContent,row.dataset.strip])));
  const persistedOrder=async()=>{
   await save(desk);
   const profile=await app.evaluate(({app})=>app.getPath('userData'));
   const contents=JSON.parse(await fs.readFile(path.join(profile,'planning','workspace.json'),'utf8'));
   const current=contents.projects.find(p=>p.project===title+' Revised');
   return current.stripboards[0].boards[1].breakdownIds.flat();
  };
  assert.deepEqual(await persistedOrder(),scenes.map(([n])=>originalIds[n]));
  const search=desk.locator('#holding-search');
  await search.fill('fictional crane');
  await expect(holding.locator('.strip:visible .strip-number')).toHaveText(['1','10']);
  await search.fill('');
  await desk.locator('.board-panel [data-action="calendar-settings"]').click();
  await desk.locator('[data-field="start-date"]').fill(thursday);
  await desk.locator('#settings-submit').click();
  const addDay=desk.locator('.board-toolbar [data-action="add-day"]');
  await addDay.click();
  await addDay.click();
  await expect(desk.locator('[data-station-date]').nth(1)).toHaveText(/Jan 1/);
  const day=desk.locator('.station-day-strips').first();
  const strip=n=>holding.locator(`[data-strip="${originalIds[n]}"] .strip-heading`);
  await strip('10').dragTo(day);
  await expect(day.locator('.strip-number')).toHaveText(['10']);
  await strip('1').dragTo(desk.locator('.day-total').first());
  await expect(day.locator('.strip-number')).toHaveText(['10','1']);
  await day.locator(`[data-strip="${originalIds['10']}"] .strip-heading`).dragTo(holding.locator('[data-strip]').first());
  await expect(day.locator('.strip-number')).toHaveText(['1']);
  await expect(holdingNumbers).toHaveText(['2','02','2A','2B','10']);
  const beforeDrag=await persistedOrder();
  await strip('2').dragTo(holding.locator('[data-strip]').last());
  assert.deepEqual(await persistedOrder(),beforeDrag);
  console.log('PASS editable Shooting schedule title, stable natural ordering, search, saved order and real stripboard drag both ways');

  let call=await production(desk,app,'crew');
  await call.locator('[data-action="add-crew"]').click();
  await call.locator('.master-card [data-bind$=".name"]').fill('Synthetic Crew');
  await call.evaluate(()=>window.qaUnderlyingClicks=0);
  await call.evaluate(()=>document.getElementById('content').addEventListener('click',()=>window.qaUnderlyingClicks++));
  await call.locator('[data-action="availability-crew"]').click();
  let av=table(call);
  await expect(av.modal.locator('h2')).toHaveText('Crew availability');
  await expect(av.columns.locator('time')).toHaveText(['12/27/2026','12/28/2026','12/29/2026','12/30/2026','12/31/2026','01/01/2027','01/02/2027']);
  await expect(av.columns.locator('small')).toHaveText([/^Sun/,/^Mon/,/^Tue/,/^Wed/,/^Thu/,/^Fri/,/^Sat/]);
  await expect(av.modal.locator('.availability-grid > p').first()).toContainText('Production span: 12/31/2026 – 01/01/2027');
  await expect(av.modal).not.toContainText('All changes save with this project');
  await expect(av.date).toHaveAttribute('placeholder','MM/DD/YYYY');
  await expect(av.header(thursday)).toHaveClass(/scheduled-date/);
  await expect(av.header(friday)).toHaveClass(/scheduled-date/);
  await expect(av.header('2027-01-02')).not.toHaveClass(/scheduled-date/);
  assert.notEqual(await av.header(thursday).evaluate(th=>getComputedStyle(th).backgroundColor),
   await av.header('2027-01-02').evaluate(th=>getComputedStyle(th).backgroundColor));
  await av.jump('02/30/2027');
  await expect(av.date).toHaveAttribute('aria-invalid','true');
  await expect(av.modal.locator('#modal-error')).toContainText('MM/DD/YYYY');
  await av.jump('1/1/2027');
  await expect(av.date).toHaveValue('01/01/2027');
  const picker=av.modal.locator('[aria-controls="availability-jump-calendar"]');
  await picker.click();
  await expect(av.modal.locator('#availability-jump-calendar [data-picker-grid] > b')).toHaveText(['Sun','Mon','Tue','Wed','Thu','Fri','Sat']);
  await av.modal.locator('[data-picker-date="2027-01-03"]').click();
  await expect(av.columns.last()).toHaveAttribute('data-availability-date','2027-01-09');
  await av.modal.getByRole('button',{name:'First production date'}).click();
  await expect(av.columns.first()).toHaveAttribute('data-availability-date','2026-12-27');
  await av.modal.getByRole('button',{name:'Last production date'}).click();
  await expect(av.columns.first()).toHaveAttribute('data-availability-date','2026-12-27');
  await call.screenshot({path:path.join(out,'crew-year-boundary.png')});

  await av.change(thursday,'all-day');
  await av.next.click();
  await av.change(tuesday,'unavailable');
  await av.last.click();
  await av.undo.click();
  await expect(av.modal.locator('#availability-status')).toHaveText('Availability undone for 01/05/2027.');
  await expect(av.cell(thursday)).toHaveClass(/all-day/);
  await av.wrap.focus();
  await call.keyboard.press('Meta+z');
  await expect(av.cell(thursday)).toHaveClass(/unknown/);
  await expect(av.undo).toBeDisabled();
  await av.wrap.focus();
  await call.keyboard.press('Meta+Shift+z');
  await expect(av.cell(thursday)).toHaveClass(/all-day/);
  await av.redo.click();
  await expect(av.modal.locator('#availability-status')).toHaveText('Availability redone for 01/05/2027.');
  await expect(av.redo).toBeDisabled();
  const filter=av.modal.locator('#availability-search');
  await filter.focus();
  await call.keyboard.type('xyz');
  await expect(filter).toHaveValue('xyz');
  await call.keyboard.press('Meta+z');
  await expect(filter).toHaveValue('xy');
  await call.keyboard.press('Meta+Shift+z');
  await expect(filter).toHaveValue('xyz');
  await filter.fill('');
  await expect(av.cell(thursday)).toHaveClass(/all-day/);
  await expect(av.undo).toBeEnabled();
  console.log('PASS seven-day UTC year boundary, typed and calendar date jumps, committed cross-week Undo/Redo, and native input undo');

  await av.cell(friday).click();
  const editor=call.locator('#availability-editor');
  await call.locator('#availability-state').selectOption('windows');
  const windowInput=editor.locator('[data-av-start]').first();
  await windowInput.focus();
  await call.keyboard.press('End');
  const existing=await windowInput.inputValue();
  await call.keyboard.type('x');
  await call.keyboard.press('Meta+z');
  await expect(windowInput).toHaveValue(existing);
  const point=await backdrop(call,editor);
  await call.mouse.click(point.x,point.y);
  await expect(editor).toBeVisible();
  await call.keyboard.press('Escape');
  await expect(editor).toBeHidden();
  await expect(av.modal).toBeVisible();
  const outer=await backdrop(call,av.modal);
  const heading=await av.modal.locator('h2').boundingBox();
  await call.mouse.move(heading.x+15,heading.y+10);
  await call.mouse.down();
  await call.mouse.move(outer.x,outer.y,{steps:6});
  await call.mouse.up();
  await expect(av.modal).toBeVisible();
  const before=await call.evaluate(()=>window.qaUnderlyingClicks);
  await call.mouse.click(outer.x,outer.y);
  await expect(av.modal).toBeHidden();
  assert.equal(await call.evaluate(()=>window.qaUnderlyingClicks),before);
  await call.locator('[data-action="availability-crew"]').click();
  await expect(av.cell(thursday)).toHaveClass(/all-day/);
  await av.next.click();
  await expect(av.cell(tuesday)).toHaveClass(/unavailable/);
  await call.keyboard.press('Escape');
  await expect(av.modal).toBeHidden();

  await call.locator('[data-master="cast"]').click();
  await call.locator('[data-action="availability-cast"]').click();
  await expect(av.modal.locator('h2')).toHaveText('Cast availability');
  await expect(av.undo).toBeDisabled();
  await expect(av.header(friday)).toHaveClass(/scheduled-date/);
  await av.change(friday,'all-day');
  await av.modal.locator('#modal-close').click();
  await expect(av.modal).toBeHidden();
  console.log('PASS backdrop, drag cancellation, child editor typing/Escape, explicit close, durable edits, and separate Cast history');

  await show(desk,'schedule');
  await desk.locator('[data-station-date]').nth(1).click();
  await desk.locator('#station-new-date').fill(tuesday);
  await desk.locator('#station-date-save').click();
  await expect(desk.locator('#modal')).toBeHidden();
  await save(desk);
  call=await production(desk,app,'crew');
  await call.locator('[data-action="availability-crew"]').click();
  av=table(call);
  await av.jump('01/01/2027');
  await expect(av.header(friday)).not.toHaveClass(/scheduled-date/);
  await av.next.click();
  await expect(av.header(tuesday)).toHaveClass(/scheduled-date/);
  await expect(av.cell(tuesday)).toHaveClass(/unavailable/);
  await av.modal.locator('#modal-close').click();
  await app.close();
  ({app,desk}=await launch());
  await expect(desk.locator('#production-title')).toHaveValue(title+' Revised');
  call=await production(desk,app,'cast');
  await call.locator('[data-action="availability-cast"]').click();
  av=table(call);
  await av.jump('01/01/2027');
  await expect(av.cell(friday)).toHaveClass(/all-day/);
  await expect(av.header(friday)).not.toHaveClass(/scheduled-date/);
  await av.modal.getByRole('button',{name:'Last production date'}).click();
  await expect(av.columns.first()).toHaveAttribute('data-availability-date','2027-01-03');
  await expect(av.header(tuesday)).toHaveClass(/scheduled-date/);
  await av.modal.locator('#modal-close').click();
  console.log('PASS canonical schedule-move highlighting and Cast availability persisted through reopening the packaged app');
  console.log('Synthetic evidence:',out);
 }catch(error){
  console.error(error);
  for(const page of app.windows()){
   const label=page.url().startsWith('callsheet:')?'call':'planning';
   await page.screenshot({path:path.join(out,'failure-'+label+'.png'),timeout:2000}).catch(()=>{});
   await page.evaluate(()=>document.querySelectorAll('dialog[open]').forEach(d=>d.close())).catch(()=>{});
  }
  throw error;
 }finally{
  const timer=setTimeout(()=>app.process().kill(),5000);
  try{await app.close();}finally{clearTimeout(timer);}
 }
}
run().catch(()=>{process.exitCode=1;});
