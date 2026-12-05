"""Credential-free Apple silicon proof of a scoped TCP socket handoff."""

from array import array
from contextlib import ExitStack, contextmanager
import errno
import json
import os
from pathlib import Path
import platform
import runpy
import secrets
import select
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import tempfile

HOST = '127.0.0.1'
NAME = 'hydrogen.fixture.invalid'
REQUEST = b'dosai-native-egress-fixture'
REPLY = b'fixture-reviewed'
TIMEOUT = 3
HERE = Path(__file__).resolve().parent


class Hold(RuntimeError):
    pass


def require(condition, stage):
    if not condition:
        raise Hold(stage)


def denied(action):
    try:
        action()
    except OSError as error:
        require(error.errno in (errno.EPERM, errno.EACCES), 'CANARY_DENIAL_NOT_PROVEN')
    else:
        raise Hold('CANARY_UNEXPECTEDLY_ADMITTED')


def reject_connect(family, address):
    with socket.socket(family) as attempt:
        attempt.settimeout(TIMEOUT)
        denied(lambda: attempt.connect(address))


def reject_extra_network(port, other_port):
    reject_connect(socket.AF_INET, (HOST, other_port))
    reject_connect(socket.AF_INET6, ('::1', port))
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
        denied(lambda: udp.sendto(b'fixture', (HOST, port)))
    with socket.socket(socket.AF_INET) as listener:
        denied(lambda: listener.bind((HOST, 0)))
    denied(lambda: Path(__file__).with_name('parent-only').read_bytes())


def connector(channel_fd, token, case, port, other_port, connected_fd=None):
    reject_extra_network(port, other_port)
    if connected_fd is not None:
        reject_connect(socket.AF_INET, (HOST, port))
    with socket.socket(fileno=channel_fd) as channel, socket.socket(fileno=connected_fd) as wire:
        if connected_fd is None:
            wire.settimeout(TIMEOUT)
            wire.connect((HOST, port))
        require(wire.getpeername() == (HOST, port), 'CONNECTOR_PEER_REJECTED')
        frame = token if case != 'wrong-attempt' else b'foreign-attempt'
        handles = [wire.fileno()] * (2 if case == 'extra-descriptor' else 1)
        require(socket.send_fds(channel, [frame], handles) == len(frame), 'HANDOFF_SEND_FAILED')
    print('CONNECTOR_RELEASED', flush=True)


def receive_peer(channel, token):
    itemsize = array('i').itemsize
    frame, control, flags, _ = channel.recvmsg(64, socket.CMSG_SPACE(itemsize * 2))
    descriptors = []
    valid = True
    try:
        for level, kind, data in control:
            if (level, kind) != (socket.SOL_SOCKET, socket.SCM_RIGHTS):
                valid = False
                continue
            size = len(data) - len(data) % itemsize
            values = array('i')
            values.frombytes(data[:size])
            descriptors.extend(values)
            valid = valid and size == len(data)
        for descriptor in descriptors:
            os.set_inheritable(descriptor, False)
        if (frame != token or not valid or len(control) != 1 or len(descriptors) != 1 or
                flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC)):
            return None
        peer = socket.socket(fileno=descriptors[0])
        descriptors.clear()
        return peer
    finally:
        for descriptor in descriptors:
            os.close(descriptor)


def tls_context(protocol):
    context = ssl.SSLContext(protocol)
    context.minimum_version = ssl.TLSVersion.TLSv1_3
    context.maximum_version = ssl.TLSVersion.TLSv1_3
    return context


def broker(channel_fd, token, port, decoy_port, authority):
    reject_extra_network(port, decoy_port)
    reject_connect(socket.AF_INET, (HOST, port))
    with socket.socket(fileno=channel_fd) as channel:
        channel.settimeout(TIMEOUT)
        peer = receive_peer(channel, token)
    if peer is None:
        return 'HANDOFF_REJECTED'
    with peer:
        if peer.family != socket.AF_INET or peer.getsockopt(socket.SOL_SOCKET, socket.SO_TYPE) != socket.SOCK_STREAM:
            return 'PEER_REJECTED'
        if peer.getpeername() != (HOST, port):
            return 'PEER_REJECTED'
        require(select.select([sys.stdin], [], [], TIMEOUT)[0], 'RELEASE_TIMEOUT')
        if os.read(sys.stdin.fileno(), 64) != token + b'\n':
            return 'RELEASE_REJECTED'
        context = tls_context(ssl.PROTOCOL_TLS_CLIENT)
        context.load_verify_locations(authority)
        peer.settimeout(TIMEOUT)
        try:
            with context.wrap_socket(peer, server_hostname=NAME) as tls:
                require(tls.version() == 'TLSv1.3', 'TLS_VERSION_REJECTED')
                tls.sendall(REQUEST)
                require(read_exact(tls, len(REPLY)) == REPLY, 'SYNTHETIC_REPLY_REJECTED')
                tls.unwrap().close()
        except ssl.SSLCertVerificationError:
            return 'TLS_IDENTITY_REJECTED'
    return 'REPLY_ADMITTED'


