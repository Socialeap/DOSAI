import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createHydrogenSenderFixture } from '../../tools/local-coordination-pilot/hydrogen-sender-fixture.mjs';
import {
  createArm64HydrogenBrokerFixture, createHydrogenBoundaryExchangeFixture, syntheticAddress,
} from '../fixtures/coordination/hydrogen-provider-boundary.mjs';

const epoch = 1_800_000_000_000;
const hostname = 'generativelanguage.googleapis.com';
const scope = Object.freeze({
  projectScope: 'a'.repeat(64), keyScope: 'b'.repeat(64), generation: 'c'.repeat(64),
  brokerScope: 'd'.repeat(64), accessGroupScope: 'e'.repeat(64),
});
const endpoint = { address: syntheticAddress, port: 443, serverName: hostname };
const response = () => ({
  status: 200,
  body: Buffer.from(JSON.stringify({
    candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: '{"finding":"missing_validation"}' }] } }],
    modelVersion: 'gemini-4-hydrogen',
  })),
});

function setup(t, overrides = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'dosai-hydrogen-boundary-')));
  const order = [];
  const state = {
    at: epoch,
    destination: {
      hostname, family: 4, address: syntheticAddress, observedAtMs: epoch, expiresAtMs: epoch + 10_000,
    },
    peer: {
      ...endpoint, tlsVersion: 'TLSv1.3', trustVerified: true, direct: true,
      close() {
        order.push('close');
        overrides.onClose?.();
      },
    },
    custody: {
      ...scope, keyProjectScope: scope.projectScope, restrictedServices: [hostname], enrollmentBound: true,
      synchronizable: false, available: true, observedAtMs: epoch, expiresAtMs: epoch + 60_000,
    },
  };
  let planDigest;
  const ports = {
    approvedScope: scope, now: () => state.at,
    observeDestination(name, signal) {
      assert.equal(name, hostname);
      assert.equal(signal.aborted, false);
      const reader = new DatabaseSync(join(directory, 'hydrogen-offline-reservation.sqlite'), { readOnly: true });
      try {
        const row = reader.prepare('SELECT state, plan_digest FROM disposition').get();
        assert.equal(row.state, 'reserved');
        assert.equal(row.plan_digest, planDigest);
      } finally {
        reader.close();
      }
      order.push('resolve');
      return overrides.destinationBytes ?? Buffer.from(JSON.stringify(state.destination));
    },
    async connectFixturePeer(target, signal) {
      assert.deepEqual(target, endpoint);
      order.push('connect');
      await overrides.onConnect?.(state, signal);
      return state.peer;
    },
    async observeCustody(signal) {
      order.push('custody');
      await overrides.onCustody?.(state, signal);
      return overrides.custodyBytes ?? Buffer.from(JSON.stringify(state.custody));
    },
    async useFixtureCredential(peer, operation, signal) {
      order.push('use');
      assert.equal(signal.aborted, false);
      assert.equal(peer, state.peer);
      assert.deepEqual(operation.scope, scope);
      assert.deepEqual(operation.endpoint, endpoint);
      assert.equal(operation.request.followRedirects, false);
      return overrides.onUse ? overrides.onUse(signal) : response();
    },
  };
  let exchange;
  const sender = createHydrogenSenderFixture({
    directory, initialize: true, candidateCommit: '0'.repeat(40), now: () => state.at,
    observe: () => Buffer.from(JSON.stringify({
      mode: 'offline-fixture', observedAtMs: epoch,
      google: {
        projectScope: scope.projectScope, keyScope: scope.keyScope, keyProjectScope: scope.projectScope,
        restrictedService: hostname, model: 'gemini-4-hydrogen', tier: 'free',
        billingLinked: false, quotaAvailable: true,
      },
      codex: { profileScope: 'f'.repeat(64), includedAllowanceAvailable: true, paidFallbackPossible: false },
    })),
    exchangeFixture: (...args) => exchange(...args),
  });
  t.after(() => {
    sender.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const prepared = sender.prepare();
  planDigest = prepared.digest;
  exchange = (overrides.createExchange ?? createHydrogenBoundaryExchangeFixture)(ports, planDigest, order);
  assert.equal(prepared.plan.evidence.projectScope, scope.projectScope);
  assert.equal(prepared.plan.evidence.keyScope, scope.keyScope);
  return {
    state, order, planDigest, stop: sender.stop,
    send: (digest = planDigest) => sender.send({ planDigest: digest }, new AbortController().signal),
  };
}

test('durable approval precedes resolution; credential use receives the verified peer once', async t => {
  const fixture = setup(t);
  const reply = await fixture.send();
  assert.deepEqual(reply, {
    status: 'OFFLINE_RESERVATION_RECORDED', planDigest: fixture.planDigest,
    executionPermitted: false, finding: 'missing_validation',
  });
  await assert.rejects(fixture.send(), /mismatched/);
  assert.deepEqual(fixture.order, ['resolve', 'connect', 'custody', 'use', 'close']);
});

test('approval mismatch and pre-dispatch Stop prevent every boundary operation', async t => {
  await t.test('mismatch', async t => {
    const fixture = setup(t);
    await assert.rejects(fixture.send('1'.repeat(64)), /mismatched/);
    assert.deepEqual(fixture.order, []);
  });
  await t.test('stopped', async t => {
    const fixture = setup(t);
    fixture.stop();
    await assert.rejects(fixture.send(), { name: 'AbortError' });
    assert.deepEqual(fixture.order, []);
  });
});

test('destination and TLS rejection precede custody', async t => {
  for (const [name, target, change, steps] of [
    ['wrong DNS name', 'destination', { hostname: hostname + '.invalid' }, ['resolve']],
    ['wrong address', 'destination', { address: '198.51.100.44' }, ['resolve']],
    ['alternate address family', 'destination', { family: 6 }, ['resolve']],
    ['stale resolution', 'destination', { observedAtMs: epoch - 10_000, expiresAtMs: epoch }, ['resolve']],
    ['DNS-to-peer mismatch', 'peer', { address: '198.51.100.44' }, ['resolve', 'connect', 'close']],
    ['wrong peer port', 'peer', { port: 8443 }, ['resolve', 'connect', 'close']],
    ['wrong SNI', 'peer', { serverName: 'wrong.invalid' }, ['resolve', 'connect', 'close']],
    ['untrusted peer', 'peer', { trustVerified: false }, ['resolve', 'connect', 'close']],
    ['TLS downgrade', 'peer', { tlsVersion: 'TLSv1.2' }, ['resolve', 'connect', 'close']],
    ['proxy route', 'peer', { direct: false }, ['resolve', 'connect', 'close']],
  ]) {
    await t.test(name, async t => {
      const fixture = setup(t);
      Object.assign(fixture.state[target], change);
      await assert.rejects(fixture.send(), /destination rejected|TLS peer rejected/);
      assert.deepEqual(fixture.order, steps);
    });
  }
});

test('only matching, fresh, locally bound custody can authorize a typed use', async t => {
  for (const [name, change] of [
    ['wrong project', { projectScope: 'f'.repeat(64) }],
    ['key belongs to another project', { keyProjectScope: 'f'.repeat(64) }],
    ['key substitution', { keyScope: 'f'.repeat(64) }],
    ['rotation', { generation: 'f'.repeat(64) }],
    ['wrong broker', { brokerScope: 'f'.repeat(64) }],
    ['wrong access group', { accessGroupScope: 'f'.repeat(64) }],
    ['unrestricted key', { restrictedServices: [] }],
    ['extra API', { restrictedServices: [hostname, 'other.invalid'] }],
    ['metadata without enrollment provenance', { enrollmentBound: false }],
    ['synchronized item', { synchronizable: true }],
    ['locked or missing item', { available: false }],
    ['expired observation', { expiresAtMs: epoch }],
    ['unexpected value field', { keyValue: 'synthetic-field-to-reject' }],
  ]) {
    await t.test(name, async t => {
      const fixture = setup(t);
      Object.assign(fixture.state.custody, change);
      await assert.rejects(fixture.send(), /custody rejected|observation rejected/);
      assert.deepEqual(fixture.order, ['resolve', 'connect', 'custody', 'close']);
    });
  }
});

test('peer identity and lease are rechecked after custody observation', async t => {
  for (const [name, onCustody] of [
    ['directness changed', state => { state.peer.direct = false; }],
    ['destination lease expired', state => { state.at += 10_000; }],
  ]) {
    await t.test(name, async t => {
      const fixture = setup(t, { onCustody });
      await assert.rejects(fixture.send(), /TLS peer rejected/);
      assert.deepEqual(fixture.order, ['resolve', 'connect', 'custody', 'close']);
    });
  }
});

test('malformed observations are rejected without credential use', async t => {
  await t.test('oversized destination', async t => {
    const fixture = setup(t, { destinationBytes: Buffer.alloc(2049) });
    await assert.rejects(fixture.send(), /observation rejected/);
    assert.deepEqual(fixture.order, ['resolve']);
  });
  await t.test('duplicate custody identity', async t => {
    const fixture = setup(t, { custodyBytes: Buffer.from('{"keyScope":"first","keyScope":"second"}') });
    await assert.rejects(fixture.send(), SyntaxError);
    assert.deepEqual(fixture.order, ['resolve', 'connect', 'custody', 'close']);
  });
});

test('Stop during peer or custody acquisition closes the peer without credential use', async t => {
  for (const [operation, order] of [
    ['onConnect', ['resolve', 'connect', 'close']],
    ['onCustody', ['resolve', 'connect', 'custody', 'close']],
  ]) {
    await t.test(operation, async t => {
      const started = Promise.withResolvers();
      const release = Promise.withResolvers();
      const fixture = setup(t, { [operation]: async () => {
        started.resolve();
        await release.promise;
      } });
      const send = fixture.send();
      await Promise.race([started.promise, send]);
      fixture.stop();
      release.resolve();
      await assert.rejects(send, { name: 'AbortError' });
      // Wait beyond the sender's cancellation race for the fixture's peer disposal.
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(fixture.order, order);
    });
  }
});

test('provider error consumes the reservation and never retries or falls back', async t => {
  for (const status of [307, 429]) {
    await t.test(String(status), async t => {
      const fixture = setup(t, { onUse: () => ({ status, body: Buffer.alloc(0) }) });
      await assert.rejects(fixture.send(), /response rejected/);
      await assert.rejects(fixture.send(), /mismatched/);
      assert.deepEqual(fixture.order, ['resolve', 'connect', 'custody', 'use', 'close']);
    });
  }
});

test('Stop discards a reply already pending inside the credential port', async t => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const fixture = setup(t, { onUse(signal) {
    started.resolve(signal);
    return pending.promise;
  } });
  const sending = fixture.send();
  const signal = await Promise.race([started.promise, sending]);
  fixture.stop();
  assert.equal(signal.aborted, true);
  pending.resolve(response());
  await assert.rejects(sending, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fixture.order, ['resolve', 'connect', 'custody', 'use', 'close']);
  await assert.rejects(fixture.send(), { name: 'AbortError' });
});

