// The pinned first-or-zero Gemma v3 execution plan.
export const GEMMA_SYNTHETIC_PLAN = 'e44c88dd4b423f064a719f2352b15c9d1d363d61d2e92ff99ae05a4450c92f0e';

export interface GemmaAssignment {
  readonly version: 1;
  readonly assignmentId: string;
  readonly fixture: 'first-or-zero-coverage-v1';
  readonly planSha256: typeof GEMMA_SYNTHETIC_PLAN;
  readonly assignmentSha256: string;
}

