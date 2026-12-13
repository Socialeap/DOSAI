import { BrowserWindow, dialog, ipcMain } from 'electron';
import { join } from 'node:path';

import { TAGGED_HANDOFF_IPC } from '../../contracts/ipc.ts';
import { isTrustedIpcSender } from '../security/application-policy.ts';
import { handoffId, openTaggedHandoff } from '../tagged-handoff/controller.mjs';

export function registerTaggedHandoffIpc(isPackaged: boolean, userData: string): void {
  type Controller = ReturnType<typeof openTaggedHandoff>;
  let current: { owner: BrowserWindow; controller: Controller } | undefined;

  function forWindow(owner: BrowserWindow): Controller {
    if (current) {
      if (current.owner !== owner) throw new Error('The offline handoff belongs to another DOSAI window.');
      return current.controller;
    }
    const controller = openTaggedHandoff(join(userData, 'offline-tagged-handoff'), {
      async approve({ resume, signal }) {
        if (owner.isDestroyed() || !owner.isFocused() || !owner.isVisible()) {
          throw new Error('Local confirmation requires the focused DOSAI window.');
        }
        const { response } = await dialog.showMessageBox(owner, {
          type: 'question',
          title: 'DOSAI offline handoff approval',
          message: resume ? 'Resume the saved Dot–Muse rehearsal?' : 'Start one offline Dot–Muse handoff?',
          detail: 'Run the synthetic Dot–Muse fixture on this Mac for $0.\n\nHandoff ' + handoffId,
          buttons: ['Cancel', resume ? 'Resume rehearsal' : 'Start rehearsal'],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
          signal,
        });
        return !owner.isDestroyed() && !signal.aborted && response === 1;
      },
    });
    current = { owner, controller };
    owner.webContents.on('render-process-gone', () => controller.interrupt());
    owner.once('closed', () => {
      current = undefined;
      controller.close();
    });
    return controller;
  }

  for (const [command, channel] of Object.entries(TAGGED_HANDOFF_IPC) as
    [keyof typeof TAGGED_HANDOFF_IPC, string][]) {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      const owner = BrowserWindow.fromWebContents(event.sender);
      const frame = event.senderFrame;
      if (owner === null || owner.isDestroyed() || args.length !== 0 || !isTrustedIpcSender({
        frameUrl: frame?.url,
        isMainFrame: frame !== null && frame === event.sender.mainFrame,
        ownerWebContentsId: owner.webContents.id,
        senderWebContentsId: event.sender.id,
      }, isPackaged)) {
        throw new Error('Rejected untrusted DOSAI offline handoff request.');
      }
      return forWindow(owner)[command]();
    });
  }
}
