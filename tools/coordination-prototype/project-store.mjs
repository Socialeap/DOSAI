import { closeSync, lstatSync, openSync, realpathSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { addDelivery, createInbox, readInbox } from './lead-inbox.mjs';
import { parseRoleReviewConfig } from './role-review-config.mjs';
import './session.js';

const { defaultRoles, isRoleMap, names, tasks } = globalThis.dosaiCoordinationPrototype;
const nextState = { assignment: 'assigned', progress: 'reviewing', result: 'complete' };
const priorStates = {
  assignment: ['pending'], progress: ['assigned', 'reviewing'], result: ['reviewing'],
};
const maxEvents = 64;
const contextId = /^[a-z][a-z0-9-]{0,63}$/;
const sha256 = /^[0-9a-f]{64}$/;

function validContext({ id, section, sourceSha256, catalogSha256 }) {
  return [id, section].every(value => typeof value === 'string' && contextId.test(value)) &&
    [sourceSha256, catalogSha256].every(value => typeof value === 'string' && sha256.test(value));
}

function taskState(events, id) {
  const latest = events.findLast(event => event.task === id);
  return {
    status: latest ? nextState[latest.type] : 'pending',
    revision: latest?.sequence ?? 0,
    note: latest?.text ?? '',
  };
}

export function openProject(path, { mode = 'demo', roleConfig } = {}) {
  const applicationIds = {
    demo: 0x444f5341, 'managed-review': 0x44535231, 'antigravity-review': 0x44535232,
    'local-mcp-review': 0x44535233, 'role-review': 0x44535234,
  };
  if (typeof mode !== 'string' || !Object.hasOwn(applicationIds, mode)) throw new Error('Unknown coordination mode.');
  if (mode !== 'role-review' && roleConfig !== undefined) throw new Error('Unexpected role review configuration.');
  const roleReview = mode === 'role-review' ? parseRoleReviewConfig(roleConfig) : undefined;
  const paired = Boolean(roleReview?.roles.test);
  // Each reviewed fixture uses its own database identity.
  const applicationId = paired ? 0x44535235 : applicationIds[mode];
  const taskIds = mode === 'demo' || paired ? Object.keys(tasks) : ['review'];
  const receiptKey = paired ? 'task' : 'singleton';
  const scopeColumn = roleReview ? 'configuration_digest' : 'tester';
  const defaultTeam = roleReview?.roles ?? defaultRoles;
  const db = new DatabaseSync(path);
  let schemaVersion;
  let execution;
  let writeBusy = false;

  function identified() {
    const version = db.prepare('PRAGMA application_id').get().application_id;
    if (version === applicationId) return true;
    if (version !== 0 || db.prepare('SELECT name FROM sqlite_master LIMIT 1').get()) {
      throw new Error('Unexpected coordination database.');
    }
    return false;
  }

  try {
    db.exec('PRAGMA busy_timeout=1500; PRAGMA trusted_schema=OFF;');
    const initialized = identified();
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA; PRAGMA fullfsync=ON;');
    if (!initialized) transaction('BEGIN IMMEDIATE', () => {
      if (identified()) return;
      db.exec(`CREATE TABLE team (
          id INTEGER PRIMARY KEY CHECK(id = 1),
          lead TEXT NOT NULL, reviewer TEXT NOT NULL, ${scopeColumn} TEXT NOT NULL,
          ${paired ? 'session_id TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))), inbox_flight TEXT,' : ''}
          stopped INTEGER NOT NULL DEFAULT 0 CHECK(stopped IN (0, 1))
        ) STRICT;
        CREATE TABLE event (
          sequence INTEGER PRIMARY KEY,
          task TEXT NOT NULL CHECK(task IN ('review', 'test')),
          type TEXT NOT NULL CHECK(type IN ('assignment', 'progress', 'result')),
          actor TEXT NOT NULL,
          note TEXT NOT NULL CHECK(length(note) BETWEEN 1 AND 160)
        ) STRICT;
        PRAGMA application_id=${applicationId};`);
      if (roleReview) {
        const keyDefinition = paired ? "task TEXT PRIMARY KEY CHECK(task IN ('review', 'test'))" :
          'singleton INTEGER PRIMARY KEY CHECK(singleton = 1)';
        db.exec(`CREATE TABLE context_read_receipt (
          ${keyDefinition},
          reviewer TEXT NOT NULL, document_id TEXT NOT NULL, section TEXT NOT NULL,
          source_sha256 TEXT NOT NULL, catalog_sha256 TEXT NOT NULL
        ) STRICT;
        PRAGMA user_version=${paired ? 5 : 1};`);
        if (paired) createInbox(db);
      }
    });
    if (roleReview) {
      schemaVersion = db.prepare('PRAGMA user_version').get().user_version;
      if (!(paired ? [2, 3, 4, 5] : [0, 1]).includes(schemaVersion)) throw new Error('Unknown role review schema.');
      if (paired && db.prepare('PRAGMA table_info(team)').all().some(column => column.name === 'inbox_flight') !==
          (schemaVersion === 5)) throw new Error('Inconsistent inbox schema.');
      if (paired && schemaVersion < 4 && db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'lead_delivery'").get()) {
        throw new Error('Inconsistent role review schema.');
      }
      snapshot();
    }
  } catch (error) {
    db.close();
    throw error;
  }

  function transaction(mode, operation) {
    let began = false;
    try {
      db.exec(mode);
      began = true;
      const value = operation();
      db.exec('COMMIT');
      if (mode === 'BEGIN IMMEDIATE') writeBusy = false;
      return value;
    } catch (error) {
      if (began && db.isTransaction) db.exec('ROLLBACK');
      if (mode === 'BEGIN IMMEDIATE' && error?.code === 'ERR_SQLITE_ERROR' && (error.errcode & 255) === 5) {
        writeBusy = true;
      }
      throw error;
    }
  }

  function rolesAllowed(roles) {
    if (roleReview) {
      const expected = Object.keys(defaultTeam);
      return roles !== null && typeof roles === 'object' && Object.keys(roles).length === expected.length &&
        expected.every(role => Object.hasOwn(roles, role) && roles[role] === defaultTeam[role]);
    }
    return isRoleMap(roles) &&
      (mode !== 'antigravity-review' || (roles.lead === 'codex' && roles.review === 'carbon')) &&
      (mode !== 'local-mcp-review' || (roles.lead === 'codex' && roles.review === 'claude'));
  }

  function read() {
    const team = db.prepare(`SELECT lead, reviewer, ${scopeColumn}, stopped
      ${schemaVersion >= 4 ? ', session_id' : ''}${schemaVersion === 5 ? ', inbox_flight' : ''}
      FROM team WHERE id = 1`).get();
    const roles = team ? {
      lead: team.lead, review: team.reviewer, ...(!roleReview || paired ? { test: paired ? defaultTeam.test : team.tester } : {}),
    } : defaultTeam;
    if (team && roleReview && team.configuration_digest !== roleReview.configurationDigest) {
      throw new Error('Saved role review scope changed.');
    }
    if (team && !rolesAllowed(roles)) throw new Error('Invalid recorded roles.');
    const rows = db.prepare('SELECT sequence, task, type, actor, note FROM event ORDER BY sequence LIMIT ?')
      .all(maxEvents + 1);
    if (rows.length > maxEvents || (!team && rows.length)) throw new Error('Invalid saved activity.');
    const last = { review: 'pending', test: 'pending' };
    const events = rows.map((row, index) => {
      if (!taskIds.includes(row.task) || !Object.hasOwn(priorStates, row.type) ||
          row.sequence !== index + 1 || !priorStates[row.type].includes(last[row.task]) ||
          row.actor !== (row.type === 'assignment' ? roles.lead : roles[row.task]) || !validNote(row.note)) {
        throw new Error('Invalid saved activity.');
      }
      last[row.task] = nextState[row.type];
      return {
        sequence: row.sequence, type: row.type, task: row.task, from: row.actor,
        to: row.type === 'assignment' ? roles[row.task] : roles.lead, text: row.note,
      };
    });
    const board = Object.fromEntries(taskIds.map(id => [id, taskState(events, id)]));
    const complete = taskIds.every(id => board[id].status === 'complete');
    if (team?.inbox_flight != null && (!complete || !/^[a-f0-9]{32}$/.test(team.inbox_flight))) {
      throw new Error('Invalid saved lead transfer.');
    }
    const phase = !team ? 'idle' : team.stopped ? 'stopped' : complete ? 'complete' : 'running';
    const contextReceipts = roleReview ? readContextReceipts(events, roles) : undefined;
    return {
      phase, roles, tasks: board, events, revision: events.length + (team?.stopped ?? 0),
      ...(roleReview ? { contextReceipts } : {}),
      ...(schemaVersion >= 4 ? { leadInbox: readInbox(db, team, events, contextReceipts) } : {}),
      ...(schemaVersion === 4 ? { legacyInbox: true } : {}),
      ...(team?.inbox_flight != null ? { deliveryUnconfirmed: true } : {}),
    };
  }

  function readContextReceipts(events, roles) {
    if (schemaVersion === 0) return null;
    const rows = db.prepare(`SELECT ${receiptKey} AS slot, reviewer, document_id AS id, section,
        source_sha256 AS sourceSha256, catalog_sha256 AS catalogSha256 FROM context_read_receipt LIMIT ?`)
      .all(taskIds.length + 1);
    if (rows.length > taskIds.length || new Set(rows.map(row => row.slot)).size !== rows.length) {
      throw new Error('Invalid saved context receipts.');
    }
    return rows.map(({ slot, ...receipt }) => {
      const task = paired ? slot : 'review';
      const assignment = events.find(event => event.type === 'assignment' && event.task === task);
      if ((!paired && slot !== 1) || !taskIds.includes(task) || !assignment ||
          receipt.reviewer !== roles[task] || receipt.reviewer !== assignment.to || !validContext(receipt)) {
        throw new Error('Invalid saved context receipt.');
      }
      return {
        version: paired ? 2 : 1, ...receipt, assignmentSequence: assignment.sequence,
        ...(paired ? { task } : {}),
      };
    }).sort((a, b) => a.assignmentSequence - b.assignmentSequence);
  }

  function snapshot() {
    return transaction('BEGIN', read);
  }

  function start(roles) {
    if (!rolesAllowed(roles)) throw new Error('Invalid team.');
    if (schemaVersion === 0 || schemaVersion === 4) throw new Error('Start a new role review in a fresh project folder.');
    return transaction('BEGIN IMMEDIATE', () => {
      if (read().phase !== 'idle') throw new Error('Project already has a team.');
      db.prepare(`INSERT INTO team (id, lead, reviewer, ${scopeColumn}) VALUES (1, ?, ?, ?)`)
        .run(roles.lead, roles.review, roleReview?.configurationDigest ?? roles.test);
      return read();
    });
  }

  function forActor(actor, assertAdmitted = () => {}) {
    const leadClaim = schemaVersion === 5 && actor === defaultTeam.lead && execution ? executionFence() : undefined;
    const known = roleReview ? roleReview.profileLabels : names;
    if (typeof actor !== 'string' || !Object.hasOwn(known, actor)) throw new Error('Unknown actor.');
    function update({ task, type, expectedRevision, note }) {
      if (!taskIds.includes(task) ||
          typeof type !== 'string' || !Object.hasOwn(priorStates, type) ||
          !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
          !validNote(note)) {
        throw new Error('Invalid task update.');
      }
      return transaction('BEGIN IMMEDIATE', () => {
        const current = read();
        const assigned = type === 'assignment' ? current.roles.lead : current.roles[task];
        const previous = current.tasks[task];
        if (current.legacyInbox || current.phase !== 'running' || actor !== assigned ||
            previous.revision !== expectedRevision || !priorStates[type].includes(previous.status) ||
            current.events.length >= maxEvents ||
            (paired && type !== 'assignment' && !current.contextReceipts.some(receipt => receipt.task === task))) {
          throw new Error('Task update rejected.');
        }
        assertAdmitted(current);
        db.prepare('INSERT INTO event (task, type, actor, note) VALUES (?, ?, ?, ?)').run(task, type, actor, note.trim());
        if (schemaVersion === 5 && type === 'result') addDelivery(db, current, task);
        return read();
      });
    }
    // A crash between these commits leaves a durable hold. The generation
    // stays in trusted storage and the bound lead channel, never in the UI.
    function transfer(generation, received, acknowledgeId) {
      return transaction('BEGIN IMMEDIATE', () => {
        leadClaim();
        const current = read();
        const pending = current.leadInbox.items.filter(item => !item.acknowledged);
        if (current.phase !== 'complete' || !pending.length ||
            (acknowledgeId !== undefined && !pending.some(item => item.deliveryId === acknowledgeId)) ||
            typeof generation !== 'string' || !/^[a-f0-9]{32}$/.test(generation)) {
          throw new Error('Lead delivery rejected.');
        }
        assertAdmitted(current);
        const result = received
          ? db.prepare('UPDATE team SET inbox_flight = NULL WHERE id = 1 AND inbox_flight = ?').run(generation)
          : db.prepare('UPDATE team SET inbox_flight = ? WHERE id = 1 AND inbox_flight IS NULL').run(generation);
        if (result.changes !== 1) throw new Error('Unconfirmed lead delivery.');
        return pending;
      });
    }
    function acknowledgeFindings({ findings, generation }) {
      return transaction('BEGIN IMMEDIATE', () => {
        leadClaim();
        const current = read();
        if (current.deliveryUnconfirmed || current.phase !== 'complete' || actor !== current.roles.lead ||
            typeof generation !== 'string' || !/^[a-f0-9]{32}$/.test(generation)) {
          throw new Error('Lead acknowledgment rejected.');
        }
        const items = findings.map(({ deliveryId, resultDigest }) => current.leadInbox.items.find(
          entry => entry.deliveryId === deliveryId && entry.resultDigest === resultDigest));
        if (items.some(item => !item) ||
            (items.length === 2 && (current.leadInbox.pending !== 2 || items[0] === items[1]))) {
          throw new Error('Lead acknowledgment rejected.');
        }
        assertAdmitted(current);
        const update = db.prepare(`UPDATE lead_delivery SET acknowledged_generation = ?
          WHERE delivery_id = ? AND acknowledged_generation IS NULL`);
        for (const item of items) {
          if (!item.acknowledged && update.run(generation, item.deliveryId).changes !== 1) {
            throw new Error('Acknowledgment was not saved.');
          }
        }
        return { deliveryIds: items.map(item => item.deliveryId), acknowledged: true };
      });
    }
    function acknowledge(args) {
      acknowledgeFindings({ findings: [args], generation: args.generation });
      return { deliveryId: args.deliveryId, acknowledged: true };
    }
    function acknowledgeBatch(args) {
      if (!Array.isArray(args.findings) || args.findings.length !== 2) {
        throw new Error('Lead acknowledgment rejected.');
      }
      return acknowledgeFindings(args);
    }
    function recordContextRead({ task = 'review', id, section, sourceSha256, catalogSha256 }) {
      const context = { id, section, sourceSha256, catalogSha256 };
      if (!schemaVersion || !taskIds.includes(task) || !validContext(context)) throw new Error('Context receipt rejected.');
      transaction('BEGIN IMMEDIATE', () => {
        const current = read();
        if (current.legacyInbox || current.phase !== 'running' || actor !== current.roles[task] ||
            !['assigned', 'reviewing'].includes(current.tasks[task].status)) {
          throw new Error('Context receipt rejected.');
        }
        assertAdmitted(current);
        const existing = current.contextReceipts.find(receipt => (receipt.task ?? 'review') === task);
        if (existing) {
          if (Object.keys(context).some(key => context[key] !== existing[key])) {
            throw new Error('Context receipt scope changed.');
          }
          return;
        }
        db.prepare(`INSERT INTO context_read_receipt
          (${receiptKey}, reviewer, document_id, section, source_sha256, catalog_sha256) VALUES (?, ?, ?, ?, ?, ?)`)
          .run(paired ? task : 1, actor, id, section, sourceSha256, catalogSha256);
      });
    }
    return Object.freeze({ snapshot, update, ...(roleReview ? { recordContextRead } : {}),
      ...(leadClaim ? { transfer, acknowledge, acknowledgeBatch } : {}) });
  }

  function stop() {
    return transaction('BEGIN IMMEDIATE', () => {
      const current = read();
      if (current.phase === 'running' || (current.phase === 'complete' && current.leadInbox?.pending)) {
        db.exec('UPDATE team SET stopped = 1 WHERE id = 1');
      }
      return read();
    });
  }

  function claimExecution() {
    if (execution) throw new Error('Review execution is already claimed.');
    const lockPath = path === ':memory:' ? path : realpathSync(path) + '.execution-lock';
    if (lockPath !== ':memory:') {
      try {
        closeSync(openSync(lockPath, 'wx', 0o600));
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      const info = lstatSync(lockPath);
      if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
        throw new Error('Invalid review execution lock.');
      }
    }
    // Hold a writer lock on a separate database so checklist commits stay durable.
    // SQLite releases this lock when the owning process exits unexpectedly.
    const guard = new DatabaseSync(lockPath);
    try {
      guard.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE;');
    } catch (error) {
      guard.close();
      throw error;
    }
    execution = guard;
    return () => {
      if (execution !== guard) return;
      execution = undefined;
      guard.close();
    };
  }

  function executionFence() {
    const owner = execution;
    if (!owner) throw new Error('An active review claim is required.');
    return () => {
      if (execution !== owner) throw new Error('Review execution expired.');
    };
  }

  return Object.freeze({
    mode, ...(roleReview ? { roleReview } : {}), ...(schemaVersion >= 3 ? { claimExecution } : {}),
    ...(schemaVersion === 5 ? { executionFence, isWriteBusy: () => writeBusy } : {}),
    snapshot, start, forActor, stop,
    close() {
      execution?.close();
      execution = undefined;
      db.close();
    },
  });
}

function validNote(note) {
  return typeof note === 'string' && note.length <= 160 && Boolean(note.trim()) &&
    !/[\u0000-\u001f\u007f]/.test(note);
}
