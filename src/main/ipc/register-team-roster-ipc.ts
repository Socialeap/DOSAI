import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import { TEAM_ROSTER_IPC } from '../../contracts/ipc';
import { isTeamRoleId, teamRoles } from '../../contracts/team-roster';
import { isTrustedIpcSender, type IpcSenderIdentity } from '../security/application-policy';
import { openTeamRoster } from '../team-roster/store';

export function registerTeamRosterIpc(isPackaged: boolean, userData: string): void {
  let store: ReturnType<typeof openTeamRoster> | undefined;
  let pending: AbortController | undefined;
  const focused = (owner: BrowserWindow) => !owner.isDestroyed() && owner.isVisible() && owner.isFocused();
  app.once('will-quit', () => {
    pending?.abort();
    store?.close();
  });

  for (const [method, channel] of Object.entries(TEAM_ROSTER_IPC)) {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      const owner = BrowserWindow.fromWebContents(event.sender);
      const trusted = () => {
        const frame = event.senderFrame;
        const identity: IpcSenderIdentity = {
          frameUrl: frame?.url,
          isMainFrame: frame !== null && frame === event.sender.mainFrame,
          ownerWebContentsId: owner?.webContents.id,
          senderWebContentsId: event.sender.id,
        };
        return isTrustedIpcSender(identity, isPackaged);
      };
      if (!owner || owner.isDestroyed() || !trusted()) throw new Error('Rejected untrusted Team roster request');

      if (method === 'getSnapshot' && args.length === 0) {
        return (store ??= openTeamRoster(userData)).read().roster;
      }
      const id = args[0];
      if (method !== 'requestJoin' || args.length !== 1 || !isTeamRoleId(id)) {
        throw new Error('Invalid Team join request');
      }
      if (!focused(owner)) throw new Error('Focus DOSAI to review the Team join');
      const journal = store ??= openTeamRoster(userData);
      const { revision, roster } = journal.read();
      if (roster.members.includes(id)) return roster;
      if (pending) throw new Error('Another Team join is awaiting a decision');

      const role = teamRoles[id];
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
      const abort = () => controller.abort();
      const contents = event.sender;
      const onNavigation = (navigation: { isMainFrame: boolean; isSameDocument: boolean }) => {
        if (navigation.isMainFrame && !navigation.isSameDocument) abort();
      };
      pending = controller;
      owner.on('close', abort);
      contents.on('render-process-gone', abort);
      contents.on('did-start-navigation', onNavigation);
      try {
        const { response } = await dialog.showMessageBox(owner, {
          type: 'question', title: 'DOSAI · Team join', message: `Add ${role.name} to the Team?`,
          detail: `This adds a local Team entry and reserves the ${role.area} work area. Agent connections and work use their own approvals.`,
          buttons: ['Cancel', 'Approve join'], cancelId: 0, defaultId: 0, noLink: true, signal,
        });
        if (response !== 1 || signal.aborted) return journal.read().roster;
        // The native sheet can resolve before macOS returns focus to the owner.
        if (process.platform === 'darwin' && !focused(owner) && !owner.isDestroyed() && owner.isVisible()) {
          await delay(150, undefined, { signal });
        }
        if (signal.aborted || !focused(owner) || !trusted()) throw new Error('Team join was not confirmed');
        return journal.saveApprovedJoin(id, revision);
      } finally {
        owner.removeListener('close', abort);
        contents.removeListener('render-process-gone', abort);
        contents.removeListener('did-start-navigation', onNavigation);
        pending = undefined;
      }
    });
  }
}
