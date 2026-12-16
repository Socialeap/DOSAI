import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { openProject } from '../../tools/coordination-prototype/project-store.mjs';
import { reviewStudy } from '../../tools/local-coordination-pilot/broker.mjs';
import { createCodexAppServerFixtureExchange, createHelloFixtureExchange } from '../../tools/local-coordination-pilot/codex-app-server-stdio.mjs';
import { createCodexGemmaFixture, createHelloReviewFixture } from '../../tools/local-coordination-pilot/codex-gemma-fixture.mjs';
import { task, taskSha256 } from '../../tools/local-coordination-pilot/hello-review-task.mjs';
import { helloAssignment, helloLeadTurn, helloMode, readHelloReport } from '../../tools/local-coordination-pilot/hello-review.mjs';
import { DatabaseSync } from 'node:sqlite';
import { gemmaFixturePrompt, gemmaPlanSha256 } from '../../tools/local-coordination-pilot/gemma-review-preflight.mjs';
import { createAntigravityFixtureReview } from '../../tools/local-coordination-pilot/managed-review.mjs';
import { managedTurn } from '../../tools/local-coordination-pilot/managed-turn.mjs';

const provider = 'openai_chatgpt_plan';
const appServer = { app: 'dosai-private-beta', model: 'gpt-6.2-sol' };
const finding = 'missing_validation';
const request = {
  mode: 'offline-fixture', method: 'turn/start',
  params: {
    model: appServer.model, serviceTierForTurn: 'default',
    input: [{ type: 'text', text: managedTurn('assign', undefined, 'carbon').prompt }],
    outputSchema: managedTurn('assign', undefined, 'carbon').schema,
  },
};
const threadId = 'thread-fixture';
const turnId = 'turn-fixture';
const scope = { threadId, turnId };
const running = { id: turnId, status: 'inProgress', items: [], error: null };
const started = { method: 'turn/started', params: { threadId, turn: running } };
const completed = {
  method: 'turn/completed', params: { threadId, turn: { ...running, status: 'completed' } },
};
const message = reply => ({
  method: 'item/completed',
  params: {
    ...scope,
    item: { type: 'agentMessage', id: 'message-fixture', phase: 'final_answer', text: JSON.stringify(reply) },
  },
});
const threadResult = {
  thread: { id: threadId, ephemeral: true, modelProvider: provider },
  model: appServer.model, modelProvider: provider, approvalPolicy: 'never',
  sandbox: { type: 'readOnly', networkAccess: false },
  instructionSources: [],
};

function channel({ thread = threadResult, onTurn, initFrame, onThread } = {}) {
  const input = new PassThrough();
  const commands = [];
  const send = (...frames) => {
    const bytes = Buffer.from(frames.map(value => JSON.stringify(value) + '\n').join(''));
    input.write(bytes.subarray(0, 13));
    input.write(bytes.subarray(13));
  };
  const output = new Writable({
    write(chunk, _encoding, callback) {
      const rpc = JSON.parse(chunk.toString());
      commands.push(rpc);
      if (rpc.method === 'initialize') {
        if (initFrame) input.write(initFrame);
        else send({ id: rpc.id, result: { userAgent: 'codex-app-server/0.172.0' } });
      } else if (rpc.method === 'thread/start') {
        onThread?.();
        send({ id: rpc.id, result: thread });
      } else if (rpc.method === 'turn/start') {
        if (onTurn) onTurn(send, rpc, input);
        else {
          const [field] = rpc.params.outputSchema.required;
          send({ id: rpc.id, result: { turn: running } }, started,
            message(field === 'assignment' ? { assignment: reviewStudy } : { received: finding }), completed);
        }
      }
      callback();
    },
  });
  return { input, output, commands };
}

function run(fixture, signal = new AbortController().signal) {
  return createCodexAppServerFixtureExchange(() => fixture)(request, { appServer, signal });
}

function observation(overrides = {}) {
  return Buffer.from(JSON.stringify({
    mode: 'offline-fixture', app: appServer.app, registrationDigest: 'a'.repeat(64),
    scope: 'chatgpt.tokens.use.direct', personalPlan: true, appLimitPercent: 25,
    includedUsageAvailable: true, observedAtMs: Date.now(), signatureRequirementVerified: true,
    executableSha256: 'b6d4ae3a01f5a044d80deba107b27e995944d012a8132cee8a4f3e05c2fd2448',
    ...overrides,
  }));
}

