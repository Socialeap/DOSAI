import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openLocalFixture } from './local-fixture.mjs';
import { audit, matches, PLAN } from './relay-contract.mjs';
import { openJournal } from './relay-journal.mjs';
import { createRelay } from './relay.mjs';

export const handoffId = PLAN.assignment;

export function openTaggedHandoff(root, {
  approve, publish = () => {}, emptyDeclineObserved = () => {}, lateReadbackObserved = () => {},
}) {
  const journal = openJournal(join(root, 'rehearsal.sqlite'));
  let fixture;
  try {
    fixture = openJournal(join(root, 'fixture.sqlite'));
    const local = openLocalFixture(fixture);
    function dashboard(view) {
      const details = { ...view, handoffId, result: null };
      if (!view.verified) return details;

      const checkpoint = journal.read().state;
      const receipt = checkpoint.receipts.find(item => item.kind === 'audit');
      const saved = fixture.read().state?.operations.find(({ ticket }) => ticket.kind === 'audit' &&
        ticket.handoffId === handoffId && ticket.runId === checkpoint.runId &&
        ticket.commandId === receipt?.commandId);
      if (!matches(saved?.value, audit)) return { ...details, phase: 'Saved audit could not be verified' };
      return { ...details, result: saved.value };
    }

    const relay = createRelay({
      plan: PLAN,
      journal,
      limits: { approvalMs: 900_000, operationMs: 30_000, observations: 4, observeDelayMs: 350 },
      transport: {
        ...local,
        async perform(ticket, signal) {
          if (ticket.kind !== 'follow') return local.perform(ticket, signal);
          const reply = await local.check(ticket, signal);
          // Deliver a real fixture readback late, even if Stop has already fenced it.
          await delay(24_000, undefined, { ref: false });
          lateReadbackObserved();
          return reply;
        },
      },
      async approve(request) {
        const approved = await approve(request);
        if (!approved && !request.signal.aborted && journal.read().revision === 0 &&
          fixture.read().revision === 0) emptyDeclineObserved();
        return approved;
      },
      publish(view) { publish(dashboard(view)); },
    });
    return Object.freeze({
      getSnapshot: () => dashboard(relay.view()),
      async start() { await relay.start(); },
      async resume() { await relay.resume(); },
      stop() { relay.stop(); },
      interrupt: relay.interrupt,
      close() {
        try {
          relay.interrupt();
        } finally {
          fixture.close();
          journal.close();
        }
      },
    });
  } catch (error) {
    fixture?.close();
    journal.close();
    throw error;
  }
}
