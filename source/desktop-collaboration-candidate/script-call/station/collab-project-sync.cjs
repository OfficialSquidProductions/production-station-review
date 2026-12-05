'use strict';

const {createHash} = require('node:crypto');
const {MAX_PLAINTEXT_BYTES} = require('./collab-relay/crypto.cjs');

const PROTOCOL = 1;
const MAX_ATTACHMENTS = 32;
const MAX_AUTOMATIC_ATTACHMENT_BYTES = 1024 * 1024;
const MAX_AUTOMATIC_TOTAL_BYTES = 2 * MAX_AUTOMATIC_ATTACHMENT_BYTES;
const MAX_REVISION_BYTES = MAX_PLAINTEXT_BYTES - 16 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const FILE_ID = /^[a-f0-9]{32}$/;

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().filter(key => value[key] !== undefined)
      .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  const text = JSON.stringify(value);
  requireValue(typeof text === 'string', 'The shared revision contains an unsupported value.');
  return text;
}

function digest(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function validateScope(scope) {
  requireValue(typeof scope?.host === 'string' && typeof scope.project === 'string' &&
    HASH.test(scope.host) && HASH.test(scope.project), 'Shared project identity is invalid.');
  return {host:scope.host, project:scope.project};
}

function attachmentManifest(files) {
  requireValue(Array.isArray(files) && files.length <= MAX_ATTACHMENTS, 'Too many files were selected for this project.');
  const seen = new Set();
  return files.map(file => {
    requireValue(typeof file?.id === 'string' && FILE_ID.test(file.id) && !seen.has(file.id),
      'A shared file ID is invalid or duplicated.');
    requireValue(typeof file.name === 'string' && file.name.length > 0 && file.name.length <= 160 &&
      !/[\/\\\u0000-\u001f\u007f]/.test(file.name) && file.name !== '.' && file.name !== '..',
    'A shared file name is invalid.');
    requireValue(Number.isSafeInteger(file.bytes) && file.bytes >= 0 && typeof file.sha256 === 'string' && HASH.test(file.sha256),
      'A shared file manifest is invalid.');
    seen.add(file.id);
    return {id:file.id, name:file.name, bytes:file.bytes, sha256:file.sha256};
  });
}

function rowMap(rows) {
  requireValue(Array.isArray(rows), 'The approved workspace projection has no rows.');
  const map = new Map();
  for (const row of rows) {
    requireValue(typeof row?.id === 'string' && row.id.length > 0 && row.id.length <= 320 && !map.has(row.id),
      'A shared workspace row has an invalid or duplicate ID.');
    map.set(row.id, row);
  }
  return map;
}

// Accept only the already-authorized guest projection composed by the host.
// Per-connection presence, locks and suggestions have their own live stream.
function createRevision(scope, projection, files = []) {
  requireValue(typeof projection?.projectTitle === 'string' && Array.isArray(projection.targets),
    'The approved workspace projection is invalid.');
  const rows = projection.targets.map(({id, label, kind, value, version, blocked, options, page, pageLabel, pageText}) =>
    ({id, label, kind, value, version, blocked, options, page, pageLabel, pageText}));
  rowMap(rows);
  const notes = (projection.dailyNotes ?? []).map(({dayId, name, note}) => ({dayId, name, note}));
  const info = projection.script;
  const script = info ? {digest:info.digest, sha256:info.sha256, size:info.size, chunkSize:info.chunkSize} : undefined;
  const body = {scope:validateScope(scope), projectTitle:projection.projectTitle, targets:rows,
    dailyNotes:notes, script, files:attachmentManifest(files)};
  const encoded = canonical(body);
  requireValue(Buffer.byteLength(encoded) <= MAX_REVISION_BYTES, 'The shared project revision exceeds the connection budget.');
  return {...JSON.parse(encoded), revision:createHash('sha256').update(encoded).digest('hex')};
}

function sameScope(first, second) {
  return first?.host === second?.host && first?.project === second?.project;
}

function updateFor(current, requestedRevision, knownRevision) {
  const snapshot = {protocol:PROTOCOL, kind:'snapshot', project:current};
  if (requestedRevision === current.revision) return {protocol:PROTOCOL, kind:'current',
    scope:current.scope, revision:current.revision};
  if (!knownRevision || knownRevision.revision !== requestedRevision || !sameScope(knownRevision.scope, current.scope)) {
    return snapshot;
  }
  const before = rowMap(knownRevision.targets);
  const after = rowMap(current.targets);
  const changed = [...after.values()].filter(row => !before.has(row.id) || digest(row) !== digest(before.get(row.id)));
  const removed = [...before.keys()].filter(id => !after.has(id));
  const oldOrder = [...before.keys()];
  const newOrder = [...after.keys()];
  const delta = {protocol:PROTOCOL, kind:'delta', scope:current.scope, base:knownRevision.revision,
    revision:current.revision, changed, removed};
  if (digest(oldOrder) !== digest(newOrder)) delta.order = newOrder;
  for (const field of ['projectTitle', 'dailyNotes', 'script', 'files']) {
    // A removed optional script descriptor is represented as null in the patch.
    if (digest(current[field] ?? null) !== digest(knownRevision[field] ?? null)) delta[field] = current[field] ?? null;
  }
  return delta;
}

function verifyRevision(project, expected, expectedScope) {
  requireValue(sameScope(project.scope, expectedScope), 'The revision belongs to another shared project.');
  requireValue(HASH.test(expected) && project.revision === expected, 'The shared project revision did not verify.');
  return project;
}

function applyUpdate(update, cached, expectedScope) {
  requireValue(update?.protocol === PROTOCOL, 'Shared project sync versions do not match.');
  const scope = validateScope(expectedScope);
  if (update.kind === 'snapshot') {
    const {project} = update;
    return verifyRevision(createRevision(project.scope, project, project.files), project.revision, scope);
  }
  requireValue(cached && sameScope(update.scope, scope) && sameScope(cached.scope, scope),
    'The sync update does not match the cached project.');
  if (update.kind === 'current') {
    requireValue(cached.revision === update.revision, 'A full shared project revision is required.');
    return cached;
  }
  requireValue(update.kind === 'delta' && cached.revision === update.base,
    'A full shared project revision is required.');
  const rows = rowMap(cached.targets);
  requireValue(Array.isArray(update.removed) && new Set(update.removed).size === update.removed.length,
    'The shared revision has an invalid removal list.');
  for (const id of update.removed) {
    requireValue(rows.delete(id), 'The shared revision removes an unknown row.');
  }
  for (const [id, row] of rowMap(update.changed)) rows.set(id, row);
  const order = update.order ?? [...rows.keys()];
  requireValue(Array.isArray(order) && order.length === rows.size && new Set(order).size === rows.size &&
    order.every(id => rows.has(id)), 'The shared revision order is invalid.');
  const updated = {...cached, targets:order.map(id => rows.get(id))};
  for (const field of ['projectTitle', 'dailyNotes', 'script', 'files']) {
    if (Object.hasOwn(update, field)) updated[field] = update[field] ?? undefined;
  }
  return verifyRevision(createRevision(scope, updated, updated.files), update.revision, scope);
}

function missingFiles(manifest, verifiedFiles = []) {
  const known = new Set(attachmentManifest(verifiedFiles).map(file => file.sha256 + ':' + file.bytes));
  let remaining = MAX_AUTOMATIC_TOTAL_BYTES;
  return attachmentManifest(manifest).flatMap(file => {
    const content = file.sha256 + ':' + file.bytes;
    if (known.has(content)) return [];
    known.add(content);
    const automatic = file.bytes <= MAX_AUTOMATIC_ATTACHMENT_BYTES && file.bytes <= remaining;
    if (automatic) remaining -= file.bytes;
    return [{...file, automatic}];
  });
}

module.exports = {applyUpdate, createRevision, missingFiles, updateFor, MAX_AUTOMATIC_ATTACHMENT_BYTES,
  MAX_AUTOMATIC_TOTAL_BYTES, MAX_ATTACHMENTS};
