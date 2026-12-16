export interface HelloReviewView {
  readonly number: number;
  readonly phase: 'idle' | 'approval' | 'assigning' | 'assigned' | 'reviewing' |
    'result' | 'synthesizing' | 'complete' | 'stopped';
  readonly canStart: boolean;
  readonly canStop: boolean;
  readonly held: boolean;
  readonly reportStatus: 'clean' | 'findings' | 'incomplete' | null;
  readonly findings: number;
  readonly summary: string | null;
  readonly needsFollowUp: boolean;
}

export interface HelloReviewBridge {
  getSnapshot(): Promise<HelloReviewView>;
  start(): Promise<HelloReviewView>;
  stop(): Promise<HelloReviewView>;
}