const gap = 'MISSING_EMPTY_INPUT_TEST';
const sha = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

function pilot(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dosai-codex-gemma-'));
  const open = new Set();
  t.after(() => {
    for (const session of open) session.close();
    rmSync(root, { recursive: true, force: true });
  });
  const channels = [], approvals = [], requests = [], updates = [];
  const evidence = observation(options.evidence);
  function start() {
    const session = (options.hello ? createHelloReviewFixture : createCodexGemmaFixture)(root, {
      publish(update) {
        updates.push(update);
        options.onUpdate?.(update);
      },
      confirm(plan, digest, signal) {
        approvals.push({ plan, digest, signal });
        return options.leadApproval ? options.leadApproval(digest) : digest;
      },
      codex: {
        observe: () => options.observe ? options.observe(evidence) : evidence,
        openChannel() {
          const stream = channel({
            thread: options.thread,
            onThread: options.onThread,
            onTurn(send, rpc) {
              const schema = rpc.params.outputSchema;
              const [field] = schema.required;
              const id = schema.properties[field].enum[0];
              const reply = options.reply ? options.reply(field, id, rpc) : { [field]: id };
              if (reply) send({ id: rpc.id, result: { turn: running } }, started, message(reply), completed);
            },
          });
          channels.push(stream);
          return stream;
        },
      },
      gemma: {
        observeWorker: options.worker ?? (() => ({ available: true, externalCostCents: 0 })),
        confirm(plan, digest, signal) {
          approvals.push({ plan, digest, signal });
          return options.workerApproval ? options.workerApproval(digest) : digest;
        },
        exchange({ assignment, request }) {
          requests.push({ assignment, request });
          const { assignmentId, assignmentSha256 } = assignment;
          const reply = { assignmentId, assignmentSha256, bytes: Buffer.from(JSON.stringify({ finding: gap })) };
          return options.review ? options.review(reply) : reply;
        },
      },
    });
    open.add(session);
    return session;
  }
  const session = start();
  function reopen() {
    session.close();
    open.delete(session);
    return start();
  }
  return { session, start, reopen, approvals, channels, requests, updates, root };
}

const shortLimit = { label: 'AAA', limit: 2 };
const splitEmoji = { label: '*AAA', limit: 4 };
const findings = { status: 'findings', examples: [shortLimit, splitEmoji] };
const proposed = { decision: 'add-tests', checks: ['preserve-unicode', 'respect-limit'] };

function helloPilot(t, overrides = {}) {
  return pilot(t, {
    hello: true,
    review: reply => ({
      ...reply, bytes: Buffer.from(JSON.stringify({
        assignmentSha256: reply.assignmentSha256, ...(overrides.report ?? findings),
      })),
    }),
    reply: (field, id) => field === 'assignment' ? { assignment: id }
      : { reportSha256: id, ...(overrides.recommendation ?? proposed) },
    ...overrides,
  });
}

test('Hello lead delegates the fixed packet, prioritizes both examples and reopens without replay', async t => {
  const { session, reopen, approvals, channels, requests, updates } = helloPilot(t);
  const saved = await session.run();
  assert.equal(saved.phase, 'complete');
  assert.equal(saved.liveLaunchPermitted, false);
  assert.deepEqual(updates.map(value => value.phase),
    ['approval', 'assigning', 'assigned', 'reviewing', 'result', 'synthesizing', 'complete']);
  assert.equal(saved.assignment.taskSha256, taskSha256);
  assert.notEqual(saved.assignment.planSha256, gemmaPlanSha256);
  assert.equal(approvals[0].plan.mode, helloMode);
  assert.equal(approvals[0].digest, sha(approvals[0].plan));
  assert.equal(approvals[1].digest, saved.assignment.assignmentSha256);
  assert.equal(sha(approvals[1].plan), saved.assignment.planSha256);
  assert.equal(requests[0].request.prompt, task);
  assert.equal(requests[0].request.plan.network, false);
  assert.equal(requests[0].request.plan.tools, false);
  assert.deepEqual(saved.report.examples, findings.examples);
  assert.deepEqual(saved.recommendation, { reportSha256: saved.report.reportSha256, ...proposed });
  assert.match(saved.summary, /exact-fit.*😀AAA.*Unicode.*AAA.*within the limit/);
  for (const [index, stream] of channels.entries()) {
    const data = JSON.parse(stream.commands[3].params.input[0].text.split('\n')[1]);
    assert.deepEqual(data, { assignmentSha256: saved.assignment.assignmentSha256, task,
      ...(index === 1 && { report: saved.report }) });
    assert.ok(stream.input.destroyed && stream.output.destroyed);
  }
  const restored = reopen();
  assert.deepEqual(await restored.run(), saved);
  assert.deepEqual(restored.stop(), saved);
  assert.deepEqual([approvals.length, requests.length, channels.length], [2, 1, 2]);
});