def read_exact(connection, count):
    data = bytearray()
    while len(data) < count:
        chunk = connection.recv(count - len(data))
        require(chunk, 'SYNTHETIC_FRAME_INCOMPLETE')
        data.extend(chunk)
    return bytes(data)


def group_absent(pid):
    try:
        os.killpg(pid, 0)
    except ProcessLookupError:
        return
    raise Hold('PROCESS_GROUP_REMAINS')


@contextmanager
def worker(root, script, role, channel, token, args, allowed_port=None, connected=None):
    executable = Path(sys.prefix) / 'Resources/Python.app/Contents/MacOS/Python'
    python = str(executable.resolve(strict=True))
    # Fixture-only profiles. Existing anonymous Unix channels are inherited.
    profile = ('(version 1) (allow default) (deny network*) (deny process-fork) '
               '(deny process-exec) (deny mach-lookup) '
               '(deny file-read-data (subpath "/Users") (subpath "/Volumes") '
               '(subpath "/Library/Keychains") (subpath "/private/var/root") '
               '(subpath "/private/tmp") (subpath "/private/var/folders")) '
               f'(allow file-read-data (literal {json.dumps(str(script))})) '
               '(deny file-write*) (allow file-write* (literal "/dev/null")) '
               f'(allow process-exec (literal {json.dumps(python)}))')
    if role == 'broker':
        profile += f' (allow file-read-data (literal {json.dumps(str(args[-1]))}))'
    if allowed_port is not None:
        profile += f' (allow network-outbound (remote tcp "{HOST}:{allowed_port}"))'
    descriptors = [channel.fileno()]
    if connected is not None:
        descriptors.append(connected.fileno())
        args = [*args, connected.fileno()]
    process = subprocess.Popen(
        ['/usr/bin/sandbox-exec', '-p', profile, python, '-I', '-B', str(script),
         role, str(channel.fileno()), token.decode(), *map(str, args)],
        cwd=root, env={'HOME': str(root), 'PATH': '/usr/bin:/bin', 'TMPDIR': str(root)},
        pass_fds=descriptors, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, start_new_session=True,
    )
    try:
        channel.close()
        if connected is not None:
            connected.close()
        yield process
    finally:
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=TIMEOUT)
        for stream in (process.stdin, process.stdout, process.stderr):
            stream.close()
        group_absent(process.pid)


def finish(process, result, code=0):
    out, error = process.communicate(timeout=TIMEOUT)
    if process.returncode != code or out != result or error:
        # Workers report fixed stages only. Unexpected interpreter output is withheld.
        stage = error.strip().decode(errors='replace')
        if stage.startswith('HOLD. ') and len(stage) <= 96 and stage.isascii():
            raise Hold(stage[6:])
        raise Hold('WORKER_RECEIPT_REJECTED')


def listen(stack, address, port=0, family=socket.AF_INET):
    listener = stack.enter_context(socket.socket(family))
    if family == socket.AF_INET6:
        listener.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
    listener.settimeout(TIMEOUT)
    listener.bind((address, port))
    listener.listen(1)
    return listener


