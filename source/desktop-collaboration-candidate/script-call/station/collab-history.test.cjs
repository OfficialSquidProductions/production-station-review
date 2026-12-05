'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {Store} = require('../core/store.cjs');
const {newProject,hash} = require('../core/domain.cjs');
const {createCollabHistory} = require('./collab-history.cjs');
const {startDesk} = require('./desk-runtime.cjs');

const operation = letter => 'collab:'+letter.repeat(64);
const target = (workspace,field) => ({workspace,itemId:'item',field});
const proposal = (id,target) => ({
  id, target, status:'pending', sessionId:'synthetic-session', author:{name:'Synthetic guest'},
  beforeVersion:'v1', beforeValue:'one', value:'two', submittedAt:1
});
function approved(record,operationId) {
  return {...record,status:'approved',approvedVersion:'v2',approvedValue:'two',decidedAt:2,
    note:'approved',applyResult:{operationId,version:'v2',value:'two'}};
}
function reverted(record,operationId) {
  return {...record,status:'reverted',revertedVersion:'v3',revertedAt:3,revertNote:'reverted',
    revertResult:{operationId,version:'v3',value:'one'}};
}
function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'station-durable-review-'));
  const dailyDir=path.join(dir,'call-sheets');
  const legacyDirectory=path.join(dir,'collaboration');
  fs.mkdirSync(legacyDirectory);
  let cleanup;
  t.after(async()=>{
    await cleanup?.();
    await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  });
  return {dir,dailyDir,legacyDirectory,closeWith(action){cleanup=action;}};
}

function deskFixture(t,profile) {
  const packaged=process.platform==='win32';
  if(packaged) {
    const resources=process.env.STATION_TEST_RESOURCES;
    assert(resources&&path.isAbsolute(resources),'Set STATION_TEST_RESOURCES to the packaged Windows QA resources directory.');
    assert(fs.existsSync(path.join(resources,'desk','python','python.exe')),'The Windows QA planning runtime is missing.');
    const previous=process.resourcesPath;
    process.resourcesPath=resources;
    t.after(()=>{if(previous===undefined)delete process.resourcesPath;else process.resourcesPath=previous;});
  }
  let handle;
  const boot=()=>startDesk({profile,packaged,protocol:{handle(_scheme,fn){handle=fn;}}});
  const request=(route,options)=>handle(new Request('production-station://desk'+route,options));
  return {boot,request};
}

