import { constants, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { REVIEW_LANES } from '../../contracts/review-session.ts';

const MAX_BYTES = 1024;
const HANDOFF = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const COUNT = /^(?:0|[1-9][0-9]?)$/;
const REJECTED = 'The local report file is invalid or could not be read.';

function decodeReports(bytes: Buffer) {
  const text = bytes.toString('latin1').replaceAll('\r\n', '\n');
  if (/[^\t\n\x20-\x7e]/.test(text)) throw new Error(REJECTED);
  const lines = text.replace(/\n$/, '').split('\n');
  const [header, candidate, patch] = lines;
  const candidateSha = /^candidate\t([0-9a-f]{40})$/.exec(candidate ?? '')?.[1];
  const patchSha256 = /^patch-sha256\t([0-9a-f]{64})$/.exec(patch ?? '')?.[1];
  if (lines.length !== 5 || header !== 'DOSAI-REVIEW-REPORTS/1' || !candidateSha || !patchSha256) {
    throw new Error(REJECTED);
  }
  const reports = REVIEW_LANES.map((lane, index) => {
    const [label, handoffId, verdict, count, extra] = lines[index + 3]?.split('\t') ?? [];
    if (label !== lane || !handoffId || !HANDOFF.test(handoffId) || !count || !COUNT.test(count) ||
        !verdict || extra !== undefined) throw new Error(REJECTED);
    return { lane, handoffId, verdict, findings: Number(count), candidateSha };
  });
  return { patchSha256, reports };
}

export async function readLocalReviewFile(path: string, extension: '.dosai-review' | '.json') {
  try {
    if (!isAbsolute(path) || !path.endsWith(extension)) throw new Error(REJECTED);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await file.stat({ bigint: true });
      if (!before.isFile() || before.nlink !== 1n || before.size < 1n || before.size > MAX_BYTES) {
        throw new Error(REJECTED);
      }
      const bytes = Buffer.alloc(Number(before.size));
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      const after = await file.stat({ bigint: true });
      if (bytesRead !== bytes.length || after.size !== before.size || after.nlink !== before.nlink ||
          after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) throw new Error(REJECTED);
      return bytes;
    } finally {
      await file.close();
    }
  } catch {
    throw new Error(REJECTED);
  }
}

export async function readReviewReports(path: string) {
  return decodeReports(await readLocalReviewFile(path, '.dosai-review'));
}
