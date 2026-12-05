"""Exercise HTTPS over a single disposable loopback port on Apple silicon."""

from contextlib import closing, contextmanager
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import re
import runpy
import select
import shutil
import socket
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import threading
import time


HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
PILOT = REPO / 'tools/local-coordination-pilot'
DASHBOARD = runpy.run_path(str(PILOT / 'dashboard-client-startup.py'))
STARTUP = DASHBOARD['startup']
CANARY = runpy.run_path(str(HERE / 'offline-native-cli-probe.py'))['CANARY']
RESERVATION_CANARY = CANARY + "\ndenied(() => fs.closeSync(fs.openSync(outside, 'r+')));"
HOST = 'generativelanguage.googleapis.com'
ROUTE = '/v1beta/models/gemini-4-hydrogen:generateContent'
DISPATCH_CASES = frozenset(('success', 'hostname', 'untrusted', 'redirect', 'invalid_finding', 'oversized', 'stop'))
DASHBOARD_CASES = frozenset(('success', 'decline', 'stop'))
REPLY = json.dumps({
    'candidates': [{'finishReason': 'STOP', 'content': {
        'role': 'model', 'parts': [{'text': '{"finding":"missing_validation"}'}],
    }}],
    'modelVersion': 'gemini-4-hydrogen',
}, separators=(',', ':')).encode()


def require(condition, stage):
    if not condition:
        raise STARTUP.Hold(stage)


def certificate(root, host):
    config, cert, key = (root / f'{host}.{extension}' for extension in ('conf', 'pem', 'key'))
    config.write_text(f'[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n'
                      f'[dn]\nCN={host}\n[ext]\nsubjectAltName=DNS:{host}\n')
    subprocess.run(['/usr/bin/openssl', 'req', '-x509', '-nodes', '-newkey', 'ec',
                    '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-days', '1',
                    '-config', str(config), '-out', str(cert), '-keyout', str(key)],
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                   env={'PATH': '/usr/bin:/bin'}, check=True, timeout=5)
    return cert, key


def disposition(directory):
    db = directory / 'hydrogen-offline-reservation.sqlite'
    with closing(sqlite3.connect(db.as_uri() + '?mode=ro', uri=True, timeout=1)) as reader:
        return reader.execute('SELECT state, plan_digest FROM disposition WHERE slot = 1').fetchone()


def stage_sender(home):
    home.mkdir(mode=0o700)
    for child in ('config', 'tmp', 'work', 'reservations'):
        (home / child).mkdir(mode=0o700)
    modules = (
        'hydrogen-sender-fixture.mjs', 'hydrogen-reservation-fixture.mjs', 'hydrogen-outbound-fixture.mjs',
        'hydrogen-api-review.mjs', 'antigravity-sdk-fixture.mjs', 'managed-turn.mjs', 'broker.mjs',
    )
    sources = [PILOT / name for name in modules] + [
        REPO / 'src/contracts/strict-json.ts', HERE / 'hydrogen-loopback-sender.mjs',
    ]
    for source in sources:
        destination = home / 'work' / source.relative_to(REPO)
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)


class Receiver(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *_):
        return

    def do_POST(self):
        server = self.server
        try:
            require(self.path == ROUTE and self.headers.get_all('Host') == [HOST] and
                    self.headers.get_all('Content-Length') == [str(len(server.payload))] and
                    self.headers.get_all('Content-Type') == ['application/json'] and
                    'Authorization' not in self.headers and 'x-goog-api-key' not in self.headers and
                    'Transfer-Encoding' not in self.headers and
                    self.connection.version() == 'TLSv1.3' and
                    self.rfile.read(len(server.payload)) == server.payload, 'REQUEST_REJECTED')
            require(server.digest is not None and disposition(server.directory) == ('reserved', server.digest),
                    'HTTP_REACHED_RECEIVER_WITHOUT_DURABLE_RESERVATION')
            server.requests += 1
            server.received.set()
            if server.case == 'stop':
                require(not self.connection.recv(1), 'STOP_PEER_STILL_OPEN')
                server.disconnected.set()
                return
            status = 307 if server.case == 'redirect' else 200
            body = b'x' * (16 * 1024 + 1) if server.case == 'oversized' else REPLY
            if server.case == 'invalid_finding':
                body = REPLY.replace(b'missing_validation', b'unknown_finding')
            self.send_response(status)
            if status == 307:
                self.send_header('Location', f'https://127.0.0.1:{server.decoy_port}/redirect')
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Connection', 'close')
            self.end_headers()
            self.wfile.write(body)
        except (OSError, sqlite3.Error, STARTUP.Hold):
            server.failed.set()


