'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCollabState, CollabError } = require('./collab-state.cjs');

const lens = { workspace: 'shots', itemId: 's1', field: 'lens' };
const angle = { ...lens, field: 'angle' };
const contact = { ...lens, field: 'phoneNumber' };
const mark = { workspace: 'lined', itemId: 'p4', field: 'mark-4A' };
const pk = ({ workspace, itemId, field }) => [workspace, itemId, field].join('/');
const has = code => e => e instanceof CollabError && e.code === code;

function fixture(overrides = {}) {
  let count = 0, time = 1000;
  const rows = new Map([[pk(lens), { version: 1, value: '24 mm' }]]);
  const writes = [];
  const read = t => rows.get(pk(t)) ?? { version: 0, value: null };
  const apply = ({ target, value, expectedVersion, operationId, signal }) => {
    signal.throwIfAborted();
    const row = read(target);
    if (row.version !== expectedVersion) throw new CollabError('STALE', 'Outside change.');
    const updated = { version: row.version + 1, value };
    rows.set(pk(target), updated);
    writes.push(operationId);
    return updated;
  };
  const state = createCollabState({
    hostName: 'Director', leaseMs: 100, now: () => time, id: () => 'id-' + ++count,
    adapter: {
      read, apply,
      canAccess: ({ actor, target }) => actor.isHost || target.field !== 'phoneNumber',
      allowLeaseFree: ({ target }) => target.workspace === 'lined',
      ...overrides
    }
  });
  const host = state.host;
  const guest = (action, options) => state.guest('dp', action, options);
  const other = (action, options) => state.guest('ad', action, options);
  const add = (deviceId, workspaces = ['lined', 'shots']) => {
    state.guest(deviceId, 'requestJoin', { name: deviceId.toUpperCase() });
    return host('approveDevice', { deviceId, workspaces });
  };
  return { state, host, guest, other, add, read, apply, writes, rows, tick: ms => { time += ms; } };
}

function propose(x, { id = 'proposal', target = lens, value = '50 mm', beforeVersion = 1 } = {}) {
  const leaseId = x.guest('acquireField', { target }).leaseId;
  return x.guest('submit', { id, target, value, beforeVersion, leaseId });
}

test('offline by default, no guest access before explicit join and host approval', () => {
  const x = fixture();
  assert.equal(x.host('status').status, 'local');
  assert.throws(() => x.guest('requestJoin', { name: 'DP' }), has('OFFLINE'));
  assert.deepEqual(x.host('start'), x.host('start'));
  assert.equal(x.guest('requestJoin', { name: 'DP' }).status, 'pending');
  assert.throws(() => x.guest('list'), has('NOT_APPROVED'));
  assert.throws(() => x.guest('acquireField', { target: lens }), has('NOT_APPROVED'));
  assert.equal(x.host('approveDevice', { deviceId: 'dp', workspaces: ['lined'] }).status, 'approved');
  assert.throws(() => x.guest('acquireField', { target: lens }), has('FORBIDDEN'));
  assert.throws(() => x.guest('approve', { id: 'anything' }), has('FORBIDDEN'));
  assert.throws(() => x.state.guest('host', 'requestJoin', { name: 'Fake' }), has('FORBIDDEN'));
});

test('host and guests contend for precisely one field, not other fields', () => {
  const x = fixture(); x.host('start'); x.add('dp'); x.add('ad');
  const held = x.host('acquireField', { target: lens });
  const visible = x.guest('status').leases[0];
  assert.equal(visible.owner.name, 'Director');
  assert.equal(visible.leaseId, undefined);
  assert.throws(() => x.guest('acquireField', { target: lens }), has('FIELD_LOCKED'));
  assert.throws(() => x.guest('releaseField', { target: lens, leaseId: held.leaseId }), has('LEASE_LOST'));
  const otherField = x.guest('acquireField', { target: angle });
  assert.equal(otherField.owner.deviceId, 'dp');
  assert.throws(() => x.other('acquireField', { target: angle }), has('FIELD_LOCKED'));
  assert.throws(() => x.host('acquireField', { target: angle }), has('FIELD_LOCKED'));
  assert.throws(() => x.guest('acquireField', { target: contact }), has('FORBIDDEN'));
  assert.deepEqual(x.host('releaseField', { target: lens, leaseId: held.leaseId }), { released: true });
  assert.ok(x.other('acquireField', { target: lens }).leaseId);
});

