import { readHydrogenApiReview } from './hydrogen-api-review.mjs';
import { createHydrogenOutboundFixture } from './hydrogen-outbound-fixture.mjs';
import { openHydrogenReservationFixture } from './hydrogen-reservation-fixture.mjs';

const exchangeDeadlineMs = 3000;

// The exchange is explicitly an in-process test port. This module has no
// HTTP client, DNS resolver, credential reader or dashboard entry point.
export function createHydrogenSenderFixture({
  directory, initialize = false, candidateCommit, observe, now = Date.now, exchangeFixture,
}) {
  if (typeof exchangeFixture !== 'function') throw new Error('An offline Hydrogen exchange is required.');
  const reservation = openHydrogenReservationFixture(directory, { initialize });
  let outbound;
  try {
    outbound = createHydrogenOutboundFixture({ candidateCommit, observe, now, reservation });
  } catch (error) {
    reservation.close();
    throw error;
  }
  const shutdown = new AbortController();
  let prepared;
  let closed = false;

  function prepare() {
    prepared = outbound.prepare();
    return prepared;
  }

  async function send(approval, signal) {
    const candidate = prepared;
    prepared = undefined;
    if (approval === null || typeof approval !== 'object' || Array.isArray(approval) ||
        Object.keys(approval).length !== 1 || !Object.hasOwn(approval, 'planDigest') ||
        typeof approval.planDigest !== 'string') {
      stop();
      throw new Error('Hydrogen sender accepts only a fixture approval digest.');
    }
    const bounded = AbortSignal.any([shutdown.signal, signal, AbortSignal.timeout(exchangeDeadlineMs)]);
    const receipt = outbound.reserve(approval.planDigest, bounded);
    if (receipt.status !== 'OFFLINE_RESERVATION_RECORDED' || receipt.executionPermitted !== false ||
        receipt.planDigest !== candidate?.digest) {
      throw new Error('The offline reservation was not recorded for this plan.');
    }

    let onAbort;
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(bounded.reason);
      bounded.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const exchange = Promise.resolve().then(() => {
        const dispatchedAt = now();
        if (!Number.isSafeInteger(dispatchedAt) || dispatchedAt < candidate.plan.evidence.observedAtMs ||
            dispatchedAt >= candidate.plan.expiresAtMs) {
          throw new Error('Hydrogen fixture plan expired before exchange.');
        }
        bounded.throwIfAborted();
        return exchangeFixture(candidate.plan.request, { signal: bounded });
      });
      const reply = await Promise.race([exchange, cancelled]);
      bounded.throwIfAborted();
      if (reply === null || typeof reply !== 'object' || Array.isArray(reply) ||
          Object.keys(reply).length !== 2 || !Object.hasOwn(reply, 'status') || !Object.hasOwn(reply, 'body')) {
        throw new Error('Unexpected offline Hydrogen response.');
      }
      const finding = readHydrogenApiReview(reply.status, reply.body);
      bounded.throwIfAborted();
      return Object.freeze({ ...receipt, finding });
    } finally {
      bounded.removeEventListener('abort', onAbort);
    }
  }

  function stop() {
    if (shutdown.signal.aborted) return;
    shutdown.abort();
    prepared = undefined;
    outbound.stop();
  }

  function close() {
    if (closed) return;
    closed = true;
    try {
      stop();
    } finally {
      reservation.close();
    }
  }

  return Object.freeze({ prepare, send, stop, close });
}
