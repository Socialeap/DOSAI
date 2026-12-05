"""Run an inert Apple Network Extension SDK probe against native loopback peers."""

from contextlib import ExitStack
from pathlib import Path
import platform
import socket
import subprocess
import tempfile


def run():
    if platform.system() != 'Darwin' or platform.machine() != 'arm64':
        raise SystemExit('HOLD. Apple silicon macOS is required.')
    source = Path(__file__).with_suffix('.swift')
    with tempfile.TemporaryDirectory(prefix='dosai-exact-peer-', dir='/private/tmp') as scratch, ExitStack() as stack:
        root = Path(scratch)
        binary = root / 'synthetic-peer-probe'
        env = {'PATH': '/usr/bin:/bin', 'HOME': scratch, 'TMPDIR': scratch}
        subprocess.run(['/usr/bin/xcrun', '--sdk', 'macosx', 'swiftc', '-target', 'arm64-apple-macos15.0',
                        '-warnings-as-errors', '-module-cache-path', str(root / 'cache'),
                        str(source), '-o', str(binary)], check=True, timeout=90, env=env)

        def pair(family, address, kind=socket.SOCK_STREAM, port=0):
            receiver = stack.enter_context(socket.socket(family, kind))
            if family == socket.AF_INET6:
                receiver.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
            receiver.bind((address, port))
            if kind == socket.SOCK_STREAM:
                receiver.listen(1)
            connection = stack.enter_context(socket.socket(family, kind))
            connection.settimeout(2)
            connection.connect(receiver.getsockname())
            return connection

        approved = pair(socket.AF_INET, '127.0.0.1')
        port = approved.getpeername()[1]
        off_port = pair(socket.AF_INET, '127.0.0.1')
        alternate_family = pair(socket.AF_INET6, '::1', port=port)
        alternate_protocol = pair(socket.AF_INET, '127.0.0.1', socket.SOCK_DGRAM, port)
        descriptors = [peer.fileno() for peer in (approved, off_port, alternate_family, alternate_protocol)]
        subprocess.run([str(binary), *map(str, descriptors)], check=True, timeout=5, env=env, pass_fds=descriptors)
    print('HOLD. NETWORK_EXTENSION_ENFORCEMENT_NOT_ACTIVATED', flush=True)
    return 2  # SDK/decision proof complete. System enforcement remains held.


if __name__ == '__main__':
    try:
        raise SystemExit(run())
    except (OSError, subprocess.SubprocessError):
        raise SystemExit('HOLD. Exact-peer fixture setup or execution failed.') from None
