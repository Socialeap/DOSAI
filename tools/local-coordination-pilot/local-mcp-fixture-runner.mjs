import { fork } from 'node:child_process';
import { openMcpSession } from './mcp-session.mjs';

const program = new URL('./local-mcp-fixture-client.mjs', import.meta.url);
const deadlineMs = 4_000;
const maxFrames = 96;
const maxFrameBytes = 4_096;

async function runFixture(broker, actor, role, signal, publish) {
  signal.throwIfAborted();
  const rpc = openMcpSession(broker.bind(actor));
  try {
    await new Promise((resolve, reject) => {
      const child = fork(program, [role], {
        execArgv: [],
        env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      let failed = false;
      let frameCount = 0;

      function cancel() {
        if (failed) return;
        failed = true;
        rpc.close();
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }

      child.on('error', cancel);
      child.on('message', frame => {
        if (failed) return;
        try {
          if (typeof frame !== 'string' || Buffer.byteLength(frame) > maxFrameBytes || ++frameCount > maxFrames) {
            cancel();
            return;
          }
          const answer = rpc.handle(Buffer.from(frame));
          if (answer?.error || answer?.result?.isError) {
            cancel();
            return;
          }
          publish();
          if (!failed && answer !== undefined) child.send(answer, error => { if (error) cancel(); });
        } catch {
          cancel();
        }
      });
      child.once('close', (code, exitSignal) => {
        signal.removeEventListener('abort', cancel);
        if (failed || code !== 0 || exitSignal !== null) {
          reject(new Error('Local coordination fixture did not close cleanly.'));
        } else {
          resolve();
        }
      });
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
    });
  } finally {
    rpc.close();
  }
}

// These repository-owned clients inherit only their private IPC channels.
export async function runLocalMcpFixtureReview(broker, roles, { signal, publish, requireContext = false }) {
  const cleanup = new AbortController();
  const sessionSignal = AbortSignal.any([signal, cleanup.signal, AbortSignal.timeout(deadlineMs)]);
  const paired = requireContext && roles.test !== undefined;
  const workers = [
    runFixture(broker, roles.lead, paired ? 'paired-lead' : 'lead', sessionSignal, publish),
    runFixture(broker, roles.review, requireContext ? 'scoped-specialist' : 'specialist', sessionSignal, publish),
  ];
  if (paired) workers.push(runFixture(broker, roles.test, 'coverage-specialist', sessionSignal, publish));
  try {
    await Promise.all(workers);
    sessionSignal.throwIfAborted();
  } finally {
    cleanup.abort();
    await Promise.allSettled(workers);
  }
}

export async function runLocalMcpFixtureResume(broker, actor, task, { signal, publish }) {
  const sessionSignal = AbortSignal.any([signal, AbortSignal.timeout(deadlineMs)]);
  await runFixture(broker, actor, task === 'test' ? 'resume-coverage' : 'resume-review', sessionSignal, publish);
  sessionSignal.throwIfAborted();
}

export async function runLocalMcpFixtureAcknowledgment(broker, lead, { signal, publish }) {
  const sessionSignal = AbortSignal.any([signal, AbortSignal.timeout(deadlineMs)]);
  await runFixture(broker, lead, 'inbox-lead', sessionSignal, publish);
  sessionSignal.throwIfAborted();
}
