import type { TeamActivityEntry } from './team-activity';

export type VisitTask = 'review' | 'test';
export type VisitTaskStatus = 'Waiting' | 'Working' | 'Waiting to resume' | 'Done' | 'Stopped';
export type VisitFindingIds = readonly [string, string];

export interface VisitPracticeView {
  readonly activity: readonly (TeamActivityEntry & { readonly kind?: 'receipt' })[];
  readonly lastSavedReceipt?: {
    readonly id: string;
    readonly rehearsal: number;
    readonly findings: readonly { readonly task: VisitTask; readonly note: string }[];
  };
  readonly phase: 'idle' | 'running' | 'complete' | 'stopped';
  readonly status: string;
  readonly active: boolean;
  readonly canStart: boolean;
  readonly canStop: boolean;
  readonly canResume: boolean;
  readonly canAcknowledge: boolean;
  readonly pending: number;
  readonly tasks: Readonly<Record<VisitTask, VisitTaskStatus>>;
  readonly findings: ReadonlyArray<{
    readonly task: VisitTask;
    readonly deliveryId: string;
    readonly acknowledged: boolean;
    readonly note: string;
  }>;
}

export interface VisitPracticeBridge {
  getSnapshot(): Promise<VisitPracticeView>;
  start(): Promise<VisitPracticeView>;
  resume(): Promise<VisitPracticeView>;
  stop(): Promise<VisitPracticeView>;
  acknowledge(findings: VisitFindingIds): Promise<VisitPracticeView>;
}
