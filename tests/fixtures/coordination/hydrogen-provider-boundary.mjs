import { Buffer } from 'node:buffer';
import { parseStrictJsonBytes } from '../../../src/contracts/strict-json.ts';
import { hydrogenApiReviewRequest } from '../../../tools/local-coordination-pilot/hydrogen-api-review.mjs';

const hostname = 'generativelanguage.googleapis.com';
export const syntheticAddress = '192.0.2.44';
const requestFields = Object.freeze({
  ...hydrogenApiReviewRequest, origin: 'https://' + hostname, maxAttempts: 1, followRedirects: false,
});
const scopeFields = ['projectScope', 'keyScope', 'generation', 'brokerScope', 'accessGroupScope'];
const guestFields = ['attemptScope', 'capsuleScope', 'supervisorScope', 'policyScope'];

function validDigest(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function exactKeys(record, names) {
  return record !== null && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).length === names.length && names.every(name => Object.hasOwn(record, name));
}

function read(bytes, names) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 2048) {
    throw new Error('Hydrogen boundary observation rejected.');
  }
  const record = parseStrictJsonBytes(bytes);
  if (!exactKeys(record, names)) throw new Error('Hydrogen boundary observation rejected.');
  return record;
}

function fresh(now, observedAt, expiresAt, lifetime) {
  return [now, observedAt, expiresAt].every(Number.isSafeInteger) &&
    observedAt >= 0 && observedAt <= now && now < expiresAt && expiresAt - observedAt <= lifetime;
}

// Data-only specification fixture. The address is from TEST-NET-1. Every
// operation is supplied by the test. The custody port accepts a typed use and
// returns a synthetic reply, with no value retrieval API.
export function createHydrogenBoundaryExchangeFixture({
  approvedScope, now, observeDestination, connectFixturePeer, observeCustody, useFixtureCredential,
}) {
  if (!exactKeys(approvedScope, scopeFields) || !scopeFields.every(field => validDigest(approvedScope[field]))) {
    throw new Error('Hydrogen approved custody scope rejected.');
  }
  const scope = Object.freeze({ ...approvedScope });
  let used = false;
  return async (request, { signal }) => {
    if (used) throw new Error('Hydrogen boundary fixture already used.');
    used = true;
    signal.throwIfAborted();
    if (!exactKeys(request, Object.keys(requestFields)) ||
        !Object.entries(requestFields).every(([name, value]) => request[name] === value)) {
      throw new Error('Hydrogen request scope rejected.');
    }

    const destination = read(await observeDestination(hostname, signal),
      ['hostname', 'family', 'address', 'observedAtMs', 'expiresAtMs']);
    signal.throwIfAborted();
    const destinationFresh = at => fresh(at, destination.observedAtMs, destination.expiresAtMs, 10_000);
    if (destination.hostname !== hostname || destination.family !== 4 ||
        destination.address !== syntheticAddress || !destinationFresh(now())) {
      throw new Error('Hydrogen destination rejected.');
    }
    const endpoint = Object.freeze({ address: destination.address, port: 443, serverName: hostname });
    const peer = await connectFixturePeer(endpoint, signal);
    let closing;
    const closePeer = () => {
      closing ??= Promise.resolve().then(() => {
        if (typeof peer?.close === 'function') return peer.close();
      });
      return closing;
    };
    const onStop = () => { void closePeer().catch(() => {}); };
    signal.addEventListener('abort', onStop, { once: true });
    const peerMatches = () =>
      exactKeys(peer, ['address', 'port', 'serverName', 'tlsVersion', 'trustVerified', 'direct', 'close']) &&
      peer.address === endpoint.address && peer.port === endpoint.port && peer.serverName === hostname &&
      peer.tlsVersion === 'TLSv1.3' && peer.trustVerified === true && peer.direct === true &&
      typeof peer.close === 'function';
    try {
      signal.throwIfAborted();
      if (!peerMatches() || !destinationFresh(now())) {
        throw new Error('Hydrogen TLS peer rejected.');
      }
      const custody = read(await observeCustody(signal), [
        ...scopeFields, 'keyProjectScope', 'restrictedServices', 'enrollmentBound',
        'synchronizable', 'available', 'observedAtMs', 'expiresAtMs',
      ]);
      signal.throwIfAborted();
      const at = now();
      if (!scopeFields.every(field => custody[field] === scope[field]) ||
          custody.keyProjectScope !== scope.projectScope ||
          !Array.isArray(custody.restrictedServices) || custody.restrictedServices.length !== 1 ||
          custody.restrictedServices[0] !== hostname || custody.enrollmentBound !== true ||
          custody.synchronizable !== false || custody.available !== true ||
          !fresh(at, custody.observedAtMs, custody.expiresAtMs, 60_000)) {
        throw new Error('Hydrogen credential custody rejected.');
      }
      if (!peerMatches() || !destinationFresh(at)) throw new Error('Hydrogen TLS peer rejected.');

      const reply = await useFixtureCredential(peer, Object.freeze({ request, endpoint, scope }), signal);
      signal.throwIfAborted();
      return reply;
    } finally {
      signal.removeEventListener('abort', onStop);
      await closePeer();
    }
  };
}

