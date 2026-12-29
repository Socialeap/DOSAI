import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { openProject } from '../../tools/coordination-prototype/project-store.mjs';
import { readRoleReviewConfig } from '../../tools/coordination-prototype/role-review-config.mjs';
import * as brokerModule from '../../tools/local-coordination-pilot/broker.mjs';
import * as reviewModule from '../../tools/local-coordination-pilot/managed-review.mjs';
import { mountDashboard } from '../fixtures/coordination/dashboard-dom.mjs';

const mode = 'role-review';
const approved = async () => true;
const reviewerNames = { 'reviewer-a': 'Reviewer A', 'reviewer-b': 'Reviewer B' };
const example = new URL('../../tools/coordination-prototype/role-review.example.json', import.meta.url);

function config(reviewer = 'reviewer-a', change = () => {}) {
  const value = JSON.parse(readFileSync(example, 'utf8'));
  value.assignments.reviewer = reviewer;
  change(value);
  return Buffer.from(JSON.stringify(value));
}

function twoReviewerConfig(coverageReviewer = 'reviewer-b') {
  return config('reviewer-a', value => {
    value.version = 2;
    value.assignments.coverageReviewer = coverageReviewer;
  });
}

function fresh(t, roleConfig = config()) {
  const dir = mkdtempSync(join(tmpdir(), 'dosai-role-review-test-'));
  const path = join(dir, 'role-review.sqlite');
  let project;
  function close() {
    project?.close();
    project = undefined;
  }
  t.after(() => {
    close();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'role-review.json'), roleConfig, { mode: 0o600 });
  assert.doesNotThrow(() => { project = openProject(path, { mode, roleConfig: readRoleReviewConfig(dir) }); });
  return { project, close, path, roleConfig };
}

function interruptedPair(t, complete = 'review') {
  const fixture = fresh(t, twoReviewerConfig());
  const { project } = fixture;
  const release = project.claimExecution();
  project.start(project.snapshot().roles);
  const broker = brokerModule.createRoleReviewBroker(project);
  const lead = broker.bind('lead-fixture');
  for (const [task, reviewer, id, section, finding] of [
    ['review', 'reviewer-a', 'live-plan', 'delivery-rules', 'missing_validation'],
    ['test', 'reviewer-b', 'security', 'phase-zero', 'missing_coverage'],
  ]) {
    const endpoint = broker.bind(reviewer);
    const assigned = lead.call('dosai_assign_review', { task, expectedRevision: 0 });
    endpoint.call('dosai_context_get', { id, section });
    const progress = endpoint.call('dosai_report_review', { expectedRevision: assigned.revision, note: 'checking' });
    if (task === complete) {
      endpoint.call('dosai_complete_review', { expectedRevision: progress.revision, note: finding });
    }
  }
  return { ...fixture, checkpoint: project.snapshot(), release };
}

test('Resume requires fresh approval and completes only the unfinished reviewer without duplicating receipts', async t => {
  for (const [finished, unfinished, reviewer] of [
    ['review', 'test', 'reviewer-b'], ['test', 'review', 'reviewer-a'],
  ]) {
    await t.test(reviewer, async t => {
      const { close, path, roleConfig, checkpoint, release } = interruptedPair(t, finished);
      const reopened = openProject(path, { mode, roleConfig });
      t.after(() => reopened.close());
      const plans = [];
      const renderedStates = new Set();
      const reviewerCard = unfinished === 'test' ? 'state-carbon' : 'state-claude';
      let render;
      const review = reviewModule.createRoleBasedFixtureReview(reopened, state => {
        render(state);
        renderedStates.add(nodes.get(reviewerCard).textContent);
      }, {
        confirm(plan, digest) {
          assert.deepEqual(reopened.snapshot(), checkpoint);
          assert.equal(nodes.get(reviewerCard).textContent, 'Waiting to resume');
          assert.equal(nodes.get('run').disabled, true);
          plans.push({ plan, digest });
          return plans.length === 2;
        },
      });
      const { nodes } = mountDashboard({ dosaiProject: {
        view: async () => review.view(),
        subscribe(receive) { render = receive; },
      } });
      await setImmediate();
      assert.equal(nodes.get(reviewerCard).textContent, 'Waiting to resume');
      assert.equal((await review.run()).resumeReviewer, reviewer);
      assert.equal((await review.resume()).notice, 'Resume blocked');
      assert.deepEqual(plans, []);
      assert.deepEqual(reopened.snapshot(), checkpoint);
      release();
      close();

      assert.equal((await review.resume()).notice, 'Resume declined');
      assert.deepEqual(reopened.snapshot(), checkpoint);
      assert.equal(nodes.get(reviewerCard).textContent, 'Waiting to resume');
      assert.equal(renderedStates.has('Working'), false);
      const completed = await review.resume();
      assert.equal(completed.phase, 'complete', completed.notice);
      assert.equal(completed.tasks[unfinished].status, 'complete');
      assert.ok(renderedStates.has('Working'));
      assert.equal(nodes.get(reviewerCard).textContent, 'Done');
      assert.deepEqual(completed.tasks[finished], checkpoint.tasks[finished]);
      assert.deepEqual(completed.contextReceipts, checkpoint.contextReceipts);
      assert.deepEqual(completed.events.slice(0, -1), checkpoint.events);
      assert.equal(completed.events.length, checkpoint.events.length + 1);
      assert.equal(completed.events.at(-1).from, reviewer);
      assert.equal(completed.events.at(-1).task, unfinished);
      assert.equal(completed.events.at(-1).type, 'result');
      for (const { plan, digest } of plans) {
        assert.equal(plan.mode, 'offline-local-mcp-resume');
        assert.equal(plan.task, unfinished);
        assert.equal(plan.reviewer, reviewer);
        assert.equal(plan.checkpointRevision, checkpoint.revision);
        assert.match(plan.checkpointDigest, /^[a-f0-9]{64}$/);
        assert.match(digest, /^[a-f0-9]{64}$/);
      }
      assert.notEqual(plans[0].digest, plans[1].digest);
      assert.equal((await review.resume()).phase, 'complete');
      assert.equal(plans.length, 2);
      const restored = openProject(path, { mode, roleConfig });
      try {
        assert.deepEqual(restored.snapshot(), reopened.snapshot());
      } finally {
        restored.close();
      }
    });
  }
});

