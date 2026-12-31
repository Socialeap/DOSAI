import { createHash, randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { openJournal } from '../tagged-handoff/relay-journal.mjs';
import { assertion } from './hello-review.mjs';
import { assignmentFor, check, summary, validateAssignment, validateReceipt } from './m1-contract.mjs';

const fresh = (until, span) => Number.isSafeInteger(until) && until > Date.now() && until <= Date.now() + span;
// Local liveness only. Standby cannot authorize a probe or a transfer.
const standbyMs = 30_000;
const progressField = progress => progress === undefined ? {} : { progress };
const pending = status => ['queued', 'waiting'].includes(status);
const historyLimit = 12;
const activityLabels = {
  queued: 'Transfer approved',
  waiting: 'Assignment claimed',
  transferring: 'Relay claimed assignment',
  delivered: 'Assignment delivered',
  requested: 'M1 approval requested',
  approved: 'M1 approval recorded',
  denied: 'M1 approval declined',
  failed: 'Reviewer reported a failure',
  'approved-held': 'Reviewer held after approval',
  held: 'Review put on hold',
  stopped: 'Intake stopped',
  complete: 'Hello! report saved',
};

function decodeReview(entry) {
  const { state, revision } = entry;
  if (!revision && state === null) return entry;
  const { assignment, status, expires, receipt, progress } = state;
  if (progress !== undefined) {
    check(['transferring', 'delivered', 'requested', 'approved', 'denied', 'failed', 'approved-held'].includes(progress));
    if (status === 'complete') check(progress === 'approved');
  }
  validateAssignment(assignment);
  check(isDeepStrictEqual(state, { assignment, status, expires, receipt, ...progressField(progress) }));
  check(['queued', 'waiting', 'held', 'stopped', 'complete'].includes(status));
  check(pending(status) ? Number.isSafeInteger(expires) : expires === null);
  if (status === 'complete') validateReceipt(assignment, receipt);
  else check(receipt === null);
  return entry;
}

function leadCompletion({ revision, state }) {
  check(state?.status === 'complete');
  const { assignmentId, assignmentSha256 } = state.assignment;
  const { report } = state.receipt;
  const kind = 'hello-m1-lead-completion-v1';
  const deliveryId = createHash('sha256')
    .update(JSON.stringify([kind, assignmentSha256, report.reportSha256])).digest('hex');
  return { kind, recipient: 'local-lead', deliveryId, sourceRevision: revision, assignmentId, assignmentSha256,
    reportSha256: report.reportSha256, reportStatus: report.status,
    findings: report.examples.length, recommendation: summary(report) };
}

function reportExamples(report) {
  return report.examples.map(example => ({
    kind: assertion(example), sample: example.label.replaceAll('*', '😀'), limit: example.limit,
  }));
}

// Separate from rehearsal history. An operator offer cannot replace a saved review.
// Each role owns one end of the link. Neither may resume a previous claim.
export function openM1Store(root) {
  const reviews = openJournal(join(root, 'reviews.sqlite'));
  const leadPath = join(root, 'lead-completions.sqlite');
  let links, pulses, leadInbox;
  try {
    links = openJournal(join(root, 'offers.sqlite'));
    pulses = openJournal(join(root, 'owner.sqlite'));
  } catch (error) {
    reviews.close();
    links?.close();
    throw error;
  }
  const read = () => decodeReview(reviews.read());

  function confirmedSource(completion) {
    check(Number.isSafeInteger(completion?.sourceRevision) && completion.sourceRevision > 0);
    const source = reviews.readAt(completion.sourceRevision);
    check(source && isDeepStrictEqual(completion, leadCompletion(decodeReview(source))));
    return source;
  }

  // The validated complete checkpoint is the durable source. The local lead
  // receives a bounded projection in its own journal. No model or send port
  // participates. A crash before this append is recovered by the next read.
  function deliverToLead(entry) {
    if (entry.state?.status !== 'complete') return undefined;
    const delivery = leadCompletion(entry);
    leadInbox ??= openJournal(leadPath);
    const { revision, state } = leadInbox.read();
    if (revision) {
      confirmedSource(state);
      if (state.sourceRevision === delivery.sourceRevision) return state;
      check(state.sourceRevision < delivery.sourceRevision);
    }
    try {
      return leadInbox.append(revision, delivery).state;
    } catch (error) {
      // Two readers may reach the same pending completion. Only a winning
      // append of this very receipt counts as delivery. Never replay a send.
      if (error.message !== 'STALE_CHECKPOINT') throw error;
      const saved = leadInbox.read().state;
      check(isDeepStrictEqual(saved, delivery));
      return saved;
    }
  }

  function previousLeadReport(entry) {
    // An archive read must not recreate a missing completion or affect the current handoff.
    if (!entry.state || entry.state.status === 'complete') return undefined;
    try {
      if (!leadInbox && !lstatSync(leadPath, { throwIfNoEntry: false })) return undefined;
      leadInbox ??= openJournal(leadPath);
      const { revision, state } = leadInbox.read();
      if (!revision) return undefined;
      const source = confirmedSource(state);
      check(source.revision < entry.revision &&
        source.state.assignment.assignmentId !== entry.state.assignment.assignmentId);
      const { deliveryId, reportStatus, recommendation } = state;
      return { deliveryId, reportStatus, recommendation, examples: reportExamples(source.state.receipt.report) };
    } catch {
      return undefined;
    }
  }
  function save({ revision, state }, status, expires = null, receipt = null) {
    reviews.append(revision, { assignment: state.assignment, status, expires, receipt, ...progressField(state.progress) });
  }
  // Only the foreground operator can arm a fresh invitation. The renderer
  // receives no path, address, nonce or command. CAS fences stale decisions.
  function connection() {
    const { state } = links.read();
    if (!state) return {};
    const { id, expires, phase = 'paired' } = state;
    check(typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id));
    if (phase === 'paired') {
      const { revision, tracked } = state;
      check(Number.isSafeInteger(revision) && revision >= 0 && (tracked === undefined || typeof tracked === 'boolean'));
      check(isDeepStrictEqual(state, { id, expires, revision, ...(tracked === undefined ? {} : { tracked }) }));
    } else check(isDeepStrictEqual(state, { id, expires, phase }));
    check(['standby', 'armed', 'connecting', 'paired', 'unreachable', 'memory', 'unavailable', 'stopped'].includes(phase));
    if (!['standby', 'armed', 'connecting', 'paired'].includes(phase)) {
      check(expires === null);
      return { pairing: phase };
    }
    if (phase === 'standby') {
      return fresh(expires, standbyMs) ? { pairing: phase, invite: id } : { pairing: 'expired' };
    }
    if (!fresh(expires, phase === 'connecting' ? 30_000 : 120_000)) return { pairing: 'expired' };
    return { pairing: phase, pairExpires: expires, invite: id };
  }
  function arm(phase = 'armed') {
    check(phase === 'armed' || phase === 'standby');
    const current = read();
    const prev = links.read();
    check(!connection().invite && !pending(current.state?.status) && current.state?.status !== 'held');
    const id = randomUUID();
    links.append(prev.revision, { id, phase, expires: Date.now() + (phase === 'standby' ? standbyMs : 120_000) });
    return id;
  }
  function maintainStandby(id) {
    const { revision, state } = links.read();
    check(state?.id === id);
    if (state.phase === 'connecting' && fresh(state.expires, 30_000)) return false;
    check(state.phase === 'standby' && fresh(state.expires, standbyMs));
    if (state.expires - Date.now() <= standbyMs / 2) {
      try { links.append(revision, { id, phase: 'standby', expires: Date.now() + standbyMs }); }
      catch (error) {
        // A simultaneous click or Stop owns the newer revision. Never overwrite it.
        if (error.message !== 'STALE_CHECKPOINT') throw error;
      }
    }
    return true;
  }
  function request(id) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { revision, state } = links.read();
      check(state?.id === id && (state.phase === 'armed' || state.phase === 'standby'));
      check(fresh(state.expires, state.phase === 'standby' ? standbyMs : 120_000));
      try { return links.append(revision, { id, phase: 'connecting', expires: Date.now() + 30_000 }); }
      catch (error) {
        // Only recheck the same invitation if its idle heartbeat won the race.
        if (error.message !== 'STALE_CHECKPOINT' || state.phase !== 'standby' || attempt) throw error;
      }
    }
  }
  function disconnect(id, phase) {
    check(['unreachable', 'memory', 'unavailable', 'stopped'].includes(phase));
    for (let i = 0; i < 3; i++) {
      const { revision, state } = links.read();
      if (!id || state?.id !== id || !state.expires) return;
      if (phase === 'unreachable' && state.expires <= Date.now()) return;
      try { return links.append(revision, { id, phase, expires: null }); }
      catch (e) { if (e.message !== 'STALE_CHECKPOINT') throw e; }
    }
    throw new Error('Pairing stop unconfirmed.');
  }
  function offer(invite) {
    const { revision, state } = read();
    check(!pending(state?.status) && state?.status !== 'held');
    const prev = links.read();
    if (invite) check(prev.state?.phase === 'connecting' && prev.state.id === invite && fresh(prev.state.expires, 30_000));
    else check(!fresh(prev.state?.expires, 120_000));
    const id = invite ?? randomUUID();
    const link = { id, expires: Date.now() + 120_000, revision, tracked: Boolean(invite) };
    const saved = links.append(prev.revision, link);
    return { ...link, close() {
      if (links.read().revision === saved.revision) links.append(saved.revision, null);
    } };
  }
  function proposal() {
    const { revision, state } = read();
    const link = links.read().state;
    const connectionState = connection();
    check(connectionState.pairing === 'paired' && connectionState.invite === link?.id);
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
    const entry = read();
    const checkOffer = () => {
      const link = links.read().state;
      check(entry.revision === revision && link?.revision === revision &&
        link.id === assignment.linkId && fresh(link.expires, 120_000));
      return link;
    };
    validateAssignment(assignment);
    checkOffer();
    // Even if no dashboard poll saw the prior result, retain it before a new
    // assignment can take its place. Only the native-approved queue path calls this.
    deliverToLead(entry);
    const link = checkOffer();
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
    if (link.tracked) entry.state.progress = 'transferring';
    save(entry, 'waiting', Date.now() + 300_000);
    return state.assignment;
  }
  function waiting(link) {
    const entry = read();
    check(entry.state?.status === 'waiting' && entry.state.assignment.linkId === link.id && alive(entry.state));
    return entry;
  }
  function progress(link, digest, next) {
    const entry = waiting(link);
    const state = entry.state;
    check(link.tracked && state.assignment.assignmentSha256 === digest);
    const transitions = { transferring: ['delivered'], delivered: ['requested', 'failed'],
      requested: ['approved', 'denied', 'failed'], approved: ['failed'] };
    check(transitions[state.progress]?.includes(next));
    // Never erase the last positive approval on a subsequent worker failure.
    state.progress = next === 'failed' && state.progress === 'approved' ? 'approved-held' : next;
    save(entry, 'waiting', state.expires);
  }
  function accept(link, value) {
    const entry = waiting(link);
    check(link.tracked ? entry.state.progress === 'approved' : entry.state.progress === undefined);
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
  function view({ state }, completion) {
    if (!state) return { status: 'idle' };
    const { status, receipt, assignment, progress } = state;
    const effectiveStatus = pending(status) && !alive(state) ? 'held' : status;
    const outcome = effectiveStatus === 'held' ? (progress === 'denied' ? 'denied' : 'unknown') :
      { stopped: 'stopped', complete: 'completed' }[effectiveStatus];
    return {
      status: effectiveStatus, linkId: assignment.linkId,
      assignmentId: assignment.assignmentId, digest: assignment.assignmentSha256, ...progressField(progress),
      ...(outcome && { outcome }),
      ...(receipt && { reportStatus: receipt.report.status, findings: receipt.report.examples.length,
        recommendation: completion?.recommendation ?? summary(receipt.report), reportSha256: receipt.report.reportSha256 }),
      ...(completion && {
        leadDeliveryId: completion.deliveryId,
        leadReportExamples: reportExamples(receipt.report),
      }),
    };
  }
  function reviewActivity(entry) {
    const history = [];
    const oldest = Math.max(1, entry.revision - historyLimit + 1);
    for (let revision = entry.revision; revision >= oldest; revision--) {
      const state = (revision === entry.revision ? entry : decodeReview(reviews.readAt(revision))).state;
      const stage = state.status === 'waiting' ? state.progress ?? state.status : state.status;
      history.push({ id: `hello-${revision}`, label: activityLabels[stage] });
    }
    return history;
  }

  function leadSnapshot(includeActivity) {
    const entry = read();
    const completion = deliverToLead(entry);
    const previous = previousLeadReport(entry);
    const current = { ...view(entry, completion), ...(previous && { previousLeadReport: previous }) };
    if (!includeActivity) return current;
    try {
      return { ...current, activity: reviewActivity(entry) };
    } catch {
      return { ...current, activity: null };
    }
  }
  return { arm, maintainStandby, request, disconnect, connection, progress, offer, proposal, queue, pulse, claim, waiting, accept, leadSnapshot,
    snapshot: () => view(read()),
    hold: id => fence(id, 'held'), stop: id => fence(id, 'stopped'),
    close() { reviews.close(); links.close(); pulses.close(); leadInbox?.close(); } };
}

