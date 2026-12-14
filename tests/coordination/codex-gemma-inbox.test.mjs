import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { gemmaPlanSha256, gemmaReviewPlan } from '../../tools/local-coordination-pilot/gemma-review-preflight.mjs';

const suite = fileURLToPath(new URL('../fixtures/coordination/codex-gemma-inbox-test.py', import.meta.url));

function offline(...args) {
  return execFileSync('/usr/bin/python3', ['-I', '-B', suite, ...args], {
    timeout: 10_000, maxBuffer: 16_384, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('both signed-out probe endpoints match the current Gemma review pins', () => {
  assert.deepEqual(JSON.parse(offline('--check-pins')), {
    leadPlan: gemmaPlanSha256, workerPlan: gemmaPlanSha256,
    pins: [
      [gemmaReviewPlan.model, gemmaReviewPlan.modelBytes, gemmaReviewPlan.modelSha256],
      [`llama-${gemmaReviewPlan.runnerRelease}-bin-macos-arm64.tar.gz`, 17_281_988, gemmaReviewPlan.archiveSha256],
    ],
  });
});

test('signed-out transport, scoped delivery, Stop and artifact identity fail closed offline', () => {
  offline();
});
