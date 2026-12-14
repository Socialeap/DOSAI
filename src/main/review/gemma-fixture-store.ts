import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { SavedGemmaFixture } from '../../contracts/review-session.ts';
import { parseStrictJsonBytes } from '../../contracts/strict-json.ts';
import { openJournal } from '../tagged-handoff/relay-journal.mjs';
import { readLocalReviewFile } from './report-intake.ts';

// This historical pin identifies the standalone first-or-zero v3 rehearsal.
const PLAN = 'e44c88dd4b423f064a719f2352b15c9d1d363d61d2e92ff99ae05a4450c92f0e';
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

async function readReceipt(path: string): Promise<SavedGemmaFixture> {
  try {
    const bytes = await readLocalReviewFile(path, '.json');
    const { status, modelLaunchAttempted, planSha256, outcome, workerIO } = record(
      parseStrictJsonBytes(bytes), ['status', 'modelLaunchAttempted', 'planSha256', 'outcome', 'workerIO'],
    );
    const { lane, verdict, findings } = record(outcome, ['lane', 'verdict', 'findings']);
    const { stdoutBytes, stderrBytes } = record(workerIO, ['stdoutBytes', 'stderrBytes']);
    if (status !== 'COMPLETED' || modelLaunchAttempted !== true || planSha256 !== PLAN ||
        lane !== 'test-coverage' || verdict !== 'Findings' || findings !== 1 ||
        !byteCount(stdoutBytes, 1) || !byteCount(stderrBytes, 0)) throw new Error(REJECTED);
    return { receiptSha256: createHash('sha256').update(bytes).digest('hex'), findings };
  } catch {
    throw new Error(REJECTED);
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
      const receipt = await readReceipt(path);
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
