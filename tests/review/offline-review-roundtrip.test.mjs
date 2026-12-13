import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { DOSAI_REVIEW_SAMPLE as sample } from '../../src/contracts/review-session.ts';
import { createReviewResultStore } from '../../src/main/review/result-store.ts';
import { createReviewSummary } from '../../src/renderer/review-summary.ts';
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
