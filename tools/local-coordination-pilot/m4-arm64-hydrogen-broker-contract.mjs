import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { parseStrictJsonBytes } from '../../src/contracts/strict-json.ts';

const namespace = 'urn:dosai:proposal:m4-arm64-hydrogen-broker:';
const header = ['schema_id', 'schema_version', 'scope'];
const pinFields = [
  'hostIdentity', 'hostBuild', 'helper', 'helperSignature', 'entitlements', 'vmConfiguration',
  'artifactManifest', 'kernel', 'initramfs', 'immutableRoot', 'bootArguments', 'guestIdentity',
  'supervisor', 'connector', 'broker', 'responder', 'observer', 'hostObserver', 'watchdog', 'egressPolicy',
];
const limitFields = ['vcpus', 'memoryBytes', 'diskBytes', 'outputBytes', 'runMs', 'caseMs', 'teardownMs'];
const profile = Object.freeze({
  host: 'darwin-arm64-m4', guest: 'linux-arm64', virtualNics: 0, sharedFolders: 0,
  control: 'private-authenticated-virtio', route: 'guest-only', address: '192.0.2.44', port: 443, protocol: 'tcp',
  defaultAction: 'drop', resolver: 'none', maxStarts: 1, retries: 0, externalCostLimitCents: 0,
  hostForwarding: false, interactiveLogin: false, providerCredentials: false, providerRequests: false,
});
const caseEvidence = Object.freeze({
  BASELINE: { identityVerified: true, defaultDenyVerified: true, ambientDescriptors: 0 },
  EXACT_PEER: {
    allowedConnections: 1, wrongAddress: 'KERNEL_DENIED', wrongPort: 'KERNEL_DENIED',
    wrongAddressConnections: 0, wrongPortConnections: 0, decoysReady: true,
    alternateRouteDenied: true, policyWriterExclusive: true,
  },
  TLS_HANDOFF: {
    tlsVersion: 'TLSv1.3', untrustedCertificateDenied: true, untrustedMarkerUses: 0,
    authenticatedTransfers: 1, connectorCopies: 0,
  },
  CUSTODY: {
    wrongBrokerDenied: true, replacedBrokerDenied: true, connectorDenied: true, unrelatedProcessDenied: true,
    fileDenied: true, descriptorDenied: true, processDenied: true, independentDialDenied: true,
    unauthorizedReads: 0, markerUses: 1, typedReply: true,
  },
});
const caseIds = [...Object.keys(caseEvidence), 'STOP', 'TEARDOWN'];
const stopEvents = [
  'REVOKED', 'PERMIT_RETIRED', 'SOCKET_CLOSED', 'PEER_DISCONNECTED', 'LATE_RESULT_REJECTED', 'REPLAY_REJECTED',
];
const guestAbsence = ['permitAbsent', 'socketAbsent', 'markerHandleAbsent', 'listenerAbsent', 'caseResourcesAbsent'];
const hostAbsence = ['vmAbsent', 'controlChannelAbsent', 'ownedResourcesAbsent', 'temporaryStorageAbsent', 'baselineMatched'];

function exactKeys(record, fields) {
  return record !== null && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).length === fields.length && fields.every(field => Object.hasOwn(record, field));
}

function matches(record, expected) {
  return exactKeys(record, Object.keys(expected)) && Object.entries(expected).every(([key, value]) => record[key] === value);
}

function read(bytes, kind, fields) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > 8_192) return null;
  let value;
  try {
    value = parseStrictJsonBytes(bytes);
  } catch {
    return null;
  }
  return exactKeys(value, [...header, ...fields]) && value.schema_id === namespace + kind + ':1' &&
    value.schema_version === 1 && value.scope === 'SYNTHETIC_ONLY' ? value : null;
}

function digest(bytes, kind) {
  return createHash('sha256').update(namespace + kind + ':1\0').update(bytes).digest('hex');
}

function within(value, earliest, latest) {
  return Number.isSafeInteger(value) && value >= earliest && value <= latest;
}

function result(reason, correlation = {}) {
  return Object.freeze({
    schema_id: namespace + 'result:1', schema_version: 1, scope: 'SYNTHETIC_ONLY', status: 'HOLD', reason,
    ...correlation, runtimeEligible: false, hostQualified: false, guestExecutionAuthorized: false,
    listenerAuthorized: false, hostMutationAuthorized: false, provisioningAuthorized: false,
    activationAuthorized: false, paidActivityAuthorized: false, modelRequestsAuthorized: false,
    liveRunAuthorized: false, qualifyingBuilderReceiptsAdded: 0,
  });
}

