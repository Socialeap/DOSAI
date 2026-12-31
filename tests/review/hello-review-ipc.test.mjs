import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { createHash, randomUUID } from 'node:crypto';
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
  assert.deepEqual(Object.keys(api), ['getSnapshot', 'start', 'stop', 'getM1', 'pairM1', 'sendM1', 'stopM1']);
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
  assert.ok(!denied.leadApproved && !denied.reviewerApproved);
  assert.deepEqual(denied.issues, []);
  assert.equal((await api.stop()).leadApproved, false);
  decisions.push(accept);
  const held = await api.start();
  assert.equal(held.phase, 'assigned');
  assert.ok(held.held && !held.reportStatus);
  assert.ok(held.leadApproved && !held.reviewerApproved);
  assert.deepEqual(held.issues, []);
  const stopped = await api.stop();
  assert.ok(stopped.leadApproved && !stopped.reviewerApproved);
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
  const assigning = await until('assigning');
  assert.ok(assigning.leadApproved && !assigning.reviewerApproved);
  const reviewing = await until('reviewing');
  assert.ok(reviewing.leadApproved && reviewing.reviewerApproved);
  assert.deepEqual(reviewing.issues, []);
  const saved = await until('synthesizing');
  assert.equal(saved.findings, 2);
  assert.deepEqual(saved.issues, [
    { kind: 'respect-limit', sample: 'AAA', limit: 2 },
    { kind: 'preserve-unicode', sample: '😀AAA', limit: 4 },
  ]);
  assert.equal(saved.summary, null);
  const done = await run;
  assert.equal(done.phase, 'complete');
  assert.deepEqual(done.issues, saved.issues);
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
    assert.deepEqual(stopped.issues, phase === 'reviewing' ? [] : saved.issues);
    assert.ok(stopped.leadApproved && stopped.reviewerApproved);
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
        assert.equal(saved.outcome, 'completed');
        assert.match(saved.leadDeliveryId, /^[a-f0-9]{64}$/);
        assert.equal(leadEntries(root).length, 1);
        assert.match(saved.recommendation, /stay within the limit/);
        assert.doesNotMatch(saved.recommendation, /preserve valid Unicode/);
      } else {
        assert.equal(dashboard.status, 'rejected');
        assert.equal(saved.status, scenario === 'bad-exit' ? 'held' : 'stopped');
        assert.equal(saved.recommendation, undefined);
        assert.equal(saved.outcome, scenario === 'bad-exit' ? 'unknown' : 'stopped');
        assert.equal(saved.leadDeliveryId, undefined);
        assert.deepEqual(leadEntries(root), []);
        assert.equal(dashboard.reason.code, scenario === 'bad-exit' ? undefined : 'HELLO_M1_INTAKE_STOPPED');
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

test('an invitation is one-use, focused, deny by default and never restored as consent', async t => {
  const { root, owner, decisions, dialogs, reopen } = launch(t);
  const store = openM1Store(join(root, 'hello-m1'));
  t.after(() => store.close());
  await assert.rejects(api.pairM1());
  const id = store.arm();
  assert.throws(() => store.arm());
  owner.focused = false;
  await assert.rejects(api.pairM1(), /Focus/);
  owner.focused = true;
  assert.equal((await api.pairM1()).pairing, 'armed');
  assert.equal(dialogs[0].defaultId, 0);
  assert.equal(dialogs[0].cancelId, 0);
  assert.throws(() => store.offer(id));
  const late = Promise.withResolvers();
  decisions.push(() => late.promise);
  const pending = api.pairM1();
  await delay(0);
  await api.stopM1();
  late.resolve(accept());
  await assert.rejects(pending);
  assert.throws(() => store.request(id));
  const fresh = store.arm();
  decisions.push(accept);
  const view = await api.pairM1();
  assert.equal(view.pairing, 'connecting');
  assert.equal(view.invite, undefined);
  await assert.rejects(api.pairM1());
  await assert.rejects(api.sendM1());
  reopen();
  assert.equal((await api.getM1()).pairing, 'stopped');
  assert.throws(() => store.offer(fresh));
  store.arm();
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 120001);
  assert.equal((await api.getM1()).pairing, 'expired');
  await assert.rejects(api.pairM1());
});