test('clean, partial, incomplete and single-finding reviews retain their distinct scope', async t => {
  for (const [status, examples, decision, checks, wording] of [
    ['clean', [], 'no-gaps-reported', [], /no gaps within/],
    ['incomplete', [], 'request-review', [], /follow-up/],
    ['incomplete', [splitEmoji], 'request-review', ['preserve-unicode'], /follow-up.*Unicode/],
    ['findings', [shortLimit], 'add-tests', ['respect-limit'], /within the limit/],
  ]) {
    const { session, reopen } = helloPilot(t, {
      report: { status, examples }, recommendation: { decision, checks },
    });
    const saved = await session.run();
    assert.equal(saved.phase, 'complete');
    assert.equal(saved.report.status, status);
    assert.equal(saved.needsFollowUp, decision === 'request-review');
    assert.match(saved.summary, wording);
    assert.deepEqual(reopen().view(), saved);
  }
});

test('Hello rejects unbound, duplicate, oversized and unsupported reviewer claims before synthesis', async t => {
  for (const invalid of [
    { ...findings, assignmentSha256: 'a'.repeat(64) },
    { ...findings, examples: [shortLimit, { label: 'AAAA', limit: 1 }] },
    { ...findings, examples: [{ label: 'AAAAA', limit: 4 }] },
    { ...findings, examples: [{ label: 'external text', limit: 1 }] },
    { ...findings, examples: [] }, { ...findings, status: 'clean' },
    { ...findings, extra: true }, { status: 'unknown', examples: [] },
    Buffer.alloc(1025), Buffer.from('{"status":"clean","status":"findings"}'),
  ]) {
    const { session, channels, reopen } = helloPilot(t, {
      review: reply => ({ ...reply, bytes: Buffer.isBuffer(invalid) ? invalid :
        Buffer.from(JSON.stringify({ assignmentSha256: reply.assignmentSha256, ...invalid })) }),
    });
    const saved = await session.run();
    assert.equal(saved.held, true);
    assert.equal(saved.report, null);
    assert.deepEqual(await reopen().run(), saved);
    assert.equal(channels.length, 1);
  }
});

test('a digest alone, omissions, inventions or false clearance hold synthesis and retain the report', async t => {
  for (const [report, recommendation] of [
    [findings, {}], [findings, { ...proposed, reportSha256: 'b'.repeat(64) }],
    [findings, { ...proposed, checks: ['respect-limit'] }],
    [findings, { ...proposed, checks: ['respect-limit', 'respect-limit'] }],
    [findings, { ...proposed, decision: 'no-gaps-reported' }],
    [findings, { ...proposed, note: 'unscoped text' }],
    [{ status: 'clean', examples: [] }, proposed],
    [{ status: 'incomplete', examples: [] }, { decision: 'no-gaps-reported', checks: [] }],
  ]) {
    const { session, reopen, channels } = helloPilot(t, { report, recommendation });
    const held = await session.run();
    assert.equal(held.phase, 'synthesizing');
    assert.ok(held.held);
    assert.deepEqual(held.report.examples, report.examples);
    assert.equal(held.recommendation, null);
    assert.deepEqual(await reopen().run(), held);
    assert.equal(channels.length, 2);
  }
});

