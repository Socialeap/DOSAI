import { closeSync, constants, lstatSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { openProject } from '../../../tools/coordination-prototype/project-store.mjs';
import { createReviewController } from '../../../tools/local-coordination-pilot/review-controller.mjs';
import { openJournal, privateDirectory } from '../tagged-handoff/relay-journal.mjs';
import { createVisitFixture, visitScope } from './visit-fixture.mjs';

const roleConfig = Buffer.from(JSON.stringify({
  version: 2,
  profiles: [
    { id: 'lead-fixture', displayName: 'Offline lead' },
    { id: 'reviewer-a', displayName: 'Baseline reviewer' },
    { id: 'reviewer-b', displayName: 'Patch verifier' },
  ],
  assignments: { lead: 'lead-fixture', reviewer: 'reviewer-a', coverageReviewer: 'reviewer-b' },
}));
const identity = 't3-visit-preferences-v1';

function openPracticeProject(root, number, create) {
  const file = join(root, `visit-${number}.sqlite`);
  if (create) {
    try {
      closeSync(openSync(file, constants.O_WRONLY | constants.O_CREAT |
        constants.O_EXCL | constants.O_NOFOLLOW, 0o600));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const info = lstatSync(file);
  if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 || (info.mode & 0o077) !== 0) {
    throw new Error('Private practice store required.');
  }
  return openProject(file, { mode: 'role-review', roleConfig });
}

function privateProject(root, number, confirm, timing, create) {
  const project = openPracticeProject(root, number, create);
  try {
    const controller = createReviewController(project, () => {}, {
      confirm, roles: project.roleReview.roles, scope: visitScope, ...createVisitFixture(timing),
      coordinateMode: 'offline-scripted-visit-practice', coordinateTransport: 'in-process-scripted',
    });
    return { controller, close: project.close };
  } catch (error) {
    project.close();
    throw error;
  }
}

function savedReceipt(saved, number) {
  const findings = saved?.leadInbox?.items ?? [];
  if (saved?.deliveryUnconfirmed || findings.length !== 2 ||
      !findings.every(item => item.acknowledged)) return undefined;
  return {
    id: `visit-${number}-receipt`,
    rehearsal: number,
    findings: findings.map(({ task, note }) => ({ task, note })),
  };
}

function earlierReceipt(root, index, number) {
  for (let prior = number - 1; prior > 0; prior--) {
    const checkpoint = index.readAt(prior);
    if (checkpoint?.state?.number !== prior || checkpoint.state.fixture !== identity) {
      throw new Error('Invalid Visit preferences rehearsal index.');
    }
    const project = openPracticeProject(root, prior, false);
    try {
      const receipt = savedReceipt(project.snapshot(), prior);
      if (receipt) return receipt;
    } finally {
      project.close();
    }
  }
  return undefined;
}

function practiceActivity(saved, number, receipt) {
  if (!saved) return [];
  const tasks = { review: 'Baseline review', test: 'Patch verification' };
  const stages = { assignment: 'assigned', progress: 'checkpoint saved', result: 'result saved' };
  const activity = saved.events.map(({ sequence, task, type }) => ({
    id: `visit-${number}-${sequence}`, label: `${tasks[task]} ${stages[type]}`,
  }));
  if (receipt) activity.push({ id: receipt.id, label: 'Both findings acknowledged', kind: 'receipt' });
  if (saved.phase === 'stopped') activity.push({ id: `visit-${number}-stop`, label: 'Session stopped' });
  return activity.slice(-12).reverse();
}

function projectView(saved, number, priorReceipt) {
  const phase = saved?.phase ?? 'idle';
  const pending = saved?.leadInbox?.pending ?? 0;
  const active = saved?.active ?? false;
  const available = !active && !saved?.stopPending && !saved?.legacyInbox;
  const receipt = savedReceipt(saved, number);
  function taskStatus(task) {
    const status = saved?.tasks[task]?.status;
    if (status === 'complete') return 'Done';
    if (phase === 'stopped') return 'Stopped';
    if (saved?.waitingToResumeTask === task) return 'Waiting to resume';
    return status === 'reviewing' && active ? 'Working' : 'Waiting';
  }
  let status = 'Ready to rehearse';
  if (phase === 'stopped') status = 'Session stopped';
  if (phase === 'complete') status = pending ? 'Both findings saved together' : 'Both findings acknowledged';
  if (phase === 'running') status = active ? 'Review in progress' : 'Review interrupted';
  return {
    activity: practiceActivity(saved, number, receipt),
    lastSavedReceipt: receipt ?? priorReceipt,
    phase, pending, active, status: saved?.notice ?? status,
    canStart: available && !saved?.deliveryUnconfirmed && (phase === 'idle' || phase === 'stopped' || (phase === 'complete' && pending === 0)),
    canStop: Boolean(saved?.stopPending || active || phase === 'running' || (phase === 'complete' && pending)),
    canResume: available && Boolean(saved?.resumeReviewer),
    canAcknowledge: available && phase === 'complete' && pending === 2 && !saved?.deliveryUnconfirmed,
    tasks: { review: taskStatus('review'), test: taskStatus('test') },
    findings: (saved?.leadInbox?.items ?? []).map(({ task, deliveryId, acknowledged, note }) => ({ task, deliveryId, acknowledged, note })),
  };
}

export function openVisitPractice(root, confirm, timing) {
  privateDirectory(root);
  const index = openJournal(join(root, 'runs.sqlite'));
  let run;
  let number;
  let priorReceipt;
  let closing;
  try {
    const { revision, state } = index.read();
    if (!Number.isSafeInteger(revision) || revision < 0 ||
        (revision && (state?.number !== revision || state?.fixture !== identity))) {
      throw new Error('Invalid Visit preferences rehearsal index.');
    }
    number = revision;
    if (number) {
      run = privateProject(root, number, confirm, timing, false);
      if (!savedReceipt(run.controller.view(), number)) priorReceipt = earlierReceipt(root, index, number);
    }
  } catch (error) {
    try { run?.close(); } finally { index.close(); }
    throw error;
  }

  function getSnapshot() {
    if (index.read().revision !== number) throw new Error('Practice changed. Reopen DOSAI.');
    return projectView(run?.controller.view(), number, priorReceipt);
  }

  async function start() {
    const saved = getSnapshot();
    if (closing || !saved.canStart) return saved;
    if (!run || saved.phase !== 'idle') {
      const next = number + 1;
      const candidate = privateProject(root, next, confirm, timing, true);
      try {
        if (candidate.controller.view().phase !== 'idle') throw new Error('Unexpected earlier rehearsal.');
        index.append(number, { number: next, fixture: identity });
      } catch (error) {
        candidate.close();
        throw error;
      }
      run?.close();
      run = candidate;
      number = next;
      priorReceipt = saved.lastSavedReceipt;
    }
    await run.controller.run();
    return getSnapshot();
  }

  async function resume() {
    if (!closing && getSnapshot().canResume) await run.controller.resume();
    return getSnapshot();
  }

  async function acknowledge(findings) {
    if (!closing && getSnapshot().canAcknowledge) await run.controller.acknowledge(findings);
    return getSnapshot();
  }

  function stop() {
    if (!closing && getSnapshot().canStop) run.controller.stop();
    return getSnapshot();
  }

  async function interrupt() {
    await run?.controller.shutdown();
  }

  function close() {
    closing ??= interrupt().finally(() => {
      try { run?.close(); } finally { index.close(); }
    });
    return closing;
  }

  return { getSnapshot, start, resume, acknowledge, stop, interrupt, close };
}
