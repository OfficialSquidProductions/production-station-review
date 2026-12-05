'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const D=require('../core/domain.cjs'),A=require('../web/availability.js'),{render}=require('../core/gcasper.cjs');
function make(type='cast'){
 const p=D.newProject('Synthetic Cast Release'),d=p.days[0],person={id:'actor',type,name:'Test Actor',character:'Test Character'};
 p.defaults.zone='America/New_York';p.defaults.generalCall='08:00';p.defaults.wrap='20:00';
 d.date='2026-12-02';d.layout.clock='12';p.people.push(person);
 const call={personId:person.id,offset:0,call:'09:00',loseAt:''};d.calls.push(call);
 const log=(state,windows=[],date=d.date)=>A.set(p,person.id,date,{state,windows});
 const resolved=()=>D.resolve(p,d.id).calls[0];
 return {p,d,person,call,log,resolved};
}
const window=(start,end,nextDay=false)=>({start,end,nextDay});
test('all-day cast uses estimated wrap; inherited blank stays blank and editable storage is not changed',()=>{
 const f=make();f.log('all-day');
 assert.equal(f.resolved().loseAt,'20:00');
 assert.match(render(D.resolve(f.p,f.d.id)),/<td>8:00 PM<\/td>/);
 assert.equal(f.call.loseAt,'');
 f.d.overrides.wrap='';assert.equal(f.resolved().loseAt,'');
 f.call.loseAt='16:30';assert.equal(f.resolved().loseAt,'16:30');
 f.d.overrides.wrap='17:00';assert.equal(f.resolved().loseAt,'16:30');
});
test('limited availability ends at the earlier of wrap and end of continuous coverage',()=>{
 const f=make();f.log('windows',[window('08:00','12:00'),window('13:00','22:00')]);
 assert.equal(f.resolved().loseAt,'12:00');
 f.d.overrides.wrap='11:00';assert.equal(f.resolved().loseAt,'11:00');
 f.d.overrides.wrap='';assert.equal(f.resolved().loseAt,'12:00');
 f.call.call='12:00';assert.equal(f.resolved().loseAt,'');
 f.log('windows',[window('08:00','12:00'),window('12:00','17:00')]);
 assert.equal(f.resolved().loseAt,'17:00');
});
test('unknown, unavailable, on-call, and crew are not auto-filled',()=>{
 const f=make();
 assert.equal(f.resolved().loseAt,'');
 for(const state of ['unavailable','on-call']){f.log(state);assert.equal(f.resolved().loseAt,'');}
 const crew=make('crew');crew.log('all-day');assert.equal(crew.resolved().loseAt,'');
});
test('overnight caps release, preserves date offset, and prints next day',()=>{
 const f=make();f.call.call='22:00';f.p.defaults.generalCall='19:00';f.d.overrides.wrap='04:00';
 f.log('windows',[window('21:00','02:00',true)]);
 assert.equal(f.resolved().loseAt,'02:00');assert.equal(f.resolved().loseOffset,1);
 assert.match(render(D.resolve(f.p,f.d.id)),/<td>2:00 AM \+1 day<\/td>/);
 f.d.overrides.wrap='01:00';assert.equal(f.resolved().loseAt,'01:00');
});
test('availability in production timezone converts back to the local shoot clock',()=>{
 const f=make();f.d.overrides.zone='America/Los_Angeles';f.log('windows',[window('12:00','15:00')]);
 assert.equal(f.resolved().loseAt,'12:00');
});
