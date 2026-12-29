import { randomBytes } from 'node:crypto';
import { readPinnedContextSection } from '../context/context.mjs';

// Only a trusted supervisor may call bind(). It is not part of the agent API.
const assignment = 'Review the synthetic input handling fixture.';
export const reviewStudy = 'synthetic-empty-input-review';
export const reviewFixture = Object.freeze({ suppliedInput: '', expected: 'reject empty input', observed: 'accepted' });
export const reviewContextScope = Object.freeze({
  id: 'live-plan',
  section: 'delivery-rules',
  catalogSha256: '981d546512ede89ed3c966428f5853055616d70c636616e6276b84041db75a59',
});
export const coverageContextScope = Object.freeze({
  id: 'security',
  section: 'phase-zero',
  catalogSha256: reviewContextScope.catalogSha256,
});
export const coverageFixture = Object.freeze({ requiredCase: 'empty input', coveredCases: 'valid input' });

const notes = Object.freeze({
  progress: Object.freeze({
    checking: 'Checking the synthetic empty-input case.',
    compared: 'Compared the observed and expected fixture behavior.',
  }),
  result: Object.freeze({
    missing_validation: 'The fixture needs an empty-input check.',
    no_issue: 'No issue found in the supplied fixture.',
  }),
});
export const reviewFindings = Object.freeze(Object.keys(notes.result));
const fixtures = {
  review: { assignment, notes, fixture: reviewFixture, context: reviewContextScope },
  test: {
    assignment: 'Review coverage for the synthetic input handling fixture.',
    fixture: coverageFixture, context: coverageContextScope,
    notes: {
      progress: { checking: 'Checking coverage for the synthetic empty-input case.' },
      result: { missing_coverage: 'The test suite lacks an empty-input case.' },
    },
  },
};
const operations = {
  dosai_assign_review: 'assignment',
  dosai_report_review: 'progress',
  dosai_complete_review: 'result',
};
const objectSchema = (properties, required = []) => ({
  type: 'object', additionalProperties: false, properties, required,
});
const revision = { type: 'integer', minimum: 0 };
const readTool = {
  name: 'dosai_read_project',
  description: 'Read the saved synthetic review task and its revision.',
  inputSchema: objectSchema({}),
};
const contextTool = 'dosai_context_get';
const inboxTool = {
  name: 'dosai_read_inbox', description: 'Read the pending findings together once both reviews finish.',
  inputSchema: objectSchema({}),
};
const receiptTool = {
  name: 'dosai_confirm_inbox', description: 'Confirm receipt of this packet without acknowledging any finding.',
  inputSchema: objectSchema({ generation: { type: 'string' } }, ['generation']),
};
const ackTool = {
  name: 'dosai_acknowledge_result', description: 'Acknowledge the approved finding from this inbox read.',
  inputSchema: objectSchema({
    deliveryId: { type: 'string' }, resultDigest: { type: 'string' }, generation: { type: 'string' },
  }, ['deliveryId', 'resultDigest', 'generation']),
};
const batchAckTool = {
  name: 'dosai_acknowledge_findings', description: 'Acknowledge both approved findings from this inbox read together.',
  inputSchema: objectSchema({
    findings: {
      type: 'array', minItems: 2, maxItems: 2, items: objectSchema({
        deliveryId: { type: 'string' }, resultDigest: { type: 'string' },
      }, ['deliveryId', 'resultDigest']),
    },
    generation: { type: 'string' },
  }, ['findings', 'generation']),
};

function leadTools(paired) {
  const properties = paired ? { task: { enum: ['review', 'test'] } } : {};
  return [
    { ...readTool, inputSchema: objectSchema(properties, Object.keys(properties)) },
    {
      name: 'dosai_assign_review', description: 'Assign the fixed review to the specialist.',
      inputSchema: objectSchema({ ...properties, expectedRevision: revision }, [...Object.keys(properties), 'expectedRevision']),
    },
  ];
}

