import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';

import { registerApplicationIpc } from './ipc/register-application-ipc';
import { registerHelloReviewIpc } from './ipc/register-hello-review-ipc';
import { registerReviewIpc } from './ipc/register-review-ipc';
import { registerTaggedHandoffIpc } from './ipc/register-tagged-handoff-ipc';
import { registerVisitPracticeIpc } from './ipc/register-visit-practice-ipc';
import { registerWorkspacePreviewIpc } from './ipc/register-workspace-preview-ipc';
import { createGemmaFixtureStore } from './review/gemma-fixture-store';
import { createGemmaAssignmentStore } from './review/gemma-assignment-store';
import { createReviewResultStore } from './review/result-store';
import { installApplicationProtocol, registerApplicationScheme } from './security/application-protocol';
import { configureDefaultSession } from './security/session-policy';
import { createMainWindow } from './window/main-window';

app.setName('DOSAI');
registerApplicationScheme();

let isQuitting = false;
const shouldRecoverRenderer = (): boolean => !isQuitting;

void app.whenReady().then(async () => {
  installApplicationProtocol(join(__dirname, '../renderer'));
  configureDefaultSession(app.isPackaged);
  registerApplicationIpc(app.isPackaged);
  const userData = app.getPath('userData');
  const reviewResults = createReviewResultStore(userData);
  const gemmaFixture = createGemmaFixtureStore(userData);
  const gemmaAssignment = createGemmaAssignmentStore(userData);
  registerReviewIpc(app.isPackaged, reviewResults, gemmaFixture, gemmaAssignment);
  app.once('will-quit', () => {
    reviewResults.close();
    gemmaFixture.close();
    gemmaAssignment.close();
  });
  registerTaggedHandoffIpc(app.isPackaged, userData);
  registerHelloReviewIpc(app.isPackaged, userData);
  registerVisitPracticeIpc(app.isPackaged, userData);
  registerWorkspacePreviewIpc(app.isPackaged, userData);
  await createMainWindow(app.isPackaged, shouldRecoverRenderer);

  app.on('activate', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window) window.show();
    else void createMainWindow(app.isPackaged, shouldRecoverRenderer);
  });
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
