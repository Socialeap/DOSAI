import { GEMMA_SYNTHETIC_PLAN, type GemmaAssignment } from '../../contracts/gemma-assignment.ts';

export function assignmentBody(assignmentId: string) {
  const body = {
    version: 1,
    assignmentId,
    fixture: 'first-or-zero-coverage-v1',
    planSha256: GEMMA_SYNTHETIC_PLAN,
  } as const;
  return body;
}

export function parseAssignment(input: unknown): GemmaAssignment {
  if (typeof input !== 'object' || input === null || Object.getPrototypeOf(input) !== Object.prototype ||
      Object.keys(input).length !== 5) throw new Error('The Gemma assignment is invalid.');
  const { version, assignmentId, fixture, planSha256, assignmentSha256 } = input as Record<string, unknown>;
  if (typeof assignmentId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(assignmentId)) {
    throw new Error('The Gemma assignment is invalid.');
  }
  const expected = assignmentBody(assignmentId);
  if (version !== expected.version || fixture !== expected.fixture || planSha256 !== expected.planSha256 ||
      typeof assignmentSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(assignmentSha256)) throw new Error('The Gemma assignment does not match its plan.');
  return { ...expected, assignmentSha256 };
}

export async function createGemmaAssignment(assignmentId: string = globalThis.crypto.randomUUID()): Promise<GemmaAssignment> {
  const body = assignmentBody(assignmentId);
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return { ...body, assignmentSha256: Buffer.from(digest).toString('hex') };
}

export async function validateGemmaAssignment(input: unknown): Promise<GemmaAssignment> {
  const saved = parseAssignment(input);
  const expected = await createGemmaAssignment(saved.assignmentId);
  if (saved.assignmentSha256 !== expected.assignmentSha256) throw new Error('The Gemma assignment does not match its plan.');
  return expected;
}
