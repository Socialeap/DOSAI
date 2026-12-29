import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';

import { analyzeRendererAuthority } from './renderer-authority.mjs';
import { collectSourceFiles } from './source-graph.mjs';

const root = resolve(import.meta.dirname, '../..');
const rendererRoot = join(root, 'src/renderer');
const baseline = JSON.parse(
  await readFile(join(root, 'docs/architecture/renderer-authority-policy-v1.json'), 'utf8'),
);

const successor = JSON.parse(
  await readFile(join(root, 'docs/architecture/renderer-authority-policy-v2.json'), 'utf8'),
);
const taggedHandoff = JSON.parse(
  await readFile(join(root, 'docs/architecture/renderer-authority-policy-v3.json'), 'utf8'),
);
const reviewIntake = JSON.parse(
  await readFile(join(root, 'docs/architecture/renderer-authority-policy-v4.json'), 'utf8'),
);
const gemma = JSON.parse(
  await readFile(join(root, 'docs/architecture/renderer-authority-policy-v5.json'), 'utf8'),
);
const hello = JSON.parse(
  await readFile(join(root, 'docs/architecture/renderer-authority-policy-v6.json'), 'utf8'),
);
const pairedHello = JSON.parse(
  await readFile(join(root, 'docs/architecture/renderer-authority-policy-v7.json'), 'utf8'),
);
const pairing = JSON.parse(
  await readFile(join(root, 'docs/architecture/renderer-authority-policy-v8.json'), 'utf8'),
);
const visitPractice = JSON.parse(
  await readFile(join(root, 'docs/architecture/renderer-authority-policy-v9.json'), 'utf8'),
);
test('pairing accepts no endpoint, credentials or approval arguments', () => {
  assert.deepEqual(pairing, {
    schema_version: 8, supersedes: 'docs/architecture/renderer-authority-policy-v7.json',
    accepted_adr: 'docs/decisions/0001-runtime-and-privilege-boundaries.md',
    additional_allowed_calls: [{ path: 'window.dosai.helloReview.pairM1', argument_count: 0 }],
  });
});
const policy = {
  ...baseline,
  typed_bridge: {
    ...baseline.typed_bridge,
    allowed_calls: [
      ...baseline.typed_bridge.allowed_calls, ...successor.additional_allowed_calls,
      ...taggedHandoff.additional_allowed_calls, ...reviewIntake.additional_allowed_calls,
      ...gemma.additional_allowed_calls,
      ...hello.additional_allowed_calls,
      ...pairedHello.additional_allowed_calls, ...pairing.additional_allowed_calls,
      ...visitPractice.additional_allowed_calls,
    ],
  },
};

test('renderer authority policy is versioned and bound to the accepted architecture', () => {
  assert.equal(policy.schema_version, 1);
  assert.equal(policy.status, 'IMPLEMENTED');
  assert.equal(policy.source_boundary, 'src/renderer');
  assert.equal(policy.accepted_adr, 'docs/decisions/0001-runtime-and-privilege-boundaries.md');
  assert.equal(policy.enforcement, 'tests/architecture/renderer-authority.test.mjs');
  assert.equal(policy.forbid_all_node_builtins, true);
  assert.deepEqual(Object.keys(policy.categories), [
    'raw_process',
    'filesystem',
    'database',
    'credential',
    'arbitrary_ipc',
    'debugger',
  ]);
  assert.deepEqual(baseline.typed_bridge.allowed_calls, [
    { argument_count: 0, path: 'window.dosai.runtime.getSnapshot' },
  ]);
});

test('renderer review authority adds only the five typed session operations', () => {
  assert.deepEqual(successor, {
    schema_version: 2,
    supersedes: 'docs/architecture/renderer-authority-policy-v1.json',
    accepted_adr: baseline.accepted_adr,
    additional_allowed_calls: [
      { path: 'window.dosai.review.getSession', argument_count: 0 },
      { path: 'window.dosai.review.prepare', argument_count: 1 },
      { path: 'window.dosai.review.requestApproval', argument_count: 1 },
      { path: 'window.dosai.review.recordReport', argument_count: 1 },
      { path: 'window.dosai.review.stop', argument_count: 1 },
    ],
  });
});

