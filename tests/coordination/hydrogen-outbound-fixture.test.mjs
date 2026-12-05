import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { createHydrogenOutboundFixture } from '../../tools/local-coordination-pilot/hydrogen-outbound-fixture.mjs';
import { hydrogenApiReviewRequest } from '../../tools/local-coordination-pilot/hydrogen-api-review.mjs';
import { openHydrogenReservationFixture } from '../../tools/local-coordination-pilot/hydrogen-reservation-fixture.mjs';
import { createHydrogenSenderFixture } from '../../tools/local-coordination-pilot/hydrogen-sender-fixture.mjs';
import { maxTurnBytes } from '../../tools/local-coordination-pilot/managed-turn.mjs';
import { createHydrogenMemoryTlsFixture } from '../fixtures/coordination/hydrogen-memory-tls.mjs';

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

function makeFixture(record = evidence(), reservation) {
  let time = epoch;
  const fixture = createHydrogenOutboundFixture({
    candidateCommit, observe: () => Buffer.from(JSON.stringify(record)), now: () => time, reservation,
  });
  return { fixture, record, setTime(value) { time = value; } };
}

function response() {
  return { status: 200, body: Buffer.from(JSON.stringify({
    modelVersion: 'gemini-4-hydrogen',
    candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: '{"finding":"missing_validation"}' }] } }],
  })) };
}

function senderFixture(directory, exchangeFixture, { initialize = true, record = evidence(), now = () => epoch } = {}) {
  return createHydrogenSenderFixture({
    directory, initialize, candidateCommit, now,
    observe: () => Buffer.from(JSON.stringify(record)), exchangeFixture,
  });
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

function privateDirectory(t) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'dosai-hydrogen-reservation-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('a recorded offline reservation survives close and blocks even a newly approved attempt', t => {
  const directory = privateDirectory(t);
  const reservation = openHydrogenReservationFixture(directory, { initialize: true });
  const signal = new AbortController().signal;
  let prior;
  try {
    const { fixture } = makeFixture(evidence(), reservation);
    prior = fixture.prepare();
    assert.deepEqual(fixture.reserve(prior.digest, signal), {
      status: 'OFFLINE_RESERVATION_RECORDED', planDigest: prior.digest, executionPermitted: false,
    });
  } finally {
    reservation.close();
  }
  const reopened = openHydrogenReservationFixture(directory);
  try {
    assert.equal(reopened.reserve(prior.digest), false);
    const { fixture } = makeFixture(evidence(), reopened);
    const fresh = fixture.prepare();
    assert.notEqual(fresh.digest, prior.digest);
    assert.throws(() => fixture.reserve(fresh.digest, signal), /already closed/);
  } finally {
    reopened.close();
  }
});

test('Stop persists before a reservation and revokes a later attempt across connections', t => {
  const directory = privateDirectory(t);
  const first = openHydrogenReservationFixture(directory, { initialize: true });
  try {
    const { fixture } = makeFixture(evidence(), first);
    fixture.prepare();
    fixture.stop();
    fixture.stop();
  } finally {
    first.close();
  }
  const restarted = openHydrogenReservationFixture(directory);
  try {
    const { fixture } = makeFixture(evidence(), restarted);
    assert.throws(() => fixture.reserve(fixture.prepare().digest, new AbortController().signal), /already closed/);
  } finally {
    restarted.close();
  }
});

test('concurrent workers can commit only one offline reservation', { timeout: 8000 }, async t => {
  const directory = privateDirectory(t);
  openHydrogenReservationFixture(directory, { initialize: true }).close();
  const moduleUrl = new URL('../../tools/local-coordination-pilot/hydrogen-reservation-fixture.mjs', import.meta.url).href;
  const barrier = new SharedArrayBuffer(4);
  const workers = ['1', '2'].map(digit => new Worker(`
    import { parentPort, workerData } from 'node:worker_threads';
    const { directory, moduleUrl, digest, barrier } = workerData;
    const { openHydrogenReservationFixture } = await import(moduleUrl);
    const store = openHydrogenReservationFixture(directory);
    const ready = new Int32Array(barrier);
    try {
      if (Atomics.add(ready, 0, 1) === 0) Atomics.wait(ready, 0, 1, 4000);
      else Atomics.notify(ready, 0);
      parentPort.postMessage(store.reserve(digest));
    } finally {
      store.close();
    }
  `, { eval: true, workerData: { directory, moduleUrl, barrier, digest: digit.repeat(64) } }));
  const results = await Promise.all(workers.map(worker => new Promise((resolve, reject) => {
    let accepted;
    worker.once('message', value => { accepted = value; });
    worker.once('error', reject);
    worker.once('exit', code => {
      if (code === 0 && typeof accepted === 'boolean') resolve(accepted);
      else reject(new Error('Offline reservation worker failed.'));
    });
  })));
  assert.deepEqual(results.sort(), [false, true]);
});