test('Resume broker exposes only the unfinished reviewer and rejects replayed progress', t => {
  const { project } = interruptedPair(t);
  const broker = brokerModule.createRoleReviewBroker(project, { resumeTask: 'test' });
  assert.throws(() => broker.bind('lead-fixture'), /resume endpoint rejected/i);
  assert.throws(() => broker.bind('reviewer-a'), /resume endpoint rejected/i);
  const reviewer = broker.bind('reviewer-b');
  assert.deepEqual(reviewer.tools().map(tool => tool.name), [
    'dosai_read_project', 'dosai_complete_review', 'dosai_context_get',
  ]);
  assert.throws(() => reviewer.call('dosai_report_review', { expectedRevision: 4, note: 'checking' }), /tool rejected/i);
});

test('a Stop from another window invalidates a pending Resume approval', async t => {
  const { project, path, roleConfig, release, checkpoint } = interruptedPair(t);
  release();
  const observer = openProject(path, { mode, roleConfig });
  t.after(() => observer.close());
  const review = reviewModule.createRoleBasedFixtureReview(project, () => {}, {
    async confirm() {
      observer.stop();
      return true;
    },
  });
  const stopped = await review.resume();
  assert.equal(stopped.phase, 'stopped');
  assert.deepEqual(stopped.events, checkpoint.events);
  assert.deepEqual(stopped.contextReceipts, checkpoint.contextReceipts);
});

test('earlier two-reviewer projects retain their checkpoint without becoming eligible for Resume', async t => {
  const { path, roleConfig, checkpoint, close } = interruptedPair(t);
  close();
  const legacy = new DatabaseSync(path);
  legacy.exec('DROP TABLE lead_delivery; ALTER TABLE team DROP COLUMN session_id; ALTER TABLE team DROP COLUMN inbox_flight; PRAGMA user_version=2;');
  legacy.close();
  const reopened = openProject(path, { mode, roleConfig });
  t.after(() => reopened.close());
  const review = reviewModule.createRoleBasedFixtureReview(reopened, () => {}, {
    confirm() { assert.fail('An earlier project must not prompt for Resume.'); },
  });
  assert.equal(review.view().resumeReviewer, undefined);
  assert.equal((await review.resume()).phase, 'running');
  const { leadInbox, ...original } = checkpoint;
  assert.equal(leadInbox.pending, 1);
  assert.deepEqual(reopened.snapshot(), original);
});

test('a config-only reviewer swap keeps the same approval, dashboard flow, and persisted result', async t => {
  for (const [reviewer, label] of Object.entries(reviewerNames)) {
    await t.test(reviewer, async t => {
      const { project, close, path, roleConfig } = fresh(t, config(reviewer));
      const approvals = [];
      const states = new Set();
      let observe;
      let run;
      const review = reviewModule.createRoleBasedFixtureReview(project, record => {
        observe(record);
        states.add(nodes.get('state-claude').textContent);
      }, {
        confirm(plan, digest) {
          approvals.push({ plan, digest });
          return approvals.length === 2;
        },
      });
      const { nodes } = mountDashboard({ dosaiProject: {
        async view() { return review.view(); },
        subscribe(receive) { observe = receive; },
        run(...args) {
          assert.deepEqual(args, []);
          run = review.run();
          return run;
        },
        async stop() { return review.stop(); },
      } });
      await setImmediate();
      assert.equal(nodes.get('name-codex').textContent, 'Lead fixture');
      assert.equal(nodes.get('name-claude').textContent, label);
      assert.equal(nodes.get('owner-review').textContent, label);
      nodes.get('run').trigger('click');
      assert.equal((await run).phase, 'idle');
      assert.deepEqual(project.snapshot().events, []);
      assert.deepEqual(project.snapshot().contextReceipts, []);
      nodes.get('run').trigger('click');
      const completed = await run;
      assert.equal(completed.phase, 'complete');
      assert.equal(nodes.get('done-review').checked, true);
      assert.equal(nodes.get('note-review').textContent, 'The fixture needs an empty-input check.');
      for (const state of ['Assigned', 'Working', 'Done']) assert.ok(states.has(state), state);
      assert.equal(approvals[1].plan.reviewer, reviewer);
      assert.equal(approvals[1].plan.externalCostLimitCents, 0);
      assert.match(approvals[1].plan.configurationDigest, /^[a-f0-9]{64}$/);
      assert.equal(approvals[1].plan.context.id, 'live-plan');
      assert.equal(approvals[1].plan.context.section, 'delivery-rules');
      assert.equal(approvals[1].plan.contextReceiptVersion, 1);
      assert.match(approvals[1].plan.context.catalogSha256, /^[a-f0-9]{64}$/);
      assert.match(approvals[1].digest, /^[a-f0-9]{64}$/);
      assert.deepEqual(completed.contextReceipts.map(({ reviewer, id, section }) => [reviewer, id, section]), [
        [reviewer, 'live-plan', 'delivery-rules'],
      ]);
      assert.match(nodes.get('context-receipts').children[0].textContent, new RegExp(label + '.*live-plan#delivery-rules'));

      close();
      const reopened = openProject(path, { mode, roleConfig });
      try {
        assert.deepEqual(reopened.snapshot().events.map(({ type, from, to }) => [type, from, to]), [
          ['assignment', 'lead-fixture', reviewer], ['progress', reviewer, 'lead-fixture'],
          ['result', reviewer, 'lead-fixture'],
        ]);
        assert.equal(reopened.snapshot().phase, 'complete');
        assert.deepEqual(reopened.snapshot().contextReceipts, completed.contextReceipts);
        assert.equal(reopened.snapshot().tasks.review.note, 'The fixture needs an empty-input check.');
        const restored = reviewModule.createRoleBasedFixtureReview(reopened, () => {}, {
          confirm() { assert.fail('A completed review prompted for approval.'); },
        });
        assert.equal((await restored.run()).phase, 'complete');
      } finally {
        reopened.close();
      }
      const replacement = reviewer === 'reviewer-a' ? 'reviewer-b' : 'reviewer-a';
      assert.throws(() => openProject(path, { mode, roleConfig: config(replacement) }), /scope changed/i);
      assert.throws(() => openProject(path, { mode: 'local-mcp-review' }), /unexpected coordination database/i);
    });
  }
});

