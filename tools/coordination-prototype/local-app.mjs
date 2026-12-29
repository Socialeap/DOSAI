import { app, BrowserWindow, dialog, ipcMain, session } from 'electron';
import { closeSync, lstatSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openProject } from './project-store.mjs';
import { readRoleReviewConfig } from './role-review-config.mjs';
import { projectDemo } from './project-demo.mjs';
import { createClientStartupCheck } from './client-startup.mjs';
import {
  createAntigravityFixtureReview, createLocalMcpFixtureReview, createManagedReview, createRoleBasedFixtureReview,
} from '../local-coordination-pilot/managed-review.mjs';

const channels = {
  view: 'coordination:view', run: 'coordination:run', resume: 'coordination:resume',
  stop: 'coordination:stop', update: 'coordination:update', acknowledge: 'coordination:acknowledge',
};
const directory = fileURLToPath(new URL('.', import.meta.url));
const page = new URL('index.html', import.meta.url);
const allowedResources = new Set(['index.html', 'dashboard.css', 'session.js', 'dashboard.js']
  .map(file => new URL(file, page).href));
let profile;
let project;
let stopManagedReview;
let reviewShutdown;

function privatePath(path, directory) {
  const info = lstatSync(path);
  if ((directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) ||
      (info.mode & 0o077) !== 0 || info.uid !== process.getuid()) {
    throw new Error('Use a private folder owned by your macOS user.');
  }
}