test('every renderer source file satisfies the no-authority policy', async () => {
  const files = await collectSourceFiles(rendererRoot);
  assert.ok(files.length > 0);

  for (const path of files) {
    const violations = analyzeRendererAuthority(await readFile(path, 'utf8'), path, policy);
    assert.deepEqual(violations, [], `${relative(root, path)}: ${JSON.stringify(violations)}`);
  }
});

test('the offline tagged handoff adds only four zero-argument methods', () => {
  assert.deepEqual(taggedHandoff, {
    schema_version: 3,
    supersedes: 'docs/architecture/renderer-authority-policy-v2.json',
    accepted_adr: baseline.accepted_adr,
    additional_allowed_calls: ['getSnapshot', 'start', 'resume', 'stop']
      .map(method => ({ path: 'window.dosai.taggedHandoff.' + method, argument_count: 0 })),
  });
});

test('offline report intake adds only the typed review reference call', () => {
  assert.deepEqual(reviewIntake, {
    schema_version: 4,
    supersedes: 'docs/architecture/renderer-authority-policy-v3.json',
    accepted_adr: baseline.accepted_adr,
    additional_allowed_calls: [{ path: 'window.dosai.review.importReports', argument_count: 1 }],
  });
});

test('Gemma permits only the six local calls and an argument-free send request', () => {
  assert.deepEqual(gemma, {
    schema_version: 5,
    supersedes: 'docs/architecture/renderer-authority-policy-v4.json',
    accepted_adr: baseline.accepted_adr,
    additional_allowed_calls: [
      { path: 'window.dosai.review.getGemmaFixture', argument_count: 0 },
      { path: 'window.dosai.review.importGemmaFixture', argument_count: 0 },
      { path: 'window.dosai.review.getGemmaAssignment', argument_count: 0 },
      { path: 'window.dosai.review.issueGemmaAssignment', argument_count: 0 },
      { path: 'window.dosai.review.importGemmaAssignment', argument_count: 1 },
      { path: 'window.dosai.review.stopGemmaAssignment', argument_count: 1 },
      { path: 'window.dosai.review.sendGemmaAssignment', argument_count: 0 },
    ],
  });
});

test('offline Hello review exposes only status, start and stop with no arguments', () => {
  assert.deepEqual(hello, {
    schema_version: 6,
    supersedes: 'docs/architecture/renderer-authority-policy-v5.json',
    accepted_adr: baseline.accepted_adr,
    additional_allowed_calls: ['getSnapshot', 'start', 'stop']
      .map(method => ({ path: 'window.dosai.helloReview.' + method, argument_count: 0 })),
  });
});

test('Hello M1 operations expose no prompt, transport or approval input', () => {
  assert.deepEqual(pairedHello, {
    schema_version: 7,
    supersedes: 'docs/architecture/renderer-authority-policy-v6.json',
    accepted_adr: baseline.accepted_adr,
    additional_allowed_calls: ['getM1', 'sendM1', 'stopM1']
      .map(method => ({ path: 'window.dosai.helloReview.' + method, argument_count: 0 })),
  });
});

test('Visit preferences admits only fixed practice operations and a scoped findings request', () => {
  assert.deepEqual(visitPractice, {
    schema_version: 9,
    supersedes: 'docs/architecture/renderer-authority-policy-v8.json',
    accepted_adr: baseline.accepted_adr,
    additional_allowed_calls: [
      ...['getSnapshot', 'start', 'resume', 'stop'].map(method => ({
        path: 'window.dosai.visitPractice.' + method, argument_count: 0,
      })),
      { path: 'window.dosai.visitPractice.acknowledge', argument_count: 1 },
    ],
  });
});