test('Stop from another window during synthesis keeps the report and fences late replies', async t => {
  const pending = Promise.withResolvers();
  const { session, start, reopen, channels, requests } = helloPilot(t, {
    reply(field, id) {
      if (field === 'assignment') return { assignment: id };
      pending.resolve(id);
    },
  });
  const owner = start();
  const result = session.run();
  const id = await Promise.race([pending.promise, result.then(() => assert.fail('No synthesis turn'))]);
  const stopped = owner.stop();
  assert.equal(stopped.phase, 'stopped');
  assert.equal(stopped.report.reportSha256, id);
  assert.equal(stopped.recommendation, null);
  channels[1].input.write(Buffer.from([{ id: 3, result: { turn: running } }, started,
    message({ reportSha256: id, ...proposed }), completed]
    .map(frame => JSON.stringify(frame) + '\n').join('')));
  assert.deepEqual(await result, stopped);
  assert.ok(channels[1].input.destroyed && channels[1].output.destroyed);
  assert.deepEqual(await reopen().run(), stopped);
  assert.deepEqual([channels.length, requests.length], [2, 1]);
});

test('a foreign report or edited Hello prompt cannot open the lead channel', async () => {
  const assignment = helloAssignment();
  const report = readHelloReport(assignment, Buffer.from(JSON.stringify({
    assignmentSha256: assignment.assignmentSha256, ...findings,
  })));
  const turn = helloLeadTurn(assignment, 'synthesize', report);
  const edited = {
    ...request, params: {
      ...request.params, outputSchema: turn.schema, input: [{ type: 'text', text: turn.prompt + ' extra' }],
    },
  };
  let opens = 0;
  for (const bound of [assignment, helloAssignment()]) {
    const exchange = createHelloFixtureExchange(() => { opens++; }, bound, 'synthesize', report);
    await assert.rejects(exchange(edited, { appServer, signal: new AbortController().signal }));
  }
  assert.equal(opens, 0);
});

test('Stop during Hello review aborts a nonresponsive reviewer and no synthesis can restart', async t => {
  const pending = Promise.withResolvers();
  const arrived = Promise.withResolvers();
  const { session, reopen, channels, requests } = helloPilot(t, {
    review(reply) { arrived.resolve(reply); return pending.promise; },
  });
  const runningSession = session.run();
  const reply = await Promise.race([arrived.promise, runningSession.then(() => assert.fail('No review'))]);
  const stopped = session.stop();
  assert.equal(stopped.phase, 'stopped');
  assert.equal(stopped.report, null);
  assert.equal(requests[0].request.signal.aborted, true);
  assert.deepEqual(await runningSession, stopped);
  pending.resolve({ ...reply, bytes: Buffer.from(JSON.stringify({
    assignmentSha256: reply.assignmentSha256, ...findings,
  })) });
  await setImmediate();
  assert.deepEqual(await reopen().run(), stopped);
  assert.deepEqual([channels.length, requests.length], [1, 1]);
});

test('Hello respects separate approvals and loss of included usage before synthesis', async t => {
  for (const [options, count] of [
    [{ leadApproval: () => false }, 0],
    [{ workerApproval: () => gemmaPlanSha256 }, 1],
    [{ worker: () => ({ available: true, externalCostCents: 1 }) }, 0],
  ]) {
    const { session, channels, requests } = helloPilot(t, options);
    assert.ok((await session.run()).held);
    assert.deepEqual([channels.length, requests.length], [count, 0]);
  }
  let expired = false;
  const { session, channels, reopen } = helloPilot(t, {
    onUpdate: saved => { if (saved.phase === 'result') expired = true; },
    observe: bytes => expired ? observation({ includedUsageAvailable: false }) : bytes,
  });
  const held = await session.run();
  assert.equal(held.phase, 'result');
  assert.ok(held.held && held.report && !held.recommendation);
  assert.deepEqual(await reopen().run(), held);
  assert.equal(channels.length, 1);
});

