// Trusted fixture supervisor. Its exchange port is an inherited pipe.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { hydrogenApiReviewRequest } from '../../../tools/local-coordination-pilot/hydrogen-api-review.mjs';
import { createHydrogenSenderFixture } from '../../../tools/local-coordination-pilot/hydrogen-sender-fixture.mjs';
import { maxTurnBytes } from '../../../tools/local-coordination-pilot/managed-turn.mjs';

const now = 1_800_000_000_000;
const evidence = {
  mode: 'offline-fixture', observedAtMs: now,
  google: {
    projectScope: 'a'.repeat(64), keyScope: 'b'.repeat(64), keyProjectScope: 'a'.repeat(64),
    restrictedService: 'generativelanguage.googleapis.com', model: 'gemini-4-hydrogen',
    tier: 'free', billingLinked: false, quotaAvailable: true,
  },
  codex: { profileScope: 'c'.repeat(64), includedAllowanceAvailable: true, paidFallbackPossible: false },
};
const transportFailures = new Set(['HOSTNAME_REJECTED', 'UNTRUSTED_CERT_REJECTED', 'OVERSIZED_REJECTED']);

class TransportFailure extends Error {}

function report(record) {
  process.stdout.write(JSON.stringify(record) + '\n');
}

async function run(caseName, directory) {
  const control = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const controller = new AbortController();
  const messages = control[Symbol.asyncIterator]();
  control.once('close', () => controller.abort());
  async function read(limit) {
    const { done, value } = await messages.next();
    controller.signal.throwIfAborted();
    assert.ok(!done && value.length <= limit, 'Fixture control rejected.');
    return JSON.parse(value);
  }
  let sender;
  try {
    sender = createHydrogenSenderFixture({
      directory, initialize: caseName !== 'replay', candidateCommit: 'd'.repeat(40),
      observe: () => Buffer.from(JSON.stringify(evidence)), now: () => now,
      async exchangeFixture(request, { signal }) {
        assert.deepEqual(request, {
          ...hydrogenApiReviewRequest, origin: 'https://generativelanguage.googleapis.com',
          maxAttempts: 1, followRedirects: false,
        });
        signal.throwIfAborted();
        report({ dispatch: createHash('sha256').update(request.body).digest('hex') });
        const reply = await read(24_000);
        signal.throwIfAborted();
        if (Object.keys(reply).length === 1 && transportFailures.has(reply.transport)) {
          throw new TransportFailure(reply.transport);
        }
        assert.ok(Object.keys(reply).length === 2 && Number.isInteger(reply.status) && typeof reply.body === 'string');
        const body = Buffer.from(reply.body, 'base64');
        assert.ok(body.length <= maxTurnBytes && body.toString('base64') === reply.body);
        return { status: reply.status, body };
      },
    });
    const { digest } = sender.prepare();
    report({ planDigest: digest });
    const decision = await read(128);
    if (decision === 'DENY') return 'APPROVAL_DECLINED';
    if (caseName === 'drift') evidence.google.quotaAvailable = false;
    const result = await sender.send(decision, controller.signal);
    assert.deepEqual(result, {
      status: 'OFFLINE_RESERVATION_RECORDED', planDigest: digest,
      executionPermitted: false, finding: 'missing_validation',
    });
    return { status: 'TLS_1_3_REVIEW_RECEIVED', finding: result.finding };
  } catch (error) {
    if (controller.signal.aborted && error.name === 'AbortError') return 'STOPPED';
    if (error instanceof TransportFailure) return error.message;
    if (error.message === 'Hydrogen API review response rejected.') return 'HTTP_REJECTED';
    if (error.message === 'Managed worker reply rejected.') return 'FINDING_REJECTED';
    if (error.message === 'Hydrogen fixture approval missing or mismatched.') return 'APPROVAL_MISMATCH';
    if (error.message === 'Hydrogen offline reservation already closed.') return 'RESERVATION_CLOSED';
    if (error.message === 'Hydrogen project, key scope or zero-cost evidence rejected.') return 'EVIDENCE_REJECTED';
    throw error;
  } finally {
    control.close();
    process.stdin.pause();
    sender?.close();
  }
}

run(...process.argv.slice(2)).then(result => report(typeof result === 'string' ? { status: result } : result)).catch(() => {
  process.stderr.write('HOLD. Loopback sender did not qualify.\n');
  process.exitCode = 2;
});