test('standby spans the old deadline without a probe, countdown or consent', async t => {
  const { root, decisions, dialogs } = launch(t);
  const store = openM1Store(join(root, 'hello-m1'));
  t.after(() => store.close());
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const id = store.arm('standby');
  for (let i = 0; i < 12; i++) {
    now += 16_000;
    assert.equal(store.maintainStandby(id), true);
    const view = await api.getM1();
    assert.equal(view.pairing, 'standby');
    assert.equal(view.pairExpires, undefined);
    assert.equal(view.invite, undefined);
  }
  assert.equal(dialogs.length, 0);
  assert.throws(() => store.offer(id));
  await assert.rejects(api.sendM1());
  assert.equal((await api.pairM1()).pairing, 'standby'); // native Cancel
  const late = Promise.withResolvers();
  decisions.push(() => late.promise);
  const click = api.pairM1();
  await delay(0);
  await assert.rejects(api.pairM1());
  now += 16_000;
  assert.equal(store.maintainStandby(id), true);
  late.resolve(accept());
  assert.equal((await click).pairExpires, now + 30_000);
  assert.equal(store.maintainStandby(id), false);
  const link = store.offer(id);
  assert.equal((await api.getM1()).pairExpires, now + 120_000);
  now += 120_000;
  await assert.rejects(api.sendM1());
  link.close();
});

test('expired standby rejects late consent, renewal and replacement-link replay', async t => {
  const { root, decisions } = launch(t);
  const store = openM1Store(join(root, 'hello-m1'));
  t.after(() => store.close());
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const id = store.arm('standby');
  const late = Promise.withResolvers();
  decisions.push(() => late.promise);
  const click = api.pairM1();
  await delay(0);
  now += 30_000;
  assert.equal((await api.getM1()).pairing, 'expired');
  assert.throws(() => store.maintainStandby(id));
  const next = store.arm('standby');
  late.resolve(accept());
  await assert.rejects(click);
  assert.equal(store.connection().invite, next);
  assert.equal((await api.getM1()).pairing, 'standby');
  await api.stopM1();
  assert.throws(() => store.maintainStandby(next));
  await assert.rejects(api.pairM1());
});

test('Stop while the operator is idle never probes or opens a mailbox', async t => {
  const { root } = launch(t);
  const { awaitDashboardPair } = await import('../../tools/local-coordination-pilot/hello-pairing.mjs');
  const actions = [];
  const run = awaitDashboardPair(root, async () => actions.push('probe'), () => actions.push('connect'));
  const closed = assert.rejects(run);
  await waitFor(async () => (await api.getM1()).pairing === 'standby');
  await api.stopM1();
  await closed;
  assert.deepEqual(actions, []);
  assert.equal((await api.getM1()).pairing, 'stopped');
});

for (const reason of ['memory', 'unreachable', 'unavailable', 'stop-during-probe']) {
  test('dashboard preflight never opens a mailbox on ' + reason, async t => {
    const { root, decisions } = launch(t);
    const { awaitDashboardPair } = await import('../../tools/local-coordination-pilot/hello-pairing.mjs');
    let calls = 0;
    const run = awaitDashboardPair(root, async () => {
      if (reason === 'stop-during-probe') { await api.stopM1(); return 'ready'; }
      return reason;
    }, () => { calls++; });
    await waitFor(async () => (await api.getM1()).pairing === 'standby');
    decisions.push(accept);
    assert.equal((await api.pairM1()).pairing, 'connecting');
    await assert.rejects(run);
    assert.equal(calls, 0);
    const saved = await api.getM1();
    assert.equal(saved.pairing, reason === 'stop-during-probe' ? 'stopped' : reason);
    assert.equal(saved.status, 'idle');
    await assert.rejects(api.sendM1());
  });
}