test('Stop from the dashboard after progress preserves progress and suppresses the result', async t => {
  const { project, close, path, roleConfig } = fresh(t);
  let observe;
  const review = reviewModule.createRoleBasedFixtureReview(project, record => {
    observe(record);
    if (record.active && record.tasks.review.status === 'reviewing') nodes.get('stop').trigger('click');
  }, { confirm: approved });
  const { nodes } = mountDashboard({ dosaiProject: {
    async view() { return review.view(); },
    subscribe(receive) { observe = receive; },
    run() { return review.run(); },
    async stop() { return review.stop(); },
  } });
  await setImmediate();
  assert.equal((await review.run()).phase, 'stopped');
  assert.equal(nodes.get('session-status').textContent, 'Session stopped');
  close();
  const reopened = openProject(path, { mode, roleConfig });
  try {
    const saved = reopened.snapshot();
    assert.equal(saved.phase, 'stopped');
    assert.deepEqual(saved.events.map(event => event.type), ['assignment', 'progress']);
    assert.equal(saved.contextReceipts[0].reviewer, 'reviewer-a');
    assert.equal(saved.contextReceipts[0].section, 'delivery-rules');
    assert.throws(() => brokerModule.createRoleReviewBroker(reopened), /admitted synthetic project/i);
  } finally {
    reopened.close();
  }
});

test('role permissions and revisions hold at the broker after a reviewer swap and Stop', t => {
  const { project } = fresh(t, config('reviewer-b'));
  project.start(project.snapshot().roles);
  const broker = brokerModule.createRoleReviewBroker(project);
  assert.throws(() => broker.bindStartup('lead-fixture'), /local fixture project/i);
  assert.throws(() => broker.bind('reviewer-a'), /endpoint rejected/i);
  const lead = broker.bind('lead-fixture');
  const reviewer = broker.bind('reviewer-b');
  assert.deepEqual(reviewer.tools().map(tool => tool.name), [
    'dosai_read_project', 'dosai_report_review', 'dosai_complete_review', 'dosai_context_get',
  ]);
  assert.throws(() => reviewer.call('dosai_assign_review', { expectedRevision: 0 }), /tool rejected/i);
  assert.throws(() => lead.call('dosai_report_review', { expectedRevision: 0, note: 'checking' }), /tool rejected/i);
  assert.throws(() => lead.call('dosai_assign_review', {
    expectedRevision: 0, actor: 'reviewer-a',
  }), /arguments rejected/i);
  const assignment = lead.call('dosai_assign_review', { expectedRevision: 0 });
  assert.throws(() => reviewer.call('dosai_report_review', { expectedRevision: 0, note: 'checking' }), /update rejected/i);
  const progress = reviewer.call('dosai_report_review', { expectedRevision: assignment.revision, note: 'checking' });
  const stopped = broker.stop();
  assert.throws(() => reviewer.call('dosai_complete_review', {
    expectedRevision: progress.revision, note: 'missing_validation',
  }), /closed|revoked/i);
  assert.deepEqual(project.snapshot(), stopped);
});