test('corrupt persisted recommendation is rejected before display or another exchange', async t => {
  const { session, root, channels, reopen } = helloPilot(t);
  const saved = await session.run();
  const db = new DatabaseSync(join(root, helloMode, 'handoff.sqlite'));
  try {
    db.prepare("UPDATE checkpoints SET snapshot = json_set(snapshot, '$.recommendation.decision', 'no-gaps-reported') WHERE revision = ?")
      .run(saved.revision);
  } finally {
    db.close();
  }
  const restored = reopen();
  assert.throws(restored.view);
  await assert.rejects(restored.run());
  assert.equal(channels.length, 2);
});

test('Codex assigns Gemma once and acknowledges only the saved result with no manual forwarding', async t => {
  const { session, reopen, approvals, channels, requests, updates } = pilot(t);
  assert.equal(session.view().phase, 'idle');
  assert.equal(channels.length, 0);
  const saved = await session.run();
  assert.equal(saved.phase, 'acknowledged');
  assert.equal(saved.held, false);
  assert.equal(saved.liveLaunchPermitted, false);
  assert.equal(saved.finding, gap);
  const { assignmentSha256, fixture } = saved.assignment;
  assert.equal(saved.resultId, sha(['dosai-gemma-result-v1', assignmentSha256, gap]));
  assert.deepEqual(updates.map(x => x.phase),
    ['approval', 'assigning', 'assigned', 'reviewing', 'result', 'acknowledging', 'acknowledged']);
  assert.deepEqual(updates.map(x => x.finding), [null, null, null, null, gap, gap, gap]);
  assert.equal(approvals.length, 2);
  assert.equal(approvals[0].digest, sha(approvals[0].plan));
  assert.equal(approvals[0].plan.externalCostLimitCents, 0);
  assert.equal(approvals[0].plan.permittedAcknowledgment, saved.resultId);
  assert.deepEqual(approvals[0].plan.assignment, saved.assignment);
  assert.equal(approvals[1].digest, assignmentSha256);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].assignment, saved.assignment);
  assert.equal(requests[0].request.planSha256, gemmaPlanSha256);
  assert.equal(requests[0].request.prompt, gemmaFixturePrompt);
  assert.equal(requests[0].request.plan.network, false);
  const data = channels.map(({ commands, input, output }) => {
    assert.deepEqual(commands.map(c => c.method), ['initialize', 'initialized', 'thread/start', 'turn/start']);
    assert.equal(commands[2].params.sandbox, 'read-only');
    assert.ok(input.destroyed && output.destroyed);
    return JSON.parse(commands[3].params.input[0].text.split('\n')[1]);
  });
  assert.deepEqual(data, [{ fixture, assignmentSha256 }, { assignmentSha256, resultId: saved.resultId }]);
  const restored = reopen();
  assert.deepEqual(restored.view(), saved);
  assert.deepEqual(await restored.run(), saved);
  assert.equal(channels.length, 2);
  assert.equal(approvals.length, 2);
  assert.equal(requests.length, 1);
});

test('missing cost, stale or changed evidence, denials and wrong scope never reach the reviewer', async t => {
  for (const [options, expectedChannels, expectedApprovals] of [
    [{ evidence: { appLimitPercent: 100 } }, 0, 0],
    [{ evidence: { includedUsageAvailable: false } }, 0, 0],
    [{ evidence: { signatureRequirementVerified: false } }, 0, 0],
    [{ evidence: { observedAtMs: Date.now() - 61_000 } }, 0, 0],
    [{ worker: () => ({ available: true }) }, 0, 0],
    [{ worker: () => ({ available: true, externalCostCents: 1 }) }, 0, 0],
    [{ leadApproval: () => true }, 0, 1],
    [{ thread: { ...threadResult, modelProvider: 'other' } }, 1, 1],
    [{ reply: () => ({ assignment: reviewStudy }) }, 1, 1],
    [{ workerApproval: () => gemmaPlanSha256 }, 1, 2],
  ]) {
    const { session, channels, requests, approvals } = pilot(t, options);
    assert.equal((await session.run()).held, true);
    assert.equal(channels.length, expectedChannels);
    assert.equal(approvals.length, expectedApprovals);
    assert.equal(requests.length, 0);
  }
  let changed = false;
  const switched = pilot(t, {
    observe: original => changed ? observation({ registrationDigest: 'e'.repeat(64) }) : original,
    leadApproval(digest) { changed = true; return digest; },
  });
  assert.equal((await switched.session.run()).held, true);
  assert.equal(switched.channels.length, 0);
});

