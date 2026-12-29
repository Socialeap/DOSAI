import { createHash, randomUUID } from 'node:crypto';
import {
  coverageContextScope, coverageFixture, createPilotBroker, createRoleReviewBroker, pilotRoles,
  resumableRoleReviewTask, reviewContextScope, reviewFixture, reviewStudy,
} from './broker.mjs';
import { managedTurn, readManagedOutput } from './managed-turn.mjs';
import { runManagedFixtureTurn } from './managed-fixture-runner.mjs';
import { hydrogenModel, createAntigravitySdkFixtureTurn } from './antigravity-sdk-fixture.mjs';
import { createIncludedCodexFixture } from './included-codex-launcher.mjs';
import {
  runLocalMcpFixtureAcknowledgment, runLocalMcpFixtureResume, runLocalMcpFixtureReview,
} from './local-mcp-fixture-runner.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function createManagedReview(project, publish, { confirm, execute = runManagedFixtureTurn }) {
  if (project.mode !== 'managed-review') throw new Error('Each review database requires its own fixture.');
  return createReview(project, publish, { confirm, execute, roles: pilotRoles() });
}

export function createLocalMcpFixtureReview(project, publish, { confirm }) {
  if (project.mode !== 'local-mcp-review') throw new Error('A dedicated local MCP review database is required.');
  return createReview(project, publish, { confirm, coordinate: runLocalMcpFixtureReview, roles: pilotRoles() });
}

export function createRoleBasedFixtureReview(project, publish, { confirm }) {
  if (project.mode !== 'role-review' || !project.roleReview) {
    throw new Error('A dedicated role review project is required.');
  }
  return createReview(project, publish, { confirm, coordinate: runLocalMcpFixtureReview, roles: project.roleReview.roles });
}

export function createAntigravityFixtureReview(project, publish, { confirm, sdkFixture, codexFixture }) {
  if (project.mode !== 'antigravity-review') throw new Error('A dedicated Antigravity review database is required.');
  const review = createAntigravitySdkFixtureTurn(sdkFixture);
  const includedLead = codexFixture === undefined ? undefined : createIncludedCodexFixture(codexFixture);
  return createReview(project, publish, {
    confirm, roles: pilotRoles('carbon'), reviewerModel: hydrogenModel, includedLead,
    execute(turn, options) {
      return turn.actor === 'codex' ? runManagedFixtureTurn(turn, options) : review(options);
    },
  });
}

