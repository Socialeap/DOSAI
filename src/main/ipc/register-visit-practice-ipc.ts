import { BrowserWindow, dialog, ipcMain, type MessageBoxOptions } from 'electron';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { VISIT_PRACTICE_IPC } from '../../contracts/ipc';
import type { VisitFindingIds } from '../../contracts/visit-practice';
import { openVisitPractice } from '../offline-practice/visit-practice.mjs';
import { isTrustedIpcSender } from '../security/application-policy';

type Controller = ReturnType<typeof openVisitPractice>;
type Plan = Parameters<Parameters<typeof openVisitPractice>[1]>[0];

function sheet(plan: Plan): Pick<MessageBoxOptions, 'message' | 'detail' | 'buttons'> {
  if (plan.mode === 'offline-scripted-visit-practice') {
    return {
      message: 'Run the offline Visit preferences exercise?',
      detail: 'The baseline reviewer checks the original form. The verifier checks the saved focus patch with the same two cases. Both use fixed local code and save scoped receipts. No project files are changed. Cost $0.',
      buttons: ['Cancel', 'Run review'],
    };
  }
  if (plan.mode === 'offline-local-mcp-resume' && plan.task && plan.checkpointRevision !== undefined) {
    const reviewer = plan.task === 'test' ? 'Patch verifier' : 'Baseline reviewer';
    return {
      message: 'Resume this offline review?',
      detail: `Resume only the ${reviewer} at update ${plan.checkpointRevision}. Run the two fixed Visit preferences checks. The completed result and both scoped receipts stay saved. Cost $0.`,
      buttons: ['Cancel', 'Resume review'],
    };
  }
  if (plan.mode === 'offline-lead-batch-acknowledgment' && plan.findings?.length === 2) {
    const names = new Map([['reviewer-a', 'Baseline reviewer'], ['reviewer-b', 'Patch verifier']]);
    if (new Set(plan.findings.map(finding => finding.reviewer)).size !== 2 ||
        !plan.findings.every(finding => names.has(finding.reviewer))) throw new Error('Unexpected findings.');
    const findings = plan.findings.map(finding => `${names.get(finding.reviewer)} · ${finding.resultDigest.slice(0, 12)}`);
    return {
      message: 'Confirm receipt of these 2 findings?',
      detail: 'The offline lead will acknowledge both listed findings together. Cost $0.\n\n' + findings.join('\n'),
      buttons: ['Cancel', 'Confirm receipt'],
    };
  }
  throw new Error('Unexpected Visit preferences approval.');
}

function validFindingIds(value: unknown): value is VisitFindingIds {
  return Array.isArray(value) && value.length === 2 && value[0] !== value[1] &&
    [value[0], value[1]].every(id => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id));
}

export function registerVisitPracticeIpc(isPackaged: boolean, userData: string): void {
  let current: { owner: BrowserWindow; controller: Controller } | undefined;
  let release = Promise.resolve();
  const focused = (owner: BrowserWindow) => !owner.isDestroyed() && owner.isFocused() && owner.isVisible();

  async function forWindow(owner: BrowserWindow): Promise<Controller> {
    await release;
    if (owner.isDestroyed()) throw new Error('The practice window closed.');
    if (current) {
      if (current.owner !== owner) throw new Error('Practice belongs to another window.');
      return current.controller;
    }
    const controller = openVisitPractice(join(userData, 'visit-preferences-practice'), async (plan, digest, signal) => {
      if (signal.aborted || !focused(owner)) return false;
      const options = sheet(plan);
      const { response } = await dialog.showMessageBox(owner, {
        ...options, detail: options.detail + '\n\nPlan ' + digest.slice(0, 12),
        title: 'DOSAI · Visit preferences', type: 'question', defaultId: 0, cancelId: 0, noLink: true, signal,
      });
      if (response !== 1 || signal.aborted) return false;
      // macOS can deliver the sheet response before the parent is key again.
      if (process.platform === 'darwin' && !focused(owner) && !owner.isDestroyed() && owner.isVisible()) {
        await delay(150, undefined, { signal });
      }
      return !signal.aborted && focused(owner);
    });
    current = { owner, controller };
    const interrupt = () => { void controller.interrupt().catch(() => {}); };
    owner.webContents.on('render-process-gone', interrupt);
    owner.webContents.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) interrupt();
    });
    owner.on('close', interrupt);
    owner.once('closed', () => {
      current = undefined;
      release = controller.close().catch(() => {});
    });
    return controller;
  }

  for (const [command, channel] of Object.entries(VISIT_PRACTICE_IPC) as [keyof typeof VISIT_PRACTICE_IPC, string][]) {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      const owner = BrowserWindow.fromWebContents(event.sender);
      const frame = event.senderFrame;
      if (!owner || owner.isDestroyed() || !isTrustedIpcSender({
        frameUrl: frame?.url, isMainFrame: frame !== null && frame === event.sender.mainFrame,
        ownerWebContentsId: owner.webContents.id, senderWebContentsId: event.sender.id,
      }, isPackaged)) throw new Error('Rejected untrusted Visit preferences request.');
      if (command !== 'getSnapshot' && command !== 'stop' && !focused(owner)) {
        throw new Error('Focus DOSAI to request a practice approval.');
      }
      if (command === 'acknowledge') {
        const [findings] = args;
        if (args.length !== 1 || !validFindingIds(findings)) throw new Error('Two Visit preferences findings are required.');
        return (await forWindow(owner)).acknowledge(findings);
      }
      if (args.length !== 0) throw new Error('Unexpected Visit preferences arguments.');
      return (await forWindow(owner))[command]();
    });
  }
}