test('loss of included usage during initialization prevents turn/start', async t => {
  let eligible = true;
  const { session, channels, requests } = pilot(t, {
    observe: evidence => eligible ? evidence : observation({ includedUsageAvailable: false }),
    onThread() { eligible = false; },
  });
  assert.equal((await session.run()).held, true);
  assert.equal(channels.length, 1);
  assert.deepEqual(channels[0].commands.map(x => x.method), ['initialize', 'initialized', 'thread/start']);
  assert.equal(requests.length, 0);
});

test('another window can stop during channel setup before scoped input goes out', async t => {
  let observer;
  const { session, start, channels, requests } = pilot(t, { onThread() { observer.stop(); } });
  observer = start();
  assert.equal((await session.run()).phase, 'stopped');
  assert.equal(channels.length, 1);
  assert.equal(channels[0].commands.at(-1).method, 'thread/start');
  assert.equal(requests.length, 0);
});

test('Stop at either approval disallows late consent, even after reopening', async t => {
  for (const phase of ['leadApproval', 'workerApproval']) {
    const pending = Promise.withResolvers();
    const prompted = Promise.withResolvers();
    const { session, reopen, approvals, channels, requests } = pilot(t, {
      [phase](digest) { prompted.resolve(digest); return pending.promise; },
    });
    const run = session.run();
    const digest = await prompted.promise;
    const stopped = session.stop();
    assert.equal(approvals.at(-1).signal.aborted, true);
    assert.equal(stopped.phase, 'stopped');
    assert.deepEqual(await run, stopped);
    pending.resolve(digest);
    assert.deepEqual(await reopen().run(), stopped);
    assert.equal(channels.length, phase === 'leadApproval' ? 0 : 1);
    assert.equal(requests.length, 0);
  }
});

test('foreign and malformed reviewer results never start acknowledgment or replay after reopening', async t => {
  for (const override of [
    { assignmentId: 'foreign' }, { assignmentSha256: '0'.repeat(64) }, { extra: 'unknown' },
    { bytes: Buffer.from('{"finding":"NO_FINDINGS"}') },
    { bytes: Buffer.from('{"finding":"NO_FINDINGS","finding":"MISSING_EMPTY_INPUT_TEST"}') },
  ]) {
    const { session, reopen, requests, channels } = pilot(t, { review: valid => ({ ...valid, ...override }) });
    const saved = await session.run();
    assert.equal(saved.phase, 'reviewing');
    assert.equal(saved.held, true);
    assert.equal(saved.finding, null);
    assert.deepEqual(await reopen().run(), saved);
    assert.equal(requests.length, 1);
    assert.equal(channels.length, 1);
  }
});

test('a lost lead allowance or wrong acknowledgment keeps the finding pending without a resend', async t => {
  for (const lost of [true, false]) {
    let expired = false;
    const { session, reopen, channels, requests } = pilot(t, {
      observe: evidence => expired ? observation({ includedUsageAvailable: false }) : evidence,
      review(valid) { expired = lost; return valid; },
      reply: (field, id) => field === 'assignment' ? { assignment: id } : { received: '0'.repeat(64) },
    });
    const saved = await session.run();
    assert.equal(saved.phase, lost ? 'result' : 'acknowledging');
    assert.equal(saved.held, true);
    assert.equal(saved.finding, gap);
    assert.deepEqual(await reopen().run(), saved);
    assert.equal(channels.length, lost ? 1 : 2);
    assert.equal(requests.length, 1);
  }
});

test('Stop fences an unresponsive reviewer and ignores a matching late reply across reopen', async t => {
  const pending = Promise.withResolvers();
  const sent = Promise.withResolvers();
  const { session, start, reopen, channels, requests } = pilot(t, {
    review(valid) { sent.resolve(valid); return pending.promise; },
  });
  const run = session.run();
  const valid = await sent.promise;
  assert.equal((await start().run()).held, true);
  assert.equal((await session.run()).phase, 'reviewing');
  const stopped = session.stop();
  assert.equal(stopped.phase, 'stopped');
  assert.equal(requests[0].request.signal.aborted, true);
  assert.deepEqual(await run, stopped);
  const restored = reopen();
  pending.resolve(valid);
  await setImmediate();
  assert.deepEqual(await restored.run(), stopped);
  assert.equal(stopped.finding, null);
  assert.equal(channels.length, 1);
  assert.equal(requests.length, 1);
});

