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
GOOGLE_CLI_VERSION = '1.5.24'
GOOGLE_CLI = ('agy', 235497168, '2a55687111c4328a8bcc21357c89f830f4af594a7e69925024f2b0fe7538c0f9')
GOOGLE_SIGNER = '=anchor apple generic and identifier "cli" and certificate leaf[subject.OU] = "EQHXZ8M8AV"'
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


def read_google_startup(child, replies):
    startup.send(child, {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {
        'protocolVersion': 1, 'clientCapabilities': {},
        'clientInfo': {'name': 'dosai-startup-only', 'version': '1'},
    }})
    reply = next(replies, None)
    if (not isinstance(reply, dict) or set(reply) != {'jsonrpc', 'id', 'result'} or
            reply['jsonrpc'] != '2.0' or type(reply['id']) is not int or reply['id'] != 1 or
            not isinstance(reply['result'], dict)):
        raise startup.Hold('Unexpected Google ACP initialization reply.')
    result = reply['result']
    info = result.get('agentInfo')
    if (type(result.get('protocolVersion')) is not int or result['protocolVersion'] != 1 or
            not isinstance(info, dict) or info.get('name') != 'Antigravity ACP Server' or
            info.get('version') != GOOGLE_CLI_VERSION):
        raise startup.Hold('Google ACP protocol or executable version did not match.')


class WorkerReplyDeadline:
    def __init__(self):
        self.expires_at = time.monotonic() + 20

    def __call__(self):
        return self.expires_at

    def begin_shutdown(self):
        self.expires_at = time.monotonic() + 3


def finish_worker(child, binary, replies, deadline):
    startup.terminate_ready(child, binary)
    # Keep the reader so buffered replies and partial frames still fail closed.
    deadline.begin_shutdown()
    for _ in replies:
        raise startup.Hold('Unexpected worker shutdown output.')
    startup.wait_for_cancellation(child, (0, -signal.SIGTERM))
    startup.require_group_absent(child.pid)


def report(status):
    if os.write(STATUS_FD, status) != len(status):
        raise startup.Hold('Incomplete supervisor status.')


def report_ready_until_stop():
    if not stop_requested():
        report(b'CLIENTS_READY\n')
        stop_requested(12)


def run(sources, *, google_acp=False):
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
        google_pin = GOOGLE_CLI if google_acp else HARNESS
        google = startup.stage_pinned_executable(str(sources / google_pin[0]), root, google_pin)
        startup.verify_app_server_signer(codex)
        signer = ['-R', GOOGLE_SIGNER] if google_acp else []
        subprocess.run(['/usr/bin/codesign', '--verify', '--strict', *signer, str(google)],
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
            codex_deadline = WorkerReplyDeadline()
            replies = stack.enter_context(closing(startup.read_messages(app, lines=True, deadline=codex_deadline)))
            read_codex_startup(app, replies)
            wait_for_worker(app, codex)
            if not stop_requested():
                google_args = ['acp', '--disable-telemetry'] if google_acp else []
                with startup.scoped_process(
                    google, 'codex', google_home, google_args,
                    profile=startup.app_server_profile, own_session=True,
                ) as worker:
                    wait_for_worker(worker, google)
                    google_deadline = WorkerReplyDeadline()
                    with closing(startup.read_messages(worker, lines=True, deadline=google_deadline)) as google_replies:
                        if google_acp and not stop_requested():
                            read_google_startup(worker, google_replies)
                            report_ready_until_stop()
                        finish_worker(worker, google, google_replies, google_deadline)
                if not google_acp:
                    # The native SDK harness can time out waiting for its WebSocket
                    # startup frame. Reap it before waiting for Stop on Codex.
                    report_ready_until_stop()
            finish_worker(app, codex, replies, codex_deadline)
        if os.path.lexists(root / 'codex/config/auth.json'):
            raise startup.Hold('Unexpected credential file.')


def interrupted(_signum, _frame):
    raise startup.Hold('The startup check was interrupted.')


if __name__ == '__main__':
    try:
        if (len(sys.argv) < 2 or sys.argv[2:] not in ([], ['--google-acp']) or
                sys.platform != 'darwin' or platform.machine() != 'arm64'):
            raise startup.Hold('The startup check requires Apple silicon and a private input directory.')
        mode = os.fstat(STATUS_FD).st_mode
        if not (stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode)):
            raise startup.Hold('A dedicated supervisor status channel is required.')
        os.set_inheritable(STATUS_FD, False)
        signal.signal(signal.SIGTERM, interrupted)
        run(Path(sys.argv[1]), google_acp=sys.argv[2:] == ['--google-acp'])
        report(b'CLIENTS_STOPPED\n')
    except startup.Hold as error:
        print(f'HOLD. {error}', file=sys.stderr)
        sys.exit(2)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        print('HOLD. Client startup or cleanup failed.', file=sys.stderr)
        sys.exit(2)
