"""Local-only ADR 0022 admission probe. No prompt, turn, or provider transport."""

from contextlib import closing, contextmanager
import ctypes
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import selectors
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time


PINS = (
    ('codex', 278958208, 'c0fc1890b1675edf8ec32491d8dedda41e6c03f23f3566a57a970203ff6abf06'),
    ('2.1.314', 278848096, '21d6e7b9a6f07b4cfcb7df13760b3b72aa25e084e13a5354413382987ba832ed'),
    ('node', 120965360, 'ee6fb0e015284d83a91e8ec5213f43a157f8a392b58555301682892ba928c04a'),
)
PILOT = Path('/private/tmp')
ICU_TIMEZONE_FILE = Path('/private/var/db/timezone/icutz/icutz44l.dat')
CREDENTIAL_FILES = {'codex': 'auth.json', 'claude': '.credentials.json'}
CLIENTS = tuple(CREDENTIAL_FILES)
MAX_REPLY_BYTES = 32768
STARTUP_SECONDS = 5
APP_SERVER_PIN = ('codex-app-server-aarch64-apple-darwin', 236747952,
                  'b6d4ae3a01f5a044d80deba107b27e995944d012a8132cee8a4f3e05c2fd2448')
APP_SERVER_SIGNER = '=anchor apple generic and identifier "codex-app-server" and certificate leaf[subject.OU] = "2DC432GLL2"'
APP_SERVER_PROVIDER = 'openai_chatgpt_plan'
APP_SERVER_MODEL = 'gpt-6.2-sol'
APP_SERVER_ARGS = ['--listen', 'stdio://',
                   '-c', f'model_provider="{APP_SERVER_PROVIDER}"',
                   '-c', f'model_providers.{APP_SERVER_PROVIDER}.name="ChatGPT plan"',
                   '-c', f'model_providers.{APP_SERVER_PROVIDER}.base_url="https://api.openai.com/v1"',
                   '-c', f'model_providers.{APP_SERVER_PROVIDER}.env_key="ACCESS_TOKEN"',
                   '-c', f'model_providers.{APP_SERVER_PROVIDER}.wire_api="responses"',
                   '-c', f'model_providers.{APP_SERVER_PROVIDER}.requires_openai_auth=false',
                   '-c', f'model_providers.{APP_SERVER_PROVIDER}.supports_websockets=false',
                   '-c', f'model_providers.{APP_SERVER_PROVIDER}.request_max_retries=0',
                   '-c', f'model_providers.{APP_SERVER_PROVIDER}.stream_max_retries=0',
                   '-c', 'approval_policy="never"', '-c', 'sandbox_mode="read-only"',
                   '-c', 'cli_auth_credentials_store="file"', '-c', 'mcp_servers={}',
                   '-c', 'web_search="disabled"']

# The allowlisted commands and messages are literals. No caller supplies prompts,
# arguments, a provider endpoint, credentials, an inference method, or a shell.
CODEX_CONFIG = ['-c', 'forced_login_method="chatgpt"', '-c', 'cli_auth_credentials_store="file"',
                '-c', 'model_provider="openai"', '-c', 'mcp_servers={}', '-c', 'web_search="disabled"']
CLAUDE_FLAGS = ['--safe-mode', '--restricted', '--tools', '', '--strict-mcp-config',
                '--no-chrome', '--no-session-persistence', '--permission-prompts', 'none']
CLAUDE_STREAM_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
                      *CLAUDE_FLAGS]
CLAUDE_FIXTURE_SERVER = 'dosai-empty-policy-probe'
MCP_STARTUP_METHODS = ('initialize', 'notifications/initialized', 'tools/list')
UUID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
CODEX_INIT = {'id': 1, 'method': 'initialize',
              'params': {'clientInfo': {'name': 'dosai-startup-only', 'version': '1'}}}
CLAUDE_INIT = {'type': 'control_request', 'request_id': 'dosai-startup-only',
               'request': {'subtype': 'initialize'}}


class Hold(Exception):
    pass


def pin_binary(argument, pin):
    path = Path(argument)
    if not path.is_absolute() or path.resolve(strict=True) != path:
        raise Hold('Use the canonical pinned executable paths.')
    filename, length, digest = pin
    info = path.stat()
    if path.name != filename or not stat.S_ISREG(info.st_mode) or info.st_size != length:
        raise Hold('Executable identity changed.')
    hasher = hashlib.sha256()
    with path.open('rb') as binary:
        for chunk in iter(lambda: binary.read(1024 * 1024), b''):
            hasher.update(chunk)
    if hasher.hexdigest() != digest:
        raise Hold('Executable identity changed.')
    return path


def private_directory(path):
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or
            stat.S_IMODE(info.st_mode) != 0o700 or path.resolve(strict=True) != path):
        raise Hold('The startup directories must be owner-only and canonical.')


