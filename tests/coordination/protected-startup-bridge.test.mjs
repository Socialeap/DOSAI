import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { openProject } from '../../tools/coordination-prototype/project-store.mjs';
import { createPilotBroker, pilotRoles } from '../../tools/local-coordination-pilot/broker.mjs';
import { verifyStartupBinding } from '../../tools/local-coordination-pilot/protected-startup-bridge.mjs';

function peerFixture() {
  const child = new EventEmitter();
  const channel = new EventEmitter();
  child.stdio = [null, null, null, channel];
  child.exitCode = child.signalCode = null;
  child.kill = signal => {
    child.signalCode = signal;
    child.emit('close', null, signal);
  };
  channel.destroy = () => {};
  channel.write = (bytes, callback) => {
    channel.bootstrap = Buffer.from(bytes);
    callback();
  };
  channel.end = bytes => { channel.ack = Buffer.from(bytes); };
  return { child, channel };
}

function fixtureTag(bootstrap, actor, phase) {
  const scope = Buffer.concat([Buffer.from(`DOSAI/offline-startup-binding/v1\0${actor}\0`), bootstrap.subarray(32)]);
  const key = createHmac('sha256', bootstrap.subarray(0, 32)).update(scope).update(`\0key:${phase}`).digest();
  return createHmac('sha256', key).update(scope).update(`\0proof:${phase}`).digest();
}

test('the supervisor selects the role and revokes the zero-tool lease before acknowledging the native probe', async () => {
  const project = openProject(':memory:', { mode: 'local-mcp-review' });
  try {
    const roles = pilotRoles();
    project.start(roles);
    const broker = createPilotBroker(project);
    const endpoints = [];
    const bound = [];
    for (const actor of [roles.lead, roles.review]) {
      const { child, channel } = peerFixture();
      const pending = verifyStartupBinding({
        bindStartup(name) {
          bound.push(name);
          const endpoint = broker.bindStartup(name);
          endpoints.push(endpoint);
          assert.deepEqual(endpoint.tools(), []);
          assert.throws(() => endpoint.call('dosai_read_project', {}), /Tool rejected/);
          assert.throws(() => endpoint.call('dosai_assign_review', { expectedRevision: 0 }), /Tool rejected/);
          assert.throws(() => broker.bind(name), /endpoint rejected/);
          return endpoint;
        },
      }, actor, child, new AbortController().signal);
      const proof = fixtureTag(channel.bootstrap, actor, 'ready');
      channel.emit('data', proof.subarray(0, 7));
      assert.equal(channel.ack, undefined);
      channel.emit('data', proof.subarray(7));
      assert.deepEqual(channel.ack, fixtureTag(channel.bootstrap, actor, 'ack'));
      assert.throws(() => endpoints.at(-1).tools(), /revoked/);
      channel.emit('end');
      child.emit('close', 0, null);
      await pending;
    }
    assert.deepEqual(bound, ['codex', 'claude']);
    assert.deepEqual(broker.stop().events, []);
    assert.throws(() => broker.bindStartup('codex'), /closed/);
  } finally {
    project.close();
  }
});

test('wrong role, stale session, reverse-direction tag, and incomplete proofs confer no broker binding', async () => {
  const used = [];
  for (const scenario of ['wrong-role', 'replay', 'wrong-direction', 'partial']) {
    const { child, channel } = peerFixture();
    const arbiter = { bindStartup(actor) { used.push(actor); } };
    const pending = verifyStartupBinding(arbiter, 'codex', child, new AbortController().signal);
    const fresh = fixtureTag(channel.bootstrap, 'codex', 'ready');
    const proof = {
      'wrong-role': fixtureTag(channel.bootstrap, 'claude', 'ready'),
      replay: fixtureTag(Buffer.alloc(64, 7), 'codex', 'ready'),
      'wrong-direction': fixtureTag(channel.bootstrap, 'codex', 'ack'),
      partial: fresh.subarray(0, 16),
    }[scenario];
    channel.emit('data', proof);
    if (scenario === 'partial') {
      channel.emit('end');
      child.emit('close', 0, null);
    }
    await assert.rejects(pending, /startup binding held/);
    assert.equal(channel.ack, undefined);
  }
  assert.deepEqual(used, []);
});

test('valid readiness cannot mask extra proof bytes, missing EOF, a failed peer exit, or Stop', async () => {
  for (const scenario of ['extra', 'missing-eof', 'nonzero', 'stop']) {
    const { child, channel } = peerFixture();
    const stop = new AbortController();
    let leases = 0;
    const broker = {
      bindStartup() { leases++; return { tools: () => [], close() { leases--; } }; },
    };
    const pending = verifyStartupBinding(broker, 'claude', child, stop.signal);
    const proof = fixtureTag(channel.bootstrap, 'claude', 'ready');
    channel.emit('data', proof);
    assert.equal(leases, 0);
    if (scenario === 'extra') channel.emit('data', Buffer.of(1));
    else if (scenario === 'stop') stop.abort();
    else {
      if (scenario !== 'missing-eof') channel.emit('end');
      child.emit('close', scenario === 'nonzero' ? 2 : 0, null);
    }
    await assert.rejects(pending, /startup binding held/);
  }
});