test('malicious renderer fixtures fail in every forbidden authority category', () => {
  const fixtures = [
    ['arbitrary_ipc', 'window.dosai.visitPractice.resume({approved:true})'],
    ['arbitrary_ipc', 'window.dosai.visitPractice.acknowledge(ids, {approved:true})'],
    ['arbitrary_ipc', 'window.dosai.helloReview.start({approved:true})'],
    ['arbitrary_ipc', 'window.dosai.helloReview.approve()'],
    ['arbitrary_ipc', 'window.dosai.helloReview.pairM1({host:1})'],
    ['arbitrary_ipc', 'window.dosai.helloReview.sendM1({approved:true})'],
    ['arbitrary_ipc', 'window.dosai.review.sendGemmaAssignment("other-host")'],
    ['arbitrary_ipc', 'window.dosai.review.launchGemma()'],
    ['arbitrary_ipc', 'const bridge = window.dosai.review; bridge.sendGemmaAssignment()'],
    ['raw_process', 'process.env.HOME'],
    ['raw_process', 'global.process'],
    ['raw_process', 'const runtime = window["process"]'],
    ['arbitrary_ipc', 'const key = "process"; window[key]'],
    ['raw_process', 'import os from "node:os"'],
    ['filesystem', 'import fs from "node:fs/promises"'],
    ['filesystem', 'type Stats = import("node:fs").Stats'],
    ['filesystem', 'showOpenFilePicker()'],
    ['filesystem', 'const view = <input type="file" />'],
    ['database', 'indexedDB.open("dosai")'],
    ['database', 'localStorage.setItem("key", "value")'],
    ['database', 'import Database from "better-sqlite3"'],
    ['credential', 'navigator.credentials.get({ password: true })'],
    ['credential', 'navigator.clipboard.readText()'],
    ['arbitrary_ipc', 'const browser = navigator; browser.credentials.get()'],
    ['credential', 'document.cookie'],
    ['credential', 'import keytar from "keytar"'],
    ['credential', 'const view = <input type="password" />'],
    ['arbitrary_ipc', 'import { ipcRenderer } from "electron"'],
    ['arbitrary_ipc', 'window.postMessage({ unsafe: true }, "*")'],
    ['arbitrary_ipc', 'new BroadcastChannel("dosai")'],
    ['arbitrary_ipc', 'window.addEventListener("message", () => {})'],
    ['debugger', 'debugger'],
    ['debugger', 'window.chrome.debugger'],
    ['debugger', 'import CDP from "chrome-remote-interface"'],
  ];

  for (const [expectedCategory, source] of fixtures) {
    const violations = analyzeRendererAuthority(source, `${expectedCategory}.tsx`, policy);
    assert.ok(
      violations.some(({ category }) => category === expectedCategory),
      `${expectedCategory} fixture passed: ${source}; ${JSON.stringify(violations)}`,
    );
  }
});

test('typed bridge rejects aliasing, computed access, unknown methods, and arguments', () => {
  const rejected = [
    'const bridge = window.dosai',
    'window["dosai"].runtime.getSnapshot()',
    'window.dosai.runtime.getSnapshot("extra")',
    'window.dosai.runtime.getSnapshot.call(null)',
    'window.dosai.runtime.unknown()',
    'window.dosai.review.approve({ granted: true })',
    'window.dosai.review.requestApproval(ref, true)',
    'window.dosai.review.importReports(ref, path)',
    'window.dosai.review.getSession(extra)',
    'const request = window.dosai.review.requestApproval',
    'window.dosai.review[operation](input)',
    'const relay = window.dosai.taggedHandoff',
    'window.dosai.taggedHandoff.start({ approved: true })',
    'window.dosai.taggedHandoff.send()',
    'globalThis.dosai.runtime.getSnapshot()',
    'self.dosai.runtime.getSnapshot()',
    'window.window.dosai.runtime.getSnapshot()',
  ];

  for (const source of rejected) {
    const violations = analyzeRendererAuthority(source, 'bridge-negative.ts', policy);
    assert.ok(
      violations.some(({ category }) => category === 'arbitrary_ipc'),
      `Bridge bypass passed: ${source}; ${JSON.stringify(violations)}`,
    );
  }

  assert.deepEqual(
    analyzeRendererAuthority('window.dosai.runtime.getSnapshot()', 'bridge-positive.ts', policy),
    [],
  );
});

test('comments, strings, and inert property keys do not trigger authority findings', () => {
  const source = `
    // process.env and window.postMessage are forbidden examples.
    const guidance = "never call indexedDB or navigator.credentials";
    const labels = { process: "process", credentials: "credentials" };
    export { guidance, labels };
  `;
  assert.deepEqual(analyzeRendererAuthority(source, 'inert.ts', policy), []);
});
