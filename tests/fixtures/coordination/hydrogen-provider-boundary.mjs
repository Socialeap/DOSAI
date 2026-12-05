import { Buffer } from 'node:buffer';
import { parseStrictJsonBytes } from '../../../src/contracts/strict-json.ts';
import { hydrogenApiReviewRequest } from '../../../tools/local-coordination-pilot/hydrogen-api-review.mjs';

const hostname = 'generativelanguage.googleapis.com';
export const syntheticAddress = '192.0.2.44';
const requestFields = Object.freeze({
  ...hydrogenApiReviewRequest, origin: 'https://' + hostname, maxAttempts: 1, followRedirects: false,
});
const scopeFields = ['projectScope', 'keyScope', 'generation', 'brokerScope', 'accessGroupScope'];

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
  if (!exactKeys(approvedScope, scopeFields) || !scopeFields.every(field =>
    typeof approvedScope[field] === 'string' && /^[a-f0-9]{64}$/.test(approvedScope[field]))) {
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
      if (typeof peer?.close === 'function') await peer.close();
    }
  };
}