const encode = record => Buffer.from(JSON.stringify(record));
const rule = Object.freeze({ family: 4, protocol: 'tcp', address: syntheticAddress, port: 443 });
const closes = ['close', 'retire', 'cleanup'];

function setupArm64(t, overrides = {}) {
  const evidence = {};
  const retired = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const fixture = setup(t, {
    ...overrides,
    createExchange(ports, planDigest, order) {
      const binding = {
        attemptScope: planDigest, capsuleScope: '1'.repeat(64),
        supervisorScope: '2'.repeat(64), policyScope: '3'.repeat(64),
      };
      const approvedGuest = { ...binding, brokerUid: 1001 };
      const current = { observedAtMs: epoch, expiresAtMs: epoch + 10_000 };
      evidence.policy = {
        ...binding, ...current, platform: 'linux-arm64', defaultAction: 'drop',
        soleEgress: true, exclusiveWriter: true, allow: [rule],
      };
      evidence.broker = {
        ...approvedGuest, ...current, brokerScope: scope.brokerScope, authenticatedHandoff: true,
        connectorReleased: true, independentDialDenied: true, otherReadersDenied: true,
      };
      evidence.cleanup = {
        ...binding, permitAbsent: true, socketAbsent: true, credentialHandleAbsent: true, capsuleAbsent: true,
      };
      let policyReads = 0;
      const exchange = createArm64HydrogenBrokerFixture({
        ...ports, approvedGuest,
        async observePolicy(guest, signal) {
          assert.deepEqual(guest, approvedGuest);
          order.push('policy');
          const bytes = await overrides.onPolicy?.(++policyReads, evidence.policy, signal);
          return bytes ?? encode(evidence.policy);
        },
        observeBroker() {
          order.push('broker');
          return encode(evidence.broker);
        },
        async retirePermit(guest) {
          assert.deepEqual(guest, approvedGuest);
          order.push('retire');
          await overrides.onRetire?.();
          retired.resolve();
        },
        async observeCleanup(guest) {
          assert.deepEqual(guest, approvedGuest);
          assert.ok(order.includes('retire'));
          if (order.includes('connect')) assert.ok(order.includes('close'));
          order.push('cleanup');
          await overrides.onCleanup?.();
          return encode({ observedAtMs: ports.now(), ...evidence.cleanup });
        },
      });
      return async (...args) => {
        try {
          const reply = await exchange(...args);
          finished.resolve({ reply });
          return reply;
        } catch (error) {
          finished.resolve({ error });
          throw error;
        }
      };
    },
  });
  return { ...fixture, evidence, retired: retired.promise, finished: finished.promise };
}

