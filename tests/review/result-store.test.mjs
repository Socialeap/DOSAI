import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { DOSAI_REVIEW_SAMPLE as config } from '../../src/contracts/review-session.ts';
import { createReviewResultStore } from '../../src/main/review/result-store.ts';
import { ReviewSessionEngine } from '../../src/main/review/session-engine.ts';
import { openJournal } from '../../src/main/tagged-handoff/relay-journal.mjs';
import { createReviewSummary } from '../../src/renderer/review-summary.ts';

const ref = ({ plan: { sessionId, planSha256 } }) => ({ sessionId, planSha256 });

function reportFor(session, lane) {
  return {
    ...ref(session), lane, candidateSha: config.head,
    handoffId: session.handoffs.find(handoff => handoff.lane === lane).handoffId,
    verdict: 'Findings', findings: 1,
  };
}

function setup(t) {
  const profile = mkdtempSync(join(tmpdir(), 'dosai-review-result-'));
  const file = join(profile, 'manual-review', 'results.sqlite');
  const opened = [];
  t.after(() => {
    for (const store of opened) store.close();
    rmSync(profile, { recursive: true });
  });
  return {
    file,
    pair: join(profile, 'reports.dosai-review'),
    open() {
      const store = createReviewResultStore(profile);
      opened.push(store);
      return { store, engine: new ReviewSessionEngine(undefined, undefined, store) };
    },
  };
}

async function approve(engine) {
  const prepared = await engine.prepare(config);
  return engine.requestApproval(ref(prepared), async () => true);
}

test('a stopped result survives reopening the local store without restoring handoff authority', async t => {
  const h = setup(t);
  const { store, engine } = h.open();
  assert.equal(await engine.getSession(), null);
  const active = await approve(engine);
  const report = reportFor(active, 'correctness');
  const outstanding = reportFor(active, 'test-coverage');
  await engine.recordReport(report);
  const stopped = await engine.stop(ref(active));
  assert.equal(stopped.status, 'stopped');
  assert.deepEqual(stopped.handoffs, []);
  store.close();

  const reopened = h.open();
  const saved = await reopened.engine.getSession();
  assert.deepEqual(saved, {
    version: 1, config, status: 'stopped',
    reports: [{ lane: 'correctness', verdict: 'Findings', findings: 1, provenance: 'OPERATOR_RECORDED_UNVERIFIED' }],
  });
  assert.equal(statSync(h.file).mode & 0o777, 0o600);
  const db = new DatabaseSync(h.file, { readOnly: true });
  t.after(() => db.close());
  const stored = JSON.stringify(db.prepare('SELECT snapshot FROM checkpoints').all());
  for (const id of [active.plan.sessionId, ...active.handoffs.map(handoff => handoff.handoffId)]) {
    assert.equal(stored.includes(id), false);
  }
  assert.doesNotMatch(stored, /sessionId|handoffId|planSha256|approvalExpiresAt|locally-approved/);
  await assert.rejects(reopened.engine.recordReport(outstanding), /no longer current/);
  await assert.rejects(reopened.engine.requestApproval(ref(active), () => assert.fail('Reopened authority')), /no longer current/);
  const next = await reopened.engine.prepare(config);
  assert.equal(next.status, 'awaiting-approval');
  assert.deepEqual(next.handoffs, []);
  assert.notEqual(next.plan.sessionId, active.plan.sessionId);
});

test('partial and complete results restore separately from the live session', async t => {
  const h = setup(t);
  const { store, engine } = h.open();
  const active = await approve(engine);
  await engine.recordReport(reportFor(active, 'correctness'));
  // No Stop or other lifecycle callback is required for the recorded report to survive.
  const interrupted = await h.open().engine.getSession();
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(interrupted.reports.length, 1);
  assert.equal(createReviewSummary(interrupted), null);
  const complete = await engine.recordReport(reportFor(active, 'test-coverage'));
  store.close();
  const restored = await h.open().engine.getSession();
  assert.equal(restored.status, 'complete');
  assert.deepEqual(createReviewSummary(restored), createReviewSummary(complete));
  assert.equal('handoffs' in restored, false);
});

