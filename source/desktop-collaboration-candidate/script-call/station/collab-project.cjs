'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { randomUUID } = require('node:crypto');
const { hash } = require('../core/domain.cjs');
const Link = require('./linked-project.cjs');
const Departments = require('../web/department-instructions.js');

function createProjectAdapter({desk,store,fields,pdfLib,profile,projectId,scenarioId,planningApply,dailySave,dailyPrepare,dailyRefresh,busy,history,projectScriptPages}) {
  const {dailyFields,planningField,planningTargets,targetId,validateValue,overlappingLines}=fields;
  const linkedId=Link.linkedId(projectId,scenarioId);
  let pdf, scriptBytes, scriptHash, pageCount=0, pageText=[];
  const chunkSize=96*1024, maxSharedScript=2*1024*1024;
  const restores=new Map(history?.restores||[]);

  async function prepare() {
    const project=desk.read(projectId);
    const lining=project._linedScript, digest=lining?.activePdf;
    if(!digest || !/^[a-f0-9]{64}$/.test(digest)) return;
    const file=path.join(profile,'planning','pdfs',digest+'.pdf');
    const stat=await fs.promises.stat(file);
    if(!stat.isFile() || stat.size>40*1024*1024) throw Error('Choose an original script PDF under 40 MB.');
    const bytes=await fs.promises.readFile(file);
    if(hash(bytes)!==digest) throw Error('The original script PDF failed its integrity check.');
    const count=(await pdfLib.PDFDocument.load(bytes,{updateMetadata:false})).getPageCount();
    const includePreview=bytes.length<=maxSharedScript&&count<=200;
    const {text,preview}=await projectScriptPages(digest,Math.min(200,count),includePreview);
    pageText=text;
    pageCount=count;
    pdf=digest;
    if(!includePreview||preview?.length!==count)return;
    // Build only from rendered page images. Imported PDF metadata, actions,
    // annotations and embedded files never enter the guest document.
    const flattened=await pdfLib.PDFDocument.create({updateMetadata:false});
    let total=0;
    for(const {width,height,jpeg} of preview){
      if(!Number.isFinite(width)||!Number.isFinite(height)||Math.min(width,height)<1||
         Math.max(width,height)>10000||typeof jpeg!=='string'||jpeg.length>1700000||
         !/^[A-Za-z0-9+/]+={0,2}$/.test(jpeg))return;
      const image=Buffer.from(jpeg,'base64');
      total+=image.length;
      if(total>1700000)return;
      const embedded=await flattened.embedJpg(Uint8Array.from(image));
      flattened.addPage([width,height]).drawImage(embedded,{x:0,y:0,width,height});
    }
    const projected=Buffer.from(await flattened.save());
    if(projected.length<=maxSharedScript) {
      scriptBytes=projected;
      scriptHash=hash(projected);
    }
  }
  function dailyState(source) {
    const incoming=Link.projectSource(source,scenarioId,desk.schedule);
    if(!store.list().some(row=>row.id===linkedId)) return {incoming,state:null};
    const state=store.get(linkedId);
    return {incoming,state};
  }
  function targets(scopes,source=desk.read(projectId),context) {
    const rows=planningTargets(source,scenarioId,source._linedScript?.activePdf===pdf?pageCount:0);
    if(scopes.includes('daily')) {
      for(const day of (context||dailyState(source)).incoming.days.slice(0,100)) {
        for(const [field,label] of Object.entries(dailyFields))
          rows.push({workspace:'daily',itemId:day.id,field,label:day.label+' · '+label});
      }
    }
    return rows.filter(row=>scopes.includes(row.workspace));
  }
  function dailyField(project,day,field) {
    const override=day.overrides[field], value=override??project.defaults[field];
    return {value,override,blocked:!!day.lockedRevisionId,
      baseline:[day.stationSignature,day.lockedRevisionId??null,override??null,value]};
  }
  function readDaily(source,target,context) {
    const {incoming,state}=context||dailyState(source);
    const current=context?.current||Link.reconcile(state?.project,incoming);
    const day=current.days.find(row=>row.id===target.itemId);
    if(!day||!Object.hasOwn(dailyFields,target.field)) throw Error('This draft field is unavailable.');
    return {...dailyField(current,day,target.field),project:current,state,day};
  }
  function inspect(source,target,context) {
    if(target.workspace==='lined'&&(target.itemId!==pdf||Number(target.field)>=pageCount))
      throw Error('This script revision changed. Re-anchor the suggestion to the current script.');
    const row=target.workspace==='daily'?readDaily(source,target,context):planningField(source,scenarioId,target);
    const {value,blocked,baseline,options}=row;
    return {version:hash(baseline),value,blocked,options};
  }
  function read(target) {return inspect(desk.read(projectId),target);}
  function projection(scopes,shareNotes=false) {
    const source=desk.read(projectId);
    const context=scopes.includes('daily')?dailyState(source):undefined;
    if(context) context.current=Link.reconcile(context.state?.project,context.incoming);
    const rows=targets(scopes,source,context).flatMap(target=>{
      try {return [{...target,...inspect(source,target,context),pageText:target.workspace==='lined'?pageText[Number(target.field)]:undefined}];} catch {return [];}
    });
    return {rows,dailyNotes:shareNotes&&context?departmentNotes(context.incoming):[]};
  }
  function scriptInfo(){
    if(!scriptBytes||desk.read(projectId)._linedScript?.activePdf!==pdf)return;
    return {digest:pdf,sha256:scriptHash,size:scriptBytes.length,chunkSize};
  }
  function scriptChunk(index,digest){
    const info=scriptInfo();
    if(!info||digest!==info.digest||!Number.isSafeInteger(index)||index<0||index>=Math.ceil(info.size/chunkSize))
      throw Error('This script revision is no longer shared.');
    return scriptBytes.subarray(index*chunkSize,(index+1)*chunkSize).toString('base64');
  }
  function checkProposal({proposal,current,resolution,pending}) {
    if(proposal.target.workspace!=='lined') return true;
    const existing=overlappingLines(current.value.lines,proposal.value);
    const competing=pending.some(other=>targetId(other.target)===targetId(proposal.target)&&overlappingLines([other.value],proposal.value).length);
    if(!existing.length&&!competing) return true;
    if(resolution?.choice==='both') return true;
    return resolution?.choice==='replace'&&existing.some(line=>line.id===resolution.id);
  }
  function canAccess({target,action}) {
    try {
      const row=read(target);
      if(action==='read') return true;
      return !row.blocked;
    } catch {return false;}
  }
  async function apply({target,value,expectedVersion,operationId,kind,originalOperationId,signal,resolution,prepareDecision}) {
    const reverting=kind==='revert';
    const restore=reverting?restores.get(originalOperationId):undefined;
    if(reverting&&target.workspace==='lined'&&!restore) throw Error('The original coverage record is unavailable.');
    const latest=read(target);
    if(latest.version!==expectedVersion) throw Error('This field changed. Review the latest value.');
    if(latest.blocked) throw Error('Create a new Daily Sheet draft before changing the call time.');
    if(signal.aborted) throw Error('The session ended before the decision was saved.');
    if(!reverting) {
      value=validateValue(target,value);
      if(isDeepStrictEqual(value,latest.value)) throw Error('The suggested value is already approved.');
    }
    if(target.workspace!=='daily') {
      const source=desk.read(projectId);
      const {baseline}=planningField(source,scenarioId,target);
      if(hash(baseline)!==expectedVersion) throw Error('This field changed. Review the latest value.');
      const result=await planningApply({projectId,scenarioId,target,baseline,value,resolution,restore,
        markId:randomUUID(),operationId},signal,prepareDecision);
      if(!reverting&&result.restore) restores.set(operationId,result.restore);
      return result;
    }
    if(busy()) throw Error('Finish the current Daily Sheet action before approving this field.');
    const finish=await dailyPrepare(linkedId);
    let result;
    try {
      const info=readDaily(desk.read(projectId),target);
      if(signal.aborted||busy()||hash(info.baseline)!==expectedVersion||info.blocked)
        throw Error('The draft changed during review. Check the latest Daily Sheet.');
      if(reverting&&restore?.inherited) delete info.day.overrides[target.field];
      else info.day.overrides[target.field]=value;
      const next=dailyField(info.project,info.day,target.field);
      result={version:hash(next.baseline),value:next.value};
      const undo=reverting?undefined:{inherited:info.override===undefined};
      const receipt={projectId,operationId,record:prepareDecision(result),restore:undo};
      const state=dailySave(receipt,()=>info.state?store.save(info.project,info.state.version):store.create(info.project));
      if(undo) restores.set(operationId,undo);
      await dailyRefresh(linkedId,state).catch(()=>{});
    } finally {await finish();}
    return result;
  }
  return {scriptInfo,scriptChunk,restoreHistory:()=>[...restores],prepare,targets,projection,read,apply,checkProposal,canAccess,validateValue,overlappingLines};
}

// Resolve the same scheduled-scene instructions as the native sheet, from
// the linked source only. Saved local notes, printed schedule rows and contacts
// never enter this projection.
function departmentNotes(incoming){
  const known=Departments.context(incoming);
  return incoming.days.slice(0,100).flatMap(day=>
    Departments.resolve(incoming,day,known).rows.filter(row=>row.fromSource&&row.note).slice(0,32)
      .map(({name,note})=>({dayId:day.id,name:name.slice(0,120),note:note.length>1000?note.slice(0,999)+'…':note})));
}

module.exports={createProjectAdapter};