test('planning save records the decision atomically and restart folds it exactly once',async t=>{
  const {dir,dailyDir,legacyDirectory,closeWith}=fixture(t);
  const {boot,request}=deskFixture(t,dir);
  const get=()=>request('/api/workspace');
  const post=(route,value,headers={})=>request(route,{
    method:'POST',headers:{'content-type':'application/json','x-slate-local':'1',...headers},body:JSON.stringify(value)
  });
  let desk=await boot(), store=new Store(dailyDir);
  closeWith(()=>{desk.stop();store.close();});
  const initial=await get(), initialTag=initial.headers.get('etag');
  const empty=await initial.json(), projectId=empty.activeProject;
  const record=proposal('legacy-pending',target('lined','0'));
  const legacy={history:[record],review:[{id:record.id,status:'pending',label:'Script page'}],restores:[]};
  const legacyPath=path.join(legacyDirectory,hash(projectId)+'.json');
  fs.writeFileSync(legacyPath,JSON.stringify(legacy));
  const review=()=>createCollabHistory({db:store.db,legacyDirectory,planningReceipts:desk.collaborationReceipts});
  assert.deepEqual(review().read(projectId),legacy);
  const {workspace,revision}=desk.collaborationWorkspace();
  const oldValue=workspace.projects[0].project;
  workspace.projects[0].project='synthetic approved edit';
  const operationId=operation('a'), changed=approved(record,operationId);
  const receipt={projectId,operationId,record:changed,restore:{position:2}};
  const write={workspace,revision,receipt,folded:[]};

  // A failed commit must leave both sides where they were.
  await assert.rejects(desk.commitCollaboration({...write,revision:'stale'}),/workspace changed/);
  assert.equal((await (await get()).json()).projects[0].project,oldValue);
  assert.equal(review().read(projectId).history[0].status,'pending');
  assert.equal((await post('/internal/collaboration-commit',write)).status,404);

  const committed=await desk.commitCollaboration(write);
  assert.equal(committed.workspace.projects[0].project,'synthetic approved edit');
  assert.notEqual('"'+committed.revision+'"',initialTag);
  const unsaved=structuredClone(empty);
  unsaved.projects[0].project='synthetic draft to recover';
  const conflict=await post('/api/workspace',unsaved,{'if-match':initialTag});
  assert.equal(conflict.status,412);
  assert.match((await conflict.json()).error,/unsaved edits are still open/);
  assert.equal((await get()).headers.get('etag'),'"'+committed.revision+'"');
  const backup=await (await post('/api/backup',{workspace:unsaved,filename:'synthetic-recovery.json'})).json();
  const recoveredDraft=await (await request(backup.url)).json();
  assert.equal(recoveredDraft.projects[0].project,'synthetic draft to recover');
  assert.equal(desk.collaborationWorkspace().workspace.projects[0].project,'synthetic approved edit');
  assert.equal((await post('/api/workspace',unsaved)).status,428);
  // Lose the caller before it has checkpointed the history projection.
  desk.stop(); store.close();
  desk=await boot(); store=new Store(dailyDir);
  const restarted=review();
  const current=await get(), currentTag=current.headers.get('etag');
  const visible=await current.json();
  assert.equal(visible.projects[0].project,'synthetic approved edit');
  assert(!Object.hasOwn(visible,'_stationCollaborationReceipts'));
  const updated=restarted.read(projectId);
  assert.deepEqual(updated.history,[changed]);
  assert.equal(updated.review[0].label,'Script page');
  assert.deepEqual(updated.restores,[[operationId,{position:2}]]);
  assert.deepEqual(restarted.foldedPlanning(projectId),[]);

  // Ordinary workspace saves cannot drop or replace recovery receipts.
  const normal=structuredClone(visible);
  normal.projects[0].author='Synthetic crew';
  const normalSave=await post('/api/workspace',{...normal,_stationCollaborationReceipts:{}},{'if-match':currentTag});
  assert.equal(normalSave.status,200);
  assert.notEqual(normalSave.headers.get('etag'),currentTag);
  assert.equal((await get()).headers.get('etag'),normalSave.headers.get('etag'));
  assert.equal(desk.collaborationWorkspace().workspace.projects[0].author,'Synthetic crew');
  assert.deepEqual(restarted.read(projectId),updated);
  const retry=await desk.commitCollaboration(write);
  assert.equal('"'+retry.revision+'"',normalSave.headers.get('etag'));
  assert.equal(retry.workspace.projects[0].author,'Synthetic crew');
  for(const route of ['/api/backup','/api/project-file']){
    const answer=await (await post(route,{workspace:{...visible,_stationCollaborationReceipts:{receipt}},filename:'synthetic.json'})).json();
    const payload=await (await request(answer.url)).text();
    assert(!payload.includes('_stationCollaborationReceipts'));
  }
  restarted.save(projectId,updated);
  assert.deepEqual(restarted.foldedPlanning(projectId),[operationId]);
  const after=desk.collaborationWorkspace(), revertId=operation('b');
  after.workspace.projects[0].project=oldValue;
  const undo={projectId,operationId:revertId,record:reverted(changed,revertId)};
  await desk.commitCollaboration({...after,receipt:undo,folded:restarted.foldedPlanning(projectId)});
  assert.deepEqual(desk.collaborationReceipts(projectId),[undo]);
  const recovered=restarted.read(projectId);
  assert.deepEqual(recovered.history,[undo.record]);
  assert.equal(recovered.restores.length,1);
  restarted.save(projectId,recovered);
  assert.deepEqual(review().read(projectId),recovered);
  assert.deepEqual(JSON.parse(fs.readFileSync(legacyPath)),legacy);
});