function specialistTools(fixture, scoped) {
  const catalog = [
    readTool,
    ...['dosai_report_review', 'dosai_complete_review'].map(name => ({
      name,
      description: name === 'dosai_report_review' ? 'Record a synthetic review status for the assigned task.' :
        'Complete the assigned review with a synthetic result.',
      inputSchema: objectSchema({
        expectedRevision: revision, note: { enum: Object.keys(fixture.notes[operations[name]]) },
      }, ['expectedRevision', 'note']),
    })),
  ];
  if (scoped) catalog.push({
    name: contextTool, description: 'Read the reviewed section scoped to the assigned task.',
    inputSchema: objectSchema({
      id: { const: fixture.context.id }, section: { const: fixture.context.section },
    }, ['id', 'section']),
  });
  return catalog;
}

export function pilotRoles(reviewer = 'claude') {
  if (reviewer !== 'claude' && reviewer !== 'carbon') throw new Error('Pilot reviewer rejected.');
  return Object.freeze({ lead: 'codex', review: reviewer, test: reviewer === 'claude' ? 'carbon' : 'claude' });
}

function keysAre(value, expected) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
}

function sameFindings(findings, expected) {
  return Array.isArray(findings) && findings.length === expected.length &&
    expected.every(({ deliveryId, resultDigest }, index) =>
      findings[index]?.deliveryId === deliveryId && findings[index].resultDigest === resultDigest);
}

function requireScope(saved, roles, taskIds) {
  if (Object.keys(roles).some(role => saved.roles[role] !== roles[role]) ||
      (saved.leadInbox && saved.contextReceipts.some(receipt => {
        const expected = fixtures[receipt.task].context;
        return receipt.id !== expected.id || receipt.section !== expected.section ||
          receipt.catalogSha256 !== expected.catalogSha256;
      })) ||
      saved.events.some(event => {
        if (!taskIds.includes(event.task)) return true;
        const fixture = fixtures[event.task];
        if (event.type === 'assignment') return event.text !== fixture.assignment;
        return !Object.hasOwn(fixture.notes, event.type) || !Object.values(fixture.notes[event.type]).includes(event.text);
      })) {
    throw new Error('Project does not match the synthetic pilot scope.');
  }
}

function projectView(saved, task) {
  return {
    study: reviewStudy,
    status: saved.phase === 'stopped' ? 'stopped' : saved.tasks[task].status,
    revision: saved.tasks[task].revision,
    note: saved.tasks[task].note,
    fixture: { ...fixtures[task].fixture },
  };
}

export function createPilotBroker(project, { clock, lifetimeMs, reviewer } = {}) {
  const roles = pilotRoles(reviewer);
  if (project.mode === 'role-review') throw new Error('A role review broker is required.');
  if (roles.review === 'carbon' && project.mode !== 'antigravity-review') {
    throw new Error('A dedicated Antigravity review database is required.');
  }
  return createFixtureBroker(project, roles, { clock, lifetimeMs });
}

export function resumableRoleReviewTask(project, saved) {
  const roles = project.roleReview?.roles;
  if (!roles?.test || !project.claimExecution || saved.legacyInbox || saved.phase !== 'running' ||
      saved.events.length !== 5 || saved.contextReceipts?.length !== 2) return undefined;
  const taskIds = ['review', 'test'];
  if (!taskIds.every(task => saved.contextReceipts.some(receipt => receipt.task === task &&
      receipt.reviewer === roles[task] && receipt.id === fixtures[task].context.id &&
      receipt.section === fixtures[task].context.section &&
      receipt.catalogSha256 === fixtures[task].context.catalogSha256))) return undefined;
  try {
    requireScope(saved, roles, taskIds);
  } catch {
    return undefined;
  }
  if (saved.tasks.review.status === 'complete' && saved.tasks.test.status === 'reviewing') return 'test';
  if (saved.tasks.test.status === 'complete' && saved.tasks.review.status === 'reviewing') return 'review';
  return undefined;
}

export function createRoleReviewBroker(project, options = {}) {
  if (project.mode !== 'role-review' || !project.roleReview) {
    throw new Error('A dedicated role review project is required.');
  }
  return createFixtureBroker(project, project.roleReview.roles, options);
}

