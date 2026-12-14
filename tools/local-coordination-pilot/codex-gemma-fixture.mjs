import { createHash } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { join } from 'node:path';
import { createGemmaAssignment, validateGemmaAssignment } from '../../src/main/review/gemma-assignment.ts';
import { openJournal } from '../../src/main/tagged-handoff/relay-journal.mjs';
import { createGemmaLeadFixture } from './included-codex-launcher.mjs';
import { createBoundedGemmaReview, gemmaPlanSha256, gemmaReviewPlan } from './gemma-review-preflight.mjs';
import { gemmaResultId } from './gemma-lead-turn.mjs';

const mode = 'offline-codex-gemma-v1';
const steps = ['idle', 'approval', 'assigning', 'assigned', 'reviewing', 'result', 'acknowledging', 'acknowledged'];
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

function decode({ revision, state }) {
  if (revision === 0 && state === null) return { revision, phase: 'idle' };
  const stopped = state?.stopped === true;
  const index = revision - Number(stopped);
  if (state?.mode !== mode || index < 1 || index >= steps.length ||
      state.step !== steps[index] || (stopped && index === steps.length - 1)) {
    throw new Error('Invalid saved handoff.');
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
export function createCodexGemmaFixture(root, { codex, gemma, confirm, publish = () => {} }) {
  const journal = openJournal(join(root, 'codex-gemma-fixture', 'handoff.sqlite'));
  let active;
  let held = false;
  let published;

  function view() {
    const saved = decode(journal.read());
    const terminal = ['acknowledged', 'stopped'].includes(saved.phase);
    return {
      ...saved, mode, liveLaunchPermitted: false,
      held: !terminal && (held || (saved.revision > 0 && !active)),
      finding: saved.resultId ? 'MISSING_EMPTY_INPUT_TEST' : null,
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
    if (!['idle', 'stopped', 'acknowledged'].includes(saved.phase)) {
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
    const assignment = Object.freeze(createGemmaAssignment());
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
      const resultId = revision + 1 >= steps.indexOf('result') ? gemmaResultId(assignment) : null;
      ({ revision } = journal.append(revision, { mode, step, assignment, resultId, stopped: false }));
      notify();
      requireCurrent();
    }
    try {
      const lead = createGemmaLeadFixture({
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
      revalidate();
      const plan = Object.freeze({
        mode, assignment, leadPreflight, permittedAcknowledgment: gemmaResultId(assignment),
        leadTurns: 2, reviewerTurns: 1, externalCostLimitCents: 0,
      });
      const digest = hash(plan);
      advance('approval');
      const approval = AbortSignal.any([signal, AbortSignal.timeout(gemmaReviewPlan.approvalWindowMs)]);
      const approved = await guarded(approval, () => {
        requireCurrent();
        return confirm(plan, digest, approval);
      });
      if (approved !== digest) throw new Error('Lead approval denied.');
      revalidate();

      // Persist intent before exposing each request to a client. A failed or
      // interrupted exchange is never retried, including by a second window.
      advance('assigning');
      await lead.execute('assign', undefined, leadPreflight, { signal });
      advance('assigned');

      const reviewer = createBoundedGemmaReview({
        assignment, observeWorker: revalidate,
        confirm(plan, digest, approvalSignal) {
          const bounded = AbortSignal.any([approvalSignal, AbortSignal.timeout(plan.approvalWindowMs)]);
          return guarded(bounded, () => {
            requireCurrent();
            return gemma.confirm(plan, digest, bounded);
          });
        },
        async complete(request) {
          advance('reviewing');
          const reply = await guarded(request.signal, () => {
            revalidate();
            return gemma.exchange({ assignment, request });
          });
          requireCurrent();
          if (!reply || Object.getPrototypeOf(reply) !== Object.prototype || Object.keys(reply).length !== 3 ||
              reply.assignmentId !== assignment.assignmentId || reply.assignmentSha256 !== assignment.assignmentSha256 ||
              !Buffer.isBuffer(reply.bytes)) throw new Error('Wrong reviewer response.');
          return reply.bytes;
        },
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
