'use strict';

const {constants, promises:fs} = require('node:fs');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {applyUpdate, missingFiles, MAX_AUTOMATIC_ATTACHMENT_BYTES, MAX_ATTACHMENTS} = require('./collab-project-sync.cjs');
const {newHostIdentity, proveScope} = require('./collab-project-sync-scope.cjs');

const PREFIX = Buffer.from('Production Station shared project cache 1\n');
const MAX_CIPHER_BYTES = MAX_ATTACHMENTS * Math.ceil(MAX_AUTOMATIC_ATTACHMENT_BYTES / 3) * 4 + 1024 * 1024;
const HEX = /^[a-f0-9]{64}$/;
const CACHE_FILE = /^[a-f0-9]{64}\.vault$/;

function cacheScope(scope) {
  if (!scope || typeof scope.host !== 'string' || typeof scope.project !== 'string' ||
      !HEX.test(scope.host) || !HEX.test(scope.project)) {
    throw new Error('The shared project identity is invalid.');
  }
  return {host:scope.host, project:scope.project};
}

function nameFor(scope) {
  const key = createHash('sha256').update(JSON.stringify([scope.host,scope.project])).digest('hex');
  return key+'.vault';
}

function verifyFile(file, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== file.bytes || bytes.length > MAX_AUTOMATIC_ATTACHMENT_BYTES ||
      createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
    throw new Error('A shared attachment did not match the host revision.');
  }
  return bytes;
}

function cachedAttachments(items, snapshot) {
  if (!Array.isArray(items) || items.length > MAX_ATTACHMENTS) throw new Error('The protected attachment cache is invalid.');
  const byHash = new Map();
  for (const {sha256, data} of items) {
    const file = snapshot.files.find(item => item.sha256 === sha256);
    if (!file || typeof data !== 'string' || data.length > Math.ceil(MAX_AUTOMATIC_ATTACHMENT_BYTES / 3) * 4 || byHash.has(sha256)) {
      throw new Error('The protected attachment cache is invalid.');
    }
    const bytes = Buffer.from(data,'base64');
    if (bytes.toString('base64') !== data) throw new Error('The protected attachment cache is invalid.');
    byHash.set(sha256,verifyFile(file,bytes));
  }
  return byHash;
}

function combineAttachments(snapshot, previous, incoming) {
  if (!Array.isArray(incoming) || incoming.length > MAX_ATTACHMENTS) throw new Error('The attachment transfer is invalid.');
  const saved = new Map();
  for (const file of snapshot.files) {
    const bytes = previous?.attachments.get(file.sha256);
    if (bytes) saved.set(file.sha256,verifyFile(file,bytes));
  }
  const verified = snapshot.files.filter(file => saved.has(file.sha256));
  const requested = missingFiles(snapshot.files,verified);
  const candidates = new Map(requested.filter(file => file.automatic).map(file => [file.id,file]));
  for (const {id, data} of incoming) {
    const file = candidates.get(id);
    if (!file || saved.has(file.sha256)) throw new Error('An attachment was not requested for this shared revision.');
    saved.set(file.sha256,verifyFile(file,data));
  }
  for (const file of candidates.values()) {
    if (!saved.has(file.sha256)) throw new Error('The shared attachment transfer is incomplete.');
  }
  return saved;
}

function publicCopy(copy) {
  if (!copy) return;
  const {snapshot,syncedAt,attachments} = copy;
  return {snapshot,syncedAt,canSuggest:false,availableFileIds:snapshot.files
    .filter(file => attachments.has(file.sha256)).map(file => file.id)};
}