test('reopening rejects missing, damaged or redirected storage', t => {
  const directory = privateDirectory(t);
  assert.throws(() => openHydrogenReservationFixture(directory), { code: 'ENOENT' });
  const path = join(directory, 'hydrogen-offline-reservation.sqlite');
  writeFileSync(path, 'synthetic invalid database', { mode: 0o600 });
  assert.throws(() => openHydrogenReservationFixture(directory));
  assert.throws(() => openHydrogenReservationFixture(directory, { initialize: true }), { code: 'EEXIST' });
  rmSync(path);
  const target = join(directory, 'unrelated');
  writeFileSync(target, 'keep', { mode: 0o600 });
  symlinkSync(target, path);
  assert.throws(() => openHydrogenReservationFixture(directory), /custody rejected/);
});

test('offline sender commits the slot before exchanging exactly the approved request', async t => {
  const directory = privateDirectory(t);
  let called = 0;
  const sender = senderFixture(directory, (request, { signal }) => {
    called++;
    assert.equal(signal.aborted, false);
    assert.equal(request, approval.plan.request);
    assert.deepEqual(request, {
      ...hydrogenApiReviewRequest, origin: 'https://' + service, maxAttempts: 1, followRedirects: false,
    });
    const observer = openHydrogenReservationFixture(directory);
    try {
      assert.equal(observer.reserve('1'.repeat(64)), false);
    } finally {
      observer.close();
    }
    return response();
  });
  const approval = sender.prepare();
  try {
    const receipt = await sender.send({ planDigest: approval.digest }, new AbortController().signal);
    assert.deepEqual(receipt, {
      status: 'OFFLINE_RESERVATION_RECORDED', planDigest: approval.digest,
      executionPermitted: false, finding: 'missing_validation',
    });
    assert.equal(called, 1);
  } finally {
    sender.close();
  }
});

test('destination overrides, a different plan digest, and quota drift block the fixture exchange', async t => {
  for (const variant of ['override', 'digest', 'quota']) {
    const record = evidence();
    const sender = senderFixture(privateDirectory(t), () => assert.fail('Unexpected exchange.'), { record });
    try {
      const { digest } = sender.prepare();
      const approval = { planDigest: digest };
      if (variant === 'override') approval.origin = 'https://alternate.invalid';
      if (variant === 'digest') approval.planDigest = 'e'.repeat(64);
      if (variant === 'quota') record.google.quotaAvailable = false;
      await assert.rejects(sender.send(approval, new AbortController().signal), /digest|mismatched|rejected/);
    } finally {
      sender.close();
    }
  }
});

test('a plan expiring between durable reservation and exchange cannot start an exchange', async t => {
  const directory = privateDirectory(t);
  const times = [epoch, epoch + 59_999, epoch + 60_000];
  const sender = senderFixture(directory, () => assert.fail('Expired plan reached exchange.'), {
    now: () => times.shift(),
  });
  try {
    const { digest } = sender.prepare();
    await assert.rejects(sender.send({ planDigest: digest }, new AbortController().signal), /plan expired/);
    const reopened = openHydrogenReservationFixture(directory);
    try {
      assert.equal(reopened.reserve('e'.repeat(64)), false);
    } finally {
      reopened.close();
    }
  } finally {
    sender.close();
  }
});

test('redirect and service failures consume the slot and cannot retry after reopening', async t => {
  for (const status of [307, 429, 503]) {
    const directory = privateDirectory(t);
    let calls = 0;
    const sender = senderFixture(directory, () => {
      calls++;
      return { status, body: Buffer.alloc(0) };
    });
    const signal = new AbortController().signal;
    try {
      const { digest } = sender.prepare();
      await assert.rejects(sender.send({ planDigest: digest }, signal), /response rejected/);
      assert.equal(calls, 1);
    } finally {
      sender.close();
    }
    const reopened = senderFixture(directory, () => assert.fail('Unexpected retry.'), { initialize: false });
    try {
      const { digest } = reopened.prepare();
      await assert.rejects(reopened.send({ planDigest: digest }, signal), /already closed/);
    } finally {
      reopened.close();
    }
  }
});

test('Stop cancels the active exchange and discards a finding that arrives later', async t => {
  const directory = privateDirectory(t);
  const started = Promise.withResolvers();
  const responseReady = Promise.withResolvers();
  const sender = senderFixture(directory, (_request, { signal }) => {
    started.resolve(signal);
    return responseReady.promise;
  });
  try {
    const { digest } = sender.prepare();
    const reply = sender.send({ planDigest: digest }, new AbortController().signal);
    const exchangeSignal = await started.promise;
    sender.stop();
    assert.equal(exchangeSignal.aborted, true);
    await assert.rejects(reply, { name: 'AbortError' });
    responseReady.resolve(response());
    await assert.rejects(sender.send({ planDigest: digest }, new AbortController().signal), { name: 'AbortError' });
  } finally {
    sender.close();
  }
});

