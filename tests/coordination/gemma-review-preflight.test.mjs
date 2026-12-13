import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import {
  createGemmaReviewRehearsal, gemmaFixturePrompt, gemmaPlanSha256, gemmaReplySchema,
  gemmaReviewPlan, readGemmaFixtureOutcome,
} from '../../tools/local-coordination-pilot/gemma-review-preflight.mjs';

const expected = Buffer.from('{"finding":"MISSING_EMPTY_INPUT_TEST"}');
const sha = value => createHash('sha256').update(value).digest('hex');

test('one exact fresh approval produces one bounded coverage result in the intake outcome shape', async () => {
  let requests = 0;
  const rehearsal = createGemmaReviewRehearsal({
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
    const rehearsal = createGemmaReviewRehearsal({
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
  const first = createGemmaReviewRehearsal({
    confirm: () => approval.promise,
    complete: () => assert.fail('Stopped review invoked completion'),
  });
  const waiting = first.run();
  first.stop();
  approval.resolve(gemmaPlanSha256);
  await assert.rejects(waiting, { name: 'AbortError' });

  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const second = createGemmaReviewRehearsal({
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

test('malformed, oversized, duplicate, extra, and semantically wrong replies fail closed', () => {
  for (const bad of [
    Buffer.alloc(0), Buffer.alloc(513, 32), Buffer.from('APPROVE'),
    Buffer.from('{"finding":"MISSING_EMPTY_INPUT_TEST","finding":"MISSING_EMPTY_INPUT_TEST"}'),
    Buffer.from('{"finding":"MISSING_EMPTY_INPUT_TEST","lane":"correctness"}'),
    Buffer.from('{"finding":"UNKNOWN"}'), Buffer.from('{"finding":2}'),
    Buffer.from('{"finding":"NO_FINDINGS"}'), Buffer.from('{"finding":"INCOMPLETE"}'),
  ]) assert.throws(() => readGemmaFixtureOutcome(bad), /reply rejected|expected synthetic coverage gap/);
});

test('a failed completion consumes the attempt', async () => {
  const rehearsal = createGemmaReviewRehearsal({
    confirm: async () => gemmaPlanSha256,
    async complete() { throw new Error('Offline test failure'); },
  });
  await assert.rejects(rehearsal.run(), /Offline test failure/);
  await assert.rejects(rehearsal.run(), /already used/);
});