function createProjectSyncCache({profile, safeStorage, platform = process.platform, now = Date.now}) {
  if (!path.isAbsolute(profile)) throw new Error('Shared copies require an application profile.');
  let queue = Promise.resolve();

  function run(work) {
    const next = queue.then(work);
    queue = next.catch(() => {});
    return next;
  }

  async function cacheDirectory(create = false) {
    const base = await fs.realpath(profile);
    const directory = path.join(base, 'station-shared-project-cache');
    if (create) {
      await fs.mkdir(directory,{mode:0o700}).catch(error => {
        if (error.code !== 'EEXIST') throw error;
      });
    }
    let st;
    try {st = await fs.lstat(directory);}
    catch (error) {
      if (error.code === 'ENOENT' && !create) return;
      throw error;
    }
    // Browser or renderer paths never participate in cache filenames.
    if (!st.isDirectory() || await fs.realpath(directory) !== directory ||
        (platform === 'darwin' && (st.uid !== process.getuid() || (st.mode & 0o077) !== 0))) {
      throw new Error('The protected shared copy directory is unavailable.');
    }
    return directory;
  }

  async function location(scope, create = false) {
    const directory = await cacheDirectory(create);
    if (directory) return path.join(directory,nameFor(scope));
  }

  async function ensureStorage() {
    let available = false;
    if (platform === 'darwin' || platform === 'win32') {
      try {available = await safeStorage.isAsyncEncryptionAvailable();}
      catch {}
    }
    if (available !== true) throw new Error('Protected shared project storage is unavailable.');
  }

  async function readProtected(file, limit = MAX_CIPHER_BYTES) {
    let opened;
    try {
      const metadata = await fs.lstat(file);
      if (!metadata.isFile() || metadata.nlink !== 1 || metadata.size > limit ||
          (platform === 'darwin' && (metadata.uid !== process.getuid() || (metadata.mode & 0o077) !== 0))) {
        throw new Error('The protected shared copy could not be read.');
      }
      opened = await fs.open(file,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const st = await opened.stat();
      if (!st.isFile() || st.size !== metadata.size || st.ino !== metadata.ino) {
        throw new Error('The protected shared copy changed while it was opened.');
      }
      const data = Buffer.alloc(st.size);
      let offset = 0;
      while (offset < data.length) {
        const {bytesRead} = await opened.read(data,offset,data.length-offset,offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== data.length) throw new Error('The protected shared copy could not be read.');
      if (!data.subarray(0,PREFIX.length).equals(PREFIX) || data.length <= PREFIX.length) {
        throw new Error('The protected shared copy could not be read.');
      }
      await ensureStorage();
      const {result} = await safeStorage.decryptStringAsync(data.subarray(PREFIX.length));
      return JSON.parse(result);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    } finally {
      if (opened) await opened.close();
    }
  }

  function savedRevision(plaintext,scope) {
    if (plaintext.version !== 1 || !Number.isSafeInteger(plaintext.syncedAt)) {
      throw new Error('The protected shared copy could not be read.');
    }
    return applyUpdate({protocol:1,kind:'snapshot',project:plaintext.snapshot},undefined,scope);
  }

  async function readLocal(scope) {
    const file = await location(scope);
    if (!file) return;
    const plaintext = await readProtected(file);
    if (!plaintext) return;
    const snapshot = savedRevision(plaintext,scope);
    return {snapshot,syncedAt:plaintext.syncedAt,attachments:cachedAttachments(plaintext.attachments ?? [],snapshot)};
  }

  async function writeProtected(file, value, limit, signal) {
    await ensureStorage();
    const plain = JSON.stringify(value);
    const cipher = await safeStorage.encryptStringAsync(plain);
    if (!Buffer.isBuffer(cipher) || cipher.length < 16 || cipher.length + PREFIX.length > limit ||
        cipher.includes(Buffer.from(plain))) {
      throw new Error('The shared copy could not be stored securely.');
    }
    const pending = file+'.'+randomUUID()+'.tmp';
    let opened;
    try {
      opened = await fs.open(pending,'wx',0o600);
      await opened.writeFile(Buffer.concat([PREFIX,cipher]));
      await opened.sync();
      await opened.close();
      opened = undefined;
      signal?.throwIfAborted();
      await fs.rename(pending,file);
    } finally {
      if (opened) await opened.close().catch(() => {});
      await fs.unlink(pending).catch(() => {});
    }
  }

  async function persist(scope, snapshot, attachments, signal) {
    const syncedAt = now();
    const stored = [...attachments].map(([sha256,bytes]) => ({sha256,data:bytes.toString('base64')}));
    const file = await location(scope,true);
    await writeProtected(file,{version:1,syncedAt,snapshot,attachments:stored},MAX_CIPHER_BYTES,signal);
    return publicCopy({snapshot,syncedAt,attachments});
  }

  return {
    read:scope => run(async () => publicCopy(await readLocal(cacheScope(scope)))),
    list:() => run(async () => {
      const directory = await cacheDirectory();
      if (!directory) return [];
      await ensureStorage();
      const entries = [];
      for (const name of await fs.readdir(directory)) {
        if (!CACHE_FILE.test(name)) continue;
        try {
          const saved = await readProtected(path.join(directory,name));
          if (!saved) continue;
          const scope = cacheScope(saved.snapshot?.scope);
          if (name !== nameFor(scope)) continue;
          const snapshot = savedRevision(saved,scope);
          entries.push({scope,title:snapshot.projectTitle,revision:snapshot.revision,syncedAt:saved.syncedAt});
        } catch {
          // A damaged individual copy cannot prevent opening the other copies.
        }
      }
      return entries.sort((a,b) => b.syncedAt-a.syncedAt);
    }),
    prove:({signal,...request}) => run(async () => {
      signal?.throwIfAborted();
      await ensureStorage();
      const file = path.join(await cacheDirectory(true),'host-identity.vault');
      let stored = await readProtected(file,4096);
      if (!stored) {
        stored = {type:'host-identity',identity:newHostIdentity()};
        const offer = proveScope(stored.identity,request,now());
        await writeProtected(file,stored,4096,signal);
        return offer;
      }
      signal?.throwIfAborted();
      if (stored.type !== 'host-identity') throw new Error('The protected shared project identity is invalid.');
      return proveScope(stored.identity,request,now());
    }),
    readAttachment:({scope,id}) => run(async () => {
      const copy = await readLocal(cacheScope(scope));
      const file = copy?.snapshot.files.find(item => item.id === id);
      if (file) return copy.attachments.get(file.sha256);
    }),
    commit:({scope,update,expectedRevision,attachments = [],signal}) => run(async () => {
      signal?.throwIfAborted();
      const identity = cacheScope(scope);
      const previous = await readLocal(identity);
      if ((previous?.snapshot.revision ?? null) !== expectedRevision) {
        throw new Error('The local copy changed. Request the shared revision again.');
      }
      const snapshot = applyUpdate(update,previous?.snapshot,identity);
      if (update.kind === 'current' && !attachments.length &&
          !missingFiles(snapshot.files,snapshot.files.filter(file => previous.attachments.has(file.sha256)))
            .some(file => file.automatic)) {
        return publicCopy(previous);
      }
      await ensureStorage();
      return persist(identity,snapshot,combineAttachments(snapshot,previous,attachments),signal);
    }),
    forget:scope => run(async () => {
      const file = await location(cacheScope(scope));
      if (file) await fs.unlink(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    }),
  };
}

module.exports = {createProjectSyncCache};
