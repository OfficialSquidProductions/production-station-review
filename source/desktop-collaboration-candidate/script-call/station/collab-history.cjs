'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {hash} = require('../core/domain.cjs');

function decidedOperations(history = []) {
  return new Set(history.flatMap(record =>
    [record.applyResult?.operationId,record.revertResult?.operationId].filter(Boolean)));
}

function recover(snapshot,receipts) {
  const history=new Map((snapshot?.history||[]).map(record=>[record.id,record]));
  const review=new Map((snapshot?.review||[]).map(row=>[row.id,row]));
  const restores=new Map(snapshot?.restores||[]);
  const known=decidedOperations(snapshot?.history);
  for(const {operationId,record,restore,label} of receipts) {
    if(restore!==undefined) restores.set(operationId,restore);
    if(known.has(operationId)) continue;
    const {id,status,target,author,beforeValue,value,note}=record;
    history.set(id,record);
    const targetId=[target.workspace,target.itemId,target.field].join(':');
    review.set(id,{id,status,targetId,label:review.get(id)?.label||label||'Previous suggestion',
      author:author.name,before:beforeValue,after:value,note,
      ...(target.workspace==='lined'?{page:Number(target.field),pdf:target.itemId}:{})});
    for(const operation of decidedOperations([record])) known.add(operation);
  }
  return {history:[...history.values()],review:[...review.values()],restores:[...restores]};
}

function createCollabHistory({db,legacyDirectory,planningReceipts}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS collaboration_history (
      project_id TEXT PRIMARY KEY, snapshot TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS collaboration_daily_receipts (
      operation_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, receipt TEXT NOT NULL
    );
  `);
  const getHistory=db.prepare('SELECT snapshot FROM collaboration_history WHERE project_id = ?');
  const putHistory=db.prepare(`INSERT INTO collaboration_history VALUES(?,?)
    ON CONFLICT(project_id) DO UPDATE SET snapshot = excluded.snapshot`);
  const getDaily=db.prepare('SELECT receipt FROM collaboration_daily_receipts WHERE project_id = ? ORDER BY rowid');
  const putDaily=db.prepare('INSERT INTO collaboration_daily_receipts VALUES(?,?,?)');
  const removeDaily=db.prepare('DELETE FROM collaboration_daily_receipts WHERE project_id = ? AND operation_id = ?');

  function persisted(projectId) {
    const row=getHistory.get(projectId);
    if(row) return JSON.parse(row.snapshot);
    try {
      const legacy=JSON.parse(fs.readFileSync(path.join(legacyDirectory,hash(projectId)+'.json'),'utf8'));
      if(!legacy||!Array.isArray(legacy.history)||
        ['review','restores'].some(key=>Object.hasOwn(legacy,key)&&!Array.isArray(legacy[key])))
        throw Error('Invalid legacy collaboration history.');
      return legacy;
    } catch(error) {
      if(error.code==='ENOENT') return null;
      throw Error('Collaboration history could not be read. The existing history has been preserved.',{cause:error});
    }
  }
  function receipts(projectId) {
    return [...planningReceipts(projectId),...getDaily.all(projectId).map(row=>JSON.parse(row.receipt))];
  }
  function transaction(apply) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result=apply();
      db.exec('COMMIT');
      return result;
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    read(projectId) {
      if(typeof projectId!=='string') return null;
      return recover(persisted(projectId),receipts(projectId));
    },
    foldedPlanning(projectId) {
      // The workspace prunes only receipts already present in a durable snapshot.
      const known=decidedOperations(persisted(projectId)?.history);
      return planningReceipts(projectId).filter(item=>known.has(item.operationId)).map(item=>item.operationId);
    },
    save(projectId,snapshot) {
      transaction(()=>{
        const merged=recover(snapshot,receipts(projectId));
        putHistory.run(projectId,JSON.stringify(merged));
        for(const operationId of decidedOperations(merged.history)) removeDaily.run(projectId,operationId);
      });
    },
    saveDaily(receipt,writeDraft) {
      return transaction(()=>{
        putDaily.run(receipt.operationId,receipt.projectId,JSON.stringify(receipt));
        return writeDraft();
      });
    }
  };
}

module.exports={createCollabHistory};
