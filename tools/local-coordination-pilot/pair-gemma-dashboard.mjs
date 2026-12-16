// Operator only. This entry point never runs inside the desktop or the reviewer.
import { execFile, spawn } from 'node:child_process';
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
    profile + '\' ' + stage + '/node-24.18.0 ' + mailbox + (hello === 'tracked' ? ' --tracked-hello-mailbox ' : hello ? ' --hello-mailbox ' : ' --mailbox ') + stage,
  ];
}

async function probeM1(stage, manifest, reviewerHash) {
  const { probeScript } = await import('./hello-shortcuts.mjs');
  const input = probeScript(stage, manifest, reviewerHash);
  const args = mailboxArguments(stage).slice(0, -1);
  return new Promise(resolve => {
    const child = execFile('/usr/bin/ssh', [...args, '/bin/zsh -f -s'], {
      timeout: 12_000, killSignal: 'SIGKILL', maxBuffer: 4096, env: { PATH: '/usr/bin:/bin' },
    }, (error, stdout) => {
      if (error?.code === 75) resolve('memory');
      else if (error?.code === 255) resolve('unreachable');
      else resolve(!error && stdout === 'DOSAI_READY\n' ? 'ready' : 'unavailable');
    });
    child.stdin.on('error', () => resolve('unreachable'));
    child.stdin.end(input);
  });
}

async function pair() {
  const args = process.argv.slice(2);
  const tracked = args[0] === '--arm-hello';
  const hello = tracked || args[0] === '--hello';
  const [stage, ...extra] = hello ? args.slice(1) : args;
  if (process.versions.node !== '24.18.0' || process.platform !== 'darwin' || process.arch !== 'arm64' ||
      extra.length !== (tracked ? 2 : 0) || !process.stdin.isTTY || !process.stdout.isTTY || process.env.SSH_CONNECTION ||
      process.env.SSH_TTY || process.env.NODE_OPTIONS) throw new Error('Local operator required.');
  const profile = join(homedir(), 'Library/Application Support/DOSAI');
  if (tracked) {
    const { awaitDashboardPair } = await import('./hello-pairing.mjs');
    return awaitDashboardPair(profile, () => probeM1(stage, ...extra),
      id => connect(profile, stage, hello, id));
  }
  return connect(profile, stage, hello);
}

async function connect(profile, stage, hello, invite) {
  const serve = hello ? (await import('./hello-m1-relay.mjs')).serveHello : serveDashboard;
  const child = spawn('/usr/bin/ssh', mailboxArguments(stage, invite ? 'tracked' : hello), {
    env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'ignore'], timeout: 435_000, killSignal: 'SIGKILL',
  });
  const closed = new Promise(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 0));
  });
  try {
    await serve(profile, child.stdout, child.stdin, () => closed, invite);
    console.log(hello ? 'One matching Hello! reviewer report saved.' : 'One matching synthetic receipt saved.');
  } finally {
    if (child.exitCode === null) child.kill();
    await closed;
  }
}

if (import.meta.main) {
  try { await pair(); } catch (error) {
    console.error(error?.code === 'HELLO_M1_INTAKE_STOPPED'
      ? 'DOSAI intake stopped. Verify worker exit on the M1.'
      : 'M1 relay closed without a verified result. Check DOSAI before any new assignment. No automatic retry.');
    process.exitCode = 1;
  }
}
