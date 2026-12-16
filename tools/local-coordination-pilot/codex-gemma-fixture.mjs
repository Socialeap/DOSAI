import { createOfflineSession } from '../../src/main/hello-review/session.mjs';
import { createGemmaAssignment, validateGemmaAssignment } from './gemma-assignment-sync.mjs';
import { createGemmaLeadFixture, createHelloLeadFixture } from './included-codex-launcher.mjs';
import { createBoundedGemmaReview, gemmaPlanSha256, gemmaReviewPlan } from './gemma-review-preflight.mjs';
import { gemmaResultId } from './gemma-lead-turn.mjs';

export function createCodexGemmaFixture(root, ports) {
  return createOfflineSession(root, ports, createGemmaLeadFixture, {
    createGemmaAssignment, validateGemmaAssignment, gemmaPlanSha256, gemmaResultId,
    createBoundedGemmaReview, approvalWindowMs: gemmaReviewPlan.approvalWindowMs,
  });
}

export function createHelloReviewFixture(root, ports) {
  return createOfflineSession(root, ports, createHelloLeadFixture);
}
