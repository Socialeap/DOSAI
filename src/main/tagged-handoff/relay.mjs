import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { assertPlan, assertTicket, checkObservation, createTicket, isId, planDigest, stages }
  from './relay-contract.mjs';
import { isSqliteBusy } from './relay-journal.mjs';

const running = {
  assign: 'Waiting for Dot',
  audit: 'Waiting for Muse',
  write: 'Saving the local fixture result',
  read: 'Verifying the local fixture result',
  follow: 'Watching for a late update',
};
const checking = {
  assign: 'Checking Dot’s existing reply',
  audit: 'Checking Muse’s existing reply',
  write: 'Checking whether the local result was saved',
  read: 'Checking the local result',
  follow: 'Checking the local result',
};
const labels = {
  assign: 'Dot assigned the tagged handoff to Muse',
  audit: 'Muse returned the audit',
  write: 'The local fixture recorded the events',
  read: 'DOSAI verified the saved result',
};
const states = ['running', 'checking', 'held', 'blocked', 'stopped', 'complete'];
const reasons = [null, 'INTERRUPTED', 'APPROVAL_EXPIRED', 'DELIVERY_UNCONFIRMED', 'INVALID_OBSERVATION',
  'SQLITE_BUSY'];

function validateState(state) {
  if (state === null) return;
  if (!state || state.version !== 1 || state.planDigest !== planDigest || !isId(state.runId) ||
      !states.includes(state.status) || !reasons.includes(state.reason) ||
      !Number.isSafeInteger(state.approvalCount) || state.approvalCount < 1 ||
      !Array.isArray(state.receipts) || state.receipts.length > stages.length) {
    throw new Error('INVALID_CHECKPOINT');
  }
  const identities = new Set();
  for (const [index, receipt] of state.receipts.entries()) {
    if (!receipt || !isId(receipt.commandId) || identities.has(receipt.commandId) ||
        receipt.kind !== stages[index] || !['first-attempt', 'readback'].includes(receipt.via)) {
      throw new Error('INVALID_RECEIPT');
    }
    identities.add(receipt.commandId);
  }
  if (state.pending !== null) {
    assertTicket(state.pending);
    if (state.pending.runId !== state.runId || state.pending.kind !== stages[state.receipts.length] ||
        identities.has(state.pending.commandId)) throw new Error('INVALID_PENDING_OPERATION');
  }
  if (state.status === 'complete' && (state.pending || state.receipts.length !== stages.length)) {
    throw new Error('INVALID_COMPLETION');
  }
}

// Cancellation closes the local observation even if a transport ignores the signal.
async function observeWithin(effect, ticket, parent, ms) {
  parent.throwIfAborted();
  const child = new AbortController();
  let interrupt;
  let timer;
  try {
    const constrained = new Promise(resolve => {
      interrupt = () => {
        child.abort();
        resolve(null);
      };
      parent.addEventListener('abort', interrupt, { once: true });
      timer = setTimeout(interrupt, ms);
    });
    const response = Promise.resolve().then(() => {
      child.signal.throwIfAborted();
      return effect(ticket, child.signal);
    });
    return await Promise.race([constrained, response.catch(error => {
      if (isSqliteBusy(error)) throw error;
      return null;
    })]);
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', interrupt);
  }
}

