import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { HELLO_REVIEW_IPC } from '../../src/contracts/ipc.ts';
import { browserWindows, confirmation, handlers, renderer } from './review-electron-fixture.mjs';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') return {
      url: new URL('./review-electron-fixture.mjs', import.meta.url).href, shortCircuit: true,
    };
    if (['../contracts/ipc', './review-bridge'].includes(specifier)) specifier += '.ts';
    return nextResolve(specifier, context);
  },
});
const { registerHelloReviewIpc } = await import('../../src/main/ipc/register-hello-review-ipc.ts');
const { createRuntimeBridge } = await import('../../src/preload/runtime-bridge.ts');
hooks.deregister();
const api = createRuntimeBridge().helloReview;

function launch(t) {
  const root = mkdtempSync(join(tmpdir(), 'dosai-hello-app-test-'));
  let owner;
  const dialogs = [];
  const decisions = [];
  confirmation.respond = (parent, options) => {
    assert.equal(parent, owner);
    dialogs.push(options);
    return decisions.shift()?.() ?? { response: 0 };
  };
  function reopen() {
    owner?.emit('closed');
    const frame = { url: 'dosai://app/' };
    const sender = Object.assign(new EventEmitter(), { id: browserWindows.size + 1, mainFrame: frame });
    owner = Object.assign(new EventEmitter(), {
      webContents: sender, focused: true,
      isDestroyed: () => false, isVisible: () => true, isFocused: () => owner.focused,
    });
    browserWindows.set(sender, owner);
    renderer.event = { sender, senderFrame: frame };
    return owner;
  }
  t.after(async () => {
    owner?.emit('closed');
    await delay(0);
    handlers.clear();
    browserWindows.clear();
    renderer.event = null;
    rmSync(root, { recursive: true, force: true });
  });
  registerHelloReviewIpc(true, root);
  return { owner: reopen(), reopen, dialogs, decisions };
}

const accept = () => ({ response: 1 });
async function until(phase) {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    const view = await api.getSnapshot();
    if (view.phase === phase && !view.held) return view;
    if (view.held || !view.canStop) assert.fail(JSON.stringify(view));
    await delay(25);
  }
  assert.fail('Missing phase ' + phase);
}

test('Hello review exposes only trusted zero-argument calls and fails closed at either dialog', async t => {
  const { owner, dialogs, decisions } = launch(t);
  assert.ok(Object.isFrozen(api));
  assert.deepEqual(Object.keys(api), ['getSnapshot', 'start', 'stop']);
  assert.deepEqual([...handlers.keys()], Object.values(HELLO_REVIEW_IPC));
  for (const name of Object.keys(api)) {
    await assert.rejects(api[name]({ approved: true }), /no arguments/);
    const invoke = handlers.get(HELLO_REVIEW_IPC[name]);
    await assert.rejects(invoke(renderer.event, true), /untrusted/);
    await assert.rejects(invoke({ ...renderer.event, senderFrame: { url: 'dosai://app/' } }), /untrusted/);
    renderer.event.senderFrame.url = 'https://example.invalid/';
    await assert.rejects(api[name](), /untrusted/);
    renderer.event.senderFrame.url = 'dosai://app/';
  }
  owner.focused = false;
  await assert.rejects(api.start(), /Focus/);
  assert.equal(dialogs.length, 0);
  owner.focused = true;
  assert.equal((await api.getSnapshot()).phase, 'idle');
  const denied = await api.start();
  assert.equal(denied.phase, 'approval');
  assert.ok(denied.held && !denied.canStart);
  await api.stop();
  decisions.push(accept);
  const held = await api.start();
  assert.equal(held.phase, 'assigned');
  assert.ok(held.held && !held.reportStatus);
  assert.deepEqual(dialogs.map(d => d.buttons[1]), ['Approve lead', 'Approve lead', 'Approve reviewer']);
  for (const d of dialogs) {
    assert.equal(d.defaultId, 0);
    assert.equal(d.cancelId, 0);
    assert.match(d.detail, /Assignment [0-9a-f-]{36}\nSHA-256 [0-9a-f]{64}$/);
  }
  const id = d => d.detail.match(/Assignment (.+)/)[1];
  assert.notEqual(id(dialogs[0]), id(dialogs[1]));
  assert.equal(id(dialogs[1]), id(dialogs[2]));
});

test('renderer loss or navigation aborts a pending approval and rejects its late answer', async t => {
  const { owner, decisions, dialogs } = launch(t);
  for (const event of ['render-process-gone', 'did-start-navigation']) {
    const late = Promise.withResolvers();
    decisions.push(() => late.promise);
    const pending = api.start();
    await delay(0);
    await assert.rejects(api.start(), /unavailable/);
    owner.webContents.emit(event, { isMainFrame: true, isSameDocument: false });
    assert.ok(dialogs.at(-1).signal.aborted);
    late.resolve(accept());
    assert.equal((await pending).phase, 'stopped');
    assert.equal((await api.getSnapshot()).reportStatus, null);
  }
  assert.equal(dialogs.length, 2);
});

test('Hello panel reopens a saved recommendation and preserves only completed work on Stop', async t => {
  const { dialogs, decisions, reopen } = launch(t);
  decisions.push(accept, accept);
  const run = api.start();
  await until('assigning');
  await until('reviewing');
  const saved = await until('synthesizing');
  assert.equal(saved.findings, 2);
  assert.equal(saved.summary, null);
  const done = await run;
  assert.equal(done.phase, 'complete');
  assert.match(done.summary, /preserve valid Unicode/);
  assert.match(done.summary, /stay within the limit/);
  reopen();
  assert.deepEqual(await api.getSnapshot(), done);
  for (const phase of ['reviewing', 'synthesizing']) {
    decisions.push(accept, accept);
    const pending = api.start();
    await until(phase);
    await api.stop();
    const stopped = await pending;
    assert.equal(stopped.phase, 'stopped');
    assert.equal(stopped.findings, phase === 'reviewing' ? 0 : 2);
    assert.equal(stopped.summary, null);
    reopen();
    assert.deepEqual(await api.getSnapshot(), stopped);
  }
  assert.equal(dialogs.length, 6);
});