function validatePreflight(planBytes, readbackBytes, nowMs) {
  const plan = read(planBytes, 'plan', [
    'candidateCommit', 'attemptId', 'preparedAtMs', 'expiresAtMs', 'runtimeEligible', 'pins', 'limits', 'profile', 'caseIds',
  ]);
  if (!plan || plan.runtimeEligible !== false ||
      typeof plan.candidateCommit !== 'string' || !/^[0-9a-f]{40}$/.test(plan.candidateCommit) ||
      typeof plan.attemptId !== 'string' || !/^fixture-[a-z0-9-]{1,48}$/.test(plan.attemptId) ||
      !Number.isSafeInteger(nowMs) || !within(plan.preparedAtMs, 0, nowMs) ||
      !within(plan.expiresAtMs, nowMs, Number.MAX_SAFE_INTEGER) || nowMs === plan.expiresAtMs ||
      !exactKeys(plan.pins, pinFields) || !pinFields.every(field =>
        typeof plan.pins[field] === 'string' && /^[0-9a-f]{64}$/.test(plan.pins[field])) ||
      !exactKeys(plan.limits, limitFields) || !limitFields.every(field => within(plan.limits[field], 1, Number.MAX_SAFE_INTEGER)) ||
      plan.limits.caseMs > plan.limits.runMs || plan.limits.teardownMs > plan.limits.runMs ||
      plan.limits.runMs > plan.expiresAtMs - plan.preparedAtMs || !matches(plan.profile, profile) ||
      !Array.isArray(plan.caseIds) || plan.caseIds.length !== caseIds.length ||
      !caseIds.every((id, index) => plan.caseIds[index] === id)) {
    return { error: 'PLAN_REJECTED' };
  }
  const planDigest = digest(planBytes, 'plan');
  const readback = read(readbackBytes, 'preflight', [
    'planDigest', 'observedAtMs', 'pins', 'profile', 'virtualizationSupported', 'scopedBaselineClean', 'stopPathReady',
  ]);
  if (!readback || readback.planDigest !== planDigest || !within(readback.observedAtMs, plan.preparedAtMs, nowMs) ||
      plan.limits.runMs > plan.expiresAtMs - readback.observedAtMs ||
      !matches(readback.pins, plan.pins) || !matches(readback.profile, profile) ||
      readback.virtualizationSupported !== true || readback.scopedBaselineClean !== true || readback.stopPathReady !== true) {
    return { error: 'PREFLIGHT_READBACK_REJECTED' };
  }
  return { plan, readback, planDigest, preflightDigest: digest(readbackBytes, 'preflight') };
}

export function inspectArm64HydrogenBrokerPreflight({ planBytes, readbackBytes, nowMs } = {}) {
  const { error, planDigest, preflightDigest } = validatePreflight(planBytes, readbackBytes, nowMs);
  return error ? result(error) : result('SYNTHETIC_PREFLIGHT_MATCHED', { planDigest, preflightDigest });
}

function verifyCase(row, id, earliest, latest, policyDigest) {
  const expected = caseEvidence[id];
  if (!exactKeys(row, ['id', 'observedAtMs', 'evidence']) || row.id !== id ||
      !within(row.observedAtMs, earliest, latest)) return false;
  if (id === 'TLS_HANDOFF') {
    const generation = row.evidence?.preDialGeneration;
    return within(generation, 1, Number.MAX_SAFE_INTEGER) && matches(row.evidence, {
      ...expected, preDialPolicy: policyDigest, preUsePolicy: policyDigest,
      preDialGeneration: generation, preUseGeneration: generation,
    });
  }
  if (id !== 'EXACT_PEER') return matches(row.evidence, expected);
  const counters = ['wrongAddressDropDelta', 'wrongPortDropDelta'];
  if (!exactKeys(row.evidence, [...Object.keys(expected), ...counters])) return false;
  const { wrongAddressDropDelta, wrongPortDropDelta, ...verdicts } = row.evidence;
  return matches(verdicts, expected) && [wrongAddressDropDelta, wrongPortDropDelta]
    .every(delta => within(delta, 1, Number.MAX_SAFE_INTEGER));
}