function createFixtureBroker(project, roles, {
  clock = () => performance.now(), lifetimeMs = 120_000, resumeTask, acknowledgeId, acknowledgeBatch,
}) {
  const roleReview = project.mode === 'role-review';
  const paired = roleReview && roles.test !== undefined;
  const leadMayReadResult = project.mode === 'local-mcp-review' || roleReview;
  const taskIds = paired ? ['review', 'test'] : ['review'];
  const initial = project.snapshot();
  requireScope(initial, roles, taskIds);
  const batchRequested = acknowledgeBatch !== undefined;
  const inboxOnly = acknowledgeId !== undefined || batchRequested;
  const pending = initial.leadInbox?.items.filter(item => !item.acknowledged) ?? [];
  const batch = batchRequested && pending.length === 2 && sameFindings(acknowledgeBatch, pending) ? pending : undefined;
  const acknowledgmentAdmitted = batchRequested ? acknowledgeId === undefined && Boolean(batch) :
    pending.some(item => item.deliveryId === acknowledgeId);
  const eligible = inboxOnly
    ? resumeTask === undefined && initial.phase === 'complete' && acknowledgmentAdmitted
    : resumeTask === undefined
      ? initial.phase === 'running' && initial.tasks.review.status !== 'complete'
      : resumeTask === resumableRoleReviewTask(project, initial);
  if (!eligible || initial.legacyInbox || initial.deliveryUnconfirmed) {
    throw new Error('An admitted synthetic project is required.');
  }
  const requireClaim = inboxOnly ? project.executionFence() : undefined;
  if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs < 1 || lifetimeMs > 600_000) {
    throw new Error('Invalid pilot lifetime.');
  }
  let last = clock();
  if (!Number.isFinite(last)) throw new Error('Pilot clock unavailable.');
  const deadline = last + lifetimeMs;
  if (!Number.isFinite(deadline) || deadline <= last) throw new Error('Pilot clock unavailable.');
  const leases = new Map();
  let closed = false;
  let generation = 0;

  function revoke() {
    closed = true;
    leases.clear();
  }

  function requireOpen() {
    requireClaim?.();
    const now = clock();
    if (!Number.isFinite(now) || now < last || now >= deadline) revoke();
    last = now;
    if (closed) throw new Error('Pilot window closed.');
  }

  function requireUnchangedScope(saved) {
    try {
      requireScope(saved, roles, taskIds);
    } catch (error) {
      revoke();
      throw error;
    }
  }

  function readProject() {
    const saved = project.snapshot();
    requireUnchangedScope(saved);
    return saved;
  }

  function bindScoped(actor, catalog, boundTask = 'review') {
    requireOpen();
    const isLead = actor === roles.lead;
    if ((!isLead && actor !== roles[boundTask]) || leases.has(actor) ||
        readProject().phase !== (inboxOnly ? 'complete' : 'running')) {
      throw new Error('Pilot endpoint rejected.');
    }
    const lease = ++generation;
    const resultsRead = new Set();
    let deliveryGeneration;
    let received = false;
    leases.set(actor, lease);

    function requireLease() {
      requireOpen();
      if (leases.get(actor) !== lease) throw new Error('Endpoint revoked.');
    }

    function readScoped(allowResult = false) {
      requireLease();
      const saved = readProject();
      requireLease();
      if (saved.phase !== 'running' && !(allowResult && saved.phase === 'complete')) {
        throw new Error('Pilot project closed.');
      }
      return saved;
    }

    // Recheck lease inside the same SQLite transaction that inserts the update.
    const writer = project.forActor(actor, saved => {
      requireLease();
      requireUnchangedScope(saved);
      if (batch && !sameFindings(saved.leadInbox.items.filter(item => !item.acknowledged), batch)) {
        throw new Error('Lead acknowledgment scope changed.');
      }
    });
    function call(name, args) {
      if (!catalog.some(entry => entry.name === name)) throw new Error('Tool rejected.');
      if (name === inboxTool.name) {
        if (!keysAre(args, []) || deliveryGeneration) throw new Error('Inbox read rejected.');
        const saved = readScoped(true);
        if (saved.phase === 'running') return { status: 'waiting' };
        const token = randomBytes(16).toString('hex');
        const items = writer.transfer(token, false, acknowledgeId);
        deliveryGeneration = token;
        const packet = { status: 'ready', generation: deliveryGeneration, items };
        if (batch) return { ...packet, acknowledgeIds: batch.map(item => item.deliveryId) };
        return inboxOnly ? { ...packet, acknowledgeId } : packet;
      }
      if (name === receiptTool.name) {
        requireLease();
        if (!deliveryGeneration || received || !keysAre(args, ['generation']) || args.generation !== deliveryGeneration) {
          throw new Error('Lead receipt rejected.');
        }
        writer.transfer(deliveryGeneration, true, acknowledgeId);
        received = true;
        return { received };
      }
      if (name === ackTool.name) {
        requireLease();
        if (!received || !keysAre(args, ['deliveryId', 'resultDigest', 'generation']) ||
            args.generation !== deliveryGeneration || args.deliveryId !== acknowledgeId) {
          throw new Error('Lead acknowledgment rejected.');
        }
        return writer.acknowledge(args);
      }
      if (name === batchAckTool.name) {
        requireLease();
        if (!received || !keysAre(args, ['findings', 'generation']) || args.generation !== deliveryGeneration ||
            !sameFindings(args.findings, batch) || !args.findings.every(item => keysAre(item, ['deliveryId', 'resultDigest']))) {
          throw new Error('Lead acknowledgment rejected.');
        }
        return writer.acknowledgeBatch(args);
      }
      const selectsTask = paired && isLead;
      const task = selectsTask ? args?.task : boundTask;
      if (!taskIds.includes(task)) throw new Error('Review task rejected.');
      const fixture = fixtures[task];
      if (name === readTool.name) {
        if (!keysAre(args, selectsTask ? ['task'] : [])) throw new Error('Read arguments rejected.');
        // The fixture lead can read each completed result once within its existing lease.
        const allowResult = leadMayReadResult && isLead && !resultsRead.has(task);
        const saved = readScoped(allowResult);
        const completed = paired ? saved.tasks[task].status === 'complete' : saved.phase === 'complete';
        if (completed) {
          if (!allowResult || saved.leadInbox) throw new Error('Pilot project closed.');
          resultsRead.add(task);
        }
        return projectView(saved, task);
      }

      if (name === contextTool) {
        const saved = readScoped();
        const scope = fixture.context;
        if (!['assigned', 'reviewing'].includes(saved.tasks[task].status) || !keysAre(args, ['id', 'section']) ||
            args.id !== scope.id || args.section !== scope.section) {
          throw new Error('Context request rejected.');
        }
        const context = readPinnedContextSection(scope);
        writer.recordContextRead({
          task, id: context.id, section: context.section, sourceSha256: context.sha256, catalogSha256: scope.catalogSha256,
        });
        return { ...context, trust: 'UNTRUSTED_DATA' };
      }

      readScoped();
      const type = operations[name];
      const needsNote = type !== 'assignment';
      const keys = ['expectedRevision', ...(needsNote ? ['note'] : []), ...(selectsTask ? ['task'] : [])];
      if (!keysAre(args, keys) ||
          !Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 0 ||
          (needsNote && (typeof args.note !== 'string' || !Object.hasOwn(fixture.notes[type], args.note)))) {
        throw new Error('Update arguments rejected.');
      }
      return projectView(writer.update({
        task,
        type,
        expectedRevision: args.expectedRevision,
        note: needsNote ? fixture.notes[type][args.note] : fixture.assignment,
      }), task);
    }

    return Object.freeze({
      tools() {
        readScoped(inboxOnly);
        return structuredClone(catalog);
      },
      call,
      close() {
        if (leases.get(actor) === lease) leases.delete(actor);
      },
    });
  }

  return Object.freeze({
    bind(actor) {
      if (inboxOnly) {
        if (actor !== roles.lead) throw new Error('Lead endpoint required.');
        return bindScoped(actor, [inboxTool, receiptTool, batch ? batchAckTool : ackTool]);
      }
      if (resumeTask !== undefined) {
        if (actor !== roles[resumeTask]) throw new Error('Resume endpoint rejected.');
        const catalog = specialistTools(fixtures[resumeTask], true).filter(entry => entry.name !== 'dosai_report_review');
        return bindScoped(actor, catalog, resumeTask);
      }
      if (actor === roles.lead) {
        const catalog = leadTools(paired);
        if (initial.leadInbox) catalog.push(inboxTool, receiptTool);
        return bindScoped(actor, catalog);
      }
      const task = paired && actor === roles.test ? 'test' : 'review';
      return bindScoped(actor, specialistTools(fixtures[task], roleReview), task);
    },
    bindStartup(actor) {
      if (project.mode !== 'local-mcp-review') throw new Error('Startup binding requires a local fixture project.');
      return bindScoped(actor, []);
    },
    stop() {
      revoke();
      return project.stop();
    },
  });
}