def qualify(root, script, case, certificate, alternate, numeric_rule):
    with ExitStack() as stack:
        primary = listen(stack, HOST)
        decoy = listen(stack, HOST)
        primary_port, decoy_port = (listener.getsockname()[1] for listener in (primary, decoy))
        dial, blocked = (decoy, primary) if case == 'wrong-peer' else (primary, decoy)
        dial_port, blocked_port = (listener.getsockname()[1] for listener in (dial, blocked))
        v6 = listen(stack, '::1', dial_port, socket.AF_INET6)
        udp = stack.enter_context(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
        udp.bind((HOST, dial_port))
        left, right = socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)
        stack.enter_context(left)
        stack.enter_context(right)
        token = secrets.token_hex(16).encode('ascii')
        identity = alternate if case == 'wrong-name' else certificate
        receiver = stack.enter_context(worker(root, script, 'broker', right, token,
                                             [primary_port, decoy_port, identity[0]]))
        # With no exact kernel dial rule, the trusted fixture parent may create
        # the socket for the independent handoff test. The connector and broker
        # then both have direct dialing denied.
        connected = None
        if not numeric_rule:
            connected = stack.enter_context(socket.socket(socket.AF_INET))
            connected.settimeout(TIMEOUT)
            connected.connect((HOST, dial_port))
        with worker(root, script, 'connector', left, token, [case, dial_port, blocked_port],
                    allowed_port=dial_port if numeric_rule else None, connected=connected) as sender:
            finish(sender, b'CONNECTOR_RELEASED\n')
        require(not select.select([blocked, v6, udp], [], [], 0)[0], 'OFF_SCOPE_TRAFFIC_OBSERVED')

        wire, _ = dial.accept()
        with wire:
            wire.settimeout(TIMEOUT)
            if case in ('wrong-peer', 'wrong-attempt', 'extra-descriptor', 'no-release'):
                if case == 'no-release':
                    receiver.stdin.write(b'wrong-release\n')
                    receiver.stdin.flush()
                expected = {
                    'wrong-peer': b'PEER_REJECTED\n', 'wrong-attempt': b'HANDOFF_REJECTED\n',
                    'extra-descriptor': b'HANDOFF_REJECTED\n', 'no-release': b'RELEASE_REJECTED\n',
                }[case]
                finish(receiver, expected)
                require(not wire.recv(1), 'REJECTED_PEER_RECEIVED_BYTES')
                return

            receiver.stdin.write(token + b'\n')
            receiver.stdin.flush()
            context = tls_context(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(*identity)
            names = []
            context.set_servername_callback(lambda _peer, name, _context: names.append(name))
            if case == 'wrong-name':
                try:
                    context.wrap_socket(wire, server_side=True).close()
                except (ssl.SSLError, ConnectionResetError):
                    finish(receiver, b'TLS_IDENTITY_REJECTED\n')
                    return
                raise Hold('TLS_MISMATCH_NOT_PROVEN')
            with context.wrap_socket(wire, server_side=True) as tls:
                require(names == [NAME] and tls.version() == 'TLSv1.3' and read_exact(tls, len(REQUEST)) == REQUEST,
                        'SYNTHETIC_REQUEST_REJECTED')
                if case == 'stop':
                    os.killpg(receiver.pid, signal.SIGTERM)
                    finish(receiver, b'', -signal.SIGTERM)
                    try:
                        require(not tls.recv(1), 'STOP_DID_NOT_CLOSE_SOCKET')
                    except ConnectionResetError:
                        pass  # An owned process termination can close TCP with a reset.
                else:
                    tls.sendall(REPLY)
                    tls.unwrap().close()
            if case != 'stop':
                finish(receiver, b'REPLY_ADMITTED\n')


def exact_rule_available():
    with socket.socket(socket.AF_INET) as endpoint:
        endpoint.bind((HOST, 0))
        port = endpoint.getsockname()[1]
        policy = f'(version 1) (allow default) (deny network*) (allow network-outbound (remote tcp "{HOST}:{port}"))'
        result = subprocess.run(['/usr/bin/sandbox-exec', '-p', policy, '/usr/bin/true'],
                                capture_output=True, timeout=TIMEOUT, env={'PATH': '/usr/bin:/bin'})
    if result.returncode == 0:
        return True
    require(b'host must be * or localhost in network address' in result.stderr, 'EXACT_RULE_PROBE_REJECTED')
    return False


def main():
    require(platform.system() == 'Darwin' and platform.machine() == 'arm64', 'APPLE_SILICON_REQUIRED')
    require(ssl.HAS_TLSv1_3, 'TLS_1_3_REQUIRED')
    make_certificate = runpy.run_path(str(HERE / 'hydrogen-loopback-tls-probe.py'))['certificate']
    numeric_rule = exact_rule_available()
    print('EXACT_IPV4_RULE_AVAILABLE' if numeric_rule else 'HOLD. EXACT_IPV4_RULE_UNSUPPORTED', flush=True)
    with tempfile.TemporaryDirectory(prefix='dosai-hydrogen-egress-', dir='/private/tmp') as directory:
        root = Path(directory)
        script = root / 'worker.py'
        shutil.copyfile(__file__, script)
        (root / 'parent-only').write_bytes(b'disposable canary')
        cert = make_certificate(root, NAME)
        alternate = make_certificate(root, 'wrong.fixture.invalid')
        for case in ('success', 'wrong-peer', 'wrong-attempt', 'extra-descriptor', 'no-release', 'wrong-name', 'stop'):
            try:
                qualify(root, script, case, cert, alternate, numeric_rule)
            except (Hold, OSError, subprocess.SubprocessError) as error:
                raise Hold(f'{case}: {error}') from None
            print(f'{case}: PASS', flush=True)
    print('NATIVE_SYNTHETIC_CUSTODY_PASSED', flush=True)
    return 0 if numeric_rule else 2


if __name__ == '__main__':
    try:
        if len(sys.argv) == 1:
            sys.exit(main())
        else:
            role, channel, nonce, *args = sys.argv[1:]
            if role == 'connector':
                case, port, other, *connected = args
                connector(int(channel), nonce.encode('ascii'), case, int(port), int(other),
                          int(connected[0]) if connected else None)
            elif role == 'broker':
                port, decoy, authority = args
                print(broker(int(channel), nonce.encode('ascii'), int(port), int(decoy), authority), flush=True)
            else:
                raise Hold('ROLE_REJECTED')
    except Hold as error:
        sys.exit(f'HOLD. {error}')
    except (OSError, subprocess.SubprocessError):
        sys.exit('HOLD. NATIVE_SETUP_OR_CLEANUP_REJECTED')
