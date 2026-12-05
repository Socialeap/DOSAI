"""Signed-out ACP qualification with one session request and no model turns."""

from contextlib import closing
import importlib.util
from pathlib import Path
import platform
import re
import subprocess
import sys
import tempfile


source = Path(__file__).resolve().parents[3] / 'tools/local-coordination-pilot/dashboard-client-startup.py'
spec = importlib.util.spec_from_file_location('dashboard_startup', source)
dashboard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dashboard)
startup = dashboard.startup
TRANSPORT_ERROR_WORDS = (
    'failed to start antigravity language server failed to start listen tcp lookup localhost no such host'
).split()


def request_session_hold(child, replies, home):
    startup.send(child, {'jsonrpc': '2.0', 'id': 2, 'method': 'session/new', 'params': {
        'cwd': str(home / 'work'), 'mcpServers': [],
    }})
    reply = next(replies, None)
    if (not isinstance(reply, dict) or set(reply) != {'jsonrpc', 'id', 'error'} or
            reply['jsonrpc'] != '2.0' or type(reply['id']) is not int or reply['id'] != 2):
        raise startup.Hold('Unexpected ACP session reply.')
    error = reply['error']
    if not isinstance(error, dict) or type(error.get('code')) is not int:
        raise startup.Hold('Unexpected ACP session error.')
    message = error.get('message')
    if error['code'] == -32000 and message == 'Authentication required':
        return 'AUTHENTICATION_REQUIRED'
    if (error['code'] == -32603 and isinstance(message, str) and
            re.findall(r'[a-z]+', message.lower()) == TRANSPORT_ERROR_WORDS):
        return 'LOCAL_TRANSPORT_BLOCKED'
    raise startup.Hold('Unrecognized ACP session failure.')


def probe(binary, node):
    with tempfile.TemporaryDirectory(prefix='dosai-acp-session-', dir=startup.PILOT) as folder:
        root = Path(folder)
        startup.prepare(root)
        binary = startup.stage_pinned_executable(binary, root, dashboard.GOOGLE_CLI)
        node = startup.stage_pinned_executable(node, root, startup.PINS[2])
        subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '-R',
                        dashboard.GOOGLE_SIGNER, str(binary)],
                       env={'PATH': '/usr/bin:/bin'}, stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       check=True, timeout=10)
        startup.verify_app_server_fence(node, root)

        home = root / 'claude'
        child = None
        try:
            with startup.scoped_process(
                binary, 'codex', home, ['acp', '--disable-telemetry'],
                profile=startup.app_server_profile, own_session=True,
            ) as child:
                dashboard.wait_for_worker(child, binary)
                deadline = dashboard.WorkerReplyDeadline()
                with closing(startup.read_messages(child, lines=True, deadline=deadline)) as replies:
                    dashboard.read_google_startup(child, replies)
                    outcome = request_session_hold(child, replies, home)
                    dashboard.finish_worker(child, binary, replies, deadline)
        finally:
            if child is not None:
                startup.require_group_absent(child.pid)
    if root.exists():
        raise startup.Hold('ACP session probe did not remove its scratch directory.')
    return outcome


if __name__ == '__main__':
    try:
        if len(sys.argv) != 3 or sys.platform != 'darwin' or platform.machine() != 'arm64':
            raise startup.Hold('Provide the pinned Antigravity CLI and Node paths on Apple silicon.')
        outcome = probe(*sys.argv[1:])
        print(f'{outcome}. Worker stopped and scratch removed.')
    except startup.Hold as error:
        print(f'HOLD. {error}', file=sys.stderr)
        sys.exit(2)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        print('HOLD. ACP session probe failed.', file=sys.stderr)
        sys.exit(2)