test('lease renew, disconnect and expiry do not let an old token reach a new lease', () => {
  const x = fixture(); x.host('start'); x.add('dp');
  const first = x.guest('acquireField', { target: lens });
  x.tick(75);
  assert.equal(x.guest('renewField', { target: lens, leaseId: first.leaseId }).expiresAt, 1175);
  x.host('disconnect', { deviceId: 'dp' });
  assert.throws(() => x.guest('renewField', { target: lens, leaseId: first.leaseId }), has('NOT_APPROVED'));
  x.tick(101);
  const second = x.host('acquireField', { target: lens });
  assert.notEqual(first.leaseId, second.leaseId);
  x.host('reconnect', { deviceId: 'dp' });
  assert.throws(() => x.guest('releaseField', { target: lens, leaseId: first.leaseId }), has('LEASE_LOST'));
});

test('a suggestion cannot change the project and retries are content-bound and private', async () => {
  const x = fixture(); x.host('start'); x.add('dp'); x.add('ad');
  const pending = propose(x);
  assert.equal(pending.status, 'pending');
  assert.equal(x.read(lens).value, '24 mm');
  assert.equal(x.writes.length, 0);
  assert.deepEqual(x.other('list'), []);
  assert.deepEqual(x.guest('submit', { id: 'proposal', target: lens, beforeVersion: 1, value: '50 mm' }), pending);
  assert.throws(() => x.guest('submit', { id: 'proposal', target: lens, beforeVersion: 1, value: '85 mm' }), has('ID_CONFLICT'));
  assert.throws(() => x.other('submit', { id: 'proposal', target: lens, beforeVersion: 1, value: '50 mm' }), has('ID_CONFLICT'));
  assert.throws(() => x.other('withdraw', { id: 'proposal' }), has('NOT_FOUND'));
  const approved = await x.host('approve', { id: 'proposal', operationId: 'review1' });
  assert.equal(approved.status, 'approved');
  assert.equal(x.read(lens).value, '50 mm');
  assert.deepEqual(await x.host('approve', { id: 'proposal', operationId: 'review1' }), approved);
  assert.equal(x.writes.length, 1);
  assert.equal(x.guest('list')[0].status, 'approved');
  const reverted = await x.host('revert', { id: 'proposal', operationId: 'review1' });
  assert.equal(reverted.status, 'reverted');
  assert.equal(x.read(lens).value, '24 mm');
  assert.equal(new Set(x.writes).size, 2);
  assert.deepEqual(await x.host('revert', { id: 'proposal', operationId: 'review1' }), reverted);
});

test('decline and author withdrawal never apply a project operation', async () => {
  const x = fixture(); x.host('start'); x.add('dp'); x.add('ad');
  propose(x);
  const declined = x.host('decline', { id: 'proposal', note: 'Keep the existing lens' });
  assert.equal(declined.status, 'declined');
  assert.equal(declined.note, 'Keep the existing lens');
  await assert.rejects(x.host('approve', { id: 'proposal' }), has('ALREADY_DECIDED'));
  propose(x, { id: 'second' });
  assert.equal(x.guest('withdraw', { id: 'second' }).status, 'withdrawn');
  assert.equal(x.read(lens).value, '24 mm');
  assert.equal(x.writes.length, 0);
});

test('approval rejects editing locks and stale versions instead of overwriting', async () => {
  const x = fixture(); x.host('start'); x.add('dp');
  propose(x); propose(x, { id: 'second', value: '85 mm' });
  const held = x.host('acquireField', { target: lens });
  await assert.rejects(x.host('approve', { id: 'proposal' }), has('FIELD_LOCKED'));
  x.host('releaseField', { target: lens, leaseId: held.leaseId });
  await x.host('approve', { id: 'proposal' });
  await assert.rejects(x.host('approve', { id: 'second' }), has('STALE'));
  x.rows.set(pk(lens), { version: 3, value: '70 mm' });
  await assert.rejects(x.host('revert', { id: 'proposal' }), has('STALE'));
  assert.equal(x.read(lens).value, '70 mm');
});

