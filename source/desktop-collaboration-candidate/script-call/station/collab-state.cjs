'use strict';

const { randomUUID, createHash } = require('node:crypto');

/** Machine-readable, safe-to-display collaboration failure. */
class CollabError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'CollabError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const fail = (code, message, details) => { throw new CollabError(code, message, details); };
const scalarId = (value, label) => {
  if (typeof value !== 'string' || !/^[\w.:-]{1,160}$/.test(value) || ['__proto__', 'prototype', 'constructor'].includes(value)) fail('INVALID', `Invalid ${label}.`);
  return value;
};
const validVersion = value => {
  if ((typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
      || (typeof value === 'string' && value.length >= 1 && value.length <= 160)) return value;
  return fail('INVALID', 'Invalid target version.');
};
const targetOf = value => {
  if (!value || typeof value !== 'object') fail('INVALID', 'Missing collaboration field.');
  return {
    workspace: scalarId(value.workspace, 'workspace'),
    itemId: scalarId(value.itemId, 'item identifier'),
    field: scalarId(value.field, 'field name')
  };
};
const targetKey = target => JSON.stringify([target.workspace, target.itemId, target.field]);
function stringOf(value, label, cap, optional = false) {
  if (value === undefined && optional) return '';
  if (typeof value !== 'string' || value.length > cap || (!optional && !value.trim())) {
    fail('INVALID', `Invalid ${label}.`);
  }
  return value.trim();
}
function valueOf(input) {
  let count = 0, characters = 0;
  function normalize(value, depth) {
    if (++count > 4096 || depth > 24) fail('INVALID', 'Suggestion data is too complex.');
    if (value === null || typeof value === 'boolean' || typeof value === 'string') {
      if (typeof value === 'string' && (characters += value.length) > 65536) fail('INVALID', 'Suggestion data is too large.');
      return value;
    }
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (Array.isArray(value)) return value.map(item => normalize(item, depth + 1));
    if (typeof value === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(value))) {
      const sanitized = Object.create(null);
      for (const key of Object.keys(value).sort()) {
        if (['__proto__', 'prototype', 'constructor'].includes(key) || key.length > 128) {
          fail('INVALID', 'Invalid suggestion data key.');
        }
        const desc = Object.getOwnPropertyDescriptor(value, key);
        if (!desc || !Object.hasOwn(desc, 'value')) fail('INVALID', 'Invalid suggestion data.');
        sanitized[key] = normalize(desc.value, depth + 1);
      }
      return sanitized;
    }
    return fail('INVALID', 'Suggestion data must be JSON.');
  }
  const canonical = JSON.stringify(normalize(input, 0));
  if (Buffer.byteLength(canonical, 'utf8') > 65536) fail('INVALID', 'Suggestion data is too large.');
  return { canonical, value: JSON.parse(canonical) };
}

const copy = value => structuredClone(value);

/**
 * Per-project, in-memory host collaboration coordinator; deliberately performs no
 * networking. The caller must bind host() to a trusted local caller, and bind
 * guest(deviceId,...) to the device identity authenticated by the transport.
 * Never pass a guest-supplied deviceId as the identity of an inbound message.
 *
 * adapter.read(target) -> {version,value}; missing values use null (not undefined).
 * adapter.apply({target,value,expectedVersion,operationId,signal,resolution,actor})
 *   -> Promise<{version,value}> or {version,value}, with an authoritative CAS.
 *   A rejection is permitted only if the write did not commit. The adapter must
 *   return the actual result if it committed before the abort signal took effect.
 * adapter.canAccess({actor,target,action}) -> false to deny a specific field.
 * adapter.allowLeaseFree({actor,target,value}) -> true for safe add-only targets.
 * adapter.checkProposal({proposal, current, resolution, pending}) may throw or
 *   return false to request explicit host resolution before applying.
 */
