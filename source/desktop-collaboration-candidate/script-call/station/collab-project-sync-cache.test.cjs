'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createHash, createCipheriv, createDecipheriv, randomBytes} = require('node:crypto');
const {createProjectSyncCache} = require('./collab-project-sync-cache.cjs');
const {saveSharedFileCopy} = require('./collab-project-sync-files.cjs');
const {createRevision, missingFiles, updateFor} = require('./collab-project-sync.cjs');
const {createRevisionHistory} = require('./collab-project-sync-transfer.cjs');
const {createHostProjectSync, syncApprovedProject} = require('./collab-project-sync-peer.cjs');
const {makeChallenge,verifyScope} = require('./collab-project-sync-scope.cjs');
const {commitment,ephemeralKey,pair,wipe} = require('./collab-cloudflare/identity.cjs');

const scope = {host:'a'.repeat(64),project:'b'.repeat(64)};
const oldMapData = Buffer.from('Fictional parking map, use gate A.');
const newMapData = Buffer.from('Fictional parking map, use gate C.\n'.repeat(1200));
const scriptData = Buffer.from('Fictional script containing one shared scene.');
const makeFile = (id, name, data) => ({id:id.repeat(32), name,
  sha256:createHash('sha256').update(data).digest('hex'), bytes:data.length});
const oldMap = makeFile('1','Fictional parking map.pdf',oldMapData);
const newMap = makeFile('1','Fictional parking map.pdf',newMapData);
const oldScript = makeFile('2','Fictional script.pdf',scriptData);
const renamedScript = {...oldScript, name:'Fictional shooting script.pdf'};
const project = {projectTitle:'Fictional project',targets:[{id:'shots:1:lens',label:'Lens',kind:'shots',value:'35',version:'1'}]};

function encryption() {
  const key = randomBytes(32);
  return {
    fail: false,
    async isAsyncEncryptionAvailable() {return true;},
    async encryptStringAsync(text) {
      if (this.fail) throw Error('Interrupted before cache commit');
      const iv = randomBytes(12), enc = createCipheriv('aes-256-gcm',key,iv);
      const bytes = Buffer.concat([enc.update(text,'utf8'),enc.final()]);
      return Buffer.concat([iv,enc.getAuthTag(),bytes]);
    },
    async decryptStringAsync(cipher) {
      const dec = createDecipheriv('aes-256-gcm',key,cipher.subarray(0,12));
      dec.setAuthTag(cipher.subarray(12,28));
      return {result:Buffer.concat([dec.update(cipher.subarray(28)),dec.final()]).toString('utf8')};
    }
  };
}

