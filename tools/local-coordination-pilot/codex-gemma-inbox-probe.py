"""Signed-out App Server inbox diagnostic. No turn, approval or model execution."""

from contextlib import closing
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import re
import secrets
import select
import signal
import subprocess
import sys
import time

source = Path(__file__).with_name('startup-only-launcher.py')
spec = importlib.util.spec_from_file_location('startup', source)
startup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(startup)

PLAN = 'e44c88dd4b423f064a719f2352b15c9d1d363d61d2e92ff99ae05a4450c92f0e'
PROBE = 'DOSAI_GEMMA_ARTIFACT_PROBE_V1'


def check(condition, stage):
    if not condition:
        raise startup.Hold(stage)


def challenge():
    # Purposely distinct from an assignment, approval or Gemma result.
    return f'{PROBE} {PLAN} {secrets.token_hex(32)}\n'.encode('ascii')


def expected_echo(request):
    return b'ARTIFACTS_MATCH ' + hashlib.sha256(request).hexdigest().encode('ascii') + b'\n'


def read_echo(fd, expected, timeout=30):
    deadline = time.monotonic() + timeout
    received = b''
    while True:
        remaining = deadline - time.monotonic()
        check(remaining > 0 and select.select([fd], [], [], remaining)[0], 'ECHO_TIMEOUT')
        part = os.read(fd, len(expected) + 1 - len(received))
        if not part:
            if not received:
                # As in the dashboard startup check, closing the control
                # pipe without a response stops the operation.
                return False
            check(received == expected, 'ECHO_INCOMPLETE')
            return True
        received += part
        check(expected.startswith(received), 'ECHO_MISMATCH')


def exchange(request):
    # The operator owns the transport. Its output is untrusted data. The
    # probe admits only an exact echo and cannot issue an assignment.
    sys.stdout.buffer.write(request)
    sys.stdout.buffer.flush()
    return read_echo(sys.stdin.fileno(), expected_echo(request))


def check_thread(thread, expected=None):
    check(isinstance(thread, dict) and thread.get('ephemeral') is True and
          thread.get('modelProvider') == startup.APP_SERVER_PROVIDER and
          'path' in thread and thread['path'] is None and
          isinstance(thread.get('id'), str) and re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', thread['id']) and
          (expected is None or thread['id'] == expected) and thread.get('turns') == [], 'THREAD_SCOPE')
    return thread['id']


def read_scope(child, replies, thread_id, rpc_id):
    startup.send(child, {'id': rpc_id, 'method': 'thread/read', 'params': {
        'threadId': thread_id, 'includeTurns': False,
    }})
    read = startup.policy_probe_reply(replies, rpc_id)
    check_thread(read.get('thread'), thread_id)