for (const scenario of ['success', 'deny', 'stop', 'no-approval', 'failure', 'after-approval-failure']) {
  test('tracked mailbox and dashboard · ' + scenario, { skip: process.platform !== 'darwin' }, async t => {
    const { root, decisions, dialogs, reopen } = launch(t);
    const { awaitDashboardPair } = await import('../../tools/local-coordination-pilot/hello-pairing.mjs');
    const { mkdirSync } = await import('node:fs');
    const stage = mkdtempSync('/private/tmp/dosai-gemma-pilot.');
    const input = new PassThrough();
    const output = new PassThrough();
    let remote;
    const operator = awaitDashboardPair(root, async () => 'ready', id => {
      remote = Promise.allSettled([serveMailbox(stage, output, input, 'tracked')]);
      return serveHello(root, input, output, async () => (await remote)[0].status === 'fulfilled', id);
    });
    const settled = Promise.allSettled([operator]);
    try {
      await waitFor(async () => (await api.getM1()).pairing === 'standby');
      decisions.push(accept);
      await api.pairM1();
      await waitFor(async () => (await api.getM1()).pairing === 'paired');
      assert.equal((await api.sendM1()).status, 'idle'); // transfer cancelled
      assert.ok(!existsSync(join(stage, 'relay-assignment.json')));
      decisions.push(accept);
      const queued = await api.sendM1();
      await waitFor(async () => (await api.getM1()).progress === 'delivered');
      const assignment = JSON.parse(readFileSync(join(stage, 'relay-assignment.json')));
      assert.equal(assignment.assignmentSha256, queued.digest);
      const mark = step => mkdirSync(join(stage, 'hello-' + step + '-' + queued.digest), { mode: 0o700 });
      mark('requested');
      await waitFor(async () => (await api.getM1()).progress === 'requested');
      if (scenario === 'deny') mark('denied');
      else if (scenario === 'failure') mark('failed');
      else {
        if (scenario !== 'no-approval') {
          mark('approved');
          await waitFor(async () => (await api.getM1()).progress === 'approved');
        }
        if (scenario === 'stop') {
          await api.stopM1();
          await waitFor(() => existsSync(join(stage, 'relay-ended')));
        }
        const { planSha256, assignmentId, assignmentSha256 } = assignment;
        const result = { status: 'COMPLETED', modelLaunchAttempted: true, planSha256,
          report: parseModelReply(assignment, reply), assignmentId, assignmentSha256,
          workerIO: { stdoutBytes: reply.length, stderrBytes: 0 } };
        if (scenario === 'after-approval-failure') mark('failed');
        writeFileSync(join(stage, 'result.json'), JSON.stringify(result) + '\n', { mode: 0o600 });
        writeFileSync(join(stage, 'relay-result-ready'), '', { mode: 0o600 });
      }
      const [relay] = await settled;
      assert.equal(relay.status, scenario === 'success' ? 'fulfilled' : 'rejected');
      if (scenario !== 'success') {
        assert.equal(relay.reason.code, scenario === 'stop' ? 'HELLO_M1_INTAKE_STOPPED' : undefined);
      }
      const saved = await api.getM1();
      assert.equal(saved.outcome, {
        success: 'completed', stop: 'stopped', deny: 'denied',
      }[scenario] ?? 'unknown');
      assert.equal(leadEntries(root).length, scenario === 'success' ? 1 : 0);
      assert.equal(saved.status, scenario === 'success' ? 'complete' : scenario === 'stop' ? 'stopped' : 'held');
      assert.equal(saved.progress, scenario === 'after-approval-failure' ? 'approved-held' : scenario === 'deny' ? 'denied' :
        ['success', 'stop'].includes(scenario) ? 'approved' : 'failed');
      assert.equal(saved.findings, scenario === 'success' ? 1 : undefined);
      assert.deepEqual(saved.leadReportExamples, scenario === 'success'
        ? [{ kind: 'respect-limit', sample: 'AAA', limit: 2 }] : undefined);
      assert.equal(saved.digest, queued.digest);
      reopen();
      assert.deepEqual(await api.getM1(), saved);
      assert.equal(dialogs.length, 3);
    } finally {
      input.end();
      output.end();
      await settled;
      await remote;
      rmSync(stage, { recursive: true, force: true });
    }
  });
}

