import { BrowserWindow, dialog, ipcMain } from 'electron';

import { REVIEW_IPC } from '../../contracts/ipc.ts';
import { createGemmaAssignment } from '../review/gemma-assignment.ts';
import type { GemmaAssignmentState, ReviewPlan, ReviewSnapshot, SavedGemmaFixture } from '../../contracts/review-session';
import type { createGemmaAssignmentStore } from '../review/gemma-assignment-store.ts';
import type { createGemmaFixtureStore } from '../review/gemma-fixture-store.ts';
import { ReviewSessionEngine, type ReviewResultStore } from '../review/session-engine.ts';
import { isTrustedIpcSender } from '../security/application-policy.ts';

async function confirmReview(window: BrowserWindow, plan: ReviewPlan): Promise<boolean> {
  if (window.isDestroyed() || !window.isFocused() || !window.isVisible()) {
    throw new Error('Local confirmation requires the focused DOSAI window.');
  }

  const { config } = plan;
  const { response } = await dialog.showMessageBox(window, {
    type: 'question',
    title: 'DOSAI review approval',
    message: `Prepare two manual review handoffs for ${config.repository}?`,
    detail: [
      `Base: ${config.base}`,
      `Candidate: ${config.head}`,
      `Patch SHA-256: ${config.patchSha256}`,
      `Correctness: ${config.correctness}`,
      `Test coverage: ${config.testCoverage}`,
      '',
      'Approval prepares handoff text on this Mac. You decide whether to share it.',
    ].join('\n'),
    buttons: ['Deny', 'Approve handoffs'],
    cancelId: 0,
    defaultId: 0,
    noLink: true,
  });
  return !window.isDestroyed() && response === 1;
}

async function selectReportFile(window: BrowserWindow, gemma = false): Promise<string | null> {
  if (window.isDestroyed() || !window.isFocused() || !window.isVisible()) {
    throw new Error('Report import requires the focused DOSAI window.');
  }
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    title: gemma ? 'Import a Gemma synthetic review receipt' : 'Import both DOSAI reports',
    buttonLabel: gemma ? 'Import receipt' : 'Import reports',
    properties: ['openFile', 'noResolveAliases'],
    filters: gemma ? [{ name: 'Gemma receipt', extensions: ['json'] }]
      : [{ name: 'DOSAI review reports', extensions: ['dosai-review'] }],
  });
  if (canceled) return null;
  if (filePaths.length !== 1 || window.isDestroyed()) throw new Error('Select one DOSAI review report file.');
  return filePaths[0] ?? null;
}

type Handler = (engine: ReviewSessionEngine, owner: BrowserWindow, input: unknown) =>
  Promise<ReviewSnapshot | SavedGemmaFixture | GemmaAssignmentState | null>;