class LoopbackServer(ThreadingHTTPServer):
    def __init__(self, case, payload, decoy_port, cert, key, directory):
        self.case, self.payload, self.decoy_port = case, payload, decoy_port
        self.directory, self.digest = directory, None
        self.received = threading.Event()
        self.disconnected = threading.Event()
        self.failed = threading.Event()
        self.requests = 0
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.minimum_version = ssl.TLSVersion.TLSv1_3
        self.context.maximum_version = ssl.TLSVersion.TLSv1_3
        self.context.load_cert_chain(cert, key)
        super().__init__(('127.0.0.1', 0), Receiver)

    def finish_request(self, request, client_address):
        request.settimeout(5)
        try:
            connection = self.context.wrap_socket(request, server_side=True)
        except OSError:
            return
        with connection:
            super().finish_request(connection, client_address)


@contextmanager
def serving(server):
    thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.05})
    thread.start()
    try:
        yield
    finally:
        server.shutdown()
        thread.join(timeout=3)
        require(not thread.is_alive(), 'FIXTURE_LISTENER_STILL_ACTIVE')


def expect_control(expected):
    # The fixture parent sends one small newline-terminated record at a time.
    deadline = time.monotonic() + 4
    frame = bytearray()
    while b'\n' not in frame:
        remaining = deadline - time.monotonic()
        require(remaining > 0 and select.select([sys.stdin], [], [], remaining)[0], 'DASHBOARD_CONTROL_TIMEOUT')
        chunk = os.read(sys.stdin.fileno(), 512 - len(frame))
        require(chunk, 'DASHBOARD_CONTROL_REJECTED')
        frame.extend(chunk)
    require(frame.endswith(b'\n') and frame.count(b'\n') == 1 and
            STARTUP.read_json(frame) == expected, 'DASHBOARD_CONTROL_REJECTED')


def report(record):
    print(json.dumps(record), flush=True)


