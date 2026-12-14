import { join } from 'node:path';
import type { GemmaAssignment } from '../../contracts/gemma-assignment.ts';
import type { GemmaAssignmentState } from '../../contracts/review-session.ts';
import { openJournal } from '../tagged-handoff/relay-journal.mjs';
import { validateGemmaAssignment } from './gemma-assignment.ts';
import { parseGemmaReceipt, readGemmaReceipt } from './gemma-fixture-store.ts';

const validLink = (value: unknown): value is string => typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const linkMissing = 'Start the one-use M1 relay before sending. No assignment was sent.';

export function createGemmaAssignmentStore(userData: string) {
  let journal: ReturnType<typeof openJournal> | undefined;
  const open = () => journal ??= openJournal(join(userData, 'gemma-assignment', 'results.sqlite'));
  let links: ReturnType<typeof openJournal> | undefined;
  const link = () => links ??= openJournal(join(userData, 'gemma-assignment', 'm1.sqlite'));

  function currentLink() {
    const value = link().read().state as { id?: unknown; expiresAt?: unknown } | null;
    if (!value || !validLink(value.id) || typeof value.expiresAt !== 'number' ||
        !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= Date.now() ||
        value.expiresAt > Date.now() + 120_000) throw new Error(linkMissing);
    return { id: value.id, expiresAt: value.expiresAt };
  }

  async function read(): Promise<{ revision: number; state: GemmaAssignmentState | null }> {
    const { revision, state } = open().read();
    if (revision === 0 && state === null) return { revision, state };
    if (typeof state !== 'object' || state === null || Object.getPrototypeOf(state) !== Object.prototype) {
      throw new Error('The saved Gemma assignment is invalid.');
    }
    const { assignment: savedAssignment, status, receipt, linkId, expiresAt } = state as Record<string, unknown>;
    const assignment = await validateGemmaAssignment(savedAssignment);
    if ((status === 'm1-queued' || status === 'm1-waiting' || status === 'm1-held') &&
        receipt === null && validLink(linkId) && typeof expiresAt === 'number' &&
        Number.isSafeInteger(expiresAt) && Object.keys(state).length === 5) {
      const expired = expiresAt <= Date.now() || expiresAt > Date.now() + (status === 'm1-queued' ? 30_000 : 300_000);
      return { revision, state: { assignment, status: expired ? 'm1-held' : status, receipt, linkId, expiresAt } };
    }
    if (Object.keys(state).length !== 3) throw new Error('The saved Gemma assignment is invalid.');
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

  async function requirePending(digest: unknown) {
    const { revision, state } = await read();
    if (state?.status !== 'awaiting-result' || state.assignment.assignmentSha256 !== digest) {
      throw new Error('The exact Gemma assignment must be awaiting a result.');
    }
    return { revision, state };
  }

  // Claim and Hold can advance the revision while Web Crypto verifies a
  // snapshot. Re-read only to fence that same assignment, never to resend.
  async function fence(target: { stop: unknown } | { hold: string }): Promise<GemmaAssignmentState | null> {
    for (let index = 0; index < 3; index++) {
      const { revision, state } = await read();
      let next: GemmaAssignmentState;
      if ('stop' in target) {
        if (!state || state.status === 'stopped' || state.status === 'completed' ||
            state.assignment.assignmentSha256 !== target.stop) throw new Error('No matching pending assignment.');
        next = { assignment: state.assignment, receipt: null, status: 'stopped' };
      } else {
        if ((state?.status !== 'm1-queued' && state?.status !== 'm1-waiting') || state.linkId !== target.hold) return null;
        next = { ...state, status: 'm1-held' };
      }
      try {
        open().append(revision, next);
        return next;
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'STALE_CHECKPOINT') break;
      }
    }
    throw new Error('Could not confirm the Gemma stop. Check both Macs.');
  }

  return {
    get: async () => (await read()).state,
    offer() {
      const previous = link().read();
      const id = globalThis.crypto.randomUUID();
      const { revision } = link().append(previous.revision, { id, expiresAt: Date.now() + 120_000 });
      return { id, close() {
        if (link().read().revision === revision) link().append(revision, null);
      } };
    },
    currentLink,
    async queue(revision: number, proposal: GemmaAssignment, id: string, isCurrent: () => boolean) {
      const validated = await validateGemmaAssignment(proposal);
      const active = currentLink();
      if (active.id !== id || !isCurrent()) throw new Error(linkMissing);
      return save(revision, { assignment: validated, status: 'm1-queued',
        receipt: null, linkId: id, expiresAt: Math.min(active.expiresAt, Date.now() + 30_000) });
    },
    async claim(id: string) {
      const { revision, state } = await read();
      if (state?.status !== 'm1-queued' || state.linkId !== id || currentLink().id !== id) {
        throw new Error('This relay cannot claim the assignment.');
      }
      // Commit before releasing even one byte. No reader claims a waiting job.
      save(revision, { ...state, status: 'm1-waiting', expiresAt: Date.now() + 300_000 });
      return state.assignment;
    },
    async accept(id: string, bytes: Buffer) {
      const { revision, state } = await read();
      if (state?.status !== 'm1-waiting' || state.linkId !== id) throw new Error('M1 intake closed.');
      const receipt = await parseGemmaReceipt(bytes, state.assignment);
      if (state.expiresAt <= Date.now()) throw new Error('M1 intake expired.');
      return save(revision, { assignment: state.assignment, status: 'completed', receipt });
    },
    async hold(id: string) {
      await fence({ hold: id });
    },
    requirePending,
    async prepareIssue() {
      const { revision, state } = await read();
      if (state && state.status !== 'stopped') throw new Error('A Gemma assignment is already saved.');
      return revision;
    },
    async issue(revision: number, proposal: GemmaAssignment, isCurrent: () => boolean) {
      const assignment = await validateGemmaAssignment(proposal);
      if (!isCurrent()) throw new Error('The Gemma assignment approval was canceled.');
      return save(revision, { assignment, status: 'awaiting-result', receipt: null });
    },
    async import(digest: unknown, path: string, isCurrent: () => boolean) {
      const { revision, state: { assignment } } = await requirePending(digest);
      const receipt = await readGemmaReceipt(path, assignment);
      if (!isCurrent()) throw new Error('The Gemma receipt import was canceled.');
      return save(revision, { assignment, receipt, status: 'completed' });
    },
    async stop(digest: unknown) {
      const stopped = await fence({ stop: digest });
      if (!stopped) throw new Error('No matching pending assignment.');
      return stopped;
    },
    close() {
      journal?.close();
      journal = undefined;
      links?.close();
      links = undefined;
    },
  };
}