test('only the active assigned reviewer can read the pinned section, and Stop revokes it', t => {
  const { project } = fresh(t, config('reviewer-b'));
  project.start(project.snapshot().roles);
  const broker = brokerModule.createRoleReviewBroker(project);
  const lead = broker.bind('lead-fixture');
  const reviewer = broker.bind('reviewer-b');
  const lookup = 'dosai_context_get';
  const allowed = { id: 'live-plan', section: 'delivery-rules' };

  assert.throws(() => broker.bind('reviewer-a'), /endpoint rejected/i);
  assert.ok(!lead.tools().some(tool => tool.name === lookup));
  assert.throws(() => lead.call(lookup, allowed), /tool rejected/i);
  assert.throws(() => reviewer.call(lookup, allowed), /context request rejected/i);
  lead.call('dosai_assign_review', { expectedRevision: 0 });

  const assigned = project.snapshot();
  assert.deepEqual(assigned.contextReceipts, []);
  const context = reviewer.call(lookup, allowed);
  const plan = readFileSync(new URL('../../docs/development/live-development-plan.md', import.meta.url), 'utf8');
  assert.equal(context.id, allowed.id);
  assert.equal(context.section, allowed.section);
  assert.equal(context.trust, 'UNTRUSTED_DATA');
  assert.match(context.sha256, /^[a-f0-9]{64}$/);
  assert.equal(context.text, plan.slice(
    plan.indexOf('## Delivery Rules\n'), plan.indexOf('## Beta continuation references\n'),
  ));
  assert.deepEqual(reviewer.call(lookup, allowed), context);
  const receipt = {
    version: 1, reviewer: 'reviewer-b', ...allowed, sourceSha256: context.sha256,
    catalogSha256: brokerModule.reviewContextScope.catalogSha256, assignmentSequence: 1,
  };
  for (const args of [
    { ...allowed, section: 'p3' },
    { id: 'security', section: 'phase-zero' },
    { ...allowed, id: '../SECURITY.md' },
    { ...allowed, actor: 'reviewer-b' },
    { ...allowed, path: 'SECURITY.md' },
    { id: allowed.id },
    { ...allowed, section: '*' },
  ]) {
    assert.throws(() => reviewer.call(lookup, args), /context request rejected/i);
  }
  assert.deepEqual(project.snapshot(), { ...assigned, contextReceipts: [receipt] });

  const stopped = broker.stop();
  assert.throws(() => reviewer.call(lookup, allowed), /closed|revoked/i);
  assert.deepEqual(project.snapshot(), stopped);
});

test('an older role review remains readable without inventing receipts or changing its schema', t => {
  const { project, close, path, roleConfig } = fresh(t);
  project.start(project.snapshot().roles);
  project.forActor('lead-fixture').update({
    task: 'review', type: 'assignment', expectedRevision: 0, note: 'Review the synthetic input handling fixture.',
  });
  close();
  const legacy = new DatabaseSync(path);
  legacy.exec('DROP TABLE context_read_receipt; PRAGMA user_version=0;');
  legacy.close();

  const reopened = openProject(path, { mode, roleConfig });
  try {
    assert.equal(reopened.snapshot().contextReceipts, null);
    assert.equal(reopened.snapshot().events[0].to, 'reviewer-a');
    const reviewer = brokerModule.createRoleReviewBroker(reopened).bind('reviewer-a');
    assert.throws(() => reviewer.call('dosai_context_get', { id: 'live-plan', section: 'delivery-rules' }),
      /context receipt rejected/i);
    assert.equal(reopened.stop().phase, 'stopped');
    assert.equal(reopened.snapshot().contextReceipts, null);
  } finally {
    reopened.close();
  }
});

test('profile data cannot select execution, assign the same peer twice, or select an unknown reviewer', () => {
  for (const bytes of [
    undefined, config('missing'),
    config('lead-fixture'),
    config('reviewer-a', value => { value.profiles[1].command = '/usr/bin/true'; }),
    twoReviewerConfig('reviewer-a'), twoReviewerConfig('lead-fixture'), twoReviewerConfig('missing'),
  ]) {
    assert.throws(() => openProject(':memory:', { mode, roleConfig: bytes }), /role review configuration/i);
  }
});

test('one approved fixture lead receives both reviewer results with separate persisted receipts', async t => {
  const { project, close, path, roleConfig } = fresh(t, twoReviewerConfig());
  let approval;
  let observe;
  const review = reviewModule.createRoleBasedFixtureReview(project, record => observe(record), {
    confirm(plan) {
      assert.equal(approval, undefined);
      assert.deepEqual(project.snapshot().events, []);
      assert.deepEqual(project.snapshot().contextReceipts, []);
      approval = plan;
      return true;
    },
  });
  const { body, nodes } = mountDashboard({ dosaiProject: {
    async view() { return review.view(); },
    subscribe(receive) { observe = receive; },
  } });
  await setImmediate();
  assert.equal(body.dataset.pairedReview, 'true');
  assert.equal(nodes.get('name-carbon').textContent, 'Reviewer B');
  const saved = await review.run();
  assert.equal(saved.phase, 'complete', saved.notice);
  assert.equal(approval.coverageReview.reviewer, 'reviewer-b');
  assert.equal(approval.coverageReview.context.id, 'security');
  assert.equal(approval.coverageReview.context.section, 'phase-zero');
  assert.equal(approval.contextReceiptVersion, 2);
  assert.equal(approval.updates, 6);
  assert.equal(saved.events.length, 6);
  for (const [task, reviewer] of [['review', 'reviewer-a'], ['test', 'reviewer-b']]) {
    assert.deepEqual(saved.events.filter(event => event.task === task).map(({ type, from, to }) => [type, from, to]), [
      ['assignment', 'lead-fixture', reviewer], ['progress', reviewer, 'lead-fixture'], ['result', reviewer, 'lead-fixture'],
    ]);
    assert.equal(saved.tasks[task].status, 'complete');
    assert.equal(nodes.get('done-' + task).checked, true);
  }
  assert.notEqual(saved.tasks.review.note, saved.tasks.test.note);
  assert.deepEqual(saved.contextReceipts.map(({ task, reviewer, id, section }) => [task, reviewer, id, section]), [
    ['review', 'reviewer-a', 'live-plan', 'delivery-rules'], ['test', 'reviewer-b', 'security', 'phase-zero'],
  ]);
  for (const receipt of saved.contextReceipts) {
    assert.equal(receipt.version, 2);
    assert.match(receipt.sourceSha256, /^[a-f0-9]{64}$/);
    assert.equal(saved.events.find(event => event.task === receipt.task && event.type === 'assignment').sequence,
      receipt.assignmentSequence);
  }
  assert.equal(nodes.get('context-receipts').children.length, 2);
  close();
  const reopened = openProject(path, { mode, roleConfig });
  try {
    assert.deepEqual(reopened.snapshot().contextReceipts, saved.contextReceipts);
    assert.equal(reopened.snapshot().phase, 'complete');
  } finally {
    reopened.close();
  }
  assert.throws(() => openProject(path, { mode, roleConfig: config() }), /unexpected coordination database/i);
});

