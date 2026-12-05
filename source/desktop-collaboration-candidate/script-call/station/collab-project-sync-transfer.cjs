'use strict';

const {createHash} = require('node:crypto');
const {applyUpdate, missingFiles, updateFor, MAX_AUTOMATIC_ATTACHMENT_BYTES,
  MAX_AUTOMATIC_TOTAL_BYTES} = require('./collab-project-sync.cjs');

const CHUNK_BYTES = 12 * 1024;
const RETAINED_REVISIONS = 8;
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');

function createRevisionHistory() {
  const revisions = new Map();

  return {
    update(current, base) {
      const retained = revisions.get(base);
      revisions.delete(current.revision);
      revisions.set(current.revision,current);
      if (revisions.size > RETAINED_REVISIONS) revisions.delete(revisions.keys().next().value);
      return updateFor(current,base,retained);
    },
  };
}

// The caller creates this only for the connection it has already approved.
// The revision and bytes must come from the same explicit host selection.
function createAttachmentTransfer(revision, contents) {
  const approved = new Map(revision.files.filter(file => file.bytes <= MAX_AUTOMATIC_ATTACHMENT_BYTES)
    .map(file => [file.id,file]));
  const pinned = new Map();
  let reserve = MAX_AUTOMATIC_TOTAL_BYTES;
  let remaining = MAX_AUTOMATIC_TOTAL_BYTES;

  return function chunk({revision: requested, id, index}) {
    const file = approved.get(id);
    if (requested !== revision.revision || !file || !Number.isSafeInteger(index) ||
        index < 0 || index >= Math.ceil(file.bytes / CHUNK_BYTES)) {
      throw new Error('This attachment is unavailable for the requested shared revision.');
    }
    const offset = index*CHUNK_BYTES;
    const size = Math.min(CHUNK_BYTES,file.bytes-offset);
    if (size > remaining) throw new Error('The shared file transfer reached its connection budget.');
    if (!pinned.has(id)) {
      if (file.bytes > reserve) throw new Error('The shared file transfer reached its connection budget.');
      const bytes = contents.get(id);
      if (!Buffer.isBuffer(bytes) || bytes.length !== file.bytes || checksum(bytes) !== file.sha256) {
        throw new Error('The selected attachment changed. Refresh the shared files first.');
      }
      pinned.set(id,Buffer.from(bytes));
      reserve -= file.bytes;
    }
    remaining -= size;
    return {revision:requested,id,index,data:pinned.get(id).subarray(offset,offset+size).toString('base64')};
  };
}

// readUpdate and readChunk use only the approved encrypted session. The scope
// is verified by the caller before this code reads any saved revision.
async function catchUpProject({scope, cache, readUpdate, readChunk, signal}) {
  signal?.throwIfAborted();
  const saved = await cache.read(scope);
  signal?.throwIfAborted();
  const expectedRevision = saved?.snapshot.revision ?? null;
  const update = await readUpdate({base:expectedRevision});
  signal?.throwIfAborted();
  const revision = applyUpdate(update,saved?.snapshot,scope);
  const verified = saved?.snapshot.files.filter(file => saved.availableFileIds.includes(file.id));
  const attachments = [];
  for (const file of missingFiles(revision.files,verified).filter(item => item.automatic)) {
    const bytes = Buffer.alloc(file.bytes);
    for (let offset = 0, index = 0; offset < bytes.length; offset += CHUNK_BYTES, index++) {
      const result = await readChunk({revision:revision.revision,id:file.id,index});
      signal?.throwIfAborted();
      const size = Math.min(CHUNK_BYTES,bytes.length-offset);
      if (result?.revision !== revision.revision || result.id !== file.id || result.index !== index ||
          typeof result.data !== 'string' || result.data.length !== Math.ceil(size/3)*4) {
        throw new Error('The shared attachment transfer was interrupted.');
      }
      const received = Buffer.from(result.data,'base64');
      if (received.length !== size || received.toString('base64') !== result.data) {
        throw new Error('The shared attachment transfer did not verify.');
      }
      received.copy(bytes,offset);
    }
    if (checksum(bytes) !== file.sha256) throw new Error('The attachment did not match the shared revision.');
    attachments.push({id:file.id,data:bytes});
  }
  signal?.throwIfAborted();
  return cache.commit({scope,update,expectedRevision,attachments,signal});
}

module.exports = {catchUpProject, createRevisionHistory, createAttachmentTransfer};