function certificate(directory, name = service) {
  const config = join(directory, 'fixture-cert.cnf');
  const certificatePath = join(directory, 'fixture-cert.pem');
  const keyPath = join(directory, 'fixture-key.pem');
  writeFileSync(config, [
    '[req]', 'prompt=no', 'distinguished_name=dn', 'x509_extensions=ext',
    '[dn]', 'CN=' + name, '[ext]', 'subjectAltName=DNS:' + name, 'basicConstraints=critical,CA:TRUE', '',
  ].join('\n'), { mode: 0o600 });
  execFileSync('/usr/bin/openssl', [
    'req', '-x509', '-nodes', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-days', '1',
    '-config', config, '-out', certificatePath, '-keyout', keyPath,
  ], { env: { PATH: '/usr/bin:/bin' }, cwd: directory, stdio: 'ignore', timeout: 5000 });
  return { key: readFileSync(keyPath), cert: readFileSync(certificatePath) };
}

test('the approved sender completes HTTP over a verified in-memory TLS 1.3 connection', async t => {
  const directory = privateDirectory(t);
  const identity = certificate(directory);
  let requests = 0;
  const sender = senderFixture(directory, createHydrogenMemoryTlsFixture({
    ...identity, ca: identity.cert,
    respond(peer) {
      requests++;
      assert.deepEqual(peer, { serverName: service, protocol: 'TLSv1.3' });
      return response();
    },
  }));
  try {
    const { digest } = sender.prepare();
    const result = await sender.send({ planDigest: digest }, new AbortController().signal);
    assert.equal(result.finding, 'missing_validation');
    assert.equal(result.executionPermitted, false);
    assert.equal(requests, 1);
  } finally {
    sender.close();
  }
});

test('TLS rejects both a wrong hostname and an untrusted certificate before HTTP dispatch', async t => {
  const good = certificate(privateDirectory(t));
  const wrong = certificate(privateDirectory(t), 'alternate.invalid');
  assert.throws(() => createHydrogenMemoryTlsFixture({ ...good, respond: response }), /explicit test.*trust/);
  for (const { ca, code } of [
    { ca: wrong.cert, code: 'ERR_TLS_CERT_ALTNAME_INVALID' },
    { ca: good.cert, code: 'DEPTH_ZERO_SELF_SIGNED_CERT' },
  ]) {
    const sender = senderFixture(privateDirectory(t), createHydrogenMemoryTlsFixture({
      ...wrong, ca, respond: () => assert.fail('An unverified peer received HTTP.'),
    }));
    try {
      const { digest } = sender.prepare();
      await assert.rejects(sender.send({ planDigest: digest }, new AbortController().signal), { code });
    } finally {
      sender.close();
    }
  }
});

test('HTTP redirect and oversized response fail closed over real TLS', async t => {
  const identity = certificate(privateDirectory(t));
  for (const { reply, error } of [
    { reply: { status: 307, location: 'https://alternate.invalid', body: Buffer.alloc(0) }, error: /response rejected/ },
    { reply: { status: 200, body: Buffer.alloc(maxTurnBytes + 1) }, error: /body limit exceeded/ },
  ]) {
    let requests = 0;
    const sender = senderFixture(privateDirectory(t), createHydrogenMemoryTlsFixture({
      ...identity, ca: identity.cert,
      respond() { requests++; return reply; },
    }));
    try {
      const { digest } = sender.prepare();
      const signal = new AbortController().signal;
      await assert.rejects(sender.send({ planDigest: digest }, signal), error);
      await assert.rejects(sender.send({ planDigest: digest }, signal), /mismatched/);
      assert.equal(requests, 1);
    } finally {
      sender.close();
    }
  }
});

test('Stop aborts a pending TLS exchange and drops the late HTTP response', async t => {
  const directory = privateDirectory(t);
  const identity = certificate(directory);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const sender = senderFixture(directory, createHydrogenMemoryTlsFixture({
    ...identity, ca: identity.cert,
    async respond(_peer, signal) {
      started.resolve(signal);
      await release.promise;
      return response();
    },
  }));
  try {
    const { digest } = sender.prepare();
    const reply = sender.send({ planDigest: digest }, new AbortController().signal);
    const signal = await Promise.race([started.promise, reply]);
    sender.stop();
    assert.equal(signal.aborted, true);
    release.resolve();
    await assert.rejects(reply, { name: 'AbortError' });
  } finally {
    release.resolve();
    sender.close();
  }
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
