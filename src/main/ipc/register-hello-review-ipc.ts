import { BrowserWindow, dialog, ipcMain } from 'electron';
import { join } from 'node:path';

import { HELLO_REVIEW_IPC } from '../../contracts/ipc.ts';
import { openHelloDashboard } from '../hello-review/dashboard.mjs';
import { isTrustedIpcSender } from '../security/application-policy.ts';

export function registerHelloReviewIpc(isPackaged: boolean, userData: string): void {
  type Controller = ReturnType<typeof openHelloDashboard>;
  let current: { owner: BrowserWindow; controller: Controller } | undefined;

  function forWindow(owner: BrowserWindow): Controller {
    if (current) {
      if (current.owner !== owner) throw new Error('Review belongs to another window.');
      return current.controller;
    }
    const ready = () => !owner.isDestroyed() && owner.isFocused() && owner.isVisible();
    const controller = openHelloDashboard(join(userData, 'hello-offline'), async (role, assignment, digest, signal) => {
      if (signal.aborted || !ready()) return null;
      const lead = role === 'lead';
      const { response } = await dialog.showMessageBox(owner, {
        type: 'question', title: 'DOSAI · Hello! offline review',
        message: lead ? 'Approve the simulated Codex assignment and summary?' : 'Approve the simulated Gemma review?',
        detail: 'Sample button labels only. Both roles are scripted on this Mac. No model calls or charges.\n\n' +
          'Assignment ' + assignment + '\nSHA-256 ' + digest,
        buttons: ['Cancel', lead ? 'Approve lead' : 'Approve reviewer'],
        defaultId: 0, cancelId: 0, noLink: true, signal,
      });
      return response === 1 && !signal.aborted && ready() ? digest : null;
    });
    current = { owner, controller };
    const interrupt = () => {
      try { controller.stop(); } catch { /* Stop aborts first. Never retry a failed write. */ }
    };
    owner.webContents.on('render-process-gone', interrupt);
    owner.webContents.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) interrupt();
    });
    owner.once('closed', () => {
      current = undefined;
      void controller.close().catch(() => {});
    });
    return controller;
  }

  for (const [command, channel] of Object.entries(HELLO_REVIEW_IPC) as
    [keyof typeof HELLO_REVIEW_IPC, string][]) {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      const owner = BrowserWindow.fromWebContents(event.sender);
      const frame = event.senderFrame;
      if (!owner || owner.isDestroyed() || args.length !== 0 || !isTrustedIpcSender({
        frameUrl: frame?.url,
        isMainFrame: frame !== null && frame === event.sender.mainFrame,
        ownerWebContentsId: owner.webContents.id, senderWebContentsId: event.sender.id,
      }, isPackaged)) throw new Error('Rejected untrusted Hello review request.');
      if (command === 'start' && (!owner.isFocused() || !owner.isVisible())) {
        throw new Error('Focus DOSAI to start a review.');
      }
      try {
        return await forWindow(owner)[command]();
      } catch {
        throw new Error('Hello review unavailable. No automatic retry.');
      }
    });
  }
}
