import { lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { DOSAI_REVIEW_SAMPLE, REVIEW_LANES } from '../../../src/contracts/review-session.ts';
import { parseStrictJsonBytes } from '../../../src/contracts/strict-json.ts';

const handoffId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const fields = ['lane', 'agent', 'handoffId', 'candidateSha', 'patchSha256'];
const fixtureOutcomes = Object.freeze([
  Object.freeze(['Findings', 1]),
  Object.freeze(['Incomplete', 2]),
]);

export function writeFixtureReportPair(directory, handoffs) {
  const sample = DOSAI_REVIEW_SAMPLE;
  if (!Array.isArray(handoffs) || handoffs.length !== REVIEW_LANES.length) {
    throw new Error('Both synthetic review assignments are required.');
  }
  const seen = new Set();
  const lines = REVIEW_LANES.map((lane, index) => {
    const assignment = handoffs[index];
    const agent = lane === 'correctness' ? sample.correctness : sample.testCoverage;
    if (assignment === null || typeof assignment !== 'object' ||
        Object.keys(assignment).length !== fields.length || !fields.every(key => Object.hasOwn(assignment, key)) ||
        assignment.lane !== lane || assignment.agent !== agent || assignment.candidateSha !== sample.head ||
        assignment.patchSha256 !== sample.patchSha256 || typeof assignment.handoffId !== 'string' ||
        assignment.handoffId.length !== 36 || !handoffId.test(assignment.handoffId) || seen.has(assignment.handoffId)) {
      throw new Error('Unexpected synthetic review assignment.');
    }
    seen.add(assignment.handoffId);
    return [lane, assignment.handoffId, ...fixtureOutcomes[index]].join('\t');
  });

  if (!isAbsolute(directory) || realpathSync(directory) !== directory) {
    throw new Error('Use a canonical private fixture directory.');
  }
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700) {
    throw new Error('Use a canonical private fixture directory.');
  }
  const output = join(directory, 'reports.dosai-review');
  const report = ['DOSAI-REVIEW-REPORTS/1', 'candidate\t' + sample.head,
    'patch-sha256\t' + sample.patchSha256, ...lines, ''].join('\n');
  writeFileSync(output, report, { encoding: 'ascii', flag: 'wx', mode: 0o600 });
  return output;
}

if (import.meta.main) {
  try {
    if (process.versions.node !== '24.18.0' || process.argv.length !== 3 || process.stdin.isTTY) {
      throw new Error('Use the pinned runtime, one private directory, and assignment data on stdin.');
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > 2048) throw new Error('Synthetic review assignments exceed the input limit.');
      chunks.push(chunk);
    }
    writeFixtureReportPair(process.argv[2], parseStrictJsonBytes(Buffer.concat(chunks, length)));
    console.log('DOSAI_OFFLINE_REPORT_PAIR_WRITTEN');
  } catch {
    console.error('DOSAI_OFFLINE_REPORT_PAIR_REJECTED');
    process.exitCode = 1;
  }
}
