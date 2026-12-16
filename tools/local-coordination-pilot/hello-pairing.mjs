// Imported only by the foreground operator. No renderer-provided arguments.
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openM1Store } from '../../src/main/hello-review/m1-store.mjs';
import { check } from '../../src/main/hello-review/m1-contract.mjs';
import { directory } from './gemma-dashboard-relay.mjs';

export async function awaitDashboardPair(profile, probe, connect) {
  await directory(profile);
  const store = openM1Store(join(profile, 'hello-m1'));
  let id;
  try {
    id = store.arm('standby');
    // Idle time is local only. A stopped or expired helper cannot renew an old link.
    while (store.maintainStandby(id)) await delay(500);
    const outcome = await probe();
    const current = store.connection();
    check(current.invite === id && current.pairing === 'connecting');
    if (outcome !== 'ready') {
      store.disconnect(id, ['memory', 'unreachable'].includes(outcome) ? outcome : 'unavailable');
      throw new Error('M1 preflight held.');
    }
    // An owner Stop during the probe prevents even opening the mailbox.
    await connect(id);
  } finally {
    try { if (id) store.disconnect(id, 'unreachable'); }
    finally { store.close(); }
  }
}