test('reviewers cannot cross assignments or context scopes, even when their task revisions are known', t => {
  const { project } = fresh(t, twoReviewerConfig());
  project.start(project.snapshot().roles);
  const broker = brokerModule.createRoleReviewBroker(project);
  const lead = broker.bind('lead-fixture');
  const a = broker.bind('reviewer-a');
  const b = broker.bind('reviewer-b');
  const reviewScope = { id: 'live-plan', section: 'delivery-rules' };
  const testScope = { id: 'security', section: 'phase-zero' };
  const review = lead.call('dosai_assign_review', { task: 'review', expectedRevision: 0 });
  const coverage = lead.call('dosai_assign_review', { task: 'test', expectedRevision: 0 });
  assert.throws(() => a.call('dosai_context_get', testScope), /context request rejected/i);
  assert.throws(() => b.call('dosai_context_get', reviewScope), /context request rejected/i);
  assert.throws(() => b.call('dosai_read_project', { task: 'review' }), /arguments rejected/i);
  assert.throws(() => a.call('dosai_report_review', {
    task: 'test', expectedRevision: coverage.revision, note: 'checking',
  }), /arguments rejected/i);
  assert.throws(() => b.call('dosai_report_review', {
    expectedRevision: coverage.revision, note: 'checking',
  }), /update rejected/i);
  assert.deepEqual(project.snapshot().contextReceipts, []);
  a.call('dosai_context_get', reviewScope);
  b.call('dosai_context_get', testScope);
  assert.throws(() => b.call('dosai_report_review', {
    expectedRevision: review.revision, note: 'checking',
  }), /update rejected/i);
  const stopped = broker.stop();
  assert.equal(stopped.contextReceipts.length, 2);
  assert.throws(() => a.call('dosai_context_get', reviewScope), /closed|revoked/i);
  assert.throws(() => b.call('dosai_context_get', testScope), /closed|revoked/i);
  assert.deepEqual(project.snapshot(), stopped);
});

function reopenPair(t, { path, roleConfig }) {
  const project = openProject(path, { mode, roleConfig });
  t.after(() => project.close());
  return project;
}

test('one lead inbox combines two results after approved Resume and remembers each acknowledgment across launches', async t => {
  const fixture = interruptedPair(t);
  const first = fixture.checkpoint.leadInbox.items[0];
  assert.equal(first.task, 'review');
  assert.equal(first.acknowledged, false);
  fixture.close();
  const plans = [];
  let allow = false;
  function confirm(plan) {
    plans.push(plan);
    return allow;
  }
  const project = reopenPair(t, fixture);
  let observe;
  const review = reviewModule.createRoleBasedFixtureReview(project, state => observe(state), { confirm });
  const { nodes } = mountDashboard({ dosaiProject: {
    async view() { return review.view(); },
    subscribe(receive) { observe = receive; },
    acknowledge(id) { return review.acknowledge(id); },
  } });
  await setImmediate();
  assert.deepEqual(project.snapshot(), fixture.checkpoint);
  assert.equal(nodes.get('ack-review').hidden, true);
  assert.equal(plans.length, 0);
  await review.acknowledge(first.deliveryId);
  assert.equal(plans.length, 0);
  assert.equal((await review.resume()).notice, 'Resume declined');
  assert.deepEqual(project.snapshot(), fixture.checkpoint);
  allow = true;
  const saved = await review.resume();
  assert.equal(saved.phase, 'complete', saved.notice);
  assert.equal(saved.leadInbox.pending, 2);
  assert.deepEqual(saved.leadInbox.items[0], first);
  const second = saved.leadInbox.items[1];
  assert.equal(second.task, 'test');
  assert.equal(nodes.get('project-title').textContent, 'Lead inbox · Lead fixture');
  assert.equal(nodes.get('project-revision').textContent, '2 pending');
  assert.equal(nodes.get('stop').disabled, false);
  assert.deepEqual(plans.map(plan => plan.mode), ['offline-local-mcp-resume', 'offline-local-mcp-resume']);

  allow = false;
  assert.equal((await review.acknowledge(first.deliveryId)).notice, 'Acknowledgment declined');
  assert.deepEqual(project.snapshot().leadInbox, saved.leadInbox);
  allow = true;
  await review.acknowledge(first.deliveryId);
  assert.equal(nodes.get('ack-both').hidden, true);
  assert.equal(nodes.get('ack-review').hidden, true);
  assert.equal(nodes.get('ack-test').hidden, false);
  assert.equal(nodes.get('ack-test').disabled, false);
  assert.equal(nodes.get('project-revision').textContent, '1 pending');
  const plan = plans.at(-1);
  assert.equal(plan.mode, 'offline-lead-acknowledgment');
  assert.equal(plan.lead, 'lead-fixture');
  assert.equal(plan.externalCostLimitCents, 0);
  assert.equal(plan.deliveryId, first.deliveryId);
  assert.equal(plan.resultDigest, first.resultDigest);
  assert.notEqual(plans.at(-2).attemptId, plan.attemptId);
  await review.shutdown();

  const next = reopenPair(t, fixture);
  const restored = reviewModule.createRoleBasedFixtureReview(next, () => {}, { confirm });
  await restored.run();
  await restored.resume();
  await restored.acknowledge(first.deliveryId);
  await restored.acknowledge('wrong-project');
  assert.equal(plans.length, 4);
  assert.deepEqual(restored.view().leadInbox.items.filter(item => !item.acknowledged), [second]);
  const release = next.claimExecution();
  const reader = brokerModule.createRoleReviewBroker(next, { acknowledgeId: second.deliveryId }).bind('lead-fixture');
  const pending = reader.call('dosai_read_inbox', {});
  assert.deepEqual(pending.items, [second]);
  reader.call('dosai_confirm_inbox', { generation: pending.generation });
  reader.close();
  release();
  assert.equal(next.snapshot().leadInbox.pending, 1);
  assert.equal((await restored.acknowledge(second.deliveryId)).leadInbox.pending, 0);
  assert.equal(plans.length, 5);
  const final = reopenPair(t, fixture).snapshot();
  assert.deepEqual(final.events, saved.events);
  assert.deepEqual(final.contextReceipts, saved.contextReceipts);
  assert.deepEqual(final.tasks, saved.tasks);
  assert.deepEqual(final.leadInbox.items, [first, second].map(item => ({ ...item, acknowledged: true })));
});

