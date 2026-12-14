import { createHash } from 'node:crypto';
import { validateGemmaAssignment } from '../../src/main/review/gemma-assignment.ts';

// The only successful synthetic outcome admitted by readGemmaFixtureOutcome.
// The lead gets its meaning and a reference, never the worker transcript.
export function gemmaResultId(assignment) {
  const { assignmentSha256 } = validateGemmaAssignment(assignment);
  return createHash('sha256').update(JSON.stringify([
    'dosai-gemma-result-v1', assignmentSha256, 'MISSING_EMPTY_INPUT_TEST',
  ])).digest('hex');
}

export function gemmaLeadTurn(assignment, step, resultId) {
  const { fixture, assignmentSha256 } = validateGemmaAssignment(assignment);
  const assign = step === 'assign';
  if (assign ? resultId !== undefined : step !== 'acknowledge' || resultId !== gemmaResultId(assignment)) {
    throw new Error('Gemma lead turn rejected.');
  }
  const field = assign ? 'assignment' : 'received';
  const id = assign ? assignmentSha256 : resultId;
  const instruction = assign
    ? 'Assign Gemma one read-only test coverage review of the synthetic fixture. Return the assignment digest.'
    : 'Gemma found no test for empty input. Confirm receipt only. Return the result digest.';
  const data = assign ? { fixture, assignmentSha256 } : { assignmentSha256, resultId };
  return Object.freeze({
    actor: 'codex', step, prompt: instruction + '\n' + JSON.stringify(data),
    schema: Object.freeze({
      type: 'object', additionalProperties: false, required: Object.freeze([field]),
      properties: Object.freeze({ [field]: Object.freeze({ type: 'string', enum: Object.freeze([id]) }) }),
    }),
  });
}
