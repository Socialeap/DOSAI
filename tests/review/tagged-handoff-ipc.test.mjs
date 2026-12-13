import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { TAGGED_HANDOFF_IPC } from '../../src/contracts/ipc.ts';
import { browserWindows, confirmation, handlers } from './review-electron-fixture.mjs';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') return {
      url: new URL('./review-electron-fixture.mjs', import.meta.url).href, shortCircuit: true,
    };
    return nextResolve(specifier, context);
  },
});
const { registerTaggedHandoffIpc } = await import('../../src/main/ipc/register-tagged-handoff-ipc.ts');
hooks.deregister();

function makeWindow(url = 'dosai://app/') {
  const frame = { url };
  const sender = Object.assign(new EventEmitter(), { id: browserWindows.size + 1, mainFrame: frame });
  const window = Object.assign(new EventEmitter(), {
    webContents: sender, focused: true,
    isDestroyed: () => false, isVisible: () => true, isFocused: () => window.focused,
  });
  browserWindows.set(sender, window);
  const event = { sender, senderFrame: frame };
  const invoke = (name, ...args) => handlers.get(TAGGED_HANDOFF_IPC[name])(event, ...args);
  return { window, event, invoke };
}

test('tagged app IPC rejects untrusted targets and a stale native approval', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dosai-tagged-app-test-'));
  const local = makeWindow();
  t.after(() => {
    local.window.emit('closed');
    handlers.clear();
    browserWindows.clear();
    rmSync(root, { recursive: true, force: true });
  });
  registerTaggedHandoffIpc(true, root);
  assert.deepEqual([...handlers.keys()], Object.values(TAGGED_HANDOFF_IPC));
  const start = handlers.get(TAGGED_HANDOFF_IPC.start);
  assert.throws(() => start(makeWindow('https://example.invalid/').event), /untrusted/);
  assert.throws(() => start({ ...local.event, senderFrame: { url: 'dosai://app/' } }), /untrusted/);
  assert.throws(() => local.invoke('start', { approved: true }), /untrusted/);
  assert.equal(local.invoke('getSnapshot').status, 'idle');
  assert.throws(() => makeWindow().invoke('stop'), /another DOSAI window/);

  let dialogs = 0;
  confirmation.respond = () => { dialogs++; return { response: 0 }; };
  local.window.focused = false;
  await assert.rejects(local.invoke('start'), /focused DOSAI window/);
  assert.equal(dialogs, 0);
  assert.equal(local.invoke('getSnapshot').status, 'idle');

  local.window.focused = true;
  const decision = Promise.withResolvers();
  confirmation.respond = (parent, options) => {
    assert.equal(parent, local.window);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    assert.ok(options.detail.includes(local.invoke('getSnapshot').handoffId));
    assert.match(options.detail, /\$0/);
    return decision.promise;
  };
  const approved = local.invoke('start');
  assert.equal(local.invoke('getSnapshot').phase, 'Waiting for local approval');
  local.invoke('stop');
  decision.resolve({ response: 1 });
  await approved;
  assert.equal(local.invoke('getSnapshot').status, 'idle');
  assert.deepEqual(local.invoke('getSnapshot').receipts, []);
});
