import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openJournal, privateDirectory } from '../tagged-handoff/relay-journal.mjs';
import { createOfflineSession } from './session.mjs';
import { assertion, helloLeadTurn, validateRecommendation } from './hello-review.mjs';
import { task } from './hello-review-task.mjs';

// A scripted demonstration, with no account, executable, model or network port.
const offline = Object.freeze({ mode: 'scripted-local-only', externalCostCents: 0 });

function scriptedLead({ observe }, assignment) {
  const check = evidence => {
    if (observe() !== offline || evidence !== offline) throw new Error('Offline lead required.');
  };
  return {
    preflight: observe,
    revalidate: check,
    async execute(step, report, evidence, { signal }) {
      check(evidence);
      helloLeadTurn(assignment, step, report);
      await delay(step === 'assign' ? 700 : 1500, undefined, { signal });
      check(evidence);
      if (step === 'assign') return assignment.assignmentSha256;
      return validateRecommendation(report, {
        reportSha256: report.reportSha256, decision: 'add-tests',
        checks: ['preserve-unicode', 'respect-limit'],
      });
    },
  };
}

async function scriptedReview({ assignment, request }) {
  if (request.prompt !== task || request.plan.tools || request.plan.network ||
      request.plan.writeAuthority || request.plan.externalCostLimitCents !== 0) {
    throw new Error('Unexpected review plan.');
  }
  await delay(1800, undefined, { signal: request.signal });
  const { assignmentSha256, assignmentId } = assignment;
  return { assignmentId, assignmentSha256, bytes: Buffer.from(JSON.stringify({
    assignmentSha256, status: 'findings',
    examples: [{ label: 'AAA', limit: 2 }, { label: '*AAA', limit: 4 }],
  })) };
}

// Keep every rehearsal in its own one-shot journal. Only an explicit Start
// can advance the local run number. Reopening never calls run().
export function openHelloDashboard(root, approve) {
  const runs = openJournal(join(root, 'runs.sqlite'));
  let active;
  let closed = false;
  let current;
  let number;

  function openRun(index) {
    const directory = join(root, 'review-' + index);
    privateDirectory(directory);
    return createOfflineSession(directory, {
      codex: { observe: () => offline },
      confirm: (plan, digest, signal) => approve('lead', plan.assignment.assignmentId, digest, signal),
      gemma: {
        observeWorker: () => ({ available: true, externalCostCents: 0 }),
        confirm: (_plan, digest, signal) => approve('reviewer', current.view().assignment.assignmentId, digest, signal),
        exchange: scriptedReview,
      },
    }, scriptedLead);
  }

  try {
    const { revision, state } = runs.read();
    if (!Number.isSafeInteger(revision) || revision < 0 || (revision !== 0 && state !== revision)) {
      throw new Error('Invalid review index.');
    }
    number = revision;
    if (number) {
      current = openRun(number);
      if (current.view().revision === 0) throw new Error('Missing indexed review.');
    }
  } catch (error) {
    current?.close();
    runs.close();
    throw error;
  }

  function getSnapshot() {
    if (runs.read().revision !== number) throw new Error('Review changed. Reopen DOSAI.');
    const saved = current?.view();
    const phase = saved?.phase ?? 'idle';
    const terminal = ['idle', 'stopped', 'complete'].includes(phase);
    return {
      number, phase, held: saved?.held ?? false,
      canStart: !active && terminal, canStop: !terminal,
      reportStatus: saved?.report?.status ?? null, findings: saved?.report?.examples.length ?? 0,
      leadApproved: saved?.leadApproved === true, reviewerApproved: saved?.reviewerApproved === true,
      // Only the validated sample alphabet and a closed issue kind reach the cards.
      issues: saved?.report?.examples.map(example => ({
        kind: assertion(example), sample: example.label.replaceAll('*', '😀'), limit: example.limit,
      })) ?? [],
      summary: saved?.summary ?? null, needsFollowUp: saved?.needsFollowUp ?? false,
    };
  }

  async function start() {
    if (closed || !getSnapshot().canStart) throw new Error('Review unavailable.');
    const next = number + 1;
    const candidate = openRun(next);
    try {
      if (candidate.view().revision !== 0) throw new Error('Unexpected prior review.');
      runs.append(number, next);
    } catch (error) {
      candidate.close();
      throw error;
    }
    current?.close();
    number = next;
    current = candidate;
    active = current.run();
    try {
      await active;
    } finally {
      active = undefined;
    }
    return getSnapshot();
  }

  function stop() {
    current?.stop();
    return getSnapshot();
  }

  async function close() {
    closed = true;
    try {
      if (active) stop();
    } finally {
      try { await active; } finally { current?.close(); runs.close(); }
    }
  }

  return { getSnapshot, start, stop, close };
}
