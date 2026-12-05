import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  inspectArm64HydrogenBrokerPreflight, inspectArm64HydrogenBrokerReceipt,
} from '../../tools/local-coordination-pilot/m4-arm64-hydrogen-broker-contract.mjs';
import {
  inspectArm64HydrogenGuestImages, inspectArm64HydrogenGuestManifest,
} from '../../tools/local-coordination-pilot/m4-arm64-hydrogen-guest-manifest.mjs';
import { inspectArm64HydrogenGuestBuild } from '../../tools/local-coordination-pilot/m4-arm64-hydrogen-guest-build-manifest.mjs';
import { hydrogenSealedBuildSourceFixture } from '../fixtures/coordination/hydrogen-sealed-build-source.mjs';
import {
  hydrogenElfFixture, hydrogenKernelConfigFixture, newcFixture, squashfsFixture,
} from '../fixtures/coordination/hydrogen-guest-image-bytes.mjs';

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

const rawPin = bytes => ({ sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length });
const inventoryPin = bytes => ({ sha256: correlate('guest-inventory', bytes), sizeBytes: bytes.length });
const manifestHold = { ...sourceOnly, schema_id: `${ns}guest-manifest-result:1` };

function guestFixture() {
  const broker = fixture();
  const bootArgumentsBytes = Buffer.from('root=/dev/vda rootfstype=squashfs ro rdinit=/init');
  const kernelConfigurationBytes = Buffer.from('SYNTHETIC_KCONFIG_FIXTURE\n');
  broker.plan.pins.bootArguments = rawPin(bootArgumentsBytes).sha256;
  const components = { earlyInit: rawPin(Buffer.from('FIXTURE_INIT')) };
  for (const role of ['supervisor', 'connector', 'broker', 'responder', 'observer', 'watchdog', 'egressPolicy']) {
    components[role] = { sha256: broker.plan.pins[role], sizeBytes: 123 };
  }
  const images = Object.fromEntries(['kernel', 'initramfs', 'immutableRoot']
    .map(role => [role, { sha256: broker.plan.pins[role], sizeBytes: 2_048 }]));
  const manifest = {
    ...frame('guest-manifest'), candidateCommit: broker.plan.candidateCommit, architecture: 'arm64',
    bootProtocol: 'LINUX_DIRECT_BOOT', runtimeEligible: false, releaseStatus: 'COMPOSITION_DECLARED_UNVERIFIED',
    images, bootArguments: rawPin(bootArgumentsBytes), kernelConfiguration: rawPin(kernelConfigurationBytes),
    kernelProfile: { networkStack: 'guest-only', virtualNics: 0, moduleLoading: false,
      debugInterfaces: false, interactiveConsole: false },
    bootChain: { initramfsEntry: '/init', rootDevice: '/dev/vda', rootFilesystem: 'squashfs', rootReadOnly: true,
      rootEntry: '/sbin/dosai-hydrogen-supervisor', alternateInit: false, rescueShell: false, login: false },
    components,
  };
  const directory = path => ({ path, type: 'directory', mode: '0555', uid: 0, gid: 0, sha256: null, sizeBytes: 0 });
  const file = (path, component, mode = '0555') => ({
    path, type: 'file', mode, uid: 0, gid: 0, ...components[component],
  });
  const inventory = (role, entries) => ({
    ...frame('guest-inventory'), imageRole: role, imageSha256: images[role].sha256,
    imageSizeBytes: images[role].sizeBytes, entries,
  });
  return {
    broker, manifest, bootArgumentsBytes, kernelConfigurationBytes,
    initramfs: inventory('initramfs', [directory('/dev'), file('/init', 'earlyInit'), directory('/newroot'),
      directory('/proc'), directory('/sys')]),
    root: inventory('immutableRoot', [
      directory('/dev'), directory('/etc'), directory('/etc/dosai'),
      file('/etc/dosai/hydrogen-egress-policy.json', 'egressPolicy', '0444'),
      directory('/proc'), directory('/run'), directory('/sbin'),
      ...['broker', 'connector', 'observer', 'responder', 'supervisor', 'watchdog']
        .map(role => file(`/sbin/dosai-hydrogen-${role}`, role)), directory('/sys'),
    ]),
  };
}

