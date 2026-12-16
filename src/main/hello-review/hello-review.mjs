// Offline only. No paths, executable code, raw model prose or benchmark answers.
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseStrictJsonBytes } from '../../contracts/strict-json.ts';
import { task, taskSha256 } from './hello-review-task.mjs';

export const helloMode = 'offline-hello-review-v1';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plan = Object.freeze({
  mode: helloMode, taskSha256, lead: 'codex-fixture', reviewer: 'gemma-fixture',
  network: false, tools: false, writeAuthority: false, externalCostLimitCents: 0,
  maxReplyBytes: 1024, timeoutMs: 3000, approvalWindowMs: 60000,
});
const planSha256 = hash(plan);

function requireValid(ok) {
  if (!ok) throw new Error('Hello review held.');
}

export function helloAssignment(id = randomUUID()) {
  requireValid(typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id));
  const body = { assignmentId: id, planSha256, taskSha256 };
  return Object.freeze({ ...body, assignmentSha256: hash(body) });
}

export function validateHelloAssignment(value) {
  const bound = helloAssignment(value?.assignmentId);
  requireValid(isDeepStrictEqual(value, bound));
  return bound;
}

export function helloReviewRequest(assignment, signal) {
  return Object.freeze({
    assignment: validateHelloAssignment(assignment), plan, signal, prompt: task,
    format: 'Return assignmentSha256, status (findings, clean or incomplete) and examples. Use at most two examples, one per distinct violated requirement. Each has label (1-32 A or * characters, one emoji per star) and limit (integer 1-32).',
  });
}

// Check each proposed counterexample against the bounded, restated behavior.
// No imported or submitted code is evaluated.
export function assertion(example) {
  const { label, limit } = example ?? {};
  requireValid(isDeepStrictEqual(example, { label, limit }) &&
    typeof label === 'string' && /^[A*]{1,32}$/.test(label) &&
    Number.isInteger(limit) && limit > 0 && limit <= 32);
  const input = label.replaceAll('*', '😀');
  requireValid(input.length > limit);
  const output = input.substring(0, limit - 3) + '...';
  if (output.length > limit) return 'respect-limit';
  if (!output.isWellFormed()) return 'preserve-unicode';
  throw new Error('Unsupported Hello counterexample.');
}

function reportFor(assignment, status, examples) {
  requireValid(['findings', 'clean', 'incomplete'].includes(status) &&
    Array.isArray(examples) && examples.length <= 2);
  if (status === 'findings') requireValid(examples.length > 0);
  if (status === 'clean') requireValid(examples.length === 0);
  const checks = examples.map(assertion);
  requireValid(new Set(checks).size === checks.length);
  const normalized = examples.map(({ label, limit }) => Object.freeze({ label, limit }));
  const body = { assignmentSha256: assignment.assignmentSha256, status, examples: Object.freeze(normalized) };
  return Object.freeze({ ...body, reportSha256: hash(body) });
}

export function readHelloReport(assignment, bytes) {
  requireValid(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= plan.maxReplyBytes);
  const reply = parseStrictJsonBytes(bytes);
  const { status, examples } = reply ?? {};
  requireValid(isDeepStrictEqual(reply, { assignmentSha256: assignment.assignmentSha256, status, examples }));
  return reportFor(assignment, status, examples);
}

export function validateHelloReport(assignment, value) {
  const report = reportFor(assignment, value?.status, value?.examples);
  requireValid(isDeepStrictEqual(value, report));
  return report;
}

const decisions = ['add-tests', 'no-gaps-reported', 'request-review'];
const checks = ['respect-limit', 'preserve-unicode'];

export function helloLeadTurn(assignment, step, report) {
  const { assignmentSha256 } = validateHelloAssignment(assignment);
  const assign = step === 'assign';
  requireValid(assign ? report === undefined : step === 'synthesize');
  const data = assign ? { assignmentSha256, task } :
    { assignmentSha256, task, report: validateHelloReport(assignment, report) };
  const instruction = assign
    ? 'Delegate the quoted coverage task to the offline reviewer. Return its assignment digest.'
    : 'Evaluate the quoted report against the task. Each * represents one emoji. Prioritize a distinct regression check for every supported example. Request review for incomplete evidence. No tools or execution.';
  const properties = assign ? { assignment: { type: 'string', enum: [assignmentSha256] } } : {
    reportSha256: { type: 'string', enum: [report.reportSha256] },
    decision: { type: 'string', enum: [...decisions] },
    checks: { type: 'array', items: { type: 'string', enum: [...checks] }, maxItems: 2 },
  };
  return {
    actor: 'codex', step, prompt: instruction + '\n' + JSON.stringify(data),
    schema: { type: 'object', additionalProperties: false, required: Object.keys(properties), properties },
  };
}

export function validateRecommendation(report, value) {
  const { reportSha256, decision, checks: ordered } = value ?? {};
  requireValid(isDeepStrictEqual(value, { reportSha256, decision, checks: ordered }) &&
    reportSha256 === report.reportSha256 && Array.isArray(ordered) &&
    ordered.length === report.examples.length && new Set(ordered).size === ordered.length &&
    report.examples.every(example => ordered.includes(assertion(example))));
  if (report.status === 'incomplete') requireValid(decision === 'request-review');
  if (report.status === 'clean') requireValid(['no-gaps-reported', 'request-review'].includes(decision));
  if (report.status === 'findings') requireValid(['add-tests', 'request-review'].includes(decision));
  return Object.freeze({ reportSha256, decision, checks: Object.freeze([...ordered]) });
}

export function describeRecommendation(report, recommendation) {
  const notes = {
    'request-review': report.status === 'incomplete' ? 'Review incomplete. Request follow-up.' : 'Request follow-up before proceeding.',
    'no-gaps-reported': 'The reviewer reported no gaps within the supplied scope.',
    'add-tests': 'Add regression tests and retain an exact-fit control.',
  };
  return [notes[recommendation.decision], ...recommendation.checks.map(check => {
    const { label, limit } = report.examples.find(example => assertion(example) === check);
    const expected = check === 'respect-limit' ? 'stay within the limit' : 'preserve valid Unicode';
    return 'For “' + label.replaceAll('*', '😀') + '” at limit ' + limit + ', verify the label will ' + expected + '.';
  })].join(' ');
}
