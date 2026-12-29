import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';

import { resolveDevelopmentRendererUrl } from '../development/renderer-url';
import { isTrustedRendererUrl, PRODUCTION_RENDERER_URL } from '../security/application-policy';
import { createRendererRecoveryBudget } from './renderer-recovery';

export async function createMainWindow(
  isPackaged: boolean,
  shouldRecoverRenderer: () => boolean,
): Promise<BrowserWindow> {
  const rendererRecovery = createRendererRecoveryBudget();
  const mainWindow = new BrowserWindow({
    backgroundColor: '#11100f',
    height: 760,
    minHeight: 640,
    minWidth: 920,
    show: false,
    title: 'DOSAI',
    width: 1180,
    webPreferences: {
      contextIsolation: true,
      devTools: !isPackaged,
      enableWebSQL: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      nodeIntegration: false,
      allowRunningInsecureContent: false,
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true,
      spellcheck: false,
      webviewTag: false,
      webSecurity: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (details) => {
    if (!isTrustedRendererUrl(details.url, isPackaged)) {
      details.preventDefault();
    }
  });
  mainWindow.webContents.on('will-frame-navigate', (details) => {
    if (!details.isMainFrame || !isTrustedRendererUrl(details.url, isPackaged)) {
      details.preventDefault();
    }
  });
  mainWindow.webContents.on('will-redirect', (details) => {
    if (!details.isMainFrame || !isTrustedRendererUrl(details.url, isPackaged)) {
      details.preventDefault();
    }
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (
      shouldRecoverRenderer() &&
      !mainWindow.isDestroyed() &&
      rendererRecovery.tryAcquire(details.reason)
    ) {
      mainWindow.webContents.reload();
    }
  });
  mainWindow.once('ready-to-show', () => {
    // Make the application active before showing its first key window on macOS.
    const isMac = process.platform === 'darwin';
    if (isMac) app.focus({ steal: true });
    mainWindow.show();
    if (isMac) mainWindow.focus();
  });

  const developmentUrl = resolveDevelopmentRendererUrl(
    process.env.DOSAI_RENDERER_URL,
    isPackaged,
  );
  if (developmentUrl === undefined) {
    await mainWindow.loadURL(PRODUCTION_RENDERER_URL);
  } else {
    await mainWindow.loadURL(developmentUrl);
  }

  return mainWindow;
}
