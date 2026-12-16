import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, rm, symlink } from 'node:fs/promises';
import test from 'node:test';

import {
  createBoundedGemmaReview, gemmaFailureSummary, gemmaFixturePrompt, gemmaLayoutFailure, gemmaPlanSha256, gemmaReplySchema,
  gemmaReviewPlan, readGemmaFixtureOutcome, requireGemmaMemory,
} from '../../tools/local-coordination-pilot/gemma-review-preflight.mjs';
import { requireGemmaStage, stripGemmaCliTrailer, superviseGemmaExit, watchGemmaRelay } from '../../tools/local-coordination-pilot/run-local-gemma-review.mjs';

const expected = Buffer.from('{"finding":"MISSING_EMPTY_INPUT_TEST"}');
const observeWorker = () => ({ available: true, externalCostCents: 0 });
const sha = value => createHash('sha256').update(value).digest('hex');

test('abort alone, pre-abort exit, inconsistent signals or a missing close cannot confirm Stop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const scenario of ['no-exit', 'early', 'different', 'no-close', 'normal', 'failed']) {
    const child = new EventEmitter();
    child.exitCode = child.signalCode = null;
    let attempts = 0;
    child.kill = signal => {
      attempts++;
      return signal === 'SIGKILL' && scenario !== 'failed';
    };
    const controller = new AbortController();
    const result = superviseGemmaExit(child, controller.signal);
    if (scenario !== 'early') controller.abort();
    if (scenario !== 'no-exit') child.emit('exit', null, scenario === 'normal' ? null : 'SIGKILL');
    controller.abort();
    assert.equal(attempts, scenario === 'early' ? 0 : 1);
    if (scenario !== 'no-close') child.emit('close', null, scenario === 'different' ? 'SIGTERM' : 'SIGKILL');
    t.mock.timers.tick(3001);
    assert.equal(await result, false, scenario);
    assert.equal(child.listenerCount('close'), 0);
  }
  assert.equal(gemmaFailureSummary({ name: 'AbortError' }, false, true).reason, 'CANCELLED_BEFORE_LAUNCH');
  assert.equal(gemmaFailureSummary({ name: 'TimeoutError' }, true, true).reason, 'TIMED_OUT');
});

test('a stalled heartbeat cancels once and a late read cannot restart the monitor', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  let checks = 0;
  let stops = 0;
  const close = watchGemmaRelay(() => { checks++; return pending.promise; }, () => stops++);
  t.mock.timers.tick(250);
  t.mock.timers.tick(5000);
  assert.equal(stops, 1);
  pending.resolve();
  await Promise.resolve();
  t.mock.timers.tick(6000);
  assert.equal(checks, 1);
  assert.equal(stops, 1);
  close();
});

test('the standalone text-only model identity is bound into the approval digest', () => {
  assert.equal(gemmaReviewPlan.version, 3);
  assert.equal(gemmaReviewPlan.model, 'gemma-4-E4B-it-Q4_0.gguf');
  assert.equal(gemmaReviewPlan.modelRevision, '8903cb408c7df39cde2ed15fac397e6d7be92951');
  assert.equal(gemmaReviewPlan.modelSha256, 'a555b900214b477d8880e7832e0b8925e139b0159640036b09fe472b6f2097f2');
  assert.equal(gemmaReviewPlan.modelBytes, 4_590_807_392);
  assert.notEqual(gemmaPlanSha256, sha(JSON.stringify({
    ...gemmaReviewPlan, modelSha256: '4c27e0f5b5adf02ac956c7322bd2ee7636fe3f45a8512c9aba5385242cb6e09a',
  })));
});

test('the launcher requires a private direct pilot directory for either mode', {
  skip: process.platform !== 'darwin',
}, async () => {
  const stage = await mkdtemp('/private/tmp/dosai-gemma-pilot.');
  const alias = stage + 'Alias';
  try {
    await requireGemmaStage(stage);
    await symlink(stage, alias);
    await assert.rejects(requireGemmaStage(alias), /private M1 pilot directory/);
    await chmod(stage, 0o755);
    await assert.rejects(requireGemmaStage(stage), /private M1 pilot directory/);
  } finally {
    await rm(alias, { force: true });
    await rm(stage, { recursive: true });
  }
});

test('one exact fresh approval produces one bounded coverage result in the intake outcome shape', async () => {
  let requests = 0;
  const rehearsal = createBoundedGemmaReview({
    observeWorker,
    async confirm(plan, planSha) {
      assert.equal(plan, gemmaReviewPlan);
      assert.equal(sha(JSON.stringify(plan)), planSha);
      assert.equal(plan.maxRequests, 1);
      assert.equal(plan.maxExternalCostCents, 0);
      assert.equal(plan.tools || plan.network || plan.writeAuthority, false);
      return planSha;
    },
    async complete(request) {
      requests += 1;
      assert.equal(sha(request.prompt), request.plan.fixturePromptSha256);
      assert.equal(sha(request.schema), request.plan.replySchemaSha256);
      assert.equal(request.prompt, gemmaFixturePrompt);
      assert.equal(request.schema, gemmaReplySchema);
      assert.equal(request.signal.aborted, false);
      return expected;
    },
  });
  assert.deepEqual(await rehearsal.run(), {
    planSha256: gemmaPlanSha256, outcome: { lane: 'test-coverage', verdict: 'Findings', findings: 1 },
  });
  await assert.rejects(rehearsal.run(), /already used/);
  assert.equal(requests, 1);
});

