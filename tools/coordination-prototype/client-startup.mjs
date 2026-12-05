import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pilotRoles } from '../local-coordination-pilot/broker.mjs';
import { hydrogenModel } from '../local-coordination-pilot/antigravity-sdk-fixture.mjs';

const supervisor = fileURLToPath(new URL('../local-coordination-pilot/dashboard-client-startup.py', import.meta.url));
const ready = 'CLIENTS_READY\n';
const stopped = 'CLIENTS_STOPPED\n';

function startClients(root, signal, onReady, googleAcp) {
  return new Promise(resolve => {
    const args = ['-I', '-B', supervisor, root];
    if (googleAcp) args.push('--google-acp');
    const child = spawn('/usr/bin/python3', args, {
      cwd: root, env: { PATH: '/usr/bin:/bin' }, shell: false,
      stdio: ['pipe', 'ignore', 'ignore', 'pipe'],
    });
    let output = '';
    let sawReady = false;
    let invalid = false;
    let statusEnded = false;
    const stop = () => child.stdin.end();
    // Leave room for preflight, two startup deadlines, the dwell and bounded cleanup.
    const deadline = setTimeout(() => child.kill('SIGTERM'), 110_000);
    child.stdin.on('error', () => { invalid = true; });
    const status = child.stdio[3];
    status.on('error', () => { invalid = true; stop(); });
    status.once('end', () => { statusEnded = true; });
    child.on('error', () => { invalid = true; });
    status.on('data', bytes => {
      if (invalid) return;
      if (bytes.length > ready.length + stopped.length - output.length) {
        invalid = true;
        stop();
        return;
      }
      output += bytes.toString();
      if (![ready + stopped, stopped].some(trace => trace.startsWith(output))) {
        invalid = true;
        stop();
        return;
      }
      if (!sawReady && output.startsWith(ready)) {
        sawReady = true;
        if (!signal.aborted) onReady();
      }
    });
    child.once('close', (code, exitSignal) => {
      clearTimeout(deadline);
      signal.removeEventListener('abort', stop);
      resolve(!invalid && statusEnded && code === 0 && exitSignal === null &&
        (output === ready + stopped || (signal.aborted && output === stopped)));
    });
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
  });
}

export function createClientStartupCheck(root, publish, { confirm, start = startClients, googleAcp = false }) {
  let attempt;
  let phase = 'idle';
  let workersReady = false;
  let notice;

  function view() {
    return {
      mode: 'client-check', reviewerModel: hydrogenModel, roles: pilotRoles('carbon'),
      phase, active: Boolean(attempt), workersReady, googleAcp, notice, events: [], tasks: {}, revision: 0,
    };
  }

  async function cycle({ signal }) {
    try {
      notice = 'Awaiting local approval';
      publish(view());
      if (signal.aborted || await confirm(signal) !== true || signal.aborted) {
        notice = signal.aborted ? 'Check cancelled' : 'Approval declined';
        return;
      }
      phase = 'running';
      notice = 'Checking client startup';
      publish(view());
      const clean = await start(root, signal, () => {
        if (signal.aborted) return;
        workersReady = true;
        notice = googleAcp ? 'Codex and Antigravity stdio ready' : 'Codex stdio ready. Hydrogen handshake held.';
        publish(view());
      }, googleAcp);
      phase = clean ? 'stopped' : 'blocked';
      notice = clean ? 'Client processes stopped' : 'Client startup or cleanup held';
    } catch {
      phase = 'blocked';
      notice = 'Client startup or cleanup held';
    } finally {
      workersReady = false;
      attempt = undefined;
      publish(view());
    }
  }

  async function run() {
    if (attempt || phase !== 'idle') return view();
    const controller = new AbortController();
    attempt = { controller, completion: Promise.resolve().then(() => cycle(controller)) };
    await attempt.completion;
    return view();
  }

  function stop() {
    if (attempt && !attempt.controller.signal.aborted) {
      attempt.controller.abort();
      workersReady = false;
      notice = 'Stopping client check';
      publish(view());
    }
    return view();
  }

  async function shutdown() {
    const completion = attempt?.completion;
    stop();
    await completion;
  }

  return Object.freeze({ view, run, stop, shutdown });
}