function guestInput(f) {
  const initramfsInventoryBytes = encode(f.initramfs);
  const rootInventoryBytes = encode(f.root);
  f.manifest.inventoryPins = {
    initramfs: inventoryPin(initramfsInventoryBytes), immutableRoot: inventoryPin(rootInventoryBytes),
  };
  const manifestBytes = encode(f.manifest);
  f.broker.plan.pins.artifactManifest = correlate('guest-manifest', manifestBytes);
  f.broker.readback.pins = { ...f.broker.plan.pins };
  f.broker.readback.planDigest = correlate('plan', encode(f.broker.plan));
  return {
    planBytes: encode(f.broker.plan), readbackBytes: encode(f.broker.readback), nowMs: f.broker.nowMs,
    manifestBytes, initramfsInventoryBytes, rootInventoryBytes,
    bootArgumentsBytes: f.bootArgumentsBytes, kernelConfigurationBytes: f.kernelConfigurationBytes,
  };
}

test('manifest correlates the reviewed plan, boot bytes and inventories without granting authority', () => {
  const bytes = guestInput(guestFixture());
  const result = inspectArm64HydrogenGuestManifest(bytes);
  assert.deepEqual(result, {
    ...manifestHold, reason: 'SYNTHETIC_BOOT_COMPOSITION_MATCHED',
    planDigest: correlate('plan', bytes.planBytes), preflightDigest: correlate('preflight', bytes.readbackBytes),
    manifestDigest: correlate('guest-manifest', bytes.manifestBytes),
  });
  assert.ok(Object.isFrozen(result));
  assert.equal(inspectArm64HydrogenGuestManifest({ ...bytes, readbackBytes: undefined }).reason, 'PREFLIGHT_READBACK_REJECTED');
});

test('manifest rejects schema, artifact, profile, boot-chain, and runtime authority drift', async t => {
  for (const [name, mutate] of [
    ['unknown version', f => { f.manifest.schema_version = 2; }],
    ['outside synthetic scope', f => { f.manifest.scope = 'LIVE'; }],
    ['wrong revision', f => { f.manifest.candidateCommit = 'b'.repeat(40); }],
    ['wrong architecture', f => { f.manifest.architecture = 'amd64'; }],
    ['runtime eligible', f => { f.manifest.runtimeEligible = true; }],
    ['claimed verified release', f => { f.manifest.releaseStatus = 'VERIFIED'; }],
    ['missing kernel', f => { delete f.manifest.images.kernel; }],
    ['changed root image', f => { f.manifest.images.immutableRoot.sha256 = changed; }],
    ['nonpositive image size', f => { f.manifest.images.initramfs.sizeBytes = 0; }],
    ['changed broker pin', f => { f.manifest.components.broker.sha256 = changed; }],
    ['missing watchdog', f => { delete f.manifest.components.watchdog; }],
    ['virtual NIC', f => { f.manifest.kernelProfile.virtualNics = 1; }],
    ['debug enabled', f => { f.manifest.kernelProfile.debugInterfaces = true; }],
    ['interactive console', f => { f.manifest.kernelProfile.interactiveConsole = true; }],
    ['mutable root', f => { f.manifest.bootChain.rootReadOnly = false; }],
    ['alternate init', f => { f.manifest.bootChain.alternateInit = true; }],
    ['rescue shell', f => { f.manifest.bootChain.rescueShell = true; }],
  ]) {
    await t.test(name, () => {
      const f = guestFixture();
      mutate(f);
      const result = inspectArm64HydrogenGuestManifest(guestInput(f));
      assert.equal(result.reason, 'GUEST_MANIFEST_REJECTED');
      assert.equal(result.guestExecutionAuthorized, false);
      assert.equal(Object.hasOwn(result, 'manifestDigest'), false);
    });
  }
  const bytes = guestInput(guestFixture());
  for (const manifestBytes of [undefined, Buffer.alloc(8_193), Buffer.from('{"scope":"a","scope":"b"}'),
    Buffer.concat([bytes.manifestBytes, Buffer.from('\n')])]) {
    assert.equal(inspectArm64HydrogenGuestManifest({ ...bytes, manifestBytes }).reason, 'GUEST_MANIFEST_REJECTED');
  }
});

