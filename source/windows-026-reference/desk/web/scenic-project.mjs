// Scenic's portable v1 shape uses name; title fields carry the same saved production title.
export function scenicProject({title, scenes, shots, makeId}) {
  if (scenes.length > 100) throw Error('Scenic can open up to 100 scenes in one production.');
  const maps = new Map(scenes.map(scene => [scene.id, {
    id: makeId(), title: scene.title, subtitle: scene.subtitle, notes: scene.notes,
    ambient: 30, objects: [], shotList: []
  }]));
  for (const {sceneId, ...shot} of shots) {
    const map = maps.get(sceneId);
    if (!map) continue;
    if (!shot.scene.trim() || !shot.number.trim()) throw Error('Give each exported shot a scene and shot number.');
    if (map.shotList.length >= 2000) throw Error('Scenic can open up to 2,000 shots per scene.');
    if (Object.values(shot).some(value => value.length > 20000)) throw Error('A shot field exceeds Scenic’s 20,000-character limit.');
    map.shotList.push({...shot, id:makeId(), checked:false});
  }
  const exported = [...maps.values()];
  if (!exported.length) exported.push({id:makeId(), title:'Scene 1', ambient:30, objects:[]});
  return {
    portable:{format:'org.squidproductions.scenic.project', version:1},
    version:1, projectId:makeId(), name:title, productionName:title, project:{title},
    active:exported[0].id, scenes:exported
  };
}
