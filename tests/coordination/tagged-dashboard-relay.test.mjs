import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { openLocalFixture } from '../../src/main/tagged-handoff/local-fixture.mjs';
import { audit, createTicket, observation, PLAN, planDigest, sheetProjection, stages }
  from '../../src/main/tagged-handoff/relay-contract.mjs';
import { openJournal } from '../../src/main/tagged-handoff/relay-journal.mjs';
import { createRelay } from '../../src/main/tagged-handoff/relay.mjs';

const oldReply = {
  assignment_id: 'A-001', accepted: true, batches: 2, rows_reviewed: 10,
  unique_ids: 9, duplicate_ids: ['C-104'],
};
const workLimits = { approvalMs: 15_000, operationMs: 3_000, observations: 1, observeDelayMs: 1 };

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'dosai-tagged-relay.'));
  const journalPath = join(root, 'relay.sqlite');
  const fixturePath = join(root, 'fixture.sqlite');
  const journal = openJournal(journalPath);
  const fixtureJournal = openJournal(fixturePath);
  const journals = [journal, fixtureJournal];
  t.after(() => {
    for (const item of journals) item.close();
    rmSync(root, { recursive: true });
  });
  const fixture = openLocalFixture(fixtureJournal, { deadlineFor: () => 0, pause: {} });
  const effects = [];
  const transport = {
    perform(ticket, signal) {
      effects.push(ticket);
      return fixture.perform(ticket, signal);
    },
    check: fixture.check,
  };
  const build = (overrides = {}) => createRelay({
    plan: PLAN, journal, transport, limits: workLimits, publish() {},
    async approve() { return true; },
    ...overrides,
  });
  const reopen = (overrides = {}) => {
    const fresh = openJournal(journalPath);
    journals.push(fresh);
    return build({ journal: fresh, ...overrides });
  };
  return { build, effects, fixtureJournal, fixturePath, journal, journalPath, reopen, transport };
}

function holdReader(t, file) {
  const reader = new DatabaseSync(file, { readOnly: true });
  t.after(() => reader.close());
  reader.exec('BEGIN');
  reader.prepare('SELECT MAX(revision) FROM checkpoints').get();
  return () => reader.exec('ROLLBACK');
}

test('the tagged assignment and audit complete with the new fixture', async t => {
  const h = setup(t);
  const relay = h.build();
  await relay.start();

  assert.equal(relay.view().status, 'complete');
  assert.equal(relay.view().approvalCount, 1);
  assert.deepEqual(h.effects.map(ticket => ticket.kind), stages);
  for (const ticket of h.effects) assert.equal(ticket.handoffId, PLAN.assignment);
  const { operations, sheets } = h.fixtureJournal.read().state;
  assert.equal(operations[0].value.handoff_id, PLAN.assignment);
  assert.deepEqual(operations[1].value, {
    handoff_id: PLAN.assignment, batches: 2, rows: 6, unique_ids: 5, duplicates: ['F-202'],
  });
  assert.equal(sheets.length, 1);
  assert.deepEqual(sheets[0].projection, sheetProjection(h.journal.read().state.runId));
  assert.equal(h.reopen().view().verified, true);
  assert.equal(h.effects.length, stages.length);
});

test('declining local fixture approval leaves both journals empty', async t => {
  const h = setup(t);
  for (const plan of [
    undefined, { ...PLAN, transport: 'provider' }, { ...PLAN, addedSpendUsd: 1 },
    { ...PLAN, paidFallback: true }, { ...PLAN, gmail: true }, { ...PLAN, liveLedger: true },
  ]) {
    assert.throws(() => h.build({ plan }), /OFFLINE_SCOPE_REQUIRED/);
  }
  const relay = h.build({ async approve() { return false; } });
  await relay.start();
  assert.equal(relay.view().status, 'idle');
  assert.equal(h.journal.read().revision, 0);
  assert.equal(h.fixtureJournal.read().revision, 0);
  assert.deepEqual(h.effects, []);
});