test('ARM64 exact peer is read back before dial and again before one credential use', async t => {
  const fixture = setupArm64(t);
  assert.deepEqual(await fixture.send(), {
    status: 'OFFLINE_RESERVATION_RECORDED', planDigest: fixture.planDigest,
    executionPermitted: false, finding: 'missing_validation',
  });
  await assert.rejects(fixture.send(), /mismatched/);
  assert.deepEqual(fixture.order, ['resolve', 'policy', 'connect', 'broker', 'custody', 'policy', 'use', ...closes]);
});

test('ARM64 mismatched approval leaves policy, peer, and credential ports untouched', async t => {
  const fixture = setupArm64(t);
  await assert.rejects(fixture.send('1'.repeat(64)), /mismatched/);
  assert.deepEqual(fixture.order, []);
});

test('ARM64 missing, stale, or overbroad policy fails before dial', async t => {
  for (const [name, change] of [
    ['wrong platform', { platform: 'linux-amd64' }],
    ['wrong approved attempt', { attemptScope: '5'.repeat(64) }],
    ['wrong capsule', { capsuleScope: '5'.repeat(64) }],
    ['wrong supervisor', { supervisorScope: '5'.repeat(64) }],
    ['wrong policy generation', { policyScope: '5'.repeat(64) }],
    ['expired', { expiresAtMs: epoch }],
    ['accept by default', { defaultAction: 'accept' }],
    ['alternate egress path', { soleEgress: false }],
    ['mutable by a worker', { exclusiveWriter: false }],
    ['extra permit', { allow: [rule, { ...rule, port: 8443 }] }],
    ['wrong address', { allow: [{ ...rule, address: '198.51.100.44' }] }],
    ['wrong port', { allow: [{ ...rule, port: 8443 }] }],
    ['alternate protocol', { allow: [{ ...rule, protocol: 'udp' }] }],
    ['alternate family', { allow: [{ ...rule, family: 6 }] }],
  ]) {
    await t.test(name, async t => {
      const fixture = setupArm64(t);
      Object.assign(fixture.evidence.policy, change);
      await assert.rejects(fixture.send(), /egress policy rejected/);
      assert.deepEqual(fixture.order, ['resolve', 'policy', 'retire', 'cleanup']);
    });
  }
  await t.test('absent readback', async t => {
    const fixture = setupArm64(t, { onPolicy: () => Buffer.alloc(0) });
    await assert.rejects(fixture.send(), /observation rejected/);
    assert.deepEqual(fixture.order, ['resolve', 'policy', 'retire', 'cleanup']);
  });
});