for (const [host,guest,platform] of [['Mac','Windows','win32'],['Windows','Mac','darwin']]) {
  test(host+' to '+guest+' shared protocol selects a replaced map and skips unchanged renamed script bytes', async t => {
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(),'station-sync-'));
    t.after(() => fs.rm(scratch,{recursive:true,force:true}));
    const profile = path.join(scratch,'guest'), hostProfile = path.join(scratch,'host');
    await Promise.all([fs.mkdir(profile),fs.mkdir(hostProfile)]);
    const safeStorage = encryption();
    let clock = 100;
    const cache = createProjectSyncCache({profile,safeStorage,platform,now:()=>clock});
    const hostCache = createProjectSyncCache({profile:hostProfile,safeStorage:encryption(),
      platform:host==='Mac'?'darwin':'win32',now:()=>clock});
    const history = createRevisionHistory();
    let bytesSent = new Map();
    async function sync(cache,files,contents,{interrupt,signal,admitted = true} = {}) {
      const channel = randomBytes(32).toString('hex');
      const binding = () => admitted?channel:undefined;
      const peer = createHostProjectSync({cache:hostCache,history,binding,now:()=>clock,
        project:{projectId:'fictional-production-id',scenarioId:'fixture'},
        select:async()=>({projection:project,files,contents})});
      try {
        return await syncApprovedProject({cache,signal,binding,now:()=>clock,
          async request(action,data) {
            const result = await peer.request(action,data);
            if (action === 'chunk') {
              bytesSent.set(data.id,(bytesSent.get(data.id) ?? 0)+Buffer.from(result.data,'base64').length);
              if (interrupt) interrupt.abort(Error('Disconnected during catch-up'));
            }
            return result;
          },
        });
      } finally {peer.close();}
    }
    await assert.rejects(sync(cache,[oldMap,oldScript],new Map(),{admitted:false}), /Verify the approved shared project/);
    assert.deepEqual(await hostCache.list(),[]);
    const first = (await sync(cache,[oldMap,oldScript],new Map([[oldMap.id,oldMapData],[oldScript.id,scriptData]]))).snapshot;
    const {scope} = first;
    const next = createRevision(scope,project,[newMap,renamedScript]);
    assert.deepEqual(missingFiles(next.files,first.files),[{...newMap,automatic:true}]);
    assert.deepEqual([...bytesSent.values()],[oldMapData.length,scriptData.length]);
    const delta = updateFor(next,first.revision,first);
    clock = 200;
    await assert.rejects(cache.commit({scope,update:delta,expectedRevision:first.revision}),
      /attachment transfer is incomplete/);
    bytesSent = new Map();
    const interrupt = new AbortController();
    const newContents = new Map([[newMap.id,newMapData],[renamedScript.id,scriptData]]);
    await assert.rejects(sync(cache,next.files,newContents,{interrupt,signal:interrupt.signal}), /Disconnected during catch-up/);
    assert.ok(bytesSent.get(newMap.id) > 0 && bytesSent.get(newMap.id) < newMapData.length);
    assert.equal(bytesSent.has(renamedScript.id),false);
    safeStorage.fail = true;
    await assert.rejects(sync(cache,next.files,newContents),
      /Interrupted before cache commit/);
    const reopened = createProjectSyncCache({profile,safeStorage,platform,now:()=>clock});
    const lastComplete = await reopened.read(scope);
    assert.equal(lastComplete.snapshot.revision,first.revision);
    assert.equal(lastComplete.syncedAt,100);
    assert.deepEqual(await reopened.readAttachment({scope,id:oldMap.id}),oldMapData);
    assert.deepEqual(await reopened.readAttachment({scope,id:oldScript.id}),scriptData);
    safeStorage.fail = false;
    bytesSent = new Map();
    await sync(reopened,next.files,newContents);
    assert.deepEqual([...bytesSent],[[newMap.id,newMapData.length]]);
    clock = 300;
    bytesSent = new Map();
    const unchanged = await sync(reopened,next.files,newContents);
    assert.equal(unchanged.syncedAt,200);
    assert.equal(bytesSent.size,0);
    const durable = createProjectSyncCache({profile,safeStorage,platform});
    const saved = await durable.read(scope);
    assert.deepEqual(saved.snapshot.files,[newMap,renamedScript]);
    assert.equal(saved.snapshot.revision,next.revision);
    assert.equal(saved.syncedAt,200);
    assert.equal(saved.canSuggest,false);
    assert.deepEqual(await durable.list(),[{scope,title:project.projectTitle,revision:next.revision,syncedAt:200}]);
    assert.deepEqual(await durable.readAttachment({scope,id:newMap.id}),newMapData);
    assert.deepEqual(await durable.readAttachment({scope,id:renamedScript.id}),scriptData);
    const encryptedFiles = await fs.readdir(path.join(profile,'station-shared-project-cache'));
    assert.equal(encryptedFiles.length,1);
    const encrypted = await fs.readFile(path.join(profile,'station-shared-project-cache',encryptedFiles[0]));
    assert.equal(encrypted.includes(Buffer.from('Fictional')),false);
  });
}

test('cancellation after encryption leaves the last complete local copy and no staged file', async t => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'station-sync-'));
  t.after(() => fs.rm(profile,{recursive:true,force:true}));
  const safeStorage = encryption();
  const cache = createProjectSyncCache({profile,safeStorage,platform:'darwin',now:()=>10});
  const first = createRevision(scope,project);
  const next = createRevision(scope,{...project,projectTitle:'Updated fictional project'});
  await cache.commit({scope,update:updateFor(first),expectedRevision:null});
  const interrupted = new AbortController();
  const encrypt = safeStorage.encryptStringAsync.bind(safeStorage);
  safeStorage.encryptStringAsync = async text => {
    const bytes = await encrypt(text);
    interrupted.abort(new Error('Session closed before the commit'));
    return bytes;
  };
  await assert.rejects(cache.commit({scope,update:updateFor(next,first.revision,first),
    expectedRevision:first.revision,signal:interrupted.signal}), /Session closed before the commit/);
  const saved = await cache.read(scope);
  assert.equal(saved.snapshot.revision,first.revision);
  assert.equal(saved.syncedAt,10);
  assert.equal((await fs.readdir(path.join(profile,'station-shared-project-cache'))).length,1);
});