export function openM1Dashboard(root, approve, confirmPair) {
  const store = openM1Store(root);
  let approval, beat, owned, displayed, pairing, shownInvite;
  function getM1(includeActivity = false) {
    const { linkId, ...view } = store.leadSnapshot(includeActivity);
    displayed = linkId;
    const { invite, ...connection } = store.connection();
    shownInvite = invite;
    if (connection.pairing === 'paired' && invite === linkId) return view;
    return { ...view, ...connection };
  }
  async function pairM1() {
    check(!approval);
    const { invite, pairing: phase } = store.connection();
    check((phase === 'standby' || phase === 'armed') && invite);
    shownInvite = invite;
    const controller = new AbortController();
    approval = controller;
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
      const confirmed = await confirmPair(signal);
      signal.throwIfAborted();
      if (confirmed === true) {
        store.request(invite);
        pairing = invite;
      }
      return getM1();
    } finally { approval = undefined; }
  }
  function interrupt() {
    approval?.abort();
    clearInterval(beat);
    try { if (owned) store.hold(owned); }
    finally { store.disconnect(pairing, 'stopped'); }
    pairing = owned = undefined;
  }
  async function sendM1() {
    check(!approval);
    const proposed = store.proposal();
    const { assignment } = proposed;
    shownInvite = assignment.linkId;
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
    store.disconnect(shownInvite ?? pairing, 'stopped');
    pairing = undefined;
    clearInterval(beat);
    owned = undefined;
    return getM1();
  }
  return { getM1: () => getM1(true), pairM1, sendM1, stopM1, interrupt, close() {
    try { interrupt(); } finally { store.close(); }
  } };
}