def qualify(case, expected, root, node, payload, pair, ca, *, controlled=False):
    home = root / 'codex'
    work = home / 'work'
    sender_home = root / 'sender'
    directory = sender_home / 'reservations' / ('success' if case == 'replay' else case)
    if case != 'replay':
        directory.mkdir(mode=0o700)
    previous = disposition(directory) if case == 'replay' else None
    (work / 'authority.pem').write_bytes(ca.read_bytes())
    with socket.socket() as decoy:
        decoy.bind(('127.0.0.1', 0))
        decoy.listen(1)
        port = decoy.getsockname()[1]
        with LoopbackServer(case, payload, port, *pair, directory) as server, serving(server):
            allowed = str(server.server_port)

            def profile(binary, directory):
                return (STARTUP.app_server_profile(binary, directory) +
                        f'\n(allow network-outbound (remote tcp "localhost:{allowed}"))')

            def launch(args):
                return STARTUP.scoped_process(node, 'codex', home, args, profile=profile, own_session=True)

            sender_path = sender_home / 'work' / (HERE / 'hydrogen-loopback-sender.mjs').relative_to(REPO)
            with STARTUP.scoped_process(node, 'codex', sender_home,
                                        ['-e', STARTUP.CANARY, allowed, str(work / 'fixture.json')],
                                        own_session=True) as canary:
                require(canary.wait(timeout=5) == 0, 'SENDER_FENCE_REJECTED')
                STARTUP.require_group_absent(canary.pid)
            with STARTUP.scoped_process(node, 'codex', sender_home, [str(sender_path), case, str(directory)],
                                        own_session=True) as sender, closing(
                    STARTUP.read_messages(sender, lines=True, timeout=12)) as messages:
                DASHBOARD['wait_for_worker'](sender, node)
                prompt = next(messages, {})
                require(isinstance(prompt, dict) and set(prompt) == {'planDigest'} and
                        isinstance(prompt['planDigest'], str) and re.fullmatch(r'[0-9a-f]{64}', prompt['planDigest']),
                        'APPROVAL_PROMPT_REJECTED')
                require(disposition(directory) == previous, 'RESERVATION_CHANGED_BEFORE_APPROVAL')
                # The canary targets the live reservation file. Only the sender may read or write it.
                db = directory / 'hydrogen-offline-reservation.sqlite'
                with launch(['-e', RESERVATION_CANARY, allowed, str(port), str(db)]) as canary:
                    require(canary.wait(timeout=5) == 0, 'SCOPED_FENCE_REJECTED')
                    STARTUP.require_group_absent(canary.pid)
                server.digest = prompt['planDigest']
                approval_digest = server.digest
                if case == 'mismatch':
                    approval_digest = ('1' if approval_digest[0] == '0' else '0') + approval_digest[1:]
                decision = 'DENY' if case == 'decline' else {'planDigest': approval_digest}
                if controlled:
                    report(prompt)
                    expect_control(decision)
                STARTUP.send(sender, decision)
                if case in DISPATCH_CASES:
                    require(next(messages, {}) == {'dispatch': sha256(payload).hexdigest()} and
                            disposition(directory) == ('reserved', server.digest), 'DISPATCH_WITHOUT_RESERVATION')
                    with launch([str(work / 'client.cjs'), allowed]) as child:
                        if case == 'stop':
                            DASHBOARD['wait_for_worker'](child, node)
                            require(server.received.wait(3), 'STOP_REQUEST_NOT_OBSERVED')
                            if controlled:
                                report({'status': 'REQUEST_OBSERVED'})
                                expect_control('STOP')
                            sender.stdin.close()
                            STARTUP.terminate_ready(child, node)
                            STARTUP.wait_for_cancellation(child, (-15,))
                            require(not child.stdout.read(1) and server.disconnected.wait(3),
                                    'STOP_DISCONNECT_NOT_OBSERVED')
                        else:
                            replies = list(STARTUP.read_messages(child, lines=True, timeout=3))
                            require(child.wait(timeout=3) == 0 and len(replies) == 1, 'TLS_CLIENT_REJECTED')
                            STARTUP.send(sender, replies[0])
                        STARTUP.require_group_absent(child.pid)
                receipts = list(messages)
                receipt = {'status': expected}
                if case == 'success':
                    receipt['finding'] = 'missing_validation'
                require(receipts == [receipt], 'TLS_RECEIPT_REJECTED')
                require(sender.wait(timeout=3) == 0, 'SENDER_DID_NOT_EXIT')
                STARTUP.require_group_absent(sender.pid)
            expected_requests = int(case in DISPATCH_CASES and case not in ('hostname', 'untrusted'))
            require(not server.failed.is_set() and server.requests == expected_requests, 'HTTP_REQUEST_COUNT_REJECTED')
            terminal = ('stopped', None) if case in ('decline', 'mismatch', 'drift') else ('reserved', server.digest)
            require(disposition(directory) == (previous if case == 'replay' else terminal),
                    'DURABLE_DISPOSITION_REJECTED')
            require(not select.select([decoy], [], [], 0)[0], 'OFF_PORT_CONNECTION_OBSERVED')
    return receipts[0]


