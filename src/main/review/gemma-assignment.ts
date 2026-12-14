import { createHash, randomUUID } from 'node:crypto';
import { GEMMA_SYNTHETIC_PLAN, type GemmaAssignment } from '../../contracts/gemma-assignment.ts';

export function createGemmaAssignment(assignmentId: string = randomUUID()): GemmaAssignment {
  const body = {
    version: 1,
    assignmentId,
    fixture: 'first-or-zero-coverage-v1',
    planSha256: GEMMA_SYNTHETIC_PLAN,
  } as const;
  return { ...body, assignmentSha256: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
}

export function validateGemmaAssignment(input: unknown): GemmaAssignment {
  if (typeof input !== 'object' || input === null || Object.getPrototypeOf(input) !== Object.prototype ||
      Object.keys(input).length !== 5) throw new Error('The Gemma assignment is invalid.');
  const { version, assignmentId, fixture, planSha256, assignmentSha256 } = input as Record<string, unknown>;
  if (typeof assignmentId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(assignmentId)) {
    throw new Error('The Gemma assignment is invalid.');
  }
  const expected = createGemmaAssignment(assignmentId);
  if (version !== expected.version || fixture !== expected.fixture || planSha256 !== expected.planSha256 ||
      assignmentSha256 !== expected.assignmentSha256) throw new Error('The Gemma assignment does not match its plan.');
  return expected;
}
