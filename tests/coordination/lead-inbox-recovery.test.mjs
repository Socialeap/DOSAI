import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { openProject } from '../../tools/coordination-prototype/project-store.mjs';
import { createRoleReviewBroker } from '../../tools/local-coordination-pilot/broker.mjs';
import { createRoleBasedFixtureReview } from '../../tools/local-coordination-pilot/managed-review.mjs';
import { mountDashboard } from '../fixtures/coordination/dashboard-dom.mjs';

const config = JSON.parse(readFileSync(new URL('../../tools/coordination-prototype/role-review.example.json', import.meta.url)));
config.version = 2;
config.assignments.coverageReviewer = 'reviewer-b';
const options = { mode: 'role-review', roleConfig: Buffer.from(JSON.stringify(config)) };
const approved = { confirm: () => true };
const noop = () => {};

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dosai-inbox-recovery-'));
  const path = join(root, 'project.sqlite');
  const handles = new Set();
  function track(db) { handles.add(db); return db; }
  function close(db) { db.close(); handles.delete(db); }
  t.after(() => {
    for (const db of handles) db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const open = () => track(openProject(path, options));
  return { project: open(), open, close, sql: () => track(new DatabaseSync(path)), path };
}

async function complete(project) {
  const review = createRoleBasedFixtureReview(project, noop, approved);
  const saved = await review.run();
  assert.equal(saved.phase, 'complete', saved.notice);
  assert.equal(saved.leadInbox.pending, 2);
  assert.equal(saved.deliveryUnconfirmed, undefined);
  return saved;
}

test('reordered progress, duplicate assignment and duplicate result cannot add a second effect', t => {
  const { project } = fixture(t);
  project.claimExecution();
  project.start(project.snapshot().roles);
  const broker = createRoleReviewBroker(project);
  const lead = broker.bind('lead-fixture');
  const reviewer = broker.bind('reviewer-a');
  const assign = () => lead.call('dosai_assign_review', { expectedRevision: 0, task: 'review' });
  const progress = revision => reviewer.call('dosai_report_review', { expectedRevision: revision, note: 'checking' });
  const finish = revision => reviewer.call('dosai_complete_review', { expectedRevision: revision, note: 'missing_validation' });
  assert.throws(() => progress(0));
  const assigned = assign();
  assert.throws(assign);
  reviewer.call('dosai_context_get', { id: 'live-plan', section: 'delivery-rules' });
  assert.throws(() => finish(assigned.revision));
  const checking = progress(assigned.revision);
  assert.throws(() => progress(assigned.revision));
  finish(checking.revision);
  const saved = project.snapshot();
  assert.throws(() => finish(checking.revision));
  assert.throws(() => progress(checking.revision));
  assert.deepEqual(saved.events.map(event => event.type), ['assignment', 'progress', 'result']);
  assert.equal(saved.leadInbox.pending, 1);
  assert.deepEqual(project.snapshot(), saved);
});

test('disconnect during grouped delivery survives relaunch as a hold without reissue or stale confirmation', async t => {
  const { project, open, close, path } = fixture(t);
  const saved = await complete(project);
  const findings = saved.leadInbox.items.map(({ deliveryId, resultDigest }) => ({ deliveryId, resultDigest }));
  const deliveryIds = findings.map(item => item.deliveryId);
  const release = project.claimExecution();
  const broker = createRoleReviewBroker(project, { acknowledgeBatch: findings });
  const lead = broker.bind(saved.roles.lead);
  const confirm = generation => lead.call('dosai_confirm_inbox', { generation });
  assert.throws(() => confirm('0'.repeat(32)));
  const packet = lead.call('dosai_read_inbox', {});
  assert.equal(packet.items.length, 2);
  assert.throws(() => confirm('0'.repeat(32)));
  lead.close();
  assert.throws(() => confirm(packet.generation));
  release();
  close(project);
  assert.throws(() => openProject(path, { ...options, roleConfig: Buffer.concat([options.roleConfig, Buffer.from(' ')]) }), /scope/);

  const next = open();
  const review = createRoleBasedFixtureReview(next, noop, { confirm: assert.fail });
  const { nodes } = mountDashboard({ dosaiProject: { view: async () => review.view(), subscribe: noop } });
  await setImmediate();
  assert.match(nodes.get('session-status').textContent, /delivery unconfirmed/i);
  assert.equal(nodes.get('ack-test').disabled, true);
  assert.equal(nodes.get('ack-review').disabled, true);
  assert.equal(nodes.get('ack-both').disabled, true);
  assert.equal(nodes.get('stop').disabled, false);
  assert.throws(() => createRoleReviewBroker(next, { acknowledgeBatch: findings }));
  await review.run();
  await review.resume();
  await review.acknowledge(deliveryIds);
  assert.equal(review.view().deliveryUnconfirmed, true);
  assert.deepEqual(next.snapshot().events, saved.events);
  assert.deepEqual(next.snapshot().contextReceipts, saved.contextReceipts);
  assert.deepEqual(next.snapshot().leadInbox, saved.leadInbox);
  assert.equal(review.stop().phase, 'stopped');
  close(next);
  const stopped = open().snapshot();
  assert.equal(stopped.phase, 'stopped');
  assert.equal(stopped.deliveryUnconfirmed, true);
  assert.equal(stopped.leadInbox.pending, 2);
});

test('quit on first outbound IPC packet cannot restart the original review or claim receipt', async t => {
  const { project, close, open } = fixture(t);
  let quit;
  const review = createRoleBasedFixtureReview(project, record => {
    if (record.deliveryUnconfirmed && record.active && !quit) quit = review.shutdown();
  }, approved);
  await review.run();
  assert.ok(quit);
  await quit;
  close(project);
  const restored = createRoleBasedFixtureReview(open(), noop, { confirm: assert.fail });
  const saved = await restored.run();
  assert.equal(saved.deliveryUnconfirmed, true);
  assert.equal(saved.events.length, 6);
  assert.equal(saved.contextReceipts.length, 2);
  assert.equal(saved.leadInbox.pending, 2);
  assert.match(saved.notice, /unconfirmed/i);
});

test('lost reply after a committed acknowledgment restores that exact outcome without dispatch', async t => {
  const { project, close, open } = fixture(t);
  const saved = await complete(project);
  const { deliveryId, resultDigest } = saved.leadInbox.items[0];
  project.claimExecution();
  const lead = createRoleReviewBroker(project, { acknowledgeId: deliveryId }).bind(saved.roles.lead);
  const { generation } = lead.call('dosai_read_inbox', {});
  lead.call('dosai_confirm_inbox', { generation });
  assert.throws(() => lead.call('dosai_confirm_inbox', { generation }));
  lead.call('dosai_acknowledge_result', { deliveryId, generation, resultDigest });
  close(project);
  const review = createRoleBasedFixtureReview(open(), noop, { confirm: assert.fail });
  const recovered = await review.acknowledge(deliveryId);
  assert.equal(recovered.leadInbox.pending, 1);
  assert.equal(recovered.leadInbox.items[0].acknowledged, true);
  assert.deepEqual(recovered.events, saved.events);
});

test('writer lock before acknowledgment holds the update until a new approval, without repeating reviews', async t => {
  const { project, sql } = fixture(t);
  const saved = await complete(project);
  const { deliveryId } = saved.leadInbox.items[0];
  const lock = sql();
  let packetSeen = false;
  let locked = false;
  let approvals = 0;
  const review = createRoleBasedFixtureReview(project, state => {
    if (state.deliveryUnconfirmed) packetSeen = true;
    if (packetSeen && !state.deliveryUnconfirmed && !locked) {
      lock.exec('BEGIN IMMEDIATE');
      locked = true;
    }
  }, { confirm() { approvals++; return true; } });
  const held = await review.acknowledge(deliveryId);
  assert.equal(locked, true);
  assert.match(held.notice, /database busy/i);
  assert.deepEqual(held.leadInbox, saved.leadInbox);
  lock.exec('ROLLBACK');
  await setImmediate();
  assert.equal(approvals, 1);
  assert.equal(project.snapshot().leadInbox.pending, 2);
  const recovered = await review.acknowledge(deliveryId);
  assert.equal(approvals, 2);
  assert.equal(recovered.leadInbox.pending, 1);
  assert.deepEqual(recovered.events, saved.events);
  assert.deepEqual(recovered.contextReceipts, saved.contextReceipts);
});

test('a blocked packet confirmation keeps the hold after the SQLite lock is released and the app reopens', async t => {
  const { project, close, open, sql } = fixture(t);
  const saved = await complete(project);
  const lock = sql();
  let locked = false;
  const review = createRoleBasedFixtureReview(project, state => {
    if (!locked && state.deliveryUnconfirmed) {
      lock.exec('BEGIN IMMEDIATE');
      locked = true;
    }
  }, approved);
  const id = saved.leadInbox.items[0].deliveryId;
  const held = await review.acknowledge(id);
  assert.equal(locked, true);
  assert.match(held.notice, /delivery unconfirmed/i);
  lock.exec('ROLLBACK');
  close(project);
  const restored = createRoleBasedFixtureReview(open(), noop, { confirm: assert.fail });
  const after = await restored.acknowledge(id);
  assert.equal(after.deliveryUnconfirmed, true);
  assert.deepEqual(after.events, saved.events);
  assert.deepEqual(after.leadInbox, saved.leadInbox);
});

test('busy Stop blocks further approvals and requires verified persistence before reporting stopped', async t => {
  const { project, sql, open } = fixture(t);
  const saved = await complete(project);
  const lock = sql();
  const review = createRoleBasedFixtureReview(project, noop, { confirm: assert.fail });
  lock.exec('BEGIN IMMEDIATE');
  const held = review.stop();
  assert.equal(held.stopPending, true);
  assert.match(held.notice, /Stop not saved/);
  assert.equal(held.phase, 'complete');
  lock.exec('ROLLBACK');
  await review.acknowledge(saved.leadInbox.items[0].deliveryId);
  assert.equal(review.stop().phase, 'stopped');
  const next = open().snapshot();
  assert.equal(next.phase, 'stopped');
  assert.deepEqual(next.leadInbox, saved.leadInbox);
});

test('v4 data remains viewable without inventing evidence of delivery or authorizing a send', async t => {
  const { project, close, open, sql } = fixture(t);
  const saved = await complete(project);
  close(project);
  const legacy = sql();
  legacy.exec('ALTER TABLE team DROP COLUMN inbox_flight; PRAGMA user_version=4;');
  const original = open();
  const review = createRoleBasedFixtureReview(original, noop, { confirm: assert.fail });
  const restored = await review.acknowledge(saved.leadInbox.items[0].deliveryId);
  assert.deepEqual(restored.leadInbox, saved.leadInbox);
  assert.match(restored.notice, /read-only/);
  assert.equal(legacy.prepare('PRAGMA user_version').get().user_version, 4);
  assert.equal(review.stop().phase, 'stopped');
});