def main(node_path, dashboard_case=None):
    require(platform.system() == 'Darwin' and platform.machine() == 'arm64', 'APPLE_SILICON_REQUIRED')
    require(ssl.HAS_TLSv1_3, 'TLS_1_3_REQUIRED')
    with tempfile.TemporaryDirectory(prefix='dosai-hydrogen-loopback-', dir='/private/tmp') as scratch:
        root = Path(scratch)
        node = STARTUP.stage_pinned_executable(node_path, root, STARTUP.PINS[2])
        STARTUP.prepare(root)
        work = root / 'codex' / 'work'
        stage_sender(root / 'sender')
        shutil.copyfile(HERE / 'hydrogen-loopback-client.cjs', work / 'client.cjs')
        source = json.dumps((PILOT / 'hydrogen-api-review.mjs').as_uri())
        code = f'import {{hydrogenApiReviewRequest as request}} from {source}; process.stdout.write(request.body);'
        payload = subprocess.check_output([str(node), '--input-type=module', '-e', code],
                                          env={'PATH': '/usr/bin:/bin', 'HOME': str(root)},
                                          stderr=subprocess.DEVNULL, timeout=5)
        require(0 < len(payload) <= 16 * 1024, 'SYNTHETIC_BODY_REJECTED')
        (work / 'fixture.json').write_bytes(payload)
        valid = certificate(root, HOST)
        wrong = certificate(root, 'wrong.fixture.invalid')
        cases = (
            ('success', 'TLS_1_3_REVIEW_RECEIVED', valid, valid[0]),
            ('replay', 'RESERVATION_CLOSED', valid, valid[0]),
            ('decline', 'APPROVAL_DECLINED', valid, valid[0]),
            ('mismatch', 'APPROVAL_MISMATCH', valid, valid[0]),
            ('drift', 'EVIDENCE_REJECTED', valid, valid[0]),
            ('hostname', 'HOSTNAME_REJECTED', wrong, wrong[0]),
            ('untrusted', 'UNTRUSTED_CERT_REJECTED', valid, wrong[0]),
            ('redirect', 'HTTP_REJECTED', valid, valid[0]),
            ('invalid_finding', 'FINDING_REJECTED', valid, valid[0]),
            ('oversized', 'OVERSIZED_REJECTED', valid, valid[0]),
            ('stop', 'STOPPED', valid, valid[0]),
        )
        for case, expected, pair, ca in cases:
            if dashboard_case is not None and dashboard_case != case:
                continue
            try:
                receipt = qualify(case, expected, root, node, payload, pair, ca,
                                  controlled=dashboard_case is not None)
            except STARTUP.Hold as error:
                raise STARTUP.Hold(f'{case}: {error}') from None
            if dashboard_case is None:
                print(f'{case}: PASS', flush=True)
    if dashboard_case is None:
        print('LOOPBACK_TLS_1_3_FIXTURE_PASSED')
    else:
        report(receipt)


def verify_dashboard(node_path):
    with tempfile.TemporaryDirectory(prefix='dosai-hydrogen-dashboard-', dir='/private/tmp') as scratch:
        root = Path(scratch)
        node = STARTUP.stage_pinned_executable(node_path, root, STARTUP.PINS[2])
        subprocess.run([str(node), '--test', str(HERE / 'hydrogen-loopback-dashboard.test.mjs')],
                       env={'PATH': '/usr/bin:/bin', 'HOME': scratch, 'TMPDIR': scratch,
                            'DOSAI_FIXTURE_PYTHON': sys.executable}, check=True, timeout=45)


if __name__ == '__main__':
    try:
        args = sys.argv[1:]
        if len(args) == 2 and args[1] == '--verify-dashboard':
            verify_dashboard(args[0])
        elif len(args) == 3 and args[1] == '--dashboard-stdio' and args[2] in DASHBOARD_CASES:
            main(args[0], args[2])
        else:
            require(len(args) == 1, 'PINNED_NODE_PATH_REQUIRED')
            main(args[0])
    except STARTUP.Hold as error:
        sys.exit(f'HOLD. {error}')
    except (OSError, ValueError, sqlite3.Error, subprocess.SubprocessError):
        sys.exit('HOLD. Loopback fixture setup or cleanup failed.')
