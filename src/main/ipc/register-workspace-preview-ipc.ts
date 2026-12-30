import { app, BrowserWindow, ipcMain } from 'electron';
import { WORKSPACE_PREVIEW_IPC } from '../../contracts/ipc';
import { isDemoAgentId } from '../../contracts/workspace-preview';
import { isTrustedIpcSender } from '../security/application-policy';
import { openWorkspacePreview } from '../workspace-preview/store';

export function registerWorkspacePreviewIpc(isPackaged: boolean, userData: string): void {
  let store: ReturnType<typeof openWorkspacePreview> | undefined;
  app.once('will-quit', () => store?.close());
  for (const [method, channel] of Object.entries(WORKSPACE_PREVIEW_IPC)) {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      const owner = BrowserWindow.fromWebContents(event.sender);
      const frame = event.senderFrame;
      if (!owner || owner.isDestroyed() || !isTrustedIpcSender({
        frameUrl: frame?.url,
        isMainFrame: frame !== null && frame === event.sender.mainFrame,
        ownerWebContentsId: owner.webContents.id,
        senderWebContentsId: event.sender.id,
      }, isPackaged)) throw new Error('Rejected untrusted workspace preview request');
      if (method !== 'getSnapshot' && !owner.isFocused()) throw new Error('Focus DOSAI to change the preview');

      if (method === 'join' && args.length === 1 && isDemoAgentId(args[0])) {
        return (store ??= openWorkspacePreview(userData)).join(args[0]);
      }
      if (method === 'setConnected' && args.length === 2 && isDemoAgentId(args[0]) && typeof args[1] === 'boolean') {
        return (store ??= openWorkspacePreview(userData)).setConnected(args[0], args[1]);
      }
      if (method === 'reset' && args.length === 0) return (store ??= openWorkspacePreview(userData)).reset();
      if (method === 'getSnapshot' && args.length === 0) return (store ??= openWorkspacePreview(userData)).getSnapshot();
      throw new Error('Invalid workspace preview request');
    });
  }
}
