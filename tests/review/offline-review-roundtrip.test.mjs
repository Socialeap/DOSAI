import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { DOSAI_REVIEW_SAMPLE as sample } from '../../src/contracts/review-session.ts';
import { createGemmaAssignment } from '../../src/main/review/gemma-assignment.ts';
import { createGemmaAssignmentStore } from '../../src/main/review/gemma-assignment-store.ts';
import { createGemmaFixtureStore } from '../../src/main/review/gemma-fixture-store.ts';
import { createReviewResultStore } from '../../src/main/review/result-store.ts';
import { createReviewSummary } from '../../src/renderer/review-summary.ts';
import { createBoundedGemmaReview, gemmaPlanSha256 } from '../../tools/local-coordination-pilot/gemma-review-preflight.mjs';
import { writeFixtureReportPair } from '../fixtures/review/offline-report-pair.mjs';
import { browserWindows, confirmation, fileSelection, renderer } from './review-electron-fixture.mjs';

const electron = new URL('./review-electron-fixture.mjs', import.meta.url).href;
const fixtureCli = fileURLToPath(new URL('../fixtures/review/offline-report-pair.mjs', import.meta.url));
const preload = new URL('../../src/preload/review-bridge.ts', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') return { url: electron, shortCircuit: true };
    if (context.parentURL === preload.href && specifier === '../contracts/ipc') {
      return nextResolve('../contracts/ipc.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

const { registerReviewIpc } = await import('../../src/main/ipc/register-review-ipc.ts');
const { createReviewBridge } = await import(preload.href);
hooks.deregister();

function openWindow() {
  const frame = { url: 'dosai://app/' };
  const sender = Object.assign(new EventEmitter(), { id: browserWindows.size + 1, mainFrame: frame });
  const window = Object.assign(new EventEmitter(), {
    webContents: sender, isDestroyed: () => false, isFocused: () => true, isVisible: () => true,
  });
  browserWindows.set(sender, window);
  renderer.event = { sender, senderFrame: frame };
  return window;
}

const ref = ({ plan: { sessionId, planSha256 } }) => ({ sessionId, planSha256 });

test('offline reviewer fixtures take native-approved assignments through file intake, Stop and a fresh window', async t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dosai-offline-review-'));
  const store = createReviewResultStore(root);
  let reopened;
  t.after(() => {
    store.close();
    reopened?.close();
    rmSync(root, { recursive: true });
  });
  registerReviewIpc(true, store);
  const window = openWindow();
  const review = createReviewBridge();
  const pending = await review.prepare(sample);
  confirmation.respond = () => ({ response: 0 });
  fileSelection.respond = () => assert.fail('Import opened before local approval');
  const denied = await review.requestApproval(ref(pending));
  assert.equal(denied.status, 'denied');
  assert.throws(() => writeFixtureReportPair(root, denied.handoffs), /Both synthetic/);
  await assert.rejects(review.importReports(ref(denied)), /approved review/);
  assert.equal(existsSync(join(root, 'reports.dosai-review')), false);
  assert.deepEqual(store.read(), { revision: 0, result: null });

  confirmation.respond = (owner, options) => {
    assert.equal(owner, window);
    assert.equal(options.defaultId, 0);
    for (const pin of [sample.repository, sample.base, sample.head, sample.patchSha256]) {
      assert.ok((options.message + options.detail).includes(pin));
    }
    return { response: 1 };
  };
  const active = await review.requestApproval(ref(await review.prepare(sample)));
  const assignments = active.handoffs.map(({ lane, agent, handoffId }) => ({
    lane, agent, handoffId, candidateSha: active.plan.config.head, patchSha256: active.plan.config.patchSha256,
  }));
  assert.equal(assignments.length, 2);
  assert.throws(() => writeFixtureReportPair(root, [
    assignments[0], { ...assignments[1], candidateSha: sample.base },
  ]), /Unexpected synthetic review assignment/);
  assert.equal(existsSync(join(root, 'reports.dosai-review')), false);

  const wrong = join(root, 'wrong-lanes');
  mkdirSync(wrong, { mode: 0o700 });
  const swapped = writeFixtureReportPair(wrong, [
    { ...assignments[0], handoffId: assignments[1].handoffId },
    { ...assignments[1], handoffId: assignments[0].handoffId },
  ]);
  fileSelection.respond = () => ({ canceled: false, filePaths: [swapped] });
  await assert.rejects(review.importReports(ref(active)), /outstanding approved handoff/);
  assert.deepEqual(store.read(), { revision: 0, result: null });

  const fixture = spawnSync(process.execPath, [fixtureCli, root], {
    cwd: root, input: JSON.stringify(assignments), encoding: 'utf8', timeout: 5_000,
    env: { PATH: '/usr/bin:/bin', LANG: 'C' },
  });
  assert.ifError(fixture.error);
  assert.equal(fixture.status, 0, fixture.stderr);
  assert.equal(fixture.stdout, 'DOSAI_OFFLINE_REPORT_PAIR_WRITTEN\n');
  assert.equal(fixture.stderr, '');
  const report = join(root, 'reports.dosai-review');
  const contents = readFileSync(report, 'ascii');
  assert.equal(statSync(report).mode & 0o777, 0o600);
  assert.throws(() => writeFixtureReportPair(root, assignments), { code: 'EEXIST' });
  assert.equal(readFileSync(report, 'ascii'), contents);
  fileSelection.respond = (owner, options) => {
    assert.equal(owner, window);
    assert.deepEqual(options.properties, ['openFile', 'noResolveAliases']);
    return { canceled: false, filePaths: [report] };
  };
  const imported = await review.importReports(ref(active));
  assert.equal(imported.status, 'complete');
  assert.equal(store.read().revision, 1);
  assert.deepEqual(imported.reports.map(({ lane, handoffId, verdict, findings }) =>
    [lane, handoffId, verdict, findings]), [
    ['correctness', assignments[0].handoffId, 'Findings', 1],
    ['test-coverage', assignments[1].handoffId, 'Incomplete', 2],
  ]);
  assert.deepEqual(imported.receipt.body.events.map(event => event.type), [
    'prepared', 'locally-approved', 'report-recorded', 'report-recorded', 'completed',
  ]);

  const stopped = await review.stop(ref(active));
  assert.equal(stopped.status, 'stopped');
  fileSelection.respond = () => assert.fail('A stopped review opened the picker');
  await assert.rejects(review.importReports(ref(active)), /approved review/);
  unlinkSync(report);
  unlinkSync(swapped);
  const checkpoint = store.read();
  assert.equal(checkpoint.revision, 2);
  assert.doesNotMatch(JSON.stringify(checkpoint), /sessionId|handoffId|planSha256/);
  store.close();
  window.emit('closed');

  reopened = createReviewResultStore(root);
  registerReviewIpc(true, reopened);
  openWindow();
  const restored = await createReviewBridge().getSession();
  assert.equal(restored.status, 'stopped');
  assert.equal('handoffs' in restored, false);
  assert.deepEqual(createReviewSummary(restored), createReviewSummary(stopped));
  assert.deepEqual(reopened.read(), checkpoint);
});

test('a local Gemma receipt stays synthetic, fences late selection, and survives both Stop and reopening', async t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dosai-offline-gemma-'));
  const store = createReviewResultStore(root);
  const gemma = createGemmaFixtureStore(root);
  let reopened;
  let reopenedGemma;
  t.after(() => {
    store.close();
    gemma.close();
    reopened?.close();
    reopenedGemma?.close();
    rmSync(root, { recursive: true });
  });
  const path = join(root, 'result.json');
  const fixture = Buffer.from(JSON.stringify({
    status: 'COMPLETED', modelLaunchAttempted: true,
    planSha256: 'e44c88dd4b423f064a719f2352b15c9d1d363d61d2e92ff99ae05a4450c92f0e',
    outcome: { lane: 'test-coverage', verdict: 'Findings', findings: 1 },
    workerIO: { stdoutBytes: 56, stderrBytes: 0 },
  }));
  const actualPath = process.env['DOSAI_GEMMA_QA_RECEIPT'];
  writeFileSync(path, actualPath ? readFileSync(actualPath) : fixture, { mode: 0o600 });
  registerReviewIpc(true, store, gemma);
  const window = openWindow();
  const review = createReviewBridge();
  await assert.rejects(review.importGemmaFixture(path), /argument count/);
  const bad = join(root, 'bad.json');
  for (const malformed of [
    fixture.toString().replace('COMPLETED', 'HELD_OR_STOPPED'),
    fixture.toString().replace('e44c88dd', '00000000'),
    fixture.toString().replace('"findings":1', '"findings":1,"findings":1'),
    fixture.toString().replace('"findings":1', '"findings":2'),
    fixture.toString() + ' '.repeat(1024),
  ]) {
    writeFileSync(bad, malformed);
    fileSelection.respond = () => ({ canceled: false, filePaths: [bad] });
    await assert.rejects(review.importGemmaFixture(), /completed DOSAI Gemma synthetic/);
    assert.equal(await review.getGemmaFixture(), null);
  }
  confirmation.respond = () => ({ response: 1 });
  const active = await review.requestApproval(ref(await review.prepare(sample)));
  const picker = Promise.withResolvers();
  fileSelection.respond = () => picker.promise;
  const late = review.importGemmaFixture();
  const stopped = await review.stop(ref(active));
  picker.resolve({ canceled: false, filePaths: [path] });
  await assert.rejects(late, /canceled/);
  assert.equal(await review.getGemmaFixture(), null);
  assert.deepEqual(stopped.reports, []);

  fileSelection.respond = (owner, options) => {
    assert.equal(owner, window);
    assert.deepEqual(options.properties, ['openFile', 'noResolveAliases']);
    assert.match(options.title, /Gemma synthetic review/);
    return { canceled: false, filePaths: [path] };
  };
  const imported = await review.importGemmaFixture();
  assert.equal(imported.findings, 1);
  assert.match(imported.receiptSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(await review.importGemmaFixture(), imported);
  assert.deepEqual(await review.getSession(), stopped);
  unlinkSync(path);
  unlinkSync(bad);
  window.emit('closed');
  store.close();
  gemma.close();

  reopened = createReviewResultStore(root);
  reopenedGemma = createGemmaFixtureStore(root);
  registerReviewIpc(true, reopened, reopenedGemma);
  openWindow();
  const fresh = createReviewBridge();
  assert.deepEqual(await fresh.getGemmaFixture(), imported);
  const readback = await fresh.getSession();
  assert.equal(readback.status, 'stopped');
  assert.deepEqual(readback.reports, []);
});

test('an approved Gemma assignment admits only its own one-shot finding and restores it after reopen', async t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dosai-offline-gemma-assignment-'));
  const assignments = createGemmaAssignmentStore(root);
  let reopened;
  t.after(() => {
    assignments.close();
    reopened?.close();
    rmSync(root, { recursive: true });
  });
  registerReviewIpc(true, undefined, undefined, assignments);
  const owner = openWindow();
  const review = createReviewBridge();
  confirmation.respond = () => ({ response: 0 });
  assert.equal(await review.issueGemmaAssignment(), null);
  confirmation.respond = (window, options) => {
    assert.equal(window, owner);
    assert.equal(options.defaultId, 0);
    assert.match(options.detail, /separate local approval/);
    return { response: 1 };
  };
  const { assignment: first } = await review.issueGemmaAssignment();
  const picker = Promise.withResolvers();
  fileSelection.respond = () => picker.promise;
  const late = review.importGemmaAssignment(first.assignmentSha256);
  assert.equal((await review.stopGemmaAssignment(first.assignmentSha256)).status, 'stopped');
  picker.resolve({ canceled: false, filePaths: [join(root, 'late.json')] });
  await assert.rejects(late, /canceled/);
  const { assignment } = await review.issueGemmaAssignment();
  assert.notEqual(first.assignmentId, assignment.assignmentId);
  assert.notEqual(first.assignmentSha256, assignment.assignmentSha256);
  await assert.rejects(review.importGemmaAssignment(first.assignmentSha256), /exact Gemma assignment/);

  assert.throws(() => createBoundedGemmaReview({
    assignment: { ...assignment, assignmentId: first.assignmentId },
    confirm: () => assert.fail('Tampered assignment reached approval'),
    complete: () => assert.fail('Tampered assignment reached completion'),
  }), /does not match its plan/);
  const denied = createBoundedGemmaReview({
    observeWorker: () => ({ available: true, externalCostCents: 0 }),
    assignment,
    confirm: async () => gemmaPlanSha256,
    complete: () => assert.fail('Generic plan approval reached completion'),
  });
  await assert.rejects(denied.run(), /exact Gemma plan/);
  const job = createBoundedGemmaReview({
    observeWorker: () => ({ available: true, externalCostCents: 0 }),
    assignment,
    confirm: async (_plan, digest) => {
      assert.equal(digest, assignment.assignmentSha256);
      return digest;
    },
    complete: async () => Buffer.from('{"finding":"MISSING_EMPTY_INPUT_TEST"}'),
  });
  const result = {
    status: 'COMPLETED', modelLaunchAttempted: true,
    ...await job.run(), workerIO: { stdoutBytes: 56, stderrBytes: 0 },
  };
  const other = createGemmaAssignment();
  const path = join(root, 'receipt.json');
  fileSelection.respond = () => ({ canceled: false, filePaths: [path] });
  for (const wrong of [
    { ...result, assignmentId: other.assignmentId },
    { ...result, assignmentSha256: other.assignmentSha256 },
    { ...result, assignmentId: undefined, assignmentSha256: undefined },
    { ...result, planSha256: '0'.repeat(64) },
  ]) {
    writeFileSync(path, JSON.stringify(wrong));
    await assert.rejects(review.importGemmaAssignment(assignment.assignmentSha256), /exact Gemma assignment/);
    assert.equal((await review.getGemmaAssignment()).status, 'awaiting-result');
  }
  writeFileSync(path, JSON.stringify(result));
  const completed = await review.importGemmaAssignment(assignment.assignmentSha256);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.receipt.findings, 1);
  assert.deepEqual(completed.assignment, assignment);
  await assert.rejects(review.importGemmaAssignment(assignment.assignmentSha256), /awaiting a result/);
  assert.equal(await review.getSession(), null);
  unlinkSync(path);
  owner.emit('closed');
  assignments.close();

  reopened = createGemmaAssignmentStore(root);
  registerReviewIpc(true, undefined, undefined, reopened);
  openWindow();
  assert.deepEqual(await createReviewBridge().getGemmaAssignment(), completed);
});
