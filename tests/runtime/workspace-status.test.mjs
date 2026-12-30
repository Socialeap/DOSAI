import assert from 'node:assert/strict';
import test from 'node:test';
import { getWorkspaceStatus } from '../../src/renderer/workspace-status.ts';

const now = 1_000;
const visit = {
  phase: 'idle', status: 'Ready', active: false, canStart: true, canStop: false,
  canResume: false, canAcknowledge: false, pending: 0, tasks: { review: 'Waiting', test: 'Waiting' }, findings: [],
};
const savedFinding = { task: 'review', deliveryId: 'fixture-review', acknowledged: false, note: 'Fixture finding' };
const done = {
  ...visit, phase: 'complete', canStart: false, canAcknowledge: true, pending: 2,
  findings: [savedFinding, { ...savedFinding, task: 'test', deliveryId: 'fixture-test' }],
};
const status = overrides => getWorkspaceStatus({
  visit, visitError: false, m1: { status: 'idle' }, m1Busy: false, m1Error: false, now, ...overrides,
});

test('the local journal cannot establish M1 readiness', () => {
  const { readiness: [lead, reviewer], inbox } = status();
  assert.equal(lead.station.id, 'local-lead');
  assert.equal(lead.tone, 'ready');
  assert.equal(reviewer.station.id, 'gemma-reviewer');
  assert.equal(reviewer.title, 'M1 unchecked');
  assert.deepEqual(inbox, []);
});

test('a saved checkpoint exposes Resume and a stopped review removes it', () => {
  const held = { ...visit, phase: 'running', canStart: false, canResume: true };
  assert.deepEqual(status({ visit: held }).inbox.map(item => item.action), ['resume']);
  assert.deepEqual(status({ visit: held, visitPending: 'resume' }).inbox.map(item => item.action), ['resume']);
  assert.deepEqual(status({ visit: { ...held, phase: 'stopped', canResume: false } }).inbox, []);
});

test('two findings produce one grouped receipt action and acknowledged findings clear the inbox', () => {
  assert.deepEqual(status({ visit: done }).inbox.map(item => item.action), ['acknowledge']);
  assert.deepEqual(status({ visit: { ...done, canAcknowledge: false } }).inbox.map(item => item.action), ['view-visit']);
  const acknowledged = {
    ...done, canStart: true, canAcknowledge: false, pending: 0,
    findings: done.findings.map(item => ({ ...item, acknowledged: true })),
  };
  assert.deepEqual(status({ visit: acknowledged }).inbox, []);
});

test('read failures suppress previously available approval actions and readiness', () => {
  const { readiness, inbox } = status({
    visit: done, visitError: true,
    m1: { status: 'idle', pairing: 'paired', pairExpires: now + 1 }, m1Error: true,
  });
  assert.deepEqual(readiness.map(card => card.title), ['Status unconfirmed', 'Status unconfirmed']);
  assert.deepEqual(inbox.map(item => item.action), ['check-practice', 'view-handoff']);
  assert.equal(inbox[1].title, 'Check the Hello! handoff');
});

test('an open DOSAI-Link and a memory hold do not make the M1 ready', () => {
  const standby = status({ m1: { status: 'idle', pairing: 'standby' } });
  assert.equal(standby.readiness[1].title, 'Awaiting pairing');
  assert.deepEqual(standby.inbox, []);
  const held = status({ m1: { status: 'idle', pairing: 'memory' } });
  assert.equal(held.readiness[1].title, 'Memory hold');
  assert.deepEqual(held.inbox.map(item => item.action), ['view-handoff']);
});

test('only a current pairing exposes the transfer review', () => {
  const paired = status({ m1: { status: 'idle', pairing: 'paired', pairExpires: now + 1 } });
  assert.equal(paired.readiness[1].title, 'Ready for transfer review');
  assert.equal(paired.inbox[0].title, 'Review the Hello! transfer');
  for (const pairExpires of [now, undefined]) {
    const expired = status({ m1: { status: 'idle', pairing: 'paired', pairExpires } });
    assert.equal(expired.readiness[1].title, 'Pairing expired');
    assert.deepEqual(expired.inbox, []);
  }
});

test('delivery, native approval and lead receipt remain separate milestones', () => {
  const delivered = status({ m1: { status: 'waiting', progress: 'delivered' } });
  assert.equal(delivered.inbox[0].title, 'Open DOSAI-Reviewer on the M1');
  const requested = status({ visit: done, m1: { status: 'waiting', progress: 'requested' } });
  assert.deepEqual(requested.inbox.map(item => item.action), ['acknowledge', 'view-handoff']);
  assert.equal(requested.readiness[1].title, 'M1 approval requested');
  const approved = status({ m1: { status: 'waiting', progress: 'approved' } });
  assert.deepEqual(approved.inbox, []);
  assert.equal(approved.readiness[1].title, 'Waiting for a report');
  assert.equal(status({ m1: { status: 'complete' } }).readiness[1].title, 'Report saved');
  const received = status({ m1: { status: 'complete', leadDeliveryId: 'fixture-delivery' } });
  assert.equal(received.readiness[1].title, 'Report received');
  assert.deepEqual(received.inbox, []);
});

test('a held or stopped handoff does not surface an earlier approval request', () => {
  const held = status({ m1: { status: 'held', progress: 'requested' } });
  assert.equal(held.inbox[0].title, 'Check the M1 reviewer');
  const stopped = status({ m1: { status: 'stopped', progress: 'requested' } });
  assert.equal(stopped.readiness[1].title, 'Intake stopped');
  assert.deepEqual(stopped.inbox, []);
});
