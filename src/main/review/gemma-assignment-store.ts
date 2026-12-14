import { join } from 'node:path';
import type { GemmaAssignment } from '../../contracts/gemma-assignment.ts';
import type { GemmaAssignmentState } from '../../contracts/review-session.ts';
import { openJournal } from '../tagged-handoff/relay-journal.mjs';
import { validateGemmaAssignment } from './gemma-assignment.ts';
import { readGemmaReceipt } from './gemma-fixture-store.ts';

export function createGemmaAssignmentStore(userData: string) {
  let journal: ReturnType<typeof openJournal> | undefined;
  const open = () => journal ??= openJournal(join(userData, 'gemma-assignment', 'results.sqlite'));

  function read(): { revision: number; state: GemmaAssignmentState | null } {
    const { revision, state } = open().read();
    if (revision === 0 && state === null) return { revision, state };
    if (typeof state !== 'object' || state === null || Object.getPrototypeOf(state) !== Object.prototype ||
        Object.keys(state).length !== 3) throw new Error('The saved Gemma assignment is invalid.');
    const { assignment: savedAssignment, status, receipt } = state as Record<string, unknown>;
    const assignment = validateGemmaAssignment(savedAssignment);
    if ((status === 'awaiting-result' || status === 'stopped') && receipt === null) {
      return { revision, state: { assignment, status, receipt: null } };
    }
    if (status === 'completed' && typeof receipt === 'object' && receipt !== null &&
        Object.getPrototypeOf(receipt) === Object.prototype && Object.keys(receipt).length === 2) {
      const { receiptSha256, findings } = receipt as Record<string, unknown>;
      if (typeof receiptSha256 === 'string' && /^[0-9a-f]{64}$/.test(receiptSha256) && findings === 1) {
        return { revision, state: { assignment, status, receipt: { findings, receiptSha256 } } };
      }
    }
    throw new Error('The saved Gemma assignment is invalid.');
  }

  function save(revision: number, state: GemmaAssignmentState): GemmaAssignmentState {
    try {
      open().append(revision, state);
      return state;
    } catch {
      throw new Error('The Gemma assignment could not be saved. Reopen it before retrying.');
    }
  }

  function requirePending(digest: unknown) {
    const { revision, state } = read();
    if (state?.status !== 'awaiting-result' || state.assignment.assignmentSha256 !== digest) {
      throw new Error('The exact Gemma assignment must be awaiting a result.');
    }
    return { revision, state };
  }

  return {
    get: () => read().state,
    requirePending,
    prepareIssue() {
      const { revision, state } = read();
      if (state && state.status !== 'stopped') throw new Error('A Gemma assignment is already saved.');
      return revision;
    },
    issue: (revision: number, proposal: GemmaAssignment) =>
      save(revision, { assignment: validateGemmaAssignment(proposal), status: 'awaiting-result', receipt: null }),
    async import(digest: unknown, path: string, isCurrent: () => boolean) {
      const { revision, state: { assignment } } = requirePending(digest);
      const receipt = await readGemmaReceipt(path, assignment);
      if (!isCurrent()) throw new Error('The Gemma receipt import was canceled.');
      return save(revision, { assignment, receipt, status: 'completed' });
    },
    stop(digest: unknown) {
      const { revision, state: { assignment } } = requirePending(digest);
      return save(revision, { assignment, receipt: null, status: 'stopped' });
    },
    close() {
      journal?.close();
      journal = undefined;
    },
  };
}
