import { ipcRenderer } from 'electron';

import { REVIEW_IPC } from '../contracts/ipc';
import type { GemmaAssignmentState, ReviewBridge, ReviewSession, ReviewSnapshot, SavedGemmaFixture } from '../contracts/review-session';

function invoke<T extends ReviewSnapshot | SavedGemmaFixture | GemmaAssignmentState | null>(
  operation: keyof typeof REVIEW_IPC,
  argumentCount: number,
  args: readonly unknown[],
): Promise<T> {
  if (args.length !== argumentCount) {
    return Promise.reject(new TypeError('Invalid review argument count.'));
  }
  return ipcRenderer.invoke(REVIEW_IPC[operation], ...args);
}

export function createReviewBridge(): ReviewBridge {
  return Object.freeze({
    getSession: (...args: unknown[]) => invoke<ReviewSnapshot | null>('getSession', 0, args),
    prepare: (...args: unknown[]) => invoke<ReviewSession>('prepare', 1, args),
    requestApproval: (...args: unknown[]) => invoke<ReviewSession>('requestApproval', 1, args),
    recordReport: (...args: unknown[]) => invoke<ReviewSession>('recordReport', 1, args),
    importReports: (...args: unknown[]) => invoke<ReviewSession>('importReports', 1, args),
    getGemmaFixture: (...args: unknown[]) => invoke<SavedGemmaFixture | null>('getGemmaFixture', 0, args),
    importGemmaFixture: (...args: unknown[]) => invoke<SavedGemmaFixture | null>('importGemmaFixture', 0, args),
    getGemmaAssignment: (...args: unknown[]) => invoke<GemmaAssignmentState | null>('getGemmaAssignment', 0, args),
    issueGemmaAssignment: (...args: unknown[]) => invoke<GemmaAssignmentState | null>('issueGemmaAssignment', 0, args),
    sendGemmaAssignment: (...args: unknown[]) => invoke<GemmaAssignmentState | null>('sendGemmaAssignment', 0, args),
    importGemmaAssignment: (...args: unknown[]) => invoke<GemmaAssignmentState>('importGemmaAssignment', 1, args),
    stopGemmaAssignment: (...args: unknown[]) => invoke<GemmaAssignmentState>('stopGemmaAssignment', 1, args),
    stop: (...args: unknown[]) => invoke<ReviewSession>('stop', 1, args),
  });
}