function leadEntries(root) {
  const path = join(root, 'hello-m1', 'lead-completions.sqlite');
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false, timeout: 150 });
  try {
    return db.prepare('SELECT snapshot FROM checkpoints ORDER BY revision').all()
      .map(row => JSON.parse(row.snapshot));
  } finally {
    db.close();
  }
}

function completedFixture(store, response = reply) {
  const link = store.offer();
  store.queue(store.proposal());
  const assignment = store.claim(link);
  link.close();
  const { assignmentId, assignmentSha256, planSha256 } = assignment;
  const receipt = { status: 'COMPLETED', modelLaunchAttempted: true, planSha256, assignmentId, assignmentSha256,
    workerIO: { stdoutBytes: response.length, stderrBytes: 0 }, report: parseModelReply(assignment, response) };
  store.accept(link, receipt);
  return { link, receipt };
}

test('the local lead recovers a pending completion after reopen and stores it once', async t => {
  const { root, reopen, dialogs } = launch(t);
  const store = openM1Store(join(root, 'hello-m1'));
  t.after(() => store.close());
  assert.equal((await api.getM1()).status, 'idle');
  const { link, receipt } = completedFixture(store);
  assert.deepEqual(leadEntries(root), []);
  assert.equal(store.snapshot().leadReportExamples, undefined);

  reopen();
  const restored = await api.getM1();
  const id = createHash('sha256').update(JSON.stringify([
    'hello-m1-lead-completion-v1', receipt.assignmentSha256, receipt.report.reportSha256,
  ])).digest('hex');
  assert.equal(restored.leadDeliveryId, id);
  assert.equal(restored.outcome, 'completed');
  assert.equal(restored.digest, receipt.assignmentSha256);
  assert.equal(restored.reportSha256, receipt.report.reportSha256);
  const [saved] = leadEntries(root);
  assert.equal(saved.deliveryId, id);
  assert.equal(saved.recipient, 'local-lead');
  assert.equal(saved.assignmentSha256, restored.digest);
  assert.equal(saved.recommendation, restored.recommendation);
  assert.throws(() => store.accept(link, receipt));

  const observed = await Promise.all([api.getM1(), api.getM1(), api.getM1()]);
  assert.deepEqual(observed, [restored, restored, restored]);
  reopen();
  assert.deepEqual(await api.getM1(), restored);
  assert.deepEqual(leadEntries(root), [saved]);
  assert.deepEqual(dialogs, []);
});

test('a new assignment retains the preceding unobserved completion before queueing', async t => {
  const { root, dialogs } = launch(t);
  const store = openM1Store(join(root, 'hello-m1'));
  t.after(() => store.close());
  const first = completedFixture(store);
  assert.deepEqual(leadEntries(root), []);
  const second = completedFixture(store, bytes({ status: 'clean', examples: [] }));
  const [savedFirst] = leadEntries(root);
  assert.equal(savedFirst.assignmentSha256, first.receipt.assignmentSha256);
  const next = await api.getM1();
  const records = leadEntries(root);
  assert.equal(records.length, 2);
  assert.equal(records[1].assignmentSha256, second.receipt.assignmentSha256);
  assert.notEqual(records[0].deliveryId, next.leadDeliveryId);
  assert.deepEqual(next.leadReportExamples, []);
  assert.equal(next.previousLeadReport, undefined);
  assert.deepEqual(dialogs, []);
});

