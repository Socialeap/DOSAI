// One synthetic review over operator-paired streams. The endpoints cannot
// establish a network connection, launch a model, or grant reviewer authority.
import { randomBytes } from 'node:crypto';
import { lstat, open, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseStrictJsonBytes } from '../../src/contracts/strict-json.ts';
import { createGemmaAssignmentStore } from '../../src/main/review/gemma-assignment-store.ts';
import { validateGemmaAssignment } from '../../src/main/review/gemma-assignment.ts';
import { parseGemmaReceipt } from '../../src/main/review/gemma-fixture-store.ts';
import { readLocalReviewFile } from '../../src/main/review/report-intake.ts';

function check(ok) {
  if (!ok) throw new Error('Gemma relay held.');
}

export async function directory(root) {
  const info = await lstat(root);
  check(isAbsolute(root) && await realpath(root) === root && info.isDirectory() &&
    info.uid === process.getuid() && !(info.mode & 0o077));
}

export function channel(input, output) {
  let bytes = Buffer.alloc(0);
  let failed = false;
  let ended = false;
  let total = 0;
  const fail = () => { failed = true; };
  input.on('error', fail);
  output.on('error', fail);
  input.on('end', () => { ended = true; });
  input.on('close', () => { if (!ended) fail(); });
  input.on('data', chunk => {
    if (failed) return;
    if (!Buffer.isBuffer(chunk) || (total += chunk.length) > 2048) {
      fail();
      input.pause();
      return;
    }
    bytes = Buffer.concat([bytes, chunk]);
  });

  return {
    get ended() { return ended; },
    get bytes() { return bytes; },
    async until(condition, seconds) {
      const deadline = performance.now() + seconds * 1000;
      for (;;) {
        check(!failed && performance.now() < deadline);
        if (await condition()) {
          check(!failed && performance.now() < deadline);
          return;
        }
        check(!ended);
        await delay(100);
      }
    },
    takeProgress() {
      if (bytes[0] !== 64) return;
      const end = bytes.indexOf(10);
      if (end < 0) { check(bytes.length < 96 && !ended); return; }
      check(end < 96);
      const line = bytes.subarray(0, end).toString('latin1');
      bytes = bytes.subarray(end + 1);
      const match = /^@([a-f0-9]{64}) (delivered|requested|approved|denied|failed)$/.exec(line);
      check(match);
      return { digest: match[1], step: match[2] };
    },
    async line(guard) {
      await this.until(() => {
        guard?.();
        return bytes.includes(10);
      }, 125);
      const end = bytes.indexOf(10);
      const line = bytes.subarray(0, end);
      bytes = bytes.subarray(end + 1);
      check(!ended && line.length <= 512);
      return line;
    },
    send(data) {
      check(!failed && !ended && !output.destroyed && output.write(data));
    },
    close() {
      input.destroy();
      output.end();
    },
  };
}

export async function serveDashboard(profile, input, output, transportClosed = async () => true) {
  const peer = channel(input, output);
  let store;
  let link;
  try {
    await directory(profile);
    const hello = (await peer.line()).toString('latin1');
    check(/^DOSAI-GEMMA-1 [0-9a-f]{64}$/.test(hello) && !peer.bytes.length);
    const nonce = hello.slice(hello.indexOf(' ') + 1);
    store = createGemmaAssignmentStore(profile);
    const initialRevision = await store.prepareIssue();
    link = store.offer();
    await peer.until(async () => {
      check(!peer.bytes.length && store.currentLink().id === link.id);
      const saved = await store.get();
      if (!saved || saved.status === 'stopped') {
        if (saved) check(await store.prepareIssue() === initialRevision);
        return false;
      }
      check(saved.status === 'm1-queued' && saved.linkId === link.id);
      return true;
    }, 120);
    const assignment = await store.claim(link.id);
    link.close();
    const current = async () => {
      const saved = await store.get();
      return saved?.status === 'm1-waiting' && saved.linkId === link.id;
    };
    check(await current() && !peer.bytes.length);
    peer.send(nonce + ' ' + JSON.stringify(assignment) + '\n');
    let pulse = performance.now();
    await peer.until(async () => {
      check(await current() && peer.bytes.length <= 1024);
      if (peer.ended) return true;
      if (performance.now() - pulse >= 1000) {
        peer.send('\n');
        pulse = performance.now();
      }
      return false;
    }, 300);
    // EOF, a single canonical result and the outstanding claim are required.
    check(peer.bytes.equals(Buffer.from(JSON.stringify(parseStrictJsonBytes(peer.bytes)) + '\n')));
    output.end();
    check(await Promise.race([transportClosed(), delay(3000, false, { ref: false })]));
    return await store.accept(link.id, peer.bytes);
  } finally {
    peer.close();
    try {
      if (link) {
        await store.hold(link.id);
        link.close();
      }
    } finally {
      store?.close();
    }
  }
}

