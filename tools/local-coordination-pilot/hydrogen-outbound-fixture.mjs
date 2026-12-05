import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { parseStrictJsonBytes } from '../../src/contracts/strict-json.ts';
import { hydrogenApiReviewRequest } from './hydrogen-api-review.mjs';

const hostname = 'generativelanguage.googleapis.com';
const evidenceLifetimeMs = 60_000;
const digestPattern = /^[a-f0-9]{64}$/;

const request = Object.freeze({
  ...hydrogenApiReviewRequest,
  origin: 'https://' + hostname,
  maxAttempts: 1,
  followRedirects: false,
});

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function hash(label, value) {
  return createHash('sha256').update(label + '\0').update(JSON.stringify(value)).digest('hex');
}

function readEvidence(bytes, nowMs) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 4096) {
    throw new Error('Hydrogen offline evidence missing or oversized.');
  }
  const record = parseStrictJsonBytes(bytes);
  if (!exactKeys(record, ['mode', 'observedAtMs', 'google', 'codex']) || record.mode !== 'offline-fixture' ||
      !Number.isSafeInteger(record.observedAtMs) || !Number.isSafeInteger(nowMs) ||
      record.observedAtMs > nowMs || record.observedAtMs <= nowMs - evidenceLifetimeMs) {
    throw new Error('Hydrogen offline evidence invalid or stale.');
  }
  const { google, codex } = record;
  if (!exactKeys(google, [
    'projectScope', 'keyScope', 'keyProjectScope', 'restrictedService', 'model', 'tier', 'billingLinked', 'quotaAvailable',
  ]) || ![google.projectScope, google.keyScope].every(value => typeof value === 'string' && digestPattern.test(value)) ||
      google.keyProjectScope !== google.projectScope || google.restrictedService !== hostname ||
      google.model !== 'gemini-4-hydrogen' || google.tier !== 'free' ||
      google.billingLinked !== false || google.quotaAvailable !== true) {
    throw new Error('Hydrogen project, key scope or zero-cost evidence rejected.');
  }
  if (!exactKeys(codex, ['profileScope', 'includedAllowanceAvailable', 'paidFallbackPossible']) ||
      typeof codex.profileScope !== 'string' || !digestPattern.test(codex.profileScope) ||
      codex.includedAllowanceAvailable !== true || codex.paidFallbackPossible !== false) {
    throw new Error('Codex zero-cost evidence rejected.');
  }
  return Object.freeze({
    observedAtMs: record.observedAtMs,
    projectScope: google.projectScope,
    keyScope: google.keyScope,
    codexProfileScope: codex.profileScope,
  });
}

// Models one offline reservation. No port can send a request or supply a key.
// The approved digest is synthetic input and does not represent owner authority.
export function createHydrogenOutboundFixture({ candidateCommit, observe, now = Date.now, reservation }) {
  if (typeof candidateCommit !== 'string' || !/^[a-f0-9]{40}$/.test(candidateCommit) ||
      typeof observe !== 'function' || typeof now !== 'function') {
    throw new Error('Expected a pinned commit and an offline evidence source.');
  }
  if (reservation !== undefined &&
      (typeof reservation?.reserve !== 'function' || typeof reservation?.stop !== 'function')) {
    throw new Error('Expected a Hydrogen offline reservation store.');
  }
  let prepared;
  let started = false;
  let stopped = false;

  function prepare() {
    if (started || stopped) throw new Error('Hydrogen fixture already used.');
    started = true;
    const evidence = readEvidence(observe(), now());
    if (stopped) throw new Error('Hydrogen fixture stopped.');
    const plan = Object.freeze({
      version: 1, mode: 'offline-fixture', attemptId: randomUUID(), candidateCommit, request, evidence,
      expiresAtMs: evidence.observedAtMs + evidenceLifetimeMs,
      externalCostLimitCents: 0,
    });
    prepared = Object.freeze({ plan, digest: hash('DOSAI:HYDROGEN_OUTBOUND_FIXTURE:PLAN:1', plan) });
    return prepared;
  }

  function reserve(approvedDigest, signal) {
    const approval = prepared;
    prepared = undefined;
    signal.throwIfAborted();
    if (!approval || stopped || approval.digest !== approvedDigest) {
      throw new Error('Hydrogen fixture approval missing or mismatched.');
    }
    const evidence = readEvidence(observe(), now());
    if (stopped || !Object.keys(evidence).every(key => evidence[key] === approval.plan.evidence[key])) {
      throw new Error('Hydrogen fixture evidence changed before reservation.');
    }
    signal.throwIfAborted();
    if (reservation && reservation.reserve(approval.digest) !== true) {
      throw new Error('Hydrogen offline reservation already closed.');
    }
    signal.throwIfAborted();
    if (stopped) throw new Error('Hydrogen fixture stopped.');
    return Object.freeze({
      status: reservation ? 'OFFLINE_RESERVATION_RECORDED' : 'OFFLINE_RESERVATION_VERIFIED',
      planDigest: approval.digest, executionPermitted: false,
    });
  }

  function stop() {
    stopped = true;
    prepared = undefined;
    reservation?.stop();
  }

  return Object.freeze({ prepare, reserve, stop });
}