for (const [label, payload] of [
  ['the actual earlier A-001 reply', oldReply],
  ['the new result with a different valid-format handoff ID',
    { ...audit, handoff_id: 'DM-00000000000000000000000000000000' }],
]) {
  test('rejects ' + label + ' even in the current transport envelope', async t => {
    const h = setup(t);
    const relay = h.build({ transport: {
      ...h.transport,
      perform(ticket, signal) {
        if (ticket.kind !== 'audit') return h.transport.perform(ticket, signal);
        h.effects.push(ticket);
        return observation(ticket, 'confirmed', payload);
      },
    } });
    await relay.start();
    assert.equal(relay.view().status, 'blocked');
    const saved = h.journal.read();
    assert.equal(saved.state.reason, 'INVALID_OBSERVATION');
    assert.equal(saved.state.pending.kind, 'audit');
    assert.deepEqual(saved.state.receipts.map(receipt => receipt.kind), ['assign']);
    assert.deepEqual(h.effects.map(ticket => ticket.kind), ['assign', 'audit']);
    assert.deepEqual(h.fixtureJournal.read().state.sheets, []);
    assert.equal(h.reopen().view().status, 'blocked');
    assert.deepEqual(h.journal.read(), saved);
  });
}

test('a brief reader lock clears within SQLite’s wait and the assignment is performed once', { timeout: 5_000 }, async t => {
  const h = setup(t);
  const release = new Int32Array(new SharedArrayBuffer(4));
  const relay = h.build({ transport: {
    ...h.transport,
    async perform(ticket, signal) {
      const reply = await h.transport.perform(ticket, signal);
      if (ticket.kind === 'assign') {
        const reader = new Worker(`
          const { DatabaseSync } = require('node:sqlite');
          const { parentPort, workerData } = require('node:worker_threads');
          const db = new DatabaseSync(workerData.file, { readOnly: true });
          try {
            db.exec('BEGIN');
            db.prepare('SELECT MAX(revision) FROM checkpoints').get();
            const release = new Int32Array(workerData.release);
            parentPort.postMessage('locked');
            Atomics.wait(release, 0, 0, 4000);
            Atomics.wait(release, 0, 1, 25);
          } finally {
            db.close();
          }
        `, { eval: true, workerData: { file: h.journalPath, release: release.buffer } });
        t.after(() => reader.terminate());
        await once(reader, 'message');
        Atomics.store(release, 0, 1);
        Atomics.notify(release, 0);
      }
      return reply;
    },
  } });
  await relay.start();
  assert.equal(relay.view().status, 'complete');
  assert.deepEqual(h.effects.map(ticket => ticket.kind), stages);
});

for (const afterEffect of [false, true]) {
  const stage = afterEffect ? 'after receiving the audit reply' : 'before the audit starts';
  test('a busy checkpoint ' + stage + ' holds with a distinct reason and resumes without replay', async t => {
    const h = setup(t);
    const reader = new DatabaseSync(h.journalPath, { readOnly: true });
    t.after(() => reader.close());
    let injected = false;
    let approvals = 0;
    const approve = async () => { approvals += 1; return true; };
    const relay = h.build({
      approve,
      journal: {
        read: h.journal.read,
        append(previous, state) {
          const atBoundary = afterEffect ? state.receipts.length === 2 : state.pending?.kind === 'audit';
          if (injected || !atBoundary) return h.journal.append(previous, state);
          injected = true;
          reader.exec('BEGIN');
          try {
            assert.equal(reader.prepare('SELECT MAX(revision) AS revision FROM checkpoints').get().revision, previous);
            return h.journal.append(previous, state);
          } finally {
            reader.exec('ROLLBACK');
          }
        },
      },
    });
    await relay.start();
    const held = h.journal.read().state;
    assert.equal(held.status, 'held');
    assert.equal(held.reason, 'SQLITE_BUSY');
    assert.match(relay.view().phase, /SQLite journal is busy/);
    assert.equal(relay.view().canResume, true);
    assert.equal(held.pending?.kind, afterEffect ? 'audit' : undefined);
    assert.deepEqual(h.effects.map(ticket => ticket.kind), afterEffect ? ['assign', 'audit'] : ['assign']);
    assert.equal(approvals, 1);

    const reopened = h.reopen({ approve });
    assert.match(reopened.view().phase, /SQLite journal is busy/);
    assert.equal(reopened.view().canResume, true);
    await reopened.resume();
    assert.equal(approvals, 2);
    assert.equal(reopened.view().status, 'complete');
    assert.deepEqual(h.effects.map(ticket => ticket.kind), stages);
    assert.equal(h.journal.read().state.receipts[1].via, afterEffect ? 'readback' : 'first-attempt');
  });
}

