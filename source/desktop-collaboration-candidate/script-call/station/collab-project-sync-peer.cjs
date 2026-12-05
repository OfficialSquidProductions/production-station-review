'use strict';

const {createRevision} = require('./collab-project-sync.cjs');
const {makeChallenge, verifyScope} = require('./collab-project-sync-scope.cjs');
const {catchUpProject, createAttachmentTransfer} = require('./collab-project-sync-transfer.cjs');

// One instance belongs to one approved peer. The session supplies a binding
// only while that peer remains approved and its encrypted stream is ready.
function createHostProjectSync({cache, history, binding, project, select, now = Date.now}) {
  let connection, scope, transfer, selecting = false;
  const lifetime = new AbortController();

  function available() {
    lifetime.signal.throwIfAborted();
    const current = binding();
    if (!current || (connection && current !== connection)) throw new Error('The approved project connection ended.');
    return current;
  }

  return {
    async request(action, data) {
      const current = available();
      if (action === 'scope') {
        if (connection) throw new Error('The shared project identity was already verified on this connection.');
        connection = current;
        try {
          const request = {channel:current,challenge:data.challenge};
          const proof = await cache.prove({...project,...request,signal:lifetime.signal});
          available();
          scope = verifyScope(proof,request,now());
          return proof;
        } catch (error) {
          connection = undefined;
          throw error;
        }
      }
      if (!scope) throw new Error('Verify the approved shared project first.');
      if (action === 'revision') {
        if (selecting || transfer) throw new Error('This shared revision was already requested.');
        selecting = true;
        try {
          const {projection,files,contents} = await select(lifetime.signal);
          available();
          const revision = createRevision(scope,projection,files);
          transfer = createAttachmentTransfer(revision,contents);
          return history.update(revision,data.base);
        } finally {selecting = false;}
      }
      if (action === 'chunk' && transfer) return transfer(data);
      throw new Error('This shared project sync action is unavailable.');
    },
    close() {
      lifetime.abort(new Error('The approved project connection ended.'));
      transfer = undefined;
    },
  };
}

async function syncApprovedProject({cache, binding, request, signal, now = Date.now}) {
  signal?.throwIfAborted();
  const channel = binding();
  if (!channel) throw new Error('Verify the approved shared project first.');
  async function exchange(action, data) {
    signal?.throwIfAborted();
    if (binding() !== channel) throw new Error('The approved project connection ended.');
    const result = await request(action,data);
    signal?.throwIfAborted();
    if (binding() !== channel) throw new Error('The approved project connection ended.');
    return result;
  }
  const challenge = makeChallenge(now());
  const proof = await exchange('scope',{challenge});
  const scope = verifyScope(proof,{channel,challenge},now());
  return catchUpProject({scope,cache,signal,readUpdate:data => exchange('revision',data),
    readChunk:data => exchange('chunk',data)});
}

module.exports = {createHostProjectSync, syncApprovedProject};