test('boot bytes must match reviewed pins and the fixed direct-boot command line', () => {
  const bytes = guestInput(guestFixture());
  assert.equal(inspectArm64HydrogenGuestManifest({
    ...bytes, kernelConfigurationBytes: Buffer.from('OTHER_FIXTURE'),
  }).reason, 'BOOT_BYTES_REJECTED');
  assert.equal(inspectArm64HydrogenGuestManifest({
    ...bytes, bootArgumentsBytes: undefined,
  }).reason, 'BOOT_BYTES_REJECTED');
  const f = guestFixture();
  f.bootArgumentsBytes = Buffer.concat([f.bootArgumentsBytes, Buffer.from(' init=/bin/sh')]);
  f.manifest.bootArguments = rawPin(f.bootArgumentsBytes);
  f.broker.plan.pins.bootArguments = f.manifest.bootArguments.sha256;
  assert.equal(inspectArm64HydrogenGuestManifest(guestInput(f)).reason, 'BOOT_BYTES_REJECTED');
});

test('boot composition requires exact inventories bound to their images and installed bytes', async t => {
  const earlyInit = f => f.initramfs.entries.find(entry => entry.path === '/init');
  const supervisor = f => f.root.entries.find(entry => entry.path === '/sbin/dosai-hydrogen-supervisor');
  const policy = f => f.root.entries.find(entry => entry.path === '/etc/dosai/hydrogen-egress-policy.json');
  for (const [name, mutate] of [
    ['inventory mapped to another image', f => { f.root.imageSha256 = changed; }],
    ['inventory image size changed', f => { f.initramfs.imageSizeBytes++; }],
    ['swapped inventory role', f => { f.initramfs.imageRole = 'immutableRoot'; }],
    ['early init digest changed', f => { earlyInit(f).sha256 = changed; }],
    ['supervisor size changed', f => { supervisor(f).sizeBytes++; }],
    ['missing early init', f => { f.initramfs.entries = f.initramfs.entries.filter(entry => entry.path !== '/init'); }],
    ['unexpected executable', f => { f.root.entries.push({ ...f.root.entries[1], path: '/bin/sh' }); }],
    ['nested traversal', f => { supervisor(f).path = '/sbin/../bin/init'; }],
    ['duplicate path', f => { supervisor(f).path = '/sbin/dosai-hydrogen-broker'; }],
    ['noncanonical order', f => { f.root.entries.reverse(); }],
    ['symlink in boot chain', f => { earlyInit(f).type = 'symlink'; }],
    ['non-root owner', f => { supervisor(f).uid = 1_001; }],
    ['writable policy', f => { policy(f).mode = '0644'; }],
    ['unapproved disposition', f => { supervisor(f).capabilities = ['net-admin']; }],
  ]) {
    await t.test(name, () => {
      const f = guestFixture();
      mutate(f);
      assert.equal(inspectArm64HydrogenGuestManifest(guestInput(f)).reason, 'BOOT_COMPOSITION_REJECTED');
    });
  }
  const bytes = guestInput(guestFixture());
  assert.equal(inspectArm64HydrogenGuestManifest({
    ...bytes, rootInventoryBytes: Buffer.concat([bytes.rootInventoryBytes, Buffer.from('\n')]),
  }).reason, 'BOOT_COMPOSITION_REJECTED');
});

function guestImagesFixture({ kernelConfig = hydrogenKernelConfigFixture(), editElf, kernelBytes } = {}) {
  const f = guestFixture();
  f.kernelConfigurationBytes = kernelConfig;
  f.manifest.kernelConfiguration = rawPin(kernelConfig);
  if (kernelBytes) {
    f.manifest.images.kernel = rawPin(kernelBytes);
    f.broker.plan.pins.kernel = f.manifest.images.kernel.sha256;
  }
  function imageEntries(inventory) {
    return inventory.entries.map(row => {
      if (row.type === 'directory') return row;
      const role = row.path === '/init' ? 'earlyInit' :
        row.path.startsWith('/etc/') ? 'egressPolicy' : row.path.split('-').at(-1);
      const marker = 'FIXTURE:' + row.path;
      const data = role === 'egressPolicy' ? Buffer.from(marker) : hydrogenElfFixture(marker);
      if (role !== 'egressPolicy') editElf?.(role, data);
      const pin = rawPin(data);
      Object.assign(row, pin);
      f.manifest.components[role] = pin;
      if (role !== 'earlyInit') f.broker.plan.pins[role] = pin.sha256;
      return { ...row, data };
    });
  }
  const initramfsBytes = newcFixture(imageEntries(f.initramfs));
  const rootFilesystemBytes = squashfsFixture(imageEntries(f.root), { compressed: true });
  for (const [inventory, image] of [[f.initramfs, initramfsBytes], [f.root, rootFilesystemBytes]]) {
    const pin = rawPin(image);
    inventory.imageSha256 = pin.sha256;
    inventory.imageSizeBytes = pin.sizeBytes;
    f.manifest.images[inventory.imageRole] = pin;
    f.broker.plan.pins[inventory.imageRole] = pin.sha256;
  }
  const bytes = guestInput(f);
  return { bytes, initramfsBytes, rootFilesystemBytes };
}

