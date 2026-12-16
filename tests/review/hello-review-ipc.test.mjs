import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { HELLO_REVIEW_IPC } from '../../src/contracts/ipc.ts';
import { openM1Store } from '../../src/main/hello-review/m1-store.mjs';
import { assignmentFor, parseModelReply, summary, validateReceipt } from '../../src/main/hello-review/m1-contract.mjs';
import { serveHello } from '../../tools/local-coordination-pilot/hello-m1-relay.mjs';
import { serveMailbox } from '../../tools/local-coordination-pilot/gemma-dashboard-relay.mjs';
import { createHelloWorker } from '../../tools/local-coordination-pilot/hello-m1-worker.mjs';
import { createGemmaAssignment } from '../../tools/local-coordination-pilot/gemma-assignment-sync.mjs';
import { mailboxArguments } from '../../tools/local-coordination-pilot/pair-gemma-dashboard.mjs';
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
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dosai-hello-app-test-'));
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
  return { root, owner: reopen(), reopen, dialogs, decisions };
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
  assert.deepEqual(Object.keys(api), ['getSnapshot', 'start', 'stop', 'getM1', 'sendM1', 'stopM1']);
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

const bytes = obj => Buffer.from(JSON.stringify(obj));
const reply = bytes({ status: 'findings', examples: [{ label: 'AAA', limit: 2 }] });
const available = () => ({ available: true, externalCostCents: 0 });

test('Hello worker refuses the prior fixture, invalid scope, uncertain cost, denial, expiry and replay', async () => {
  const assignment = assignmentFor(randomUUID());
  let calls = 0;
  const ports = { assignment, observeWorker: available, confirm: async () => assignment.assignmentSha256,
    complete: async () => { calls++; return reply; } };
  for (const wrong of [createGemmaAssignment(), { ...assignment, taskSha256: '0'.repeat(64) },
    { ...assignment, prompt: 'other' }]) assert.throws(() => createHelloWorker({ ...ports, assignment: wrong }));
  let now = 1;
  for (const patch of [{ confirm: async () => null }, { observeWorker: () => ({ available: true }) },
    { observeWorker: () => ({ available: true, externalCostCents: 1 }) },
    { confirm: async () => assignment.planSha256 }, { now: () => now, confirm: async () => {
      now += 60_000; return assignment.assignmentSha256;
    } }]) {
    const worker = createHelloWorker({ ...ports, ...patch });
    await assert.rejects(worker.run());
    await assert.rejects(worker.run());
  }
  assert.equal(calls, 0);
  const late = Promise.withResolvers();
  const worker = createHelloWorker({ ...ports, complete: () => late.promise });
  const pending = worker.run();
  await delay(0);
  worker.stop();
  late.resolve(reply);
  await assert.rejects(pending);
});

test('Hello reports reject invented examples, prior receipts, other assignments and malformed data', () => {
  const assignment = assignmentFor(randomUUID());
  for (const invalid of [Buffer.alloc(513), Buffer.from('{"status":"clean","status":"clean","examples":[]}'),
    bytes({ finding: 'MISSING_EMPTY_INPUT_TEST' }), bytes({ status: 'clean', examples: [], extra: true }),
    bytes({ status: 'findings', examples: [{ label: 'A', limit: 2 }] })]) {
    assert.throws(() => parseModelReply(assignment, invalid));
  }
  const report = parseModelReply(assignment, reply);
  for (const status of ['clean', 'incomplete']) {
    const partial = parseModelReply(assignment, bytes({ status, examples: [] }));
    assert.match(summary(partial), /Request follow-up/);
    assert.doesNotMatch(summary(partial), /regression tests/);
  }
  const receipt = { status: 'COMPLETED', modelLaunchAttempted: true,
    planSha256: assignment.planSha256, report, assignmentId: assignment.assignmentId,
    assignmentSha256: assignment.assignmentSha256, workerIO: { stdoutBytes: reply.length, stderrBytes: 0 } };
  assert.deepEqual(validateReceipt(assignment, receipt), receipt);
  assert.throws(() => validateReceipt(assignmentFor(randomUUID()), receipt));
  for (const change of [{ report: { ...report, reportSha256: '0'.repeat(64) } },
    { modelLaunchAttempted: false }, { outcome: { findings: 1 } }, { status: 'HELD_OR_STOPPED' }]) {
    assert.throws(() => validateReceipt(assignment, { ...receipt, ...change }));
  }
});

