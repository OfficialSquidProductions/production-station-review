'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {randomBytes,createHash}=require('node:crypto');
const {_electron:electron,expect}=require('playwright/test');
const {fixture}=require('./collab-cloudflare/worker/fixture.cjs');
const {button,hostFixture,issue,panel,request,saved,show,snapshot,state,until}=require('./verify-collaboration.cjs');

const binary=process.env.STATION_PROJECT_SYNC_QA_BINARY;
const version='0.2.6-project-sync.1';
const seats=['host','guest','guest'].map(role=>'sync-'+randomBytes(6).toString('hex')+'-'+role);
const sessions=new Set(), profiles=new Set();
const original='Day One fictional coat';
const obsolete='Fictional alternate fitting';
const declined='Fictional rehearsal jacket';
const changedByHost='Day One host fitting';
const accepted='Day One replacement coat';
const automatic='Day One approved wardrobe check';
const separateDay='Unscheduled fictional dress';
const otherNotes='CAMERA: Fixture check lens\nFictional private production remark';
const productionNote=value=>'COSTUME: '+value+'\n'+otherNotes;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
let relay,scratch,checkpoint='initialize fixture';

function stage(label){checkpoint=label;console.log(label);}
async function launch(index){
  const seat=seats[index];
  const app=await electron.launch({executablePath:binary,timeout:35000,env:{...process.env,
    STATION_QA_BACKGROUND:'1',STATION_QA_SEAT:seat,STATION_QA_SIGNAL_LOOPBACK:'1',STATION_QA_SIGNAL_STUN:'0',
    STATION_QA_FORCE_FALLBACK:'1',STATION_QA_SIGNAL_ENDPOINT:relay.url,STATION_QA_SIGNAL_ADMISSION:relay.credentials[index]}});
  sessions.add(app);
  const info=await app.evaluate(async({app,safeStorage})=>({version:app.getVersion(),profile:app.getPath('userData'),
    protectedStorage:await safeStorage.isAsyncEncryptionAvailable()}));
  assert.equal(info.version,version);
  assert.equal(path.basename(info.profile),'Production Station Cloudflare QA '+version+' '+seat);
  profiles.add(info.profile);
  assert.equal(info.protectedStorage,true);
  const page=await app.firstWindow();
  page.setDefaultTimeout(16000);
  await saved(page);
  assert.equal((await state(page)).mode,'local');
  return {app,page};
}
async function close(app){await app.close();sessions.delete(app);}
async function navigate(page,view){
  const tab=page.locator(view==='daily'?'[data-call-view="daily"]':'[data-view="'+view+'"]');
  await tab.click();
  await expect(tab).toHaveAttribute('aria-current','page');
}
async function join(host,guest){
  const code=(await state(host)).invite.code;
  assert.equal(code.length,8);
  if(!await panel(guest).isVisible())await button(guest,'Host/Join Session').click();
  await button(guest,'Join Session').click();
  await guest.getByLabel('Join code',{exact:true}).fill(code);
  await button(guest,'Request to Join').click();
  await until(guest,s=>!!s.comparison);
  const pending=await state(guest);
  assert.deepEqual(pending.targets,[]);
  assert.equal(pending.lastSyncedAt,undefined);
  await button(guest,'Numbers Match').click();
  await until(host,s=>s.pendingGuests.length===1);
  const [device]=(await state(host)).pendingGuests;
  assert.equal(pending.comparison,device.comparison);
  await request(host,'approveJoin',{id:device.id,comparison:pending.comparison});
  await until(guest,s=>s.mode==='guest'&&s.lastSyncedAt&&!s.syncing);
  assert.deepEqual((await state(guest)).route,['websocket']);
}
async function exportOriginal(host,tag){
  const revisions=await show(host.page,host.app,'revisions');
  const file=path.join(scratch,tag+'.pdf');
  await host.app.evaluate(({dialog},file)=>{
    const original=dialog.showSaveDialog;
    dialog.showSaveDialog=async()=>{dialog.showSaveDialog=original;return {canceled:false,filePath:file};};
  },file);
  await button(revisions,'Export original PDF').click();
  await expect.poll(async()=>fs.stat(file).then(stat=>stat.size,()=>0),{timeout:18000}).toBeGreaterThan(100);
  return fs.readFile(file);
}
async function typeNote(input,value){
  await input.focus();
  await expect(input).toBeEditable();
  await input.fill(value);
  await input.press('Enter');
}
const hostNotes=page=>page.locator('[data-field="comments"]');
async function saveHostNote(page,value){
  const comments=hostNotes(page);
  await comments.focus();
  await expect(comments).toBeEditable();
  await comments.fill(value);
  await comments.press('Tab');
  await saved(page);
}
function stateNote(page,id){
  return async()=>(await state(page)).targets.find(row=>row.id===id)?.value;
}
async function verify(){
  assert.ok(path.isAbsolute(binary)&&/Production Station Sync QA(?:\.exe)?$/.test(binary));
  scratch=await fs.mkdtemp(path.join(os.tmpdir(),'station-costume-note-'));
  relay=await fixture([['host'],['guest'],['guest']]);
  stage('Open three disposable packaged app profiles');
  const host=await launch(0);
  const editor=await launch(1);
  const observer=await launch(2);

  stage('Seed two fictional Breakdown notes and issue the scheduled Daily Sheet');
  let call=await hostFixture(host);
  await navigate(host.page,'workspace');
  const scenes=await host.page.locator('#scene-picker option').evaluateAll(nodes=>nodes.map(node=>node.value));
  assert.equal(scenes.length,2);
  await host.page.locator('#scene-picker').selectOption(scenes[0]);
  await saveHostNote(host.page,productionNote(original));
  await host.page.locator('#scene-picker').selectOption(scenes[1]);
  await saveHostNote(host.page,'COSTUME: '+separateDay);
  await host.page.locator('#scene-picker').selectOption(scenes[0]);
  call=await show(host.page,host.app,'daily');
  const originalHash=await issue(call);
  const issued=await exportOriginal(host,'before');
  assert.equal(sha(issued),originalHash);

  stage('Open an approved code-only session over the loopback relay');
  await navigate(host.page,'workspace');
  const {activeProject}=await snapshot(host.page);
  await request(host.page,'start',{projectId:activeProject});
  await join(host.page,editor.page);
  await request(host.page,'createInvite');
  await join(host.page,observer.page);
  const targetId='workspace:'+scenes[0]+':costumeNote';
  const first=await state(editor.page);
  const eligible=first.targets.filter(row=>row.kind==='workspace');
  assert.deepEqual(eligible.map(row=>[row.id,row.value]),[[targetId,original]]);
  assert.ok(!JSON.stringify(first).includes('Fictional private production remark'));
  assert.ok(!JSON.stringify(first).includes(separateDay));
  await navigate(editor.page,'workspace');
  await expect(editor.page.locator('[data-field="comments"],[data-prop],[data-add-category],#reviewed')).toHaveCount(0);
  const editable=editor.page.locator('[data-station-target='+JSON.stringify(targetId)+']');
  await navigate(observer.page,'daily');
  const {dayId}=(await state(observer.page)).dailyNotes.find(row=>row.note.includes(original));
  const day=observer.page.locator('.station-guest-section').filter({
    has:observer.page.locator('[data-station-target='+JSON.stringify('daily:'+dayId+':generalCall')+']')
  }).locator('.station-daily-departments');
  await day.locator('summary').click();
  await day.evaluate(node=>{window.initialCostumeDetails=node;});
  const hasNote=async value=>expect(day.locator('dd').filter({hasText:value})).toBeVisible({timeout:22000});
  const samePanel=async()=>assert.equal(await day.evaluate(node=>node.open&&node===window.initialCostumeDetails),true);
  await hasNote(original);

  stage('Hold the Costume lease, reject a suggestion, and preserve the approved Daily Sheet');
  await editable.focus();
  await expect(editable).toBeEditable();
  await expect(hostNotes(host.page)).not.toBeEditable();
  await expect(hostNotes(host.page)).toHaveClass(/station-presence-lock/);
  await expect(host.page.locator('[data-prop="6"]')).toBeEditable();
  await editable.fill(declined);
  await editable.press('Enter');
  const dismiss=button(host.page,'Dismiss Costume note suggestion');
  await expect(dismiss).toBeVisible();
  await expect(hostNotes(host.page)).toHaveValue(productionNote(original));
  await hasNote(original);
  await expect(day.locator('dd').filter({hasText:declined})).toHaveCount(0);
  await dismiss.click();
  await until(host.page,s=>s.suggestions.some(row=>row.after===declined&&row.status==='declined'));
  await expect(hostNotes(host.page)).toHaveValue(productionNote(original));
  await samePanel();

  stage('Check approval against the prior revision after a normal host edit');
  await typeNote(editable,obsolete);
  await expect(button(host.page,'Apply Costume note suggestion')).toBeVisible();
  await saveHostNote(host.page,productionNote(changedByHost));
  await expect(button(host.page,'Review latest Costume note')).toBeVisible();
  await expect(button(host.page,'Apply Costume note suggestion')).toHaveCount(0);
  await expect.poll(stateNote(editor.page,targetId)).toBe(changedByHost);
  await hasNote(changedByHost);
  await dismiss.click();
  await until(host.page,s=>s.suggestions.some(row=>row.after===obsolete&&row.status==='declined'));

  stage('Approve a fresh suggestion inline and update the existing downstream panel');
  await typeNote(editable,accepted);
  await expect(button(host.page,'Apply Costume note suggestion')).toBeVisible();
  await expect(hostNotes(host.page)).toHaveValue(productionNote(changedByHost));
  await hasNote(changedByHost);
  await button(host.page,'Apply Costume note suggestion').click();
  await until(host.page,s=>s.suggestions.some(row=>row.after===accepted&&row.status==='approved'));
  await expect(hostNotes(host.page)).toHaveValue(productionNote(accepted));
  await hasNote(accepted);
  await samePanel();

  stage('Enable host Auto Approve and verify a fresh locked suggestion commits once');
  await request(host.page,'setAutoApprove',{enabled:true});
  await expect.poll(stateNote(editor.page,targetId)).toBe(accepted);
  await typeNote(editable,automatic);
  await until(host.page,s=>s.suggestions.some(row=>row.after===automatic&&row.status==='approved'));
  const autoApprovals=(await state(host.page)).suggestions.filter(row=>row.after===automatic);
  assert.equal(autoApprovals.length,1);
  assert.match(autoApprovals[0].note,/Auto-approved/);
  await expect(hostNotes(host.page)).toHaveValue(productionNote(automatic));
  await hasNote(automatic);
  await samePanel();
  assert.deepEqual(await exportOriginal(host,'after'),issued);

  stage('Reopen the saved host and offline guest copies and verify the final approved note');
  await request(observer.page,'leave');
  await request(host.page,'end');
  await close(observer.app);
  const offline=await launch(2);
  const [copy]=await request(offline.page,'listSharedCopies');
  assert.ok(copy?.revision);
  await request(offline.page,'openSharedCopy',{scope:copy.scope});
  assert.equal((await state(offline.page)).online,false);
  await navigate(offline.page,'daily');
  await expect(offline.page.locator('.station-daily-departments dd').filter({hasText:automatic})).toHaveCount(1);
  await close(host.app);
  const reopened=await launch(0);
  await navigate(reopened.page,'workspace');
  await reopened.page.locator('#scene-picker').selectOption(scenes[0]);
  await expect(hostNotes(reopened.page)).toHaveValue(productionNote(automatic));
  assert.deepEqual(await exportOriginal(reopened,'reopened'),issued);
  console.log('PASS protected saves, ordinary lock and review, unchanged issued PDF '+originalHash);
}
verify().catch(error=>{
  console.error('FAIL '+checkpoint+' ('+(error?.name||'Error')+')');
  process.exitCode=1;
}).finally(async()=>{
  const stopped=await Promise.allSettled([...sessions].map(close));
  if(stopped.some(result=>result.status==='rejected'))process.exitCode=1;
  if(relay)await relay.runtime.dispose();
  for(const profile of profiles)await fs.rm(profile,{force:true,recursive:true,maxRetries:6,retryDelay:150});
  if(scratch)await fs.rm(scratch,{force:true,recursive:true,maxRetries:6,retryDelay:150});
});