test('image inspection derives both inventories and holds when the supplied image bytes drift', () => {
  const { bytes, initramfsBytes, rootFilesystemBytes } = guestImagesFixture();
  const result = inspectArm64HydrogenGuestImages({ ...bytes, initramfsBytes, rootFilesystemBytes,
    initramfsInventoryBytes: undefined, rootInventoryBytes: undefined });
  assert.deepEqual(result, inspectArm64HydrogenGuestManifest(bytes));
  assert.equal(result.reason, 'SYNTHETIC_BOOT_COMPOSITION_MATCHED');
  assert.equal(result.guestExecutionAuthorized, false);

  const changedInitramfs = Buffer.from(initramfsBytes);
  const marker = changedInitramfs.indexOf('FIXTURE:/init');
  assert.notEqual(marker, -1);
  changedInitramfs[marker] ^= 1;
  assert.equal(inspectArm64HydrogenGuestImages({ ...bytes, initramfsBytes: changedInitramfs, rootFilesystemBytes }).reason,
    'BOOT_COMPOSITION_REJECTED');
  assert.equal(inspectArm64HydrogenGuestImages({ ...bytes, initramfsBytes }).reason, 'GUEST_IMAGE_REJECTED');
});

test('matching image and manifest digests cannot hide an unsafe kernel profile or embedded ELF', () => {
  const unsafeConfig = Buffer.from(hydrogenKernelConfigFixture().toString().replace('# CONFIG_MODULES is not set', 'CONFIG_MODULES=y'));
  const { bytes: configured, ...configuredImages } = guestImagesFixture({ kernelConfig: unsafeConfig });
  assert.equal(inspectArm64HydrogenGuestImages({ ...configured, ...configuredImages }).reason, 'KERNEL_PROFILE_REJECTED');

  for (const role of ['earlyInit', 'supervisor', 'connector', 'broker', 'responder', 'observer', 'watchdog']) {
    const { bytes: embedded, ...embeddedImages } = guestImagesFixture({ editElf(actualRole, data) {
      if (actualRole === role) data.writeUInt16LE(62, 18);
    } });
    assert.equal(inspectArm64HydrogenGuestManifest(embedded).reason, 'SYNTHETIC_BOOT_COMPOSITION_MATCHED');
    const result = inspectArm64HydrogenGuestImages({ ...embedded, ...embeddedImages });
    assert.equal(result.reason, 'GUEST_ELF_REJECTED', role);
    assert.equal(result.guestExecutionAuthorized, false);
  }
});

