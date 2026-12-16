import { createHash } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { join } from 'node:path';
import { createGemmaAssignment, validateGemmaAssignment } from './gemma-assignment-sync.mjs';
import { openJournal } from '../../src/main/tagged-handoff/relay-journal.mjs';
import { createGemmaLeadFixture, createHelloLeadFixture } from './included-codex-launcher.mjs';
import {
  describeRecommendation, helloAssignment, helloMode, helloReviewRequest, readHelloReport,
  validateHelloAssignment, validateHelloReport, validateRecommendation,
} from './hello-review.mjs';
import { createBoundedGemmaReview, gemmaPlanSha256, gemmaReviewPlan } from './gemma-review-preflight.mjs';
import { gemmaResultId } from './gemma-lead-turn.mjs';

const commonSteps = ['idle', 'approval', 'assigning', 'assigned', 'reviewing', 'result'];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Stop waiting even if a fixture port ignores cancellation. This does not
// attest to termination of an external worker.
async function guarded(signal, invoke) {
  signal.throwIfAborted();
  const stopped = Promise.withResolvers();
  const listener = addAbortListener(signal, () => stopped.reject(signal.reason));
  try {
    return await Promise.race([stopped.promise, Promise.resolve().then(() => {
      signal.throwIfAborted();
      return invoke();
    })]);
  } finally {
    listener[Symbol.dispose]();
  }
}

function decodeCheckpoint({ revision, state }, mode, steps) {
  if (revision === 0 && state === null) return { revision, phase: 'idle' };
  const stopped = state?.stopped === true;
  const index = revision - Number(stopped);
  if (state?.mode !== mode || index < 1 || index >= steps.length ||
      state.step !== steps[index] || (stopped && index === steps.length - 1)) {
    throw new Error('Invalid saved handoff.');
  }
  if (mode === helloMode) {
    const assignment = validateHelloAssignment(state.assignment);
    const report = index >= steps.indexOf('result') ? validateHelloReport(assignment, state.report) : null;
    const recommendation = index === steps.length - 1 ? validateRecommendation(report, state.recommendation) : null;
    if (typeof state.stopped !== 'boolean' || Object.keys(state).length !== 6 ||
        (!report && state.report !== null) || (!recommendation && state.recommendation !== null)) {
      throw new Error('Invalid saved Hello review.');
    }
    return { revision, phase: stopped ? 'stopped' : state.step, assignment, report, recommendation,
      needsFollowUp: recommendation?.decision === 'request-review',
      summary: recommendation ? describeRecommendation(report, recommendation) : null };
  }
  const assignment = validateGemmaAssignment(state.assignment);
  const resultId = index >= steps.indexOf('result') ? gemmaResultId(assignment) : null;
  if (assignment.planSha256 !== gemmaPlanSha256 || state.resultId !== resultId ||
      typeof state.stopped !== 'boolean' || Object.keys(state).length !== 5) {
    throw new Error('Invalid saved handoff.');
  }
  return { revision, phase: stopped ? 'stopped' : state.step, assignment, resultId };
}

// Trusted host only. All ports are synthetic. No provider, LAN or process launcher.
export function createCodexGemmaFixture(root, ports) {
  return createSession(root, ports, false);
}

export function createHelloReviewFixture(root, ports) {
  return createSession(root, ports, true);
}