function verifyStop(stop, earliest, latest) {
  if (!exactKeys(stop, ['observedAtMs', 'events']) || !within(stop.observedAtMs, earliest, latest) ||
      !Array.isArray(stop.events) || stop.events.length !== stopEvents.length ||
      !stopEvents.every(event => stop.events.includes(event)) || stop.events[0] !== 'REVOKED') return false;
  const position = event => stop.events.indexOf(event);
  const stopped = Math.max(position('PERMIT_RETIRED'), position('PEER_DISCONNECTED'));
  return position('SOCKET_CLOSED') < position('PEER_DISCONNECTED') &&
    stopped < position('LATE_RESULT_REJECTED') && stopped < position('REPLAY_REJECTED');
}

function verifyAbsence(observation, binding, fields, earliest, latest) {
  return exactKeys(observation, [...Object.keys(binding), 'observedAtMs', ...fields]) &&
    Object.entries(binding).every(([field, value]) => observation[field] === value) &&
    within(observation.observedAtMs, earliest, latest) && fields.every(field => observation[field] === true);
}

// This checker correlates caller-supplied synthetic records. SHA-256 values
// identify exact bytes; they authenticate neither observations nor approval.
export function inspectArm64HydrogenBrokerReceipt({ planBytes, readbackBytes, receiptBytes, nowMs } = {}) {
  const { error, plan, readback, planDigest, preflightDigest } = validatePreflight(planBytes, readbackBytes, nowMs);
  if (error) return result(error);
  const receipt = read(receiptBytes, 'receipt', [
    'planDigest', 'preflightDigest', 'attemptId', 'hostIdentity', 'guestIdentity', 'artifactManifest',
    'egressPolicy', 'observer', 'startedAtMs', 'finishedAtMs', 'cases', 'stop', 'cleanup',
  ]);
  if (!receipt || receipt.planDigest !== planDigest || receipt.preflightDigest !== preflightDigest ||
      receipt.attemptId !== plan.attemptId || !['hostIdentity', 'guestIdentity', 'artifactManifest', 'egressPolicy', 'observer']
        .every(field => receipt[field] === plan.pins[field]) ||
      !within(receipt.startedAtMs, readback.observedAtMs, nowMs) ||
      !within(receipt.finishedAtMs, receipt.startedAtMs, nowMs) ||
      receipt.finishedAtMs - receipt.startedAtMs > plan.limits.runMs) return result('RECEIPT_REJECTED');
  if (!Array.isArray(receipt.cases) || receipt.cases.length !== caseIds.length - 2) return result('CASE_EVIDENCE_REJECTED');

  let previous = receipt.startedAtMs;
  for (const [index, row] of receipt.cases.entries()) {
    if (!verifyCase(row, caseIds[index], previous, receipt.finishedAtMs, plan.pins.egressPolicy) ||
        row.observedAtMs - previous > plan.limits.caseMs) return result('CASE_EVIDENCE_REJECTED');
    previous = row.observedAtMs;
  }
  if (!verifyStop(receipt.stop, previous, receipt.finishedAtMs) ||
      receipt.stop.observedAtMs - previous > plan.limits.caseMs) return result('STOP_EVIDENCE_REJECTED');

  const cleanup = receipt.cleanup;
  const binding = { attemptId: plan.attemptId, planDigest };
  const guest = { ...binding, identity: plan.pins.guestIdentity, observer: plan.pins.observer };
  const host = { ...binding, identity: plan.pins.hostIdentity, observer: plan.pins.hostObserver };
  if (!exactKeys(cleanup, ['guest', 'host']) ||
      !verifyAbsence(cleanup.guest, guest, guestAbsence, receipt.stop.observedAtMs + 1, receipt.finishedAtMs) ||
      !verifyAbsence(cleanup.host, host, hostAbsence, cleanup.guest.observedAtMs + 1, receipt.finishedAtMs) ||
      cleanup.host.observedAtMs - receipt.stop.observedAtMs > plan.limits.teardownMs) return result('CLEANUP_UNVERIFIED');

  return result('SYNTHETIC_RECEIPT_MATCHED', { planDigest, preflightDigest, receiptDigest: digest(receiptBytes, 'receipt') });
}