test('Stop after both reports persists the result without retaining approval authority', async t => {
  const h = setup(t);
  const { store, engine } = h.open();
  const active = await approve(engine);
  const first = reportFor(active, 'correctness');
  const second = reportFor(active, 'test-coverage');
  await engine.recordReport(first);
  const complete = await engine.recordReport(second);

  const stopped = await engine.stop(ref(active));
  assert.equal(stopped.status, 'stopped');
  assert.deepEqual(stopped.handoffs, []);
  assert.deepEqual(stopped.reports, complete.reports);
  await assert.rejects(engine.recordReport(second), /outstanding/);
  const checkpoint = store.read();
  await engine.stop(ref(active));
  assert.deepEqual(store.read(), checkpoint);
  store.close();

  const restored = await h.open().engine.getSession();
  assert.equal(restored.status, 'stopped');
  assert.deepEqual(createReviewSummary(restored), createReviewSummary(complete));
  assert.equal('handoffs' in restored, false);
});

function reportPair(active) {
  const [correctness, coverage] = active.handoffs;
  return [
    'DOSAI-REVIEW-REPORTS/1',
    'candidate\t' + config.head,
    'patch-sha256\t' + config.patchSha256,
    ['correctness', correctness.handoffId, 'No findings', '0'].join('\t'),
    ['test-coverage', coverage.handoffId, 'Incomplete', '2'].join('\t'),
  ].join('\n') + '\n';
}

test('an approved import commits two reports together, and both survive Stop and reopen', async t => {
  const h = setup(t);
  const { store, engine } = h.open();
  const active = await approve(engine);
  writeFileSync(h.pair, reportPair(active));
  const reader = new DatabaseSync(h.file, { readOnly: true });
  try {
    reader.exec('BEGIN');
    reader.prepare('SELECT MAX(revision) FROM checkpoints').get();
    await assert.rejects(engine.importReports(ref(active), async () => h.pair), /could not be saved/);
    assert.deepEqual(store.read(), { revision: 0, result: null });
    assert.deepEqual((await engine.getSession()).reports, []);
  } finally {
    reader.close();
  }

  const imported = await engine.importReports(ref(active), async () => h.pair);
  assert.equal(imported.status, 'complete');
  assert.deepEqual(imported.handoffs, []);
  assert.equal(store.read().revision, 1);
  assert.deepEqual(imported.reports.map(r => [r.lane, r.verdict, r.findings]), [
    ['correctness', 'No findings', 0], ['test-coverage', 'Incomplete', 2],
  ]);
  assert.deepEqual(imported.receipt.body.events.map(e => e.type), [
    'prepared', 'locally-approved', 'report-recorded', 'report-recorded', 'completed',
  ]);
  const never = () => assert.fail('Replayed import opened a file picker');
  await assert.rejects(engine.importReports(ref(active), never), /outstanding/);
  const stopped = await engine.stop(ref(active));
  await assert.rejects(engine.importReports(ref(active), never), /outstanding/);
  const checkpoint = store.read();
  assert.equal(checkpoint.revision, 2);
  store.close();

  const reopened = h.open();
  const restored = await reopened.engine.getSession();
  assert.equal(restored.status, 'stopped');
  assert.deepEqual(createReviewSummary(restored), createReviewSummary(stopped));
  assert.equal('handoffs' in restored, false);
  assert.deepEqual(reopened.store.read(), checkpoint);
  assert.doesNotMatch(JSON.stringify(checkpoint), /handoffId|sessionId|planSha256/);
});

test('a partial, oversized, linked or wrong-scope import records neither report', async t => {
  const h = setup(t);
  const { store, engine } = h.open();
  const active = await approve(engine);
  const pair = reportPair(active);
  for (const invalid of [
    pair.replace(active.handoffs[1].handoffId, active.handoffs[0].handoffId),
    pair.replace('Incomplete\t2', 'Findings\t0'),
    pair.replace('test-coverage\t', 'correctness\t'),
    pair.replace(config.head, config.base),
    pair.replace(config.patchSha256, '1'.repeat(64)),
    pair.trimEnd() + '\textra\n',
    pair + ' '.repeat(1024),
  ]) {
    writeFileSync(h.pair, invalid);
    await assert.rejects(engine.importReports(ref(active), async () => h.pair), /file|candidate|handoff|finding/);
    assert.deepEqual(store.read(), { revision: 0, result: null });
    assert.deepEqual((await engine.getSession()).reports, []);
  }
  writeFileSync(h.pair, pair);
  symlinkSync(h.pair, h.pair + '.linked.dosai-review');
  await assert.rejects(engine.importReports(ref(active), async () => h.pair + '.linked.dosai-review'), /invalid/);
  assert.deepEqual(await engine.getSession(), active);
});

