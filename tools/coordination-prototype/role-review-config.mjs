import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { parseStrictJsonBytes } from '../../src/contracts/strict-json.ts';

const maxConfigBytes = 4_096;
const idPattern = /^[a-z][a-z0-9-]{0,31}$/;

function invalid() {
  return new Error('Invalid role review configuration.');
}

function exactKeys(record, keys) {
  return record !== null && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).length === keys.length && keys.every(key => Object.hasOwn(record, key));
}

export function readRoleReviewConfig(root) {
  const fd = openSync(join(root, 'role-review.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0 ||
        info.nlink !== 1 || info.size < 1 || info.size > maxConfigBytes) throw invalid();
    const bytes = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length !== info.size) throw invalid();
    return bytes.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

export function parseRoleReviewConfig(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > maxConfigBytes) throw invalid();
  let config;
  try {
    config = parseStrictJsonBytes(bytes);
  } catch {
    throw invalid();
  }
  if (!exactKeys(config, ['version', 'profiles', 'assignments']) || ![1, 2].includes(config.version) ||
      !Array.isArray(config.profiles) || config.profiles.length < 2 || config.profiles.length > 8) throw invalid();
  const assignmentKeys = config.version === 2 ? ['lead', 'reviewer', 'coverageReviewer'] : ['lead', 'reviewer'];
  if (!exactKeys(config.assignments, assignmentKeys)) throw invalid();

  const profiles = new Map();
  for (const profile of config.profiles) {
    if (!exactKeys(profile, ['id', 'displayName']) ||
        typeof profile.id !== 'string' || !idPattern.test(profile.id) || profiles.has(profile.id) ||
        typeof profile.displayName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}$/.test(profile.displayName)) {
      throw invalid();
    }
    profiles.set(profile.id, profile.displayName);
  }
  const ids = assignmentKeys.map(key => config.assignments[key]);
  if (new Set(ids).size !== ids.length || ids.some(id => !profiles.has(id))) throw invalid();
  const [lead, review, test] = ids;
  return Object.freeze({
    configurationDigest: createHash('sha256').update(bytes).digest('hex'),
    roles: Object.freeze({ lead, review, ...(test ? { test } : {}) }),
    profileLabels: Object.freeze(Object.fromEntries(ids.map(id => [id, profiles.get(id)]))),
  });
}
