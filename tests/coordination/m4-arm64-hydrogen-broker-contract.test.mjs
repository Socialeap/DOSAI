import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  inspectArm64HydrogenBrokerPreflight, inspectArm64HydrogenBrokerReceipt,
} from '../../tools/local-coordination-pilot/m4-arm64-hydrogen-broker-contract.mjs';

const ns = 'urn:dosai:proposal:m4-arm64-hydrogen-broker:';
const epoch = 1_800_000_000_000;
const changed = 'f'.repeat(64);
const encode = value => Buffer.from(JSON.stringify(value));
const frame = kind => ({ schema_id: `${ns}${kind}:1`, schema_version: 1, scope: 'SYNTHETIC_ONLY' });
const correlate = (kind, bytes) => createHash('sha256').update(`${ns}${kind}:1\0`).update(bytes).digest('hex');
const sourceOnly = {
  ...frame('result'), status: 'HOLD', runtimeEligible: false, hostQualified: false,
  guestExecutionAuthorized: false, listenerAuthorized: false, hostMutationAuthorized: false,
  provisioningAuthorized: false, activationAuthorized: false, paidActivityAuthorized: false,
  modelRequestsAuthorized: false, liveRunAuthorized: false, qualifyingBuilderReceiptsAdded: 0,
};

function fixture() {
  const pins = Object.fromEntries([
    'hostIdentity', 'hostBuild', 'helper', 'helperSignature', 'entitlements', 'vmConfiguration',
    'artifactManifest', 'kernel', 'initramfs', 'immutableRoot', 'bootArguments', 'guestIdentity',
    'supervisor', 'connector', 'broker', 'responder', 'observer', 'hostObserver', 'watchdog', 'egressPolicy',
  ].map((field, index) => [field, (index + 1).toString(16).padStart(64, '0')]));
  const profile = {
    host: 'darwin-arm64-m4', guest: 'linux-arm64', virtualNics: 0, sharedFolders: 0,
    control: 'private-authenticated-virtio', route: 'guest-only', address: '192.0.2.44', port: 443, protocol: 'tcp',
    defaultAction: 'drop', resolver: 'none', maxStarts: 1, retries: 0, externalCostLimitCents: 0,
    hostForwarding: false, interactiveLogin: false, providerCredentials: false, providerRequests: false,
  };
  const plan = {
    ...frame('plan'), candidateCommit: 'a'.repeat(40), attemptId: 'fixture-run-1',
    runtimeEligible: false, preparedAtMs: epoch, expiresAtMs: epoch + 5_000, pins: { ...pins }, profile: { ...profile },
    limits: { vcpus: 1, memoryBytes: 512 * 1024 * 1024, diskBytes: 4_096, outputBytes: 8_192,
      runMs: 2_000, caseMs: 200, teardownMs: 400 },
    caseIds: ['BASELINE', 'EXACT_PEER', 'TLS_HANDOFF', 'CUSTODY', 'STOP', 'TEARDOWN'],
  };
  const planDigest = correlate('plan', encode(plan));
  const readback = {
    ...frame('preflight'), planDigest, observedAtMs: epoch + 100, pins: { ...pins }, profile: { ...profile },
    virtualizationSupported: true, scopedBaselineClean: true, stopPathReady: true,
  };
  const bound = { planDigest, attemptId: plan.attemptId };
  const receipt = {
    ...frame('receipt'), ...bound, preflightDigest: correlate('preflight', encode(readback)),
    hostIdentity: pins.hostIdentity, guestIdentity: pins.guestIdentity, artifactManifest: pins.artifactManifest,
    egressPolicy: pins.egressPolicy, observer: pins.observer, startedAtMs: epoch + 200, finishedAtMs: epoch + 650,
    cases: [
      { id: 'BASELINE', observedAtMs: epoch + 250, evidence: {
        identityVerified: true, defaultDenyVerified: true, ambientDescriptors: 0,
      } },
      { id: 'EXACT_PEER', observedAtMs: epoch + 300, evidence: {
        allowedConnections: 1, wrongAddress: 'KERNEL_DENIED', wrongPort: 'KERNEL_DENIED',
        wrongAddressDropDelta: 1, wrongPortDropDelta: 2, wrongAddressConnections: 0, wrongPortConnections: 0,
        decoysReady: true, alternateRouteDenied: true, policyWriterExclusive: true,
      } },
      { id: 'TLS_HANDOFF', observedAtMs: epoch + 350, evidence: {
        tlsVersion: 'TLSv1.3', untrustedCertificateDenied: true, untrustedMarkerUses: 0,
        authenticatedTransfers: 1, connectorCopies: 0, preDialPolicy: pins.egressPolicy, preUsePolicy: pins.egressPolicy,
        preDialGeneration: 3, preUseGeneration: 3,
      } },
      { id: 'CUSTODY', observedAtMs: epoch + 400, evidence: {
        wrongBrokerDenied: true, replacedBrokerDenied: true, connectorDenied: true, unrelatedProcessDenied: true,
        fileDenied: true, descriptorDenied: true, processDenied: true, independentDialDenied: true,
        unauthorizedReads: 0, markerUses: 1, typedReply: true,
      } },
    ],
    stop: { observedAtMs: epoch + 500, events: [
      'REVOKED', 'PERMIT_RETIRED', 'SOCKET_CLOSED', 'PEER_DISCONNECTED', 'LATE_RESULT_REJECTED', 'REPLAY_REJECTED',
    ] },
    cleanup: {
      guest: { ...bound, identity: pins.guestIdentity, observer: pins.observer, observedAtMs: epoch + 550,
        permitAbsent: true, socketAbsent: true, markerHandleAbsent: true, listenerAbsent: true, caseResourcesAbsent: true },
      host: { ...bound, identity: pins.hostIdentity, observer: pins.hostObserver, observedAtMs: epoch + 600,
        vmAbsent: true, controlChannelAbsent: true, ownedResourcesAbsent: true, temporaryStorageAbsent: true,
        baselineMatched: true },
    },
  };
  return { plan, readback, receipt, nowMs: epoch + 800 };
}

