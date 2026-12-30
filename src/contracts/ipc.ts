import type { ReviewBridge } from './review-session';
import type { HelloReviewBridge } from './hello-review';
import type { RuntimeSnapshot } from './runtime';
import type { TaggedHandoffBridge } from './tagged-handoff';
import type { VisitPracticeBridge } from './visit-practice';
import type { WorkspacePreviewBridge } from './workspace-preview';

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
  getGemmaAssignment: 'dosai:review:get-gemma-assignment',
  issueGemmaAssignment: 'dosai:review:issue-gemma-assignment',
  sendGemmaAssignment: 'dosai:review:send-gemma-assignment',
  importGemmaAssignment: 'dosai:review:import-gemma-assignment',
  stopGemmaAssignment: 'dosai:review:stop-gemma-assignment',
  stop: 'dosai:review:stop',
} as const);

export const TAGGED_HANDOFF_IPC = Object.freeze({
  getSnapshot: 'dosai:tagged-handoff:get-snapshot',
  start: 'dosai:tagged-handoff:start',
  resume: 'dosai:tagged-handoff:resume',
  stop: 'dosai:tagged-handoff:stop',
} as const);

export const HELLO_REVIEW_IPC = Object.freeze({
  getSnapshot: 'dosai:hello-review:get-snapshot',
  start: 'dosai:hello-review:start',
  stop: 'dosai:hello-review:stop',
  getM1: 'dosai:hello-review:get-m1',
  pairM1: 'dosai:hello-review:pair-m1',
  sendM1: 'dosai:hello-review:send-m1',
  stopM1: 'dosai:hello-review:stop-m1',
} as const);

export const VISIT_PRACTICE_IPC = Object.freeze({
  getSnapshot: 'dosai:visit-practice:get-snapshot',
  start: 'dosai:visit-practice:start',
  resume: 'dosai:visit-practice:resume',
  stop: 'dosai:visit-practice:stop',
  acknowledge: 'dosai:visit-practice:acknowledge',
} as const);

export const WORKSPACE_PREVIEW_IPC = Object.freeze({
  getSnapshot: 'dosai:workspace-preview:get-snapshot',
  join: 'dosai:workspace-preview:join-demo',
  setConnected: 'dosai:workspace-preview:set-demo-connected',
  reset: 'dosai:workspace-preview:reset',
} as const);

export interface RuntimeBridge {
  getSnapshot(): Promise<RuntimeSnapshot>;
}

export interface DosaiBridge {
  readonly helloReview: HelloReviewBridge;
  readonly runtime: RuntimeBridge;
  readonly review: ReviewBridge;
  readonly taggedHandoff: TaggedHandoffBridge;
  readonly visitPractice: VisitPracticeBridge;
  readonly workspacePreview: WorkspacePreviewBridge;
}
