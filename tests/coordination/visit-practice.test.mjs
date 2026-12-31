import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

import { openVisitPractice } from '../../src/main/offline-practice/visit-practice.mjs';
import { bindOriginal, bindPatched } from '../../src/main/offline-practice/visit-form.mjs';
import { runVisitCases } from '../../src/main/offline-practice/visit-fixture.mjs';

const originalHash = 'a7c189526a4462327563f4e01c6db72be46ed78b250249711d336af9d4f45f92';
const patchedHash = '79c83d338c5619b66bb9f53afbb69b7a1200080ba52984ca01a76cc8debc5da2';

function contentHash(bind) {
  const source = bind.toString().split('\n').slice(1, -1).map(line => line.replace(/^  /, '')).join('\n') + '\n';
  return createHash('sha256').update(source).digest('hex');
}

function store(root, operation) {
  const db = new DatabaseSync(join(root, 'visit-1.sqlite'), { readOnly: true });
  try { return operation(db); } finally { db.close(); }
}

async function checkpoint(practice) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const view = practice.getSnapshot();
    if (view.tasks.review === 'Done' && view.tasks.test === 'Working') return view;
    await delay(10);
  }
  assert.fail('The baseline and unfinished verifier were not saved.');
}

test('the compiled Visit preferences handlers match the pinned T3 scripts', () => {
  assert.equal(contentHash(bindOriginal), originalHash);
  assert.equal(contentHash(bindPatched), patchedHash);
  assert.deepEqual(runVisitCases(bindOriginal), { emptyFocus: 0, validPassed: true });
  assert.deepEqual(runVisitCases(bindPatched), { emptyFocus: 1, validPassed: true });
});

test('interruption, declined and approved scoped Resume, and one durable grouped receipt', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dosai-visit-practice-'));
  let practice;
  t.after(async () => {
    await practice?.close();
    rmSync(root, { recursive: true });
  });
  const plans = [];
  let answerResume;
  let resumeApproval = new Promise(resolve => { answerResume = resolve; });
  function confirm(plan, digest, signal) {
    plans.push({ plan, digest });
    assert.equal(plan.externalCostLimitCents, 0);
    assert.equal(signal.aborted, false);
    return plan.mode === 'offline-local-mcp-resume' ? resumeApproval : true;
  }
  practice = openVisitPractice(root, confirm, { verifyDelayMs: 3_000, resumeDelayMs: 25 });
  const start = practice.start();
  await checkpoint(practice);
  await practice.interrupt();
  await start;
  await practice.close();
  const scopedReads = store(root, db => db.prepare('SELECT * FROM context_read_receipt ORDER BY task').all());
  assert.equal(scopedReads.length, 2);

  practice = openVisitPractice(root, confirm, { resumeDelayMs: 25 });
  assert.equal(practice.getSnapshot().tasks.test, 'Waiting to resume');
  const checkpointActivity = practice.getSnapshot().activity;
  assert.equal(checkpointActivity.length, 5);
  const declined = practice.resume();
  await Promise.resolve();
  assert.equal(practice.getSnapshot().tasks.test, 'Waiting to resume');
  answerResume(false);
  assert.equal((await declined).tasks.test, 'Waiting to resume');
  assert.equal(practice.getSnapshot().status, 'Resume declined');
  assert.deepEqual(practice.getSnapshot().activity, checkpointActivity);

  resumeApproval = new Promise(resolve => { answerResume = resolve; });
  const resumed = practice.resume();
  await Promise.resolve();
  assert.equal(plans.at(-1).plan.task, 'test');
  assert.equal(plans.at(-1).plan.checkpointRevision, 5);
  assert.notEqual(plans.at(-1).digest, plans.at(-2).digest);
  answerResume(true);
  await checkpoint(practice);
  const complete = await resumed;
  assert.equal(complete.tasks.test, 'Done');
  assert.match(complete.findings[1].note, /2\/2/);
  assert.equal(complete.activity.some(item => item.kind === 'receipt'), false);
  const ids = complete.findings.map(finding => finding.deliveryId);
  const before = plans.length;
  assert.equal((await practice.acknowledge([ids[0], ids[0]])).pending, 2);
  assert.equal(plans.length, before);
  assert.equal((await practice.acknowledge(ids)).pending, 0);
  const acknowledgedActivity = practice.getSnapshot().activity;
  assert.equal(acknowledgedActivity[0].label, 'Both findings acknowledged');
  assert.equal(acknowledgedActivity.filter(item => item.kind === 'receipt').length, 1);
  assert.equal(new Set(acknowledgedActivity.map(item => item.id)).size, 7);
  assert.equal(plans.length, before + 1);
  assert.equal(plans.at(-1).plan.mode, 'offline-lead-batch-acknowledgment');
  assert.deepEqual(plans.at(-1).plan.findings.map(finding => finding.deliveryId), ids);
  await practice.close();

  practice = openVisitPractice(root, confirm);
  assert.equal(practice.getSnapshot().pending, 0);
  assert.deepEqual(practice.getSnapshot().activity, acknowledgedActivity);
  assert.equal(practice.getSnapshot().canStart, true);
  assert.deepEqual(store(root, db => db.prepare('SELECT * FROM context_read_receipt ORDER BY task').all()), scopedReads);
  const receipt = store(root, db => db.prepare(`SELECT count(acknowledged_generation) AS count,
    count(DISTINCT acknowledged_generation) AS generations FROM lead_delivery`).get());
  assert.deepEqual({ ...receipt }, { count: 2, generations: 1 });
});

