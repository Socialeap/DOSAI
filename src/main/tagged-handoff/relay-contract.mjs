import { createHash } from 'node:crypto';

export const fixtureBatches = Object.freeze([
  Object.freeze(['F-201', 'F-202', 'F-203']),
  Object.freeze(['F-204', 'F-202', 'F-205']),
]);

export const PLAN = Object.freeze({
  version: 1,
  assignment: 'DM-0DE47F5A510C4A9FB5E1D5F5A34637A8',
  fixtureBatches,
  transport: 'synthetic-local-fixtures',
  addedSpendUsd: 0,
  paidFallback: false,
  gmail: false,
  liveLedger: false,
  fixtureSheet: 'Tagged handoff local test Sheet',
  range: "'Tagged handoff'!A1:I6",
});

export const planDigest = createHash('sha256').update(JSON.stringify(PLAN)).digest('hex');
export const stages = Object.freeze(['assign', 'audit', 'write', 'read', 'follow']);
export const isId = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);

export function matches(value, expected) {
  if (expected === null || typeof expected !== 'object') return Object.is(value, expected);
  if (Array.isArray(expected)) {
    return Array.isArray(value) && value.length === expected.length &&
      expected.every((element, index) => matches(value[index], element));
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, element]) =>
      Object.hasOwn(value, key) && matches(value[key], element));
}

export function assertPlan(value) {
  if (!matches(value, PLAN)) throw new Error('OFFLINE_SCOPE_REQUIRED');
}

export function createTicket(runId, commandId, kind) {
  if (!isId(runId) || !isId(commandId) || !stages.includes(kind)) throw new Error('INVALID_TICKET');
  return Object.freeze({
    version: 1, runId, commandId, kind, handoffId: PLAN.assignment, planDigest,
  });
}

export function assertTicket(value) {
  if (!value || !matches(value, createTicket(value.runId, value.commandId, value.kind))) {
    throw new Error('INVALID_TICKET');
  }
}

export const assignment = Object.freeze({
  handoff_id: PLAN.assignment, assignee: 'Muse', action: 'AUDIT_SYNTHETIC_IDS',
});
export const audit = Object.freeze({
  handoff_id: PLAN.assignment, batches: 2, rows: 6, unique_ids: 5,
  duplicates: Object.freeze(['F-202']),
});

export function sheetProjection(runId) {
  if (!isId(runId)) throw new Error('INVALID_RUN');
  return {
    sheet: PLAN.fixtureSheet,
    range: PLAN.range,
    values: [
      ['Assignment ID', 'Owner', 'Coordinator', 'Workstream', 'Sequence', 'Recorded status',
        'Batches', 'Candidates', 'Run marker'],
      [PLAN.assignment, 'Muse', 'Dot', 'synthetic_review', 1, 'assigned', '', '', runId],
      [PLAN.assignment, 'Muse', 'Dot', 'synthetic_review', 2, 'acknowledged', '', '', runId],
      [PLAN.assignment, 'Muse', 'Dot', 'synthetic_review', 3, 'submitted', audit.batches, audit.rows, runId],
    ],
  };
}

export function observation(ticket, outcome, value = null) {
  assertTicket(ticket);
  return { ...ticket, outcome, value };
}

export function checkObservation(ticket, reply) {
  if (matches(reply, observation(ticket, 'unknown'))) return false;
  const expected = {
    assign: () => assignment,
    audit: () => audit,
    write: () => ({ written: true }),
    read: () => sheetProjection(ticket.runId),
    follow: () => sheetProjection(ticket.runId),
  };
  if (!matches(reply, observation(ticket, 'confirmed', expected[ticket.kind]()))) {
    throw new Error('INVALID_OBSERVATION');
  }
  return true;
}