test('host can supply explicit overlap resolution for a safe add-only target', async () => {
  const x = fixture({ checkProposal: ({ resolution }) => resolution?.keepBoth === true });
  x.host('start'); x.add('dp', ['lined']);
  assert.equal(x.guest('submit', { id: 'p', target: mark, beforeVersion: 0, value: { x: 0.3, y: 0.5 } }).status, 'pending');
  await assert.rejects(x.host('approve', { id: 'p' }), has('NEEDS_RESOLUTION'));
  assert.equal(x.read(mark).value, null);
  await x.host('approve', { id: 'p', resolution: { keepBoth: true } });
  assert.deepEqual(x.read(mark).value, { x: 0.3, y: 0.5 });
});

test('in-flight approval reserves only its exact field and cannot be applied twice', async () => {
  let complete;
  const x = fixture({ apply: args => new Promise((resolve, reject) => {
    complete = () => { try { resolve(x.apply(args)); } catch (error) { reject(error); } };
  }) });
  x.host('start'); x.add('dp');
  propose(x);
  const decision = x.host('approve', { id: 'proposal' });
  assert.throws(() => x.host('acquireField', { target: lens }), has('FIELD_BUSY'));
  assert.ok(x.host('acquireField', { target: angle }).leaseId);
  await assert.rejects(x.host('approve', { id: 'proposal' }), has('FIELD_BUSY'));
  assert.throws(() => x.guest('withdraw', { id: 'proposal' }), has('FIELD_BUSY'));
  complete();
  await decision;
  assert.equal(x.writes.length, 1);
});

test('ending stops guest access immediately and keeps only received data on the host', async () => {
  let complete;
  const x = fixture({ apply: args => new Promise((resolve, reject) => {
    complete = () => { try { resolve(x.apply(args)); } catch (error) { reject(error); } };
  }) });
  const first = x.host('start').sessionId;
  x.add('dp'); propose(x);
  const decision = x.host('approve', { id: 'proposal' });
  assert.equal(x.host('end').status, 'local');
  assert.throws(() => x.guest('list'), has('OFFLINE'));
  assert.equal(x.host('status').devices.length, 0);
  assert.equal(x.host('status').leases.length, 0);
  complete();
  await assert.rejects(decision, { name: 'AbortError' });
  assert.equal(x.read(lens).value, '24 mm');
  assert.equal(x.host('list')[0].status, 'pending');
  assert.notEqual(x.host('start').sessionId, first);
  assert.throws(() => x.guest('list'), has('NOT_APPROVED'));
});

test('revoking a device or narrowing a workspace prevents later application', async () => {
  const x = fixture(); x.host('start'); x.add('dp');
  propose(x);
  x.host('approveDevice', { deviceId: 'dp', workspaces: ['lined'] });
  await assert.rejects(x.host('approve', { id: 'proposal' }), has('FORBIDDEN'));
  x.host('revokeDevice', { deviceId: 'dp' });
  assert.throws(() => x.guest('requestJoin', { name: 'DP' }), has('FORBIDDEN'));
  await assert.rejects(x.host('approve', { id: 'proposal' }), has('FORBIDDEN'));
  assert.equal(x.host('decline', { id: 'proposal' }).status, 'declined');
});

test('reject dangerous keys and non-JSON or oversized proposal data before any write', () => {
  const x = fixture(); x.host('start'); x.add('dp');
  assert.throws(() => x.guest('submit', { id: 'x', target: mark, beforeVersion: 0, value: JSON.parse('{"__proto__":1}') }), has('INVALID'));
  assert.throws(() => x.guest('submit', { id: 'x', target: mark, beforeVersion: 0, value: Infinity }), has('INVALID'));
  assert.throws(() => x.guest('submit', { id: 'x', target: mark, beforeVersion: 0, value: ['a'.repeat(60000), 'b'.repeat(60000)] }), has('INVALID'));
  assert.throws(() => x.guest('acquireField', { target: { ...mark, field: '__proto__' } }), has('INVALID'));
  assert.equal(x.writes.length, 0);
});

test('view-only invite can observe locks in scope but cannot enter a field or submit', () => {
  const x = fixture(); x.host('start'); x.guest('requestJoin', { name: 'DP' });
  const device = x.host('approveDevice', { deviceId: 'dp', workspaces: ['lined'], canSuggest: false });
  assert.equal(device.canSuggest, false);
  x.host('acquireField', { target: mark });
  assert.equal(x.guest('status').leases.length, 1);
  assert.throws(() => x.guest('acquireField', { target: mark }), has('FORBIDDEN'));
  assert.throws(() => x.guest('submit', { id: 'x', target: mark, beforeVersion: 0, value: 'text' }), has('FORBIDDEN'));
});