test('ARM64 policy drift, TLS drift, and stale custody block credential use', async t => {
  for (const [name, options, update, error] of [
    ['policy replaced during custody', { onPolicy(read, policy) {
      if (read === 2) policy.policyScope = '9'.repeat(64);
    } }, () => {}, /egress policy rejected/],
    ['permit expiry changed during custody', { onPolicy(read, policy) {
      if (read === 2) policy.expiresAtMs--;
    } }, () => {}, /egress policy rejected/],
    ['permit expires during custody', { onCustody(state) { state.at += 10_000; } },
      () => {}, /egress policy rejected/],
    ['untrusted certificate', {}, state => { state.peer.trustVerified = false; }, /TLS peer rejected/],
    ['wrong connected address', {}, state => { state.peer.address = '198.51.100.44'; }, /TLS peer rejected/],
    ['key generation changed', {}, state => { state.custody.generation = '9'.repeat(64); }, /custody rejected/],
    ['unbound enrollment', {}, state => { state.custody.enrollmentBound = false; }, /custody rejected/],
  ]) {
    await t.test(name, async t => {
      const fixture = setupArm64(t, options);
      update(fixture.state);
      await assert.rejects(fixture.send(), error);
      assert.ok(fixture.order.includes('connect'));
      assert.ok(!fixture.order.includes('use'));
      assert.deepEqual(fixture.order.slice(-3), closes);
    });
  }
});

