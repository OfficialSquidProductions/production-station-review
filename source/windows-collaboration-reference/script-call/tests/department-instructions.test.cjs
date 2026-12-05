'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const D=require('../core/domain.cjs'),A=require('../core/archive.cjs');
const {Store}=require('../core/store.cjs');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const Draft=require('../web/department-instructions.js');
const {renderSheet}=require('../core/sheet.cjs');

function fixture(){
 const project=D.newProject('Synthetic departments'),[first]=project.days,second=D.newDay(project,'2026-12-03');
 project.days.push(second);
 const propTag={ucid:104,category:'p',categoryName:'Props',name:'Camera-safe prop'};
 const newScene=(id,number,notes,breakdownElements=[])=>({id,number,slug:'INT. FIXTURE',eighths:1,synopsis:'',castIds:[],notes,breakdownElements});
 project.scenes=[
  newScene('scene-first','1','SFPX: Fog trigger\nVFX: Screen insert\nPlain scene note\nProps: Camera-safe prop',[propTag]),
  newScene('scene-next','2A','Costume: Synthetic raincoat\nProps: Different-day prop',[{...propTag,name:'Different-day prop'},{ucid:932,category:'custom-a',categoryName:'Ångstrom Lab',name:'Calibration template'}])
 ];
 const strip=(id,scene)=>({id,type:'scene',sceneId:scene,description:'',start:'',offset:0,duration:60});
 first.schedule=[strip('first-a','scene-first'),strip('first-split','scene-first')];
 second.schedule=[strip('next-a','scene-next')];
 project.sheetDefaults.departmentNotes='CAMERA: Spare mount\nUnassigned production free text';
 first.sheetOverrides.departmentNotes='Props\nScene 2A: Older cached prop\nSFX: Spare fog fluid\nUnassigned daily free text';
 return {project,first,second};
}
const row=(rows,name)=>rows.find(item=>item.name===name);

test('day source, historic category aliases, and exact original recovery',()=>{
 const {project,first,second}=fixture(),before=D.clone(project);
 const {rows,legacy}=Draft.resolve(project,first);
 assert.equal(row(rows,'Props').note,'Scene 1: Camera-safe prop');
 assert.equal(row(rows,'Special Effects').note,'Scene 1: Fog trigger\nSpare fog fluid');
 assert.equal(row(rows,'Visual Effects').note,'Scene 1: Screen insert');
 assert.equal(row(rows,'Camera').note,'Spare mount');
 assert.equal(row(rows,'Costume').note,'');
 assert.equal(legacy[0].text,first.sheetOverrides.departmentNotes);
 assert.equal(legacy[1].text,project.sheetDefaults.departmentNotes);
 for(const preset of ['gcasper','narrative','commercial','compact']){
  first.layout.preset=preset;
  const html=renderSheet(D.resolve(project,first.id),'');
  assert.equal(html.split('Fog trigger').length,2);
  assert.equal(html.split('Camera-safe prop').length,2);
  assert.doesNotMatch(html,/Different-day prop|Older cached prop|Unassigned production free text/);
 }
 first.layout.preset=before.days[0].layout.preset;
 assert.deepEqual(project,before);
 assert.match(row(Draft.resolve(project,second).rows,'Ångstrom Lab').note,/Calibration template/);
});

test('local choices overrule only their own row and preserve custom rows if they become breakdown departments',()=>{
 const {project,first,second}=fixture();
 first.departmentInstructions={onlyBreakdown:true,rows:[
  {id:'department:props',note:''},{id:'department:special effects',removed:true},
  {id:'local:synthetic',name:'Ångstrom Lab',note:'My custom handling'}
 ]};
 assert.equal(row(Draft.resolve(project,first).rows,'Props').note,'');
 assert.equal(row(Draft.resolve(project,first).rows,'Special Effects'),undefined);
 assert.equal(row(Draft.resolve(project,first).rows,'Ångstrom Lab'),undefined);
 first.schedule.push(...second.schedule);
 const results=Draft.resolve(project,first).rows;
 assert.equal(results.filter(item=>item.name==='Ångstrom Lab').length,1);
 assert.equal(row(results,'Ångstrom Lab').note,'My custom handling');
 assert.match(row(results,'Costume').note,/Synthetic raincoat/);
 assert.equal(row(results,'Props').note,'');
 assert.match(row(Draft.resolve(project,second).rows,'Props').note,/Different-day prop/);
});

test('portable files preserve both structured choices and unassigned legacy text',t=>{
 const {project,first}=fixture(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'station-department-test-'));
 const store=new Store(dir);t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
 first.departmentInstructions={onlyBreakdown:false,rows:[{id:'department:props',note:''},{id:'department:costume',removed:true}]};
 store.create(project);
 const raw=A.exportArchive(store,project.id),copy=A.importAsCopy(store,raw);
 assert.deepEqual(copy.project.days[0].departmentInstructions,first.departmentInstructions);
 assert.equal(copy.project.days[0].sheetOverrides.departmentNotes,first.sheetOverrides.departmentNotes);
 first.departmentInstructions.rows.push({id:'department:props',note:'duplicate'});
 assert.throws(()=>D.validateProject(project),/Invalid department instruction row/);
});
