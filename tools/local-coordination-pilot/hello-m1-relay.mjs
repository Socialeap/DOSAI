import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseStrictJsonBytes } from '../../src/contracts/strict-json.ts';
import { check } from '../../src/main/hello-review/m1-contract.mjs';
import { openM1Store } from '../../src/main/hello-review/m1-store.mjs';
import { channel, directory } from './gemma-dashboard-relay.mjs';

export async function serveHello(profile, input, output, transportClosed) {
  const peer = channel(input, output);
  let store, link;
  try {
    await directory(profile);
    const hello = (await peer.line()).toString('latin1');
    check(/^DOSAI-HELLO-M1-1 [0-9a-f]{64}$/.test(hello) && !peer.bytes.length);
    store = openM1Store(join(profile, 'hello-m1'));
    link = store.offer();
    let assignment;
    await peer.until(() => {
      check(!peer.bytes.length && !peer.ended);
      assignment = store.claim(link);
      return !!assignment;
    }, 120);
    link.close();
    store.waiting(link);
    peer.send(hello.slice(-64) + ' ' + JSON.stringify(assignment) + '\n');
    let pulse = performance.now();
    await peer.until(() => {
      store.waiting(link);
      check(peer.bytes.length <= 1024);
      if (peer.ended) return true;
      if (performance.now() - pulse >= 1000) {
        peer.send('\n');
        pulse = performance.now();
      }
      return false;
    }, 300);
    const result = parseStrictJsonBytes(peer.bytes);
    check(peer.bytes.equals(Buffer.from(JSON.stringify(result) + '\n')));
    output.end();
    check(await Promise.race([transportClosed(), delay(3000, false, { ref: false })]) === true);
    store.accept(link, result);
  } finally {
    peer.close();
    try {
      if (link) {
        store.hold(link.id);
        link.close();
      }
    } finally { store?.close(); }
  }
}
