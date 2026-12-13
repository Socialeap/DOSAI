export interface TaggedAuditResult {
  readonly handoff_id: string;
  readonly batches: number;
  readonly rows: number;
  readonly unique_ids: number;
  readonly duplicates: readonly string[];
}

export interface TaggedHandoffView {
  readonly handoffId: string;
  readonly status: 'idle' | 'running' | 'checking' | 'held' | 'blocked' | 'stopped' | 'complete';
  readonly phase: string;
  readonly canStart: boolean;
  readonly canResume: boolean;
  readonly canStop: boolean;
  readonly receipts: readonly string[];
  readonly result: TaggedAuditResult | null;
}

export interface TaggedHandoffBridge {
  getSnapshot(): Promise<TaggedHandoffView>;
  start(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
}