test('denial, mismatched digest, and expiry leave completion unreachable', async () => {
  for (const answer of [false, true, '1'.repeat(64), gemmaPlanSha256]) {
    let time = 0;
    const rehearsal = createBoundedGemmaReview({
      observeWorker,
      now: () => time,
      async confirm() {
        if (answer === gemmaPlanSha256) time = gemmaReviewPlan.approvalWindowMs;
        return answer;
      },
      complete: () => assert.fail('Unapproved or expired review invoked completion'),
    });
    await assert.rejects(rehearsal.run(), /not approved/);
    await assert.rejects(rehearsal.run(), /already used/);
  }
});

test('Stop before approval or completion fences the one-shot result', async () => {
  const approval = Promise.withResolvers();
  const first = createBoundedGemmaReview({
    observeWorker,
    confirm: () => approval.promise,
    complete: () => assert.fail('Stopped review invoked completion'),
  });
  const waiting = first.run();
  first.stop();
  approval.resolve(gemmaPlanSha256);
  await assert.rejects(waiting, { name: 'AbortError' });

  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const second = createBoundedGemmaReview({
    observeWorker,
    confirm: async () => gemmaPlanSha256,
    complete({ signal }) {
      started.resolve(signal);
      return pending.promise;
    },
  });
  const result = second.run();
  const signal = await started.promise;
  second.stop();
  assert.equal(signal.aborted, true);
  pending.resolve(expected);
  await assert.rejects(result, { name: 'AbortError' });
  await assert.rejects(second.run(), { name: 'AbortError' });
});

test('sleeping M1 and unknown or paid costs prevent dispatch, including a change during approval', async () => {
  for (const evidence of [undefined, { available: false, externalCostCents: 0 },
    { available: true }, { available: true, externalCostCents: '0' }, { available: true, externalCostCents: 1 }]) {
    for (const duringApproval of [false, true]) {
      let prompts = 0;
      let dispatches = 0;
      const job = createBoundedGemmaReview({
        observeWorker: () => duringApproval && !prompts ? observeWorker() : evidence,
        confirm() { prompts++; return gemmaPlanSha256; },
        complete() { dispatches++; return expected; },
      });
      await assert.rejects(job.run(), /availability or zero cost/);
      await assert.rejects(job.run(), /already used/);
      assert.equal(prompts, Number(duringApproval));
      assert.equal(dispatches, 0);
    }
  }
});

test('a worker asleep after dispatch cannot confirm Stop or deliver its late answer', async () => {
  const wake = Promise.withResolvers();
  const dispatched = Promise.withResolvers();
  let sends = 0;
  const job = createBoundedGemmaReview({
    observeWorker, confirm: () => gemmaPlanSha256,
    complete() { sends++; dispatched.resolve(); return wake.promise; },
  });
  const result = job.run();
  await dispatched.promise;
  job.stop();
  wake.resolve(expected);
  await assert.rejects(result, error => gemmaFailureSummary(error, true).reason === 'STOP_UNCONFIRMED');
  await assert.rejects(job.run(), { name: 'AbortError' });
  assert.equal(sends, 1);
  assert.equal(gemmaFailureSummary({ name: 'AbortError' }, false).reason, 'CANCELLED_BEFORE_LAUNCH');
  assert.equal(gemmaFailureSummary({ name: 'AbortError' }).reason, 'STOP_UNCONFIRMED');
});

test('malformed, oversized, duplicate, extra, and semantically wrong replies fail closed', () => {
  for (const bad of [
    Buffer.alloc(0), Buffer.alloc(513, 32), Buffer.from('APPROVE'),
    Buffer.from('{"finding":"MISSING_EMPTY_INPUT_TEST","finding":"MISSING_EMPTY_INPUT_TEST"}'),
    Buffer.from('{"finding":"MISSING_EMPTY_INPUT_TEST","lane":"correctness"}'),
    Buffer.from('{"finding":"UNKNOWN"}'), Buffer.from('{"finding":2}'),
    Buffer.from('{"finding":"NO_FINDINGS"}'), Buffer.from('{"finding":"INCOMPLETE"}'),
  ]) assert.throws(() => readGemmaFixtureOutcome(bad), /reply rejected|expected synthetic coverage gap/);
});

