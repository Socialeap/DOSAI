import { spawn } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openProject } from '../coordination-prototype/project-store.mjs';
import { createPilotBroker, pilotRoles } from './broker.mjs';

const domain = 'DOSAI/offline-startup-binding/v1\0';
const tagBytes = 32;
const peerPath = fileURLToPath(new URL('./protected-startup-peer.py', import.meta.url));
const timeoutMs = 30_000;

function tag(seed, session, actor, phase) {
  const scope = Buffer.concat([Buffer.from(`${domain}${actor}\0`), session]);
  const key = createHmac('sha256', seed).update(scope).update(`\0key:${phase}`).digest();
  try {
    return createHmac('sha256', key).update(scope).update(`\0proof:${phase}`).digest();
  } finally {
    key.fill(0);
  }
}

// The supervisor's role selection is part of the challenge. The only bytes
// read from this channel are the adapter's fixed-size readiness proof.
export function verifyStartupBinding(broker, actor, child, signal) {
  return new Promise((resolve, reject) => {
    const seed = randomBytes(tagBytes);
    const session = randomBytes(tagBytes);
    const channel = child.stdio[3];
    const proof = Buffer.alloc(tagBytes);
    let received = 0;
    let admitted = false;
    let failed = false;
    let ended = false;

    function cancel() {
      if (failed) return;
      failed = true;
      channel.destroy();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }

    const deadline = setTimeout(cancel, timeoutMs);
    signal.addEventListener('abort', cancel, { once: true });
    child.on('error', cancel);
    channel.on('error', cancel);
    channel.on('end', () => { ended = true; });
    channel.on('data', chunk => {
      if (failed) return;
      if (received + chunk.length > proof.length) return cancel();
      chunk.copy(proof, received);
      received += chunk.length;
      if (received !== proof.length) return;

      try {
        if (!timingSafeEqual(proof, tag(seed, session, actor, 'ready'))) return cancel();
        const endpoint = broker.bindStartup(actor);
        try {
          if (endpoint.tools().length !== 0) return cancel();
        } finally {
          endpoint.close();
        }
        admitted = true;
        channel.end(tag(seed, session, actor, 'ack'));
      } catch {
        cancel();
      }
    });
    child.once('close', (code, exitSignal) => {
      clearTimeout(deadline);
      signal.removeEventListener('abort', cancel);
      seed.fill(0);
      proof.fill(0);
      if (failed || !admitted || !ended || code !== 0 || exitSignal !== null) {
        reject(new Error(`Protected ${actor} startup binding held.`));
      } else {
        resolve();
      }
    });

    if (signal.aborted) return cancel();
    const bootstrap = Buffer.concat([seed, session]);
    channel.write(bootstrap, error => {
      bootstrap.fill(0);
      if (error) cancel();
    });
  });
}

function bindPeer(broker, actor, binary, signal) {
  signal.throwIfAborted();
  const child = spawn('/usr/bin/python3', ['-I', '-B', peerPath, actor, binary, realpathSync(process.execPath)], {
    env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
  });
  return verifyStartupBinding(broker, actor, child, signal);
}

async function run(args, signal) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || process.versions.node !== '24.18.0' ||
      args.length !== 2 || !args.every(isAbsolute)) {
    throw new Error('Use pinned Apple silicon Node 24.18.0 and two absolute client paths.');
  }
  const [codex, claude] = args;
  const { lead, review } = pilotRoles();
  const root = mkdtempSync('/private/tmp/dosai-protected-startup-');
  try {
    const project = openProject(join(root, 'startup.sqlite'), { mode: 'local-mcp-review' });
    try {
      project.start(pilotRoles());
      const broker = createPilotBroker(project, { lifetimeMs: 2 * timeoutMs });
      try {
        await bindPeer(broker, lead, codex, signal);
        await bindPeer(broker, review, claude, signal);
      } finally {
        const saved = broker.stop();
        if (saved.phase !== 'stopped' || saved.events.length !== 0) throw new Error('Startup fixture ledger changed.');
      }
    } finally {
      project.close();
    }
  } finally {
    rmSync(root, { recursive: true });
  }
  return { status: 'PASS', scope: 'PROTECTED_SIGNED_OUT_STARTUP', bindings: { lead, review }, broker_tools: 0,
    startup_bindings_revoked: true, broker_events: 0, inference_requests: 0, live_launch_permitted: false };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    process.stdout.write(`${JSON.stringify(await run(process.argv.slice(2), stop.signal))}\n`);
  } catch {
    process.stderr.write('HOLD. Protected signed-out startup binding could not be verified.\n');
    process.exitCode = 2;
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
