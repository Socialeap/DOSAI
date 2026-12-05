import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';

import { openProject } from '../../tools/coordination-prototype/project-store.mjs';
import { runManagedFixtureTurn } from '../../tools/local-coordination-pilot/managed-fixture-runner.mjs';
import { createLocalMcpFixtureReview, createManagedReview } from '../../tools/local-coordination-pilot/managed-review.mjs';
import { managedTurn, maxTurnBytes, readManagedOutput } from '../../tools/local-coordination-pilot/managed-turn.mjs';
import { mountDashboard } from '../fixtures/coordination/dashboard-dom.mjs';

const scope = { mode: 'managed-review' };
const localMcpScope = { mode: 'local-mcp-review' };
const approved = async () => true;
const claudeReply = structured_output => Buffer.from(JSON.stringify({
  type: 'result', subtype: 'success', is_error: false, structured_output,
}));
const steps = [['codex', 'assign'], ['claude', 'review'], ['codex', 'acknowledge']];

function newProject(t, options = scope) {
  const directory = mkdtempSync(join(tmpdir(), 'dosai-managed-test-'));
  const path = join(directory, 'review.sqlite');
  const project = openProject(path, options);
  t.after(() => {
    project.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { project, path };
}

test('local MCP review requires approval and sends committed worker updates through the dashboard', async t => {
  const { project, path } = newProject(t, localMcpScope);
  const approvals = [];
  const observed = new Set();
  let observe;
  let run;
  const review = createLocalMcpFixtureReview(project, record => {
    observe(record);
    observed.add(nodes.get('state-claude').textContent);
  }, {
    confirm(plan, digest) {
      approvals.push({ plan, digest });
      return approvals.length === 2;
    },
  });
  const { nodes } = mountDashboard({ dosaiProject: {
    async view() { return review.view(); },
    subscribe(observer) { observe = observer; },
    run() { run = review.run(); return run; },
    async stop() { return review.stop(); },
  } });
  await setImmediate();
  nodes.get('run').trigger('click');
  assert.equal((await run).phase, 'idle');
  assert.deepEqual(project.snapshot().events, []);
  await setImmediate();
  nodes.get('run').trigger('click');
  const finished = await run;
  assert.equal(finished.phase, 'complete');
  assert.equal(finished.notice, undefined);

  assert.equal(approvals.length, 2);
  assert.equal(approvals[1].plan.mode, 'offline-local-mcp-fixture');
  assert.equal(approvals[1].plan.transport, 'private-process-ipc');
  assert.equal(approvals[1].plan.externalCostLimitCents, 0);
  assert.match(approvals[1].digest, /^[a-f0-9]{64}$/);
  for (const state of ['Assigned', 'Working', 'Done']) assert.ok(observed.has(state), state);
  assert.equal(nodes.get('done-review').checked, true);
  assert.throws(() => openProject(path, scope), /Unexpected coordination database/);
  assert.throws(() => createManagedReview(project, () => {}, { confirm: approved }), /own fixture/);

  const reopened = openProject(path, localMcpScope);
  try {
    assert.deepEqual(reopened.snapshot().events.map(({ type, from, to }) => [type, from, to]), [
      ['assignment', 'codex', 'claude'], ['progress', 'claude', 'codex'], ['result', 'claude', 'codex'],
    ]);
    assert.equal(reopened.snapshot().tasks.review.note, 'The fixture needs an empty-input check.');
  } finally {
    reopened.close();
  }
});

test('Stop revokes both fixture endpoints before another update can commit', async t => {
  const { project, path } = newProject(t, localMcpScope);
  const review = createLocalMcpFixtureReview(project, record => {
    if (record.phase === 'running' && record.tasks.review.status === 'assigned') review.stop();
  }, { confirm: approved });

  assert.equal((await review.run()).phase, 'stopped');
  const reopened = openProject(path, localMcpScope);
  try {
    assert.equal(reopened.snapshot().phase, 'stopped');
    assert.deepEqual(reopened.snapshot().events.map(event => event.type), ['assignment']);
  } finally {
    reopened.close();
  }
});

test('approved workers drive the real dashboard renderer and preserve exactly one completed review', { timeout: 8000 }, async t => {
  const { project, path } = newProject(t);
  const approvals = [];
  const dispatched = [];
  const observations = [];
  let observer;
  let finished;
  const managed = createManagedReview(project, record => {
    observer(record);
    observations.push({
      site: nodes.get('link-review').dataset.direction,
      phase: nodes.get('graph').dataset.phase,
      reviewer: nodes.get('state-claude').textContent,
      note: nodes.get('note-review').textContent,
    });
  }, {
    async confirm(plan, digest) {
      approvals.push(digest);
      assert.equal(plan.externalCostLimitCents, 0);
      assert.equal(plan.mode, 'offline-fixture');
      assert.equal(plan.turns, 3);
      assert.deepEqual([plan.lead, plan.reviewer], ['codex', 'claude']);
      assert.match(digest, /^[a-f0-9]{64}$/);
      return true;
    },
    execute(request, options) {
      dispatched.push([request.actor, request.step]);
      assert.ok(Buffer.byteLength(JSON.stringify(request)) < 1024);
      return runManagedFixtureTurn(request, options);
    },
  });
  const { body, nodes } = mountDashboard({
    dosaiProject: {
      async view() { return managed.view(); },
      subscribe(receive) { observer = receive; },
      run(...args) {
        assert.equal(args.length, 0);
        finished = managed.run();
        return finished;
      },
      async stop() { return managed.stop(); },
    },
  });
  await setImmediate();
  assert.equal(body.dataset.reviewMode, 'managed');
  assert.equal(nodes.get('mode').textContent, 'Offline managed review');
  assert.equal(nodes.get('role-codex').disabled, true);
  nodes.get('run').trigger('click');
  assert.equal((await finished).phase, 'complete');
  assert.equal(approvals.length, 1);
  assert.deepEqual(dispatched, steps);
  assert.ok(observations.some(({ site, reviewer }) => site === 'lead' && reviewer === 'Assigned'));
  assert.ok(observations.some(({ site, reviewer }) => site === 'specialist' && reviewer === 'Working'));
  assert.deepEqual(observations.at(-1), {
    site: 'specialist', phase: 'complete', reviewer: 'Done', note: 'The fixture needs an empty-input check.',
  });
  assert.equal(nodes.get('done-review').checked, true);
  assert.equal(nodes.get('session-status').textContent, 'Review received and saved');
  assert.equal(nodes.get('run').disabled, true);

  assert.throws(() => openProject(path), /Unexpected coordination database/);
  const reopened = openProject(path, scope);
  try {
    const saved = reopened.snapshot();
    assert.deepEqual(saved.events.map(({ type, from, to }) => [type, from, to]), [
      ['assignment', 'codex', 'claude'], ['progress', 'claude', 'codex'], ['result', 'claude', 'codex'],
    ]);
    const restored = createManagedReview(reopened, () => {}, {
      confirm() { assert.fail('A restored review prompted for another run.'); },
    });
    assert.equal((await restored.run()).phase, 'complete');
  } finally {
    reopened.close();
  }
});

test('decline or Stop during approval leaves the project idle with no worker launch', async t => {
  const { project } = newProject(t);
  let promptCount = 0;
  const second = Promise.withResolvers();
  const managed = createManagedReview(project, () => {}, {
    confirm: () => ++promptCount === 1 ? false : second.promise,
    execute() { assert.fail('A worker launched without approval.'); },
  });
  assert.equal((await managed.run()).notice, 'Approval declined');
  const pending = managed.run();
  await setImmediate();
  assert.equal((await managed.run()).notice, 'Awaiting local approval');
  assert.equal(promptCount, 2);
  managed.stop();
  second.resolve(true);
  assert.equal((await pending).notice, 'Approval cancelled');
  assert.equal(project.snapshot().phase, 'idle');
  assert.deepEqual(project.snapshot().events, []);
});

test('Stop revokes the revision before a late specialist result can dispatch another Codex turn', { timeout: 6000 }, async t => {
  const { project, path } = newProject(t);
  const reached = Promise.withResolvers();
  const late = Promise.withResolvers();
  const dispatched = [];
  const managed = createManagedReview(project, () => {}, {
    confirm: approved,
    execute(turn, options) {
      dispatched.push(turn.step);
      if (turn.step !== 'review') return runManagedFixtureTurn(turn, options);
      options.onStart();
      reached.resolve(options.signal);
      return late.promise;
    },
  });
  const running = managed.run();
  const signal = await reached.promise;
  const stopped = managed.stop();
  assert.equal(signal.aborted, true);
  assert.equal(stopped.phase, 'stopped');
  late.resolve(claudeReply({ finding: 'missing_validation' }));
  assert.deepEqual(await running, stopped);
  assert.deepEqual(dispatched, ['assign', 'review']);
  assert.deepEqual(stopped.events.map(event => event.type), ['assignment', 'progress']);

  const reopened = openProject(path, scope);
  try {
    assert.equal(reopened.snapshot().phase, 'stopped');
    assert.throws(() => reopened.forActor('claude').update({
      task: 'review', type: 'result', expectedRevision: stopped.tasks.review.revision, note: 'Late result',
    }), /Task update rejected/);
    assert.deepEqual(reopened.snapshot().events, stopped.events);
  } finally {
    reopened.close();
  }
});

test('a conflicting receipt leaves the finding uncommitted and closes the review', { timeout: 6000 }, async t => {
  const { project } = newProject(t);
  const managed = createManagedReview(project, () => {}, {
    confirm: approved,
    execute(turn, options) {
      if (turn.step !== 'acknowledge') return runManagedFixtureTurn(turn, options);
      return runManagedFixtureTurn(managedTurn('acknowledge', 'no_issue'), options);
    },
  });
  const result = await managed.run();
  assert.equal(result.phase, 'stopped');
  assert.equal(result.notice, 'Review blocked');
  assert.equal(result.tasks.review.status, 'reviewing');
  assert.deepEqual(result.events.map(event => event.type), ['assignment', 'progress']);
});

test('a worker input request cannot invoke owner approval or dispatch the specialist', async t => {
  const { project } = newProject(t);
  const calls = [];
  const managed = createManagedReview(project, () => {}, {
    confirm() {
      calls.push('local-start-confirmation');
      return approved();
    },
    execute(turn) {
      calls.push(turn.step);
      const events = [
        { type: 'thread.started' },
        { type: 'turn.started' },
        { type: 'item.completed', item: { type: 'function_call', name: 'request_user_input' } },
        { type: 'item.completed', item: {
          type: 'agent_message', text: '{"assignment":"synthetic-empty-input-review"}',
        } },
        { type: 'turn.completed' },
      ];
      return Buffer.from(events.map(event => JSON.stringify(event) + '\n').join(''));
    },
  });
  const result = await managed.run();
  assert.equal(result.phase, 'stopped');
  assert.deepEqual(result.events, []);
  assert.deepEqual(await managed.run(), result);
  assert.deepEqual(calls, ['local-start-confirmation', 'assign']);
});

test('a persisted unfinished review requires Stop and cannot redispatch after restart', async t => {
  const { project } = newProject(t);
  project.start({ lead: 'codex', review: 'claude', test: 'carbon' });
  assert.throws(() => project.forActor('codex').update({
    task: 'test', type: 'assignment', expectedRevision: 0, note: 'Extra assignment',
  }), /Invalid task update/);
  let prompted = false;
  const restored = createManagedReview(project, () => {}, { confirm() { prompted = true; } });
  assert.equal((await restored.run()).phase, 'running');
  assert.equal(prompted, false);
  assert.equal(restored.stop().phase, 'stopped');
});

test('the owned fixture process closes when cancelled at launch', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  await assert.rejects(runManagedFixtureTurn(managedTurn('review'), {
    signal: controller.signal, onStart: () => controller.abort(),
  }), /closed without a result/);
});

test('CLI output accepts the closed schema and rejects oversized, ambiguous, or effect-bearing replies', () => {
  const review = managedTurn('review');
  assert.equal(readManagedOutput(review, claudeReply({ finding: 'missing_validation' })), 'missing_validation');
  assert.throws(() => readManagedOutput(review, claudeReply({ finding: 'missing_validation', role: 'codex' })),
    /reply rejected/);
  assert.throws(() => readManagedOutput(review, claudeReply({ finding: 'Arbitrary text' })), /reply rejected/);
  assert.throws(() => readManagedOutput(review, Buffer.alloc(maxTurnBytes + 1)), /size rejected/);
  assert.throws(() => readManagedOutput(review, Buffer.from('{"type":"result","type":"result"}')), /DUPLICATE_KEY/);
  const command = Buffer.from([
    '{"type":"thread.started"}', '{"type":"turn.started"}',
    '{"type":"item.started","item":{"type":"command_execution"}}', '{"type":"turn.completed"}', '',
  ].join('\n'));
  assert.throws(() => readManagedOutput(managedTurn('assign'), command), /Unexpected Codex event/);
});