test('Stop seals the saved run, preserves the baseline and bars Resume after relaunch', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dosai-stop-practice-'));
  let practice;
  t.after(async () => {
    await practice?.close();
    rmSync(root, { recursive: true });
  });
  let approvals = 0;
  const approve = () => { approvals++; return true; };
  practice = openVisitPractice(root, approve, { verifyDelayMs: 3_000 });
  const start = practice.start();
  await checkpoint(practice);
  assert.equal(practice.stop().phase, 'stopped');
  await start;
  await practice.close();

  practice = openVisitPractice(root, approve, { verifyDelayMs: 0 });
  const stopped = await practice.resume();
  assert.equal(approvals, 1);
  assert.equal(stopped.canResume, false);
  assert.deepEqual(stopped.tasks, { review: 'Done', test: 'Stopped' });
  assert.deepEqual(stopped.findings.map(finding => finding.task), ['review']);
  assert.equal((await practice.start()).phase, 'complete');
  assert.equal(approvals, 2);
  assert.equal(store(root, db => db.prepare('SELECT count(*) AS count FROM lead_delivery').get()).count, 1);
});

test('the last confirmed receipt survives a stopped rehearsal, Cancel and relaunch', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dosai-last-saved-receipt-'));
  let approveReceipt = true;
  const confirm = plan => plan.mode !== 'offline-lead-batch-acknowledgment' || approveReceipt;
  let practice = openVisitPractice(root, confirm, { verifyDelayMs: 0 });
  t.after(async () => {
    await practice.close();
    rmSync(root, { recursive: true });
  });

  assert.equal(practice.getSnapshot().lastSavedReceipt, undefined);
  const first = await practice.start();
  const confirmed = await practice.acknowledge(first.findings.map(item => item.deliveryId));
  const receipt = confirmed.lastSavedReceipt;
  assert.equal(receipt.rehearsal, 1);
  assert.deepEqual(receipt.findings, first.findings.map(({ task, note }) => ({ task, note })));
  await practice.close();

  practice = openVisitPractice(root, confirm, { verifyDelayMs: 3_000 });
  const next = practice.start();
  const running = await checkpoint(practice);
  assert.deepEqual(running.lastSavedReceipt, receipt);
  assert.equal(running.activity.some(item => item.kind === 'receipt'), false);
  practice.stop();
  await next;
  await practice.close();

  practice = openVisitPractice(root, confirm, { verifyDelayMs: 0 });
  const third = await practice.start();
  assert.deepEqual(third.lastSavedReceipt, receipt);
  const thirdIds = third.findings.map(item => item.deliveryId);
  assert.ok(thirdIds.every(id => first.findings.every(item => item.deliveryId !== id)));
  approveReceipt = false;
  const cancelled = await practice.acknowledge(thirdIds);
  assert.equal(cancelled.pending, 2);
  assert.deepEqual(cancelled.lastSavedReceipt, receipt);
  assert.equal(cancelled.activity.some(item => item.kind === 'receipt'), false);
  await practice.close();

  practice = openVisitPractice(root, confirm);
  const restored = practice.getSnapshot();
  assert.deepEqual(restored.lastSavedReceipt, receipt);
  assert.deepEqual(restored.findings, cancelled.findings);
  assert.equal(restored.activity.some(item => item.kind === 'receipt'), false);
  approveReceipt = true;
  const latest = await practice.acknowledge(thirdIds);
  assert.equal(latest.lastSavedReceipt.rehearsal, 3);
  assert.notEqual(latest.lastSavedReceipt.id, receipt.id);
  assert.equal(latest.activity.filter(item => item.kind === 'receipt').length, 1);
});