async function start() {
  const args = process.argv.slice(2);
  const googleAcp = args[0] === '--client-acp-check';
  const clientCheck = googleAcp || args[0] === '--client-check';
  const hydrogen = args[0] === '--hydrogen-review';
  const localMcp = args[0] === '--local-mcp-review';
  const roleBased = args[0] === '--role-review';
  const managed = clientCheck || hydrogen || localMcp || roleBased || args[0] === '--managed-review';
  const mode = roleBased ? 'role-review' : localMcp ? 'local-mcp-review' :
    hydrogen ? 'antigravity-review' : managed ? 'managed-review' : 'demo';
  const [root, ...extra] = managed ? args.slice(1) : args;
  if (!root || !isAbsolute(root) || extra.length) throw new Error('One absolute project directory is required.');
  privatePath(root, true);
  if (!clientCheck) {
    const roleConfig = roleBased ? readRoleReviewConfig(root) : undefined;
    const database = join(root, managed ? `${mode}.sqlite` : 'coordination-project.sqlite');
    try {
      closeSync(openSync(database, 'wx', 0o600));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    privatePath(database, false);
    project = openProject(database, { mode, roleConfig });
  }

  profile = mkdtempSync(join(tmpdir(), 'dosai-coordination-profile-'));
  app.setName('DOSAI Coordination');
  app.setPath('userData', profile);
  app.commandLine.appendSwitch('disable-background-networking');
  await app.whenReady();

  const partition = 'dosai-coordination-prototype';
  const localSession = session.fromPartition(partition);
  localSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !allowedResources.has(details.url) });
  });
  localSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  localSession.setPermissionCheckHandler(() => false);

  const window = new BrowserWindow({
    title: 'DOSAI Coordination',
    width: 1100,
    height: 880,
    webPreferences: {
      partition,
      preload: join(directory, 'project-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false,
    },
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());

  let lastPublished;
  function publish(record) {
    const version = record ? JSON.stringify([
      record.phase, record.active, record.revision, record.notice, record.contextReceipts, record.leadInbox,
      record.deliveryUnconfirmed, record.stopPending, record.waitingToResumeTask,
    ]) : 'unavailable';
    if (version !== lastPublished && !contents.isDestroyed() && contents.getURL() === page.href) {
      contents.send(channels.update, record);
      lastPublished = version;
    }
  }
  async function confirm(plan, digest, signal) {
    const acknowledgesBoth = plan.mode === 'offline-lead-batch-acknowledgment';
    if (roleBased && (acknowledgesBoth || plan.mode === 'offline-lead-acknowledgment')) {
      const labels = project.roleReview.profileLabels;
      const findings = (plan.findings ?? [plan])
        .map(({ reviewer, resultDigest }) => labels[reviewer] + ' · ' + resultDigest.slice(0, 12)).join('\n');
      const decision = await dialog.showMessageBox(window, {
        type: 'question', title: 'DOSAI lead inbox',
        message: acknowledgesBoth ? 'Confirm receipt of these 2 findings?' : 'Confirm receipt of this finding?',
        detail: labels[plan.lead] + ' will record receipt of the listed findings. This offline simulation costs $0.\n\n' +
          findings + '\n\nPlan ' + digest.slice(0, 12),
        buttons: ['Cancel', 'Confirm receipt'], defaultId: 0, cancelId: 0, signal,
      });
      return decision.response === 1;
    }
    if (roleBased && plan.mode === 'offline-local-mcp-resume') {
      const label = project.roleReview.profileLabels[plan.reviewer];
      const receipt = plan.contextReceipt;
      const decision = await dialog.showMessageBox(window, {
        type: 'question', title: 'Approve DOSAI Resume',
        message: 'Resume this offline review?',
        detail: `Resume ${label} at update ${plan.checkpointRevision} with ${receipt.id}#${receipt.section}. ` +
          'The completed result and both receipts stay saved. This costs $0.\n\nPlan ' + digest.slice(0, 12),
        buttons: ['Cancel', 'Resume review'], defaultId: 0, cancelId: 0, signal,
      });
      return decision.response === 1;
    }
    const reviewer = hydrogen ? 'Antigravity Hydrogen' : 'Claude Code';
    let exchange = localMcp ? 'Two separate local fixture processes will share the synthetic checklist. ' :
      `GPT Codex and ${reviewer} stand-ins will exchange a synthetic review in this project. `;
    if (roleBased) {
      const labels = project.roleReview.profileLabels;
      exchange = `${labels[plan.lead]} will assign a synthetic review to ${labels[plan.reviewer]}. `;
      exchange += 'The assigned reviewer can read the live plan’s Delivery Rules section. ';
      if (plan.coverageReview) {
        exchange += `${labels[plan.coverageReview.reviewer]} will review test coverage and can read the security policy’s Phase 0 Boundary section. `;
      }
      exchange += 'DOSAI saves a local receipt for each read. ';
      if (plan.leadInbox) exchange += 'The lead will read both findings together. Acknowledgment is separate. ';
    }
    const decision = await dialog.showMessageBox(window, {
      type: 'question', title: 'Approve DOSAI review',
      message: 'Allow one offline review?',
      detail: exchange + 'This runs locally and costs $0.\n\nPlan ' + digest.slice(0, 12),
      buttons: ['Cancel', 'Run review'], defaultId: 0, cancelId: 0, signal,
    });
    return decision.response === 1;
  }
  const controller = clientCheck ? createClientStartupCheck(root, publish, {
    googleAcp,
    async confirm(signal) {
      const decision = await dialog.showMessageBox(window, {
        type: 'question', title: 'Approve DOSAI client check',
        message: 'Check local client startup?',
        detail: 'Start the pinned Codex App Server and ' + (googleAcp ? 'Antigravity CLI' : 'Google harness') +
          ' with provider networking denied. ' +
          'This check sends zero model requests.',
        buttons: ['Cancel', 'Check startup'], defaultId: 0, cancelId: 0, signal,
      });
      return decision.response === 1;
    },
  }) : hydrogen ? createAntigravityFixtureReview(project, publish, {
    confirm,
    sdkFixture: () => Buffer.from('{"finding":"missing_validation"}'),
  }) : localMcp ? createLocalMcpFixtureReview(project, publish, { confirm }) :
    roleBased ? createRoleBasedFixtureReview(project, publish, { confirm }) :
      managed ? createManagedReview(project, publish, { confirm }) : projectDemo(project, publish);
  if (managed) stopManagedReview = controller.shutdown;

  function handle(channel, count, action) {
    ipcMain.handle(channel, (event, ...args) => {
      if (event.sender !== contents || event.senderFrame !== contents.mainFrame ||
          event.senderFrame?.url !== page.href || args.length !== count) {
        throw new Error('Rejected coordination request.');
      }
      return action(...args);
    });
  }
  handle(channels.view, 0, controller.view);
  handle(channels.run, managed ? 0 : 1, controller.run);
  if (controller.resume) handle(channels.resume, 0, controller.resume);
  if (controller.acknowledge) handle(channels.acknowledge, 1, controller.acknowledge);
  handle(channels.stop, 0, controller.stop);
  await window.loadFile(fileURLToPath(page));
  if (!managed) {
    const refresh = setInterval(() => {
      try {
        publish(controller.view());
      } catch {
        publish(null);
      }
    }, 500);
    window.once('closed', () => clearInterval(refresh));
  }
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (!stopManagedReview) return;
  event.preventDefault();
  reviewShutdown ??= stopManagedReview().catch(() => {
    console.error('DOSAI Coordination could not save the final managed review state.');
    process.exitCode = 1;
  }).finally(() => {
    stopManagedReview = undefined;
    app.quit();
  });
});
app.on('will-quit', () => project?.close());
process.once('exit', () => {
  if (profile) rmSync(profile, { recursive: true, force: true });
});
start().catch(() => {
  console.error('DOSAI Coordination could not open the private project.');
  app.quit();
  process.exitCode = 1;
});
