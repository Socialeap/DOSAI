import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import test from 'node:test';

const electron = 'data:text/javascript,' + encodeURIComponent(`
  import { EventEmitter } from 'node:events';
  export const calls = [];
  export const app = { focus: options => calls.push(['activate', options]) };
  export const handlers = new Map();
  export const owners = new Map();
  export const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
  export const dialog = { showMessageBox: async () => ({ response: 0 }) };
  export class BrowserWindow extends EventEmitter {
    static fromWebContents(contents) { return owners.get(contents); }
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {},
      reload() { calls.push('reload'); },
    });
    isDestroyed() { return false; }
    async loadURL() {}
    show() { calls.push('show'); }
    focus() { calls.push('focus'); }
  }
`);
const practice = 'data:text/javascript,' + encodeURIComponent(`
  export function openVisitPractice(_root, confirm) {
    return {
      resume: () => confirm({ mode: 'offline-local-mcp-resume', task: 'test', checkpointRevision: 5 },
        'a'.repeat(64), new AbortController().signal),
    };
  }
`);
const mainSource = new URL('../../src/main/', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') return { url: electron, shortCircuit: true };
    if (specifier === '../offline-practice/visit-practice.mjs') return { url: practice, shortCircuit: true };
    if (context.parentURL?.startsWith(mainSource) && specifier.startsWith('.') && !specifier.endsWith('.ts')) {
      return nextResolve(specifier + '.ts', context);
    }
    return nextResolve(specifier, context);
  },
});
const { createMainWindow } = await import('../../src/main/window/main-window.ts');
const { registerVisitPracticeIpc } = await import('../../src/main/ipc/register-visit-practice-ipc.ts');
hooks.deregister();
const { calls, dialog, handlers, owners } = await import(electron);

test('a new DOSAI window activates on macOS once and renderer recovery does not take focus', async t => {
  // The packaged main process supplies this CommonJS directory binding.
  globalThis.__dirname = new URL('../../src/main/', import.meta.url).pathname;
  t.after(() => { delete globalThis.__dirname; });
  const window = await createMainWindow(true, () => true);
  assert.deepEqual(calls, []);
  window.emit('ready-to-show');
  const shown = process.platform === 'darwin' ? [['activate', { steal: true }], 'show', 'focus'] : ['show'];
  assert.deepEqual(calls, shown);
  window.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  window.emit('ready-to-show');
  assert.deepEqual(calls, [...shown, 'reload']);
});

test('Visit Resume keeps its focus gate and allows the approved native sheet to return focus', async t => {
  registerVisitPracticeIpc(true, '/fixture-only');
  const frame = { url: 'dosai://app/' };
  const sender = Object.assign(new EventEmitter(), { id: 1, mainFrame: frame });
  let focused = false;
  const owner = Object.assign(new EventEmitter(), {
    webContents: sender,
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => focused,
  });
  owners.set(sender, owner);
  let approvals = 0;
  let restoreFocus = true;
  t.mock.method(dialog, 'showMessageBox', async (_owner, sheet) => {
    approvals++;
    assert.match(sheet.detail, /Patch verifier at update 5/);
    focused = false;
    if (restoreFocus) setTimeout(() => { focused = true; }, 10);
    return { response: 1 };
  });
  const resume = () => handlers.get('dosai:visit-practice:resume')({ sender, senderFrame: frame });
  await assert.rejects(resume, /Focus DOSAI/);
  assert.equal(approvals, 0);
  focused = true;
  assert.equal(await resume(), process.platform === 'darwin');
  restoreFocus = false;
  focused = true;
  assert.equal(await resume(), false);
  assert.equal(approvals, 2);
});
