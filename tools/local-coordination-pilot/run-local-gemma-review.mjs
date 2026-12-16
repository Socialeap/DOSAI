import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, constants, lstat, mkdtemp, mkdir, open, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { validateGemmaAssignment } from './gemma-assignment-sync.mjs';
import { parseStrictJsonBytes } from '../../src/contracts/strict-json.ts';
import { readLocalReviewFile } from '../../src/main/review/report-intake.ts';
import {
  createBoundedGemmaReview, gemmaFailureSummary, gemmaLayoutFailure, gemmaPlanSha256,
  gemmaReplySchema, gemmaReviewPlan, requireGemmaMemory,
} from './gemma-review-preflight.mjs';

const exec = promisify(execFile);
const asset = 'llama-b13171-bin-macos-arm64.tar.gz';
const assetBytes = 17_281_988;
const swift = fileURLToPath(new URL('./gemma-review-approval.swift', import.meta.url));
const noNetwork = '(version 1) (allow default) (deny network*)';
// b13171 writes a space, the end-of-generation marker, and its final two newlines.
const completionTrailer = Buffer.from(' [end of text]\n\n\n');
const cloneModel = [
  'import ctypes, os, sys',
  'clone = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True).clonefile',
  'clone.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]',
  'clone.restype = ctypes.c_int',
  'if clone(os.fsencode(sys.argv[1]), os.fsencode(sys.argv[2]), 0) != 0:',
  '    error = ctypes.get_errno()',
  '    raise OSError(error, os.strerror(error))',
].join('\n');
const canaries = [
  'import errno, os, socket, sys',
  'def deny(callback):',
  '    try: callback()',
  '    except OSError as error:',
  '        if error.errno in (errno.EPERM, errno.EACCES): return',
  '        raise',
  '    raise RuntimeError("Sandbox canary unexpectedly allowed")',
  'with socket.socket() as listener:',
  '    deny(lambda: listener.bind(("127.0.0.1", 0)))',
  'with socket.socket() as client:',
  '    client.settimeout(1)',
  '    deny(lambda: client.connect(("127.0.0.1", 11434)))',
  'for protected_path in sys.argv[2:]:',
  '    deny(lambda: os.close(os.open(protected_path, os.O_RDONLY)))',
  'deny(lambda: os.close(os.open("unexpected-write-canary", os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)))',
  'with open(sys.argv[1], "rb") as model:',
  '    if model.read(4) != b"GGUF": raise RuntimeError("Unexpected model header")',
].join('\n');

function fileIdentity(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join(':');
}

async function fingerprint(path, expectedSize, copyTo) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n ||
        (expectedSize !== undefined && before.size !== BigInt(expectedSize))) {
      throw new Error('Unexpected Gemma input file.');
    }
    const hash = createHash('sha256');
    if (copyTo) {
      const bytes = await file.readFile();
      if (bytes.length !== expectedSize) throw new Error('Unexpected Gemma archive size.');
      hash.update(bytes);
      await writeFile(copyTo, bytes, { mode: 0o600, flag: 'wx' });
    } else {
      for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    }
    const after = await file.stat({ bigint: true });
    if (fileIdentity(after) !== fileIdentity(before)) {
      throw new Error('Gemma input changed during verification.');
    }
    return { digest: hash.digest('hex'), identity: fileIdentity(after) };
  } finally {
    await file.close();
  }
}

async function memoryReady(phase) {
  const { stdout } = await exec('/usr/bin/memory_pressure', ['-Q'], { timeout: 5_000 });
  const level = await exec('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 5_000 });
  requireGemmaMemory(stdout, level.stdout, phase);
}

function outputSizes({ stdout, stderr }) {
  return {
    stdoutBytes: Buffer.isBuffer(stdout) ? stdout.length : undefined,
    stderrBytes: Buffer.isBuffer(stderr) ? stderr.length : undefined,
  };
}

export function stripGemmaCliTrailer(stdout) {
  const bodyEnd = stdout.length - completionTrailer.length;
  if (bodyEnd >= 0 && stdout.subarray(bodyEnd).equals(completionTrailer)) {
    return stdout.subarray(0, bodyEnd);
  }
  return stdout;
}

export async function requireGemmaStage(stage) {
  if (!/^\/private\/tmp\/dosai-gemma-pilot\.[a-zA-Z0-9]+$/.test(stage)) {
    throw new Error('Use the staged private M1 pilot directory.');
  }
  const info = await lstat(stage);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700 ||
      await realpath(stage) !== stage) {
    throw new Error('Use the staged private M1 pilot directory.');
  }
}

