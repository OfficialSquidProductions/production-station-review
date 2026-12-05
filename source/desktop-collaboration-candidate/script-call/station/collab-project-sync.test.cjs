'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {applyUpdate, createRevision, missingFiles, updateFor} = require('./collab-project-sync.cjs');
const {showSharedCopy} = require('./collab-project-sync-view.cjs');

const scope = {host:'a'.repeat(64), project:'b'.repeat(64)};
const target = (id, value, version) => ({id, label:id, kind:'shots', value, version});
const file = (digit, hash, bytes = 100) => ({id:digit.repeat(32), name:'reference-'+digit+'.pdf',
  sha256:hash.repeat(64), bytes});

test('sends only changed rows and applies the delta to the exact saved revision', () => {
  const unchanged = target('scene-2', 'Wide lens', 2);
  const previous = createRevision(scope, {projectTitle:'Synthetic', targets:[target('scene-1','35',1), unchanged]});
  const current = createRevision(scope, {projectTitle:'Synthetic', targets:[target('scene-1','50',3), unchanged]});
  const patch = updateFor(current, previous.revision, previous);
  assert.equal(patch.kind,'delta');
  assert.deepEqual(patch.changed.map(row => row.id), ['scene-1']);
  assert.deepEqual(patch.removed, []);
  assert.equal(patch.order, undefined);
  assert.deepEqual(applyUpdate(patch,previous,scope),current);
  assert.throws(() => applyUpdate(patch,current,scope), /full shared project revision/);
});

test('handles row removal, reordering and explicit script removal', () => {
  const one = target('1','one',1), two = target('2','two',2), three = target('3','three',3);
  const previous = createRevision(scope,{projectTitle:'Synthetic',targets:[one,two,three],
    script:{digest:'script',sha256:'c'.repeat(64),size:1500,chunkSize:1000}});
  const current = createRevision(scope,{projectTitle:'Synthetic',targets:[three,one],script:null});
  const patch = updateFor(current,previous.revision,previous);
  assert.deepEqual(patch.removed,['2']);
  assert.deepEqual(patch.order,['3','1']);
  assert.equal(patch.script,null);
  assert.deepEqual(applyUpdate(patch,previous,scope),current);
});

test('uses a verified snapshot for a missing base and rejects another project or edited receipt', () => {
  const current = createRevision(scope,{projectTitle:'Synthetic',targets:[target('1','one',1)]});
  const message = updateFor(current,'f'.repeat(64),undefined);
  assert.equal(message.kind,'snapshot');
  assert.deepEqual(applyUpdate(message,undefined,scope),current);
  assert.throws(() => applyUpdate(message,undefined,{...scope,project:'d'.repeat(64)}), /another shared project/);
  const changed = {...message,project:{...message.project,projectTitle:'Other'}};
  assert.throws(() => applyUpdate(changed,undefined,scope), /revision did not verify/);
});

test('presence, locks and local editor metadata do not enter a saved revision', () => {
  const original = {projectTitle:'Synthetic',targets:[target('1','one',1)]};
  const connected = { ...original, participants:[{name:'Fictional'}], suggestions:[{}],
    targets:[{...original.targets[0],lockedBy:'Fictional',lockedBySelf:true,localPath:'/local/reference.pdf'}] };
  const current = createRevision(scope,original), cached = createRevision(scope,connected);
  assert.deepEqual(cached,current);
  assert.equal(updateFor(current,cached.revision,cached).kind,'current');
});

test('a reopened shared script renders saved page text without a live PDF', async t => {
  class Element {
    constructor(tag) {
      this.tagName=tag;
      this.dataset={};
      this.children=[];
      this.textContent='';
    }
    append(...nodes){this.children.push(...nodes);}
    replaceChildren(...nodes){this.children=nodes;}
    setAttribute(){}
    get firstChild(){return this.children[0];}
    set innerHTML(_value){assert.fail('A saved copy must use the text renderer');}
  }
  const oldDocument=globalThis.document,oldWindow=globalThis.window;
  t.after(()=>{globalThis.document=oldDocument;globalThis.window=oldWindow;});
  globalThis.document={createElement:tag=>new Element(tag),body:new Element('body'),
    addEventListener(){},querySelector(){return null;}};
  globalThis.window={addEventListener(){},stationCollaboration:{
    script(){assert.fail('Offline rendering must never request a PDF');}
  }};

  const script={digest:'c'.repeat(64),sha256:'d'.repeat(64),size:1000,chunkSize:96*1024};
  function saved(title,pageText){
    return {availableFileIds:[],syncedAt:200,snapshot:createRevision(scope,{
      projectTitle:title,script,targets:[{id:'lined:'+script.digest+':0',kind:'lined',page:0,
        pageLabel:'Page 1',pageText,value:{lines:[]}}]
    })};
  }
  const first=saved('Fictional first copy','First scene directions');
  const second=saved('Fictional second copy','Other scene directions');
  const live=showSharedCopy(first,{});
  assert.deepEqual(live.script,script);
  const offline=showSharedCopy(first);
  assert.equal(offline.script,undefined);
  assert.equal(offline.canSuggest,false);
  assert.deepEqual(first.snapshot.script,script);

  const {createGuestWorkspace}=await import('../../desk/web/station-collab-workspace.js');
  const root=new Element('main'),summary=new Element('div');
  const workspace=createGuestWorkspace({root,title:new Element('input'),subtitle:new Element('div'),summary});
  const text=()=>root.firstChild.children[1].children.map(node=>node.textContent);
  workspace.set({...offline,script},'lined');
  assert.deepEqual(text(),['Page 1','First scene directions']);
  assert.equal(summary.textContent,'Saved copy · read only');
  workspace.set(showSharedCopy(second),'lined');
  assert.deepEqual(text(),['Page 1','Other scene directions']);
});

test('selects missing and changed attachments and leaves large media for explicit action', () => {
  const unchanged=file('1','c'), changed=file('2','d'), missing=file('3','e'), large=file('4','f',8*1024*1024);
  const known=[unchanged,file('2','a'),file('5','b')];
  assert.deepEqual(missingFiles([unchanged,changed,missing,large],known),[
    {...changed,automatic:true},{...missing,automatic:true},{...large,automatic:false},
  ]);
  assert.throws(() => missingFiles([{...missing,name:'nested/asset.pdf'}],[]), /file name is invalid/);
});