test('forgetting one protected shared copy leaves another host’s copy and the original file intact', async t => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'station-sync-'));
  t.after(() => fs.rm(profile,{recursive:true,force:true}));
  const other = {...scope,host:'c'.repeat(64)};
  const original = path.join(profile,oldMap.name);
  await fs.writeFile(original,oldMapData);
  const cache = createProjectSyncCache({profile,safeStorage:encryption(),platform:'darwin'});
  for (const identity of [scope,other]) {
    const revision = createRevision(identity,project,[oldMap]);
    await cache.commit({scope:identity,update:updateFor(revision),expectedRevision:null,
      attachments:[{id:oldMap.id,data:oldMapData}]});
  }
  await cache.forget(scope);
  assert.equal(await cache.read(scope),undefined);
  assert.deepEqual((await cache.list()).map(entry => entry.scope),[other]);
  assert.deepEqual(await fs.readFile(original),oldMapData);
});

test('Windows Save File Copy proposes portable names and validates the chosen name before writing', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'station-copy-names-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true}));
  const examples = [
    ['NUL.draft.pdf','_NUL.draft.pdf'], ['lpt² .txt','_lpt² .txt'], ['CONOUT$','_CONOUT$'],
    ['Fictional map.pdf. ','Fictional map.pdf'], ['Day 2: Map.pdf','Day 2_ Map.pdf'],
    ['... ','Reference file'], ['Décor Notes.txt','Décor Notes.txt'],
  ];
  for (const [name,expected] of examples) {
    await saveSharedFileCopy({directory,name,bytes:oldMapData,platform:'win32',
      async showSaveDialog({defaultPath}) {
        assert.equal(defaultPath,path.join(directory,expected));
        return {canceled:true};
      }});
  }
  for (const chosen of ['PRN.notes.txt','LPT¹.txt','Day Plan.txt.','Day Plan.txt ']) {
    await assert.rejects(saveSharedFileCopy({directory,name:'Day Plan.txt',bytes:oldMapData,platform:'win32',
      showSaveDialog:async () => ({filePath:path.join(directory,chosen)})}),/Choose a Windows file name/);
  }
  assert.deepEqual(await fs.readdir(directory),[]);
});

test('colliding labels stay distinct in the reopened vault and export without changing originals', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'station-copy-labels-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const profile = path.join(root,'guest'), directory = path.join(root,'downloads');
  const originalFolders = [path.join(root,'first'),path.join(root,'second')];
  await Promise.all([profile,directory,...originalFolders].map(folder => fs.mkdir(folder)));
  const labels = ['CAFÉ Map.txt','Cafe\u0301 Map.txt'];
  const contents = [oldMapData,scriptData];
  const originals = labels.map((label,i) => path.join(originalFolders[i],label));
  const files = labels.map((label,i) => makeFile(String(i+1),label,contents[i]));
  const options = {profile,safeStorage:encryption(),platform:'win32'};
  await Promise.all(originals.map((filename,i) => fs.writeFile(filename,contents[i])));
  const snapshot = createRevision(scope,project,files);
  await createProjectSyncCache(options).commit({scope,update:updateFor(snapshot),expectedRevision:null,
    attachments:files.map((file,i) => ({id:file.id,data:contents[i]}))});
  const vaultDirectory = path.join(profile,'station-shared-project-cache');
  const [vaultName] = await fs.readdir(vaultDirectory);
  assert.match(vaultName,/^[a-f0-9]{64}\.vault$/);
  const vaultPath = path.join(vaultDirectory,vaultName), before = await fs.readFile(vaultPath);
  const reopened = createProjectSyncCache(options);
  const copy = await reopened.read(scope);
  assert.deepEqual(copy.snapshot.files,files);
  assert.deepEqual(copy.availableFileIds,files.map(file => file.id));
  const first = path.join(directory,labels[0]);
  const alternate = path.join(directory,'Cafe\u0301 Map (2).txt');
  for (const [i,file] of copy.snapshot.files.entries()) {
    const bytes = await reopened.readAttachment({scope,id:file.id});
    const exportCopy = showSaveDialog => saveSharedFileCopy({directory,name:file.name,bytes,showSaveDialog,platform:'win32'});
    if (i === 1) {
      await assert.rejects(exportCopy(async () => ({filePath:path.join(directory,labels[i])})),/existing file unchanged/);
      await assert.rejects(exportCopy(async () => ({filePath:originals[0]})),/existing file unchanged/);
    }
    await exportCopy(async ({defaultPath}) => {
      assert.equal(defaultPath,i === 0 ? first : alternate);
      return {filePath:defaultPath};
    });
  }
  assert.deepEqual(await fs.readFile(first),contents[0]);
  assert.deepEqual(await fs.readFile(alternate),contents[1]);
  assert.deepEqual(await Promise.all(originals.map(filename => fs.readFile(filename))),contents);
  assert.deepEqual(await fs.readdir(vaultDirectory),[vaultName]);
  assert.deepEqual(await fs.readFile(vaultPath),before);
});

