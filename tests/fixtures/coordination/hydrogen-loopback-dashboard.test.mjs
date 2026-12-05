// Device fixture. Run through hydrogen-loopback-tls-probe.py --verify-dashboard.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { openProject } from '../../../tools/coordination-prototype/project-store.mjs';
import { createAntigravityFixtureReview } from '../../../tools/local-coordination-pilot/managed-review.mjs';
import { mountDashboard } from './dashboard-dom.mjs';

const mode = { mode: 'antigravity-review' };
const probe = fileURLToPath(new URL('./hydrogen-loopback-tls-probe.py', import.meta.url));
const digest = record => createHash('sha256').update(JSON.stringify(record)).digest('hex');

function startLoopback(scenario, directory) {
  const child = spawn(process.env.DOSAI_FIXTURE_PYTHON,
    ['-I', '-B', probe, process.execPath, '--dashboard-stdio', scenario], {
      env: { HOME: directory, TMPDIR: directory, PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'inherit'],
    });
  const frames = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const exited = once(child, 'close');
  child.stdin.on('error', () => {}); // Exit and the receipt protocol determine whether a control was accepted.
  async function receive() {
    const { done, value } = await frames.next();
    assert.ok(!done && value.length < 512, 'Missing or oversized loopback fixture record.');
    return JSON.parse(value);
  }

  return {
    receive,
    send(record) { child.stdin.write(JSON.stringify(record) + '\n'); },
    async close() {
      child.stdin.end();
      await exited;
    },
    async finish() {
      const receipt = await receive();
      assert.equal((await frames.next()).done, true);
      assert.deepEqual(await exited, [0, null]);
      return receipt;
    },
  };
}

for (const scenario of ['success', 'decline', 'stop']) {
  test('dashboard review with confined TLS: ' + scenario, { timeout: 10_000 }, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dosai-dashboard-loopback-'));
    const path = join(directory, 'review.sqlite');
    const project = openProject(path, mode);
    let observe;
    let running;
    let relay;
    let approved;
    let disposition;
    let reviewCalls = 0;
    const requestObserved = Promise.withResolvers();
    const history = [];
    const review = createAntigravityFixtureReview(project, record => {
      observe(record);
      history.push([record.tasks.review.status, nodes.get('link-review').dataset.direction,
        nodes.get('state-carbon').textContent, record.notice]);
    }, {
      async confirm(plan, planDigest, signal) {
        assert.equal(planDigest, digest(plan));
        assert.equal(plan.mode, 'offline-fixture');
        assert.equal(plan.externalCostLimitCents, 0);
        assert.deepEqual(project.snapshot().events, []);
        relay = startLoopback(scenario, directory);
        const prompt = await relay.receive();
        assert.deepEqual(Object.keys(prompt), ['planDigest']);
        assert.match(prompt.planDigest, /^[a-f0-9]{64}$/);
        signal.throwIfAborted();
        if (scenario === 'decline') {
          relay.send('DENY');
          assert.deepEqual(await relay.finish(), { status: 'APPROVAL_DECLINED' });
          return false;
        }
        const displayedPlan = Object.freeze({ ...plan, transportPlanDigest: prompt.planDigest });
        approved = Object.freeze({ plan: displayedPlan, digest: digest(displayedPlan) });
        return true;
      },
      async sdkFixture(request, { signal }) {
        reviewCalls++;
        assert.equal(request.mode, 'offline-fixture');
        assert.equal(request.model, 'gemini-4-hydrogen');
        assert.equal(approved.digest, digest(approved.plan));
        assert.equal(project.snapshot().tasks.review.status, 'reviewing');
        signal.throwIfAborted();
        const stop = () => relay.send('STOP');
        signal.addEventListener('abort', stop, { once: true });
        try {
          relay.send({ planDigest: approved.plan.transportPlanDigest });
          if (scenario === 'stop') {
            assert.deepEqual(await relay.receive(), { status: 'REQUEST_OBSERVED' });
            requestObserved.resolve();
          }
          disposition = relay.finish();
          const receipt = await disposition;
          signal.throwIfAborted();
          assert.deepEqual(receipt, { status: 'TLS_1_3_REVIEW_RECEIVED', finding: 'missing_validation' });
          return Buffer.from(JSON.stringify({ finding: receipt.finding }));
        } finally {
          signal.removeEventListener('abort', stop);
        }
      },
    });
    const { nodes } = mountDashboard({
      dosaiProject: {
        view: async () => review.view(),
        subscribe(receive) { observe = receive; },
        run() { return running = review.run(); },
        stop: async () => review.stop(),
      },
    });
    try {
      await setImmediate();
      nodes.get('run').trigger('click');
      if (scenario === 'stop') {
        await Promise.race([requestObserved.promise, running.then(() => assert.fail('Review ended before Stop.'))]);
        assert.equal(nodes.get('state-carbon').textContent, 'Working');
        nodes.get('stop').trigger('click');
        assert.equal((await running).phase, 'stopped');
        assert.deepEqual(await disposition, { status: 'STOPPED' });
        assert.equal(nodes.get('session-status').textContent, 'Session stopped');
        assert.equal(nodes.get('done-review').checked, false);
        assert.equal(history.some(([, , , notice]) => notice === 'Codex is receiving the review'), false);
      } else if (scenario === 'decline') {
        const saved = await running;
        assert.equal(saved.phase, 'idle');
        assert.equal(saved.notice, 'Approval declined');
      } else {
        assert.equal((await running).phase, 'complete');
        assert.ok(history.some(([status, direction, label]) =>
          status === 'assigned' && direction === 'lead' && label === 'Assigned'));
        assert.ok(history.some(([status, direction, label]) =>
          status === 'reviewing' && direction === 'specialist' && label === 'Working'));
        assert.equal(nodes.get('note-review').textContent, 'The fixture needs an empty-input check.');
        assert.equal(nodes.get('done-review').checked, true);
      }
      assert.equal(reviewCalls, scenario === 'decline' ? 0 : 1);
      const reopened = openProject(path, mode);
      try {
        const saved = reopened.snapshot();
        assert.deepEqual(saved.events.map(event => event.type),
          { success: ['assignment', 'progress', 'result'], stop: ['assignment', 'progress'], decline: [] }[scenario]);
        if (scenario === 'success') {
          assert.equal(saved.phase, 'complete');
          assert.deepEqual(saved.events.at(-1), {
            sequence: 3, task: 'review', type: 'result', from: 'carbon', to: 'codex',
            text: 'The fixture needs an empty-input check.',
          });
        } else if (scenario === 'stop') {
          assert.equal(saved.phase, 'stopped');
          assert.throws(() => reopened.forActor('carbon').update({
            task: 'review', type: 'result', expectedRevision: saved.tasks.review.revision, note: 'missing_validation',
          }), /Task update rejected/);
        }
      } finally {
        reopened.close();
      }
    } finally {
      try {
        await review.shutdown();
        await relay?.close();
      } finally {
        project.close();
        rmSync(directory, { recursive: true, force: true });
      }
    }
  });
}
