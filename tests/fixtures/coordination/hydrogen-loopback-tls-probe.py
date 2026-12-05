"""Exercise HTTPS over a single disposable loopback port on Apple silicon."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import platform
import runpy
import select
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import threading


HERE = Path(__file__).resolve().parent
PILOT = HERE.parents[2] / 'tools/local-coordination-pilot'
DASHBOARD = runpy.run_path(str(PILOT / 'dashboard-client-startup.py'))
STARTUP = DASHBOARD['startup']
CANARY = runpy.run_path(str(HERE / 'offline-native-cli-probe.py'))['CANARY']
HOST = 'generativelanguage.googleapis.com'
ROUTE = '/v1beta/models/gemini-4-hydrogen:generateContent'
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
            server.requests += 1
            server.received.set()
            if server.case == 'stop':
                require(not self.connection.recv(1), 'STOP_PEER_STILL_OPEN')
                server.disconnected.set()
                return
            status = 307 if server.case == 'redirect' else 200
            body = b'x' * (16 * 1024 + 1) if server.case == 'oversized' else REPLY
            self.send_response(status)
            if status == 307:
                self.send_header('Location', f'https://127.0.0.1:{server.decoy_port}/redirect')
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Connection', 'close')
            self.end_headers()
            self.wfile.write(body)
        except (OSError, STARTUP.Hold):
            server.failed.set()


class LoopbackServer(ThreadingHTTPServer):
    def __init__(self, case, payload, decoy_port, cert, key):
        self.case, self.payload, self.decoy_port = case, payload, decoy_port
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


def qualify(case, expected, root, node, payload, pair, ca):
    home = root / 'codex'
    (home / 'work' / 'authority.pem').write_bytes(ca.read_bytes())
    with socket.socket() as decoy:
        decoy.bind(('127.0.0.1', 0))
        decoy.listen(1)
        port = decoy.getsockname()[1]
        with LoopbackServer(case, payload, port, *pair) as server, serving(server):
            allowed = str(server.server_port)

            def profile(binary, directory):
                return (STARTUP.app_server_profile(binary, directory) +
                        f'\n(allow network-outbound (remote tcp "localhost:{allowed}"))')

            def launch(args):
                return STARTUP.scoped_process(node, 'codex', home, args, profile=profile, own_session=True)

            with launch(['-e', CANARY, allowed, str(port), str(root / 'outside')]) as child:
                require(child.wait(timeout=5) == 0, 'SCOPED_FENCE_REJECTED')
                STARTUP.require_group_absent(child.pid)
            with launch([str(home / 'work' / 'client.cjs'), allowed]) as child:
                if case == 'stop':
                    DASHBOARD['wait_for_worker'](child, node)
                    require(server.received.wait(5), 'STOP_REQUEST_NOT_OBSERVED')
                    STARTUP.terminate_ready(child, node)
                    STARTUP.wait_for_cancellation(child, (-15,))
                    require(server.disconnected.wait(3), 'STOP_DISCONNECT_NOT_OBSERVED')
                else:
                    require(child.wait(timeout=5) == 0, 'TLS_CLIENT_REJECTED')
                STARTUP.require_group_absent(child.pid)
                require(child.stdout.read(128) == expected, 'TLS_RECEIPT_REJECTED')
            expected_requests = 0 if case in ('hostname', 'untrusted') else 1
            require(not server.failed.is_set() and server.requests == expected_requests, 'HTTP_REQUEST_COUNT_REJECTED')
            require(not select.select([decoy], [], [], 0)[0], 'OFF_PORT_CONNECTION_OBSERVED')


def main(node_path):
    require(platform.system() == 'Darwin' and platform.machine() == 'arm64', 'APPLE_SILICON_REQUIRED')
    require(ssl.HAS_TLSv1_3, 'TLS_1_3_REQUIRED')
    with tempfile.TemporaryDirectory(prefix='dosai-hydrogen-loopback-', dir='/private/tmp') as scratch:
        root = Path(scratch)
        node = STARTUP.stage_pinned_executable(node_path, root, STARTUP.PINS[2])
        STARTUP.prepare(root)
        (root / 'outside').write_text('synthetic')
        work = root / 'codex' / 'work'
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
            ('success', b'TLS_1_3_REVIEW_RECEIVED\n', valid, valid[0]),
            ('hostname', b'HOSTNAME_REJECTED\n', wrong, wrong[0]),
            ('untrusted', b'UNTRUSTED_CERT_REJECTED\n', valid, wrong[0]),
            ('redirect', b'REDIRECT_REJECTED\n', valid, valid[0]),
            ('oversized', b'OVERSIZED_REJECTED\n', valid, valid[0]),
            ('stop', b'', valid, valid[0]),
        )
        for case, expected, pair, ca in cases:
            try:
                qualify(case, expected, root, node, payload, pair, ca)
            except STARTUP.Hold as error:
                raise STARTUP.Hold(f'{case}: {error}') from None
            print(f'{case}: PASS', flush=True)
    print('LOOPBACK_TLS_1_3_FIXTURE_PASSED')


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2, 'PINNED_NODE_PATH_REQUIRED')
        main(sys.argv[1])
    except STARTUP.Hold as error:
        sys.exit(f'HOLD. {error}')
    except (OSError, subprocess.SubprocessError):
        sys.exit('HOLD. Loopback fixture setup or cleanup failed.')
