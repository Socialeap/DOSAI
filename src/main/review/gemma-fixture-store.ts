import { join } from 'node:path';
import { GEMMA_SYNTHETIC_PLAN, type GemmaAssignment } from '../../contracts/gemma-assignment.ts';
import type { SavedGemmaFixture } from '../../contracts/review-session.ts';
import { parseStrictJsonBytes } from '../../contracts/strict-json.ts';
import { openJournal } from '../tagged-handoff/relay-journal.mjs';
import { readLocalReviewFile } from './report-intake.ts';

const REJECTED = 'Select a completed DOSAI Gemma synthetic review receipt.';

function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) {
    throw new Error(REJECTED);
  }
  return value as Record<string, unknown>;
}

function byteCount(value: unknown, minimum: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= 4096;
}

export async function readGemmaReceipt(path: string, assignment?: GemmaAssignment): Promise<SavedGemmaFixture> {
  return parseGemmaReceipt(await readLocalReviewFile(path, '.json').catch(() => Buffer.alloc(0)), assignment);
}

export async function parseGemmaReceipt(bytes: Buffer, assignment?: GemmaAssignment): Promise<SavedGemmaFixture> {
  try {
    if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > 1024) throw new Error(REJECTED);
    const keys = ['status', 'modelLaunchAttempted', 'planSha256', 'outcome', 'workerIO'];
    if (assignment) keys.push('assignmentId', 'assignmentSha256');
    const receipt = record(parseStrictJsonBytes(bytes), keys);
    const { status, modelLaunchAttempted, planSha256, outcome, workerIO } = receipt;
    if (assignment && (receipt.assignmentId !== assignment.assignmentId ||
        receipt.assignmentSha256 !== assignment.assignmentSha256)) throw new Error(REJECTED);
    const { lane, verdict, findings } = record(outcome, ['lane', 'verdict', 'findings']);
    const { stdoutBytes, stderrBytes } = record(workerIO, ['stdoutBytes', 'stderrBytes']);
    if (status !== 'COMPLETED' || modelLaunchAttempted !== true || planSha256 !== GEMMA_SYNTHETIC_PLAN ||
        lane !== 'test-coverage' || verdict !== 'Findings' || findings !== 1 ||
        !byteCount(stdoutBytes, 1) || !byteCount(stderrBytes, 0)) throw new Error(REJECTED);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', Uint8Array.from(bytes));
    return { receiptSha256: Buffer.from(digest).toString('hex'), findings };
  } catch {
    throw new Error(assignment ? 'Select a completed receipt matching this exact Gemma assignment.' : REJECTED);
  }
}

export function createGemmaFixtureStore(userData: string) {
  let journal: ReturnType<typeof openJournal> | undefined;
  const open = () => journal ??= openJournal(join(userData, 'gemma-fixture', 'results.sqlite'));
  function get(): SavedGemmaFixture | null {
    const { revision, state } = open().read();
    if (revision === 0 && state === null) return null;
    const { receiptSha256, findings } = record(state, ['receiptSha256', 'findings']);
    if (revision !== 1 || typeof receiptSha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(receiptSha256) || findings !== 1) throw new Error(REJECTED);
    return { receiptSha256, findings };
  }

  return {
    get,
    async import(path: string, isCurrent: () => boolean): Promise<SavedGemmaFixture> {
      const receipt = await readGemmaReceipt(path);
      if (!isCurrent()) throw new Error('The Gemma receipt import was canceled.');
      const existing = get();
      if (existing?.receiptSha256 === receipt.receiptSha256) return existing;
      if (existing) throw new Error('A Gemma synthetic receipt is already saved.');
      try {
        open().append(0, receipt);
      } catch {
        throw new Error('Could not save the Gemma synthetic receipt.');
      }
      return receipt;
    },
    close() {
      journal?.close();
      journal = undefined;
    },
  };
}
