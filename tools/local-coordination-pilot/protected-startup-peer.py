"""Trusted adapter for one pinned, network-denied client. Vendor stdout is never the broker channel."""

import hmac
import os
from pathlib import Path
import platform
import runpy
import signal
import socket
import subprocess
import sys


DOMAIN = b'DOSAI/offline-startup-binding/v1\0'
LAUNCHER = Path(__file__).resolve().with_name('startup-only-launcher.py')
TAG_BYTES = 32


def tag(seed, session, actor, phase):
    scope = DOMAIN + actor.encode('ascii') + b'\0' + session
    key = hmac.digest(seed, scope + b'\0key:' + phase, 'sha256')
    return hmac.digest(key, scope + b'\0proof:' + phase, 'sha256')


def receive_exact(channel, length):
    data = bytearray(length)
    offset = 0
    while offset < length:
        count = channel.recv_into(memoryview(data)[offset:])
        if not count:
            raise ValueError('Incomplete protected startup message.')
        offset += count
    return data


def interrupt(_signum, _frame):
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    raise KeyboardInterrupt


def main(args):
    if (sys.platform != 'darwin' or platform.machine() != 'arm64' or
            len(args) != 3 or args[0] not in ('codex', 'claude')):
        return 2
    actor, binary, node = args
    launcher = runpy.run_path(str(LAUNCHER))
    signal.signal(signal.SIGTERM, interrupt)
    try:
        # scoped_process closes inherited descriptors for each vendor or canary.
        with socket.socket(fileno=3) as channel:
            if channel.getsockopt(socket.SOL_SOCKET, socket.SO_TYPE) != socket.SOCK_STREAM:
                raise ValueError('Wrong protected startup channel.')
            os.set_inheritable(channel.fileno(), False)
            channel.settimeout(5)
            bootstrap = receive_exact(channel, 2 * TAG_BYTES)
            seed, session = bootstrap[:TAG_BYTES], bootstrap[TAG_BYTES:]
            bootstrap[:] = bytes(len(bootstrap))
            proved = False

            def verify_owned_child(child, executable):
                # The direct Popen child is unreaped and cannot be replaced
                # by a new process with the same PID during this exchange.
                if (child.poll() is not None or os.getpgid(child.pid) != child.pid or
                        launcher['worker_path'](child) != str(executable)):
                    raise launcher['Hold']('Protected startup process identity changed.')

            def ready(child, executable):
                nonlocal proved
                if proved:
                    raise launcher['Hold']('Duplicate protected startup proof.')
                verify_owned_child(child, executable)
                channel.sendall(tag(seed, session, actor, b'ready'))
                if (not hmac.compare_digest(receive_exact(channel, TAG_BYTES), tag(seed, session, actor, b'ack')) or
                        channel.recv(1) != b''):
                    raise launcher['Hold']('Protected startup acknowledgement was rejected.')
                verify_owned_child(child, executable)
                proved = True

            try:
                if actor == 'codex':
                    status = launcher['verify_app_server_startup'](binary, node, strict_config=True, on_ready=ready)
                else:
                    status = launcher['verify_claude_mcp_startup'](binary, node, on_ready=ready)
                return 0 if proved and status == 0 else 2
            finally:
                seed[:] = bytes(len(seed))
    except (launcher['Hold'], KeyboardInterrupt, OSError, ValueError, subprocess.SubprocessError):
        return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