test('a second window cancels the active owner without a reply', { timeout: 2000 }, async t => {
  for (const phase of ['assignment', 'review', 'received']) {
    const waiting = Promise.withResolvers();
    const { session, start, channels, requests } = pilot(t, {
      reply(field, id) {
        if (field === phase) { waiting.resolve(); return null; }
        return { [field]: id };
      },
      review(valid) {
        if (phase !== 'review') return valid;
        waiting.resolve();
        return new Promise(() => {});
      },
    });
    const observer = start();
    const run = session.run();
    await waiting.promise;
    const stopped = observer.stop();
    assert.equal(stopped.phase, 'stopped');
    assert.deepEqual(await run, stopped);
    if (phase === 'review') assert.equal(requests[0].request.signal.aborted, true);
    assert.ok(channels.every(x => x.input.destroyed && x.output.destroyed));
    assert.equal(stopped.finding, phase === 'received' ? gap : null);
  }
});

test('Stop during an unconfirmed lead turn closes both streams and keeps any accepted finding', async t => {
  for (const field of ['assignment', 'received']) {
    const sent = Promise.withResolvers();
    const { session, reopen, channels, requests } = pilot(t, {
      reply(key, id) {
        if (key === field) { sent.resolve(); return null; }
        return { [key]: id };
      },
    });
    const run = session.run();
    await sent.promise;
    const stopped = session.stop();
    assert.equal(stopped.phase, 'stopped');
    assert.deepEqual(await run, stopped);
    assert.equal(stopped.finding, field === 'received' ? gap : null);
    assert.deepEqual(await reopen().run(), stopped);
    assert.equal(requests.length, field === 'received' ? 1 : 0);
    assert.ok(channels.every(x => x.input.destroyed && x.output.destroyed));
  }
});

test('two owned stdio exchanges drive one approved Codex and Hydrogen fixture review', async t => {
  const project = openProject(':memory:', { mode: 'antigravity-review' });
  t.after(() => project.close());
  const channels = [];
  const observe = observation();
  let approved = false;
  const review = createAntigravityFixtureReview(project, () => {}, {
    async confirm() { approved = true; return true; },
    sdkFixture: () => Buffer.from(JSON.stringify({ finding })),
    codexFixture: {
      observe: () => observe,
      exchange: createCodexAppServerFixtureExchange(() => {
        assert.equal(approved, true);
        const fixture = channel();
        channels.push(fixture);
        return fixture;
      }),
    },
  });

  const result = await review.run();
  assert.equal(result.phase, 'complete');
  assert.deepEqual(result.events.map(event => event.type), ['assignment', 'progress', 'result']);
  assert.equal(channels.length, 2);
  for (const { commands, input, output } of channels) {
    assert.deepEqual(commands.map(command => command.method), ['initialize', 'initialized', 'thread/start', 'turn/start']);
    assert.equal(commands[0].params.clientInfo.name, appServer.app);
    assert.deepEqual(commands[2].params, {
      model: appServer.model, modelProvider: provider, ephemeral: true,
      approvalPolicy: 'never', sandbox: 'read-only', environments: [],
    });
    assert.equal(commands[3].params.threadId, threadId);
    assert.equal(commands[3].params.serviceTierForTurn, 'default');
    assert.ok(input.destroyed && output.destroyed);
  }
});

test('a changed provider, persistence mode, sandbox, or instructions denies before inference', async () => {
  for (const patch of [
    { modelProvider: 'openai' }, { model: 'different-model' },
    { thread: { ...threadResult.thread, ephemeral: false } }, { approvalPolicy: 'on-request' },
    { sandbox: { type: 'readOnly', networkAccess: true } }, { instructionSources: ['/fixture/AGENTS.md'] },
  ]) {
    const fixture = channel({ thread: { ...threadResult, ...patch } });
    await assert.rejects(run(fixture), /fixture rejected/);
    assert.deepEqual(fixture.commands.map(command => command.method), ['initialize', 'initialized', 'thread/start']);
  }
});