function guestBuildFixture(edits) {
  const kernelBytes = Buffer.from('FIXTURE_KERNEL_BYTES');
  const { bytes, ...images } = guestImagesFixture({ kernelBytes });
  const boot = JSON.parse(bytes.manifestBytes);
  const evidence = ['spdxSbom', 'licenseManifest', 'vulnerabilityDisposition'];
  const buffers = roles => Object.fromEntries(roles.map(role => [role, Buffer.from(`FIXTURE:${role}`)]));
  const pins = blobs => Object.fromEntries(Object.entries(blobs).map(([role, payload]) => [role, rawPin(payload)]));
  const inputBytes = {
    ...hydrogenSealedBuildSourceFixture({ candidateCommit: boot.candidateCommit, kernelVersion: '6.12.1',
      buildrootVersion: '2025.02.16' }, edits), builderImage: Buffer.from('FIXTURE:builderImage'),
  };
  const supplyChainBytes = buffers(evidence);
  const manifest = {
    ...frame('guest-build-manifest'), candidateCommit: boot.candidateCommit, planDigest: correlate('plan', bytes.planBytes),
    guestManifestDigest: correlate('guest-manifest', bytes.manifestBytes), buildAllowed: false, runtimeEligible: false,
    kernelVersion: '6.12.1',
    profile: { builderPlatform: 'linux-amd64', guestPlatform: 'linux-arm64', emulation: false, imagePullPolicy: 'never',
      buildrootVersion: '2025.02.16', toolchainProvider: 'source-built-musl',
      network: 'isolated-loopback', networkProbe: 'denied', sharedCaches: false,
      inputMounts: 'single-sealed-read-only', writer: 'exclusive', cleanWritableRoots: true },
    builders: ['BUILDER_A', 'BUILDER_B'].map(role => ({
      role, identity: Object.fromEntries(['host', 'instance', 'daemon', 'writer', 'writableDisk', 'writableLayer',
        'work', 'output', 'scratch', 'home'].map(key => [key, rawPin(Buffer.from(`${role}:${key}`)).sha256])),
    })),
    inputs: pins(inputBytes), supplyChain: pins(supplyChainBytes), outputs: {
      images: boot.images, components: boot.components, inventoryPins: boot.inventoryPins,
      bootArguments: boot.bootArguments, kernelConfiguration: boot.kernelConfiguration,
    },
  };
  const proof = manifest.builders.map(({ role, identity }) => ({
    ...frame('guest-build-provenance'), candidateCommit: manifest.candidateCommit,
    guestManifestDigest: manifest.guestManifestDigest, kernelVersion: manifest.kernelVersion, role, identity: { ...identity },
    profile: { ...manifest.profile }, inputs: structuredClone(manifest.inputs),
    supplyChain: structuredClone(manifest.supplyChain), outputs: structuredClone(manifest.outputs),
    buildObserved: false, signatureStatus: 'NOT_VERIFIED',
  }));
  return { guestInput: { ...bytes, ...images }, inputBytes, supplyChainBytes, kernelBytes, manifest, proof };
}

function guestBuildInput(f) {
  const buildManifestBytes = encode(f.manifest);
  const expectedBuildManifestDigest = correlate('guest-build-manifest', buildManifestBytes);
  return {
    ...f.guestInput, buildManifestBytes, expectedBuildManifestDigest, inputBytes: f.inputBytes,
    supplyChainBytes: f.supplyChainBytes, kernelBytes: f.kernelBytes,
    builderProvenanceBytes: f.proof.map(row => encode({ buildManifestDigest: expectedBuildManifestDigest, ...row })),
  };
}

test('build manifest and both provenance records correlate only synthetic bytes', () => {
  const input = guestBuildInput(guestBuildFixture());
  const result = inspectArm64HydrogenGuestBuild(input);
  assert.deepEqual(result, {
    ...inspectArm64HydrogenGuestImages(input), schema_id: `${ns}guest-build-result:1`,
    reason: 'SYNTHETIC_GUEST_BUILD_PROVENANCE_MATCHED', buildManifestDigest: input.expectedBuildManifestDigest,
    provenanceDigests: input.builderProvenanceBytes.map(bytes => correlate('guest-build-provenance', bytes)),
    buildAuthorized: false, provenanceAuthenticated: false, reproducibilityProven: false,
  });
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.provenanceDigests));
  assert.equal(result.status, 'HOLD');
  assert.equal(result.guestExecutionAuthorized, false);
  assert.equal(result.qualifyingBuilderReceiptsAdded, 0);
});

