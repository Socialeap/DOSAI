import type { TeamActivityEntry } from './team-activity';

interface HelloReviewIssue {
  readonly kind: 'respect-limit' | 'preserve-unicode';
  readonly sample: string;
  readonly limit: number;
}

export interface HelloReviewView {
  readonly number: number;
  readonly phase: 'idle' | 'approval' | 'assigning' | 'assigned' | 'reviewing' |
    'result' | 'synthesizing' | 'complete' | 'stopped';
  readonly canStart: boolean;
  readonly canStop: boolean;
  readonly held: boolean;
  readonly reportStatus: 'clean' | 'findings' | 'incomplete' | null;
  readonly findings: number;
  readonly leadApproved: boolean;
  readonly reviewerApproved: boolean;
  readonly issues: readonly HelloReviewIssue[];
  readonly summary: string | null;
  readonly needsFollowUp: boolean;
}

export interface M1HelloView {
  readonly activity?: readonly TeamActivityEntry[] | null;
  readonly status: 'idle' | 'queued' | 'waiting' | 'held' | 'stopped' | 'complete';
  readonly pairing?: 'standby' | 'armed' | 'connecting' | 'paired' | 'expired' | 'unreachable' | 'unavailable' | 'memory' | 'stopped';
  readonly pairExpires?: number;
  readonly progress?: 'transferring' | 'delivered' | 'requested' | 'approved' | 'denied' | 'failed' | 'approved-held';
  readonly assignmentId?: string;
  readonly digest?: string;
  readonly outcome?: 'completed' | 'stopped' | 'denied' | 'unknown';
  readonly leadDeliveryId?: string;
  readonly leadReportExamples?: readonly HelloReviewIssue[];
  readonly previousLeadReport?: {
    readonly deliveryId: string;
    readonly reportStatus: 'clean' | 'findings' | 'incomplete';
    readonly recommendation: string;
    readonly examples: readonly HelloReviewIssue[];
  };
  readonly reportSha256?: string;
  readonly reportStatus?: 'clean' | 'findings' | 'incomplete';
  readonly findings?: number;
  readonly recommendation?: string;
}

export interface HelloReviewBridge {
  getM1(): Promise<M1HelloView>;
  pairM1(): Promise<M1HelloView>;
  sendM1(): Promise<M1HelloView>;
  stopM1(): Promise<M1HelloView>;
  getSnapshot(): Promise<HelloReviewView>;
  start(): Promise<HelloReviewView>;
  stop(): Promise<HelloReviewView>;
}
