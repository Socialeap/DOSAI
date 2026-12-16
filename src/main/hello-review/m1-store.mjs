import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { openJournal } from '../tagged-handoff/relay-journal.mjs';
import { assignmentFor, check, summary, validateAssignment, validateReceipt } from './m1-contract.mjs';

const fresh = (until, span) => Number.isSafeInteger(until) && until > Date.now() && until <= Date.now() + span;
const pending = status => ['queued', 'waiting'].includes(status);

// Separate from rehearsal history. An operator offer cannot replace a saved review.
// Each role owns one end of the link. Neither may resume a previous claim.
export function openM1Store(root) {
  const reviews = openJournal(join(root, 'reviews.sqlite'));
  let links, pulses;
  try {
    links = openJournal(join(root, 'offers.sqlite'));
    pulses = openJournal(join(root, 'owner.sqlite'));
  } catch (error) {
    reviews.close();
    links?.close();
    throw error;
  }
  function read() {
    const entry = reviews.read();
    const { state, revision } = entry;
    if (!revision && state === null) return entry;
    const { assignment, status, expires, receipt } = state;
    validateAssignment(assignment);
    check(isDeepStrictEqual(state, { assignment, status, expires, receipt }));
    check(['queued', 'waiting', 'held', 'stopped', 'complete'].includes(status));
    check(pending(status) ? Number.isSafeInteger(expires) : expires === null);
    if (status === 'complete') validateReceipt(assignment, receipt);
    else check(receipt === null);
    return entry;
  }
  function save({ revision, state }, status, expires = null, receipt = null) {
    reviews.append(revision, { assignment: state.assignment, status, expires, receipt });
  }
  function offer() {
    const { revision, state } = read();
    check(!pending(state?.status) && state?.status !== 'held');
    const prev = links.read();
    check(!fresh(prev.state?.expires, 120_000));
    const id = randomUUID();
    const link = { id, expires: Date.now() + 120_000, revision };
    const saved = links.append(prev.revision, link);
    return { ...link, close() {
      if (links.read().revision === saved.revision) links.append(saved.revision, null);
    } };
  }
  function proposal() {
    const { revision, state } = read();
    const link = links.read().state;
    check(!pending(state?.status) && state?.status !== 'held' &&
      link?.revision === revision && fresh(link.expires, 120_000));
    return { revision, assignment: assignmentFor(link.id) };
  }
  function pulse(assignment, first = false) {
    const { state } = read();
    if (!pending(state?.status) || state.assignment.assignmentSha256 !== assignment.assignmentSha256) return false;
    if (!first && !alive(state)) return false;
    pulses.append(pulses.read().revision, { id: assignment.assignmentSha256, until: Date.now() + 4000 });
    return true;
  }
  function alive(state) {
    const beat = pulses.read().state;
    return fresh(state.expires, state.status === 'queued' ? 30_000 : 300_000) &&
      beat?.id === state.assignment.assignmentSha256 && fresh(beat.until, 4000);
  }
  function queue({ revision, assignment }) {
    const link = links.read().state;
    validateAssignment(assignment);
    check(read().revision === revision && link?.revision === revision && link.id === assignment.linkId && fresh(link.expires, 120_000));
    save({ revision, state: { assignment } }, 'queued', Math.min(link.expires, Date.now() + 30_000));
    check(pulse(assignment, true));
  }
  function claim(link) {
    const entry = read();
    if (entry.revision === link.revision) {
      check(links.read().state?.id === link.id && fresh(link.expires, 120_000));
      return null;
    }
    const { state } = entry;
    check(state.status === 'queued' && state.assignment.linkId === link.id &&
      links.read().state?.id === link.id && fresh(state.expires, 30_000));
    if (pulses.read().state?.id !== state.assignment.assignmentSha256) return null;
    check(alive(state));
    save(entry, 'waiting', Date.now() + 300_000);
    return state.assignment;
  }
  function waiting(link) {
    const entry = read();
    check(entry.state?.status === 'waiting' && entry.state.assignment.linkId === link.id && alive(entry.state));
    return entry;
  }
  function accept(link, value) {
    const entry = waiting(link);
    const receipt = validateReceipt(entry.state.assignment, value);
    check(alive(entry.state));
    save(entry, 'complete', null, receipt);
  }
  function fence(target, next) {
    // A claim can race Stop. Retry only the same fence, never the send.
    for (let i = 0; i < 3; i++) {
      const entry = read();
      const state = entry.state;
      if (!state || state.assignment.linkId !== target ||
        !(pending(state.status) || (state.status === 'held' && next === 'stopped'))) return;
      try { return save(entry, next); } catch (error) {
        if (error.message !== 'STALE_CHECKPOINT') throw error;
      }
    }
    throw new Error('M1 fence unconfirmed.');
  }
  function snapshot() {
    const { state } = read();
    if (!state) return { status: 'idle' };
    const { status, receipt, assignment } = state;
    return {
      status: pending(status) && !alive(state) ? 'held' : status, linkId: assignment.linkId,
      assignmentId: assignment.assignmentId, digest: assignment.assignmentSha256,
      ...(receipt && { reportStatus: receipt.report.status, findings: receipt.report.examples.length,
        recommendation: summary(receipt.report), reportSha256: receipt.report.reportSha256 }),
    };
  }
  return { offer, proposal, queue, pulse, claim, waiting, accept, snapshot,
    hold: id => fence(id, 'held'), stop: id => fence(id, 'stopped'),
    close() { reviews.close(); links.close(); pulses.close(); } };
}

export function openM1Dashboard(root, approve) {
  const store = openM1Store(root);
  let approval, beat, owned, displayed;
  function getM1() {
    const { linkId, ...view } = store.snapshot();
    displayed = linkId;
    return view;
  }
  function interrupt() {
    approval?.abort();
    clearInterval(beat);
    if (owned) store.hold(owned);
    owned = undefined;
  }
  async function sendM1() {
    check(!approval);
    const proposed = store.proposal();
    const { assignment } = proposed;
    const controller = new AbortController();
    approval = controller;
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
      const answer = await approve(assignment.assignmentId, assignment.assignmentSha256, signal);
      signal.throwIfAborted();
      if (answer !== assignment.assignmentSha256) return getM1();
      store.queue(proposed);
      clearInterval(beat);
      owned = assignment.linkId;
      beat = setInterval(() => {
        try {
          if (store.pulse(assignment)) return;
        } catch { /* No heartbeat means the relay must disconnect. */ }
        clearInterval(beat);
      }, 750);
      return getM1();
    } finally { approval = undefined; }
  }
  function stopM1() {
    approval?.abort();
    const id = owned ?? displayed;
    if (id) store.stop(id);
    clearInterval(beat);
    owned = undefined;
    return getM1();
  }
  return { getM1, sendM1, stopM1, interrupt, close() {
    try { interrupt(); } finally { store.close(); }
  } };
}
