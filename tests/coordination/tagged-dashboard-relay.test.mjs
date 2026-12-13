import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openLocalFixture } from '../../src/main/tagged-handoff/local-fixture.mjs';
import { audit, observation, PLAN, sheetProjection, stages } from '../../src/main/tagged-handoff/relay-contract.mjs';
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
  const journal = openJournal(journalPath);
  const fixtureJournal = openJournal(join(root, 'fixture.sqlite'));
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
  const reopen = () => {
    const fresh = openJournal(journalPath);
    journals.push(fresh);
    return build({ journal: fresh });
  };
  return { build, effects, fixtureJournal, journal, reopen, transport };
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
    assert.deepEqual(saved.state.receipts.map(receipt => receipt.kind), ['assign']);
    assert.deepEqual(h.effects.map(ticket => ticket.kind), ['assign', 'audit']);
    assert.deepEqual(h.fixtureJournal.read().state.sheets, []);
    assert.equal(h.reopen().view().status, 'blocked');
    assert.deepEqual(h.journal.read(), saved);
  });
}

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
