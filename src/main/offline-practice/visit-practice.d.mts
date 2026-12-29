import type { VisitPracticeBridge } from '../../contracts/visit-practice';
import type { VisitTask } from '../../contracts/visit-practice';

type VisitPlan = {
  readonly mode: 'offline-scripted-visit-practice' | 'offline-local-mcp-resume' | 'offline-lead-batch-acknowledgment';
  readonly task?: VisitTask;
  readonly checkpointRevision?: number;
  readonly findings?: ReadonlyArray<{ readonly reviewer: string; readonly resultDigest: string }>;
};

export function openVisitPractice(
  root: string,
  confirm: (plan: VisitPlan, digest: string, signal: AbortSignal) => Promise<boolean>,
  timing?: { verifyDelayMs?: number; resumeDelayMs?: number },
): Omit<VisitPracticeBridge, 'getSnapshot' | 'stop'> & {
  getSnapshot(): Awaited<ReturnType<VisitPracticeBridge['getSnapshot']>>;
  stop(): Awaited<ReturnType<VisitPracticeBridge['stop']>>;
  interrupt(): Promise<void>;
  close(): Promise<void>;
};