test('simultaneous attempts to save at the same location preserve the first complete copy', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'station-copy-exclusive-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true}));
  const name = 'Day Plan.txt', filePath = path.join(directory,name);
  const copies = [oldMapData,scriptData];
  const results = await Promise.allSettled(copies.map(bytes => saveSharedFileCopy({directory,name,bytes,
    showSaveDialog:async () => ({filePath})})));
  assert.equal(results.filter(result => result.status === 'fulfilled').length,1);
  assert.match(results.find(result => result.status === 'rejected').reason.message,/existing file unchanged/);
  assert.deepEqual(await fs.readFile(filePath),copies[results.findIndex(result => result.status === 'fulfilled')]);
});

test('the protected scope proof stays stable across a fresh approved connection and a reopened profile', async t => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'station-sync-'));
  t.after(() => fs.rm(profile,{recursive:true,force:true}));
  const now = 42_000;
  const options = {profile,platform:'darwin',safeStorage:encryption(),now:()=>now};
  const cache = createProjectSyncCache(options);
  assert.deepEqual(await cache.list(),[]);
  assert.deepEqual(await fs.readdir(profile),[]);
  function connection(roomId) {
    const host = ephemeralKey(), guest = ephemeralKey();
    const inviteId = 'fixture-'+roomId;
    const shared = {roomId,peerId:'fixture-guest',inviteId,expected:commitment(host.publicKey,inviteId)};
    const hostConnection = pair({...shared,local:host,remote:guest.publicKey,host:true});
    const guestConnection = pair({...shared,local:guest,remote:host.publicKey,host:false});
    const channel = hostConnection.syncBinding;
    assert.equal(channel,guestConnection.syncBinding);
    wipe(hostConnection);
    wipe(guestConnection);
    return {channel,challenge:makeChallenge(now)};
  }
  const first = connection('first');
  const second = connection('next');
  const ids = {projectId:'synthetic-local-project-id',scenarioId:'day-one'};
  const proof = await cache.prove({...first,...ids});
  const verified = verifyScope(proof,first,now);
  const reopened = createProjectSyncCache(options);
  const next = await reopened.prove({...second,...ids});
  assert.deepEqual(verifyScope(next,second,now),verified);
  assert.throws(() => verifyScope(proof,second,now),/could not be verified/);
  assert.throws(() => verifyScope(next,second,now+31_000),/expired or changed/);
  const another = await reopened.prove({...second,...ids,scenarioId:'day-two'});
  assert.notEqual(verifyScope(another,second,now).project,verified.project);
  assert.equal(JSON.stringify(proof).includes(ids.projectId),false);
  assert.deepEqual(await cache.list(),[]);
});

test('fails closed when protected storage is unavailable', async t => {
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'station-sync-'));
  t.after(() => fs.rm(profile,{recursive:true,force:true}));
  const cache=createProjectSyncCache({profile,safeStorage:{isAsyncEncryptionAvailable:async()=>false},platform:'darwin'});
  const snapshot=createRevision(scope,project);
  await assert.rejects(cache.commit({scope,update:updateFor(snapshot),expectedRevision:null}),
    /Protected shared project storage is unavailable/);
  assert.deepEqual(await fs.readdir(profile),[]);
});