test('the inbox card acknowledges exactly both saved findings with one scoped confirmation', async t => {
  const fixture = interruptedPair(t);
  fixture.close();
  const project = reopenPair(t, fixture);
  const plans = [];
  let allowReceipt = false;
  let render;
  let clicked;
  const review = reviewModule.createRoleBasedFixtureReview(project, state => render(state), {
    confirm(plan) {
      plans.push(plan);
      return plan.mode === 'offline-local-mcp-resume' || allowReceipt;
    },
  });
  const { nodes } = mountDashboard({ dosaiProject: {
    view: async () => review.view(),
    subscribe(receive) { render = receive; },
    acknowledge(selection) { return clicked = review.acknowledge(selection); },
  } });
  await setImmediate();
  const button = nodes.get('ack-both');
  assert.equal(button.hidden, true);
  const ready = await review.resume();
  assert.equal(ready.phase, 'complete', ready.notice);
  assert.equal(ready.leadInbox.pending, 2);
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(nodes.get('ack-review').hidden, true);
  assert.equal(nodes.get('ack-test').hidden, true);
  const findings = ready.leadInbox.items.map(({ reviewer, deliveryId, resultDigest }) => ({ reviewer, deliveryId, resultDigest }));
  const deliveryIds = findings.map(item => item.deliveryId);
  for (const selection of [[deliveryIds[0]], [deliveryIds[0], deliveryIds[0]], [deliveryIds[0], 'wrong-project']]) {
    assert.equal((await review.acknowledge(selection)).leadInbox.pending, 2);
  }
  assert.equal(plans.length, 1);

  button.trigger('click');
  assert.equal((await clicked).notice, 'Acknowledgment declined');
  assert.deepEqual(project.snapshot().leadInbox, ready.leadInbox);
  allowReceipt = true;
  button.trigger('click');
  assert.equal(button.disabled, true);
  await review.acknowledge(deliveryIds);
  const complete = await clicked;
  assert.equal(complete.leadInbox.pending, 0);
  assert.equal(button.hidden, true);
  assert.equal(nodes.get('project-revision').textContent, '0 pending');
  assert.deepEqual(plans.map(plan => plan.mode), [
    'offline-local-mcp-resume', 'offline-lead-batch-acknowledgment', 'offline-lead-batch-acknowledgment',
  ]);
  const plan = plans.at(-1);
  assert.deepEqual(plan.findings, findings);
  assert.equal(plan.lead, ready.roles.lead);
  assert.equal(plan.externalCostLimitCents, 0);
  assert.notEqual(plan.attemptId, plans.at(-2).attemptId);
  assert.deepEqual(complete.events, ready.events);
  assert.deepEqual(complete.contextReceipts, ready.contextReceipts);

  const reopened = reopenPair(t, fixture);
  const restored = reviewModule.createRoleBasedFixtureReview(reopened, () => {}, { confirm: assert.fail });
  assert.deepEqual(reopened.snapshot().leadInbox, complete.leadInbox);
  assert.equal((await restored.acknowledge(deliveryIds)).leadInbox.pending, 0);
  assert.deepEqual((await restored.resume()).events, ready.events);
});

test('a lead gets a single combined read only after both results and no implicit acknowledgment', t => {
  const { project } = fresh(t, twoReviewerConfig());
  project.claimExecution();
  project.start(project.snapshot().roles);
  const broker = brokerModule.createRoleReviewBroker(project);
  const lead = broker.bind('lead-fixture');
  const read = 'dosai_read_inbox';
  for (const [task, actor, id, section, note] of [
    ['test', 'reviewer-b', 'security', 'phase-zero', 'missing_coverage'],
    ['review', 'reviewer-a', 'live-plan', 'delivery-rules', 'missing_validation'],
  ]) {
    const reviewer = broker.bind(actor);
    assert.throws(() => reviewer.call(read, {}), /tool rejected/i);
    const assigned = lead.call('dosai_assign_review', { task, expectedRevision: 0 });
    reviewer.call('dosai_context_get', { id, section });
    const progress = reviewer.call('dosai_report_review', { expectedRevision: assigned.revision, note: 'checking' });
    assert.deepEqual(lead.call(read, {}), { status: 'waiting' });
    reviewer.call('dosai_complete_review', { expectedRevision: progress.revision, note });
    assert.throws(() => lead.call('dosai_read_project', { task }), /closed/i);
  }
  const packet = lead.call(read, {});
  assert.deepEqual(packet.items.map(item => item.task), ['test', 'review']);
  assert.throws(() => lead.call(read, {}), /rejected/i);
  assert.throws(() => lead.call('dosai_acknowledge_result', {}), /tool rejected/i);
  assert.equal(project.snapshot().leadInbox.pending, 2);
});

