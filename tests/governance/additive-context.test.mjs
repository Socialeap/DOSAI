import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { readPinnedContextSection } from '../../tools/context/context.mjs';

const checkout = fileURLToPath(new URL('../../', import.meta.url));
const cli = 'tools/context/context.mjs';
const catalogPath = 'docs/context/catalog.json';
const samplePath = 'docs/project/readme.md';
const sample = [
  '# Sample', '## Allowed', 'Allowed text.', '### Nested', 'Nested text.', '```md',
  '## Allowed', 'A heading inside a code block.', '```', '   ## Unlisted', 'Outside the selected section.',
].join('\n') + '\n';

function invoke(root, ...args) {
  const result = spawnSync(process.execPath, [join(root, cli), ...args], {
    cwd: tmpdir(), encoding: 'utf8', timeout: 5_000,
  });
  assert.ifError(result.error);
  return result;
}

function rejected(result, code) {
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, `HOLD ${code}\n`);
}

function fixture(t) {
  const scratch = mkdtempSync(join(tmpdir(), 'dosai-context-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const root = join(scratch, 'checkout');
  const write = (relative, text) => {
    const target = join(root, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  };
  const copy = file => {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(checkout, file), target);
  };
  copy(cli);
  copy('src/contracts/strict-json.ts');
  write('package.json', '{"type":"module"}');
  const entries = [];
  function admit(id, path, text, sectionId, heading) {
    write(path, text);
    entries.push({
      id, path, sha256: createHash('sha256').update(text).digest('hex'), summary: 'Synthetic context source.',
      sections: [{ id: sectionId, heading }],
    });
  }
  admit('security', 'SECURITY.md', '# Policy\n## Safety\nSynthetic policy.\n', 'safety', '## Safety');
  admit('live-plan', 'docs/development/live-development-plan.md', [
    '# Plan', '## Phase Rollup', '| Phase | Status |', '| --- | --- |', '| P3 | Held |',
    '## Status History', 'Historical fixture entry.',
  ].join('\n') + '\n', 'phase-rollup', '## Phase Rollup');
  admit('sample', samplePath, sample, 'allowed', '## Allowed');
  const saveCatalog = () => write(catalogPath, JSON.stringify({ version: 1, entries }));
  saveCatalog();
  return { root, scratch, write, entries, saveCatalog };
}

test('the checked-in pack regenerates exactly and lists validated, bounded sections', () => {
  const generated = invoke(checkout, 'pack');
  assert.equal(generated.status, 0, generated.stderr);
  assert.equal(generated.stdout, readFileSync(join(checkout, 'docs/context/pack.md'), 'utf8'));
  assert.ok(generated.stdout.includes(readFileSync(join(checkout, 'SECURITY.md'), 'utf8')));
  assert.doesNotMatch(generated.stdout, /## Status History/);
  const check = invoke(checkout, 'check');
  assert.equal(check.status, 0, check.stderr);
  assert.equal(JSON.parse(check.stdout).status, 'PASS');
  const index = invoke(checkout, 'index');
  assert.equal(index.status, 0, index.stderr);
  assert.ok(JSON.parse(index.stdout).entries.some(entry => entry.id === 'live-plan' && entry.sections.includes('p3')));
});

test('lookup keeps nested text and ignores a duplicate heading inside a fence', t => {
  const { root } = fixture(t);
  const result = invoke(root, 'get', 'sample', 'allowed');
  assert.equal(result.status, 0, result.stderr);
  const { text, sha256 } = JSON.parse(result.stdout);
  const expected = sample.slice(sample.indexOf('## Allowed'), sample.indexOf('   ## Unlisted'));
  assert.equal(text, expected);
  assert.equal(sha256, createHash('sha256').update(sample).digest('hex'));
  const sections = invoke(root, 'sections', 'sample');
  assert.equal(sections.status, 0, sections.stderr);
  assert.deepEqual(JSON.parse(sections.stdout).sections, ['allowed']);
});

test('stale bytes anywhere in a source withhold lookup text and the entire pack', t => {
  const { root, write } = fixture(t);
  write(samplePath, sample + 'Unreviewed change outside the selected section.\n');
  for (const args of [['get', 'sample', 'allowed'], ['sections', 'sample'], ['index'], ['pack'], ['check']]) {
    rejected(invoke(root, ...args), 'SOURCE_STALE');
  }
});

test('a missing catalog source withholds lookup text and the entire pack', t => {
  const { root } = fixture(t);
  rmSync(join(root, samplePath));
  rejected(invoke(root, 'get', 'sample', 'allowed'), 'SOURCE_MISSING');
  rejected(invoke(root, 'pack'), 'SOURCE_MISSING');
});

test('a pinned section fails closed when the source disappears or the catalog retargets it', t => {
  const { root, write, entries, saveCatalog } = fixture(t);
  const scope = {
    id: 'sample',
    section: 'allowed',
    catalogSha256: createHash('sha256').update(readFileSync(join(root, catalogPath))).digest('hex'),
  };
  assert.ok(readPinnedContextSection(scope, root).text.startsWith('## Allowed\n'));

  write(samplePath, sample + 'Unreviewed source change.\n');
  assert.throws(() => readPinnedContextSection(scope, root), { message: 'SOURCE_STALE' });
  rmSync(join(root, samplePath));
  assert.throws(() => readPinnedContextSection(scope, root), { message: 'SOURCE_MISSING' });

  entries[2].path = 'docs/project/replacement.md';
  write(entries[2].path, sample);
  saveCatalog();
  assert.throws(() => readPinnedContextSection(scope, root), { message: 'CATALOG_STALE' });
});

test('unknown selectors and caller-supplied path arguments fail closed', t => {
  const { root } = fixture(t);
  rejected(invoke(root, 'get', 'unlisted', 'allowed'), 'OUT_OF_SCOPE');
  rejected(invoke(root, 'get', 'sample', 'unlisted'), 'OUT_OF_SCOPE');
  rejected(invoke(root, 'get', 'live-plan', 'status-history'), 'OUT_OF_SCOPE');
  rejected(invoke(root, 'get', '../docs/project/readme.md', 'allowed'), 'INVALID_REQUEST');
  rejected(invoke(root, 'get', 'sample', 'allowed', '--root', root), 'INVALID_REQUEST');
});

test('out-of-scope catalog paths are refused before reading a source', t => {
  const { root, entries, saveCatalog } = fixture(t);
  for (const path of ['../outside.md', 'docs/../outside.md', '/outside.md', '.git/config', 'docs/context/pack.md']) {
    entries[2].path = path;
    saveCatalog();
    rejected(invoke(root, 'get', 'sample', 'allowed'), 'OUT_OF_SCOPE');
  }
});

test('duplicate catalog keys fail closed', t => {
  const { root, write } = fixture(t);
  write(catalogPath, '{"version":1,"version":1,"entries":[]}');
  rejected(invoke(root, 'index'), 'CATALOG_INVALID');
});

test('a source file, parent symlink, or hard link cannot widen the lookup scope', async t => {
  for (const kind of ['file', 'parent', 'hard-link']) {
    await t.test(kind, t => {
      const { root, scratch } = fixture(t);
      const outside = join(scratch, 'outside');
      mkdirSync(outside);
      writeFileSync(join(outside, 'readme.md'), sample);
      rmSync(join(root, samplePath));
      if (kind === 'parent') {
        rmSync(join(root, 'docs/project'), { recursive: true });
        symlinkSync(outside, join(root, 'docs/project'));
      } else if (kind === 'file') {
        symlinkSync(join(outside, 'readme.md'), join(root, samplePath));
      } else {
        linkSync(join(outside, 'readme.md'), join(root, samplePath));
      }
      rejected(invoke(root, 'get', 'sample', 'allowed'), 'OUT_OF_SCOPE');
    });
  }
});

test('an ambiguous heading or an oversized section returns no text', t => {
  const { root, write, entries, saveCatalog } = fixture(t);
  for (const [text, code] of [
    [sample + '\n## Allowed\nUnreviewed section.\n', 'SECTION_UNAVAILABLE'],
    ['## Allowed\n' + 'x'.repeat(13 * 1024) + '\n', 'LIMIT_EXCEEDED'],
  ]) {
    write(samplePath, text);
    entries[2].sha256 = createHash('sha256').update(text).digest('hex');
    saveCatalog();
    rejected(invoke(root, 'get', 'sample', 'allowed'), code);
  }
});

test('a missing or edited generated pack fails the freshness check', t => {
  const { root, write } = fixture(t);
  rejected(invoke(root, 'check'), 'SOURCE_MISSING');
  write('docs/context/pack.md', '# Edited generated pack\n');
  rejected(invoke(root, 'check'), 'PACK_STALE');
});