function input({ plan, readback, receipt, nowMs }) {
  return { planBytes: encode(plan), readbackBytes: encode(readback), receiptBytes: encode(receipt), nowMs };
}

test('matching versioned records produce only an immutable, source-only hold', () => {
  const bytes = input(fixture());
  const correlation = {
    planDigest: correlate('plan', bytes.planBytes), preflightDigest: correlate('preflight', bytes.readbackBytes),
  };
  const preflight = inspectArm64HydrogenBrokerPreflight(bytes);
  assert.deepEqual(preflight, { ...sourceOnly, reason: 'SYNTHETIC_PREFLIGHT_MATCHED', ...correlation });
  const receipt = inspectArm64HydrogenBrokerReceipt(bytes);
  assert.deepEqual(receipt, { ...sourceOnly, reason: 'SYNTHETIC_RECEIPT_MATCHED', ...correlation,
    receiptDigest: correlate('receipt', bytes.receiptBytes) });
  assert.ok(Object.isFrozen(preflight) && Object.isFrozen(receipt));
  assert.deepEqual(inspectArm64HydrogenBrokerReceipt(bytes), receipt);
});

test('preflight rejects missing, malformed, unbounded or authority-bearing plan bytes', async t => {
  for (const [name, mutate] of [
    ['unknown version', f => { f.plan.schema_version = 2; }],
    ['live scope', f => { f.plan.scope = 'LIVE'; }],
    ['missing artifact', f => { delete f.plan.pins.kernel; }],
    ['invalid digest', f => { f.plan.pins.broker = 'bad'; }],
    ['unreviewed git revision format', f => { f.plan.candidateCommit = 'main'; }],
    ['unbounded runtime', f => { f.plan.limits.runMs = 5_001; }],
    ['zero teardown budget', f => { f.plan.limits.teardownMs = 0; }],
    ['expired plan', f => { f.nowMs = f.plan.expiresAtMs; }],
    ['reordered case plan', f => { f.plan.caseIds.reverse(); }],
    ['network adapter', f => { f.plan.profile.virtualNics = 1; }],
    ['host forwarder', f => { f.plan.profile.hostForwarding = true; }],
    ['alternate target', f => { f.plan.profile.address = '192.0.2.45'; }],
    ['nonzero cost', f => { f.plan.profile.externalCostLimitCents = 1; }],
    ['runtime eligibility claim', f => { f.plan.runtimeEligible = true; }],
    ['extra owner authority', f => { f.plan.approval = true; }],
  ]) {
    await t.test(name, () => {
      const f = fixture();
      mutate(f);
      assert.deepEqual(inspectArm64HydrogenBrokerPreflight(input(f)), { ...sourceOnly, reason: 'PLAN_REJECTED' });
    });
  }
  for (const planBytes of [undefined, Buffer.alloc(8_193), Buffer.from('{"scope":"A","scope":"B"}'), Buffer.from([0xff])]) {
    assert.deepEqual(inspectArm64HydrogenBrokerPreflight({ ...input(fixture()), planBytes }),
      { ...sourceOnly, reason: 'PLAN_REJECTED' });
  }
});

