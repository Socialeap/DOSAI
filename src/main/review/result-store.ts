import { join } from 'node:path';
import { openJournal } from '../tagged-handoff/relay-journal.mjs';
import { ReviewResultConflict, validateSavedReviewResult, type ReviewResultStore } from './session-engine.ts';

export function createReviewResultStore(userData: string): ReviewResultStore & { close(): void } {
  let journal: ReturnType<typeof openJournal> | undefined;
  const open = () => journal ??= openJournal(join(userData, 'manual-review', 'results.sqlite'));

  return {
    read() {
      const { revision, state } = open().read();
      return { revision, result: revision === 0 && state === null ? null : validateSavedReviewResult(state) };
    },
    save(revision, result) {
      try {
        return open().append(revision, validateSavedReviewResult(result)).revision;
      } catch (cause) {
        if (cause instanceof Error && cause.message === 'STALE_CHECKPOINT') {
          throw new ReviewResultConflict('This result could not be saved because a newer review result exists.', { cause });
        }
        throw new Error('This manual review result could not be saved on this Mac.', { cause });
      }
    },
    close() {
      journal?.close();
      journal = undefined;
    },
  };
}
