import type { ReviewBridge } from './review-session';
import type { RuntimeSnapshot } from './runtime';
import type { TaggedHandoffBridge } from './tagged-handoff';

export const APPLICATION_IPC = Object.freeze({
  getRuntimeSnapshot: 'dosai:runtime:get-snapshot',
} as const);

export const REVIEW_IPC = Object.freeze({
  getSession: 'dosai:review:get-session',
  prepare: 'dosai:review:prepare',
  requestApproval: 'dosai:review:request-approval',
  recordReport: 'dosai:review:record-report',
  importReports: 'dosai:review:import-reports',
  getGemmaFixture: 'dosai:review:get-gemma-fixture',
  importGemmaFixture: 'dosai:review:import-gemma-fixture',
  stop: 'dosai:review:stop',
} as const);

export const TAGGED_HANDOFF_IPC = Object.freeze({
  getSnapshot: 'dosai:tagged-handoff:get-snapshot',
  start: 'dosai:tagged-handoff:start',
  resume: 'dosai:tagged-handoff:resume',
  stop: 'dosai:tagged-handoff:stop',
} as const);

export interface RuntimeBridge {
  getSnapshot(): Promise<RuntimeSnapshot>;
}

export interface DosaiBridge {
  readonly runtime: RuntimeBridge;
  readonly review: ReviewBridge;
  readonly taggedHandoff: TaggedHandoffBridge;
}