export function createRelay({
  plan, journal, transport, approve, publish,
  limits = { approvalMs: 900_000, operationMs: 5_000, observations: 4, observeDelayMs: 350 },
}) {
  assertPlan(plan);
  let entry = journal.read();
  validateState(entry.state);
  let active;
  let busyStatus;

  const view = () => {
    const state = entry.state;
    const status = busyStatus ?? state?.status ?? 'idle';
    const stage = state?.pending?.kind ?? stages[state?.receipts.length ?? 0];
    const busy = active !== undefined;
    const phase = {
      idle: 'Ready for rehearsal',
      running: running[stage] ?? 'Finishing the rehearsal',
      checking: checking[stage],
      held: 'On hold · existing delivery needs verification',
      blocked: 'On hold · response could not be verified',
      stopped: 'Stopped',
      complete: 'Rehearsal complete',
    };
    const journalPhase = busyStatus !== undefined || state?.reason === 'SQLITE_BUSY'
      ? 'On hold · local SQLite journal is busy' : phase[status];
    return {
      status,
      phase: busy && active.deadline === undefined ? 'Waiting for local approval' : journalPhase,
      busy,
      canStart: !busy && ['idle', 'stopped', 'complete'].includes(status),
      canResume: !busy && status === 'held',
      canStop: busy || status === 'held' || status === 'blocked',
      approvalCount: state?.approvalCount ?? 0,
      receipts: state?.receipts.filter(receipt => labels[receipt.kind]).map(receipt =>
        labels[receipt.kind] + (receipt.via === 'readback' ? ' · confirmed by readback' : '')) ?? [],
      verified: state?.receipts.some(receipt => receipt.kind === 'read') ?? false,
    };
  };

  function append(state) {
    entry = journal.append(entry.revision, state);
    busyStatus = undefined;
  }

  function save(state) {
    append(state);
    publish(view());
  }

  // A journal that cannot record a boundary must leave its last checkpoint intact.
  function saveBoundary(state, onBusy = 'blocked') {
    try {
      append(state);
    } catch (error) {
      if (!isSqliteBusy(error)) throw error;
      busyStatus = onBusy;
    }
  }

  const interrupted = entry.state;
  if (interrupted && ['running', 'checking'].includes(interrupted.status)) {
    saveBoundary({ ...interrupted, status: 'held', reason: 'INTERRUPTED' }, 'held');
  }

  function remaining(session) {
    return Math.floor(session.deadline - performance.now());
  }

  async function use(session, effect, ticket) {
    const ms = Math.min(remaining(session), limits.operationMs);
    if (active !== session || ms <= 0 || session.controller.signal.aborted) return null;
    const reply = await observeWithin(effect, ticket, session.controller.signal, ms);
    if (active !== session || remaining(session) <= 0) return null;
    return reply;
  }

  async function run(session) {
    while (active === session && remaining(session) > 0) {
      const state = entry.state;
      const kind = stages[state.receipts.length];
      if (!kind) {
        save({ ...state, status: 'complete', reason: null });
        return;
      }

      // The first checkpoint survives a crash between the transport effect and its reply.
      const pending = state.pending;
      const ticket = pending ?? createTicket(state.runId, randomUUID(), kind);
      let via = pending ? 'readback' : 'first-attempt';
      let reply = null;
      if (!pending) {
        save({ ...state, status: 'running', reason: null, pending: ticket });
        reply = await use(session, transport.perform, ticket);
      }
      if (active !== session) return;
      let confirmed = reply !== null && checkObservation(ticket, reply);
      if (!confirmed) {
        via = 'readback';
        save({ ...entry.state, status: 'checking', reason: null });
        for (let i = 0; i < limits.observations && !confirmed && remaining(session) > 0; i++) {
          await delay(Math.min(remaining(session), limits.observeDelayMs),
            undefined, { signal: session.controller.signal });
          reply = await use(session, transport.check, ticket);
          if (active !== session) return;
          confirmed = reply !== null && checkObservation(ticket, reply);
        }
      }
      if (!confirmed || remaining(session) <= 0) {
        save({ ...entry.state, status: 'held',
          reason: remaining(session) <= 0 ? 'APPROVAL_EXPIRED' : 'DELIVERY_UNCONFIRMED' });
        return;
      }
      save({ ...entry.state, status: 'running', reason: null, pending: null,
        receipts: [...state.receipts, { kind, commandId: ticket.commandId, via }] });
    }
    if (active === session) save({ ...entry.state, status: 'held', reason: 'APPROVAL_EXPIRED' });
  }

  async function begin(resume) {
    const current = view();
    if (resume ? !current.canResume : !current.canStart) return current;
    const session = { controller: new AbortController() };
    active = session;
    publish(view());
    try {
      if (await approve({ resume, signal: session.controller.signal }) !== true ||
          active !== session) return view();
      if (!matchesJournalHead()) throw new Error('STALE_CHECKPOINT');
      // Time spent opening or reading the approval dialog consumes no work window.
      session.deadline = performance.now() + limits.approvalMs;
      const initial = resume ? { ...entry.state, approvalCount: entry.state.approvalCount + 1 }
        : { version: 1, runId: randomUUID(), planDigest, receipts: [], pending: null, approvalCount: 1 };
      save({ ...initial, status: 'running', reason: null });
      await run(session);
    } catch (error) {
      if (active === session && isSqliteBusy(error)) {
        // A relaunch hold still has its original durable ticket. Let the owner retry Resume.
        if (busyStatus !== 'held') {
          busyStatus = 'blocked';
          if (['running', 'checking'].includes(entry.state?.status)) {
            saveBoundary({ ...entry.state, status: 'held', reason: 'SQLITE_BUSY' });
          }
        }
      } else if (active === session && entry.state && matchesJournalHead()) {
        save({ ...entry.state, status: 'blocked', reason: 'INVALID_OBSERVATION' });
      } else if (active === session) {
        throw error;
      }
    } finally {
      if (active === session) {
        active = undefined;
        publish(view());
      }
    }
    return view();
  }

  function matchesJournalHead() {
    return journal.read().revision === entry.revision;
  }

  function fence() {
    const session = active;
    active = undefined;
    session?.controller.abort();
  }

  return Object.freeze({
    view,
    start: () => begin(false),
    resume: () => begin(true),
    stop() {
      if (!view().canStop) return view();
      fence();
      if (entry.state) saveBoundary({ ...entry.state, status: 'stopped', reason: null });
      else busyStatus = undefined;
      publish(view());
      return view();
    },
    interrupt() {
      fence();
      if (busyStatus === undefined && ['running', 'checking'].includes(entry.state?.status)) {
        saveBoundary({ ...entry.state, status: 'held', reason: 'INTERRUPTED' });
        publish(view());
      }
    },
  });
}
