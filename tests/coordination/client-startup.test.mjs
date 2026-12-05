import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { createClientStartupCheck } from '../../tools/coordination-prototype/client-startup.mjs';
import { mountDashboard } from '../fixtures/coordination/dashboard-dom.mjs';

test('dashboard distinguishes Codex stdio from held Hydrogen handshake and waits for Stop', async () => {
  const cleanup = Promise.withResolvers();
  const reached = Promise.withResolvers();
  const updates = [];
  let observe;
  let finished;
  const check = createClientStartupCheck('/private/fixture', record => {
    updates.push(record);
    observe(record);
  }, {
    confirm: async () => true,
    start(root, signal, ready) {
      assert.equal(root, '/private/fixture');
      ready();
      reached.resolve({ signal, ready });
      return cleanup.promise;
    },
  });
  const { nodes } = mountDashboard({
    dosaiProject: {
      view: async () => check.view(),
      subscribe(callback) { observe = callback; },
      run(...args) {
        assert.equal(args.length, 0);
        finished = check.run();
        return finished;
      },
      stop: async () => check.stop(),
    },
  });
  await setImmediate();
  assert.equal(nodes.get('project-board').hidden, true);
  assert.equal(nodes.get('run').textContent, 'Check connections');
  nodes.get('run').trigger('click');
  const worker = await reached.promise;
  assert.equal(nodes.get('state-codex').textContent, 'Identity verified · stdio ready');
  assert.equal(nodes.get('state-carbon').textContent, 'Harness verified and stopped');
  nodes.get('stop').trigger('click');
  assert.ok(worker.signal.aborted);
  worker.ready();
  assert.equal(check.view().notice, 'Stopping client check');
  assert.equal(updates.filter(record => record.workersReady).length, 1);
  cleanup.resolve(true);
  assert.equal((await finished).phase, 'stopped');
  assert.equal(nodes.get('session-status').textContent, 'Client processes stopped');
  assert.deepEqual(check.view().events, []);
});

test('declining approval or stopping while approval is pending prevents startup', async () => {
  for (const cancel of [false, true]) {
    const approval = Promise.withResolvers();
    const check = createClientStartupCheck('/private/fixture', () => {}, {
      confirm: () => approval.promise,
      start() { assert.fail('Started without local approval'); },
    });
    const pending = check.run();
    await setImmediate();
    if (cancel) check.stop();
    approval.resolve(cancel);
    assert.equal((await pending).notice, cancel ? 'Check cancelled' : 'Approval declined');
  }
});

test('uncertain cleanup holds the client check', async () => {
  const check = createClientStartupCheck('/private/fixture', () => {}, {
    confirm: async () => true,
    start(_root, _signal, ready) { ready(); return false; },
  });
  const result = await check.run();
  assert.equal(result.phase, 'blocked');
  assert.equal(result.workersReady, false);
});

test('the opt-in Antigravity check shows ACP readiness and holds Stopped until cleanup', async () => {
  const reached = Promise.withResolvers();
  const cleanup = Promise.withResolvers();
  let observe;
  let finished;
  const check = createClientStartupCheck('/private/fixture', record => observe(record), {
    confirm: async () => true,
    googleAcp: true,
    start(_root, signal, ready, googleAcp) {
      assert.equal(googleAcp, true);
      ready();
      reached.resolve(signal);
      return cleanup.promise;
    },
  });
  const { nodes } = mountDashboard({
    dosaiProject: {
      view: async () => check.view(),
      subscribe(callback) { observe = callback; },
      run() { finished = check.run(); return finished; },
      stop: async () => check.stop(),
    },
  });
  await setImmediate();
  nodes.get('run').trigger('click');
  const signal = await reached.promise;
  assert.equal(nodes.get('session-status').textContent, 'Codex and Antigravity stdio ready');
  assert.equal(nodes.get('state-carbon').textContent, 'Identity verified · ACP ready');
  nodes.get('stop').trigger('click');
  assert.equal(signal.aborted, true);
  assert.equal(check.view().notice, 'Stopping client check');
  cleanup.resolve(true);
  assert.equal((await finished).phase, 'stopped');
  assert.equal(nodes.get('session-status').textContent, 'Client processes stopped');
});