test('the previous confirmed report is read-only during a new handoff and after relaunch', async t => {
  const { root, reopen, dialogs, decisions } = launch(t);
  const store = openM1Store(join(root, 'hello-m1'));
  t.after(() => store.close());
  completedFixture(store);
  const first = await api.getM1();
  const deliveries = leadEntries(root);
  assert.equal(deliveries.length, 1);
  assert.equal(first.previousLeadReport, undefined);
  const previous = {
    deliveryId: first.leadDeliveryId, reportStatus: first.reportStatus,
    recommendation: first.recommendation, examples: first.leadReportExamples,
  };
  const link = store.offer();
  decisions.push(accept);
  const queued = await api.sendM1();
  link.close();
  assert.equal(queued.status, 'queued');
  assert.notEqual(queued.digest, first.digest);
  assert.deepEqual(queued.previousLeadReport, previous);
  assert.equal(queued.leadDeliveryId, undefined);
  assert.equal(queued.reportSha256, undefined);

  reopen();
  const restored = await api.getM1();
  assert.equal(restored.status, 'held');
  assert.equal(restored.digest, queued.digest);
  assert.deepEqual(restored.previousLeadReport, previous);
  assert.deepEqual(await api.getM1(), restored);
  assert.deepEqual(leadEntries(root), deliveries);
  assert.equal(dialogs.length, 1);

  const db = new DatabaseSync(join(root, 'hello-m1', 'lead-completions.sqlite'));
  try {
    db.prepare('UPDATE checkpoints SET snapshot = ?')
      .run(JSON.stringify({ ...deliveries[0], reportSha256: '0'.repeat(64) }));
  } finally { db.close(); }
  const unchecked = await api.getM1();
  assert.equal(unchecked.previousLeadReport, undefined);
  assert.equal(unchecked.status, 'held');
  assert.equal((await api.stopM1()).status, 'stopped');
});

test('a mismatched lead receipt fails closed before another assignment can be queued', async t => {
  const { root } = launch(t);
  const store = openM1Store(join(root, 'hello-m1'));
  t.after(() => store.close());
  completedFixture(store);
  await api.getM1();
  const db = new DatabaseSync(join(root, 'hello-m1', 'lead-completions.sqlite'));
  try {
    const [saved] = leadEntries(root);
    db.prepare('UPDATE checkpoints SET snapshot = ?').run(JSON.stringify({ ...saved, reportSha256: '0'.repeat(64) }));
  } finally {
    db.close();
  }
  await assert.rejects(api.getM1(), /No automatic retry/);
  const link = store.offer();
  assert.throws(() => store.queue(store.proposal()));
  assert.equal(store.snapshot().status, 'complete');
  link.close();
});

test('no early approval, wrong fingerprint, repeated delivery or progress after Stop', t => {
  const { root } = launch(t);
  const store = openM1Store(join(root, 'hello-m1'));
  t.after(() => store.close());
  const id = store.arm();
  store.request(id);
  const link = store.offer(id);
  store.queue(store.proposal());
  const { assignmentSha256: digest } = store.claim(link);
  link.close();
  assert.throws(() => store.progress(link, digest, 'approved'));
  assert.throws(() => store.progress(link, '0'.repeat(64), 'delivered'));
  store.progress(link, digest, 'delivered');
  assert.throws(() => store.progress(link, digest, 'delivered'));
  store.stop(id);
  assert.throws(() => store.progress(link, digest, 'requested'));
});

