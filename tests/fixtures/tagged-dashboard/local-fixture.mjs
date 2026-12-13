import { setTimeout as delay } from 'node:timers/promises';
import { assignment, assertTicket, fixtureBatches, matches, observation, sheetProjection }
  from './relay-contract.mjs';
const delays = { assign: 280, audit: 400, write: 180, read: 180, follow: 850 };

function auditFixture(handoffId) {
  const rows = fixtureBatches.flat();
  const unique = new Set(rows);
  const duplicates = new Set(rows.filter((value, index) => rows.indexOf(value) !== index));
  return {
    handoff_id: handoffId, batches: fixtureBatches.length,
    rows: rows.length, unique_ids: unique.size, duplicates: [...duplicates],
  };
}

export function openLocalFixture(journal, {
  deadlineFor = ticket => ticket.kind === 'audit' ? Date.now() + 700 : 0,
  pause = delays,
  now = Date.now,
} = {}) {
  const blank = { version: 1, operations: [], sheets: [] };

  function load() {
    const entry = journal.read();
    const data = entry.state ?? blank;
    if (data.version !== 1 || !Array.isArray(data.operations) || !Array.isArray(data.sheets)) {
      throw new Error('INVALID_FIXTURE_STATE');
    }
    return { revision: entry.revision, data };
  }

  function readSheet(data, ticket) {
    const sheet = data.sheets.find(item => item.runId === ticket.runId);
    return sheet ? observation(ticket, 'confirmed', sheet.projection) : observation(ticket, 'unknown');
  }

  return Object.freeze({
    async perform(ticket, signal) {
      assertTicket(ticket);
      await delay(pause[ticket.kind] ?? 0, undefined, { signal });
      signal.throwIfAborted();
      const { revision, data } = load();
      if (ticket.kind === 'read' || ticket.kind === 'follow') return readSheet(data, ticket);

      if (data.operations.some(op => op.ticket.runId === ticket.runId && op.ticket.kind === ticket.kind)) {
        throw new Error('FIXTURE_DUPLICATE_EFFECT');
      }
      const availableAt = deadlineFor(ticket);
      let value;
      let sheets = data.sheets;
      switch (ticket.kind) {
        case 'assign':
          value = assignment;
          break;
        case 'audit':
          if (!data.operations.some(op => op.ticket.kind === 'assign' && op.ticket.runId === ticket.runId)) {
            throw new Error('FIXTURE_ASSIGNMENT_REQUIRED');
          }
          value = auditFixture(ticket.handoffId);
          break;
        case 'write': {
          const source = data.operations.find(op => op.ticket.kind === 'audit' &&
            op.ticket.runId === ticket.runId && op.availableAt <= now());
          if (!source) throw new Error('FIXTURE_AUDIT_REQUIRED');
          const projection = sheetProjection(ticket.runId);
          projection.values[3][6] = source.value.batches;
          projection.values[3][7] = source.value.rows;
          sheets = [...sheets, { runId: ticket.runId, commandId: ticket.commandId, projection }];
          value = { written: true };
          break;
        }
      }
      journal.append(revision, { version: 1, sheets,
        operations: [...data.operations, { ticket, value, availableAt }] });
      return availableAt > now() ? observation(ticket, 'unknown') : observation(ticket, 'confirmed', value);
    },

    async check(ticket, signal) {
      assertTicket(ticket);
      signal.throwIfAborted();
      const { data } = load();
      if (ticket.kind === 'read' || ticket.kind === 'follow') return readSheet(data, ticket);

      const prior = data.operations.find(op => matches(op.ticket, ticket));
      if (!prior || prior.availableAt > now()) return observation(ticket, 'unknown');
      if (ticket.kind === 'write') {
        const row = data.sheets.find(item => item.runId === ticket.runId && item.commandId === ticket.commandId);
        if (!row || !matches(row.projection, sheetProjection(ticket.runId))) {
          return observation(ticket, 'unknown');
        }
      }
      return observation(ticket, 'confirmed', prior.value);
    },
  });
}
