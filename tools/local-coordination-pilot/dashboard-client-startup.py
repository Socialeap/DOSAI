"""Credential-free bootstrap for the two pinned dashboard workers."""

from contextlib import closing, ExitStack
import importlib.util
import os
from pathlib import Path
import platform
import select
import signal
import stat
import subprocess
import sys
import tempfile
import time


source = Path(__file__).with_name('startup-only-launcher.py')
spec = importlib.util.spec_from_file_location('startup', source)
startup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(startup)

# Extracted from Google's attested google-antigravity 0.1.24 macOS ARM64 wheel.
HARNESS = ('localharness', 126012434,
           '0d8af6f390cea71a125b87bfecc51228bf9649e5a8e4f45116624f315e4c7fa3')
STATUS_FD = 3


def stop_requested(timeout=0):
    if not select.select([sys.stdin], [], [], timeout)[0]:
        return False
    if os.read(sys.stdin.fileno(), 1):
        raise startup.Hold('The dashboard control accepts only EOF.')
    return True


def wait_for_worker(child, binary):
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        if child.poll() is not None:
            break
        if startup.worker_path(child) == str(binary) and os.getpgid(child.pid) == child.pid:
            return
        time.sleep(0.01)
    raise startup.Hold('Worker identity or group could not be checked.')


def read_codex_startup(child, replies):
    startup.send(child, {'id': 1, 'method': 'initialize', 'params': {
        'clientInfo': {'name': 'dosai-private-beta', 'version': '0.1.0'},
    }})
    initialized = startup.policy_probe_reply(replies, 1)
    if not isinstance(initialized.get('userAgent'), str) or not initialized['userAgent']:
        raise startup.Hold('App Server initialization did not match.')
    startup.send(child, {'method': 'initialized'})
    startup.send(child, {'id': 2, 'method': 'configRequirements/read'})
    requirements = startup.policy_probe_reply(replies, 2, allow_disabled_remote_notice=True)
    if 'requirements' not in requirements or requirements['requirements'] is not None:
        raise startup.Hold('Expected an empty Codex requirements baseline.')


def finish_worker(child, binary, replies):
    startup.terminate_ready(child, binary)
    for _ in replies:
        raise startup.Hold('Unexpected worker shutdown output.')
    startup.wait_for_cancellation(child, (0, -signal.SIGTERM))
    startup.require_group_absent(child.pid)


def report(status):
    if os.write(STATUS_FD, status) != len(status):
        raise startup.Hold('Incomplete supervisor status.')


def run(sources):
    startup.private_directory(sources)
    with tempfile.TemporaryDirectory(prefix='dosai-client-startup-', dir=startup.PILOT) as folder:
        root = Path(folder)
        startup.prepare(root)
        google_home = root / 'google'
        google_home.mkdir(mode=0o700)
        for child in ('config', 'work', 'tmp'):
            (google_home / child).mkdir(mode=0o700)
        codex = startup.stage_pinned_executable(str(sources / startup.APP_SERVER_PIN[0]), root,
                                                startup.APP_SERVER_PIN)
        node = startup.stage_pinned_executable(str(sources / startup.PINS[2][0]), root, startup.PINS[2])
        google = startup.stage_pinned_executable(str(sources / HARNESS[0]), root, HARNESS)
        startup.verify_app_server_signer(codex)
        subprocess.run(['/usr/bin/codesign', '--verify', '--strict', str(google)],
                       env={'PATH': '/usr/bin:/bin'}, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, check=True, timeout=10)
        if stop_requested():
            return
        startup.require_no_managed_codex_policy()
        startup.verify_app_server_fence(node, root)
        startup.verify_app_server_fence(node, root, profile=startup.app_server_policy_probe_profile)
        if stop_requested():
            return
        with ExitStack() as stack:
            app = stack.enter_context(startup.scoped_process(
                codex, 'codex', root / 'codex', ['--strict-config', *startup.APP_SERVER_ARGS],
                profile=startup.app_server_policy_probe_profile, own_session=True,
            ))
            replies = stack.enter_context(closing(startup.read_messages(app, lines=True, timeout=20)))
            read_codex_startup(app, replies)
            wait_for_worker(app, codex)
            # Verify and reap the harness while its stdin is still empty. It
            # can time out waiting for the WebSocket startup frame on its own.
            if not stop_requested():
                with startup.scoped_process(
                    google, 'codex', google_home, [], profile=startup.app_server_profile, own_session=True,
                ) as harness, closing(startup.read_messages(harness, lines=True)) as harness_replies:
                    wait_for_worker(harness, google)
                    finish_worker(harness, google, harness_replies)
                if not stop_requested():
                    report(b'CLIENTS_READY\n')
                    stop_requested(12)
            finish_worker(app, codex, replies)
        if os.path.lexists(root / 'codex/config/auth.json'):
            raise startup.Hold('Unexpected credential file.')


def interrupted(_signum, _frame):
    raise startup.Hold('The startup check was interrupted.')


if __name__ == '__main__':
    try:
        if len(sys.argv) != 2 or sys.platform != 'darwin' or platform.machine() != 'arm64':
            raise startup.Hold('The startup check requires Apple silicon and a private input directory.')
        mode = os.fstat(STATUS_FD).st_mode
        if not (stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode)):
            raise startup.Hold('A dedicated supervisor status channel is required.')
        os.set_inheritable(STATUS_FD, False)
        signal.signal(signal.SIGTERM, interrupted)
        run(Path(sys.argv[1]))
        report(b'CLIENTS_STOPPED\n')
    except startup.Hold as error:
        print(f'HOLD. {error}', file=sys.stderr)
        sys.exit(2)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        print('HOLD. Client startup or cleanup failed.', file=sys.stderr)
        sys.exit(2)