test('b13171 end-of-generation framing is removed once before strict reply validation', () => {
  const trailer = Buffer.from(' [end of text]\n\n\n');
  const framed = Buffer.concat([expected, trailer]);
  assert.deepEqual(stripGemmaCliTrailer(framed), expected);
  assert.strictEqual(stripGemmaCliTrailer(expected), expected);
  assert.deepEqual(readGemmaFixtureOutcome(stripGemmaCliTrailer(framed)), {
    lane: 'test-coverage', verdict: 'Findings', findings: 1,
  });
  for (const bad of [
    Buffer.concat([trailer, expected]),
    Buffer.concat([framed, trailer]),
    Buffer.concat([framed, Buffer.from('extra')]),
    Buffer.concat([expected, Buffer.from(' [end of text]\n')]),
    Buffer.concat([Buffer.from('x'), expected, trailer]),
    Buffer.concat([Buffer.from('{"finding":"MISSING_EMPTY_INPUT_TEST","extra":true}'), trailer]),
    Buffer.concat([expected, Buffer.alloc(512, 32), trailer]),
  ]) assert.throws(() => readGemmaFixtureOutcome(stripGemmaCliTrailer(bad)), /reply rejected/);
});

test('a failed completion consumes the attempt', async () => {
  const rehearsal = createBoundedGemmaReview({
    observeWorker,
    confirm: async () => gemmaPlanSha256,
    async complete() { throw new Error('Offline test failure'); },
  });
  await assert.rejects(rehearsal.run(), /Offline test failure/);
  await assert.rejects(rehearsal.run(), /already used/);
});


test('Gemma memory gate preserves its threshold and reports the actual hold phase', () => {
  const rating = percent => `System-wide memory free percentage: ${percent}%`;
  assert.doesNotThrow(() => requireGemmaMemory(rating(70), '1\n', 'before native approval'));
  assert.throws(() => requireGemmaMemory(rating(69), '1', 'before native approval'),
    /before native approval.*69%.*level 1.*70%/);
  assert.throws(() => requireGemmaMemory(rating(70), '2', 'before model launch'),
    /before model launch.*70%.*level 2/);
  assert.throws(() => requireGemmaMemory('', '', 'before preflight'), /unavailable.*unavailable/);
});


test('completion logging preserves the response channel and uses basic subprocess I/O', () => {
  const args = gemmaReviewPlan.arguments;
  assert.ok(args.includes('--simple-io'));
  assert.equal(args[args.indexOf('--log-verbosity') + 1], '1');
  assert.equal(args[args.indexOf('--log-colors') + 1], 'off');
  assert.ok(!args.includes('--log-disable'));
});

test('layout rejection reports the pinned loader marker without leaking subprocess data', () => {
  const marker = '0.08.872.886 E llama_model_load: error loading model: done_getting_tensors: ' +
    'wrong number of tensors; expected 2131, got 720';
  const stderr = Buffer.from(marker + '\n/private/fixture-path\n');
  const incompatible = gemmaLayoutFailure({ code: 1, stderr, cmd: 'private command' });
  assert.equal(incompatible.message,
    'The pinned Gemma runner rejected the tensor layout. A verified text-only GGUF is required.');
  assert.equal(incompatible.cause, undefined);
  assert.deepEqual(Object.keys(incompatible), []);
  for (const failure of [
    { code: 2, stderr },
    { code: 1, stderr: Buffer.from('unrecognized error at /private/fixture-path') },
    { code: 1, stderr: Buffer.from('unexpected prefix ' + marker) },
    { code: 1, stderr: Buffer.concat([stderr, Buffer.alloc(4096)]) },
  ]) {
    assert.equal(gemmaLayoutFailure(failure).message,
      'The pinned Gemma model layout and memory estimate did not pass preflight.');
  }
});

test('a one-shot receipt distinguishes worker exit from reply rejection without retaining raw output', () => {
  const childError = Object.assign(new Error('untrusted stderr'), {
    code: 2, stdout: Buffer.from('untrusted stdout'), stderr: Buffer.from('untrusted stderr'),
  });
  assert.deepEqual(gemmaFailureSummary(childError, true), { reason: 'WORKER_EXIT', exitCode: 2 });
  assert.deepEqual(gemmaFailureSummary(childError, false), { reason: 'PRE_LAUNCH_HOLD' });
  assert.deepEqual(gemmaFailureSummary({ signal: 'SIGKILL' }, true), {
    reason: 'WORKER_SIGNAL', signal: 'SIGKILL',
  });
  assert.deepEqual(gemmaFailureSummary({ name: 'TimeoutError' }, true), { reason: 'TIMED_OUT' });
  assert.deepEqual(gemmaFailureSummary({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, true), {
    reason: 'WORKER_OUTPUT_LIMIT',
  });
  assert.throws(() => readGemmaFixtureOutcome(Buffer.from(' \n')), error => {
    assert.deepEqual(gemmaFailureSummary(error, true), { reason: 'REPLY_EMPTY' });
    return true;
  });
  assert.throws(() => readGemmaFixtureOutcome(Buffer.from('{"finding":"INCOMPLETE"}')), error => {
    assert.deepEqual(gemmaFailureSummary(error, true), { reason: 'FIXTURE_MISMATCH' });
    return true;
  });
});