test('Finder shortcuts pin both stages and never grant approval or accept custom endpoints', async () => {
  const { createHelloShortcuts, probeScript, prepareShortcuts, companionFiles } = await import('../../tools/local-coordination-pilot/hello-shortcuts.mjs');
  const { spawnSync } = await import('node:child_process');
  const m4 = '/private/tmp/dosai-hello-operator.Abc12345';
  const m1 = '/private/tmp/dosai-gemma-pilot.Abc12345';
  const pin = 'a'.repeat(64);
  const { link, reviewer, manifest } = createHelloShortcuts(process.cwd(), m4, m1, pin);
  const probe = probeScript(m1, manifest, pin);
  const directory = mkdtempSync(join(tmpdir(), 'hello-shortcut-test-'));
  try {
    const out = join(directory, 'export');
    const prepared = prepareShortcuts(process.cwd(), out, m4, m1, pin);
    assert.equal(prepared.manifest, manifest);
    assert.equal(readFileSync(join(out, 'DOSAI-Link.command'), 'utf8'), link);
    assert.equal(readFileSync(join(out, 'DOSAI-Reviewer.command'), 'utf8'), reviewer);
    assert.throws(() => prepareShortcuts(process.cwd(), out, m4, m1, pin), /EEXIST/);
    if (process.platform === 'darwin') {
      const hashes = spawnSync('/usr/bin/shasum', ['-a', '256', ...companionFiles]);
      assert.equal(hashes.status, 0);
      const { createHash } = await import('node:crypto');
      assert.equal(createHash('sha256').update(hashes.stdout).digest('hex'), manifest);
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
  for (const text of [link, reviewer, probe]) {
    if (process.platform === 'darwin') assert.equal(spawnSync('/bin/zsh', ['-fn'], { input: text }).status, 0);
    assert.ok(text.includes(manifest));
  }
  assert.match(link, /codex-heavy.*--arm-hello/);
  assert.match(reviewer, /codex-heavy.*--one-native-approved-hello-relay/);
  assert.match(reviewer, /SSH_CONNECTION/);
  assert.doesNotMatch(link + probe, /--one-native-approved|osascript/);
  assert.match(probe, /freepct >= 70/);
  assert.match(mailboxArguments(m1, 'tracked').at(-1), / --tracked-hello-mailbox /);
  for (const bad of [m1 + ';id', m1 + '/..', m1 + '\n', '/tmp/x']) {
    assert.throws(() => createHelloShortcuts(process.cwd(), m4, bad, pin));
    assert.throws(() => probeScript(bad, pin, pin));
  }
  assert.throws(() => probeScript(m1, pin, 'untrusted'));
});

test('Stop interrupts a silent tracked handshake without waiting on the SSH timeout', { timeout: 3000 }, async t => {
  const { root, decisions } = launch(t);
  const store = openM1Store(join(root, 'hello-m1'));
  t.after(() => store.close());
  const id = store.arm();
  decisions.push(accept);
  await api.pairM1();
  const input = new PassThrough();
  const output = new PassThrough();
  const handshake = assert.rejects(serveHello(root, input, output, async () => true, id));
  await delay(150);
  await api.stopM1();
  await handshake;
  assert.equal(input.destroyed, true);
  assert.equal(output.readableLength, 0);
  assert.equal((await api.getM1()).pairing, 'stopped');
});

test('tracked progress rejects malformed frames and retains incomplete frames until complete', async () => {
  const { channel } = await import('../../tools/local-coordination-pilot/gemma-dashboard-relay.mjs');
  const input = new PassThrough();
  const output = new PassThrough();
  const peer = channel(input, output);
  const digest = 'a'.repeat(64);
  try {
    input.write('@' + digest + ' deliv');
    assert.equal(peer.takeProgress(), undefined);
    input.write('ered\n@' + digest + ' requested\n@' + digest + ' approve-anything\n');
    assert.deepEqual(peer.takeProgress(), { digest, step: 'delivered' });
    assert.deepEqual(peer.takeProgress(), { digest, step: 'requested' });
    assert.throws(() => peer.takeProgress());
  } finally { peer.close(); }
});