async function exists(path) {
  try { await lstat(path); return true; } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}

const fresh = { flag: 'wx', mode: 0o600 };

// The mailbox only deposits data and watches for an independently approved
// result. A disconnected channel is never reused, including after a crash.
export async function serveMailbox(stage, input, output, hello = false) {
  const tracked = hello === 'tracked';
  const contract = hello ? await import('../../src/main/hello-review/m1-contract.mjs') : null;
  const peer = channel(input, output);
  let heartbeat;
  try {
    check(/^\/private\/tmp\/dosai-gemma-pilot\.[a-zA-Z0-9]+$/.test(stage));
    await directory(stage);
    for (const name of ['attempt-used', 'result.json', 'assignment.json', 'relay-assignment.json', 'relay-ended', 'relay-result-ready']) {
      check(!await exists(join(stage, name)));
    }
    heartbeat = await open(join(stage, 'relay-active'), 'wx', 0o600);
    const nonce = randomBytes(32).toString('hex');
    peer.send((tracked ? 'DOSAI-HELLO-M1-2 ' : hello ? 'DOSAI-HELLO-M1-1 ' : 'DOSAI-GEMMA-1 ') + nonce + '\n');
    const line = await peer.line();
    check(line.subarray(0, 65).toString('latin1') === nonce + ' ');
    const assignment = await (contract?.validateAssignment ?? validateGemmaAssignment)(parseStrictJsonBytes(line.subarray(65)));
    check(line.equals(Buffer.from(nonce + ' ' + JSON.stringify(assignment))));
    await heartbeat.writeFile(assignment.assignmentSha256);
    await writeFile(join(stage, 'relay-assignment.json'), JSON.stringify(assignment), fresh);
    const digest = assignment.assignmentSha256;
    const notify = step => peer.send('@' + digest + ' ' + step + '\n');
    if (tracked) notify('delivered');
    let requested = false;
    let approved = false;
    async function marker(step) {
      const file = join(stage, 'hello-' + step + '-' + digest);
      if (!await exists(file)) return false;
      const info = await lstat(file);
      check(info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o077));
      return true;
    }
    const result = join(stage, 'result.json');
    let seen = 0;
    let last = performance.now();
    await peer.until(async () => {
      check(!peer.ended && performance.now() - last < 5000 && peer.bytes.every(byte => byte === 10));
      if (peer.bytes.length > seen) {
        seen = peer.bytes.length;
        last = performance.now();
        const now = new Date();
        await heartbeat.utimes(now, now);
      }
      const ready = await exists(join(stage, 'relay-result-ready'));
      if (tracked) {
        if (!requested && await marker('requested')) { notify('requested'); requested = true; }
        if (requested && await marker('denied')) {
          check(!approved);
          notify('denied');
          return true;
        }
        if (requested && !approved && await marker('approved')) { notify('approved'); approved = true; }
        if (await marker('failed')) { notify('failed'); return true; }
      }
      if (!ready) return false;
      const bytes = await readLocalReviewFile(result, '.json');
      if (tracked && (!approved || parseStrictJsonBytes(bytes).status !== 'COMPLETED')) {
        notify('failed');
        return true;
      }
      if (contract) contract.validateReceipt(assignment, parseStrictJsonBytes(bytes));
      else await parseGemmaReceipt(bytes, assignment);
      check(bytes.equals(Buffer.from(JSON.stringify(parseStrictJsonBytes(bytes)) + '\n')));
      check(!peer.ended);
      peer.send(bytes);
      return true;
    }, 300);
  } finally {
    peer.close();
    if (heartbeat) {
      await heartbeat.close();
      await writeFile(join(stage, 'relay-ended'), '', fresh);
    }
  }
}

if (import.meta.main) {
  try {
    const [mode, root, ...extra] = process.argv.slice(2);
    check(process.versions.node === '24.18.0' && process.platform === 'darwin' && process.arch === 'arm64' &&
      !process.stdin.isTTY && !process.stdout.isTTY && !extra.length && root);
    check(['--dashboard', '--mailbox', '--hello-mailbox', '--tracked-hello-mailbox'].includes(mode));
    if (mode === '--dashboard') await serveDashboard(root, process.stdin, process.stdout);
    else await serveMailbox(root, process.stdin, process.stdout, mode === '--tracked-hello-mailbox' ? 'tracked' : mode === '--hello-mailbox');
  } catch {
    console.error('DOSAI_GEMMA_RELAY_HELD');
    process.exitCode = 1;
  }
}
