import { app, BrowserWindow, dialog, ipcMain, protocol, session } from 'electron';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openLocalFixture } from './local-fixture.mjs';
import { audit, matches, PLAN } from './relay-contract.mjs';
import { openJournal, privateDirectory } from './relay-journal.mjs';
import { createRelay } from './relay.mjs';

const origin = 'dosai-tagged-relay://local/';
const entry = origin + 'index.html';
const resources = new Map([['index.html', 'text/html'], ['dashboard.js', 'text/javascript'],
  ['dashboard.css', 'text/css']]);
app.setName('DOSAI Tagged Dashboard QA');
protocol.registerSchemesAsPrivileged([{
  scheme: 'dosai-tagged-relay', privileges: { standard: true, secure: true },
}]);

const scopeArgs = process.argv.filter(arg => arg.startsWith('--dosai-qa-scope='));
const scope = /^--dosai-qa-scope=(dosai-tagged-native\.[a-z0-9_]{8})$/.exec(scopeArgs[0] ?? '');
if (scopeArgs.length !== 1 || !scope) throw new Error('TAGGED_QA_SCRATCH_REQUIRED');
const scratch = join('/private/tmp', scope[1]);
const info = lstatSync(scratch);
if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
  throw new Error('TAGGED_QA_SCRATCH_REQUIRED');
}
const root = join(scratch, 'profile');
privateDirectory(root);
app.setPath('userData', root);
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.enableSandbox();
  for (const flag of ['disable-background-networking', 'disable-component-update', 'use-mock-keychain']) {
    app.commandLine.appendSwitch(flag);
  }
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(open).catch(error => {
    console.error('DOSAI could not open the offline tagged preview.', error.code ?? error.message);
    app.exit(1);
  });
}

async function open() {
  const local = session.fromPartition('dosai-tagged-relay-offline');
  local.enableNetworkEmulation({ offline: true });
  local.webRequest.onBeforeRequest((details, done) => {
    done({ cancel: !details.url.startsWith(origin) || !resources.has(details.url.slice(origin.length)) });
  });
  local.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  local.setPermissionCheckHandler(() => false);
  local.protocol.handle('dosai-tagged-relay', request => {
    const asset = request.url.slice(origin.length);
    if (request.method !== 'GET' || !request.url.startsWith(origin) || !resources.has(asset)) {
      return new Response(null, { status: 404 });
    }
    return new Response(readFileSync(join(import.meta.dirname, asset)), { headers: {
      'Content-Type': resources.get(asset) + '; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
    } });
  });

  const journal = openJournal(join(root, 'rehearsal.sqlite'));
  const fixture = openJournal(join(root, 'fixture.sqlite'));
  const window = new BrowserWindow({ title: 'DOSAI Tagged Dashboard QA', width: 720, height: 730,
    minWidth: 490, minHeight: 560, backgroundColor: '#101813', webPreferences: {
      session: local, preload: join(import.meta.dirname, 'preload.cjs'), contextIsolation: true,
      nodeIntegration: false, sandbox: true, devTools: false,
    } });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
  const localFixture = openLocalFixture(fixture);
  function dashboard(view) {
    const details = { ...view, handoffId: PLAN.assignment, result: null };
    if (!view.verified) return details;

    const checkpoint = journal.read().state;
    const auditReceipt = checkpoint.receipts.find(receipt => receipt.kind === 'audit');
    const saved = fixture.read().state?.operations.find(({ ticket }) => ticket.kind === 'audit' &&
      ticket.handoffId === PLAN.assignment && ticket.runId === checkpoint.runId &&
      ticket.commandId === auditReceipt?.commandId);
    if (!matches(saved?.value, audit)) return { ...details, phase: 'Saved audit could not be verified' };
    return { ...details, result: saved.value };
  }

  const relay = createRelay({
    plan: PLAN,
    journal,
    limits: { approvalMs: 900_000, operationMs: 30_000, observations: 4, observeDelayMs: 350 },
    transport: {
      ...localFixture,
      async perform(ticket, signal) {
        if (ticket.kind !== 'follow') return localFixture.perform(ticket, signal);
        const reply = await localFixture.check(ticket, signal);
        // The fixture returns one already-computed readback even after a Stop.
        await delay(24_000);
        console.log('DOSAI tagged fixture delivered its delayed readback.');
        return reply;
      },
    },
    publish(view) {
      if (!contents.isDestroyed()) contents.send('sheet:update', dashboard(view));
    },
    async approve({ resume, signal }) {
      const choice = resume ? 'Resume rehearsal' : 'Start rehearsal';
      const decision = await dialog.showMessageBox(window, {
        type: 'question',
        title: 'Approve tagged offline rehearsal',
        message: resume ? 'Resume the saved offline handoff?' : 'Start one offline Dot–Muse handoff?',
        detail: (resume
          ? 'Check the existing synthetic operation and continue only after verified readback. The rehearsal uses local fixtures and costs $0.'
          : 'Run a synthetic Dot assignment and Muse audit. The rehearsal saves to local SQLite and costs $0.') +
          '\n\nHandoff ' + PLAN.assignment,
        buttons: ['Cancel', choice], defaultId: 0, cancelId: 0, signal,
      });
      const approved = decision.response === 1;
      if (!approved && journal.read().revision === 0 && fixture.read().revision === 0) {
        console.log('DOSAI tagged fixture declined with empty journals.');
      }
      return approved;
    },
  });
  const commands = { view: () => dashboard(relay.view()), start: relay.start, resume: relay.resume, stop: relay.stop };
  for (const [action, run] of Object.entries(commands)) {
    ipcMain.handle('sheet:' + action, (event, ...args) => {
      if (event.sender !== contents || event.senderFrame !== contents.mainFrame ||
          event.senderFrame?.url !== entry || args.length) throw new Error('Unexpected relay request.');
      return run();
    });
  }

  window.on('close', relay.interrupt);
  app.once('will-quit', () => {
    fixture.close();
    journal.close();
  });
  app.on('second-instance', () => {
    if (!window.isDestroyed()) {
      window.restore();
      window.focus();
    }
  });
  await window.loadURL(entry);
  if (contents.getLastWebPreferences().sandbox !== true) throw new Error('TAGGED_QA_SANDBOX_REQUIRED');
  const saved = dashboard(relay.view());
  if (saved.status === 'stopped' && saved.result) {
    // Observe only trusted fixture DOM. The release runner separately checks both durable heads.
    const expectedSummary = `${audit.batches} batches · ${audit.rows} rows · ${audit.unique_ids} unique IDs · Duplicate ${audit.duplicates.join(', ')}`;
    for (let attempt = 0; attempt < 40; attempt++) {
      const restored = await contents.executeJavaScript(`(() => ({
        status: document.getElementById('state').textContent,
        handoffId: document.getElementById('handoff').textContent,
        resultVisible: !document.getElementById('result').hidden,
        summary: document.getElementById('summary').textContent,
        receipts: document.getElementById('history').children.length,
      }))()`);
      if (restored.status === 'Stopped' && restored.handoffId === saved.handoffId && restored.resultVisible &&
          restored.summary === expectedSummary && restored.receipts === saved.receipts.length) {
        console.log('DOSAI tagged fixture restored the stopped dashboard.');
        return;
      }
      await delay(50);
    }
    throw new Error('TAGGED_QA_DASHBOARD_RESTORE_MISSING');
  }
}