test('ARM64 reply after permit expiry is withheld and cleanup still runs', async t => {
  const fixture = setupArm64(t, { onUse() {
    fixture.state.at += 10_000;
    return response();
  } });
  await assert.rejects(fixture.send(), /egress policy rejected/);
  assert.deepEqual(fixture.order.slice(-4), ['use', ...closes]);
});

test('ARM64 broker identity, exclusive credential custody, and handoff must be verified', async t => {
  for (const [name, change] of [
    ['replacement broker', { brokerScope: '9'.repeat(64) }],
    ['wrong user', { brokerUid: 1002 }],
    ['root user', { brokerUid: 0 }],
    ['unauthenticated handoff', { authenticatedHandoff: false }],
    ['connector retained a socket', { connectorReleased: false }],
    ['independent dialing available', { independentDialDenied: false }],
    ['another identity can read', { otherReadersDenied: false }],
    ['stale broker readback', { expiresAtMs: epoch }],
  ]) {
    await t.test(name, async t => {
      const fixture = setupArm64(t);
      Object.assign(fixture.evidence.broker, change);
      await assert.rejects(fixture.send(), /broker custody rejected/);
      assert.deepEqual(fixture.order, ['resolve', 'policy', 'connect', 'broker', ...closes]);
    });
  }
});

test('ARM64 Stop retires the permit while a readback or a late reply is pending', async t => {
  for (const [name, options, steps] of [
    ['policy readback', wait => ({ onPolicy: wait }), ['resolve', 'policy', 'retire', 'cleanup']],
    ['credential reply', wait => ({ async onUse(signal) {
      await wait(signal);
      return response();
    } }), ['resolve', 'policy', 'connect', 'broker', 'custody', 'policy', 'use', 'retire', 'close', 'cleanup']],
    ['cleanup readback', wait => ({ onCleanup: wait }),
      ['resolve', 'policy', 'connect', 'broker', 'custody', 'policy', 'use', ...closes]],
  ]) {
    await t.test(name, async t => {
      const started = Promise.withResolvers();
      const release = Promise.withResolvers();
      const closed = Promise.withResolvers();
      const fixture = setupArm64(t, {
        ...options(async () => {
          started.resolve();
          await release.promise;
        }),
        onClose: closed.resolve,
      });
      const sending = fixture.send();
      const rejection = assert.rejects(sending, { name: 'AbortError' });
      try {
        await Promise.race([started.promise, sending]);
        fixture.stop();
        fixture.stop();
        await rejection;
        await fixture.retired;
        if (steps.includes('close')) await closed.promise;
      } finally {
        release.resolve();
      }
      assert.equal((await fixture.finished).error?.name, 'AbortError');
      assert.deepEqual(fixture.order, steps);
      await assert.rejects(fixture.send(), { name: 'AbortError' });
    });
  }
});

test('ARM64 incomplete cleanup withholds the finding and consumes the attempt', async t => {
  for (const [name, change, options] of [
    ['permit remains', { permitAbsent: false }, {}],
    ['socket remains', { socketAbsent: false }, {}],
    ['credential remains', { credentialHandleAbsent: false }, {}],
    ['capsule remains', { capsuleAbsent: false }, {}],
    ['foreign capsule readback', { capsuleScope: '9'.repeat(64) }, {}],
    ['stale readback', { observedAtMs: epoch - 1 }, {}],
    ['retirement error', {}, { onRetire() { throw new Error('synthetic retirement failure'); } }],
  ]) {
    await t.test(name, async t => {
      const fixture = setupArm64(t, options);
      Object.assign(fixture.evidence.cleanup, change);
      await assert.rejects(fixture.send(), /cleanup unverified/);
      await assert.rejects(fixture.send(), /mismatched/);
      assert.equal(fixture.order.filter(step => step === 'retire').length, 1);
    });
  }
});
