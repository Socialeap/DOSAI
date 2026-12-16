import { gemmaPlanSha256, gemmaReviewPlan } from './gemma-review-preflight.mjs';
import {
  check, m1Plan, m1PlanSha256, parseModelReply, prompt, schema, validateAssignment,
} from '../../src/main/hello-review/m1-contract.mjs';

check(gemmaPlanSha256 === m1Plan.basePlanSha256);
export const plan = Object.freeze({ ...gemmaReviewPlan, ...m1Plan,
  fixtureId: 'hello-m1-v1', fixturePromptSha256: m1Plan.promptSha256, replySchemaSha256: m1Plan.schemaSha256 });
export { validateAssignment, schema, m1PlanSha256 as digest };

export function createHelloWorker({ confirm, complete, observeWorker, assignment, now = () => performance.now() }) {
  const bound = validateAssignment(assignment);
  const controller = new AbortController();
  let attempted = false;
  function ready() {
    const worker = observeWorker();
    check(worker?.available === true && worker.externalCostCents === 0);
    controller.signal.throwIfAborted();
  }
  return Object.freeze({
    stop: () => controller.abort(),
    async run() {
      check(!attempted);
      attempted = true;
      ready();
      const until = now() + plan.approvalWindowMs;
      const consent = AbortSignal.any([controller.signal, AbortSignal.timeout(plan.approvalWindowMs)]);
      const approved = await confirm(plan, bound.assignmentSha256, consent);
      ready();
      consent.throwIfAborted();
      check(approved === bound.assignmentSha256 && now() < until);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(plan.timeoutMs)]);
      const response = await complete(Object.freeze({ plan, planSha256: m1PlanSha256, prompt, schema, signal }));
      ready();
      signal.throwIfAborted();
      const report = parseModelReply(bound, response);
      return { planSha256: m1PlanSha256, report, assignmentId: bound.assignmentId,
        assignmentSha256: bound.assignmentSha256 };
    },
  });
}