function createReview(project, publish, { confirm, execute, roles, reviewerModel, includedLead, coordinate }) {
  const roleReview = project.roleReview;
  const paired = Boolean(roleReview?.roles.test);
  const initial = project.snapshot();
  const hasInbox = Boolean(initial.leadInbox);
  const taskCount = paired ? 2 : 1;
  const fixturePlan = Object.freeze({
    version: paired ? 2 : 1, mode: coordinate ? 'offline-local-mcp-fixture' : 'offline-fixture',
    study: reviewStudy, fixture: reviewFixture, lead: roles.lead, reviewer: roles.review,
    ...(coordinate ? { transport: 'private-process-ipc', updates: 3 * taskCount } : { turns: 3 }),
    externalCostLimitCents: 0,
    ...(hasInbox ? { leadInbox: 'combined-read-only-v1' } : {}),
    ...(reviewerModel ? { reviewerModel } : {}),
    ...(roleReview ? {
      configurationDigest: roleReview.configurationDigest, context: reviewContextScope, contextReceiptVersion: paired ? 2 : 1,
    } : {}),
    ...(paired ? {
      coverageReview: Object.freeze({ reviewer: roles.test, fixture: coverageFixture, context: coverageContextScope }),
    } : {}),
  });
  const tasks = Object.keys(initial.tasks);
  if (tasks.length !== taskCount || !tasks.includes('review') || (paired && !tasks.includes('test'))) {
    throw new Error('A dedicated review database is required.');
  }

  let attempt;
  let notice;
  let stopPending = false;

  function holdNotice(saved) {
    if (stopPending) return 'Stop not saved. Keep this window open and retry Stop when the database is available.';
    if (saved.deliveryUnconfirmed && !attempt) {
      return saved.phase === 'stopped'
        ? 'Session stopped. Lead delivery remains unconfirmed.'
        : 'On hold. Lead delivery unconfirmed. Nothing will be resent. Stop to close.';
    }
    if (saved.legacyInbox && saved.phase !== 'stopped') return 'Earlier inbox is read-only. Use a fresh review folder.';
    if (!attempt && project.isWriteBusy?.()) return 'Database busy. The update was not saved. No automatic retry.';
    return undefined;
  }

  function view(saved = project.snapshot()) {
    const waitingToResumeTask = stopPending || attempt?.broker ? undefined : resumableRoleReviewTask(project, saved);
    return {
      ...saved, mode: 'managed-review', active: Boolean(attempt && !attempt.controller.signal.aborted),
      notice: saved.contextReceipts === null && saved.phase === 'idle'
        ? 'Open a fresh project folder to use context receipts.' : holdNotice(saved) ?? notice,
      ...(stopPending ? { stopPending: true } : {}),
      ...(reviewerModel ? { reviewerModel, ...(saved.phase === 'idle' ? { roles } : {}) } : {}),
      ...(roleReview ? { profileLabels: roleReview.profileLabels } : {}),
      ...(waitingToResumeTask ? { waitingToResumeTask } : {}),
      ...(!attempt && waitingToResumeTask ? { resumeReviewer: roles[waitingToResumeTask] } : {}),
    };
  }

  function stop() {
    attempt?.controller.abort();
    let saved;
    try {
      saved = attempt?.broker ? attempt.broker.stop() : project.stop();
      stopPending = false;
    } catch (error) {
      if (!project.isWriteBusy?.()) throw error;
      stopPending = true;
      saved = project.snapshot();
    }
    notice = saved.phase === 'idle' ? 'Approval cancelled' : undefined;
    const record = view(saved);
    publish(record);
    return record;
  }

  async function cycle(current) {
    const { signal } = current.controller;
    let started = false;
    let release;
    try {
      signal.throwIfAborted();
      release = project.claimExecution?.();
      const leadPreflight = includedLead?.preflight();
      const plan = leadPreflight ?
        Object.freeze({ ...fixturePlan, attemptId: randomUUID(), leadPreflight }) : fixturePlan;
      const planDigest = digest(plan);
      notice = 'Awaiting local approval';
      publish(view());
      signal.throwIfAborted();
      const approved = await confirm(plan, planDigest, signal);
      signal.throwIfAborted();
      if (approved !== true) {
        notice = 'Approval declined';
        return;
      }

      includedLead?.revalidate(leadPreflight);
      signal.throwIfAborted();
      project.start(roles);
      started = true;
      const broker = roleReview
        ? createRoleReviewBroker(project, { lifetimeMs: 12_000 })
        : createPilotBroker(project, { lifetimeMs: 12_000, reviewer: roles.review });
      current.broker = broker;
      if (coordinate) {
        notice = undefined;
        publish(view());
        await coordinate(broker, roles, { signal, publish: () => publish(view()), requireContext: Boolean(roleReview) });
        const saved = project.snapshot();
        if (saved.phase !== 'complete' || saved.events.length !== fixturePlan.updates ||
            (roleReview && saved.contextReceipts.length !== taskCount)) {
          throw new Error('Local coordination fixture did not complete its review.');
        }
        return;
      }
      const lead = broker.bind(roles.lead);
      const specialist = broker.bind(roles.review);

      async function turn(step, finding, onStart) {
        signal.throwIfAborted();
        lead.call('dosai_read_project', {});
        if (includedLead && step !== 'review') {
          return includedLead.execute(step, finding, leadPreflight, { signal });
        }
        const request = managedTurn(step, finding, roles.review);
        const output = await execute(request, { signal, onStart });
        signal.throwIfAborted();
        return readManagedOutput(request, output);
      }

      notice = 'Codex is assigning the review';
      publish(view());
      await turn('assign');
      const assignment = lead.call('dosai_assign_review', { expectedRevision: 0 });
      notice = undefined;
      publish(view());

      let progress;
      const finding = await turn('review', undefined, () => {
        signal.throwIfAborted();
        progress = specialist.call('dosai_report_review', {
          expectedRevision: assignment.revision, note: 'checking',
        });
        publish(view());
      });
      if (!progress) throw new Error('Review launch was not observed.');
      notice = 'Codex is receiving the review';
      publish(view());
      await turn('acknowledge', finding);
      specialist.call('dosai_complete_review', { expectedRevision: progress.revision, note: finding });
      notice = undefined;
      lead.close();
      specialist.close();
    } catch {
      if (!signal.aborted) {
        current.controller.abort();
        if (started && !(hasInbox && (project.isWriteBusy() || project.snapshot().deliveryUnconfirmed))) {
          if (current.broker) current.broker.stop();
          else project.stop();
        }
        notice = 'Review blocked';
      }
    } finally {
      finishAttempt(release);
    }
  }

  function finishAttempt(release) {
    try {
      release?.();
    } finally {
      attempt = undefined;
      publish(view());
    }
  }

  async function continueReview(current, checkpoint, plan, action, continueFixture) {
    const { signal } = current.controller;
    const findings = plan.findings ?? (plan.deliveryId ? [plan] : []);
    function acknowledgmentSaved(saved) {
      return findings.every(({ deliveryId, resultDigest }) => saved.leadInbox?.items.some(item =>
        item.deliveryId === deliveryId && item.resultDigest === resultDigest && item.acknowledged));
    }
    function requireCheckpoint() {
      const saved = project.snapshot();
      if (digest(saved) !== plan.checkpointDigest ||
          (plan.task && resumableRoleReviewTask(project, saved) !== plan.task)) {
        throw new Error('The review checkpoint changed.');
      }
    }
    let release;
    try {
      signal.throwIfAborted();
      release = project.claimExecution();
      requireCheckpoint();
      notice = 'Awaiting local ' + action + ' approval';
      publish(view());
      signal.throwIfAborted();
      const approved = await confirm(plan, digest(plan), signal);
      signal.throwIfAborted();
      if (approved !== true) {
        notice = action + ' declined';
        return;
      }
      requireCheckpoint();
      const broker = createRoleReviewBroker(project, {
        lifetimeMs: 12_000, resumeTask: plan.task, acknowledgeId: plan.deliveryId,
        acknowledgeBatch: plan.findings,
      });
      current.broker = broker;
      notice = undefined;
      publish(view());
      await continueFixture(broker, { signal, publish: () => publish(view()) });
      const saved = project.snapshot();
      if (saved.phase !== 'complete' || saved.events.length !== checkpoint.events.length + (plan.task ? 1 : 0) ||
          !acknowledgmentSaved(saved) ||
          digest(saved.contextReceipts) !== digest(checkpoint.contextReceipts)) {
        throw new Error('The fixture did not finish the approved assignment.');
      }
    } catch {
      if (!signal.aborted) {
        const committed = findings.length > 0 && acknowledgmentSaved(project.snapshot());
        notice = committed ? 'Acknowledgment saved. The lead connection closed unexpectedly.' : action + ' blocked';
      }
    } finally {
      finishAttempt(release);
    }
  }

  async function startAttempt(executeAttempt) {
    const current = { controller: new AbortController() };
    attempt = current;
    current.completion = Promise.resolve().then(() => executeAttempt(current));
    await current.completion;
    return view();
  }

  async function run() {
    const saved = project.snapshot();
    if (attempt || stopPending || saved.legacyInbox || saved.phase !== 'idle' || saved.contextReceipts === null) return view(saved);
    return startAttempt(cycle);
  }

  async function resume() {
    const saved = project.snapshot();
    const task = resumableRoleReviewTask(project, saved);
    if (attempt || stopPending || !task) return view(saved);
    const plan = Object.freeze({
      version: 1, mode: 'offline-local-mcp-resume', attemptId: randomUUID(),
      task, reviewer: roles[task], fixture: task === 'test' ? coverageFixture : reviewFixture,
      checkpointRevision: saved.revision, checkpointDigest: digest(saved),
      configurationDigest: roleReview.configurationDigest, externalCostLimitCents: 0,
      contextReceipt: Object.freeze({ ...saved.contextReceipts.find(receipt => receipt.task === task) }),
    });
    return startAttempt(current => continueReview(current, saved, plan, 'Resume',
      (broker, options) => runLocalMcpFixtureResume(broker, roles[task], task, options)));
  }

  async function acknowledge(selection) {
    const saved = project.snapshot();
    if (attempt || stopPending || saved.deliveryUnconfirmed || saved.legacyInbox ||
        saved.phase !== 'complete' || !saved.leadInbox?.pending) return view(saved);
    const pending = saved.leadInbox.items.filter(item => !item.acknowledged);
    const batch = Array.isArray(selection);
    if (batch && (selection.length !== 2 || pending.length !== 2 ||
        !pending.every(item => selection.includes(item.deliveryId)))) return view(saved);
    const items = batch ? pending : pending.filter(item => item.deliveryId === selection);
    if (!items.length) return view(saved);
    const findings = items.map(({ reviewer, deliveryId, resultDigest }) => Object.freeze({ reviewer, deliveryId, resultDigest }));
    const mode = batch ? 'offline-lead-batch-acknowledgment' : 'offline-lead-acknowledgment';
    const plan = Object.freeze({
      version: 1, mode, attemptId: randomUUID(), lead: roles.lead,
      ...(batch ? { findings: Object.freeze(findings) } : findings[0]),
      checkpointDigest: digest(saved), configurationDigest: roleReview.configurationDigest, externalCostLimitCents: 0,
    });
    return startAttempt(current => continueReview(current, saved, plan, 'Acknowledgment',
      (broker, options) => runLocalMcpFixtureAcknowledgment(broker, roles.lead, options)));
  }

  async function shutdown() {
    if (!attempt) return;
    const { completion } = attempt;
    try {
      // Quit cancels the private channels and awaits their exit. Only explicit
      // Stop permanently seals a recoverable two-reviewer checkpoint.
      if (hasInbox) {
        attempt.controller.abort();
        notice = undefined;
      } else stop();
    } finally {
      await completion;
    }
  }

  return Object.freeze({ run, stop, view, shutdown, ...(paired ? { resume } : {}), ...(hasInbox ? { acknowledge } : {}) });
}
