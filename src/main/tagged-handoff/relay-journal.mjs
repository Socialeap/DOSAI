import { closeSync, constants, lstatSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MAX_STATE_BYTES = 65_536;
const BUSY_TIMEOUT_MS = 150;

export function isSqliteBusy(error) {
  // The low byte carries the primary result code, including for extended BUSY codes.
  return error?.code === 'ERR_SQLITE_ERROR' && Number.isInteger(error.errcode) &&
    (error.errcode & 0xff) === 5; // SQLITE_BUSY
}

export function privateDirectory(path) {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    throw new Error('PRIVATE_DIRECTORY_REQUIRED');
  }
}

export function openJournal(file) {
  privateDirectory(dirname(file));
  try {
    closeSync(openSync(file, constants.O_WRONLY | constants.O_CREAT |
      constants.O_EXCL | constants.O_NOFOLLOW, 0o600));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const info = lstatSync(file);
  if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 || (info.mode & 0o077) !== 0) {
    throw new Error('PRIVATE_JOURNAL_REQUIRED');
  }

  // Let SQLite wait within the same statement. The relay never retries a transport effect.
  const db = new DatabaseSync(file, { allowExtension: false, timeout: BUSY_TIMEOUT_MS });
  try {
    db.exec(`
      PRAGMA trusted_schema=OFF;
      PRAGMA journal_mode=DELETE;
      PRAGMA synchronous=EXTRA;
      PRAGMA fullfsync=ON;
      CREATE TABLE IF NOT EXISTS checkpoints (
        revision INTEGER PRIMARY KEY,
        snapshot TEXT NOT NULL CHECK(length(snapshot) <= 65536)
      ) STRICT;
    `);
    const latest = db.prepare('SELECT revision, snapshot FROM checkpoints ORDER BY revision DESC LIMIT 1');
    const atRevision = db.prepare('SELECT revision, snapshot FROM checkpoints WHERE revision = ?');
    const decode = record => record && { revision: record.revision, state: JSON.parse(record.snapshot) };
    const append = db.prepare(`
      INSERT INTO checkpoints (revision, snapshot)
      SELECT ?, ? WHERE COALESCE((SELECT MAX(revision) FROM checkpoints), 0) = ?
    `);
    return Object.freeze({
      read: () => decode(latest.get()) ?? { revision: 0, state: null },
      readAt: revision => decode(atRevision.get(revision)),
      append(previous, state) {
        const bytes = JSON.stringify(state);
        if (Buffer.byteLength(bytes) > MAX_STATE_BYTES) throw new Error('JOURNAL_LIMIT');
        const revision = previous + 1;
        if (append.run(revision, bytes, previous).changes !== 1) throw new Error('STALE_CHECKPOINT');
        return { revision, state };
      },
      close: () => db.close(),
    });
  } catch (error) {
    db.close();
    throw error;
  }
}