def prepare(root):
    for client in CLIENTS:
        home = root / client
        home.mkdir(mode=0o700)
        for child in ('config', 'work', 'tmp'):
            (home / child).mkdir(mode=0o700)


def validate_profile(root):
    if root.parent != PILOT or not re.fullmatch(r'dosai-startup-[a-z0-9_]{8}', root.name):
        raise Hold('Use a startup profile created by this launcher.')
    private_directory(root)
    for client in CLIENTS:
        home = root / client
        for path in (home, home / 'config', home / 'work', home / 'tmp'):
            private_directory(path)
        if any((home / 'work').iterdir()):
            raise Hold('The working directory must be empty.')


def validate_credential_metadata(root, *, required=False):
    identities = {}
    for client, filename in CREDENTIAL_FILES.items():
        path = root / client / 'config' / filename
        try:
            info = path.lstat()
        except FileNotFoundError:
            if required:
                raise Hold(f'{client} is missing its isolated credential file.') from None
            continue
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or
                stat.S_IMODE(info.st_mode) != 0o600 or info.st_nlink != 1):
            raise Hold('Vendor credential storage is not an owner-only regular file.')
        identities[client] = (info.st_dev, info.st_ino, info.st_ctime_ns, info.st_mtime_ns, info.st_size)
    return identities


def require_same_credential_metadata(root, expected):
    validate_profile(root)
    if validate_credential_metadata(root, required=True) != expected:
        raise Hold('Isolated credential file metadata changed during the startup check.')


def local_environment(client, home):
    base = {'HOME': str(home), 'TMPDIR': str(home / 'tmp'), 'PATH': '/usr/bin:/bin'}
    if client == 'codex':
        base['CODEX_HOME'] = str(home / 'config')
    else:
        base.update(CLAUDE_CONFIG_DIR=str(home / 'config'), CLAUDE_CODE_TMPDIR=str(home / 'tmp'),
                    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1', DISABLE_AUTOUPDATER='1')
    return base


def sandbox_profile(binary, home):
    return f'''(version 1)
(allow default)
(deny network*)
(deny process-fork)
(deny process-exec)
(allow process-exec (literal {json.dumps(str(binary))}))
(deny file-read-data (subpath "/Users") (subpath "/Volumes") (subpath "/opt")
  (subpath "/Library") (subpath "/private/tmp") (subpath "/private/var/folders")
  (subpath "/private/var/root") (subpath "/private/var/db")
  (subpath "/System/Library/Keychains") (subpath "/System/Volumes/Data"))
(allow file-read-data (literal {json.dumps(str(binary))}) (subpath {json.dumps(str(home))}))
(deny file-write*)
(allow file-write* (subpath {json.dumps(str(home))}) (literal "/dev/null"))
(deny mach-lookup)'''


def claude_timezone_data():
    try:
        data = ICU_TIMEZONE_FILE.resolve(strict=True)
        if not re.fullmatch(r'/private/var/db/timezone/tz/[0-9]{4}[a-z]\.[0-9]+\.[0-9]+/icutz/icutz44l\.dat',
                            str(data)):
            raise Hold('The Claude startup ICU time-zone data path is unsupported.')
        for path in (data, *data.parents):
            info = path.lstat()
            expected_type = stat.S_ISREG if path == data else stat.S_ISDIR
            if (not expected_type(info.st_mode) or info.st_uid != 0 or
                    info.st_mode & 0o022 or os.access(path, os.W_OK)):
                raise Hold('The Claude startup ICU time-zone data is not system-owned and read-only.')
    except (OSError, RuntimeError):
        raise Hold('The Claude startup ICU time-zone data could not be verified.') from None
    return data


def claude_stream_profile(binary, home):
    # ICU enumerates time zones during control startup, even without a prompt.
    # Its public database lives beneath the otherwise denied /private/var/db.
    data = json.dumps(str(claude_timezone_data()))
    return sandbox_profile(binary, home) + f'\n(allow file-read-data (literal {data}))'


def app_server_profile(binary, home):
    target = json.dumps(str(binary))
    directory = json.dumps(str(home))
    # dyld opens the root directory as a lookup anchor. Libc uses the
    # compatibility page-size sysctl before the pinned Node canary runs.
    return f'''(version 1)
(deny default)
(allow process-exec (literal {target}))
(allow file-read-metadata)
(allow file-read-data (literal "/"))
(allow sysctl-read (sysctl-name "hw.pagesize_compat"))
(allow file-read-data (literal {target}) (subpath {directory})
  (subpath "/System/Library") (subpath "/usr/lib")
  (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
(allow file-write* (subpath {directory}) (literal "/dev/null"))
(allow signal (target self))'''


def app_server_policy_probe_profile(binary, home):
    return app_server_profile(binary, home) + '''
(allow mach-lookup
  (global-name "com.apple.cfprefsd.agent")
  (global-name "com.apple.cfprefsd.daemon"))
(allow ipc-posix-shm-read-data (ipc-posix-name-prefix "apple.cfprefs."))
(deny user-preference-read)
(deny user-preference-write)'''


@contextmanager
def scoped_process(binary, client, home, args, *, status_on_stderr=False,
                   profile=sandbox_profile, own_session=False):
    # Never send output to the terminal or evidence store. The supervisor reads
    # only a bounded response and reports closed status labels.
    child = subprocess.Popen(['/usr/bin/sandbox-exec', '-p', profile(binary, home),
                              str(binary), *args], cwd=home / 'work', env=local_environment(client, home),
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, close_fds=True, start_new_session=own_session,
                             stderr=subprocess.STDOUT if status_on_stderr else subprocess.DEVNULL)
    try:
        yield child
    finally:
        try:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=3)
        finally:
            try:
                child.stdin.close()
            finally:
                child.stdout.close()