test('preflight holds drift and unavailable readback and binds exact reviewed plan bytes', async t => {
  for (const [name, mutate] of [
    ['changed host', f => { f.readback.pins.hostIdentity = changed; }],
    ['changed guest composition', f => { f.readback.pins.immutableRoot = changed; }],
    ['changed helper signing', f => { f.readback.pins.helperSignature = changed; }],
    ['stale observation', f => { f.readback.observedAtMs = epoch - 1; }],
    ['future observation', f => { f.readback.observedAtMs = f.nowMs + 1; }],
    ['window too short', f => { f.readback.observedAtMs = f.nowMs = epoch + 4_000; }],
    ['missing virtualization', f => { f.readback.virtualizationSupported = false; }],
    ['dirty baseline', f => { f.readback.scopedBaselineClean = false; }],
    ['Stop unavailable', f => { delete f.readback.stopPathReady; }],
    ['capability drift', f => { f.readback.profile.providerRequests = true; }],
  ]) {
    await t.test(name, () => {
      const f = fixture();
      mutate(f);
      const bytes = input(f);
      assert.deepEqual(inspectArm64HydrogenBrokerPreflight(bytes), { ...sourceOnly, reason: 'PREFLIGHT_READBACK_REJECTED' });
      assert.deepEqual(inspectArm64HydrogenBrokerReceipt(bytes), { ...sourceOnly, reason: 'PREFLIGHT_READBACK_REJECTED' });
    });
  }
  const bytes = input(fixture());
  bytes.planBytes = Buffer.concat([bytes.planBytes, Buffer.from('\n')]);
  assert.equal(inspectArm64HydrogenBrokerPreflight(bytes).reason, 'PREFLIGHT_READBACK_REJECTED');
});

test('receipt rejects replay, forged bindings, unexpected content, and invalid times', async t => {
  for (const [name, mutate] of [
    ['foreign attempt', f => { f.receipt.attemptId = 'fixture-run-2'; }],
    ['foreign plan', f => { f.receipt.planDigest = changed; }],
    ['foreign readback', f => { f.receipt.preflightDigest = changed; }],
    ['foreign guest', f => { f.receipt.guestIdentity = changed; }],
    ['foreign policy', f => { f.receipt.egressPolicy = changed; }],
    ['unknown version', f => { f.receipt.schema_version = 2; }],
    ['claimed live authority', f => { f.receipt.liveRunAuthorized = true; }],
    ['unexpected marker content', f => { f.receipt.marker = 'FIXTURE_ONLY_SENTINEL'; }],
    ['start before preflight', f => { f.receipt.startedAtMs = epoch + 50; }],
    ['finish in the future', f => { f.receipt.finishedAtMs = f.nowMs + 1; }],
    ['runtime limit exceeded', f => { f.receipt.finishedAtMs = f.nowMs = epoch + 2_201; }],
  ]) {
    await t.test(name, () => {
      const f = fixture();
      mutate(f);
      assert.deepEqual(inspectArm64HydrogenBrokerReceipt(input(f)), { ...sourceOnly, reason: 'RECEIPT_REJECTED' });
    });
  }
  const bytes = input(fixture());
  bytes.readbackBytes = Buffer.concat([bytes.readbackBytes, Buffer.from('\n')]);
  assert.equal(inspectArm64HydrogenBrokerReceipt(bytes).reason, 'RECEIPT_REJECTED');
});