// The ARM64 adapter consumes synthetic readbacks only. Every port is supplied
// by the test and no port can return a credential value.
export function createArm64HydrogenBrokerFixture({
  approvedGuest, observePolicy, observeBroker, retirePermit, observeCleanup, ...ports
}) {
  if (!exactKeys(approvedGuest, [...guestFields, 'brokerUid']) ||
      !guestFields.every(field => validDigest(approvedGuest[field])) ||
      !Number.isSafeInteger(approvedGuest.brokerUid) || approvedGuest.brokerUid <= 0 ||
      approvedGuest.brokerUid >= 4_294_967_295) {
    throw new Error('ARM64 Hydrogen approved guest rejected.');
  }
  const guest = Object.freeze({ ...approvedGuest });
  const brokerScope = ports.approvedScope?.brokerScope;
  const matchesGuest = observation => guestFields.every(field => observation[field] === guest[field]);
  let endpoint;
  let initialPolicy;
  let policyRequested = false;
  let used = false;
  let retirement;

  function retire() {
    retirement ??= Promise.resolve().then(async () => {
      const requestedAt = ports.now();
      await retirePermit(guest);
      return requestedAt;
    });
    return retirement;
  }

  async function readPolicy(signal) {
    const policy = read(await observePolicy(guest, signal), [
      ...guestFields, 'platform', 'defaultAction', 'soleEgress', 'exclusiveWriter',
      'allow', 'observedAtMs', 'expiresAtMs',
    ]);
    signal.throwIfAborted();
    const rule = Array.isArray(policy.allow) && policy.allow.length === 1 ? policy.allow[0] : null;
    if (!matchesGuest(policy) || policy.platform !== 'linux-arm64' || policy.defaultAction !== 'drop' ||
        policy.soleEgress !== true || policy.exclusiveWriter !== true ||
        !exactKeys(rule, ['family', 'protocol', 'address', 'port']) ||
        rule.family !== 4 || rule.protocol !== 'tcp' || rule.address !== endpoint.address || rule.port !== endpoint.port ||
        !fresh(ports.now(), policy.observedAtMs, policy.expiresAtMs, 10_000) ||
        (initialPolicy && (policy.expiresAtMs !== initialPolicy.expiresAtMs ||
          policy.observedAtMs < initialPolicy.observedAtMs))) {
      throw new Error('ARM64 Hydrogen egress policy rejected.');
    }
    return policy;
  }

  const exchange = createHydrogenBoundaryExchangeFixture({
    ...ports,
    async connectFixturePeer(target, signal) {
      signal.throwIfAborted();
      endpoint = target;
      policyRequested = true;
      initialPolicy = await readPolicy(signal);
      signal.throwIfAborted();
      return ports.connectFixturePeer(target, signal);
    },
    async observeCustody(signal) {
      const broker = read(await observeBroker(guest, signal), [
        ...guestFields, 'brokerScope', 'brokerUid', 'authenticatedHandoff', 'connectorReleased',
        'independentDialDenied', 'otherReadersDenied', 'observedAtMs', 'expiresAtMs',
      ]);
      signal.throwIfAborted();
      const brokerFresh = () => fresh(ports.now(), broker.observedAtMs, broker.expiresAtMs, 10_000);
      if (!matchesGuest(broker) || broker.brokerScope !== brokerScope || broker.brokerUid !== guest.brokerUid ||
          broker.authenticatedHandoff !== true || broker.connectorReleased !== true ||
          broker.independentDialDenied !== true || broker.otherReadersDenied !== true || !brokerFresh()) {
        throw new Error('ARM64 Hydrogen broker custody rejected.');
      }
      const custody = await ports.observeCustody(signal);
      signal.throwIfAborted();
      await readPolicy(signal);
      if (!brokerFresh()) {
        throw new Error('ARM64 Hydrogen broker custody rejected.');
      }
      return custody;
    },
  });

  return async (request, { signal }) => {
    if (used) throw new Error('ARM64 Hydrogen broker fixture already used.');
    used = true;
    const onStop = () => {
      if (policyRequested) void retire().catch(() => {});
    };
    signal.addEventListener('abort', onStop, { once: true });
    let reply;
    try {
      reply = await exchange(request, { signal });
      if (!fresh(ports.now(), initialPolicy.observedAtMs, initialPolicy.expiresAtMs, 10_000)) {
        throw new Error('ARM64 Hydrogen egress policy rejected.');
      }
    } finally {
      signal.removeEventListener('abort', onStop);
      if (policyRequested) {
        try {
          const requestedAt = await retire();
          const cleanup = read(await observeCleanup(guest), [
            ...guestFields, 'observedAtMs', 'permitAbsent', 'socketAbsent',
            'credentialHandleAbsent', 'capsuleAbsent',
          ]);
          const at = ports.now();
          if (!matchesGuest(cleanup) || ![requestedAt, cleanup.observedAtMs, at].every(Number.isSafeInteger) ||
              requestedAt < 0 || cleanup.observedAtMs < requestedAt || cleanup.observedAtMs > at ||
              cleanup.permitAbsent !== true || cleanup.socketAbsent !== true ||
              cleanup.credentialHandleAbsent !== true || cleanup.capsuleAbsent !== true) {
            throw new Error('Incomplete cleanup observation.');
          }
        } catch {
          throw new Error('ARM64 Hydrogen cleanup unverified.');
        }
      }
    }
    signal.throwIfAborted();
    return reply;
  };
}
