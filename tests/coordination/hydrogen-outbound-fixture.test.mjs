import assert from 'node:assert/strict';
import test from 'node:test';
import { createHydrogenOutboundFixture } from '../../tools/local-coordination-pilot/hydrogen-outbound-fixture.mjs';
import { hydrogenApiReviewRequest } from '../../tools/local-coordination-pilot/hydrogen-api-review.mjs';

const epoch = 1_800_000_000_000;
const candidateCommit = 'a'.repeat(40);
const service = 'generativelanguage.googleapis.com';

function evidence() {
  return {
    mode: 'offline-fixture', observedAtMs: epoch,
    google: {
      projectScope: 'b'.repeat(64), keyScope: 'c'.repeat(64), keyProjectScope: 'b'.repeat(64),
      restrictedService: service, model: 'gemini-4-hydrogen', tier: 'free',
      billingLinked: false, quotaAvailable: true,
    },
    codex: { profileScope: 'd'.repeat(64), includedAllowanceAvailable: true, paidFallbackPossible: false },
  };
}

function makeFixture(record = evidence()) {
  let time = epoch;
  const fixture = createHydrogenOutboundFixture({
    candidateCommit, observe: () => Buffer.from(JSON.stringify(record)), now: () => time,
  });
  return { fixture, record, setTime(value) { time = value; } };
}

test('binds one mock reservation to the exact synthetic request, executable candidate and scope', () => {
  const { fixture, record } = makeFixture();
  const { plan, digest } = fixture.prepare();
  assert.equal(plan.mode, 'offline-fixture');
  assert.equal(plan.candidateCommit, candidateCommit);
  assert.equal(plan.externalCostLimitCents, 0);
  assert.equal(plan.expiresAtMs, epoch + 60_000);
  assert.deepEqual(plan.request, {
    ...hydrogenApiReviewRequest, origin: 'https://' + service, maxAttempts: 1, followRedirects: false,
  });
  assert.equal(plan.evidence.projectScope, record.google.projectScope);
  assert.equal(plan.evidence.keyScope, record.google.keyScope);
  assert.equal(plan.evidence.codexProfileScope, record.codex.profileScope);
  assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.request) && Object.isFrozen(plan.evidence));
  const signal = new AbortController().signal;
  assert.deepEqual(fixture.reserve(digest, signal), {
    status: 'OFFLINE_RESERVATION_VERIFIED', planDigest: digest, executionPermitted: false,
  });
  assert.throws(() => fixture.reserve(digest, signal), /missing or mismatched/);
  assert.throws(() => fixture.prepare(), /already used/);
});

test('rejects paid or unverified scopes, mismatched project keys, and raw secret fields', () => {
  for (const change of [
    record => { record.mode = 'live'; },
    record => { record.google.tier = 'paid'; },
    record => { record.google.billingLinked = true; },
    record => { record.google.quotaAvailable = false; },
    record => { record.google.restrictedService = 'aiplatform.googleapis.com'; },
    record => { record.google.model = 'different-model'; },
    record => { record.google.keyProjectScope = 'e'.repeat(64); },
    record => { record.google.keyValue = 'synthetic-unexpected-field'; },
    record => { record.codex.includedAllowanceAvailable = false; },
    record => { record.codex.paidFallbackPossible = true; },
    record => { delete record.codex.paidFallbackPossible; },
  ]) {
    const { fixture, record } = makeFixture();
    change(record);
    assert.throws(() => fixture.prepare(), /rejected|invalid/);
  }
});

test('cannot reserve from digest drift, another attempt, or evidence that aged out', () => {
  for (const change of [
    ({ record }) => { record.google.keyScope = 'e'.repeat(64); },
    ({ record }) => { record.codex.profileScope = 'e'.repeat(64); },
    ({ record }) => { record.google.quotaAvailable = false; },
    ({ record }) => { record.codex.paidFallbackPossible = true; },
    ({ setTime }) => { setTime(epoch + 60_000); },
  ]) {
    const state = makeFixture();
    const { digest } = state.fixture.prepare();
    change(state);
    const signal = new AbortController().signal;
    assert.throws(() => state.fixture.reserve(digest, signal), /changed|rejected|stale/);
    assert.throws(() => state.fixture.reserve(digest, signal), /missing or mismatched/);
  }
  const { fixture: first } = makeFixture();
  const { fixture: second } = makeFixture();
  const original = first.prepare();
  const fresh = second.prepare();
  assert.notEqual(original.digest, fresh.digest);
  assert.throws(() => second.reserve(original.digest, new AbortController().signal), /mismatched/);
});

test('Stop or cancellation invalidates the mock reservation before and during readback', () => {
  const { fixture } = makeFixture();
  const { digest } = fixture.prepare();
  fixture.stop();
  assert.throws(() => fixture.reserve(digest, new AbortController().signal), /missing or mismatched/);

  const controller = new AbortController();
  let observations = 0;
  const rechecked = createHydrogenOutboundFixture({
    candidateCommit, now: () => epoch,
    observe() {
      if (++observations === 2) controller.abort();
      return Buffer.from(JSON.stringify(evidence()));
    },
  });
  const approved = rechecked.prepare();
  assert.throws(() => rechecked.reserve(approved.digest, controller.signal), { name: 'AbortError' });
  assert.throws(() => rechecked.reserve(approved.digest, new AbortController().signal), /missing or mismatched/);
});
