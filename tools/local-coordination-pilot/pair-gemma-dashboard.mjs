// Operator only. This entry point never runs inside the desktop or the reviewer.
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { serveDashboard } from './gemma-dashboard-relay.mjs';

export function mailboxArguments(stage, hello = false) {
  if (typeof stage !== 'string' || !/^\/private\/tmp\/dosai-gemma-pilot\.[a-zA-Z0-9]{8}$/.test(stage)) {
    throw new Error('A fresh private M1 stage is required.');
  }
  // SSH uses a remote shell. Only a validated alphanumeric stage suffix varies.
  const profile = '(version 1) (allow default) (deny network*) (deny process-fork) ' +
    '(deny file-write* (require-not (subpath "' + stage + '"))) (deny file-read* (subpath "/Users"))';
  const mailbox = stage + '/source/tools/local-coordination-pilot/gemma-dashboard-relay.mjs';
  return [
    '-F', '/dev/null', '-a', '-T', '-x',
    '-o', 'ControlPath=none', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=6', '-o', 'ConnectionAttempts=1',
    '-o', 'PreferredAuthentications=publickey', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
    '-o', 'UseKeychain=yes', '-o', 'AddKeysToAgent=no',
    '-i', join(homedir(), '.ssh/id_ed25519_codex_m1'), 'macmini',
    'test "$(/usr/sbin/sysctl -n hw.model)" = Macmini9,1 && cd ' + stage +
    ' && exec /usr/bin/env -i HOME=' + stage + ' PATH=/usr/bin:/bin /usr/bin/sandbox-exec -p \'' +
    profile + '\' ' + stage + '/node-24.18.0 ' + mailbox + (hello ? ' --hello-mailbox ' : ' --mailbox ') + stage,
  ];
}

async function pair() {
  const args = process.argv.slice(2);
  const hello = args[0] === '--hello';
  const [stage, ...extra] = hello ? args.slice(1) : args;
  if (process.versions.node !== '24.18.0' || process.platform !== 'darwin' || process.arch !== 'arm64' ||
      extra.length || !process.stdin.isTTY || !process.stdout.isTTY || process.env.SSH_CONNECTION ||
      process.env.SSH_TTY || process.env.NODE_OPTIONS) throw new Error('Local operator required.');
  const profile = join(homedir(), 'Library/Application Support/DOSAI');
  const serve = hello ? (await import('./hello-m1-relay.mjs')).serveHello : serveDashboard;
  const child = spawn('/usr/bin/ssh', mailboxArguments(stage, hello), {
    env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'ignore'], timeout: 435_000, killSignal: 'SIGKILL',
  });
  const closed = new Promise(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 0));
  });
  try {
    await serve(profile, child.stdout, child.stdin, () => closed);
    console.log(hello ? 'One matching Hello! reviewer report saved.' : 'One matching synthetic receipt saved.');
  } finally {
    if (child.exitCode === null) child.kill();
    await closed;
  }
}

if (import.meta.main) {
  try { await pair(); } catch {
    console.error('M1 relay closed without confirmation. Check DOSAI before any new assignment. No automatic retry.');
    process.exitCode = 1;
  }
}
