import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

let sequence = 0;
let pending;
process.on('message', reply => {
  assert.equal(reply.id, sequence);
  const resolve = pending;
  pending = undefined;
  resolve(reply);
});

function request(method, params) {
  const frame = JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method, params });
  return new Promise(resolve => {
    pending = resolve;
    process.send(frame);
  });
}

async function invoke(name, args = {}) {
  const { result } = await request('tools/call', { name, arguments: args });
  assert.equal(result.isError, undefined);
  return JSON.parse(result.content[0].text);
}

async function waitFor(status, args = {}) {
  for (let attempt = 0; attempt < 32; attempt++) {
    const record = await invoke('dosai_read_project', args);
    if (record.status === status) return record;
    await delay(25);
  }
  throw new Error('Did not observe the expected shared task state.');
}

async function receiveFindings() {
  for (let attempt = 0; attempt < 32; attempt++) {
    const packet = await invoke('dosai_read_inbox');
    if (packet.status === 'ready') {
      for (const item of packet.items) {
        assert.equal(item.note, item.task === 'test' ? 'The test suite lacks an empty-input case.' :
          'The fixture needs an empty-input check.');
      }
      assert.deepEqual(await invoke('dosai_confirm_inbox', { generation: packet.generation }), { received: true });
      return packet;
    }
    assert.equal(packet.status, 'waiting');
    await delay(25);
  }
  throw new Error('The combined review did not arrive.');
}

try {
  const initialized = await request('initialize', {
    protocolVersion: '2025-06-18', clientInfo: { name: 'offline-fixture', version: '1' }, capabilities: {},
  });
  assert.equal(initialized.result.protocolVersion, '2025-06-18');
  process.send('{"jsonrpc":"2.0","method":"notifications/initialized"}');
  const role = process.argv[2];
  if (role === 'inbox-lead') {
    const { items, generation, acknowledgeId, acknowledgeIds } = await receiveFindings();
    if (acknowledgeIds) {
      assert.equal(items.length, 2);
      assert.deepEqual(items.map(item => item.deliveryId), acknowledgeIds);
      const findings = items.map(({ deliveryId, resultDigest }) => ({ deliveryId, resultDigest }));
      assert.deepEqual(await invoke('dosai_acknowledge_findings', { findings, generation }),
        { deliveryIds: acknowledgeIds, acknowledged: true });
    } else {
      const { deliveryId, resultDigest } = items.find(item => item.deliveryId === acknowledgeId);
      assert.deepEqual(await invoke('dosai_acknowledge_result', { deliveryId, resultDigest, generation }),
        { deliveryId, acknowledged: true });
    }
  } else if (role === 'lead' || role === 'paired-lead') {
    const assignments = role === 'paired-lead' ? [{ task: 'review' }, { task: 'test' }] : [{}];
    const combined = role === 'paired-lead' &&
      (await request('tools/list')).result.tools.some(tool => tool.name === 'dosai_read_inbox');
    for (const args of assignments) {
      const before = await invoke('dosai_read_project', args);
      await invoke('dosai_assign_review', { ...args, expectedRevision: before.revision });
    }
    if (combined) {
      const packet = await receiveFindings();
      assert.deepEqual(packet.items.map(item => item.task).sort(), ['review', 'test']);
      assert.equal(packet.acknowledgeId, undefined);
    } else {
      for (const args of assignments) {
        const expected = args.task === 'test' ? 'The test suite lacks an empty-input case.' :
          'The fixture needs an empty-input check.';
        assert.equal((await waitFor('complete', args)).note, expected);
      }
    }
  } else {
    assert.ok(['specialist', 'scoped-specialist', 'coverage-specialist', 'resume-coverage', 'resume-review'].includes(role));
    const resuming = role === 'resume-coverage' || role === 'resume-review';
    const coverage = role === 'coverage-specialist' || role === 'resume-coverage';
    const saved = await waitFor(resuming ? 'reviewing' : 'assigned');
    if (role !== 'specialist') {
      const { result } = await request('tools/list');
      const lookup = result.tools.find(tool => tool.name === 'dosai_context_get');
      assert.ok(lookup, 'The assigned reviewer needs a scoped lookup.');
      const { id, section } = lookup.inputSchema.properties;
      const context = await invoke(lookup.name, { id: id.const, section: section.const });
      assert.equal(context.id, id.const);
      assert.equal(context.section, section.const);
      assert.equal(context.trust, 'UNTRUSTED_DATA');
      assert.match(context.text, coverage ? /^## Phase 0 Boundary / : /^## Delivery Rules\n/);
    }
    const progress = resuming ? saved :
      await invoke('dosai_report_review', { expectedRevision: saved.revision, note: 'checking' });
    await invoke('dosai_complete_review', {
      expectedRevision: progress.revision, note: coverage ? 'missing_coverage' : 'missing_validation',
    });
  }
} finally {
  process.disconnect();
}
