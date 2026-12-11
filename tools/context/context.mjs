import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStrictJsonBytes } from '../../src/contracts/strict-json.ts';

const catalogPath = 'docs/context/catalog.json';
const packPath = 'docs/context/pack.md';
const checkoutRoot = fileURLToPath(new URL('../../', import.meta.url));
const maxCatalogBytes = 32 * 1024;
const maxSourceBytes = 256 * 1024;
const maxOutputBytes = 12 * 1024;
const rootSources = new Set(['AGENTS.md', 'SECURITY.md']);
const identifier = /^[a-z][a-z0-9-]{0,63}$/;
const digestPattern = /^[0-9a-f]{64}$/;
const sourcePattern = /^docs\/(?:[a-z0-9][a-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const headingPattern = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;
const decoder = new TextDecoder('utf-8', { fatal: true });

class ContextError extends Error {}

function hold(code) {
  throw new ContextError(code);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readBounded(root, relativePath, limit) {
  const path = join(root, relativePath);
  try {
    const expected = lstatSync(path);
    if (!expected.isFile() || expected.nlink !== 1 || realpathSync(path) !== path) {
      hold('OUT_OF_SCOPE');
    }
    const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(descriptor);
      if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino ||
          opened.nlink !== 1 || realpathSync(path) !== path) {
        hold('OUT_OF_SCOPE');
      }
      if (opened.size > limit) hold('LIMIT_EXCEEDED');
      const bytes = Buffer.alloc(opened.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const count = readSync(descriptor, bytes, length, bytes.length - length, null);
        if (count === 0) break;
        length += count;
      }
      if (length !== opened.size) hold('SOURCE_STALE');
      return bytes.subarray(0, length);
    } finally {
      closeSync(descriptor);
    }
  } catch (error) {
    if (error instanceof ContextError) throw error;
    if (error.code === 'ENOENT') hold('SOURCE_MISSING');
    if (error.code === 'ELOOP' || error.code === 'ENOTDIR') hold('OUT_OF_SCOPE');
    hold('SOURCE_UNAVAILABLE');
  }
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function loadCatalog(root, expectedCatalogSha256) {
  const bytes = readBounded(root, catalogPath, maxCatalogBytes);
  const catalogSha256 = sha256(bytes);
  if (expectedCatalogSha256 !== undefined && catalogSha256 !== expectedCatalogSha256) hold('CATALOG_STALE');
  let catalog;
  try {
    catalog = parseStrictJsonBytes(bytes);
  } catch {
    hold('CATALOG_INVALID');
  }
  if (!exactKeys(catalog, ['version', 'entries']) || catalog.version !== 1 ||
      !Array.isArray(catalog.entries) || catalog.entries.length < 1 || catalog.entries.length > 32) {
    hold('CATALOG_INVALID');
  }
  const entries = new Map();
  const paths = new Set();
  for (const entry of catalog.entries) {
    if (!exactKeys(entry, ['id', 'path', 'sha256', 'summary', 'sections']) ||
        typeof entry.id !== 'string' || !identifier.test(entry.id) || entries.has(entry.id) ||
        typeof entry.path !== 'string' || typeof entry.sha256 !== 'string' || !digestPattern.test(entry.sha256) ||
        typeof entry.summary !== 'string' || !/^[ -~]{1,140}$/.test(entry.summary) ||
        !Array.isArray(entry.sections) || entry.sections.length < 1 || entry.sections.length > 24) {
      hold('CATALOG_INVALID');
    }
    if ((!rootSources.has(entry.path) && !sourcePattern.test(entry.path)) ||
        entry.path.startsWith('docs/context/')) hold('OUT_OF_SCOPE');
    const pathKey = entry.path.toLowerCase();
    if (paths.has(pathKey)) hold('CATALOG_INVALID');
    const sections = new Map();
    for (const section of entry.sections) {
      if (!exactKeys(section, ['id', 'heading']) || typeof section.id !== 'string' ||
          !identifier.test(section.id) || sections.has(section.id) ||
          typeof section.heading !== 'string' || !/^[ -~]{1,200}$/.test(section.heading) ||
          !headingPattern.test(section.heading)) hold('CATALOG_INVALID');
      sections.set(section.id, section.heading);
    }
    entries.set(entry.id, { ...entry, sections });
    paths.add(pathKey);
  }
  return { entries, catalogSha256 };
}

// The catalog lists exact ATX headings observed outside fenced code blocks.
// The next heading of the same or a higher level ends a section.
function readSections(text) {
  const headings = [];
  const lines = text.split('\n');
  let fence = '';
  for (const [index, line] of lines.entries()) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker?.[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = '';
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const heading = line.match(headingPattern);
    if (heading) headings.push({ index, level: heading[1].length, text: line });
  }
  return { headings, lines };
}

function selectSection(document, heading) {
  const { headings, lines } = document;
  const matches = headings.filter(item => item.text === heading);
  if (matches.length !== 1) hold('SECTION_UNAVAILABLE');
  const start = matches[0];
  const end = headings.find(item => item.index > start.index && item.level <= start.level);
  const text = lines.slice(start.index, end?.index).join('\n') + (end ? '\n' : '');
  if (Buffer.byteLength(text) > maxOutputBytes) hold('LIMIT_EXCEEDED');
  return text;
}

function openContext(root, expectedCatalogSha256) {
  const canonicalRoot = realpathSync(root);
  const { entries, catalogSha256 } = loadCatalog(canonicalRoot, expectedCatalogSha256);

  function source(entry) {
    const bytes = readBounded(canonicalRoot, entry.path, maxSourceBytes);
    if (sha256(bytes) !== entry.sha256) hold('SOURCE_STALE');
    try {
      return decoder.decode(bytes);
    } catch {
      hold('SOURCE_INVALID');
    }
  }

  function resolve(id) {
    const entry = entries.get(id);
    if (!entry) hold('OUT_OF_SCOPE');
    return entry;
  }

  function describe(entry, text) {
    const document = readSections(text);
    for (const heading of entry.sections.values()) selectSection(document, heading);
    return {
      id: entry.id, path: entry.path, sha256: entry.sha256, summary: entry.summary,
      sections: Array.from(entry.sections.keys()),
    };
  }

  function inspect() {
    return Array.from(entries.values(), entry => {
      const text = source(entry);
      return { description: describe(entry, text), text };
    });
  }

  function pack() {
    const complete = inspect();
    const security = complete.find(({ description }) => description.id === 'security');
    const plan = complete.find(({ description }) => description.id === 'live-plan');
    if (security?.description.path !== 'SECURITY.md' ||
        plan?.description.path !== 'docs/development/live-development-plan.md') hold('CATALOG_INVALID');
    const phaseHeading = entries.get('live-plan').sections.get('phase-rollup');
    const phaseLines = selectSection(readSections(plan.text), phaseHeading).split('\n');
    const tableStart = phaseLines.findIndex(line => line.startsWith('| Phase |'));
    if (tableStart < 0) hold('SECTION_UNAVAILABLE');
    const tableEnd = phaseLines.findIndex((line, index) => index > tableStart && !line.startsWith('|'));
    const phaseTable = phaseLines.slice(tableStart, tableEnd < 0 ? undefined : tableEnd).join('\n');
    const links = complete.map(({ description }) => {
      const relative = posix.relative('docs/context', description.path);
      return `- [\`${description.id}\`](${relative}) — ${description.summary}`;
    });
    const rendered = [
      '# DOSAI context pack',
      `<!-- Generated from catalog SHA-256 ${catalogSha256}. -->`,
      'This optional navigation aid follows the existing [initialization order](../../AGENTS.md). ' +
        'Use the linked governing sources for decisions.',
      '## Security policy verbatim',
      security.text,
      '## Phase status from the live plan',
      phaseTable,
      '## Context lookup',
      'Use `pnpm context:index` to list the reviewed sections and `pnpm context:get <id> <section>` to read one.',
      links.join('\n'),
    ].join('\n\n') + '\n';
    if (Buffer.byteLength(rendered) > maxOutputBytes) hold('LIMIT_EXCEEDED');
    return rendered;
  }

  return {
    index: () => ({ catalogSha256, entries: inspect().map(({ description }) => description) }),
    sections: id => {
      const entry = resolve(id);
      return describe(entry, source(entry));
    },
    get: (id, section) => {
      const entry = resolve(id);
      if (!entry.sections.has(section)) hold('OUT_OF_SCOPE');
      const text = selectSection(readSections(source(entry)), entry.sections.get(section));
      return { id, section, path: entry.path, sha256: entry.sha256, text };
    },
    pack,
    check: () => {
      const expected = Buffer.from(pack());
      if (!readBounded(canonicalRoot, packPath, maxOutputBytes).equals(expected)) hold('PACK_STALE');
      return { status: 'PASS', catalogSha256 };
    },
  };
}

export function readPinnedContextSection({ id, section, catalogSha256 }, root = checkoutRoot) {
  if (typeof catalogSha256 !== 'string' || !digestPattern.test(catalogSha256)) hold('INVALID_REQUEST');
  return openContext(root, catalogSha256).get(id, section);
}

const commands = new Map([['index', 0], ['sections', 1], ['get', 2], ['pack', 0], ['check', 0]]);

if (import.meta.main) {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (commands.get(command) !== args.length || args.some(arg => !identifier.test(arg))) hold('INVALID_REQUEST');
    const context = openContext(checkoutRoot);
    const result = context[command](...args);
    process.stdout.write(typeof result === 'string' ? result : JSON.stringify(result) + '\n');
  } catch (error) {
    process.stderr.write(`HOLD ${error instanceof ContextError ? error.message : 'CONTEXT_UNAVAILABLE'}\n`);
    process.exitCode = 2;
  }
}