export function registerReviewIpc(
  isPackaged: boolean, results?: ReviewResultStore, gemma?: ReturnType<typeof createGemmaFixtureStore>,
  assignments?: ReturnType<typeof createGemmaAssignmentStore>,
): void {
  const sessions = new WeakMap<BrowserWindow, ReviewSessionEngine>();
  const gemmaImports = new WeakMap<BrowserWindow, symbol>();

  function engineFor(owner: BrowserWindow): ReviewSessionEngine {
    const existing = sessions.get(owner);
    if (existing !== undefined) return existing;

    const engine = new ReviewSessionEngine(undefined, undefined, results);
    sessions.set(owner, engine);
    owner.once('closed', () => engine.clear());
    owner.webContents.on('render-process-gone', () => {
      gemmaImports.delete(owner);
      engine.clear();
    });
    return engine;
  }

  function handle(channel: (typeof REVIEW_IPC)[keyof typeof REVIEW_IPC], arity: number, handler: Handler): void {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      const owner = BrowserWindow.fromWebContents(event.sender);
      const frame = event.senderFrame;
      if (
        owner === null || owner.isDestroyed() || args.length !== arity ||
        !isTrustedIpcSender({
          frameUrl: frame?.url,
          isMainFrame: frame !== null && frame === event.sender.mainFrame,
          ownerWebContentsId: owner.webContents.id,
          senderWebContentsId: event.sender.id,
        }, isPackaged)
      ) {
        throw new Error('Rejected untrusted DOSAI review request.');
      }

      return handler(engineFor(owner), owner, args[0]);
    });
  }

  handle(REVIEW_IPC.getSession, 0, (engine) => engine.getSession());
  handle(REVIEW_IPC.prepare, 1, (engine, _owner, input) => engine.prepare(input));
  handle(REVIEW_IPC.requestApproval, 1, (engine, owner, input) =>
    engine.requestApproval(input, (plan) => confirmReview(owner, plan)));
  handle(REVIEW_IPC.recordReport, 1, (engine, _owner, input) => engine.recordReport(input));
  handle(REVIEW_IPC.importReports, 1, (engine, owner, input) =>
    engine.importReports(input, () => selectReportFile(owner)));
  handle(REVIEW_IPC.getGemmaFixture, 0, async () => gemma?.get() ?? null);
  handle(REVIEW_IPC.importGemmaFixture, 0, async (_engine, owner) => {
    if (!gemma) throw new Error('The Gemma receipt store is unavailable.');
    if (gemmaImports.has(owner)) throw new Error('A Gemma receipt is already being selected.');
    const operation = Symbol();
    gemmaImports.set(owner, operation);
    const isCurrent = () => !owner.isDestroyed() && gemmaImports.get(owner) === operation;
    try {
      const path = await selectReportFile(owner, true);
      if (!isCurrent()) throw new Error('The Gemma receipt import was canceled.');
      return path === null ? gemma.get() : await gemma.import(path, isCurrent);
    } finally {
      if (gemmaImports.get(owner) === operation) gemmaImports.delete(owner);
    }
  });
  handle(REVIEW_IPC.getGemmaAssignment, 0, async () => assignments?.get() ?? null);
  async function issue(owner: BrowserWindow, send: boolean) {
    if (!assignments) throw new Error('The Gemma assignment store is unavailable.');
    if (!owner.isFocused() || !owner.isVisible()) throw new Error('Assignment approval requires the focused DOSAI window.');
    if (gemmaImports.has(owner)) throw new Error('A Gemma dialog is already open.');
    const revision = await assignments.prepareIssue();
    const link = send ? assignments.currentLink() : null;
    const expires = performance.now() + 60_000;
    const proposal = await createGemmaAssignment();
    if (owner.isDestroyed() || !owner.isFocused() || gemmaImports.has(owner)) throw new Error('Approval canceled.');
    const operation = Symbol();
    gemmaImports.set(owner, operation);
    try {
      const { response } = await dialog.showMessageBox(owner, {
        type: 'question', title: 'Gemma assignment approval',
        message: link ? 'Send one synthetic coverage assignment to the M1?' : 'Issue one synthetic test-coverage assignment?',
        detail: `Assignment ${proposal.assignmentId}\nSHA-256 ${proposal.assignmentSha256}\n` +
          (link ? `One-use relay ${link.id}\nOnly the fixture ID and assignment metadata leave this Mac. Import its matching local receipt automatically.\n` : '') +
          '\nThe M1 requires a separate local approval to run.',
        buttons: ['Deny', link ? 'Send to M1' : 'Issue assignment'], defaultId: 0, cancelId: 0, noLink: true,
      });
      const isCurrent = () => !owner.isDestroyed() && gemmaImports.get(owner) === operation && performance.now() < expires;
      if (!isCurrent()) {
        throw new Error('The Gemma assignment approval was canceled.');
      }
      if (response !== 1) return assignments.get();
      if (!link) return await assignments.issue(revision, proposal, isCurrent);
      const queued = await assignments.queue(revision, proposal, link.id, isCurrent);
      const disconnect = () => {
        void assignments.hold(link.id).catch(() => {}); // Intake also expires independently.
      };
      owner.once('closed', disconnect);
      owner.webContents.once('render-process-gone', disconnect);
      return queued;
    } finally {
      if (gemmaImports.get(owner) === operation) gemmaImports.delete(owner);
    }
  }
  handle(REVIEW_IPC.issueGemmaAssignment, 0, (_engine, owner) => issue(owner, false));
  handle(REVIEW_IPC.sendGemmaAssignment, 0, (_engine, owner) => issue(owner, true));
  handle(REVIEW_IPC.importGemmaAssignment, 1, async (_engine, owner, input) => {
    if (!assignments) throw new Error('The Gemma assignment store is unavailable.');
    await assignments.requirePending(input);
    if (gemmaImports.has(owner)) throw new Error('A Gemma dialog is already open.');
    const operation = Symbol();
    gemmaImports.set(owner, operation);
    const isCurrent = () => !owner.isDestroyed() && gemmaImports.get(owner) === operation;
    try {
      const path = await selectReportFile(owner, true);
      if (!isCurrent()) throw new Error('The Gemma receipt import was canceled.');
      return path === null ? (await assignments.requirePending(input)).state : await assignments.import(input, path, isCurrent);
    } finally {
      if (gemmaImports.get(owner) === operation) gemmaImports.delete(owner);
    }
  });
  handle(REVIEW_IPC.stopGemmaAssignment, 1, async (_engine, owner, input) => {
    if (!assignments) throw new Error('The Gemma assignment store is unavailable.');
    const stopped = await assignments.stop(input);
    gemmaImports.delete(owner);
    return stopped;
  });
  handle(REVIEW_IPC.stop, 1, (engine, owner, input) => {
    gemmaImports.delete(owner);
    return engine.stop(input);
  });
}