export async function requireRelayActive(stage, digest) {
  const path = join(stage, 'relay-active');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    const age = Date.now() - info.mtimeMs;
    const bytes = Buffer.alloc(65);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || info.size !== 64 ||
        (info.mode & 0o077) || age < -100 || age >= 5000 ||
        (await file.read(bytes, 0, 65, 0)).bytesRead !== 64 ||
        bytes.subarray(0, 64).toString('latin1') !== digest) throw new Error('The M1 relay is inactive.');
    try {
      await lstat(join(stage, 'relay-ended'));
      throw new Error('The M1 relay has stopped.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  } finally {
    await file.close();
  }
}

// execFile's signal abort may send SIGTERM regardless of its timeout killSignal.
// Keep the timeout as a backstop. Only signal the owned, no-fork child.
export function superviseGemmaExit(child, signal) {
  return new Promise(resolve => {
    let sent = false;
    let exited = false;
    let deadline;
    function finish(confirmed) {
      clearTimeout(deadline);
      signal.removeEventListener('abort', abort);
      child.off('exit', onExit);
      child.off('close', onClose);
      resolve(confirmed);
    }
    function abort() {
      try {
        sent = child.exitCode === null && child.signalCode === null && child.kill('SIGKILL');
      } catch {
        return finish(false);
      }
      if (!sent) return finish(false);
      deadline = setTimeout(finish, 3000, false);
    }
    function onExit(code, reason) {
      exited = sent && code === null && reason === 'SIGKILL';
      signal.removeEventListener('abort', abort);
    }
    function onClose(code, reason) {
      finish(exited && code === null && reason === 'SIGKILL');
    }
    child.once('exit', onExit);
    child.once('close', onClose);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

export function watchGemmaRelay(checkLink, stop) {
  let closed = false;
  let timer = setTimeout(poll, 250);
  function close() {
    closed = true;
    clearTimeout(timer);
  }
  function lost() {
    if (closed) return;
    close();
    stop();
  }
  async function poll() {
    // A stuck heartbeat read must also fail closed. Never queue more reads.
    timer = setTimeout(lost, 5000);
    try {
      await checkLink();
    } catch {
      return lost();
    }
    clearTimeout(timer);
    if (!closed) timer = setTimeout(poll, 250);
  }
  return close;
}

async function run() {
  const [mode, archive, ...extra] = process.argv.slice(2);
  const hello = mode === '--hello-probe-only' || mode === '--one-native-approved-hello-relay';
  const probe = mode === '--probe-only' || mode === '--hello-probe-only';
  const linked = mode === '--one-native-approved-relay' || mode === '--one-native-approved-hello-relay';
  if (process.versions.node !== '24.18.0' || process.platform !== 'darwin' || process.arch !== 'arm64' ||
      (!hello && !['--probe-only', '--one-native-approved-review', '--one-native-approved-assignment', '--one-native-approved-relay'].includes(mode)) ||
      extra.length !== 0 ||
      !archive || !isAbsolute(archive) || basename(archive) !== asset) {
    throw new Error('Use pinned Node on the M1 with an explicit mode and the pinned runner archive.');
  }
  if ((await exec('/usr/sbin/sysctl', ['-n', 'hw.model'])).stdout.trim() !== 'Macmini9,1') {
    throw new Error('This reviewer is scoped to the M1 Mac mini.');
  }
  const stage = dirname(archive);
  await requireGemmaStage(stage);
  const reviewer = hello ? await import('./hello-m1-worker.mjs') : null;
  const plan = reviewer?.plan ?? gemmaReviewPlan;
  const digest = reviewer?.digest ?? gemmaPlanSha256;
  if (!probe) {
    const consoleUser = (await exec('/usr/bin/stat', ['-f', '%Su', '/dev/console'])).stdout.trim();
    if (!process.stdin.isTTY || !process.stdout.isTTY || Boolean(process.env.SSH_CONNECTION) ||
        Boolean(process.env.SSH_TTY) || consoleUser !== userInfo().username) {
      throw new Error('The one-run approval must be opened from Terminal in the local M1 desktop login.');
    }
    await memoryReady('before preflight');
  }
  const assignment = linked || mode === '--one-native-approved-assignment'
    ? (reviewer?.validateAssignment ?? validateGemmaAssignment)(parseStrictJsonBytes(await readLocalReviewFile(
      join(stage, linked ? 'relay-assignment.json' : 'assignment.json'), '.json')))
    : undefined;
  if (assignment && assignment.planSha256 !== digest) {
    throw new Error('The Gemma assignment uses a different execution plan.');
  }
  const approvalSha256 = assignment?.assignmentSha256 ?? digest;
  // Progress is observational only. The native response and final gates
  // remain mandatory. Exclusive directories publish complete markers atomically.
  const mark = async step => {
    if (hello && linked) await mkdir(join(stage, 'hello-' + step + '-' + approvalSha256), { mode: 0o700 });
  };
  const checkLink = () => linked ? requireRelayActive(stage, approvalSha256) : Promise.resolve();
  await checkLink();

  const home = await realpath(homedir());
  const sourceModel = join(stage, plan.model);
  const sourceInfo = await lstat(sourceModel, { bigint: true }).catch(() => {
    throw new Error('The private pilot directory is missing the pinned text-only Gemma file.');
  });
  if (!sourceInfo.isFile() || sourceInfo.nlink !== 1n ||
      sourceInfo.uid !== BigInt(process.getuid()) || sourceInfo.size !== BigInt(plan.modelBytes) ||
      await realpath(sourceModel) !== sourceModel) {
    throw new Error('The text-only Gemma file does not match the staged file requirements.');
  }
  const root = await mkdtemp('/private/tmp/dosai-gemma-review.');
  const model = join(root, 'review-model.gguf');
  const vettedArchive = join(root, asset);
  const runner = join(root, 'llama-b13171', 'llama-completion');
  const layoutChecker = join(dirname(runner), 'llama-fit-params');
  const approval = join(root, 'approval');
  const profile = join(root, 'review.sb');
  const prompt = join(root, 'fixture.txt');
  const empty = join(root, 'home');
  const temp = join(root, 'tmp');
  const env = { HOME: empty, TMPDIR: temp, PATH: '/usr/bin:/bin', LC_ALL: 'C' };
  let review;
  const cancelled = new AbortController();
  const stop = () => {
    cancelled.abort();
    review?.stop();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const unwatch = linked ? watchGemmaRelay(checkLink, stop) : undefined;
  try {
    await mkdir(empty, { mode: 0o700 });
    await mkdir(temp, { mode: 0o700 });
    const sandbox = '/usr/bin/sandbox-exec';
    const options = { env, cwd: root, timeout: 5_000, maxBuffer: 4096 };
    try {
      await exec(sandbox, ['-p', noNetwork, '/usr/bin/python3', '-I', '-c', cloneModel, sourceModel, model], options);
    } catch {
      throw new Error('The M1 could not make a private copy-on-write Gemma snapshot.');
    }
    await chmod(model, 0o400);
    const verifiedModel = await fingerprint(model, plan.modelBytes);
    if (verifiedModel.digest !== plan.modelSha256) {
      throw new Error('The private Gemma snapshot does not match the approved model fingerprint.');
    }
    if ((await fingerprint(archive, assetBytes, vettedArchive)).digest !== plan.archiveSha256) {
      throw new Error('The standalone runner archive does not match the published checksum.');
    }
    await exec('/usr/bin/tar', ['-xzf', vettedArchive, '-C', root, 'llama-b13171'], { env, cwd: root, timeout: 20_000 });
    if ((await fingerprint(runner)).digest !== plan.runnerSha256) throw new Error('Unexpected standalone runner.');
    if ((await fingerprint(layoutChecker)).digest !== plan.layoutCheckerSha256) {
      throw new Error('Unexpected Gemma layout checker.');
    }
    await writeFile(profile, [
      '(version 1)', '(allow default)', '(deny network*)', '(deny file-write*)', '(deny process-fork)',
      '(deny file-read* (subpath ' + JSON.stringify(home) + '))',
      '(deny file-read* (subpath ' + JSON.stringify(stage) + '))',
    ].join('\n'), { mode: 0o600, flag: 'wx' });
    await exec(sandbox, ['-f', profile, '/usr/bin/python3', '-I', '-c', canaries, model, home, sourceModel], options);
    // The pinned fit utility uses no_alloc and LLAMA_LOAD_MODE_NONE. It estimates
    // layout and memory without loading tensor data or running a model request.
    await exec(sandbox, [
      '-f', profile, layoutChecker, '-m', model, '--ctx-size', String(plan.contextTokens),
      '--gpu-layers', '0', '--log-colors', 'off', '--log-verbosity', '1',
    ], {
      ...options, encoding: 'buffer', timeout: plan.layoutCheckTimeoutMs,
      killSignal: 'SIGKILL', signal: cancelled.signal,
    }).catch(error => {
      cancelled.signal.throwIfAborted();
      throw gemmaLayoutFailure(error);
    });
    await exec(sandbox, ['-p', noNetwork, '/usr/bin/swiftc', '-swift-version', '6', swift, '-o', approval], {
      ...options, timeout: 30_000,
    });
    await exec(sandbox, ['-p', noNetwork, approval, '--validate-only', approvalSha256], options);
    // Parsing device options can enumerate backends even when --version exits before model load.
    const version = await exec(sandbox, [
      '-f', profile, runner, ...plan.arguments, '--json-schema', reviewer?.schema ?? gemmaReplySchema, '--version',
    ], {
      ...options, timeout: 20_000,
    }).catch(() => { throw new Error('The Gemma runner version probe did not finish successfully.'); });
    if (!(version.stdout + version.stderr).includes('build 13171, commit 88405c1af')) {
      throw new Error('Unexpected standalone runner version.');
    }
    if (probe) {
      console.log(JSON.stringify({
        status: 'GEMMA_PROBE_ONLY', planSha256: digest, modelRequests: 0,
        nativeDialogValidated: true, containmentCanariesPassed: true, modelLayoutValidated: true,
      }));
      return;
    }

    await memoryReady('before native approval');
    await checkLink();
    cancelled.signal.throwIfAborted();
    try {
      await writeFile(join(stage, 'attempt-used'), approvalSha256 + '\n', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error('This staged Gemma review attempt is already used.');
      throw error;
    }
    cancelled.signal.throwIfAborted();
    let modelLaunchAttempted = false;
    let workerExitConfirmed = false;
    let workerIO;
    review = (reviewer?.createHelloWorker ?? createBoundedGemmaReview)({
      assignment,
      // This supervisor is on the worker itself. Only its pinned sandboxed
      // executable is reachable. The final file and memory gates still apply.
      observeWorker: () => ({
        available: !cancelled.signal.aborted && verifiedModel.digest === plan.modelSha256,
        externalCostCents: 0,
      }),
      async confirm(_plan, planSha256, signal) {
        await checkLink();
        signal.throwIfAborted();
        await mark('requested');
        try {
          const reply = await exec(sandbox, ['-p', noNetwork, approval, hello ? '--approve-hello' : '--approve', planSha256], {
            ...options, signal, timeout: plan.approvalWindowMs, killSignal: 'SIGKILL',
          });
          return reply.stdout.trim();
        } catch (error) {
          if (error.code === 3 && !signal.aborted) await mark('denied');
          throw error;
        }
      },
      async complete(request) {
        await mark('approved');
        const current = await lstat(model, { bigint: true });
        if (!current.isFile() || fileIdentity(current) !== verifiedModel.identity) {
          throw new Error('The private Gemma snapshot changed after preflight.');
        }
        await writeFile(prompt, request.prompt, { mode: 0o600, flag: 'wx' });
        await memoryReady('before model launch');
        await checkLink();
        request.signal.throwIfAborted();
        modelLaunchAttempted = true;
        let reply;
        const operation = exec('/usr/bin/sandbox-exec', [
          '-f', profile, runner, '-m', model, '-f', prompt, ...plan.arguments,
          '--ctx-size', String(plan.contextTokens), '--predict', String(plan.maxOutputTokens),
          '--json-schema', request.schema,
        ], {
          ...options, encoding: 'buffer', timeout: plan.timeoutMs, killSignal: 'SIGKILL',
        });
        const exitConfirmed = superviseGemmaExit(operation.child, request.signal);
        try {
          reply = await operation;
        } catch (error) {
          workerExitConfirmed = await exitConfirmed;
          workerIO = outputSizes(error);
          throw error;
        }
        workerIO = outputSizes(reply);
        return stripGemmaCliTrailer(reply.stdout);
      },
    });
    const receipt = join(stage, 'result.json');
    let result;
    try {
      const completed = await review.run();
      result = { status: 'COMPLETED', modelLaunchAttempted, ...completed, workerIO };
    } catch (error) {
      const held = {
        status: 'HELD_OR_STOPPED', planSha256: digest, modelLaunchAttempted,
        failure: gemmaFailureSummary(error, modelLaunchAttempted, workerExitConfirmed), workerIO,
        ...(assignment && { assignmentId: assignment.assignmentId, assignmentSha256: assignment.assignmentSha256 }),
      };
      await writeFile(receipt, JSON.stringify(held) + '\n', { flag: 'wx', mode: 0o600 });
      if (linked) await writeFile(join(stage, 'relay-result-ready'), '', { flag: 'wx', mode: 0o600 });
      throw error;
    }
    await writeFile(receipt, JSON.stringify(result) + '\n', { flag: 'wx', mode: 0o600 });
    if (linked) {
      await checkLink();
      cancelled.signal.throwIfAborted();
      await writeFile(join(stage, 'relay-result-ready'), '', { flag: 'wx', mode: 0o600 });
    }
    console.log(JSON.stringify(result));
  } finally {
    unwatch?.();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    await rm(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    await run();
  } catch (error) {
    // Never echo subprocess arguments, diagnostics, or unvalidated model output.
    const safe = error instanceof Error && !Object.hasOwn(error, 'cmd') && !Object.hasOwn(error, 'path') &&
      !Object.hasOwn(error, 'code') && /^(The |This |Unexpected |Use |Gemma )/.test(error.message);
    console.error(safe ? error.message : 'DOSAI_GEMMA_REVIEW_HELD');
    process.exitCode = 1;
  }
}