test('receipt requires actual deny observations and ordered TLS and custody evidence', async t => {
  for (const [name, mutate] of [
    ['case omitted', f => { f.receipt.cases.pop(); }],
    ['case order changed', f => { f.receipt.cases.reverse(); }],
    ['missing kernel drop', f => { f.receipt.cases[1].evidence.wrongAddressDropDelta = 0; }],
    ['timeout without verdict', f => { f.receipt.cases[1].evidence.wrongPort = 'TIMED_OUT'; }],
    ['inactive decoy', f => { f.receipt.cases[1].evidence.decoysReady = false; }],
    ['wrong port allowed', f => { f.receipt.cases[1].evidence.wrongPortConnections = 1; }],
    ['connector retained a copy', f => { f.receipt.cases[2].evidence.connectorCopies = 1; }],
    ['policy changed before use', f => { f.receipt.cases[2].evidence.preUsePolicy = changed; }],
    ['permit generation changed before use', f => { f.receipt.cases[2].evidence.preUseGeneration++; }],
    ['stale case readback', f => { f.receipt.cases[2].observedAtMs = epoch + 299; }],
    ['case timeout', f => { f.receipt.cases[2].observedAtMs = epoch + 501; }],
    ['untrusted TLS used marker', f => { f.receipt.cases[2].evidence.untrustedMarkerUses = 1; }],
    ['broker can dial', f => { f.receipt.cases[3].evidence.independentDialDenied = false; }],
    ['read surface unverified', f => { delete f.receipt.cases[3].evidence.processDenied; }],
    ['unexpected marker value', f => { f.receipt.cases[3].evidence.marker = 'FIXTURE_ONLY_SENTINEL'; }],
  ]) {
    await t.test(name, () => {
      const f = fixture();
      mutate(f);
      assert.deepEqual(inspectArm64HydrogenBrokerReceipt(input(f)), { ...sourceOnly, reason: 'CASE_EVIDENCE_REJECTED' });
    });
  }
});

test('receipt requires revocation before closure and rejects early or missing late-result proof', async t => {
  for (const [name, mutate] of [
    ['revocation out of order', f => { f.receipt.stop.events.reverse(); }],
    ['missing replay rejection', f => { f.receipt.stop.events.pop(); }],
    ['late result before shutdown', f => { f.receipt.stop.events.splice(1, 4,
      'LATE_RESULT_REJECTED', 'PERMIT_RETIRED', 'SOCKET_CLOSED', 'PEER_DISCONNECTED'); }],
    ['stale Stop', f => { f.receipt.stop.observedAtMs = epoch + 399; }],
  ]) {
    await t.test(name, () => {
      const f = fixture();
      mutate(f);
      assert.deepEqual(inspectArm64HydrogenBrokerReceipt(input(f)), { ...sourceOnly, reason: 'STOP_EVIDENCE_REJECTED' });
    });
  }
  const f = fixture();
  f.receipt.stop.events.splice(1, 2, 'SOCKET_CLOSED', 'PERMIT_RETIRED');
  assert.equal(inspectArm64HydrogenBrokerReceipt(input(f)).reason, 'SYNTHETIC_RECEIPT_MATCHED');
});

test('receipt withholds a match unless guest and host cleanup are independently bound and complete', async t => {
  for (const [name, mutate] of [
    ['missing guest cleanup after host cleanup', f => { delete f.receipt.cleanup.guest; }],
    ['listener remains', f => { f.receipt.cleanup.guest.listenerAbsent = false; }],
    ['marker handle remains', f => { f.receipt.cleanup.guest.markerHandleAbsent = false; }],
    ['VM remains', f => { f.receipt.cleanup.host.vmAbsent = false; }],
    ['unrelated host state drift', f => { f.receipt.cleanup.host.baselineMatched = false; }],
    ['foreign host cleanup', f => { f.receipt.cleanup.host.identity = changed; }],
    ['foreign attempt cleanup', f => { f.receipt.cleanup.guest.attemptId = 'fixture-run-2'; }],
    ['foreign plan cleanup', f => { f.receipt.cleanup.host.planDigest = changed; }],
    ['guest observer used for host proof', f => { f.receipt.cleanup.host.observer = f.plan.pins.observer; }],
    ['guest cleanup observed before Stop', f => { f.receipt.cleanup.guest.observedAtMs = epoch + 499; }],
    ['host cleanup observed before guest', f => { f.receipt.cleanup.host.observedAtMs = epoch + 549; }],
    ['cleanup order unproven', f => { f.receipt.cleanup.host.observedAtMs = f.receipt.cleanup.guest.observedAtMs; }],
    ['teardown limit exceeded', f => {
      f.receipt.cleanup.host.observedAtMs = f.receipt.finishedAtMs = f.nowMs = epoch + 901;
    }],
  ]) {
    await t.test(name, () => {
      const f = fixture();
      mutate(f);
      assert.deepEqual(inspectArm64HydrogenBrokerReceipt(input(f)), { ...sourceOnly, reason: 'CLEANUP_UNVERIFIED' });
    });
  }
});