test('lead acknowledgment is scoped to an exact read, session, claim, generation and approved finding', async t => {
  const fixture = fresh(t, twoReviewerConfig());
  const { project } = fixture;
  const review = reviewModule.createRoleBasedFixtureReview(project, () => {}, { confirm: approved });
  const saved = await review.run();
  assert.equal(saved.phase, 'complete', saved.notice);
  const [first, second] = saved.leadInbox.items;
  const options = { acknowledgeId: first.deliveryId };
  const bind = () => brokerModule.createRoleReviewBroker(project, options);
  assert.throws(bind, /claim/i);
  const release = project.claimExecution();
  const broker = bind();
  assert.throws(() => broker.bind(first.reviewer), /lead endpoint/i);
  const lead = broker.bind(saved.roles.lead);
  assert.deepEqual(lead.tools().map(tool => tool.name), ['dosai_read_inbox', 'dosai_confirm_inbox', 'dosai_acknowledge_result']);
  const ack = 'dosai_acknowledge_result';
  const read = 'dosai_read_inbox';
  const args = { deliveryId: first.deliveryId, resultDigest: first.resultDigest };
  assert.throws(() => lead.call(ack, args));
  assert.throws(() => lead.call(read, { task: 'review' }));
  const packet = lead.call(read, {});
  assert.deepEqual(packet.items, saved.leadInbox.items);
  assert.throws(() => lead.call(read, {}));
  const message = { ...args, generation: packet.generation };
  assert.throws(() => lead.call(ack, message), /rejected/i);
  lead.call('dosai_confirm_inbox', { generation: packet.generation });
  for (const change of [
    { resultDigest: second.resultDigest }, { generation: '0'.repeat(32) }, { actor: saved.roles.lead },
    { deliveryId: second.deliveryId, resultDigest: second.resultDigest },
  ]) assert.throws(() => lead.call(ack, { ...message, ...change }));
  assert.deepEqual(project.snapshot().leadInbox, saved.leadInbox);
  lead.close();
  const replacement = broker.bind(saved.roles.lead);
  const next = replacement.call(read, {});
  replacement.call('dosai_confirm_inbox', { generation: next.generation });
  assert.notEqual(next.generation, packet.generation);
  assert.throws(() => lead.call(ack, message));
  assert.throws(() => replacement.call(ack, message));
  release();
  const releaseNext = project.claimExecution();
  assert.throws(() => replacement.call(ack, { ...args, generation: next.generation }), /expired/i);
  const latest = bind().bind(saved.roles.lead);
  const { generation } = latest.call(read, {});
  latest.call('dosai_confirm_inbox', { generation });
  const receipt = latest.call(ack, { ...args, generation });
  assert.deepEqual(latest.call(ack, { ...args, generation }), receipt);
  assert.equal(project.snapshot().leadInbox.pending, 1);
  releaseNext();
  const other = fresh(t, twoReviewerConfig());
  const otherReview = reviewModule.createRoleBasedFixtureReview(other.project, () => {}, { confirm: approved });
  await otherReview.run();
  assert.throws(() => brokerModule.createRoleReviewBroker(other.project, options), /admitted/i);
  assert.equal((await otherReview.acknowledge(first.deliveryId)).leadInbox.pending, 2);
});

test('a scoped pair requires its read receipt, rolls back both rows on failure, and cannot acknowledge after Stop', async t => {
  const fixture = fresh(t, twoReviewerConfig());
  const { project } = fixture;
  const review = reviewModule.createRoleBasedFixtureReview(project, () => {}, { confirm: approved });
  const saved = await review.run();
  assert.equal(saved.phase, 'complete', saved.notice);
  const findings = saved.leadInbox.items.map(({ deliveryId, resultDigest }) => ({ deliveryId, resultDigest }));
  const deliveryIds = findings.map(item => item.deliveryId);
  const release = project.claimExecution();
  t.after(release);
  const broker = brokerModule.createRoleReviewBroker(project, { acknowledgeBatch: findings });
  assert.throws(() => broker.bind(saved.roles.review), /lead endpoint/i);
  const lead = broker.bind(saved.roles.lead);
  const { generation, acknowledgeIds } = lead.call('dosai_read_inbox', {});
  assert.deepEqual(acknowledgeIds, deliveryIds);
  const acknowledge = 'dosai_acknowledge_findings';
  const args = { findings, generation };
  assert.throws(() => lead.call(acknowledge, args), /rejected/i);
  lead.call('dosai_confirm_inbox', { generation });
  for (const change of [
    { generation: '0'.repeat(32) }, { findings: [findings[0]] }, { findings: [findings[0], findings[0]] },
    { findings: [findings[0], { ...findings[1], resultDigest: findings[0].resultDigest }] },
  ]) assert.throws(() => lead.call(acknowledge, { ...args, ...change }), /rejected/i);
  assert.deepEqual(project.snapshot().leadInbox, saved.leadInbox);

  const db = new DatabaseSync(fixture.path);
  t.after(() => db.close());
  db.exec(`CREATE TRIGGER refuse_second BEFORE UPDATE OF acknowledged_generation ON lead_delivery
    WHEN (SELECT COUNT(*) FROM lead_delivery WHERE acknowledged_generation IS NOT NULL) = 1
    BEGIN SELECT RAISE(ABORT, 'forced second acknowledgment failure'); END`);
  assert.throws(() => lead.call(acknowledge, args), /forced second acknowledgment failure/);
  assert.deepEqual(project.snapshot().leadInbox, saved.leadInbox);
  db.exec('DROP TRIGGER refuse_second');
  assert.equal(reopenPair(t, fixture).stop().phase, 'stopped');
  assert.throws(() => lead.call(acknowledge, args), /rejected/i);
  assert.deepEqual(reopenPair(t, fixture).snapshot().leadInbox, saved.leadInbox);
});

