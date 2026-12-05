'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');

test('repairs only exact unique numbered scenes and unoccupied shot numbers',async()=>{
 const {repairShotAssociations,nextLinedShotNumber,shotNumberProblem}=await import('../../desk/web/shot-identifiers.js');
 const labels=['1','2','2A','10','02','3','3','4','A12'];
 const breakdowns=labels.map((scene,index)=>({scene,type:'scene',id:'s'+index,scriptPage:2}));
 const initial=[
  ['s0','.1'],['s0','2.1'],['s0','2.2'],['s0','10.1'],['s0','2a.3B'],['s0','A12.2'],
  ['s0','2.WIDE'],['s0','ALT.01'],['s0','99.2'],['s0','A'],['s0','3.5'],['s0','02.9'],
  ['s0','2.6'],['s1','6'],['s0','4.7'],['s3','4.7'],['s0','2.1.3']
 ];
 const shots=initial.map(([sceneId,number],i)=>({id:'shot'+i,sceneId,number,metadata:{status:'Ready',note:'synthetic'}}));
 const project={breakdowns,_shots:shots,_linedScript:{
  numbering:{s0:'2.2',s3:'.7'}, documents:[{marks:shots.map((shot,i)=>({shotId:shot.id,page:1,note:'Mark '+i}))}]
 }};
 const before=structuredClone(project);
 assert.equal(repairShotAssociations(project),6);
 const changed={1:['s1','.1'],2:['s1','.2'],3:['s3','.1'],4:['s2','.3B'],5:['s8','.2'],11:['s4','.9']};
 assert.deepEqual(shots.map(({sceneId,number})=>[sceneId,number]),initial.map((row,index)=>changed[index]||row));
 for(const [i,shot] of shots.entries()){
  assert.equal(shot.id,before._shots[i].id);
  assert.deepEqual(shot.metadata,before._shots[i].metadata);
 }
 assert.deepEqual(project._linedScript.documents,before._linedScript.documents);
 assert.deepEqual(project._linedScript.numbering,{s1:'.2',s3:'.7'});
 assert.equal(nextLinedShotNumber(project,'s0'),'.2');
 assert.equal(nextLinedShotNumber(project,'s1'),'.3');
 assert.equal(nextLinedShotNumber(project,'s3'),'.8');
 const repaired=structuredClone(project);
 assert.equal(repairShotAssociations(project),0);
 assert.deepEqual(project,repaired);
 assert.match(shotNumberProblem(project,'s0','10.1'),/scene 10/);
 assert.equal(shotNumberProblem(project,'s3','10.1'),'');
 assert.equal(shotNumberProblem(project,'s5','3.5'),'');
 assert.equal(shotNumberProblem(project,'s0','2.WIDE'),'');
});

test('resolved filming days use the exact scene ID and can show several memberships',async()=>{
 const {shotDayIndexes}=await import('../../desk/web/shots.js');
 const split=[['scene-2-split-A','scene-1'],['scene-2-split-B','scene-10'],['scene-2-split-A']];
 assert.deepEqual(shotDayIndexes('scene-2-split-A',split),[0,2]);
 assert.deepEqual(shotDayIndexes('scene-2-split-B',split),[1]);
 assert.deepEqual(shotDayIndexes('scene-1',split),[0]);
 assert.deepEqual(shotDayIndexes('scene-10',split),[1]);
 assert.deepEqual(shotDayIndexes('scene-2',split),[]);
});