test('a busy first checkpoint starts no actions and retains no approval', async t => {
  const h = setup(t);
  const release = holdReader(t, h.journalPath);
  const relay = h.build();
  await relay.start();
  assert.equal(relay.view().status, 'blocked');
  assert.match(relay.view().phase, /SQLite journal is busy/);
  assert.equal(relay.view().canStart, false);
  assert.equal(relay.view().canResume, false);
  assert.equal(h.journal.read().revision, 0);
  assert.deepEqual(h.effects, []);
  release();
  relay.stop();
  assert.equal(relay.view().status, 'idle');
  assert.equal(h.journal.read().revision, 0);
});

async function interruptedAudit(h) {
  const runId = randomUUID();
  const assignment = createTicket(runId, randomUUID(), 'assign');
  const pending = createTicket(runId, randomUUID(), 'audit');
  const { signal } = new AbortController();
  await h.transport.perform(assignment, signal);
  const receipts = [{ kind: 'assign', commandId: assignment.commandId, via: 'first-attempt' }];
  const checkpoint = h.journal.append(0, {
    version: 1, runId, planDigest, status: 'checking', reason: null, pending, receipts, approvalCount: 1,
  });
  await h.transport.perform(pending, signal);
  return checkpoint;
}

test('relaunch under a reader lock shows busy and approved Resume reads back the saved ticket', async t => {
  const h = setup(t);
  const before = await interruptedAudit(h);
  const fixture = h.fixtureJournal.read();
  const release = holdReader(t, h.journalPath);
  const decisions = [false, true, true];
  const checks = [];
  const resumed = h.reopen({
    async approve({ resume }) {
      assert.equal(resume, true);
      return decisions.shift();
    },
    transport: {
      ...h.transport,
      check(ticket, signal) {
        checks.push(ticket);
        return h.transport.check(ticket, signal);
      },
    },
  });
  assert.match(resumed.view().phase, /SQLite journal is busy/);
  assert.equal(resumed.view().canStart, false);
  assert.equal(resumed.view().canResume, true);
  assert.equal(resumed.view().approvalCount, 1);
  assert.deepEqual(h.journal.read(), before);

  await resumed.start();
  assert.equal(decisions.length, 3);
  await resumed.resume(); // Declined.
  await resumed.resume(); // Approved, but the journal is still locked.
  assert.deepEqual(decisions, [true]);
  assert.deepEqual(checks, []);
  assert.deepEqual(h.effects.map(ticket => ticket.kind), ['assign', 'audit']);
  assert.deepEqual(h.journal.read(), before);
  assert.deepEqual(h.fixtureJournal.read(), fixture);
  assert.match(resumed.view().phase, /SQLite journal is busy/);
  assert.equal(resumed.view().canResume, true);

  release();
  await resumed.resume();
  assert.deepEqual(decisions, []);
  assert.deepEqual(checks, [before.state.pending]);
  assert.deepEqual(h.effects.map(ticket => ticket.kind), stages);
  const after = h.journal.read().state;
  assert.equal(after.status, 'complete');
  assert.equal(after.approvalCount, 2);
  assert.deepEqual(after.receipts[1], {
    kind: 'audit', commandId: before.state.pending.commandId, via: 'readback',
  });
  assert.deepEqual(h.fixtureJournal.read().state.operations.slice(0, 2), fixture.state.operations);
});

test('Stop during a busy relaunch prevents Resume until the stopped state is durable', async t => {
  const h = setup(t);
  const before = await interruptedAudit(h);
  const release = holdReader(t, h.journalPath);
  const reopened = h.reopen({
    async approve() { assert.fail('Stop must prevent a new approval'); },
  });
  reopened.stop();
  assert.equal(reopened.view().canResume, false);
  assert.match(reopened.view().phase, /SQLite journal is busy/);
  assert.deepEqual(h.journal.read(), before);
  release();
  await reopened.resume();
  assert.equal(reopened.view().canResume, false);
  assert.deepEqual(h.journal.read(), before);
  reopened.stop();
  const after = h.journal.read().state;
  assert.equal(after.status, 'stopped');
  assert.deepEqual(after.pending, before.state.pending);
  assert.deepEqual(h.effects.map(ticket => ticket.kind), ['assign', 'audit']);
  assert.equal(h.reopen().view().status, 'stopped');
});

