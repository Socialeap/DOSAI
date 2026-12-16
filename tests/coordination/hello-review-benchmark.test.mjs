import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeHelloTrials, task, taskSha256 } from '../fixtures/coordination/hello-review-benchmark.mjs';

// Invented measurements exercise the scoring logic only.
function sample() {
  return ['manual', 'dosai'].flatMap(workflow => [1, 2, 3].map(trial => ({
    workflow, trial, taskSha256, elapsedMs: workflow === 'manual' ? 4000 : 3000,
    interventions: workflow === 'manual' ? 4 : 2, forwards: workflow === 'manual' ? 2 : 0,
    incrementalCents: 0, tokens: null, completed: true, quality: 3,
  })));
}
const analyze = rows => summarizeHelloTrials(Buffer.from(JSON.stringify(rows)));

test('bounded Hello packet has reproducible coverage examples and an exact-fit control', () => {
  assert.equal(taskSha256, '6352c1fa79a67e9820a65f3b8f6d6c9c7662da1feacc0e93cca0674a94159f4e');
  assert.ok(Buffer.byteLength(task) <= 768);
  // Local surrogate for the documented behavior. No Hello source is executed.
  const label = (text, limit = 20) => text.length <= limit ? text : text.substring(0, limit - 3) + '...';
  assert.equal(label('abc', 2), '...');
  assert.equal(label('😀abc', 4).isWellFormed(), false);
  assert.equal(label('a'.repeat(20)), 'a'.repeat(20));
});

test('three paired observations meet exact targets without treating unknown tokens as zero', () => {
  const report = analyze(sample().reverse());
  assert.equal(report.targetsMet, true);
  assert.equal(report.timeReduction, 0.25);
  assert.equal(report.interventionReduction, 0.5);
  assert.equal(report.dosai.tokens, null);
  assert.equal(report.dosai.completions, 3);
  assert.equal(report.manual.forwards, 6);
});

test('speed cannot mask failed work, quality loss, message forwarding or a charge', () => {
  for (const change of [{ quality: 2 }, { completed: false, quality: 0 }, { incrementalCents: 1 },
    { elapsedMs: 3001 }, { interventions: 3 }, { forwards: 1 }]) {
    const rows = sample();
    Object.assign(rows[4], change);
    const report = analyze(rows);
    assert.equal(report.targetsMet, false);
    if (change.completed === false) assert.equal(report.timeReduction, null);
  }
  const rows = sample();
  rows.slice(0, 3).forEach(row => { row.interventions = row.forwards = 0; });
  assert.equal(analyze(rows).interventionReduction, null);
  assert.equal(analyze(rows).targetsMet, false);
});

test('duplicate, off-task, malformed or unpriced trials fail closed', () => {
  for (const change of [{ trial: 2 }, { workflow: 'unknown' }, { taskSha256: '0'.repeat(64) },
    { incrementalCents: null }, { incrementalCents: undefined }, { tokens: -1 }, { interventions: 1.5 },
    { completed: 'true' }, { quality: 4 }, { raw: 'forbidden' }]) {
    const rows = sample();
    Object.assign(rows[0], change);
    assert.throws(() => analyze(rows));
  }
  assert.throws(() => analyze(sample().slice(1)));
  assert.throws(() => summarizeHelloTrials(Buffer.alloc(4097)));
  const repeated = JSON.stringify(sample()).replace('"trial":1', '"trial":2,"trial":1');
  assert.throws(() => summarizeHelloTrials(Buffer.from(repeated)));
});