test('an arbitrary prompt or extra turn parameter is rejected before channel creation', async () => {
  let opens = 0;
  const exchange = createCodexAppServerFixtureExchange(() => { opens++; return channel(); });
  const options = { appServer, signal: new AbortController().signal };
  await assert.rejects(exchange({ ...request, params: {
    ...request.params, input: [{ type: 'text', text: 'unexpected' }],
  } }, options), /fixture request rejected/);
  await assert.rejects(exchange({ ...request, params: {
    ...request.params, cwd: '/unexpected',
  } }, options), /fixture request rejected/);
  assert.equal(opens, 0);
});

test('allowance exhaustion on admission or in a running turn is projected without retry', async () => {
  for (const messages of [
    [{ id: 3, error: { code: -32603, data: { code: 'subscription_sharing_usage_limit_exceeded' } } }],
    [{ id: 3, result: { turn: running } }, started, {
      method: 'error', params: { ...scope, willRetry: false, error: { codexErrorInfo: 'usageLimitExceeded' } },
    }],
    [{ id: 3, result: { turn: running } }, started, {
      method: 'turn/completed', params: { threadId, turn: {
        ...running, status: 'failed', error: { codexErrorInfo: 'usageLimitExceeded' },
      } },
    }],
  ]) {
    const fixture = channel({ onTurn: send => send(...messages) });
    assert.deepEqual(JSON.parse(await run(fixture)), {
      status: 'failed', code: 'subscription_sharing_usage_limit_exceeded',
    });
    assert.equal(fixture.commands.filter(command => command.method === 'turn/start').length, 1);
    assert.ok(fixture.input.destroyed && fixture.output.destroyed);
  }
});

test('server requests, tool events, retries, and mismatched turn IDs close without a response', async () => {
  for (const event of [
    { id: 4, method: 'item/tool/requestUserInput', params: scope },
    { method: 'item/started', params: { ...scope, item: { type: 'commandExecution', id: 'tool-fixture' } } },
    { method: 'error', params: { ...scope, willRetry: true, error: { codexErrorInfo: 'usageLimitExceeded' } } },
    { method: 'model/rerouted', params: scope },
    { ...completed, params: { ...completed.params, turn: { ...completed.params.turn, id: 'other-turn' } } },
    { ...completed, params: { ...completed.params, turn: {
      ...completed.params.turn, items: [{ type: 'commandExecution' }],
    } } },
  ]) {
    const fixture = channel({ onTurn: send => send({ id: 3, result: { turn: running } }, started, event) });
    await assert.rejects(run(fixture), /fixture rejected/);
    assert.equal(fixture.commands.length, 4);
    assert.ok(fixture.input.destroyed && fixture.output.destroyed);
  }
});

test('ambiguous JSON, replays, oversized frames, and premature EOF cannot produce a receipt', async () => {
  for (const initFrame of [
    '{"id":1,"id":1,"result":{"userAgent":"fixture"}}\n',
    '{"id":2,"result":{"userAgent":"fixture"}}\n',
    ' '.repeat(32 * 1024 + 1),
  ]) {
    const fixture = channel({ initFrame });
    await assert.rejects(run(fixture), /fixture rejected/);
    assert.equal(fixture.commands.length, 1);
  }

  const first = message({ assignment: reviewStudy });
  for (const events of [[first, first, completed], [first], [completed]]) {
    const fixture = channel({ onTurn(send, _rpc, input) {
      send({ id: 3, result: { turn: running } }, started, ...events);
      input.end();
    } });
    await assert.rejects(run(fixture), /fixture rejected/);
  }
});

test('Stop closes both owned streams and ignores a late valid terminal reply', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const reached = Promise.withResolvers();
  const fixture = channel({
    onTurn(send) {
      send({ id: 3, result: { turn: running } }, started);
      reached.resolve(() => send(message({ assignment: reviewStudy }), completed));
    },
  });
  const pending = run(fixture, controller.signal);
  const late = await reached.promise;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  late();
  await setImmediate();
  assert.ok(fixture.input.destroyed && fixture.output.destroyed);
  assert.equal(fixture.commands.length, 4);
});