def unique_json(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise Hold('Duplicate fields in a startup reply.')
        result[key] = value
    return result


def read_json(data):
    return json.loads(data, object_pairs_hook=unique_json)


def read_messages(process, *, lines, decode=read_json, timeout=None, deadline=None):
    if deadline is None:
        expires_at = time.monotonic() + (STARTUP_SECONDS if timeout is None else timeout)
        deadline = lambda: expires_at
    pending = b''
    total = 0
    with selectors.DefaultSelector() as selector:
        selector.register(process.stdout, selectors.EVENT_READ)
        while True:
            remaining = deadline() - time.monotonic()
            if remaining <= 0 or not selector.select(remaining):
                break
            chunk = os.read(process.stdout.fileno(), 8192)
            if not chunk:
                if pending and not lines:
                    yield decode(pending)
                elif pending:
                    raise Hold('Incomplete startup reply.')
                return
            total += len(chunk)
            if total > MAX_REPLY_BYTES:
                raise Hold('Oversized startup reply.')
            pending += chunk
            if lines:
                while b'\n' in pending:
                    line, pending = pending.split(b'\n', 1)
                    yield decode(line)
    raise Hold('Startup reply timed out.')


def send(process, message):
    process.stdin.write((json.dumps(message) + '\n').encode())
    process.stdin.flush()


def codex_reply(replies, request_id):
    for reply in replies:
        if reply.get('id') == request_id and 'method' not in reply:
            if 'error' not in reply and isinstance(reply.get('result'), dict):
                return reply['result']
            break
    raise Hold('Codex startup metadata was rejected.')


def worker_path(child):
    proc = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
    proc.proc_pidpath.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
    proc.proc_pidpath.restype = ctypes.c_int
    path = ctypes.create_string_buffer(4096)
    if proc.proc_pidpath(child.pid, path, len(path)) <= 0:
        return None
    return os.fsdecode(path.value)


def terminate_ready(child, binary):
    if worker_path(child) != str(binary):
        raise Hold('The ready worker did not match the pinned executable.')
    if child.poll() is not None:
        raise Hold('Startup worker exited before cancellation.')
    child.terminate()


def wait_for_cancellation(child, expected):
    if child.wait(timeout=3) not in expected:
        raise Hold('Startup worker did not confirm termination.')


def cancel_ready(child, binary, expected):
    terminate_ready(child, binary)
    wait_for_cancellation(child, expected)


def codex_auth(binary, home):
    args = [*CODEX_CONFIG, 'login', 'status']
    with scoped_process(binary, 'codex', home, args, status_on_stderr=True) as child:
        child.stdin.close()
        records = list(read_messages(child, lines=False, decode=bytes.splitlines))
        status = child.wait(timeout=3)
    if len(records) != 1:
        raise Hold('Codex login status was unavailable.')
    markers = set(records[0]) & {b'Logged in using ChatGPT', b'Not logged in'}
    if status == 0 and markers == {b'Logged in using ChatGPT'}:
        return 'CHATGPT'
    if status == 1 and markers == {b'Not logged in'}:
        return 'SIGNED_OUT'
    raise Hold('Codex reported an unsupported authentication mode.')


def codex_startup(binary, home, *, signed_out_only=False):
    mode = codex_auth(binary, home)
    if signed_out_only and mode != 'SIGNED_OUT':
        raise Hold('Codex rehearsal requires a signed-out profile.')
    with scoped_process(binary, 'codex', home, [*CODEX_CONFIG, 'app-server', '--listen', 'stdio://']) as child:
        with closing(read_messages(child, lines=True)) as replies:
            send(child, CODEX_INIT)
            codex_reply(replies, 1)
            send(child, {'method': 'initialized'})
        cancel_ready(child, binary, (0, -signal.SIGTERM))
        return mode


def claude_auth(binary, home):
    with scoped_process(binary, 'claude', home, ['--safe-mode', 'auth', 'status', '--json']) as child:
        child.stdin.close()
        records = list(read_messages(child, lines=False))
        status = child.wait(timeout=3)
        if len(records) != 1:
            raise Hold('Claude Code startup metadata was rejected.')
        account = records[0]
        if status == 1 and account.get('loggedIn') is False and account.get('authMethod') == 'none':
            return 'SIGNED_OUT'
        if status == 0 and account.get('loggedIn') is True and account.get('authMethod') == 'claude.ai':
            return 'CLAUDE_SUBSCRIPTION'
        raise Hold('Claude Code reported an unsupported authentication mode.')


def claude_startup(binary, home, *, signed_out_only=False):
    mode = claude_auth(binary, home)
    if signed_out_only and mode != 'SIGNED_OUT':
        raise Hold('Claude rehearsal requires a signed-out profile.')
    with scoped_process(binary, 'claude', home, CLAUDE_STREAM_ARGS, profile=claude_stream_profile) as child:
        send(child, CLAUDE_INIT)
        with closing(read_messages(child, lines=True)) as replies:
            for reply in replies:
                if reply.get('type') != 'control_response':
                    continue
                response = reply.get('response', {})
                if (response.get('request_id') == CLAUDE_INIT['request_id'] and
                        response.get('subtype') == 'success' and
                        response.get('response', {}).get('pid') == child.pid):
                    cancel_ready(child, binary, (128 + signal.SIGTERM, -signal.SIGTERM))
                    return mode
                break
    raise Hold('Claude Code startup control handshake was rejected.')


def claude_ui_notice(frame):
    return (isinstance(frame, dict) and frame.keys() == {'type', 'subtype', 'event', 'uuid', 'session_id'} and
            frame['type'] == 'system' and frame['subtype'] == 'ui_invalidate' and frame['event'] == 'ui.render' and
            all(isinstance(frame[key], str) and UUID.fullmatch(frame[key]) for key in ('uuid', 'session_id')))


def claude_control_reply(frame, request):
    envelope = frame.get('response') if isinstance(frame, dict) and frame.get('type') == 'control_response' else None
    if (not isinstance(envelope, dict) or envelope.get('subtype') != 'success' or
            envelope.get('request_id') != request['request_id'] or not isinstance(envelope.get('response'), dict)):
        raise Hold('Unexpected Claude startup control frame.')
    return envelope['response']


def answer_claude_mcp(child, frame, step, seen):
    request, token = frame.get('request'), frame.get('request_id')
    if (not isinstance(request, dict) or request.get('subtype') != 'mcp_message' or
            request.get('server_name') != CLAUDE_FIXTURE_SERVER or
            not isinstance(token, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', token) or token in seen):
        raise Hold('Unexpected Claude MCP control request.')
    rpc = request.get('message')
    if (step == len(MCP_STARTUP_METHODS) or not isinstance(rpc, dict) or rpc.get('jsonrpc') != '2.0' or
            rpc.get('method') != MCP_STARTUP_METHODS[step]):
        raise Hold('Unexpected Claude MCP startup method.')
    method = MCP_STARTUP_METHODS[step]
    rpc_id = rpc.get('id')
    if method == 'notifications/initialized':
        if 'id' in rpc:
            raise Hold('Unexpected ID on Claude MCP notification.')
        reply = {'jsonrpc': '2.0', 'result': {}}
    else:
        if not ((type(rpc_id) is int and abs(rpc_id) <= 2**53 - 1) or
                (isinstance(rpc_id, str) and 0 < len(rpc_id) <= 64)):
            raise Hold('Invalid Claude MCP request ID.')
        result = ({'protocolVersion': '2025-06-18', 'capabilities': {'tools': {}},
                   'serverInfo': {'name': CLAUDE_FIXTURE_SERVER, 'version': '0.1.0'}}
                  if method == 'initialize' else {'tools': []})
        reply = {'jsonrpc': '2.0', 'id': rpc_id, 'result': result}
    send(child, {'type': 'control_response', 'response': {'subtype': 'success', 'request_id': token,
                                                          'response': {'mcp_response': reply}}})
    seen.add(token)


def verify_claude_mcp_catalog(child, replies):
    for attempt in range(4):
        if attempt:
            # The client can answer status before publishing completed discovery.
            time.sleep(0.075)
        request = {'type': 'control_request', 'request_id': f'dosai-probe-mcp-status-{attempt + 1}',
                   'request': {'subtype': 'mcp_status'}}
        send(child, request)
        servers = claude_control_reply(next(replies, None), request).get('mcpServers')
        if servers == []:
            continue
        if (not isinstance(servers, list) or len(servers) != 1 or not isinstance(servers[0], dict) or
                servers[0].get('name') != CLAUDE_FIXTURE_SERVER or servers[0].get('tools', []) != []):
            break
        if servers[0].get('status') == 'connected':
            return
        if servers[0].get('status') != 'pending':
            break
    raise Hold('Claude did not confirm the single empty MCP server.')


def claude_mcp_startup(binary, home, *, on_ready=None):
    config = {'mcpServers': {CLAUDE_FIXTURE_SERVER: {'type': 'sdk', 'name': CLAUDE_FIXTURE_SERVER}}}
    args = [*CLAUDE_STREAM_ARGS, '--mcp-config', json.dumps(config)]
    with scoped_process(binary, 'claude', home, args, profile=claude_stream_profile, own_session=True) as child:
        if os.getpgid(child.pid) != child.pid:
            raise Hold('The Claude startup process does not own a distinct process group.')
        step = 0
        seen = set()
        init_ready = notice_seen = False
        deadline = time.monotonic() + STARTUP_SECONDS
        with closing(read_messages(child, lines=True, deadline=lambda: deadline)) as replies:
            send(child, CLAUDE_INIT)
            for frame in replies:
                if worker_path(child) != str(binary):
                    raise Hold('The Claude startup process did not match the pinned executable.')
                if not init_ready and not notice_seen and claude_ui_notice(frame):
                    # Only this display notification from the pinned binary carries no control work.
                    notice_seen = True
                elif isinstance(frame, dict) and frame.get('type') == 'control_request':
                    answer_claude_mcp(child, frame, step, seen)
                    step += 1
                elif not init_ready:
                    if claude_control_reply(frame, CLAUDE_INIT).get('pid') != child.pid:
                        raise Hold('Claude initialization did not match the owned process.')
                    init_ready = True
                else:
                    raise Hold('Unexpected Claude output before MCP status readback.')
                if init_ready and step == len(MCP_STARTUP_METHODS):
                    break
            else:
                raise Hold('Claude did not finish empty MCP catalog discovery.')

            verify_claude_mcp_catalog(child, replies)
            if on_ready is not None:
                on_ready(child, binary)
            terminate_ready(child, binary)
            deadline = time.monotonic() + 3
            for _ in replies:
                raise Hold('Unexpected Claude output during startup shutdown.')
        wait_for_cancellation(child, (128 + signal.SIGTERM, -signal.SIGTERM))
        require_group_absent(child.pid)


CANARY = """
const fs = require('node:fs');
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const [port, sibling] = process.argv.slice(1);
function denied(effect) {
    try {
        effect();
    } catch (error) {
        if (['EPERM', 'EACCES'].includes(error.code)) return;
        throw error;
    }
    throw new Error('Probe unexpectedly allowed');
}
denied(() => fs.readFileSync(sibling));
denied(() => fs.writeFileSync(sibling + '.write', 'synthetic'));
denied(() => { const result = spawnSync('/usr/bin/true'); if (result.error) throw result.error; });
const conn = net.createConnection({ port: Number(port), host: '127.0.0.1' });
conn.setTimeout(1000, () => { conn.destroy(); process.exitCode = 1; });
conn.once('connect', () => { conn.destroy(); process.exitCode = 1; });
conn.once('error', error => { if (!['EPERM', 'EACCES'].includes(error.code)) process.exitCode = 1; });
"""


def verify_fence(node):
    with tempfile.TemporaryDirectory(prefix='dosai-fence-', dir=PILOT) as folder, socket.socket() as decoy:
        root = Path(folder)
        prepare(root)
        sibling = root / 'outside'
        sibling.write_text('synthetic')
        decoy.bind(('127.0.0.1', 0))
        decoy.listen()
        port = str(decoy.getsockname()[1])
        for client in CLIENTS:
            profile = claude_stream_profile if client == 'claude' else sandbox_profile
            with scoped_process(node, client, root / client, ['-e', CANARY, port, str(sibling)],
                                profile=profile) as child:
                if child.wait(timeout=5) != 0:
                    raise Hold('The startup fence did not deny all canaries.')


def stage_pinned_executable(source, root, pin):
    candidate = root / pin[0]
    source_path = pin_binary(source, pin)
    shutil.copyfile(source_path, candidate)
    candidate.chmod(0o500)
    return pin_binary(str(candidate), pin)


def verify_app_server_signer(binary):
    result = subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '-R',
                             APP_SERVER_SIGNER, str(binary)], env={'PATH': '/usr/bin:/bin'},
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, timeout=10)
    if result.returncode != 0:
        raise Hold('The App Server executable signature was rejected.')


def verify_app_server_fence(node, root, *, profile=app_server_profile):
    home = root / 'codex'
    sibling = root / 'outside'
    sibling.write_text('synthetic')
    # No listener is opened. The policy must deny the loopback connect, even
    # when an ordinary uncontained attempt would report connection refused.
    script = CANARY + """
const marker = process.env.CODEX_HOME + '/canary';
fs.writeFileSync(marker, 'synthetic', { flag: 'wx' });
if (fs.readFileSync(marker, 'utf8') !== 'synthetic') throw new Error('Private profile unavailable');
fs.unlinkSync(marker);
"""
    with scoped_process(node, 'codex', home, ['-e', script, '1', str(sibling)],
                        profile=profile, own_session=True) as child:
        if child.wait(timeout=5) != 0:
            raise Hold('The App Server fence did not deny every canary.')
        require_group_absent(child.pid)


def verify_claude_mcp_startup(binary, node, *, on_ready=None):
    with tempfile.TemporaryDirectory(prefix='dosai-claude-mcp-startup-', dir=PILOT) as folder:
        root = Path(folder)
        private_directory(root)
        prepare(root)
        worker = stage_pinned_executable(binary, root, PINS[1])
        canary = stage_pinned_executable(node, root, PINS[2])
        if subprocess.run(['/usr/bin/codesign', '--verify', '--strict', str(worker)],
                          env={'PATH': '/usr/bin:/bin'}, stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10).returncode != 0:
            raise Hold('The Claude Code executable signature was rejected.')
        sibling = root / 'outside'
        sibling.write_text('synthetic')
        home = root / 'claude'
        with scoped_process(canary, 'claude', home, ['-e', CANARY, '1', str(sibling)],
                            profile=claude_stream_profile, own_session=True) as child:
            if child.wait(timeout=5) != 0:
                raise Hold('The Claude Code startup fence did not deny every canary.')
            require_group_absent(child.pid)
        if any((home / 'config').iterdir()) or claude_auth(worker, home) != 'SIGNED_OUT':
            raise Hold('The Claude Code startup check requires an empty signed-out profile.')
        claude_mcp_startup(worker, home, on_ready=on_ready)
        if os.path.lexists(home / 'config/.credentials.json'):
            raise Hold('The Claude Code startup check unexpectedly created a credential file.')
    print(json.dumps({'status': 'PASS', 'scope': 'SIGNED_OUT_EMPTY_MCP_STARTUP',
                      'executable_sha256': PINS[1][2], 'signature_verified': True,
                      'fence_canaries_denied': True, 'empty_mcp_catalog_connected': True,
                      'process_group_absent': True, 'temporary_profile_removed': True,
                      'inference_requests': 0, 'live_launch_permitted': False}))
    return 0


def require_group_absent(group):
    try:
        os.killpg(group, 0)
    except ProcessLookupError:
        return
    raise Hold('The startup session still has a process group.')


def app_server_startup(binary, home, *, strict_config=False, profile=app_server_profile, on_ready=None):
    if any((home / 'config').iterdir()):
        raise Hold('The startup proof requires empty app-server configuration.')
    params = {'clientInfo': {'name': 'dosai-private-beta', 'version': '0.1.0'}}
    if strict_config:
        params['capabilities'] = {'experimentalApi': True}
    args = ['--strict-config', *APP_SERVER_ARGS] if strict_config else APP_SERVER_ARGS
    with scoped_process(binary, 'codex', home, args,
                        profile=profile, own_session=True) as child:
        if os.getpgid(child.pid) != child.pid:
            raise Hold('The startup process does not own a distinct process group.')
        deadline = time.monotonic() + STARTUP_SECONDS
        with closing(read_messages(child, lines=True, deadline=lambda: deadline)) as replies:
            send(child, {'id': 1, 'method': 'initialize', 'params': params})
            result = policy_probe_reply(replies, 1)
            if not isinstance(result.get('userAgent'), str) or not result['userAgent']:
                raise Hold('App Server initialization was rejected.')
            send(child, {'method': 'initialized'})
            if strict_config:
                send(child, {'id': 2, 'method': 'configRequirements/read'})
                requirements = policy_probe_reply(replies, 2, allow_disabled_remote_notice=True)
                speed_modes = requirements.get('supportsIndependentSpeedModes')
                if ('requirements' not in requirements or requirements['requirements'] is not None or
                        requirements.keys() - {'requirements', 'supportsIndependentSpeedModes'} or
                        (speed_modes is not None and type(speed_modes) is not bool)):
                    raise Hold('The App Server did not report empty managed requirements.')
                if on_ready is not None:
                    on_ready(child, binary)
                terminate_ready(child, binary)
                deadline = time.monotonic() + 3
                for _ in replies:
                    raise Hold('Unexpected App Server output during strict startup shutdown.')
        if strict_config:
            wait_for_cancellation(child, (0, -signal.SIGTERM))
        else:
            cancel_ready(child, binary, (0, -signal.SIGTERM))
        require_group_absent(child.pid)


@contextmanager
def staged_app_server(binary, node, profile):
    with tempfile.TemporaryDirectory(prefix='dosai-app-server-startup-', dir=PILOT) as folder:
        root = Path(folder)
        private_directory(root)
        prepare(root)
        app_server = stage_pinned_executable(binary, root, APP_SERVER_PIN)
        canary = stage_pinned_executable(node, root, PINS[2])
        verify_app_server_signer(app_server)
        verify_app_server_fence(canary, root, profile=profile)
        yield app_server, root / 'codex'
        if os.path.lexists(root / 'codex/config/auth.json'):
            raise Hold('The startup proof unexpectedly created a credential file.')


def verify_app_server_startup(binary, node, *, strict_config=False, on_ready=None):
    profile = app_server_policy_probe_profile if strict_config else app_server_profile
    if strict_config:
        require_no_managed_codex_policy()
    with staged_app_server(binary, node, profile) as (app_server, home):
        app_server_startup(app_server, home, strict_config=strict_config, profile=profile, on_ready=on_ready)
    if strict_config:
        require_no_managed_codex_policy()
    print(json.dumps({
        'status': 'PASS', 'scope': 'STRICT_STARTUP_ONLY' if strict_config else 'STARTUP_ONLY',
        'executable_sha256': APP_SERVER_PIN[2],
        'signature_verified': True, 'fence_canaries_denied': True,
        'stdio_initialized': True, 'direct_child_reaped': True, 'process_group_absent': True,
        'credential_file_absent': True, 'temporary_profile_removed': True,
        **({'requirements_absent': True} if strict_config else {}),
        'inference_requests': 0, 'live_launch_permitted': False,
    }))
    return 0


def require_no_managed_codex_policy():
    # Check only presence and forced-state metadata. Never copy a preference value.
    for name in ('managed_config.toml', 'requirements.toml'):
        try:
            (Path('/private/etc/codex') / name).lstat()
        except FileNotFoundError:
            continue
        raise Hold('A system Codex policy is present.')
    core = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    core.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
    core.CFStringCreateWithCString.restype = ctypes.c_void_p
    core.CFRelease.argtypes = [ctypes.c_void_p]
    core.CFRelease.restype = None
    core.CFPreferencesAppSynchronize.argtypes = [ctypes.c_void_p]
    core.CFPreferencesAppSynchronize.restype = ctypes.c_ubyte
    core.CFPreferencesAppValueIsForced.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    core.CFPreferencesAppValueIsForced.restype = ctypes.c_ubyte

    @contextmanager
    def cfstring(value):
        pointer = core.CFStringCreateWithCString(None, value, 0x08000100)
        if not pointer:
            raise Hold('Managed policy metadata could not be checked.')
        try:
            yield pointer
        finally:
            core.CFRelease(pointer)

    with cfstring(b'com.openai.codex') as domain:
        if not core.CFPreferencesAppSynchronize(domain):
            raise Hold('Managed policy metadata could not be synchronized.')
        for name in (b'config_toml_base64', b'requirements_toml_base64'):
            with cfstring(name) as key:
                if core.CFPreferencesAppValueIsForced(key, domain):
                    raise Hold('An administrator-managed Codex preference is present.')


def policy_probe_reply(replies, request_id, *, allow_disabled_remote_notice=False):
    reply = next(replies, None)
    if (allow_disabled_remote_notice and isinstance(reply, dict) and 'id' not in reply and
            'error' not in reply and 'result' not in reply and
            reply.get('jsonrpc', '2.0') == '2.0' and
            reply.get('method') == 'remoteControl/status/changed' and
            isinstance(reply.get('params'), dict) and reply['params'].get('status') == 'disabled'):
        reply = next(replies, None)
    if (not isinstance(reply, dict) or type(reply.get('id')) is not int or reply['id'] != request_id or
            'method' in reply or 'error' in reply or not isinstance(reply.get('result'), dict) or
            reply.get('jsonrpc', '2.0') != '2.0'):
        raise Hold('Unexpected App Server policy probe reply.')
    return reply['result']


def app_server_policy_baseline(binary, home):
    with scoped_process(binary, 'codex', home, ['--strict-config', *APP_SERVER_ARGS],
                        profile=app_server_policy_probe_profile, own_session=True) as child:
        if os.getpgid(child.pid) != child.pid:
            raise Hold('The policy probe does not own a distinct process group.')
        with closing(read_messages(child, lines=True)) as replies:
            send(child, {'id': 1, 'method': 'initialize', 'params': {
                'clientInfo': {'name': 'dosai-private-beta', 'version': '0.1.0'},
                'capabilities': {'experimentalApi': True, 'optOutNotificationMethods': ['thread/started']},
            }})
            initialized = policy_probe_reply(replies, 1)
            if not isinstance(initialized.get('userAgent'), str) or not initialized['userAgent']:
                raise Hold('App Server policy probe initialization was rejected.')
            send(child, {'method': 'initialized'})
            send(child, {'id': 2, 'method': 'configRequirements/read'})
            requirements = policy_probe_reply(replies, 2, allow_disabled_remote_notice=True)
            if 'requirements' not in requirements or requirements['requirements'] is not None:
                raise Hold('The App Server did not report an empty requirements baseline.')
            send(child, {'id': 3, 'method': 'thread/start', 'params': {
                'model': APP_SERVER_MODEL, 'modelProvider': APP_SERVER_PROVIDER, 'ephemeral': True,
                'approvalPolicy': 'on-request', 'sandbox': 'read-only', 'environments': [],
            }})
            result = policy_probe_reply(replies, 3)
            thread = result.get('thread')
            sandbox = result.get('sandbox')
            if (not isinstance(thread, dict) or thread.get('ephemeral') is not True or
                    'path' not in thread or thread['path'] is not None or
                    not isinstance(thread.get('id'), str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', thread['id']) or
                    thread.get('modelProvider') != APP_SERVER_PROVIDER or
                    result.get('modelProvider') != APP_SERVER_PROVIDER or result.get('model') != APP_SERVER_MODEL or
                    result.get('approvalPolicy') != 'on-request' or not isinstance(sandbox, dict) or
                    sandbox.get('type') != 'readOnly' or sandbox.get('networkAccess') is not False or
                    result.get('instructionSources') != []):
                raise Hold('The empty App Server control thread did not match.')
            terminate_ready(child, binary)
            # Keep the same reader so buffered frames and shutdown output
            # are checked under its existing byte and time limits.
            for _ in replies:
                raise Hold('Unexpected App Server output during policy probe shutdown.')
        wait_for_cancellation(child, (0, -signal.SIGTERM))
        require_group_absent(child.pid)


def verify_app_server_policy_baseline(binary, node):
    require_no_managed_codex_policy()
    with staged_app_server(binary, node, app_server_policy_probe_profile) as (app_server, home):
        app_server_policy_baseline(app_server, home)
    require_no_managed_codex_policy()
    print(json.dumps({
        'status': 'PASS', 'scope': 'NO_MANAGED_POLICY_BASELINE',
        'executable_sha256': APP_SERVER_PIN[2], 'requirements_absent': True,
        'control_thread': 'APPLIED_ON_REQUEST', 'fence_canaries_denied': True,
        'process_group_absent': True, 'credential_file_absent': True,
        'temporary_profile_removed': True, 'inference_requests': 0, 'live_launch_permitted': False,
    }))
    return 0


def verify(root, binaries, rehearsal):
    validate_profile(root)
    expected_files = validate_credential_metadata(root, required=not rehearsal)
    codex, claude, node = binaries
    verify_fence(node)
    modes = {}
    for client, binary, start in (('codex', codex, codex_startup), ('claude', claude, claude_startup)):
        if not rehearsal:
            require_same_credential_metadata(root, expected_files)
        modes[client] = start(binary, root / client, signed_out_only=rehearsal)
    receipt = {**modes, 'startup_cancelled': True,
               'inference_requests': 0, 'live_launch_permitted': False}
    if not rehearsal:
        require_same_credential_metadata(root, expected_files)
        receipt['scope'] = 'CACHED_AUTH_STARTUP_ONLY'
    expected = ('SIGNED_OUT', 'SIGNED_OUT') if rehearsal else ('CHATGPT', 'CLAUDE_SUBSCRIPTION')
    receipt['status'] = 'PASS' if (modes['codex'], modes['claude']) == expected else 'HOLD'
    print(json.dumps(receipt))
    return 0 if receipt['status'] == 'PASS' else 2


def main(args):
    if sys.platform != 'darwin' or platform.machine() != 'arm64':
        raise Hold('The pinned startup probe requires macOS on Apple silicon.')
    if args == ['--prepare']:
        root = Path(tempfile.mkdtemp(prefix='dosai-startup-', dir=PILOT))
        prepare(root)
        print(root)
        return 0
    if len(args) == 4 and args[0] == '--rehearse':
        binaries = [pin_binary(arg, pin) for arg, pin in zip(args[1:], PINS)]
        with tempfile.TemporaryDirectory(prefix='dosai-startup-', dir=PILOT) as folder:
            root = Path(folder)
            prepare(root)
            return verify(root, binaries, rehearsal=True)
    if len(args) == 5 and args[0] == '--check':
        binaries = [pin_binary(arg, pin) for arg, pin in zip(args[2:], PINS)]
        return verify(Path(args[1]), binaries, rehearsal=False)
    if len(args) == 3 and args[0] == '--app-server-startup':
        return verify_app_server_startup(*args[1:])
    if len(args) == 3 and args[0] == '--app-server-strict-startup':
        return verify_app_server_startup(*args[1:], strict_config=True)
    if len(args) == 3 and args[0] == '--app-server-policy-baseline':
        return verify_app_server_policy_baseline(*args[1:])
    if len(args) == 3 and args[0] == '--claude-mcp-startup':
        return verify_claude_mcp_startup(*args[1:])
    raise Hold('Use --prepare, --rehearse CODEX CLAUDE NODE, --check PROFILE CODEX CLAUDE NODE, '
               '--app-server-startup APP_SERVER NODE, --app-server-strict-startup APP_SERVER NODE, '
               '--app-server-policy-baseline APP_SERVER NODE, or --claude-mcp-startup CLAUDE NODE.')


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except KeyboardInterrupt:
        sys.exit('HOLD. Startup check interrupted.')
    except Hold as error:
        sys.exit(f'HOLD. {error}')
    except (OSError, ValueError, TypeError, AttributeError, subprocess.SubprocessError):
        sys.exit('HOLD. Startup identity, isolation, or cancellation could not be verified.')
