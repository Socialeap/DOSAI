import { closeSync, lstatSync, openSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const applicationId = 0x44534852;
const reservationSchema = `CREATE TABLE disposition (
  slot INTEGER PRIMARY KEY CHECK(slot = 1),
  state TEXT NOT NULL CHECK(state IN ('reserved', 'stopped')),
  plan_digest TEXT,
  CHECK((state = 'reserved' AND plan_digest IS NOT NULL AND length(plan_digest) = 64)
    OR (state = 'stopped' AND plan_digest IS NULL))
) STRICT`;

function privateFile(info) {
  return info.isFile() && info.nlink === 1 && info.uid === process.getuid() && (info.mode & 0o077) === 0;
}

// One disposable, no-effect pilot per directory. Reopening never initializes
// a missing or unreadable database and never changes a terminal disposition.
export function openHydrogenReservationFixture(directory, { initialize = false } = {}) {
  if (typeof directory !== 'string' || resolve(directory) !== directory || realpathSync(directory) !== directory) {
    throw new Error('Use a canonical private Hydrogen fixture directory.');
  }
  const dir = lstatSync(directory);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077) !== 0) {
    throw new Error('Use an owner-only Hydrogen fixture directory.');
  }
  const path = join(directory, 'hydrogen-offline-reservation.sqlite');
  if (initialize) closeSync(openSync(path, 'wx', 0o600));
  if (!privateFile(lstatSync(path))) throw new Error('Hydrogen fixture database custody rejected.');

  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=1500; PRAGMA trusted_schema=OFF;');
    const observedId = db.prepare('PRAGMA application_id').get().application_id;
    const schemas = db.prepare('SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL').all();
    if (initialize ? observedId !== 0 || schemas.length !== 0 :
      observedId !== applicationId || schemas.length !== 1 || schemas[0].sql !== reservationSchema) {
      throw new Error('Hydrogen fixture database identity rejected.');
    }
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA; PRAGMA fullfsync=ON;');
    if (db.prepare('PRAGMA journal_mode').get().journal_mode !== 'delete' ||
        db.prepare('PRAGMA synchronous').get().synchronous !== 3 ||
        db.prepare('PRAGMA fullfsync').get().fullfsync !== 1) {
      throw new Error('Hydrogen fixture database durability settings rejected.');
    }
    if (initialize) {
      db.exec('BEGIN IMMEDIATE; ' + reservationSchema + '; PRAGMA application_id=' + applicationId + '; COMMIT;');
    }

    const writeOnce = db.prepare('INSERT INTO disposition VALUES (1, ?, ?) ON CONFLICT(slot) DO NOTHING');
    return Object.freeze({
      reserve(planDigest) {
        if (typeof planDigest !== 'string' || !/^[a-f0-9]{64}$/.test(planDigest)) {
          throw new Error('Invalid Hydrogen fixture plan digest.');
        }
        // The single write statement commits before acknowledging reservation.
        return writeOnce.run('reserved', planDigest).changes === 1;
      },
      stop() { writeOnce.run('stopped', null); },
      close() { db.close(); },
    });
  } catch (error) {
    db.close();
    throw error;
  }
}
