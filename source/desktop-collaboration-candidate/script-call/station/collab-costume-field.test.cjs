'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const fields=import('../../desk/web/station-collab-fields.mjs');
const scenario='production-schedule';
const target={workspace:'workspace',itemId:'scene-one',field:'costumeNote'};

function project(comments){
  return {
    breakdowns:[{id:'scene-one',type:'scene',scene:'1',comments,description:'Fictional synopsis'},
      {id:'scene-two',type:'scene',scene:'2',comments:'COSTUME: Fictional unscheduled note'}],
    calendars:[],
    stripboards:[{id:scenario,boards:[{_stationDayIds:['day-one'],breakdownIds:[['scene-one']]}]}]
  };
}

test('Costume approvals replace only the eligible note body and retain other comments',async()=>{
  const {planningTargets,planningField,applyPlanningField}=await fields;
  const comments='Camera: Retain lens\r\nCoStUmE :\tOriginal  \r\nPrivate fixture remark';
  const owner=project(comments);
  const shared=planningTargets(owner,scenario,0).filter(row=>row.workspace==='workspace');
  assert.deepEqual(shared,[{...target,label:'Scene 1 · Costume note'}]);
  const read=planningField(owner,scenario,target);
  assert.equal(read.value,'Original');
  assert.ok(!JSON.stringify(read).includes('Private fixture remark'));
  applyPlanningField(owner,scenario,target,'Revised fitting');
  assert.equal(owner.breakdowns[0].comments,comments.replace('Original','Revised fitting'));
  assert.equal(owner.breakdowns[0].description,'Fictional synopsis');
  assert.notDeepEqual(planningField(owner,scenario,target).baseline,read.baseline);
  applyPlanningField(owner,scenario,target,read.value);
  assert.equal(owner.breakdowns[0].comments,comments);
});

test('ambiguous and unscheduled notes are omitted, and other Breakdown fields are unavailable',async()=>{
  const {planningTargets,planningField,applyPlanningField,validateValue}=await fields;
  for(const comments of ['Costume: First\ncostume: Second','Camera: First\n  Costume: Continuation',
    'Costume: First\n  Continued note','Costume:','Notes for production','Costume: '+'x'.repeat(401)]){
    const owner=project(comments);
    assert.equal(planningTargets(owner,scenario,0).some(row=>row.workspace==='workspace'),false);
    assert.throws(()=>planningField(owner,scenario,target),/single shared Costume note/);
  }
  const owner=project('Costume: Original');
  assert.throws(()=>planningField(owner,scenario,{...target,itemId:'scene-two'}),/unavailable/);
  assert.throws(()=>applyPlanningField(owner,scenario,{...target,field:'description'},'A new synopsis'),/unavailable/);
  for(const value of ['','   ','Two\nlines','Middle\tspace','x'.repeat(401)])
    assert.throws(()=>validateValue(target,value),/one line of Costume notes/);
  assert.equal(owner.breakdowns[0].comments,'Costume: Original');
});
