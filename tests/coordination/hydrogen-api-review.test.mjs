import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { openProject } from '../../tools/coordination-prototype/project-store.mjs';
import { createAntigravityFixtureReview } from '../../tools/local-coordination-pilot/managed-review.mjs';
import {
  hydrogenApiReviewRequest, readHydrogenApiReview,
} from '../../tools/local-coordination-pilot/hydrogen-api-review.mjs';
import { maxTurnBytes } from '../../tools/local-coordination-pilot/managed-turn.mjs';

const body = value => Buffer.from(JSON.stringify(value));
const modelVersion = 'gemini-4-hydrogen';
const finding = { finding: 'missing_validation' };
const validText = JSON.stringify(finding);
const candidate = (parts = [{ text: validText }]) => ({ finishReason: 'STOP', content: { role: 'model', parts } });
const response = (candidates = [candidate()]) => ({ modelVersion, candidates });

test('the Hydrogen descriptor contains only the synthetic review and a bounded JSON response format', () => {
  assert.equal(hydrogenApiReviewRequest.method, 'POST');
  assert.equal(hydrogenApiReviewRequest.path, '/v1beta/models/gemini-4-hydrogen:generateContent');
  const request = JSON.parse(hydrogenApiReviewRequest.body);
  assert.deepEqual(Object.keys(request), ['contents', 'generationConfig']);
  assert.equal(request.contents.length, 1);
  assert.equal(request.contents[0].parts.length, 1);
  assert.match(request.contents[0].parts[0].text, /"suppliedInput":"","expected":"reject empty input","observed":"accepted"/);
  assert.equal(request.generationConfig.candidateCount, 1);
  assert.equal(request.generationConfig.maxOutputTokens, 256);
  assert.deepEqual(request.generationConfig.responseJsonSchema.properties.finding.enum,
    ['missing_validation', 'no_issue']);
  assert.equal(readHydrogenApiReview(200, body(response())), finding.finding);
});

test('provider failures and ambiguous or effect-bearing Hydrogen replies fail closed', () => {
  for (const status of [401, 403, 429, 503]) {
    assert.throws(() => readHydrogenApiReview(status, body(response())), /response rejected/);
  }
  for (const fixture of [
    body({ ...response(), modelVersion: 'another-model' }),
    body({ ...response(), promptFeedback: { blockReason: 'SAFETY' } }),
    body(response([])),
    body(response([candidate(), candidate()])),
    body(response([{ ...candidate(), finishReason: 'MAX_TOKENS' }])),
    body(response([{ ...candidate(), groundingMetadata: {} }])),
    body(response([candidate([{ functionCall: { name: 'run_command' } }])])),
    body(response([candidate([{ text: validText, executableCode: { code: 'fixture' } }])])),
    body(response([candidate([{ text: validText }, { text: validText }])])),
    body(response([candidate([{ text: '{"finding":"missing_validation","finding":"no_issue"}' }])])),
    body(response([candidate([{ text: '{"finding":"missing_validation","command":"fixture"}' }])])),
    Buffer.alloc(maxTurnBytes + 1),
  ]) {
    assert.throws(() => readHydrogenApiReview(200, fixture));
  }
});

test('the fenced review consumes the offline API-shaped finding after approval', async t => {
  const project = openProject(':memory:', { mode: 'antigravity-review' });
  t.after(() => project.close());
  let approvals = 0;
  let calls = 0;
  const review = createAntigravityFixtureReview(project, () => {}, {
    async confirm() { approvals++; return true; },
    sdkFixture() {
      assert.equal(approvals, 1);
      calls++;
      return body({ finding: readHydrogenApiReview(200, body(response())) });
    },
  });
  const saved = await review.run();
  assert.equal(saved.phase, 'complete');
  assert.equal(calls, 1);
  assert.deepEqual(saved.events.map(event => event.type), ['assignment', 'progress', 'result']);
  assert.equal(saved.tasks.review.note, 'The fixture needs an empty-input check.');
});

test('Stop leaves an API-shaped late finding out of the saved review', async t => {
  const project = openProject(':memory:', { mode: 'antigravity-review' });
  t.after(() => project.close());
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const review = createAntigravityFixtureReview(project, () => {}, {
    confirm: async () => true,
    async sdkFixture(_, { signal }) {
      started.resolve(signal);
      return body({ finding: readHydrogenApiReview(200, await pending.promise) });
    },
  });
  const running = review.run();
  const signal = await started.promise;
  try {
    review.stop();
    assert.equal(signal.aborted, true);
    assert.equal((await running).phase, 'stopped');
  } finally {
    pending.resolve(body(response()));
  }
  await setImmediate();
  assert.deepEqual(project.snapshot().events.map(event => event.type), ['assignment', 'progress']);
});
