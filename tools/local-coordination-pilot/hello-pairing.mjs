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
    id = store.arm();
    const deadline = performance.now() + 120_000;
    for (;;) {
      const { invite, pairing } = store.connection();
      check(invite === id && performance.now() < deadline);
      if (pairing === 'connecting') break;
      check(pairing === 'armed');
      await delay(200);
    }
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