test('Stop revokes an already read lead packet, leaves both findings intact and persists after reopen', async t => {
  const fixture = fresh(t, twoReviewerConfig());
  const { project } = fixture;
  const review = reviewModule.createRoleBasedFixtureReview(project, () => {}, { confirm: approved });
  const saved = await review.run();
  const { deliveryId, resultDigest } = saved.leadInbox.items[0];
  const release = project.claimExecution();
  const lead = brokerModule.createRoleReviewBroker(project, { acknowledgeId: deliveryId }).bind(saved.roles.lead);
  const { generation } = lead.call('dosai_read_inbox', {});
  lead.call('dosai_confirm_inbox', { generation });
  reopenPair(t, fixture).stop();
  assert.throws(() => lead.call('dosai_acknowledge_result', { deliveryId, resultDigest, generation }), /rejected/i);
  release();
  fixture.close();
  const next = reopenPair(t, fixture);
  const restored = reviewModule.createRoleBasedFixtureReview(next, () => {}, { confirm: assert.fail });
  assert.equal((await restored.acknowledge(deliveryId)).phase, 'stopped');
  assert.equal((await restored.run()).phase, 'stopped');
  assert.deepEqual(next.snapshot().events, saved.events);
  assert.deepEqual(next.snapshot().contextReceipts, saved.contextReceipts);
  assert.deepEqual(next.snapshot().leadInbox, saved.leadInbox);
});

test('Quit cancels outstanding approval without sealing the checkpoint or accepting a late decision', async t => {
  const fixture = interruptedPair(t);
  fixture.close();
  const project = reopenPair(t, fixture);
  let pending;
  const review = reviewModule.createRoleBasedFixtureReview(project, () => {}, {
    confirm(_plan, _digest, signal) {
      return new Promise(resolve => {
        signal.addEventListener('abort', () => resolve(true), { once: true });
        pending = true;
      });
    },
  });
  const resume = review.resume();
  await setImmediate();
  assert.equal(pending, true);
  await review.shutdown();
  await resume;
  assert.deepEqual(project.snapshot(), fixture.checkpoint);
  const approvedReview = reviewModule.createRoleBasedFixtureReview(project, () => {}, { confirm: approved });
  const saved = await approvedReview.resume();
  assert.equal(saved.leadInbox.pending, 2);
  pending = false;
  const ack = review.acknowledge(saved.leadInbox.items[0].deliveryId);
  await setImmediate();
  assert.equal(pending, true);
  await review.shutdown();
  await ack;
  const restored = reopenPair(t, fixture).snapshot();
  assert.equal(restored.phase, 'complete');
  assert.deepEqual(restored.leadInbox, saved.leadInbox);
  assert.deepEqual(restored.events, saved.events);
});

test('v3 projects keep their existing Resume support without creating or retrofitting an inbox', async t => {
  const fixture = interruptedPair(t);
  fixture.close();
  const legacy = new DatabaseSync(fixture.path);
  legacy.exec('DROP TABLE lead_delivery; ALTER TABLE team DROP COLUMN session_id; ALTER TABLE team DROP COLUMN inbox_flight; PRAGMA user_version=3;');
  legacy.close();
  const project = reopenPair(t, fixture);
  const review = reviewModule.createRoleBasedFixtureReview(project, () => {}, { confirm: approved });
  assert.equal(review.acknowledge, undefined);
  assert.equal(review.view().resumeReviewer, 'reviewer-b');
  assert.equal((await review.resume()).phase, 'complete');
  assert.equal(project.snapshot().leadInbox, undefined);
  const db = new DatabaseSync(fixture.path, { readOnly: true });
  t.after(() => db.close());
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'lead_delivery'").get(), undefined);
});

test('result and pending item commit atomically and changed saved findings fail closed', t => {
  const fixture = interruptedPair(t);
  const db = new DatabaseSync(fixture.path);
  t.after(() => db.close());
  db.exec("CREATE TRIGGER refuse BEFORE INSERT ON lead_delivery BEGIN SELECT RAISE(ABORT, 'forced delivery failure'); END");
  assert.throws(() => fixture.project.forActor('reviewer-b').update({
    task: 'test', type: 'result', expectedRevision: fixture.checkpoint.tasks.test.revision,
    note: 'The test suite lacks an empty-input case.',
  }), /forced delivery failure/);
  assert.deepEqual(fixture.project.snapshot(), fixture.checkpoint);
  db.exec("UPDATE event SET note = 'Changed finding' WHERE type = 'result'");
  assert.throws(() => fixture.project.snapshot(), /invalid saved lead delivery/i);
  assert.throws(() => openProject(fixture.path, { mode, roleConfig: fixture.roleConfig }), /invalid saved lead delivery/i);
});

test('the desktop configuration reader rejects shared, linked, and oversized files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dosai-role-config-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, 'role-review.json');
  writeFileSync(target, config(), { mode: 0o600 });
  chmodSync(target, 0o644);
  assert.throws(() => readRoleReviewConfig(dir), /invalid role review configuration/i);
  rmSync(target);
  symlinkSync(example, target);
  assert.throws(() => readRoleReviewConfig(dir), { code: 'ELOOP' });
  rmSync(target);
  writeFileSync(target, Buffer.alloc(4_097), { mode: 0o600 });
  assert.throws(() => readRoleReviewConfig(dir), /invalid role review configuration/i);
});
