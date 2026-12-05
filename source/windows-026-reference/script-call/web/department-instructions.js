'use strict';

(function(root,factory){
 if(typeof module==='object'&&module.exports)module.exports=factory(require('./department-groups.js'),require('./record-recovery.js'));
 else root.DepartmentInstructions=factory(root.DepartmentGroups,root.RecordRecovery);
})(globalThis,(groups,records)=>{
 const standard=['Props','Makeup / Hair','Costume','Set Dressing','Special Effects','Weapons','Camera','Sound','Grip / Electric','Stunts','Locations','Transportation','Visual Effects'];
 const normalize=value=>String(value??'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
 const aliases=new Map(standard.map(name=>[groups.normalize(name),name]));
 for(const [name,other] of [
  ['Props',['Property','Prop']],['Makeup / Hair',['Make-up','MU/HAIR','HMU','Makeup/Hair']],
  ['Set Dressing',['Set Dress','Set Decoration']],['Special Effects',['SFPX','SFX','SPFX','Practical Effects']],
  ['Visual Effects',['VFX']],['Grip / Electric',['Grip','Electric','GRIP/ELEC','Lighting','G&E']],
  ['Locations',['Shoot Location','Location']],['Transportation',['Transpo']]
 ])for(const label of other)aliases.set(groups.normalize(label),name);

 function department(value){
  const label=String(value??'').trim().replace(/\s+/g,' ');
  const name=aliases.get(groups.normalize(label))||label;
  return {id:'department:'+normalize(name),name};
 }
 const isDepartment=element=>Number.isInteger(element.ucid)&&element.ucid>100&&typeof element.categoryName==='string'&&element.categoryName.trim();
 function context(project){
  const known=new Map();
  const labels=[...standard,...groups.columns.flat(),...project.people.map(person=>person.department),
   ...project.scenes.flatMap(scene=>(scene.breakdownElements||[]).filter(isDepartment).map(element=>element.categoryName))];
  for(const label of labels){
   const entry=department(label);
   if(entry.name&&!known.has(entry.id))known.set(entry.id,entry);
  }
  return known;
 }
 function append(map,id,text){
  if(!text.trim())return;
  const items=map.get(id)||[];
  if(!items.some(value=>normalize(value)===normalize(text)))items.push(text.trimEnd());
  map.set(id,items);
 }
 function splitNotes(text,known){
  const separated=new Map(),general=[];
  const lines=String(text||'').replace(/\r\n?/g,'\n').split('\n');
  for(let index=0;index<lines.length;index++){
   const line=lines[index],match=line.match(/^([^:\n]+):[ \t]*(.*)$/);
   const id=match&&department(match[1]).id;
   if(!id||!known.has(id)){general.push(line);continue;}
   const body=[match[2]];
   while(index+1<lines.length&&/^[ \t]+\S/.test(lines[index+1]))body.push(lines[++index].trimStart());
   append(separated,id,body.join('\n'));
  }
  return {separated,general:general.join('\n').trim()};
 }
 function inspectScene(scene,known){
  const sourced=new Map(),byCategory=new Map(),tagged=new Map();
  for(const element of (scene.breakdownElements||[]).filter(isDepartment)){
   if(typeof element.name!=='string'||!element.name.trim())continue;
   const category=byCategory.get(element.category)||{label:element.categoryName,names:[]};
   category.names.push(element.name);
   byCategory.set(element.category,category);
   append(tagged,department(element.categoryName).id,element.name);
  }
  // The planning importer appends a category summary to scene.notes.
  // Remove those exact trailing blocks before reading authored notes.
  let comments=String(scene.notes||'');
  const summaries=[...byCategory.values()].map(entry=>entry.label+': '+entry.names.join(', ')).sort((a,b)=>b.length-a.length);
  while(summaries.length){
   const at=summaries.findIndex(line=>comments===line||comments.endsWith('\n'+line));
   if(at<0)break;
   comments=comments.slice(0,-summaries.splice(at,1)[0].length).replace(/\n$/,'');
  }
  const {separated,general}=splitNotes(comments,known);
  for(const [id,tags] of tagged)append(sourced,id,tags.join(', '));
  for(const [id,entries] of separated)for(const line of entries){
   if(!tagged.get(id)?.some(tag=>normalize(tag)===normalize(line)))append(sourced,id,line);
  }
  return {general,sourced};
 }
 function resolve(project,day,known=context(project)){
  const available=new Map(records.active(project,'scenes').map(scene=>[scene.id,scene]));
  const ids=new Set(day.schedule.filter(strip=>strip.type==='scene').map(strip=>strip.sceneId));
  const fromBreakdown=new Map();
  for(const id of ids){
   const scene=available.get(id);
   if(!scene)continue;
   for(const [key,notes] of inspectScene(scene,known).sourced){
    const label='Scene '+(scene.number.trim()||scene.slug||'without a number');
    append(fromBreakdown,key,label+': '+notes.join('\n'));
   }
  }

  const savedDay=day.sheetOverrides?.departmentNotes,savedProduction=project.sheetDefaults?.departmentNotes;
  const legacy=[{label:'Saved daily instructions',text:savedDay},{label:'Saved production instructions',text:savedProduction}].filter(item=>item.text);
  const inherited=new Map();
  for(const text of [savedDay===''?'':savedProduction,savedDay]){
   for(const [key,notes] of splitNotes(text,known).separated)for(const note of notes)append(inherited,key,note);
  }
  const defaults=new Map(standard.map(name=>[department(name).id,department(name)]));
  for(const key of [...fromBreakdown.keys(),...inherited.keys()])defaults.set(key,known.get(key));
  const state=day.departmentInstructions,edits=new Map((state?.rows||[]).map(row=>[row.id,row]));
  // A manual name may become a breakdown department on a later schedule edit.
  // Keep its original row and draft overrides, and fold in the new source.
  const claimed=new Map();
  for(const edit of edits.values()){
   const target=department(edit.name).id;
   if(target!==edit.id&&defaults.has(target)&&!edits.has(target))claimed.set(target,edit.id);
  }
  const all=[];
  for(const id of new Set([...defaults.keys(),...edits.keys()])){
   if(claimed.has(id))continue;
   const edit=edits.get(id),target=department(edit?.name).id;
   const keys=claimed.get(target)===id?[id,target]:[id];
   const messages=new Map();
   for(const key of keys)for(const note of [...(fromBreakdown.get(key)||[]),...(inherited.get(key)||[])])append(messages,id,note);
   const fromSource=keys.some(key=>fromBreakdown.has(key));
   // A saved custom breakdown override can outlast the scene that supplied it.
   const name=edit?.name??known.get(id)?.name??id.replace(/^department:/,'');
   all.push({id,name,note:edit?.note??(messages.get(id)||[]).join('\n'),fromSource,removed:edit?.removed===true,
    edited:!!edit,local:id.startsWith('local:')});
  }
  return {
   all,legacy,onlyBreakdown:state?.onlyBreakdown===true,
   rows:all.filter(row=>!row.removed&&(!state?.onlyBreakdown||row.fromSource))
  };
 }
 function validate(state){
  if(state===undefined)return;
  if(!state||Object.keys(state).some(key=>!['rows','onlyBreakdown'].includes(key))||
     typeof state.onlyBreakdown!=='boolean'||!Array.isArray(state.rows)||state.rows.length>3000)throw Error('Invalid department instructions.');
  const ids=new Set();
  for(const row of state.rows){
   if(!row||Object.keys(row).some(key=>!['id','name','note','removed'].includes(key))||
      typeof row.id!=='string'||!(/^(?:department:.+|local:[a-zA-Z0-9-]+)$/u.test(row.id))||row.id.length>1024||ids.has(row.id)||
      row.name!==undefined&&(typeof row.name!=='string'||row.name.length>1000)||
      row.note!==undefined&&typeof row.note!=='string'||row.removed!==undefined&&row.removed!==true)throw Error('Invalid department instruction row.');
   ids.add(row.id);
  }
 }
 return {department,context,inspectScene,resolve,validate,isDepartment};
});