test('build manifest preserves the native builder, sealed mount and writer boundaries', async t => {
  for (const [name, mutate] of [
    ['wrong commit', f => { f.manifest.candidateCommit = 'c'.repeat(40); }],
    ['wrong preflight plan', f => { f.manifest.planDigest = changed; }],
    ['wrong guest manifest', f => { f.manifest.guestManifestDigest = changed; }],
    ['missing recipe', f => { delete f.manifest.inputs.buildRecipe; }],
    ['missing SBOM pin', f => { delete f.manifest.supplyChain.spdxSbom; }],
    ['wrong builder architecture', f => { f.manifest.profile.builderPlatform = 'linux-arm64'; }],
    ['unpinned Buildroot release', f => { f.manifest.profile.buildrootVersion = 'latest'; }],
    ['unpinned kernel patch', f => { f.manifest.kernelVersion = '6.12'; }],
    ['prebuilt toolchain provider', f => { f.manifest.profile.toolchainProvider = 'prebuilt'; }],
    ['emulated builder', f => { f.manifest.profile.emulation = true; }],
    ['reachable network', f => { f.manifest.profile.networkProbe = 'reachable'; }],
    ['extra input mount', f => { f.manifest.profile.inputMounts = 'multiple'; }],
    ['shared work mount', f => { f.manifest.builders[1].identity.work = f.manifest.builders[0].identity.output; }],
    ['same host', f => { f.manifest.builders[1].identity.host = f.manifest.builders[0].identity.host; }],
    ['same daemon', f => { f.manifest.builders[1].identity.daemon = f.manifest.builders[0].identity.daemon; }],
    ['same writer', f => { f.manifest.builders[1].identity.writer = f.manifest.builders[0].identity.writer; }],
    ['shared caches', f => { f.manifest.profile.sharedCaches = true; }],
    ['build authority', f => { f.manifest.buildAllowed = true; }],
    ['runtime authority', f => { f.manifest.runtimeEligible = true; }],
  ]) await t.test(name, () => {
    const f = guestBuildFixture();
    mutate(f);
    assert.equal(inspectArm64HydrogenGuestBuild(guestBuildInput(f)).reason, 'GUEST_BUILD_MANIFEST_REJECTED');
  });
  const bytes = guestBuildInput(guestBuildFixture());
  assert.equal(inspectArm64HydrogenGuestBuild({ ...bytes, expectedBuildManifestDigest: changed }).reason,
    'GUEST_BUILD_MANIFEST_REJECTED');
  assert.equal(inspectArm64HydrogenGuestBuild({ ...bytes, buildManifestBytes: Buffer.alloc(8_193) }).reason,
    'GUEST_BUILD_MANIFEST_REJECTED');
});

test('missing or changed material and output bytes hold the build check', async t => {
  for (const [name, reason, mutate] of [
    ['sealed source drift', 'GUEST_BUILD_INPUTS_REJECTED', f => { f.inputBytes.sealedSourceBundle[0] ^= 1; }],
    ['toolchain absent', 'GUEST_BUILD_INPUTS_REJECTED', f => { delete f.inputBytes.toolchainManifest; }],
    ['license drift', 'GUEST_BUILD_INPUTS_REJECTED', f => { f.supplyChainBytes.licenseManifest[0] ^= 1; }],
    ['raw kernel drift', 'GUEST_BUILD_OUTPUTS_REJECTED', f => { f.kernelBytes[0] ^= 1; }],
    ['output pin drift', 'GUEST_BUILD_OUTPUTS_REJECTED', f => { f.manifest.outputs.images.immutableRoot.sha256 = changed; }],
    ['inventory pin drift', 'GUEST_BUILD_OUTPUTS_REJECTED', f => { f.manifest.outputs.inventoryPins.initramfs.sha256 = changed; }],
    ['guest image absent', 'GUEST_IMAGE_REJECTED', f => { delete f.guestInput.rootFilesystemBytes; }],
  ]) await t.test(name, () => {
    const f = guestBuildFixture();
    mutate(f);
    assert.equal(inspectArm64HydrogenGuestBuild(guestBuildInput(f)).reason, reason);
  });
});

test('both provenance records must bind their builder, exact inputs and byte-identical outputs', async t => {
  for (const [name, mutate] of [
    ['missing second record', f => { f.proof.pop(); }],
    ['replayed first record', f => { f.proof[1] = f.proof[0]; }],
    ['foreign build manifest', f => { f.proof[1].buildManifestDigest = changed; }],
    ['kernel patch drift', f => { f.proof[1].kernelVersion = '6.12.2'; }],
    ['unbound output path', f => { f.proof[1].identity.output = changed; }],
    ['shared cache claim', f => { f.proof[1].profile.sharedCaches = true; }],
    ['builder input pin drift', f => { f.proof[0].inputs.externalParameters.sha256 = changed; }],
    ['root output differs', f => { f.proof[1].outputs.images.immutableRoot.sha256 = changed; }],
    ['SBOM differs', f => { f.proof[1].supplyChain.spdxSbom.sha256 = changed; }],
    ['claimed actual build', f => { f.proof[1].buildObserved = true; }],
    ['claimed signature validation', f => { f.proof[1].signatureStatus = 'VERIFIED'; }],
  ]) await t.test(name, () => {
    const f = guestBuildFixture();
    mutate(f);
    const result = inspectArm64HydrogenGuestBuild(guestBuildInput(f));
    assert.equal(result.reason, 'GUEST_BUILD_PROVENANCE_REJECTED');
    assert.equal(result.status, 'HOLD');
    assert.equal(result.qualifyingBuilderReceiptsAdded, 0);
  });
});