function createSession(root, { codex, gemma, confirm, publish = () => {} }, hello) {
  const mode = hello ? helloMode : 'offline-codex-gemma-v1';
  const steps = [...commonSteps, ...(hello ? ['synthesizing', 'complete'] : ['acknowledging', 'acknowledged'])];
  const decode = record => decodeCheckpoint(record, mode, steps);
  const terminal = phase => phase === steps.at(-1) || phase === 'stopped';
  const journal = openJournal(join(root, hello ? helloMode : 'codex-gemma-fixture', 'handoff.sqlite'));
  let active;
  let held = false;
  let published;

  function view() {
    const saved = decode(journal.read());
    return {
      ...saved, mode, liveLaunchPermitted: false,
      held: !terminal(saved.phase) && (held || (saved.revision > 0 && !active)),
      ...(!hello && { finding: saved.resultId ? 'MISSING_EMPTY_INPUT_TEST' : null }),
    };
  }

  function notify() {
    const current = view();
    const key = [current.revision, current.held].join('/');
    if (key !== published) {
      published = key;
      publish(current);
    }
    return current;
  }

  function stop() {
    active?.abort();
    const record = journal.read();
    const saved = decode(record);
    if (saved.phase !== 'idle' && !terminal(saved.phase)) {
      journal.append(saved.revision, { ...record.state, stopped: true });
    }
    return notify();
  }

  async function run() {
    // A reopened checkpoint is evidence only. It never grants another send.
    if (active || held || view().revision !== 0) return view();
    const controller = new AbortController();
    active = controller;
    const { signal } = controller;
    let revision = 0;
    const assignment = hello ? helloAssignment() : Object.freeze(createGemmaAssignment());
    let report = null;
    let recommendation = null;
    // Another window (even in a different process) can commit Stop while
    // this owner awaits a port that never replies. Only the owner can abort
    // its streams and worker signal. Unreadable custody also fails closed.
    const watch = setInterval(() => {
      try {
        requireCurrent();
      } catch {
        controller.abort();
        clearInterval(watch);
      }
    }, 25);
    function requireCurrent() {
      signal.throwIfAborted();
      if (journal.read().revision !== revision) throw new Error('Handoff changed.');
    }
    function advance(step) {
      requireCurrent();
      if (step !== steps[revision + 1]) throw new Error('Invalid handoff transition.');
      const evidence = hello ? { report, recommendation }
        : { resultId: revision + 1 >= steps.indexOf('result') ? gemmaResultId(assignment) : null };
      ({ revision } = journal.append(revision, { mode, step, assignment, ...evidence, stopped: false }));
      notify();
      requireCurrent();
    }
    try {
      const lead = (hello ? createHelloLeadFixture : createGemmaLeadFixture)({
        observe() {
          const evidence = codex.observe();
          requireCurrent();
          return evidence;
        },
        openChannel() {
          requireCurrent();
          return codex.openChannel();
        },
      }, assignment);
      const leadPreflight = lead.preflight();
      function revalidate() {
        requireCurrent();
        lead.revalidate(leadPreflight);
        const worker = gemma.observeWorker();
        if (worker?.available !== true || worker.externalCostCents !== 0) throw new Error('Worker held.');
        requireCurrent();
        return worker;
      }
      async function exchangeReviewer(request) {
        advance('reviewing');
        const reply = await guarded(request.signal, () => {
          revalidate();
          request.signal.throwIfAborted();
          return gemma.exchange({ assignment, request });
        });
        request.signal.throwIfAborted();
        requireCurrent();
        if (!reply || Object.getPrototypeOf(reply) !== Object.prototype || Object.keys(reply).length !== 3 ||
            reply.assignmentId !== assignment.assignmentId || reply.assignmentSha256 !== assignment.assignmentSha256 ||
            !Buffer.isBuffer(reply.bytes)) throw new Error('Wrong reviewer response.');
        return reply.bytes;
      }
      revalidate();
      const plan = Object.freeze({
        mode, assignment, leadPreflight,
        ...(hello ? { finalTurn: 'synthesize' } : { permittedAcknowledgment: gemmaResultId(assignment) }),
        leadTurns: 2, reviewerTurns: 1, externalCostLimitCents: 0,
      });
      const digest = hash(plan);
      advance('approval');
      const approval = AbortSignal.any([signal, AbortSignal.timeout(gemmaReviewPlan.approvalWindowMs)]);
      const approved = await guarded(approval, () => {
        requireCurrent();
        return confirm(plan, digest, approval);
      });
      approval.throwIfAborted();
      if (approved !== digest) throw new Error('Lead approval denied.');
      revalidate();

      // Persist intent before exposing each request to a client. A failed or
      // interrupted exchange is never retried, including by a second window.
      advance('assigning');
      await lead.execute('assign', undefined, leadPreflight, { signal });
      advance('assigned');

      if (hello) {
        revalidate();
        const request = helloReviewRequest(assignment, signal);
        const consent = AbortSignal.any([signal, AbortSignal.timeout(request.plan.approvalWindowMs)]);
        const answer = await guarded(consent, () => {
          requireCurrent();
          return gemma.confirm(request.plan, assignment.assignmentSha256, consent);
        });
        consent.throwIfAborted();
        if (answer !== assignment.assignmentSha256) throw new Error('Hello reviewer denied.');
        const bounded = AbortSignal.any([signal, AbortSignal.timeout(request.plan.timeoutMs)]);
        const bytes = await exchangeReviewer(helloReviewRequest(assignment, bounded));
        report = readHelloReport(assignment, bytes);
        advance('result');
        lead.revalidate(leadPreflight);
        advance('synthesizing');
        recommendation = await lead.execute('synthesize', report, leadPreflight, { signal });
        advance('complete');
        return view();
      }

      const reviewer = createBoundedGemmaReview({
        assignment, observeWorker: revalidate,
        confirm(plan, digest, approvalSignal) {
          const bounded = AbortSignal.any([approvalSignal, AbortSignal.timeout(plan.approvalWindowMs)]);
          return guarded(bounded, () => {
            requireCurrent();
            return gemma.confirm(plan, digest, bounded);
          });
        },
        complete: exchangeReviewer,
      });
      const cancel = () => reviewer.stop();
      signal.addEventListener('abort', cancel, { once: true });
      try {
        await reviewer.run();
      } finally {
        signal.removeEventListener('abort', cancel);
      }
      advance('result');
      // The supervisor explicitly starts an acknowledgment turn. No idle
      // notification capability is inferred for a running Codex desktop chat.
      lead.revalidate(leadPreflight);
      advance('acknowledging');
      await lead.execute('acknowledge', plan.permittedAcknowledgment, leadPreflight, { signal });
      advance('acknowledged');
    } catch {
      held = true;
    } finally {
      clearInterval(watch);
      active = undefined;
    }
    return notify();
  }

  return Object.freeze({ run, stop, view, close() {
    if (active) throw new Error('Stop the fixture and await it before closing.');
    journal.close();
  } });
}
