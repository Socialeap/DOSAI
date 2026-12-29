import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { bindOriginal, bindPatched } from './visit-form.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const tests = Object.freeze(['empty submission explains the error and restores focus',
  'valid submission shows success without changing focus']);
const sources = Object.freeze({
  originalSha256: 'a7c189526a4462327563f4e01c6db72be46ed78b250249711d336af9d4f45f92',
  patchSha256: 'e9c480b379c92545af6ac848018742d3ee29569f08ed26066357a1dafcf63ac2',
  patchedSha256: '79c83d338c5619b66bb9f53afbb69b7a1200080ba52984ca01a76cc8debc5da2',
  testSha256: 'a1de3611e666b5a627f22e66ac49e6c371520479695cf3c011bfb246c1181bcc',
});
const sections = Object.freeze({
  baseline: 'Run the two Visit preferences checks against the original fixture.',
  verification: 'Run the same checks against the fixed, checksum-pinned Visit preferences fixture.',
});
const catalogSha256 = sha(JSON.stringify(sections));
const context = section => Object.freeze({ id: 't3-visit', section, catalogSha256 });
const fixtures = Object.freeze({
  review: Object.freeze({
    assignment: 'Reproduce the Visit preferences focus regression.',
    fixture: Object.freeze({ sources, tests, input: 'original' }), context: context('baseline'),
    notes: Object.freeze({
      progress: Object.freeze({ checking: 'Checking the original Visit preferences fixture.' }),
      result: Object.freeze({ focus_failed: 'Original fixture: empty-submit focus failed as expected. Valid submit passed.' }),
    }),
  }),
  test: Object.freeze({
    assignment: 'Verify the saved T3 focus patch.',
    fixture: Object.freeze({ sources, tests, input: 'patched' }), context: context('verification'),
    notes: Object.freeze({
      progress: Object.freeze({ checking: 'Preparing the saved T3 patch verification.' }),
      result: Object.freeze({ focus_verified: 'Saved T3 patch: empty-submit focus and valid-submit behavior both passed (2/2).' }),
    }),
  }),
});
export const visitScope = Object.freeze({
  study: 't3-visit-preferences-focus', fixtures,
  readContext(scope) {
    if (scope.id !== 't3-visit' || scope.catalogSha256 !== catalogSha256 || !Object.hasOwn(sections, scope.section)) {
      throw new Error('Unexpected Visit preferences context.');
    }
    const text = sections[scope.section];
    return { id: scope.id, section: scope.section, sha256: sha(text), text };
  },
});

// These are the two cases from the saved T3 test. Both exercise the real
// submit handler with a fresh document and verify preventDefault as well.
export function runVisitCases(bind) {
  function submit(value) {
    let listener;
    let focusCount = 0;
    let prevented = false;
    const feedback = { textContent: '' };
    const fields = {
      '#visit-form': { addEventListener(type, callback) { assert.equal(type, 'submit'); listener = callback; } },
      '#visit-window': { value, focus() { focusCount++; } },
      '#visit-feedback': feedback,
    };
    bind({ querySelector: selector => fields[selector] });
    listener({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    return { message: feedback.textContent, focusCount };
  }
  const empty = submit('');
  assert.equal(empty.message, 'Choose a visit window before saving.');
  assert.deepEqual(submit('morning'), { message: 'Preference saved.', focusCount: 0 });
  return { emptyFocus: empty.focusCount, validPassed: true };
}

function receive(lead) {
  const packet = lead.call('dosai_read_inbox', {});
  assert.equal(packet.status, 'ready');
  lead.call('dosai_confirm_inbox', { generation: packet.generation });
  return packet;
}

function review(reviewer, task, resumed, publish) {
  const saved = reviewer.call('dosai_read_project', {});
  assert.equal(saved.status, resumed ? 'reviewing' : 'assigned');
  const { id, section } = fixtures[task].context;
  reviewer.call('dosai_context_get', { id, section });
  if (resumed) return saved;
  const working = reviewer.call('dosai_report_review', { expectedRevision: saved.revision, note: 'checking' });
  publish();
  return working;
}

async function complete(reviewer, task, working, { signal, publish }, duration) {
  const baseline = task === 'review';
  await delay(duration, undefined, { signal });
  signal.throwIfAborted();
  assert.deepEqual(runVisitCases(baseline ? bindOriginal : bindPatched), { emptyFocus: baseline ? 0 : 1, validPassed: true });
  reviewer.call('dosai_complete_review', {
    expectedRevision: working.revision, note: baseline ? 'focus_failed' : 'focus_verified',
  });
  publish();
}

export function createVisitFixture({ verifyDelayMs = 4_000, resumeDelayMs = 1_500 } = {}) {
  return {
    async coordinate(broker, roles, options) {
      const lead = broker.bind(roles.lead);
      const baseline = broker.bind(roles.review);
      const verifier = broker.bind(roles.test);
      try {
        for (const task of ['review', 'test']) {
          const saved = lead.call('dosai_read_project', { task });
          lead.call('dosai_assign_review', { task, expectedRevision: saved.revision });
        }
        const baselineWorking = review(baseline, 'review', false, options.publish);
        const verifierWorking = review(verifier, 'test', false, options.publish);
        await complete(baseline, 'review', baselineWorking, options, 0);
        await complete(verifier, 'test', verifierWorking, options, verifyDelayMs);
        receive(lead);
      } finally {
        lead.close();
        baseline.close();
        verifier.close();
      }
    },
    async resumeFixture(broker, actor, task, options) {
      const reviewer = broker.bind(actor);
      try {
        const working = review(reviewer, task, true, options.publish);
        await complete(reviewer, task, working, options, resumeDelayMs);
      } finally {
        reviewer.close();
      }
    },
    async acknowledgeFixture(broker, actor, { signal }) {
      signal.throwIfAborted();
      const lead = broker.bind(actor);
      try {
        const { items, generation, acknowledgeIds } = receive(lead);
        assert.deepEqual(items.map(item => item.deliveryId), acknowledgeIds);
        const findings = items.map(({ deliveryId, resultDigest }) => ({ deliveryId, resultDigest }));
        lead.call('dosai_acknowledge_findings', { findings, generation });
      } finally {
        lead.close();
      }
    },
  };
}