function createCollabState({
  adapter, now = Date.now, id = randomUUID, leaseMs = 20_000,
  maxDevices = 32, maxProposals = 512,
  hostName = 'Host', history = []
} = {}) {
  if (typeof adapter?.read !== 'function' || typeof adapter?.apply !== 'function') {
    throw new TypeError('A collaboration adapter with read and apply is required.');
  }
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1 || !Number.isSafeInteger(maxDevices)
      || maxDevices < 1 || !Number.isSafeInteger(maxProposals) || maxProposals < 1) {
    throw new TypeError('Invalid collaboration limits.');
  }
  const hostActor = { deviceId: 'host', name: stringOf(hostName, 'host name', 96), isHost: true };
  let sessionId = null, autoApprove = false;
  const devices = new Map();
  const proposals = new Map(history.map(record=>[record.id,{...copy(record),canonical:valueOf(record.value).canonical}]));
  const leases = new Map();
  const inFlight = new Map();

  function requireOnline() {
    if (!sessionId) fail('OFFLINE', 'No active collaboration session.');
  }
  function guestActor(deviceId) {
    requireOnline();
    const device = devices.get(deviceId);
    if (!device || device.status !== 'approved' || !device.connected) {
      fail('NOT_APPROVED', 'The guest device is not approved and connected.');
    }
    return device.actor;
  }
  function publicDevice(device) {
    return { ...device.actor, status: device.status, connected: device.connected, workspaces: [...device.workspaces], canSuggest: device.canSuggest };
  }
  function scope(actor, target, action) {
    if (!actor.isHost) {
      const device = devices.get(actor.deviceId);
      if (!device?.workspaces.has(target.workspace)) {
        fail('FORBIDDEN', 'The invite does not grant access to that workspace.');
      }
      if (action !== 'read' && !device.canSuggest) fail('FORBIDDEN', 'The invite grants view-only access.');
    }
    if (adapter.canAccess?.({ actor: copy(actor), target: copy(target), action }) === false) {
      fail('FORBIDDEN', 'That field is not available for collaboration.');
    }
  }
  function current(target) {
    const row = adapter.read(copy(target));
    if (!row || typeof row !== 'object' || !Object.hasOwn(row, 'value')) {
      fail('UNAVAILABLE', 'The target is not available.');
    }
    return { version: validVersion(row.version), value: valueOf(row.value).value };
  }
  function getLease(key) {
    const lease = leases.get(key);
    if (lease && lease.expiresAt <= now()) { leases.delete(key); return null; }
    return lease ?? null;
  }
  function pruneLeases() { for (const key of leases.keys()) getLease(key); }
  function releaseDeviceLeases(deviceId) {
    for (const [key, lease] of leases) if (lease.owner.deviceId === deviceId) leases.delete(key);
  }
  function listLeases(actor) {
    pruneLeases();
    return [...leases.values()].filter(lease => {
      try { scope(actor, lease.target, 'read'); return true; } catch (error) {
        if (error instanceof CollabError && error.code === 'FORBIDDEN') return false;
        throw error;
      }
    }).map(lease => lease.owner.deviceId === actor.deviceId
      ? copy(lease) : copy({ target: lease.target, owner: lease.owner, expiresAt: lease.expiresAt }));
  }
  function assertOwnedLease(key, actor, leaseId) {
    const held = getLease(key);
    if (!held || held.owner.deviceId !== actor.deviceId || held.leaseId !== leaseId) {
      fail('LEASE_LOST', 'The field lock was released or expired.');
    }
    return held;
  }
  function editLease(actor, action, { target: rawTarget, leaseId } = {}) {
    requireOnline();
    const target = targetOf(rawTarget);
    scope(actor, target, action);
    const key = targetKey(target);
    if (action === 'acquireField') {
      if (inFlight.has(key)) fail('FIELD_BUSY', 'A decision is being saved to that field.');
      const held = getLease(key);
      if (held) {
        if (held.owner.deviceId !== actor.deviceId) {
          fail('FIELD_LOCKED', `${held.owner.name} is editing this field.`, {
            owner: copy(held.owner), expiresAt: held.expiresAt
          });
        }
        return copy(held);
      }
      const lease = { leaseId: scalarId(id(), 'lease identifier'), expiresAt: now() + leaseMs, owner: actor, target };
      leases.set(key, lease);
      return copy(lease);
    }
    if (action === 'renewField') {
      const held = assertOwnedLease(key, actor, leaseId);
      held.expiresAt = now() + leaseMs;
      return copy(held);
    }
    if (action === 'releaseField') {
      const held = getLease(key);
      if (!held) return { released: false };
      assertOwnedLease(key, actor, leaseId);
      leases.delete(key);
      return { released: true };
    }
    if (action === 'assertFieldLease') return copy(assertOwnedLease(key, actor, leaseId));
    fail('INVALID_ACTION', 'Unknown lease action.');
  }
  function view(record) {
    const { canonical, applyResult, revertResult, ...publicRecord } = record;
    return copy(publicRecord);
  }
  function proposalOf(proposalId) {
    const proposal = proposals.get(scalarId(proposalId, 'suggestion identifier'));
    if (!proposal) fail('NOT_FOUND', 'The suggestion does not exist.');
    return proposal;
  }
  function submit(actor, payload) {
    const proposalId = scalarId(payload.id, 'suggestion identifier');
    const target = targetOf(payload.target);
    scope(actor, target, 'submit');
    const version = validVersion(payload.beforeVersion);
    const data = valueOf(payload.value);
    const key = targetKey(target);
    const previous = proposals.get(proposalId);
    if (previous) {
      if (previous.author.deviceId !== actor.deviceId || previous.sessionId !== sessionId) {
        fail('ID_CONFLICT', 'The suggestion identifier is already in use.');
      }
      if (targetKey(previous.target) !== key || previous.beforeVersion !== version || previous.canonical !== data.canonical) {
        fail('ID_CONFLICT', 'A retry must have the same suggestion content.');
      }
      return view(previous);
    }
    if (proposals.size >= maxProposals) fail('QUEUE_FULL', 'The suggestion history is full.');
    if (inFlight.has(key)) fail('FIELD_BUSY', 'A decision is being saved to that field.');
    const held = getLease(key);
    if (held || adapter.allowLeaseFree?.({ actor: copy(actor), target: copy(target), value: copy(data.value) }) !== true) {
      assertOwnedLease(key, actor, payload.leaseId);
    }
    const baseline = current(target);
    if (baseline.version !== version) fail('STALE', 'The approved field has changed. Review it before resubmitting.');
    const record = {
      id: proposalId, sessionId, author: actor, target,
      beforeVersion: version, beforeValue: baseline.value, value: data.value, canonical: data.canonical,
      status: 'pending', submittedAt: now(), revoked: false
    };
    proposals.set(proposalId, record);
    if (held) leases.delete(key);
    // Only a fresh submission under a real lease can use the host's auto-approval policy.
    if (autoApprove && held && (target.workspace === 'lined' || ![...proposals.values()].some(other =>
      other !== record && other.status === 'pending' && !other.revoked && targetKey(other.target) === key))) {
      return decide('approve', { id: proposalId, note: 'Auto-approved by session setting.' }, true).catch(() => view(record));
    }
    return view(record);
  }
  const operationOf = (verb, proposal, raw) => `collab:${createHash('sha256')
    .update(JSON.stringify([verb, proposal.sessionId, proposal.id, raw === undefined ? '' : scalarId(raw, 'operation identifier')]))
    .digest('hex')}`;
  async function decide(verb, payload, automatic = false) {
    const proposal = proposalOf(payload.id);
    const isRevert = verb === 'revert';
    const operationId = operationOf(verb, proposal, payload.operationId);
    const priorDecision = isRevert ? proposal.revertResult : proposal.applyResult;
    if (priorDecision) {
      if (priorDecision.operationId === operationId) return view(proposal);
      fail('ALREADY_DECIDED', 'The suggestion already has a recorded decision.');
    }
    if ((isRevert && proposal.status !== 'approved') || (!isRevert && proposal.status !== 'pending')) {
      fail('ALREADY_DECIDED', 'The suggestion is not in a state that allows this action.');
    }
    if (!isRevert) {
      if (proposal.revoked) fail('FORBIDDEN', 'The contributor’s access was revoked.');
      if (sessionId === proposal.sessionId) scope(proposal.author, proposal.target, 'submit');
    }
    const note = stringOf(payload.note, 'review note', 2000, true);
    scope(hostActor, proposal.target, verb);
    const key = targetKey(proposal.target);
    if (getLease(key)) fail('FIELD_LOCKED', 'Wait until the field is no longer being edited.');
    if (inFlight.has(key)) fail('FIELD_BUSY', 'A decision is already being saved to that field.');
    const baseline = current(proposal.target);
    const expectedVersion = isRevert ? proposal.approvedVersion : proposal.beforeVersion;
    const expectedValue = isRevert ? proposal.approvedValue : proposal.beforeValue;
    if (baseline.version !== expectedVersion || valueOf(baseline.value).canonical !== valueOf(expectedValue).canonical) {
      fail('STALE', 'The field changed after this suggestion was reviewed. Review the latest version.');
    }
    const resolution = payload.resolution === undefined ? undefined : valueOf(payload.resolution).value;
    if (!isRevert && adapter.checkProposal?.({
      proposal: view(proposal), current: copy(baseline), resolution: copy(resolution),
      pending: [...proposals.values()].filter(other => other.id !== proposal.id && other.status === 'pending').map(view)
    }) === false) {
      fail('NEEDS_RESOLUTION', 'Review the overlapping changes and choose how they should be applied.');
    }
    const aborter = new AbortController();
    inFlight.set(key, { proposalId: proposal.id, aborter, automatic });
    let prepared;
    function prepareDecision(result) {
      if (!result || !Object.hasOwn(result, 'value')) fail('BAD_ADAPTER', 'The project did not report a committed value.');
      const version = validVersion(result.version);
      if (version === expectedVersion) fail('BAD_ADAPTER', 'The project did not report a new committed version.');
      const value = valueOf(result.value).value;
      if (prepared) {
        const recorded = isRevert ? prepared.revertResult : prepared.applyResult;
        if (version !== recorded.version || valueOf(value).canonical !== valueOf(recorded.value).canonical)
          fail('BAD_ADAPTER', 'The project did not report the prepared decision.');
      } else {
        const outcome = { operationId, version, value };
        prepared = {
          ...copy(proposal),
          ...(isRevert
            ? {status:'reverted',revertedVersion:version,revertedAt:now(),revertNote:note,revertResult:outcome}
            : {status:'approved',approvedVersion:version,approvedValue:value,decidedAt:now(),note,applyResult:outcome})
        };
      }
      return copy(prepared);
    }
    try {
      const result = await adapter.apply({
        target: copy(proposal.target), value: copy(isRevert ? proposal.beforeValue : proposal.value),
        expectedVersion, operationId, kind:verb, originalOperationId:proposal.applyResult?.operationId,
        signal: aborter.signal, resolution: copy(resolution), actor: copy(hostActor), prepareDecision
      });
      Object.assign(proposal,prepareDecision(result));
      return view(proposal);
    } finally {
      inFlight.delete(key);
    }
  }
  function host(action, payload = {}) {
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) fail('INVALID', 'Invalid action data.');
    switch (action) {
      case 'start':
        if (!sessionId) sessionId = scalarId(id(), 'session identifier');
        return { status: 'hosting', sessionId };
      case 'status':
        return { status: sessionId ? 'hosting' : 'local', sessionId, autoApprove, devices: [...devices.values()].map(publicDevice), leases: listLeases(hostActor) };
      case 'setAutoApprove':
        requireOnline();
        if (typeof payload.enabled !== 'boolean') fail('INVALID', 'Choose whether to auto-approve changes.');
        autoApprove = payload.enabled;
        return { autoApprove };
      case 'end':
        sessionId = null;
        autoApprove = false;
        devices.clear();
        leases.clear();
        for (const pending of inFlight.values()) pending.aborter.abort();
        return { status: 'local' };
      case 'approveDevice': {
        requireOnline();
        const device = devices.get(scalarId(payload.deviceId, 'device identifier'));
        if (!device || !['pending', 'approved'].includes(device.status)) fail('NOT_FOUND', 'No active join request for that device.');
        if (!Array.isArray(payload.workspaces) || payload.workspaces.length > 32) fail('INVALID', 'Invalid workspace grants.');
        device.workspaces = new Set(payload.workspaces.map(workspace => scalarId(workspace, 'workspace')));
        device.canSuggest = payload.canSuggest !== false;
        device.status = 'approved';
        for (const proposal of proposals.values()) {
          if (proposal.sessionId === sessionId && proposal.author.deviceId === device.actor.deviceId && proposal.status === 'pending'
              && (!device.canSuggest || !device.workspaces.has(proposal.target.workspace))) {
            proposal.revoked = true;
            for (const inflight of inFlight.values()) if (inflight.proposalId === proposal.id) inflight.aborter.abort();
          }
        }
        // A change of grant must not carry old capabilities via a held lease.
        releaseDeviceLeases(device.actor.deviceId);
        return publicDevice(device);
      }
      case 'revokeDevice':
      case 'disconnect':
      case 'retireDevice':
      case 'reconnect': {
        requireOnline();
        const deviceId = scalarId(payload.deviceId, 'device identifier');
        const device = devices.get(deviceId);
        if (!device) fail('NOT_FOUND', 'No such guest device.');
        if (action === 'revokeDevice') {
          device.status = 'revoked';
          device.connected = false;
          device.workspaces.clear();
          device.canSuggest = false;
          for (const proposal of proposals.values()) {
            if (proposal.sessionId === sessionId && proposal.author.deviceId === deviceId && proposal.status === 'pending') {
              proposal.revoked = true;
              for (const inflight of inFlight.values()) if (inflight.proposalId === proposal.id) inflight.aborter.abort();
            }
          }
          releaseDeviceLeases(deviceId);
        } else if (['revoked', 'retired'].includes(device.status)) {
          fail('FORBIDDEN', 'The guest device no longer has access.');
        } else if (action === 'disconnect' || action === 'retireDevice') {
          if (action === 'retireDevice') device.status = 'retired';
          device.connected = false; // Let held editing leases expire naturally.
          for (const pending of inFlight.values()) {
            if (pending.automatic && proposals.get(pending.proposalId)?.author.deviceId === deviceId) pending.aborter.abort();
          }
        } else {
          device.connected = true;
        }
        return publicDevice(device);
      }
      case 'acquireField':
      case 'renewField':
      case 'releaseField':
      case 'assertFieldLease': return editLease(hostActor, action, payload);
      case 'forceReleaseField': {
        requireOnline();
        const target=targetOf(payload.target);
        scope(hostActor,target,'read');
        return {released:leases.delete(targetKey(target))};
      }
      case 'approve':
      case 'revert': return decide(action, payload);
      case 'decline': {
        const proposal = proposalOf(payload.id);
        if (proposal.status === 'declined') return view(proposal);
        if (proposal.status !== 'pending') fail('ALREADY_DECIDED', 'The suggestion is not pending.');
        if (inFlight.get(targetKey(proposal.target))?.proposalId === proposal.id) {
          fail('FIELD_BUSY', 'The suggestion is already being saved.');
        }
        const note = stringOf(payload.note, 'review note', 2000, true);
        proposal.status = 'declined';
        proposal.decidedAt = now();
        proposal.note = note;
        return view(proposal);
      }
      case 'refresh': {
        const record=proposalOf(payload.id);
        if(record.status!=='pending'||record.revoked) fail('FORBIDDEN','This proposal is unavailable.');
        scope(hostActor,record.target,'approve');
        const key=targetKey(record.target);
        if(getLease(key)||inFlight.has(key)) fail('FIELD_LOCKED','Wait until the field is no longer being edited.');
        const row=current(record.target);
        if(row.version!==record.beforeVersion) {
          record.reviewHistory||=[];
          record.reviewHistory.push({version:record.beforeVersion,value:record.beforeValue,changedAt:now()});
          record.beforeVersion=row.version;
          record.beforeValue=row.value;
        }
        return view(record);
      }
      case 'history': return [...proposals.values()].map(copy);
      case 'list': return [...proposals.values()].map(view);
      default: return fail('INVALID_ACTION', 'Unknown host collaboration action.');
    }
  }
  function guest(rawDeviceId, action, payload = {}) {
    requireOnline();
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) fail('INVALID', 'Invalid action data.');
    const deviceId = scalarId(rawDeviceId, 'device identifier');
    if (deviceId === hostActor.deviceId) fail('FORBIDDEN', 'Invalid guest device.');
    if (action === 'requestJoin') {
      const name = stringOf(payload.name, 'device name', 96);
      if (/[\x00-\x1f\x7f]/.test(name)) fail('INVALID', 'Invalid device name.');
      const previous = devices.get(deviceId);
      if (previous) {
        if (['revoked', 'retired'].includes(previous.status)) fail('FORBIDDEN', 'The guest device no longer has access.');
        if (previous.actor.name !== name) fail('ID_CONFLICT', 'The device identifier is already in use.');
        return publicDevice(previous);
      }
      if ([...devices.values()].filter(device => ['pending', 'approved'].includes(device.status)).length >= maxDevices) fail('SESSION_FULL', 'The session has reached its device limit.');
      const device = { actor: { deviceId, name, isHost: false }, connected: true, status: 'pending', workspaces: new Set(), canSuggest: false };
      devices.set(deviceId, device);
      return publicDevice(device);
    }
    if (action === 'status' && devices.get(deviceId)?.status === 'pending') {
      return { sessionId, ...publicDevice(devices.get(deviceId)), leases: [] };
    }
    const actor = guestActor(deviceId);
    switch (action) {
      case 'status': return { sessionId, ...publicDevice(devices.get(deviceId)), leases: listLeases(actor) };
      case 'acquireField':
      case 'renewField':
      case 'releaseField':
      case 'assertFieldLease': return editLease(actor, action, payload);
      case 'submit': return submit(actor, payload);
      case 'withdraw': {
        const record = proposals.get(scalarId(payload.id, 'suggestion identifier'));
        if (!record || record.author.deviceId !== deviceId || record.sessionId !== sessionId) {
          fail('NOT_FOUND', 'The suggestion does not exist.');
        }
        scope(actor, record.target, action);
        if (record.status === 'withdrawn') return view(record);
        if (record.status !== 'pending') fail('ALREADY_DECIDED', 'The suggestion is not pending.');
        if (inFlight.get(targetKey(record.target))?.proposalId === record.id) {
          fail('FIELD_BUSY', 'The suggestion is already being saved.');
        }
        record.status = 'withdrawn';
        record.decidedAt = now();
        return view(record);
      }
      case 'list':
        return [...proposals.values()].filter(record => {
          if (record.author.deviceId !== deviceId || record.sessionId !== sessionId) return false;
          try { scope(actor, record.target, 'read'); return true; } catch (error) {
            if (error instanceof CollabError && error.code === 'FORBIDDEN') return false;
            throw error;
          }
        }).map(view);
      default: return fail('FORBIDDEN', 'That action is only available on the host.');
    }
  }
  return Object.freeze({ host, guest });
}
module.exports = { createCollabState, CollabError };