test('ordinary workspace revisions chain through a local edit and script import',async t=>{
  const {dir,closeWith}=fixture(t);
  const {boot,request}=deskFixture(t,dir);
  const desk=await boot();
  closeWith(()=>desk.stop());
  const save=(workspace,etag)=>request('/api/workspace',{
    method:'POST',body:JSON.stringify(workspace),
    headers:{'content-type':'application/json','x-slate-local':'1','if-match':etag}
  });
  const seed=await (await request('/api/workspace')).json();
  const filename=path.join(dir,'planning','workspace.json');
  const legacy=JSON.stringify(seed,null,2).replace(/\n/g,'\r\n');
  fs.writeFileSync(filename,legacy,'utf8');
  const initial=await request('/api/workspace');
  assert.equal(initial.headers.get('etag'),'"'+hash(Buffer.from(legacy))+'"');
  const workspace=await initial.json();
  workspace.projects[0].project='Fictional production';
  const edited=await save(workspace,initial.headers.get('etag'));
  assert.equal(edited.status,200);
  const imported=await request('/api/import',{
    method:'POST',body:'INT. TEST STUDIO - DAY #1#\n\nThe fictional crew checks the stage.',
    headers:{'x-slate-local':'1','x-filename':'Synthetic%20scene.fountain'}
  });
  assert.equal(imported.status,200);
  const {kind,project}=await imported.json();
  assert.equal(kind,'script');
  const {loadScriptIntoProduction}=await import('../../desk/web/project-file.js');
  const merged=loadScriptIntoProduction(workspace,project);
  const result=await save(merged.workspace,edited.headers.get('etag'));
  assert.equal(result.status,200);
  const reopened=await request('/api/workspace');
  assert.equal(reopened.headers.get('etag'),result.headers.get('etag'));
  const stored=await reopened.json();
  assert.equal(stored.activeProject,workspace.activeProject);
  assert.equal(stored.projects[0].project,'Fictional production');
  assert.equal(stored.projects[0].breakdowns.filter(scene=>scene.type==='scene').length,1);
});

test('Daily Sheet rollback, committed recovery and compaction use the same database transaction',t=>{
  const {dailyDir,legacyDirectory,closeWith}=fixture(t);
  let store=new Store(dailyDir);
  closeWith(()=>store.close());
  const review=()=>createCollabHistory({db:store.db,legacyDirectory,planningReceipts:()=>[]});
  const initial=newProject();
  const state=store.create(initial);
  const approval=operation('c');
  const record=approved(proposal('daily',target('daily','generalCall')),approval);
  const receipt={projectId:initial.id,operationId:approval,record,restore:{inherited:true}};
  const updated={...state.project,title:'synthetic approved draft'};
  assert.throws(()=>review().saveDaily(receipt,()=>{
    store.save(updated,state.version);
    throw Error('interrupted before commit');
  }),/interrupted/);
  assert.equal(store.get(initial.id).project.title,state.project.title);
  assert.deepEqual(review().read(initial.id).history,[]);

  const saved=review().saveDaily(receipt,()=>store.save(updated,state.version));
  store.close();store=new Store(dailyDir);
  const recovered=review();
  assert.equal(store.get(initial.id).project.title,updated.title);
  assert.deepEqual(recovered.read(initial.id).history,[record]);
  assert.deepEqual(recovered.read(initial.id).restores,[[approval,{inherited:true}]]);
  recovered.save(initial.id,recovered.read(initial.id));
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM collaboration_daily_receipts').get().n,0);

  const revertId=operation('d'), undo=reverted(record,revertId);
  recovered.saveDaily({projectId:initial.id,operationId:revertId,record:undo},
    ()=>store.save({...saved.project,title:state.project.title},saved.version));
  assert.equal(store.get(initial.id).project.title,state.project.title);
  const projected=review().read(initial.id);
  assert.deepEqual(projected.history,[undo]);
  recovered.save(initial.id,projected);
  assert.deepEqual(review().read(initial.id),projected);
});

test('unreadable legacy review data is preserved',t=>{
  const {dailyDir,legacyDirectory,closeWith}=fixture(t);
  const store=new Store(dailyDir);
  closeWith(()=>store.close());
  const projectId='synthetic-project';
  const file=path.join(legacyDirectory,hash(projectId)+'.json');
  const original='{"history":{"unexpected":"shape"}}';
  fs.writeFileSync(file,original);
  const history=createCollabHistory({db:store.db,legacyDirectory,planningReceipts:()=>[]});
  assert.throws(()=>history.read(projectId),/existing history has been preserved/);
  assert.equal(fs.readFileSync(file,'utf8'),original);
});
