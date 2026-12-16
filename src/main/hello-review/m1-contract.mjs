import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseStrictJsonBytes } from '../../contracts/strict-json.ts';
import { task, taskSha256 } from './hello-review-task.mjs';
import { readHelloReport, validateHelloReport, describeRecommendation, validateRecommendation, assertion } from './hello-review.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const hash = value => digest(JSON.stringify(value));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function check(ok) {
  if (!ok) throw new Error('Hello M1 review held.');
}

// The supervisor attaches the assignment binding. The model only proposes examples.
export const prompt = [
  task,
  'Respond only with JSON containing status and examples. Each example must demonstrate a different failure.',
  'Use labels of 1 to 32 characters. A represents one ASCII letter and * represents one emoji.',
  'Each example has a label and an integer limit from 1 to 32. Supply at most two examples.',
  'Return findings with examples, clean with none, or incomplete if uncertain.',
].join('\n');
export const schema = JSON.stringify({
  type: 'object', additionalProperties: false, required: ['status', 'examples'],
  properties: {
    status: { type: 'string', enum: ['findings', 'clean', 'incomplete'] },
    examples: { type: 'array', maxItems: 2, items: {
      type: 'object', additionalProperties: false, required: ['label', 'limit'],
      properties: {
        label: { type: 'string', pattern: '^[A*]{1,32}$' },
        limit: { type: 'integer', minimum: 1, maximum: 32 },
      },
    } },
  },
});

// Pin the inherited model, binaries, sandbox, memory and resource limits.
// This separate plan authorizes neither the old prompt nor its receipt.
export const m1Plan = Object.freeze({
  mode: 'hello-m1-v1', taskSha256, promptSha256: digest(prompt), schemaSha256: digest(schema),
  basePlanSha256: 'e44c88dd4b423f064a719f2352b15c9d1d363d61d2e92ff99ae05a4450c92f0e',
  maxOutputTokens: 128, maxReplyBytes: 512, timeoutMs: 60_000, approvalWindowMs: 60_000,
  maxExternalCostCents: 0, network: false, tools: false, writeAuthority: false, maxRequests: 1,
});
export const m1PlanSha256 = hash(m1Plan);

export function assignmentFor(linkId, assignmentId = randomUUID()) {
  check(typeof linkId === 'string' && uuid.test(linkId) && typeof assignmentId === 'string' && uuid.test(assignmentId));
  const body = { mode: m1Plan.mode, linkId, assignmentId, taskSha256, planSha256: m1PlanSha256 };
  return Object.freeze({ ...body, assignmentSha256: hash(body) });
}

export function validateAssignment(value) {
  check(typeof value?.assignmentId === 'string');
  const expected = assignmentFor(value.linkId, value.assignmentId);
  check(isDeepStrictEqual(value, expected));
  return expected;
}

export function parseModelReply(assignment, bytes) {
  const { assignmentSha256 } = validateAssignment(assignment);
  check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= m1Plan.maxReplyBytes);
  const reply = parseStrictJsonBytes(bytes);
  const { status, examples } = reply;
  check(isDeepStrictEqual(reply, { status, examples }));
  return readHelloReport(assignment, Buffer.from(JSON.stringify({ assignmentSha256, status, examples })));
}

export function validateReceipt(assignment, value) {
  const { assignmentId, assignmentSha256, planSha256 } = validateAssignment(assignment);
  const report = validateHelloReport(assignment, value.report);
  const { stdoutBytes, stderrBytes } = value.workerIO;
  check(Number.isSafeInteger(stdoutBytes) && stdoutBytes > 0 && stdoutBytes <= m1Plan.maxReplyBytes + 16 &&
    Number.isSafeInteger(stderrBytes) && stderrBytes >= 0 && stderrBytes <= 4096);
  const expected = { status: 'COMPLETED', modelLaunchAttempted: true, planSha256, report,
    assignmentId, assignmentSha256, workerIO: { stdoutBytes, stderrBytes } };
  check(isDeepStrictEqual(value, expected));
  return expected;
}

// A deterministic local summary. No independent lead turn is implied.
export function summary(report) {
  const decision = report.status === 'findings' ? 'add-tests' : 'request-review';
  return describeRecommendation(report, validateRecommendation(report, {
    reportSha256: report.reportSha256, decision, checks: report.examples.map(assertion),
  }));
}