def deliver(child, replies, request, bridge):
    startup.send(child, {'id': 1, 'method': 'initialize', 'params': {
        'clientInfo': {'name': 'dosai-private-beta', 'title': 'DOSAI Private Beta', 'version': '0.1.0'},
        'capabilities': {'experimentalApi': True, 'optOutNotificationMethods': ['thread/started']},
    }})
    init = startup.policy_probe_reply(replies, 1)
    check(isinstance(init.get('userAgent'), str) and init['userAgent'], 'INITIALIZE')
    startup.send(child, {'method': 'initialized'})
    startup.send(child, {'id': 2, 'method': 'configRequirements/read'})
    requirements = startup.policy_probe_reply(replies, 2, allow_disabled_remote_notice=True)
    check('requirements' in requirements and requirements['requirements'] is None and
          not requirements.keys() - {'requirements', 'supportsIndependentSpeedModes'} and
          type(requirements.get('supportsIndependentSpeedModes')) in (type(None), bool), 'REQUIREMENTS')
    startup.send(child, {'id': 3, 'method': 'thread/start', 'params': {
        'model': startup.APP_SERVER_MODEL, 'modelProvider': startup.APP_SERVER_PROVIDER,
        'ephemeral': True, 'approvalPolicy': 'never', 'sandbox': 'read-only', 'environments': [],
    }})
    result = startup.policy_probe_reply(replies, 3)
    thread_id = check_thread(result.get('thread'))
    sandbox = result.get('sandbox')
    check(result.get('model') == startup.APP_SERVER_MODEL and
          result.get('modelProvider') == startup.APP_SERVER_PROVIDER and
          result.get('approvalPolicy') == 'never' and isinstance(sandbox, dict) and
          sandbox.get('type') == 'readOnly' and sandbox.get('networkAccess') is False and
          result.get('instructionSources') == [], 'THREAD_POLICY')
    if bridge(request) is not True:
        return False
    # Recheck after the potentially long wait. An unexpected notification
    # already buffered in the reader must prevent even the diagnostic write.
    read_scope(child, replies, thread_id, 4)
    startup.require_no_managed_codex_policy()
    # Never interpolate any peer-controlled content into the thread.
    text = 'DOSAI synthetic transport check only. No task or authority. ' + hashlib.sha256(request).hexdigest()
    startup.send(child, {'id': 5, 'method': 'thread/inject_items', 'params': {
        'threadId': thread_id, 'items': [{'type': 'message', 'role': 'user',
            'content': [{'type': 'input_text', 'text': text}]}],
    }})
    check(startup.policy_probe_reply(replies, 5) == {}, 'RECEIPT_REJECTED')
    read_scope(child, replies, thread_id, 6)
    return True


def probe(binary, node, bridge):
    startup.require_no_managed_codex_policy()
    profile = startup.app_server_policy_probe_profile
    with startup.staged_app_server(binary, node, profile) as (executable, home):
        check(not any((home / 'config').iterdir()), 'EMPTY_PROFILE_REQUIRED')
        with startup.scoped_process(executable, 'codex', home, ['--strict-config', *startup.APP_SERVER_ARGS],
                                    profile=profile, own_session=True) as child:
            check(os.getpgid(child.pid) == child.pid, 'PROCESS_GROUP')
            deadline = time.monotonic() + startup.STARTUP_SECONDS

            def receive(request):
                nonlocal deadline
                accepted = bridge(request)
                deadline = time.monotonic() + startup.STARTUP_SECONDS
                return accepted

            with closing(startup.read_messages(child, lines=True, deadline=lambda: deadline)) as replies:
                delivered = deliver(child, replies, challenge(), receive)
                startup.terminate_ready(child, executable)
                deadline = time.monotonic() + 3
                for _ in replies:
                    raise startup.Hold('UNEXPECTED_TRAILING_FRAME')
            startup.wait_for_cancellation(child, (0, -signal.SIGTERM))
            startup.require_group_absent(child.pid)
    startup.require_no_managed_codex_policy()
    return delivered


def main(args):
    check(len(args) == 3 and args[0] in ('--local-only', '--echo-only') and
          sys.platform == 'darwin' and platform.machine() == 'arm64', 'INVALID_MODE')
    local = args[0] == '--local-only'
    delivered = probe(args[1], args[2], (lambda _: True) if local else exchange)
    print(json.dumps({
        'status': 'PASS' if delivered else 'STOPPED', 'scope': 'SIGNED_OUT_THREAD_TRANSPORT',
        'echo_checked': delivered and not local, 'thread_scope_verified': True,
        'injection_rpc_accepted': delivered, 'model_input_readback_verified': False,
        'owned_process_reaped': True, 'process_group_absent': True, 'temporary_profile_removed': True,
        'inference_requests': 0, 'model_acknowledgment': False, 'live_launch_permitted': False,
        'remote_identity_verified': False, 'spend_eligibility_verified': False,
    }))
    return 0 if delivered else 2


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except startup.Hold as error:
        sys.exit(f'HOLD. {error}')
    except (OSError, ValueError, TypeError, AttributeError, subprocess.SubprocessError, KeyboardInterrupt):
        sys.exit('HOLD. Transport or cleanup unconfirmed.')
