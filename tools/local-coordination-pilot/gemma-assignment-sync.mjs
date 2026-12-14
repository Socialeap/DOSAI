// The synchronous worker contracts share canonical fields with Electron.
import { createHash, randomUUID } from 'node:crypto';
import { assignmentBody, parseAssignment } from '../../src/main/review/gemma-assignment.ts';

export function createGemmaAssignment(id = randomUUID()) {
  const body = assignmentBody(id);
  return { ...body, assignmentSha256: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
}

export function validateGemmaAssignment(input) {
  const saved = parseAssignment(input);
  const expected = createGemmaAssignment(saved.assignmentId);
  if (saved.assignmentSha256 !== expected.assignmentSha256) throw new Error('The Gemma assignment does not match its plan.');
  return expected;
}