test('re-pinned recipes reject changes to build phases, deterministic inputs and the build boundary', async t => {
  for (const [name, edits] of [
    ['wrong source revision', { recipe(row) { row.candidateCommit = 'b'.repeat(40); } }],
    ['extra command', { recipe(row) { row.command = 'UNREVIEWED_FIXTURE'; } }],
    ['compilation before seal check', { recipe(row) { row.stages.reverse(); } }],
    ['environment inheritance', { recipe(row) { row.controls.inheritEnvironment = true; } }],
    ['mutable input mount', { recipe(row) { row.controls.inputMountMode = 'writable'; } }],
    ['shared writer', { recipe(row) { row.controls.writer = 'shared'; } }],
    ['implicit image pull', { recipe(row) { row.controls.imagePullPolicy = 'always'; } }],
    ['unreviewed environment path', { parameters(row) { row.path = '/other/bin'; } }],
    ['parallelism exceeds CPU bound', { parameters(row) { row.parallelism = row.cpuCount + 1; } }],
    ['privileged builder identity', { parameters(row) { row.uid = 0; } }],
    ['invalid Linux group ID', { parameters(row) { row.gid = 0xffffffff; } }],
    ['reproducibility disabled', { defconfig(text) { return text.replace('BR2_REPRODUCIBLE=y', 'BR2_REPRODUCIBLE=n'); } }],
    ['conflicting defconfig', { defconfig(text) { return text + '# BR2_aarch64 is not set\n'; } }],
  ]) await t.test(name, () => {
    const result = inspectArm64HydrogenGuestBuild(guestBuildInput(guestBuildFixture(edits)));
    assert.equal(result.reason, 'GUEST_BUILD_RECIPE_REJECTED');
    assert.equal(result.buildAuthorized, false);
  });
});

test('re-pinned sealed source rejects member drift, archive ambiguity and a detached recipe', async t => {
  for (const [name, edits] of [
    ['wrong source lock revision', { sourceLock(lock) { lock.candidateCommit = 'b'.repeat(40); } }],
    ['member digest differs', { sourceLock(lock) { lock.members[4].sha256 = changed; } }],
    ['missing source member', { members(rows) { rows.pop(); } }],
    ['duplicate source member', { members(rows) { rows.push(rows.at(-1)); } }],
    ['different member order', { members(rows) { rows.reverse(); } }],
    ['traversing path', { members(rows) { rows[5].path = 'sources/../guest-source.tar'; } }],
    ['link instead of regular data', { members(rows) { rows[5].type = '2'; } }],
    ['sealed recipe differs from pinned recipe', { members(rows) {
      rows[3].data = Buffer.concat([rows[3].data, Buffer.from('\n')]);
    } }],
    ['bad USTAR checksum', { tar(bytes) { bytes[153] ^= 1; } }],
    ['hidden payload after archive end', { tar(bytes) { bytes[bytes.length - 1] = 1; } }],
    ['missing archive trailer block', { tarBytes(bytes) { return bytes.subarray(0, -512); } }],
    ['decoder output limit exceeded', { tarBytes(bytes) { return Buffer.concat([bytes, Buffer.alloc(16 * 1024 * 1024)]); } }],
  ]) await t.test(name, () => {
    const result = inspectArm64HydrogenGuestBuild(guestBuildInput(guestBuildFixture(edits)));
    assert.equal(result.reason, 'GUEST_SEALED_SOURCE_REJECTED');
    assert.equal(result.qualifyingBuilderReceiptsAdded, 0);
  });
});