test('M4 transfer requires a current link, focus and a fresh decision, and closes on renderer loss', async t => {
  const { owner, root, decisions, dialogs } = launch(t);
  await assert.rejects(api.sendM1(), /unavailable/);
  const store = openM1Store(join(root, 'hello-m1'));
  try {
    const first = store.offer();
    assert.throws(() => store.offer());
    owner.focused = false;
    await assert.rejects(api.sendM1(), /Focus/);
    owner.focused = true;
    assert.equal((await api.sendM1()).status, 'idle');
    assert.equal(dialogs[0].defaultId, 0);
    assert.match(dialogs[0].detail, /separate local approval/);
    decisions.push(() => { first.close(); store.offer(); return accept(); });
    await assert.rejects(api.sendM1());
    const late = Promise.withResolvers();
    decisions.push(() => late.promise);
    const pending = api.sendM1();
    await delay(0);
    owner.webContents.emit('render-process-gone');
    late.resolve(accept());
    await assert.rejects(pending);
    assert.equal((await api.getM1()).status, 'idle');
  } finally { store.close(); }
});

test('expired owner pulse cannot be revived or used to claim, and a new link cannot replay an old decision', t => {
  const { root } = launch(t);
  const store = openM1Store(join(root, 'hello-m1'));
  const now = Date.now();
  try {
    const link = store.offer();
    const proposal = store.proposal();
    store.queue(proposal);
    t.mock.method(Date, 'now', () => now + 6000);
    assert.equal(store.snapshot().status, 'held');
    assert.equal(store.pulse(proposal.assignment), false);
    assert.throws(() => store.claim(link));
    store.stop(link.id);
    link.close();
    const second = store.offer();
    assert.throws(() => store.queue(proposal));
    assert.equal(store.claim(second), null);
    second.close();
  } finally { store.close(); }
});

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await predicate()) return;
    await delay(25);
  }
  assert.fail('Hello relay condition timed out');
}

for (const scenario of ['success', 'stop', 'bad-exit', 'stop-at-eof']) {
  test('M1 Hello IPC and inert mailbox · ' + scenario, { skip: process.platform !== 'darwin' }, async t => {
    const { root, reopen, decisions, dialogs } = launch(t);
    const stage = mkdtempSync('/private/tmp/dosai-gemma-pilot.');
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = Promise.withResolvers();
    const pair = Promise.allSettled([serveHello(root, input, output, () => transport.promise),
      serveMailbox(stage, output, input, true)]);
    const store = openM1Store(join(root, 'hello-m1'));
    try {
      assert.match(mailboxArguments('/private/tmp/dosai-gemma-pilot.Abcd12eF', true).at(-1), / --hello-mailbox /);
      await waitFor(() => { try { return !!store.proposal(); } catch { return false; } });
      decisions.push(accept);
      const queued = await api.sendM1();
      assert.equal(queued.status, 'queued');
      assert.ok(dialogs[0].detail.endsWith(queued.digest));
      const file = join(stage, 'relay-assignment.json');
      await waitFor(() => existsSync(file) && readFileSync(file).length);
      const assignment = JSON.parse(readFileSync(file));
      assert.equal(assignment.assignmentSha256, queued.digest);
      assert.equal((await api.getM1()).status, 'waiting');
      await assert.rejects(api.sendM1());
      const worker = createHelloWorker({ assignment, observeWorker: available,
        confirm: async (_plan, digest) => digest, complete: async request => {
          assert.match(request.prompt, /button label/);
          assert.equal(request.plan.network, false);
          assert.equal(request.plan.maxOutputTokens, 128);
          return reply;
        } });
      const result = { status: 'COMPLETED', modelLaunchAttempted: true, ...await worker.run(),
        workerIO: { stdoutBytes: reply.length, stderrBytes: 0 } };
      if (scenario === 'stop') {
        await api.stopM1();
        await waitFor(() => existsSync(join(stage, 'relay-ended')));
      }
      writeFileSync(join(stage, 'result.json'), JSON.stringify(result) + '\n', { mode: 0o600 });
      writeFileSync(join(stage, 'relay-result-ready'), '', { mode: 0o600 });
      if (scenario === 'stop-at-eof') {
        await waitFor(() => input.readableEnded);
        await api.stopM1();
      }
      transport.resolve(scenario !== 'bad-exit');
      const [dashboard] = await pair;
      const saved = await api.getM1();
      if (scenario === 'success') {
        assert.equal(dashboard.status, 'fulfilled');
        assert.equal(saved.status, 'complete');
        assert.equal(saved.findings, 1);
        assert.match(saved.recommendation, /stay within the limit/);
        assert.doesNotMatch(saved.recommendation, /preserve valid Unicode/);
      } else {
        assert.equal(dashboard.status, 'rejected');
        assert.equal(saved.status, scenario === 'bad-exit' ? 'held' : 'stopped');
        assert.equal(saved.recommendation, undefined);
      }
      reopen();
      assert.deepEqual(await api.getM1(), saved);
      assert.equal(dialogs.length, 1);
      assert.equal((await api.getSnapshot()).phase, 'idle');
    } finally {
      transport.resolve(false);
      input.end();
      output.end();
      await pair;
      store.close();
      rmSync(stage, { recursive: true, force: true });
    }
  });
}
