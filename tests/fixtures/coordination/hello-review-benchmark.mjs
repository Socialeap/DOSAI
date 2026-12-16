// Offline evaluation only. No client, account, file or dispatch authority.
import { createHash } from 'node:crypto';
import { parseStrictJsonBytes } from '../../../src/contracts/strict-json.ts';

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

const fields = ['workflow', 'trial', 'taskSha256', 'elapsedMs', 'interventions', 'forwards',
  'incrementalCents', 'tokens', 'completed', 'quality'];
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000_000;
function requireValid(ok) {
  if (!ok) throw new Error('Incomplete or invalid Hello benchmark.');
}

// Scores supplied by an independent reviewer. This summary cannot authorize
// spending, start a task, grant approval, or establish release readiness.
export function summarizeHelloTrials(bytes) {
  requireValid(Buffer.isBuffer(bytes) && bytes.length <= 4096);
  const records = parseStrictJsonBytes(bytes);
  requireValid(Array.isArray(records) && records.length === 6);
  const workflows = { manual: [], dosai: [] };
  for (const row of records) {
    requireValid(row && Object.getPrototypeOf(row) === Object.prototype &&
      Object.keys(row).length === fields.length && fields.every(key => Object.hasOwn(row, key)) &&
      ['manual', 'dosai'].includes(row.workflow) && row.taskSha256 === taskSha256 &&
      [1, 2, 3].includes(row.trial) && count(row.elapsedMs) && row.elapsedMs > 0 &&
      count(row.interventions) && count(row.forwards) && row.forwards <= row.interventions &&
      count(row.incrementalCents) && (row.tokens === null || count(row.tokens)) &&
      typeof row.completed === 'boolean' && count(row.quality) && row.quality <= 3 &&
      (row.completed || row.quality === 0));
    const group = workflows[row.workflow];
    requireValid(!group.some(entry => entry.trial === row.trial));
    group.push(row);
  }
  function summarize(group) {
    const sum = field => group.reduce((total, row) => total + row[field], 0);
    return {
      completions: sum('completed'), elapsedMs: sum('elapsedMs'), interventions: sum('interventions'),
      forwards: sum('forwards'), incrementalCents: sum('incrementalCents'),
      tokens: group.every(row => row.tokens !== null) ? sum('tokens') : null, quality: sum('quality'),
    };
  }
  const manual = summarize(workflows.manual);
  const dosai = summarize(workflows.dosai);
  const comparable = manual.completions === 3 && dosai.completions === 3;
  return {
    manual, dosai,
    timeReduction: comparable ? 1 - dosai.elapsedMs / manual.elapsedMs : null,
    interventionReduction: comparable && manual.interventions > 0
      ? 1 - dosai.interventions / manual.interventions : null,
    targetsMet: comparable && manual.interventions > 0 &&
      dosai.elapsedMs * 4 <= manual.elapsedMs * 3 && dosai.interventions * 2 <= manual.interventions &&
      dosai.forwards === 0 && dosai.incrementalCents === 0 && manual.incrementalCents === 0 &&
      workflows.dosai.every(row => row.quality > 0 &&
        row.quality >= workflows.manual.find(other => other.trial === row.trial).quality),
  };
}
