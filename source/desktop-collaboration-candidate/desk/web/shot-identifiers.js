// Store numeric entries as suffixes so existing scene + suffix projects stay portable.
export function normalizeShotNumber(value,scene){
  const number=String(value??'').trim().replace(/\.{2,}/g,'.');
  const prefix=String(scene??'').trim()+'.';
  if(number.toUpperCase().startsWith(prefix.toUpperCase()))return '.'+number.slice(prefix.length);
  if(number.startsWith('.')||number.includes('.'))return number;
  return /^\d/.test(number)?'.'+number:number;
}
export function shotIdentifier(scene,number){
  const value=normalizeShotNumber(number,scene);
  return value.includes('.')&&!value.startsWith('.')?value:String(scene||'?')+value;
}
export function shotNumberKey(value,scene){return normalizeShotNumber(value,scene).toUpperCase();}

// Only conventional full numbers identify a scene. Custom labels, suffixes and
// dotted identifiers such as VFX.01 or 2.WIDE keep their stored scene.
const fullNumber=value=>String(value??'').trim().match(/^([a-z]*[0-9]+[a-z]*)\.([0-9]+[a-z]*)$/i);
const sceneKey=value=>String(value??'').trim().toUpperCase();
const matchesScene=(scene,key)=>scene.type==='scene'&&sceneKey(scene.scene)===key;

export function shotNumberProblem(project,sceneId,value){
  const full=fullNumber(value);
  if(!full)return '';
  const key=sceneKey(full[1]);
  const matching=project.breakdowns.filter(scene=>matchesScene(scene,key));
  if(matching.length&&!matching.some(scene=>scene.id===sceneId)){
    return `Shot ${value} starts with scene ${full[1]}. Choose that scene or enter only the shot suffix.`;
  }
  return '';
}

export function repairShotAssociations(project){
  const shots=project._shots||[], scenes=new Map(), occupied=new Set(), candidates=new Map();
  const keyFor=(scene,number)=>JSON.stringify([scene.id,shotNumberKey(number,scene.scene)]);
  for(const scene of project.breakdowns){
    if(scene.type!=='scene')continue;
    const key=sceneKey(scene.scene);
    scenes.set(key,scenes.has(key)?null:scene);
  }
  const byId=new Map(project.breakdowns.map(scene=>[scene.id,scene]));
  for(const shot of shots){
    const source=byId.get(shot.sceneId);
    if(source)occupied.add(keyFor(source,shot.number));
  }
  for(const shot of shots){
    const full=fullNumber(shot.number);
    const destination=full&&scenes.get(sceneKey(full[1]));
    if(!destination||shot.sceneId===destination.id)continue;
    const number='.'+full[2],key=keyFor(destination,number);
    if(occupied.has(key))continue;
    // Two old records claiming the same destination number need a manual choice.
    candidates.set(key,candidates.has(key)?null:{shot,destination,number});
  }
  const numbering=project._linedScript?.numbering, cursors=new Map();
  let moved=0;
  for(const move of candidates.values()){
    if(!move)continue;
    const {shot,destination,number}=move;
    if(numbering&&sceneKey(numbering[shot.sceneId])===sceneKey(shot.number)){
      delete numbering[shot.sceneId];
      cursors.set(destination.id,cursors.has(destination.id)?null:number);
    }
    shot.sceneId=destination.id;
    shot.number=number;
    moved++;
  }
  for(const [sceneId,number] of cursors){
    if(number&&!Object.hasOwn(numbering,sceneId))numbering[sceneId]=number;
  }
  return moved;
}

// A manual renumber establishes a persisted baseline for this scene. Continue
// its full numeric prefix and skip occupied values without filling earlier gaps.
export function nextLinedShotNumber(project,sceneId){
  const scene=project.breakdowns.find(b=>b.id===sceneId)?.scene;
  const key=value=>shotNumberKey(value,scene);
  const used=new Set((project._shots||[]).filter(s=>s.sceneId===sceneId).map(s=>key(s.number)));
  const baseline=project._linedScript?.numbering?.[sceneId];
  const match=typeof baseline==='string'&&baseline.includes('.')&&!shotNumberProblem(project,sceneId,baseline)&&
    normalizeShotNumber(baseline,scene).match(/^(.*\.)(\d+)$/);
  let prefix=match?match[1]:'.',n=match?BigInt(match[2])+1n:1n;
  while(used.has(key(prefix+n)))n++;
  return prefix+n;
}
export function rememberLinedShotNumber(project,shot){
  project._linedScript||={activePdf:null,documents:[]};
  project._linedScript.numbering||={};
  project._linedScript.numbering[shot.sceneId]=shot.number;
}
