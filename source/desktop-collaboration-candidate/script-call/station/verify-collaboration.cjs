'use strict';

const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {_electron:electron,expect}=require('playwright/test');
const {PDFDocument,StandardFonts,PDFName}=require('../../desk/web/vendor/pdf-lib/dist/pdf-lib.min.js');
const {fixture}=require('./collab-cloudflare/worker/fixture.cjs');
const http=require('node:http');
const binary=process.env.STATION_COLLAB_QA_BINARY;
const root=path.resolve(__dirname,'..');
const prefix='e2e-'+randomUUID().slice(0,10);
const title='Fictional Collaboration Station';
const marker='synthetic-private@example.invalid';
const otherTitle='Unshared fictional production';
const hiddenMetadata='synthetic-private-attachment';
async function makeOtherProject(host){
  await button(host.page,'New production').click();
  await host.page.locator('[data-field="modal-value"]').fill(otherTitle);
  await host.page.locator('#modal-ok').click();
  await saved(host.page);
  return (await snapshot(host.page)).activeProject;
}
const sessions=[];
let runtime, relay, admission, disconnected=false;
const traffic=[];
let signalLeaked=false;
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const panel=page=>page.locator('#station-collab');
const request=(page,action,data={})=>page.evaluate(({action,data})=>window.stationCollaboration.request(action,data),{action,data});
const state=page=>request(page,'status');
const until=(page,predicate)=>expect.poll(async()=>predicate(await state(page)),{timeout:22000}).toBeTruthy();
const saved=page=>expect(page.locator('#save-status')).toHaveText('✓ Saved',{timeout:15000});
const sha=bytes=>createHash('sha256').update(Buffer.from(bytes)).digest('hex');
const snapshot=async page=>page.evaluate(()=>fetch('/api/workspace').then(result=>result.json()));
const active=workspace=>workspace.projects.find(item=>item.id===workspace.activeProject);
const field=(page,suffix)=>page.locator(`[data-bind$=".${suffix}"]`);
async function show(planner,app,view){
  const nav=planner.locator(`[data-call-view="${view}"]`);
  await nav.click();
  await expect(nav).toHaveAttribute('aria-current','page');
  const call=app.windows().find(page=>page.url().startsWith('callsheet:'));
  assert(call);
  return call;
}
async function plan(page,view){
  const nav=page.locator(`[data-view="${view}"]`);
  await nav.click();
  await expect(nav).toHaveAttribute('aria-current','page');
}
async function open(seat,url){
  const app=await electron.launch({
    ...(binary?{executablePath:binary}:{args:[root],cwd:root}),
    env:{...process.env,STATION_COLLAB_QA:'1',STATION_QA_BACKGROUND:'1',STATION_QA_SEAT:prefix+'-'+seat,
      STATION_QA_SIGNAL_ENDPOINT:url,STATION_QA_SIGNAL_ADMISSION:admission[seat==='host'?0:seat==='guest'?1:2],STATION_QA_SIGNAL_LOOPBACK:'1',STATION_QA_SIGNAL_STUN:'0'},
    timeout:30000
  });
  sessions.push(app);
  const page=await app.firstWindow();page.setDefaultTimeout(12000);
  page.on('pageerror',error=>console.error('Renderer error:',error.message));
  const profile=await app.evaluate(({app})=>app.getPath('userData'));
  assert(profile.includes('Production Station Cloudflare QA')&&profile.endsWith(prefix+'-'+seat),profile);
  await saved(page);
  return {app,page,profile};
}
async function hostFixture(host){
  const {page,app}=host;
  await button(page,'New production').click();
  await page.locator('[data-field="modal-value"]').fill(title);
  await page.locator('#modal-ok').click();
  await page.locator('#import-open').click();
  await page.locator('#paste-script').fill('INT. SOUNDSTAGE - DAY #1#\n\nAn empty stage awaits the fictional crew.\n\nEXT. YARD - DAY #2#\n\nA test scene.');
  await page.locator('#import-submit').click();
  await expect(page.locator('#scene-picker option')).toHaveCount(2);
  await page.locator('[data-prop="6"]').fill('Fictional Soundstage');
  await plan(page,'schedule');
  await page.locator('.board-panel [data-action="calendar-settings"]').click();
  await page.locator('[data-field="start-date"]').fill('2027-01-05');
  await page.locator('#settings-submit').click();
  await page.locator('.board-toolbar [data-action="add-day"]').click();
  await page.locator('.board-toolbar [data-action="add-day"]').click();
  await plan(page,'workspace');
  await page.locator('#move-target').selectOption('0');
  await page.locator('[data-action="move-scene"]').press('Enter');
  await saved(page);
  await plan(page,'shots');
  await page.locator('#add-scene').click();
  await page.locator('#new-shot-description').fill('Fictional Wide');
  await page.locator('#new-shot-save').click();
  await page.locator('[data-shot-field="lens"]').fill('35');
  await saved(page);
  const doc=await PDFDocument.create();
  const font=await doc.embedFont(StandardFonts.Courier);
  doc.addPage().drawText('INT. SOUNDSTAGE - DAY\nSynthetic screenplay for collaboration QA.',{font,x:70,y:700,size:16,lineHeight:22});
  doc.addPage().drawText('SYNTHETIC SECOND SCRIPT PAGE',{font,x:70,y:700,size:16});
  doc.setAuthor(marker);
  await doc.attach(Buffer.from(hiddenMetadata),'local-only.txt',{mimeType:'text/plain'});
  await plan(page,'lined');
  await page.locator('#lined-file').setInputFiles({name:'fictional-screenplay.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())});
  await expect(page.locator('#lined-canvas')).toBeVisible({timeout:18000});
  await saved(page);
  const call=await show(page,app,'production');
  await call.locator('[data-master="locations"]').click();
  const location=call.locator('[data-location-card]').filter({hasText:'Fictional Soundstage'});
  await location.locator('summary').first().click();
  for(const [key,value] of Object.entries({address:'10 Fictional Lane',hospital:'Synthetic Hospital',emergencyPhone:'555-0102',parking:'Lot F'}))
    await location.locator(`[data-bind$=".${key}"]`).first().fill(value);
  await location.locator('[data-bind$=".verified"]').check();
  await call.locator('[data-master="general"]').click();
  if(await field(call,'header').count())await field(call,'header').first().fill(marker);
  await show(page,app,'daily');
  const crewCall=field(call,'overrides.generalCall');
  await crewCall.fill('08:00');
  await crewCall.press('Enter');
  await expect(call.locator('#save-state')).toHaveText('Saved on this device');
  return call;
}
async function callPreview(call){
  return call.evaluate(async()=>{
    const output=await api.request('preview',{projectId:project.id,dayId,pages:true});
    return [...output.pdf];
  });
}
async function currentSheet(call){
  return call.evaluate(async()=>{
    const state=await api.request('get',{id:project.id});
    return {project:state.project,version:state.version,dayId};
  });
}
async function issue(call){
  await call.locator('#issue').click();
  const modal=call.locator('#modal');
  await expect(modal).toBeVisible();
  if(await call.locator('#ack-warnings').count())await call.locator('#ack-warnings').check();
  const confirm=modal.getByRole('button',{name:'Issue revision',exact:true});
  if(!await confirm.count()){
    const reason=await modal.innerText();
    await call.locator('#modal-close').click();
    throw Error(reason);
  }
  await confirm.click();
  await expect(call.locator('#issue')).toHaveText('Create new draft');
  const bytes=await callPreview(call);
  await call.locator('#issue').click();
  await expect(call.locator('#issue')).toHaveText('Review & issue');
  return sha(bytes);
}
async function suggest(page,target,value){
  const out=await request(page,'acquireField',{targetId:target.id});
  assert(out.leaseId);
  await request(page,'submitSuggestion',{targetId:target.id,value,leaseId:out.leaseId});
}
async function approve(page,id,resolution){
  await request(page,'approveSuggestion',{id,resolution});
  await until(page,s=>s.suggestions.some(row=>row.id===id&&row.status==='approved'));
}
async function draw(page,shape){
  const canvas=page.locator('#lined-canvas');
  await canvas.scrollIntoViewIfNeeded();
  const box=await canvas.boundingBox();
  assert(box);
  const hit=await page.evaluate(({x,y})=>!!document.elementFromPoint(x,y)?.closest('#lined-overlay'),
    {x:box.x+box.width*shape.x1,y:box.y+box.height*shape.y1});
  assert(hit,'Coverage pointer starts on the displayed script overlay');
  await page.mouse.move(box.x+box.width*shape.x1,box.y+box.height*shape.y1);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*shape.x2,box.y+box.height*shape.y2,{steps:5});
  await page.mouse.up();
}
async function main(){
  const worker=await fixture([['host'],['guest'],['guest']]);
  runtime=worker.runtime;
  admission=worker.credentials;
  relay=http.createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const raw=Buffer.concat(chunks).toString();
    traffic.push(req.url);
    signalLeaked||=[title,marker,'Synthetic screenplay','Fictional Wide'].some(value=>raw.includes(value));
    if(disconnected){res.writeHead(503).end();return;}
    try {
      const response=await fetch(worker.url+req.url,{method:'POST',headers:{
        'content-type':req.headers['content-type'],authorization:req.headers.authorization,'x-station-session':req.headers['x-station-session'],
      },body:raw});
      res.writeHead(response.status,{'content-type':'application/json'});
      res.end(await response.text());
    }catch{res.writeHead(503).end();}
  });
  await new Promise(resolve=>relay.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+relay.address().port;
  const submit=page=>button(page,'Request to Join');
  const waiting=async(host,guest)=>{
    await until(host,s=>s.pendingGuests?.length===1);
    await until(guest,s=>Boolean(s.comparison));
    const person=(await state(host)).pendingGuests[0];
    assert.equal((await state(guest)).comparison,person.comparison);
    assert.equal((await state(guest)).targets.length,0);
    return person;
  };
  const approvePeer=async(host,guest)=>{
    const {id,comparison}=await waiting(host,guest);
    await request(guest,'confirmPeer');
    await request(host,'approveJoin',{id,comparison});
    return id;
  };
  const host=await open('host',url);
  let guest=await open('guest',url);
  const unshared=await makeOtherProject(host);
  const call=await hostFixture(host);
  const originalHash=await issue(call);
  const startView=await currentSheet(call);
  const hostPage=host.page;
  let guestPage=guest.page;
  const openPanel=page=>button(page,'Host/Join Session').click();
  await openPanel(hostPage);
  await expect(panel(hostPage)).toBeVisible();
  assert.deepEqual(traffic,[]);
  await button(hostPage,'Host Session').click();
  assert.equal((await state(hostPage)).mode,'local');
  assert.equal(traffic.length,0);
  await panel(hostPage).getByLabel('Your name').fill('Fictional Host');
  await expect(panel(hostPage).getByRole('checkbox')).toHaveCount(0);
  await expect(panel(hostPage).getByText('Reviewer',{exact:false})).toHaveCount(0);
  await button(hostPage,'Start Hosting').click();
  await until(hostPage,s=>s.mode==='hosting'&&s.invite?.code);
  const {code,...invite}=(await state(hostPage)).invite;
  assert.equal(Object.hasOwn(invite,'link'),false);
  await expect(button(hostPage,'Copy Join Code')).toBeVisible();
  const legacyURL='production-station://join/'+code.replaceAll('-','');
  await guest.app.evaluate(({app},value)=>{
    app.emit('open-url',{preventDefault(){}},value);
    app.emit('second-instance',{},[value]);
  },legacyURL);
  await expect(panel(guestPage)).toBeHidden();
  await assert.rejects(request(guestPage,'join',{code:legacyURL}),/eight-character join code/);
  assert.equal(traffic.filter(route=>route.endsWith('/v1/join')).length,0);
  await openPanel(guestPage);
  await button(guestPage,'Join Session').click();
  await panel(guestPage).getByLabel('Your name').fill('Fictional Guest');
  const codeInput=panel(guestPage).getByLabel('Join code',{exact:true});
  const paste=value=>codeInput.evaluate((input,joinCode)=>{
    const clipboardData=new DataTransfer();
    clipboardData.setData('text/plain',joinCode);
    input.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
  },value);
  assert.match(code,/^[0-9A-HJKMNP-TV-Z]{8}$/);
  await paste(code+code);
  await submit(guestPage).click();
  await expect(panel(guestPage).getByRole('alert')).toContainText('eight-character');
  assert.equal(traffic.filter(route=>route.endsWith('/join')).length,0);
  await paste(code);
  await submit(guestPage).click();
  const initial=await waiting(hostPage,guestPage);
  assert(!traffic.some(route=>route.endsWith('/offer')));
  await assert.rejects(request(hostPage,'approveJoin',{id:initial.id,comparison:'wrong'}),/does not match/);
  assert(!traffic.some(route=>route.endsWith('/offer')));
  await button(guestPage,'Numbers Match').click();
  await panel(hostPage).getByLabel('Connection check from Fictional Guest').fill(initial.comparison);
  await panel(hostPage).getByRole('button',{name:'Approve',exact:true}).click();
  await until(guestPage,s=>s.mode==='guest'&&s.targets.length>0);
  const selected=(await state(guestPage)).route;
  assert(selected.length===2&&selected.every(type=>['host','prflx','srflx'].includes(type)));
  console.log('PASS verified comparison and selected direct ICE pair '+selected.join(' to '));
  {
    const guestState=await state(guestPage);
    assert.equal(guestState.response,undefined);
    assert.equal(guestState.projectId,undefined);
    assert.equal(guestState.canSuggest,true);
    assert.deepEqual(new Set(guestState.targets.map(row=>row.kind)),new Set(['lined','shots','schedule','daily']));
    assert(!JSON.stringify(guestState).includes(otherTitle));
    assert(!JSON.stringify(guestState).includes(unshared));
    if(!guestState.script){
      const original=active(await snapshot(hostPage))._linedScript.activePdf;
      const preview=await hostPage.evaluate(async digest=>{
        const {text,preview}=await window.slateDesktop.collaborationPages({digest,count:2,includePreview:true});
        return {textPages:text.length,imagePages:preview?.length,firstImageChars:preview?.[0]?.jpeg.length};
      },original);
      throw Error('The synthetic screenplay projection is missing '+JSON.stringify(preview));
    }
    assert.notEqual(guestState.script.digest,guestState.script.sha256);
    const projected=await guestPage.evaluate(async digest=>Array.from(new Uint8Array(await window.stationCollaboration.script(digest))),guestState.script.digest);
    const guestPdf=await PDFDocument.load(Buffer.from(projected),{updateMetadata:false});
    assert.equal(guestPdf.getPageCount(),2);
    assert.equal(guestPdf.getAuthor(),undefined);
    assert.equal(guestPdf.catalog.lookup(PDFName.of('Names')),undefined);
    await assert.rejects(request(guestPage,'acquireField',{targetId:'shots:'+unshared+':lens'}),/outside/i);
    await assert.rejects(request(guestPage,'getProject',{projectId:unshared}),/requires the host/i);
    console.log('PASS all-workspace approval, ordinary paste replacement, private project isolation and rendered PDF projection');
  }
  const targets=(await state(guestPage)).targets;
  assert(!JSON.stringify(targets).includes(marker));
  assert(!JSON.stringify(targets).includes('Fictional Lane'));
  assert(targets.some(t=>t.kind==='lined'&&t.pageText.includes('Synthetic screenplay')));
  console.log('PASS native sidebar, offline panel, typed code, approval before data, and scoped guest projection');

  const lens=targets.find(t=>t.id.endsWith(':lens')), camera=targets.find(t=>t.id.endsWith(':camera'));
  assert(lens&&camera);
  const closePanel=page=>page.locator('[data-collab-close]').click();
  await closePanel(hostPage);
  await plan(hostPage,'shots');
  const lensInput=hostPage.locator('[data-shot-field="lens"]');
  await lensInput.focus();
  await until(guestPage,s=>s.targets.find(t=>t.id===lens.id)?.lockedBy==='Fictional Host');
  await assert.rejects(request(guestPage,'acquireField',{targetId:lens.id}),/editing/i);
  await suggest(guestPage,camera,'C');
  await lensInput.blur();
  await until(guestPage,s=>!s.targets.find(t=>t.id===lens.id)?.lockedBy);
  await plan(guestPage,'shots');
  const guestLens=guestPage.locator('[data-shot-field="lens"]');
  await guestLens.focus();
  await expect(guestLens).toBeEditable();
  await guestLens.fill('55');
  await guestLens.press('Enter');
  const before=active(await snapshot(hostPage))._shots[0];
  assert.equal(before.lens,'35');assert.notEqual(before.camera,'C');
  await until(hostPage,s=>s.suggestions.length>=2);
  const lensSuggestion=(await state(hostPage)).suggestions.find(row=>row.targetId===lens.id);
  await button(hostPage,'Apply Lens (mm) suggestion').click();
  await until(hostPage,s=>s.suggestions.find(row=>row.id===lensSuggestion.id)?.status==='approved');
  assert.equal(active(await snapshot(hostPage))._shots[0].lens,'55');
  await request(hostPage,'revertSuggestion',{id:lensSuggestion.id});
  assert.equal(active(await snapshot(hostPage))._shots[0].lens,'35');
  const cameraSuggestion=(await state(hostPage)).suggestions.find(row=>row.targetId===camera.id);
  await request(hostPage,'declineSuggestion',{id:cameraSuggestion.id,note:'Fictional decision'});
  console.log('PASS exact field locks, parallel suggestions, approved persistence, decline and revert');

  const line=targets.find(t=>t.kind==='lined');
  const shape={x1:.4,y1:.2,x2:.4,y2:.7};
  await plan(hostPage,'lined');
  await plan(guestPage,'lined');
  const overlay=guestPage.locator('#lined-overlay');
  await expect(overlay).toBeVisible({timeout:20000});
  await button(hostPage,'Next PDF page').click();
  await expect(hostPage.locator('#lined-pages')).toHaveText('Page 2 of 2');
  await Promise.all([draw(guestPage,shape),draw(hostPage,{x1:.5,y1:.2,x2:.5,y2:.5})]);
  await expect.poll(async()=>active(await snapshot(hostPage))._linedScript.documents[0].marks.filter(mark=>mark.page===1).length).toBe(1);
  await button(hostPage,'Previous PDF page').click();
  await expect(hostPage.locator('#lined-pages')).toHaveText('Page 1 of 2');
  try {await until(hostPage,s=>s.suggestions.some(row=>row.targetId===line.id&&row.status==='pending'));}
  catch(error){
    console.error('Coverage diagnostic',await guestPage.locator('#lined-status').textContent(),
      (await state(guestPage)).mode,(await state(hostPage)).suggestions.map(row=>[row.label,row.status]));
    throw error;
  }
  let proposal=(await state(hostPage)).suggestions.find(row=>row.targetId===line.id&&row.status==='pending');
  const clear=proposal.after;
  assert.equal(active(await snapshot(hostPage))._linedScript.documents[0].marks.filter(mark=>mark.page===0).length,0);
  await expect(hostPage.locator('[data-collab-line]')).toBeVisible();
  await button(hostPage,'Apply coverage from Fictional Guest').click();
  await until(hostPage,s=>s.suggestions.find(row=>row.id===proposal.id)?.status==='approved');
  await until(guestPage,s=>s.targets.find(t=>t.id===line.id)?.value.lines.length===1);
  await suggest(guestPage,line,{...clear,y1:.25});
  await until(hostPage,s=>s.suggestions.some(row=>row.targetId===line.id&&row.status==='pending'&&row.overlaps?.length));
  proposal=(await state(hostPage)).suggestions.find(row=>row.targetId===line.id&&row.status==='pending');
  await assert.rejects(request(hostPage,'approveSuggestion',{id:proposal.id}),/overlap/i);
  await approve(hostPage,proposal.id,{choice:'replace',id:proposal.overlaps[0].id});
  assert.equal(active(await snapshot(hostPage))._linedScript.documents[0].marks.find(mark=>mark.page===0).start[1],.25);
  await request(hostPage,'revertSuggestion',{id:proposal.id});
  assert.equal(active(await snapshot(hostPage))._linedScript.documents[0].marks.find(mark=>mark.page===0).start[1],clear.y1);
  await until(guestPage,s=>s.targets.find(t=>t.id===line.id)?.value.lines[0]?.y1===clear.y1);
  await expect(guestPage.locator('#lined-overlay')).toHaveAttribute('data-tool','coverage');
  await draw(guestPage,{x1:.53,y1:.15,x2:.53,y2:.55});
  await until(hostPage,s=>s.suggestions.some(row=>row.targetId===line.id&&row.status==='pending'));
  await expect(hostPage.locator('[data-collab-line]')).toBeVisible();
  await button(hostPage,'Dismiss coverage from Fictional Guest').click();
  await expect(hostPage.locator('[data-collab-line]')).toHaveCount(0);
  assert.equal(active(await snapshot(hostPage))._linedScript.documents[0].marks.length,2);
  console.log('PASS concurrent native coverage drawing, in-page apply and dismissal, explicit overlap choice and exact revert');

  const daily=(await state(guestPage)).targets.find(t=>t.id===`daily:${startView.dayId}:generalCall`);
  assert(daily);
  await suggest(guestPage,daily,'09:34');
  await until(hostPage,s=>s.suggestions.some(row=>row.targetId===daily.id&&row.status==='pending'));
  await show(hostPage,host.app,'daily');
  await expect(call.locator('#preview canvas').first()).toBeVisible();
  const pending=await currentSheet(call);
  assert.deepEqual(pending.project.days.find(day=>day.id===startView.dayId).overrides,
    startView.project.days.find(day=>day.id===startView.dayId).overrides);
  proposal=(await state(hostPage)).suggestions.find(row=>row.targetId===daily.id&&row.status==='pending');
  await button(call,'Apply General crew call suggestion').click();
  await until(hostPage,s=>s.suggestions.find(row=>row.id===proposal.id)?.status==='approved');
  assert.equal((await currentSheet(call)).project.days.find(day=>day.id===startView.dayId).overrides.generalCall,'09:34');
  const archived=await call.evaluate(async()=>api.request('get',{id:project.id}).then(result=>result.revisions[0]));
  assert.equal(archived.hash,originalHash);
  console.log('PASS pending Daily Sheet changes stay out of approved state and original issued PDF hash survives approval');

  const schedule=(await state(guestPage)).targets.find(t=>t.kind==='schedule'&&t.label.startsWith('Day 2')&&t.id.endsWith(':date'));
  assert(schedule);
  await plan(guestPage,'schedule');
  const guestDate=guestPage.locator('.station-guest-section').filter({has:guestPage.getByRole('heading',{name:'Day 2',exact:true})}).locator('input[type="date"]');
  await guestDate.focus();
  await expect(guestDate).toBeEditable();
  await guestDate.fill('2027-01-08');
  await guestDate.press('Enter');
  await until(hostPage,s=>s.suggestions.some(row=>row.targetId===schedule.id&&row.status==='pending'));
  const savedDate=async()=>active(await snapshot(hostPage)).stripboards[0].boards[0]._stationDates?.[schedule.id.split(':')[1]];
  assert.notEqual(await savedDate(),'2027-01-08');
  await hostPage.locator('[data-call-view="calendar"]').click();
  await expect(hostPage.locator('[data-call-view="calendar"]')).toHaveAttribute('aria-current','page');
  await button(hostPage,'Apply shooting date suggestion').click();
  await expect.poll(savedDate).toBe('2027-01-08');
  console.log('PASS pending date isolation and approval on the shooting calendar');

  await openPanel(hostPage);
  const reviewer=await open('reviewer',url),reviewerPage=reviewer.page;
  await request(hostPage,'createInvite',{scopes:['shots'],role:'reviewer'});
  const second=(await state(hostPage)).invite;
  await openPanel(reviewerPage);
  await button(reviewerPage,'Join Session').click();
  await panel(reviewerPage).getByLabel('Join code',{exact:true}).fill(second.code.toLowerCase());
  await submit(reviewerPage).click();
  const approvedId=await approvePeer(hostPage,reviewerPage);
  await until(reviewerPage,s=>s.mode==='guest');
  const reviewerState=await state(reviewerPage);
  assert.equal(reviewerState.canSuggest,true);
  assert.deepEqual(new Set(reviewerState.targets.map(row=>row.kind)),new Set(['lined','shots','schedule','daily']));
  const dailyLease=await request(reviewerPage,'acquireField',{targetId:daily.id});
  assert(dailyLease.leaseId);
  await request(reviewerPage,'releaseField',{targetId:daily.id,leaseId:dailyLease.leaseId});
  await request(hostPage,'revoke',{id:approvedId});
  await until(reviewerPage,s=>s.mode==='local');
  await assert.rejects(request(reviewerPage,'join',{code:second.code}),/used|expired|invalid/);
  console.log('PASS one collaborator role and access revoked');

  const held=await request(guestPage,'acquireField',{targetId:camera.id});
  await guest.app.close();
  await until(hostPage,s=>!s.targets.find(row=>row.id===camera.id)?.lockedBy);
  guest=await open('guest',url);
  guestPage=guest.page;
  assert.equal((await state(guestPage)).mode,'local');
  await request(hostPage,'createInvite');
  await request(guestPage,'join',{code:(await state(hostPage)).invite.code});
  await approvePeer(hostPage,guestPage);
  await until(guestPage,s=>s.mode==='guest');
  await assert.rejects(request(guestPage,'submitSuggestion',{targetId:camera.id,leaseId:held.leaseId,value:'B'}),/lock|reconnect/i);
  await suggest(guestPage,camera,'B');
  console.log('PASS peer loss, lease recovery and fresh code rejoin');
  await request(hostPage,'createInvite');
  const denied=(await state(hostPage)).invite.code;
  await request(reviewerPage,'join',{code:denied});
  await until(hostPage,s=>s.pendingGuests.length===1);
  await request(hostPage,'denyJoin',{id:(await state(hostPage)).pendingGuests[0].id});
  await until(reviewerPage,s=>s.mode==='local');
  assert.equal((await state(reviewerPage)).targets.length,0);
  await assert.rejects(request(reviewerPage,'join',{code:denied}),/used|expired|invalid/);
  console.log('PASS denied access and consumed-code rejection');

  await request(hostPage,'createInvite');
  const staleInvite=(await state(hostPage)).invite.code;
  disconnected=true;
  const prior=(await state(hostPage)).suggestions.length;
  await suggest(guestPage,camera,'D');
  await until(hostPage,s=>s.suggestions.length>prior);
  assert.equal((await state(guestPage)).online,true);
  disconnected=false;
  await request(hostPage,'end');
  assert.equal((await state(hostPage)).mode,'local');
  assert((await state(hostPage)).suggestions.length>0);
  await until(guestPage,s=>s.mode==='local');
  await assert.rejects(request(reviewerPage,'join',{code:staleInvite}),/used|expired|invalid/);
  await request(hostPage,'start',{projectId:(await snapshot(hostPage)).activeProject,scopes:['shots']});
  assert.notEqual((await state(hostPage)).invite.code,staleInvite);
  await request(hostPage,'end');
  await host.app.close();
  const reboot=await open('host',url);
  assert.equal((await state(reboot.page)).mode,'local');
  await until(reboot.page,s=>s.suggestions.some(row=>row.status==='reverted'));
  console.log('PASS End Session, stale code rejected, and restart stayed local');
  assert(!signalLeaked);
  assert(traffic.every(route=>route.startsWith('/station/v1/')));
  console.log('PASS Worker remained signaling-only and connected peers survived a signaling outage');
}

if(require.main===module) main().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
  disconnected=false;
  await Promise.allSettled(sessions.map(app=>app.close()));
  relay?.closeAllConnections();
  relay?.close();
  await runtime?.dispose();
});

module.exports={open,saved,makeOtherProject,hostFixture,issue,show,currentSheet,button,panel,request,state,until,suggest,snapshot};