test('Stop while the picker is open rejects the selected file and preserves the stopped checkpoint', async t => {
  const h = setup(t);
  const { store, engine } = h.open();
  const active = await approve(engine);
  writeFileSync(h.pair, reportPair(active));
  const picker = Promise.withResolvers();
  const pending = engine.importReports(ref(active), () => picker.promise);
  await assert.rejects(engine.importReports(ref(active), () => assert.fail('Second picker')), /already/);
  await engine.stop(ref(active));
  const checkpoint = store.read();
  picker.resolve(h.pair);
  await assert.rejects(pending, /outstanding/);
  assert.deepEqual(checkpoint, { revision: 1, result: { version: 1, config, status: 'stopped', reports: [] } });
  assert.deepEqual(store.read(), checkpoint);
});

test('a locked result store leaves a report unrecorded and fences Stop before a retry', async t => {
  const h = setup(t);
  const { store, engine } = h.open();
  const active = await approve(engine);
  const reader = new DatabaseSync(h.file, { readOnly: true });
  t.after(() => reader.close());
  const lock = () => {
    reader.exec('BEGIN');
    reader.prepare('SELECT MAX(revision) FROM checkpoints').get();
  };
  const first = reportFor(active, 'correctness');
  const second = reportFor(active, 'test-coverage');
  lock();
  await assert.rejects(engine.recordReport(first), /could not be saved/);
  assert.equal((await engine.getSession()).reports.length, 0);
  reader.exec('ROLLBACK');
  await engine.recordReport(first);

  lock();
  await assert.rejects(engine.stop(ref(active)), /could not be saved/);
  const unsaved = await engine.getSession();
  assert.equal(unsaved.status, 'stopped');
  assert.equal(unsaved.stopSaveFailure, 'retryable');
  assert.deepEqual(unsaved.handoffs, []);
  await assert.rejects(engine.recordReport(second), /outstanding/);
  assert.equal(store.read().result.status, 'interrupted');
  reader.exec('ROLLBACK');
  const stopped = await engine.stop(ref(active));
  assert.equal(stopped.stopSaveFailure, undefined);
  assert.equal(stopped.receipt.body.events.filter(event => event.type === 'stopped').length, 1);
  assert.equal(store.read().result.status, 'stopped');
});

test('a stale window cannot overwrite a newer saved review result', async t => {
  const h = setup(t);
  const first = h.open();
  const second = h.open();
  const older = await approve(first.engine);
  const newer = await approve(second.engine);
  await second.engine.recordReport(reportFor(newer, 'test-coverage'));
  const latest = second.store.read();
  await assert.rejects(first.engine.recordReport(reportFor(older, 'correctness')), /could not be saved/);
  await assert.rejects(first.engine.stop(ref(older)), /a newer review result exists/);
  const conflicted = await first.engine.getSession();
  assert.equal(conflicted.status, 'stopped');
  assert.equal(conflicted.stopSaveFailure, 'conflict');
  assert.deepEqual(conflicted.handoffs, []);
  await assert.rejects(first.engine.recordReport(reportFor(older, 'test-coverage')), /outstanding/);
  assert.deepEqual(second.store.read(), latest);
  assert.equal((await first.engine.prepare(config)).status, 'awaiting-approval');
});

test('the store rejects persisted active state and unexpected authority fields', async t => {
  const h = setup(t);
  const { store, engine } = h.open();
  assert.equal(store.read().result, null);
  const db = openJournal(h.file);
  t.after(() => db.close());
  let revision = 0;
  for (const state of [
    { version: 1, config, status: 'active', reports: [] },
    { version: 1, config, status: 'stopped', reports: [], handoffs: [] },
    { version: 1, config, status: 'complete', reports: [] },
  ]) {
    revision = db.append(revision, state).revision;
    await assert.rejects(engine.getSession(), /Invalid/);
    await assert.rejects(engine.prepare(config), /Invalid/);
  }
});