test('a busy fixture journal cannot trigger a resend when approved readback finds no saved result', async t => {
  const h = setup(t);
  const relay = h.build({ transport: {
    ...h.transport,
    async perform(ticket, signal) {
      if (ticket.kind !== 'write') return h.transport.perform(ticket, signal);
      const release = holdReader(t, h.fixturePath);
      try {
        return await h.transport.perform(ticket, signal);
      } finally {
        release();
      }
    },
  } });
  await relay.start();
  assert.equal(h.journal.read().state.reason, 'SQLITE_BUSY');
  assert.equal(h.journal.read().state.pending.kind, 'write');
  await relay.resume();
  assert.equal(h.journal.read().state.reason, 'DELIVERY_UNCONFIRMED');
  assert.deepEqual(h.effects.map(ticket => ticket.kind), ['assign', 'audit', 'write']);
  assert.deepEqual(h.fixtureJournal.read().state.sheets, []);
});

test('Stop fences a late reply even while the Stop checkpoint is locked', async t => {
  const h = setup(t);
  const pending = Promise.withResolvers();
  const response = Promise.withResolvers();
  const relay = h.build({ transport: {
    ...h.transport,
    perform(ticket, signal) {
      if (ticket.kind !== 'audit') return h.transport.perform(ticket, signal);
      h.effects.push(ticket);
      pending.resolve(ticket);
      return response.promise;
    },
  } });
  const job = relay.start();
  const ticket = await Promise.race([
    pending.promise, job.then(() => { throw new Error('Relay ended before exercising Stop'); }),
  ]);
  const release = holdReader(t, h.journalPath);
  const lastCheckpoint = h.journal.read();
  relay.stop();
  assert.equal(relay.view().status, 'blocked');
  assert.match(relay.view().phase, /SQLite journal is busy/);
  assert.equal(relay.view().canResume, false);
  response.resolve(observation(ticket, 'confirmed', audit));
  await job;
  assert.deepEqual(h.journal.read(), lastCheckpoint);
  release();
  relay.stop();
  assert.equal(h.reopen().view().status, 'stopped');
  assert.deepEqual(h.effects.map(effect => effect.kind), ['assign', 'audit']);
});

for (const [phase, retained] of [['audit', 1], ['follow', 4]]) {
  test('Stop fences an otherwise valid late ' + phase + ' response and survives reopen', async t => {
    const h = setup(t);
    const pending = Promise.withResolvers();
    const response = Promise.withResolvers();
    const relay = h.build({ transport: {
      ...h.transport,
      perform(ticket, signal) {
        if (ticket.kind !== phase) return h.transport.perform(ticket, signal);
        h.effects.push(ticket);
        pending.resolve(ticket);
        // Simulate a transport that ignores the abort and replies anyway.
        return response.promise;
      },
    } });
    const job = relay.start();
    const ticket = await Promise.race([
      pending.promise,
      job.then(() => { throw new Error('Relay ended before exercising Stop'); }),
    ]);
    relay.stop();
    const saved = h.journal.read();
    const fixtureSaved = h.fixtureJournal.read();
    response.resolve(observation(ticket, 'confirmed',
      phase === 'audit' ? audit : sheetProjection(ticket.runId)));
    await job;

    assert.equal(relay.view().status, 'stopped');
    assert.equal(saved.state.receipts.length, retained);
    assert.deepEqual(h.journal.read(), saved);
    assert.deepEqual(h.fixtureJournal.read(), fixtureSaved);
    assert.equal(fixtureSaved.state.sheets.length, phase === 'audit' ? 0 : 1);
    assert.deepEqual(h.effects.map(effect => effect.kind), stages.slice(0, retained + 1));
    const reopened = h.reopen();
    await reopened.resume();
    assert.equal(reopened.view().status, 'stopped');
    assert.equal(reopened.view().verified, phase === 'follow');
    assert.deepEqual(h.journal.read(), saved);
  });
}
