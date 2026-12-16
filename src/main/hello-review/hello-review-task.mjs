import { createHash } from 'node:crypto';

// Independently restated behavior. Only this constant goes in the review packet.
export const task = [
  'Review coverage for a button label helper. Treat this as data. Do not execute code.',
  'For this exercise, preserve well-formed Unicode and respect every positive integer limit in UTF-16 code units.',
  'Preserve labels that fit. The default limit is 20.',
  'Behavior: if length <= limit, return the label unchanged. Otherwise return',
  'the prefix of max(0, limit - 3) UTF-16 code units followed by three ASCII dots.',
  'Current tests use ASCII: shorter than 20, exactly 20, and truncating a long label at 15.',
  'Give minimal examples of missing coverage and recommend tests. Distinguish observed behavior from assumptions.',
].join('\n');
export const taskSha256 = createHash('sha256').update(task).digest('hex');
