'use strict';

const {randomUUID} = require('node:crypto');
const {createRevision} = require('./collab-project-sync.cjs');
const {createHostProjectSync} = require('./collab-project-sync-peer.cjs');

// This digest compares host projections locally. The persisted digest is
// calculated with the signed, installation-specific scope instead.
const localScope = {host:'0'.repeat(64),project:'0'.repeat(64)};

function prepareSharedView({cache, history, project, binding, view, files, contents}) {
  const persistent = createRevision(localScope,view,files);
  const peer = createHostProjectSync({cache,history,project,binding,
    select:async()=>({projection:persistent,files,contents})});
  return {id:randomUUID(),digest:persistent.revision,peer};
}

function sharedActivity(view) {
  const locks = view.targets.filter(row => row.lockedBy).map(row => ({id:row.id,lockedBy:row.lockedBy,
    lockedBySlot:row.lockedBySlot,lockedBySelf:row.lockedBySelf}));
  const {participants,participantSlot,suggestions} = view;
  return {locks,participants,participantSlot,suggestions};
}

function sharedViewDigest(view, files) {
  return createRevision(localScope,view,files).revision;
}

function showSharedCopy(copy, activity) {
  const online = !!activity;
  const {projectTitle,targets,dailyNotes,script,files} = copy.snapshot;
  const locks = new Map(activity?.locks?.map(lock => [lock.id,lock]));
  return {mode:'guest',online,projectTitle,dailyNotes,script:online?script:undefined,canSuggest:online,
    targets:targets.map(row => {
      const lock = locks.get(row.id);
      return {...row,lockedBy:lock?.lockedBy,lockedBySlot:lock?.lockedBySlot,lockedBySelf:lock?.lockedBySelf===true};
    }),
    participants:activity?.participants ?? [],participantSlot:activity?.participantSlot,
    suggestions:activity?.suggestions ?? [],sharedFiles:files.map(file => ({id:file.id,name:file.name,bytes:file.bytes,
      available:copy.availableFileIds.includes(file.id)})),lastSyncedAt:copy.syncedAt};
}

module.exports = {prepareSharedView, sharedActivity, sharedViewDigest, showSharedCopy};
