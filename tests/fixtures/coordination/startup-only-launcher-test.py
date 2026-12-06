"""Regression checks for the fixed startup protocol and profile admission."""

import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch


SOURCE = Path(__file__).resolve().parents[3] / 'tools/local-coordination-pilot/startup-only-launcher.py'
spec = importlib.util.spec_from_file_location('startup_launcher', SOURCE)
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


def claude_reply(request_id, **detail):
    return {'type': 'control_response', 'response': {'subtype': 'success', 'request_id': request_id,
                                                      'response': detail}}


def claude_mcp_frame(method, token, **fields):
    return {'type': 'control_request', 'request_id': token,
            'request': {'subtype': 'mcp_message', 'server_name': launcher.CLAUDE_FIXTURE_SERVER,
                        'message': {'jsonrpc': '2.0', 'method': method, **fields}}}


class StartupLauncherTest(unittest.TestCase):
    def test_codex_uses_native_status_without_an_app_server_account_request(self):
        child = object()
        with patch.object(launcher, 'codex_auth', return_value='CHATGPT'), \
                patch.object(launcher, 'scoped_process', return_value=contextlib.nullcontext(child)), \
                patch.object(launcher, 'read_messages', return_value=({'id': 1, 'result': {}} for _ in range(1))), \
                patch.object(launcher, 'send') as send, patch.object(launcher, 'cancel_ready') as cancel:
            self.assertEqual(launcher.codex_startup('/pinned/codex', Path('/isolated')), 'CHATGPT')
        self.assertEqual([call.args[1]['method'] for call in send.call_args_list], ['initialize', 'initialized'])
        cancel.assert_called_once()

    def test_codex_classifies_only_exact_native_status_labels(self):
        for code, output, expected in [
            (0, [b'warning', b'Logged in using ChatGPT'], 'CHATGPT'),
            (1, [b'Not logged in'], 'SIGNED_OUT'),
            (0, [b'Logged in using an API key'], None),
            (0, [b'prefix Logged in using ChatGPT suffix'], None),
            (0, [b'Logged in using ChatGPT', b'Not logged in'], None),
        ]:
            with self.subTest(code=code, expected=expected):
                child = Mock()
                child.wait.return_value = code
                with patch.object(launcher, 'scoped_process', return_value=contextlib.nullcontext(child)) as spawn, \
                        patch.object(launcher, 'read_messages', return_value=iter([output])):
                    if expected is None:
                        with self.assertRaises(launcher.Hold):
                            launcher.codex_auth('/pinned/codex', Path('/isolated'))
                    else:
                        self.assertEqual(launcher.codex_auth('/pinned/codex', Path('/isolated')), expected)
                self.assertTrue(spawn.call_args.kwargs['status_on_stderr'])
                self.assertEqual(spawn.call_args.args[-1][-2:], ['login', 'status'])

    def test_claude_sends_only_initialize_and_cancels_the_matching_peer(self):
        class Child:
            pid = 42

        child = Child()
        event = {'type': 'control_response', 'response': {
            'request_id': 'dosai-startup-only', 'subtype': 'success', 'response': {'pid': child.pid}}}
        with patch.object(launcher, 'claude_auth', return_value='CLAUDE_SUBSCRIPTION'), \
                patch.object(launcher, 'scoped_process', return_value=contextlib.nullcontext(child)) as spawn, \
                patch.object(launcher, 'read_messages', return_value=(row for row in [event])), \
                patch.object(launcher, 'send') as send, patch.object(launcher, 'cancel_ready') as cancel:
            self.assertEqual(launcher.claude_startup('/pinned/claude', Path('/isolated')), 'CLAUDE_SUBSCRIPTION')
        send.assert_called_once_with(child, {'type': 'control_request', 'request_id': 'dosai-startup-only',
                                             'request': {'subtype': 'initialize'}})
        self.assertIs(spawn.call_args.kwargs['profile'], launcher.claude_stream_profile)
        cancel.assert_called_once()

    def test_claude_rejects_another_process_claiming_readiness(self):
        class Child:
            pid = 42

        event = {'type': 'control_response', 'response': {
            'request_id': 'dosai-startup-only', 'subtype': 'success', 'response': {'pid': 43}}}
        with patch.object(launcher, 'claude_auth', return_value='CLAUDE_SUBSCRIPTION'), \
                patch.object(launcher, 'scoped_process', return_value=contextlib.nullcontext(Child())), \
                patch.object(launcher, 'read_messages', return_value=(row for row in [event])), \
                patch.object(launcher, 'send'), patch.object(launcher, 'cancel_ready') as cancel:
            with self.assertRaises(launcher.Hold):
                launcher.claude_startup('/pinned/claude', Path('/isolated'))
        cancel.assert_not_called()

    @contextlib.contextmanager
    def claude_mcp_fixture(self, frames):
        binary = Path('/fixture/claude')
        child = Mock(pid=42)
        trace = Mock()
        with patch.object(launcher, 'scoped_process', return_value=contextlib.nullcontext(child)) as spawn, \
                patch.object(launcher.os, 'getpgid', return_value=42), \
                patch.object(launcher, 'worker_path', return_value=str(binary)), \
                patch.object(launcher, 'read_messages', return_value=(frame for frame in frames)), \
                patch.object(launcher, 'send', trace.send), \
                patch.object(launcher, 'terminate_ready', trace.terminate), \
                patch.object(launcher, 'wait_for_cancellation', trace.reap), \
                patch.object(launcher, 'require_group_absent', trace.absent), \
                patch.object(launcher.time, 'sleep'):
            yield lambda: launcher.claude_mcp_startup(binary, Path('/fixture/home')), trace, spawn

    def test_claude_empty_catalog_waits_for_discovery_and_reaps_the_worker(self):
        notice = {'type': 'system', 'subtype': 'ui_invalidate', 'event': 'ui.render',
                  'uuid': 'aaaaaaaa-0000-0000-0000-000000000000', 'session_id': 'bbbbbbbb-0000-0000-0000-000000000000'}
        frames = [claude_mcp_frame('initialize', 'server-1', id=1), notice,
                  claude_reply('dosai-startup-only', pid=42),
                  claude_mcp_frame('notifications/initialized', 'server-2'),
                  claude_mcp_frame('tools/list', 'server-3', id=2),
                  claude_reply('dosai-probe-mcp-status-1', mcpServers=[]),
                  claude_reply('dosai-probe-mcp-status-2', mcpServers=[
                      {'name': launcher.CLAUDE_FIXTURE_SERVER, 'status': 'connected', 'tools': []}])]
        with self.claude_mcp_fixture(frames) as (run, trace, spawn):
            run()
        sent = [item.args[1] for item in trace.send.call_args_list]
        self.assertEqual([row['request']['subtype'] for row in sent if row['type'] == 'control_request'],
                         ['initialize', 'mcp_status', 'mcp_status'])
        self.assertEqual(sent[3]['response']['response']['mcp_response']['result'], {'tools': []})
        self.assertTrue(set(launcher.CLAUDE_FLAGS).issubset(spawn.call_args.args[3]))
        self.assertIs(spawn.call_args.kwargs['profile'], launcher.claude_stream_profile)
        self.assertTrue(spawn.call_args.kwargs['own_session'])
        trace.absent.assert_called_once_with(42)

    def test_claude_rejects_malformed_or_duplicate_notices_and_unexpected_requests(self):
        notice = {'type': 'system', 'subtype': 'ui_invalidate', 'event': 'ui.render',
                  'uuid': 'aaaaaaaa-0000-0000-0000-000000000000', 'session_id': 'bbbbbbbb-0000-0000-0000-000000000000'}
        for frames in ([dict(notice, event='ui.press')], [dict(notice, instances=[])], [notice, notice],
                       [claude_reply('dosai-startup-only', pid=43)],
                       [claude_mcp_frame('tools/call', 'server-1', id=1)],
                       [claude_mcp_frame('initialize', 'server-1', id=1),
                        claude_mcp_frame('notifications/initialized', 'server-1')]):
            with self.subTest(frames=frames), self.claude_mcp_fixture(frames) as (run, trace, _):
                with self.assertRaises(launcher.Hold):
                    run()
                self.assertFalse(any(call.args[1].get('request', {}).get('subtype') == 'mcp_status'
                                     for call in trace.send.call_args_list))
                trace.terminate.assert_not_called()

    def test_claude_status_cannot_supply_authority_or_mask_late_output(self):
        ready = [claude_reply('dosai-startup-only', pid=42), claude_mcp_frame('initialize', 'server-1', id=1),
                 claude_mcp_frame('notifications/initialized', 'server-2'),
                 claude_mcp_frame('tools/list', 'server-3', id=2)]
        connected = {'name': launcher.CLAUDE_FIXTURE_SERVER, 'status': 'connected', 'tools': []}
        for tail in ([claude_reply('dosai-probe-mcp-status-1', mcpServers=[dict(connected, name='other')])],
                     [claude_reply('dosai-probe-mcp-status-1', mcpServers=[dict(connected, tools=[{}])])],
                     [claude_reply(f'dosai-probe-mcp-status-{n}', mcpServers=[]) for n in range(1, 5)],
                     [claude_reply('dosai-probe-mcp-status-1', mcpServers=[connected]),
                      claude_mcp_frame('tools/call', 'late', id=3)]):
            with self.subTest(tail=tail), self.claude_mcp_fixture(ready + tail) as (run, trace, _):
                with self.assertRaises(launcher.Hold):
                    run()
                trace.absent.assert_not_called()

    def test_signed_out_cannot_pass_the_signed_in_gate(self):
        receipt = io.StringIO()
        with patch.object(launcher, 'validate_profile'), patch.object(launcher, 'validate_credential_metadata'), \
                patch.object(launcher, 'verify_fence'), \
                patch.object(launcher, 'codex_startup', return_value='CHATGPT'), \
                patch.object(launcher, 'claude_startup', return_value='SIGNED_OUT'), \
                contextlib.redirect_stdout(receipt):
            self.assertEqual(launcher.verify(Path('/isolated'), (None, None, None), rehearsal=False), 2)
        self.assertIn('"live_launch_permitted": false', receipt.getvalue())
        self.assertIn('"scope": "CACHED_AUTH_STARTUP_ONLY"', receipt.getvalue())
        self.assertIn('"status": "HOLD"', receipt.getvalue())

    def test_signed_in_check_requires_both_isolated_files_before_running_canaries_or_clients(self):
        for missing in launcher.CLIENTS:
            with self.subTest(missing=missing), \
                    tempfile.TemporaryDirectory(prefix='dosai-startup-', dir=launcher.PILOT) as name:
                root = Path(name)
                launcher.prepare(root)
                for client, filename in launcher.CREDENTIAL_FILES.items():
                    if client != missing:
                        (root / client / 'config' / filename).touch(mode=0o600)
                with patch.object(launcher, 'verify_fence') as fence, \
                        patch.object(launcher, 'codex_startup') as codex, \
                        patch.object(launcher, 'claude_startup') as claude:
                    with self.assertRaisesRegex(launcher.Hold, f'{missing} is missing'):
                        launcher.verify(root, (None, None, None), rehearsal=False)
                fence.assert_not_called()
                codex.assert_not_called()
                claude.assert_not_called()

    def test_signed_in_check_holds_on_file_drift_before_or_after_worker_startup(self):
        for stage, codex_calls, claude_calls in [
            ('verify_fence', 0, 0), ('codex_startup', 1, 0), ('claude_startup', 1, 1),
        ]:
            with self.subTest(stage=stage), \
                    tempfile.TemporaryDirectory(prefix='dosai-startup-', dir=launcher.PILOT) as name:
                root = Path(name)
                launcher.prepare(root)
                for client, filename in launcher.CREDENTIAL_FILES.items():
                    (root / client / 'config' / filename).touch(mode=0o600)
                target = root / 'claude/config/.credentials.json'

                def drift(*_args, **_kwargs):
                    if stage == 'claude_startup':
                        target.write_text('synthetic in-place modification')
                    else:
                        replacement = target.with_name('synthetic-replacement')
                        replacement.touch(mode=0o600)
                        replacement.replace(target)
                    return {'codex_startup': 'CHATGPT', 'claude_startup': 'CLAUDE_SUBSCRIPTION'}.get(stage)

                with patch.object(launcher, 'verify_fence') as fence, \
                        patch.object(launcher, 'codex_startup', return_value='CHATGPT') as codex, \
                        patch.object(launcher, 'claude_startup', return_value='CLAUDE_SUBSCRIPTION') as claude, \
                        contextlib.redirect_stdout(io.StringIO()) as receipt:
                    {'verify_fence': fence, 'codex_startup': codex, 'claude_startup': claude}[stage].side_effect = drift
                    with self.assertRaisesRegex(launcher.Hold, 'credential file metadata changed'):
                        launcher.verify(root, (None, None, None), rehearsal=False)
                self.assertEqual(codex.call_count, codex_calls)
                self.assertEqual(claude.call_count, claude_calls)
                self.assertEqual(receipt.getvalue(), '')

    def test_signed_out_rehearsal_holds_before_startup_when_a_cached_account_is_present(self):
        for auth, start, mode in [('codex_auth', launcher.codex_startup, 'CHATGPT'),
                                  ('claude_auth', launcher.claude_startup, 'CLAUDE_SUBSCRIPTION')]:
            with self.subTest(auth=auth), patch.object(launcher, auth, return_value=mode), \
                    patch.object(launcher, 'scoped_process') as spawn:
                with self.assertRaisesRegex(launcher.Hold, 'requires a signed-out profile'):
                    start(Path('/fixture/bin'), Path('/fixture/home'), signed_out_only=True)
                spawn.assert_not_called()

    def test_rehearsal_profile_denies_network_and_system_keychain_paths(self):
        profile = launcher.sandbox_profile(Path('/fixture/bin'), Path('/fixture/home'))
        self.assertIn('(deny network*)', profile)
        self.assertIn('(deny mach-lookup)', profile)
        self.assertIn('(subpath "/System/Library/Keychains")', profile)
        self.assertIn('(subpath "/private/var/db")', profile)

    def test_claude_stream_profile_adds_one_literal_read_to_the_existing_fence(self):
        data = Path('/private/var/db/timezone/tz/2026f.1.0/icutz/icutz44l.dat')
        binary, home = Path('/fixture/bin'), Path('/fixture/home')
        with patch.object(launcher, 'claude_timezone_data', return_value=data):
            self.assertEqual(launcher.claude_stream_profile(binary, home).splitlines(),
                             [*launcher.sandbox_profile(binary, home).splitlines(),
                              f'(allow file-read-data (literal "{data}"))'])

    def test_claude_icu_readback_requires_a_trusted_file_and_directory_chain(self):
        canonical = Path('/private/var/db/timezone/tz/2026f.1.0/icutz/icutz44l.dat')

        def apple_metadata(path):
            return Mock(st_mode=(stat.S_IFREG | 0o644 if path == canonical else stat.S_IFDIR | 0o755), st_uid=0)

        with patch.object(Path, 'resolve', return_value=canonical) as resolve, \
                patch.object(Path, 'lstat', autospec=True, side_effect=apple_metadata), \
                patch.object(launcher.os, 'access', return_value=False):
            self.assertEqual(launcher.claude_timezone_data(), canonical)
        resolve.assert_called_once_with(strict=True)

        for unsafe, metadata in [
            (canonical, Mock(st_mode=stat.S_IFLNK | 0o777, st_uid=0)),
            (canonical, Mock(st_mode=stat.S_IFREG | 0o644, st_uid=501)),
            (canonical.parent, Mock(st_mode=stat.S_IFDIR | 0o775, st_uid=0)),
        ]:
            with self.subTest(unsafe=unsafe, metadata=metadata), \
                    patch.object(Path, 'resolve', return_value=canonical), \
                    patch.object(Path, 'lstat', autospec=True,
                                 side_effect=lambda path: metadata if path == unsafe else apple_metadata(path)), \
                    patch.object(launcher.os, 'access', return_value=False):
                with self.assertRaisesRegex(launcher.Hold, 'system-owned and read-only'):
                    launcher.claude_timezone_data()

        with patch.object(Path, 'resolve', return_value=canonical), \
                patch.object(Path, 'lstat', autospec=True, side_effect=apple_metadata), \
                patch.object(launcher.os, 'access', side_effect=lambda path, _mode: path == canonical.parent):
            with self.assertRaisesRegex(launcher.Hold, 'system-owned and read-only'):
                launcher.claude_timezone_data()

    def test_claude_icu_scope_or_availability_drift_holds_before_spawn(self):
        for resolved, error in [
            (Path('/private/var/db/not-timezone/icutz44l.dat'), None),
            (Path('/System/Library/Keychains/SystemRootCertificates.keychain'), None),
            (None, FileNotFoundError),
            (None, RuntimeError),
        ]:
            with self.subTest(resolved=resolved, error=error), \
                    patch.object(Path, 'resolve', return_value=resolved, side_effect=error), \
                    patch.object(Path, 'lstat') as metadata, patch.object(launcher.subprocess, 'Popen') as spawn:
                with self.assertRaisesRegex(launcher.Hold, 'ICU time-zone data'):
                    with launcher.scoped_process(Path('/fixture/bin'), 'claude', Path('/fixture/home'), [],
                                                 profile=launcher.claude_stream_profile):
                        self.fail('Unverified ICU data reached startup')
                metadata.assert_not_called()
                spawn.assert_not_called()

    def test_profile_admission_rejects_symlinked_credentials_and_workspace_content(self):
        with tempfile.TemporaryDirectory(prefix='dosai-startup-', dir=launcher.PILOT) as name:
            root = Path(name)
            launcher.prepare(root)
            launcher.validate_profile(root)
            credential = root / 'codex/config/auth.json'
            credential.symlink_to('/dev/null')
            with self.assertRaises(launcher.Hold):
                launcher.validate_credential_metadata(root)
            (root / 'claude/work/not-empty').touch()
            with self.assertRaises(launcher.Hold):
                launcher.validate_profile(root)

    def test_duplicate_early_metadata_fields_fail_closed(self):
        with self.assertRaises(launcher.Hold):
            launcher.unique_json([('account', None), ('account', {})])

    def test_app_server_bootstrap_allows_only_the_root_entry_and_page_size_query(self):
        profile = launcher.app_server_profile(Path('/fixture/app-server'), Path('/fixture/home'))
        rules = profile.splitlines()
        self.assertIn('(deny default)', rules)
        self.assertIn('(allow file-read-data (literal "/"))', rules)
        self.assertNotIn('(subpath "/")', profile)
        self.assertEqual(
            [rule for rule in rules if rule.startswith('(allow sysctl')],
            ['(allow sysctl-read (sysctl-name "hw.pagesize_compat"))'],
        )

    def test_app_server_startup_only_uses_two_methods_and_checks_reaped_group(self):
        with tempfile.TemporaryDirectory(dir=launcher.PILOT) as name:
            home = Path(name)
            (home / 'config').mkdir()
            child = Mock(pid=42)
            reply = {'id': 1, 'result': {'userAgent': 'codex-app-server/0.172.0'}}
            with patch.object(launcher, 'scoped_process', return_value=contextlib.nullcontext(child)) as spawn, \
                    patch.object(launcher, 'read_messages', return_value=(row for row in [reply])), \
                    patch.object(launcher.os, 'getpgid', return_value=42), \
                    patch.object(launcher, 'send') as send, patch.object(launcher, 'cancel_ready') as cancel, \
                    patch.object(launcher, 'require_group_absent') as absent:
                launcher.app_server_startup(Path('/fixture/app-server'), home)
        self.assertEqual([call.args[1]['method'] for call in send.call_args_list], ['initialize', 'initialized'])
        self.assertEqual(spawn.call_args.args[3], launcher.APP_SERVER_ARGS)
        self.assertIs(spawn.call_args.kwargs['profile'], launcher.app_server_profile)
        self.assertIs(spawn.call_args.kwargs['own_session'], True)
        cancel.assert_called_once_with(child, Path('/fixture/app-server'), (0, -launcher.signal.SIGTERM))
        absent.assert_called_once_with(child.pid)

    def test_strict_startup_reads_requirements_and_rejects_drift_or_trailing_output(self):
        valid = {'id': 2, 'result': {'requirements': None, 'supportsIndependentSpeedModes': True}}
        for requirement, late in [(valid, []), (valid, [{'method': 'configWarning'}]),
                                  ({'id': 2, 'result': {'requirements': {'allowedApprovalPolicies': ['never']}}}, [])]:
            with self.subTest(requirement=requirement, late=late), tempfile.TemporaryDirectory(dir=launcher.PILOT) as name:
                home = Path(name)
                (home / 'config').mkdir()
                child = Mock(pid=42)
                frames = [{'id': 1, 'result': {'userAgent': 'fixture'}}, requirement, *late]
                with patch.object(launcher, 'scoped_process', return_value=contextlib.nullcontext(child)) as spawn, \
                        patch.object(launcher, 'read_messages', return_value=(row for row in frames)), \
                        patch.object(launcher.os, 'getpgid', return_value=42), \
                        patch.object(launcher, 'send') as send, patch.object(launcher, 'terminate_ready'), \
                        patch.object(launcher, 'wait_for_cancellation'), patch.object(launcher, 'require_group_absent') as absent:
                    if requirement == valid and not late:
                        launcher.app_server_startup(Path('/fixture/app-server'), home, strict_config=True,
                                                    profile=launcher.app_server_policy_probe_profile)
                        absent.assert_called_once_with(42)
                    else:
                        with self.assertRaises(launcher.Hold):
                            launcher.app_server_startup(Path('/fixture/app-server'), home, strict_config=True,
                                                        profile=launcher.app_server_policy_probe_profile)
                        absent.assert_not_called()
                self.assertEqual([call.args[1]['method'] for call in send.call_args_list],
                                 ['initialize', 'initialized', 'configRequirements/read'])
                self.assertEqual(spawn.call_args.args[3], ['--strict-config', *launcher.APP_SERVER_ARGS])

    def test_app_server_missing_scope_or_malformed_handshake_cannot_pass(self):
        for group, reply in [
            (18, {'id': 1, 'result': {'userAgent': 'fixture'}}),
            (42, {'id': True, 'result': {'userAgent': 'fixture'}}),
            (42, {'id': 1, 'method': 'item/tool/requestUserInput', 'result': {'userAgent': 'fixture'}}),
            (42, {'method': 'configWarning', 'params': {'summary': 'Invalid configuration'}}),
            (42, {'id': 1, 'result': {}}),
            (42, None),
        ]:
            with self.subTest(group=group, reply=reply), tempfile.TemporaryDirectory(dir=launcher.PILOT) as name:
                home = Path(name)
                (home / 'config').mkdir()
                child = Mock(pid=42)
                with patch.object(launcher, 'scoped_process', return_value=contextlib.nullcontext(child)) as spawn, \
                        patch.object(launcher, 'read_messages', return_value=(row for row in [reply])), \
                        patch.object(launcher.os, 'getpgid', return_value=group), \
                        patch.object(launcher, 'send') as send, patch.object(launcher, 'cancel_ready') as cancel:
                    with self.assertRaises(launcher.Hold):
                        launcher.app_server_startup(Path('/fixture/app-server'), home, strict_config=True)
                    spawn.assert_called_once()
                    self.assertLessEqual(send.call_count, 1)
                    cancel.assert_not_called()

    def test_app_server_fails_closed_on_signature_and_canary_failure(self):
        for blocked in ('verify_app_server_signer', 'verify_app_server_fence'):
            with self.subTest(blocked=blocked), \
                    patch.object(launcher, 'stage_pinned_executable', return_value=Path('/fixture/executable')), \
                    patch.object(launcher, 'verify_app_server_signer'), \
                    patch.object(launcher, 'verify_app_server_fence'), \
                    patch.object(launcher, blocked, side_effect=launcher.Hold('Denied')), \
                    patch.object(launcher, 'app_server_startup') as launch, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                with self.assertRaises(launcher.Hold):
                    launcher.verify_app_server_startup('/fixture/app-server', '/fixture/node')
                launch.assert_not_called()
                self.assertEqual(output.getvalue(), '')

    def test_staging_rechecks_the_bytes_after_copy(self):
        with tempfile.TemporaryDirectory(dir=launcher.PILOT) as name:
            root = Path(name)
            source = root / 'binary'
            source.write_bytes(b'pinned')
            stage = root / 'stage'
            stage.mkdir()
            pin = ('binary', 6, hashlib.sha256(b'pinned').hexdigest())
            staged = launcher.stage_pinned_executable(str(source), stage, pin)
            self.assertEqual(staged.read_bytes(), b'pinned')
            self.assertEqual(staged.stat().st_mode & 0o777, 0o500)

            def corrupt(_source, destination):
                destination.chmod(0o600)
                destination.write_bytes(b'forged')

            with patch.object(launcher.shutil, 'copyfile', side_effect=corrupt):
                with self.assertRaises(launcher.Hold):
                    launcher.stage_pinned_executable(str(source), stage, pin)

    def test_app_server_reports_no_model_startup_scopes_after_cleanup(self):
        def stage(_source, root, pin):
            roots.add(root)
            self.assertEqual(root.stat().st_mode & 0o777, 0o700)
            return root / pin[0]

        for flag, strict_config, scope in [
            ('--app-server-startup', False, 'STARTUP_ONLY'),
            ('--app-server-strict-startup', True, 'STRICT_STARTUP_ONLY'),
        ]:
            roots = set()
            with self.subTest(flag=flag), \
                    patch.object(launcher.sys, 'platform', 'darwin'), \
                    patch.object(launcher.platform, 'machine', return_value='arm64'), \
                    patch.object(launcher, 'stage_pinned_executable', side_effect=stage), \
                    patch.object(launcher, 'verify_app_server_signer'), \
                    patch.object(launcher, 'verify_app_server_fence') as fence, \
                    patch.object(launcher, 'require_no_managed_codex_policy') as managed_policy, \
                    patch.object(launcher, 'app_server_startup') as launch, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(launcher.main([flag, '/fixture/app-server', '/fixture/node']), 0)
            profile = launcher.app_server_policy_probe_profile if strict_config else launcher.app_server_profile
            self.assertEqual(launch.call_args.kwargs, {'strict_config': strict_config, 'profile': profile,
                                                      'on_ready': None})
            self.assertIs(fence.call_args.kwargs['profile'], profile)
            self.assertEqual(managed_policy.call_count, 2 if strict_config else 0)
            receipt = json.loads(output.getvalue())
            self.assertEqual(receipt['scope'], scope)
            self.assertEqual(receipt['inference_requests'], 0)
            self.assertIs(receipt['live_launch_permitted'], False)
            self.assertIs(receipt['credential_file_absent'], True)
            self.assertEqual(len(roots), 1)
            self.assertFalse(next(iter(roots)).exists())

    def test_policy_baseline_uses_only_the_fixed_no_inference_exchange(self):
        child = Mock(pid=42)
        child.wait.return_value = 0
        with patch.object(launcher, 'scoped_process', return_value=contextlib.nullcontext(child)) as spawn, \
                patch.object(launcher.os, 'getpgid', return_value=42), \
                patch.object(launcher, 'read_messages', return_value=(frame for frame in self.policy_frames())), \
                patch.object(launcher, 'send') as send, patch.object(launcher, 'terminate_ready') as terminate, \
                patch.object(launcher, 'require_group_absent') as absent:
            launcher.app_server_policy_baseline(Path('/fixture/app-server'), Path('/fixture/home'))
        messages = [call.args[1] for call in send.call_args_list]
        self.assertEqual([message['method'] for message in messages],
                         ['initialize', 'initialized', 'configRequirements/read', 'thread/start'])
        self.assertEqual(messages[-1]['params'], {
            'model': 'gpt-6.2-sol', 'modelProvider': 'openai_chatgpt_plan',
            'ephemeral': True, 'approvalPolicy': 'on-request', 'sandbox': 'read-only', 'environments': [],
        })
        self.assertEqual(spawn.call_args.args[3], ['--strict-config', *launcher.APP_SERVER_ARGS])
        self.assertIs(spawn.call_args.kwargs['profile'], launcher.app_server_policy_probe_profile)
        self.assertIs(spawn.call_args.kwargs['own_session'], True)
        terminate.assert_called_once_with(child, Path('/fixture/app-server'))
        child.wait.assert_called_once_with(timeout=3)
        absent.assert_called_once_with(42)

    def policy_frames(self):
        return [
            {'id': 1, 'result': {'userAgent': 'fixture'}},
            {'method': 'remoteControl/status/changed', 'params': {'status': 'disabled'}},
            {'id': 2, 'result': {'requirements': None}},
            {'id': 3, 'result': {
                'thread': {'id': 'fixture-thread', 'ephemeral': True, 'path': None,
                           'modelProvider': 'openai_chatgpt_plan'},
                'modelProvider': 'openai_chatgpt_plan', 'model': 'gpt-6.2-sol',
                'approvalPolicy': 'on-request', 'sandbox': {'type': 'readOnly', 'networkAccess': False},
                'instructionSources': [],
            }},
        ]

    def test_policy_baseline_holds_on_constraints_unsafe_events_or_changed_thread(self):
        for index, frame, sent in [
            (1, {'method': 'configWarning', 'params': {}}, 3),
            (1, {'method': 'remoteControl/status/changed', 'params': {'status': 'connected'}}, 3),
            (2, {'id': 2, 'result': {}}, 3),
            (2, {'id': 2, 'result': {'requirements': {'allowedApprovalPolicies': ['never']}}}, 3),
            (3, {'id': 3, 'result': {}, 'error': {'code': -32600}}, 4),
            (3, {'id': 3, 'method': 'item/tool/requestUserInput', 'params': {}}, 4),
            (3, {'id': 3, 'result': {**self.policy_frames()[3]['result'], 'approvalPolicy': 'never'}}, 4),
            (3, {'id': 3, 'result': {**self.policy_frames()[3]['result'],
                                    'sandbox': {'type': 'readOnly', 'networkAccess': True}}}, 4),
        ]:
            with self.subTest(frame=frame):
                frames = self.policy_frames()
                frames[index] = frame
                with patch.object(launcher, 'scoped_process', return_value=contextlib.nullcontext(Mock(pid=42))), \
                        patch.object(launcher.os, 'getpgid', return_value=42), \
                        patch.object(launcher, 'read_messages', return_value=(row for row in frames)), \
                        patch.object(launcher, 'send') as send, patch.object(launcher, 'terminate_ready') as terminate:
                    with self.assertRaises(launcher.Hold):
                        launcher.app_server_policy_baseline(Path('/fixture/app-server'), Path('/fixture/home'))
                    self.assertEqual(send.call_count, sent)
                    terminate.assert_not_called()

    def test_policy_presence_or_drift_suppresses_the_baseline_receipt(self):
        binary, home = Path('/fixture/bin'), Path('/fixture/home')
        for observations, launches in [([launcher.Hold('Managed policy present')], 0),
                                       ([None, launcher.Hold('Managed policy changed')], 1)]:
            with self.subTest(launches=launches), \
                    patch.object(launcher, 'require_no_managed_codex_policy', side_effect=observations), \
                    patch.object(launcher, 'staged_app_server', return_value=contextlib.nullcontext((binary, home))) as stage, \
                    patch.object(launcher, 'app_server_policy_baseline') as probe, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                with self.assertRaises(launcher.Hold):
                    launcher.verify_app_server_policy_baseline('/fixture/bin', '/fixture/node')
                self.assertEqual(stage.call_count, launches)
                self.assertEqual(probe.call_count, launches)
                self.assertEqual(output.getvalue(), '')

    def test_policy_baseline_holds_on_buffered_or_late_output(self):
        warning = b'{"method":"configWarning","params":{}}\n'
        request = b'{"id":9,"method":"item/tool/requestUserInput","params":{}}\n'
        for buffered, late in [(warning, b''), (b'', warning), (b'', request), (b'', b'{"id":9'), (b'', None)]:
            with self.subTest(buffered=buffered, late=late):
                read_fd, write_fd = os.pipe()
                with os.fdopen(read_fd, 'rb') as stdout, os.fdopen(write_fd, 'wb') as writer:
                    writer.write(b''.join(json.dumps(frame).encode() + b'\n' for frame in self.policy_frames()))
                    writer.write(buffered)
                    writer.flush()
                    child = Mock(pid=42, stdout=stdout)
                    child.wait.return_value = 0

                    def shutdown(*_args):
                        if late is not None:
                            writer.write(late)
                            writer.close()

                    with patch.object(launcher, 'scoped_process', return_value=contextlib.nullcontext(child)), \
                            patch.object(launcher.os, 'getpgid', return_value=42), \
                            patch.object(launcher, 'send'), patch.object(launcher, 'terminate_ready', side_effect=shutdown), \
                            patch.object(launcher, 'STARTUP_SECONDS', 0.25), \
                            patch.object(launcher, 'require_group_absent') as absent:
                        expected = 'timed out' if late is None else 'Unexpected App Server output|Incomplete startup reply'
                        with self.assertRaisesRegex(launcher.Hold, expected):
                            launcher.app_server_policy_baseline(Path('/fixture/app-server'), Path('/fixture/home'))
                        child.wait.assert_not_called()
                        absent.assert_not_called()

    def test_policy_probe_ipc_is_scoped_to_the_disposable_baseline(self):
        binary, home = Path('/fixture/bin'), Path('/fixture/home')
        baseline = launcher.app_server_profile(binary, home)
        self.assertNotIn('cfprefsd', baseline)
        self.assertEqual(launcher.app_server_policy_probe_profile(binary, home).splitlines()[len(baseline.splitlines()):], [
            '(allow mach-lookup',
            '  (global-name "com.apple.cfprefsd.agent")',
            '  (global-name "com.apple.cfprefsd.daemon"))',
            '(allow ipc-posix-shm-read-data (ipc-posix-name-prefix "apple.cfprefs."))',
            '(deny user-preference-read)',
            '(deny user-preference-write)',
        ])

    def test_existence_probe_never_signals_an_owned_group(self):
        with patch.object(launcher.os, 'killpg', side_effect=ProcessLookupError) as probe:
            launcher.require_group_absent(42)
            probe.assert_called_once_with(42, 0)
        with patch.object(launcher.os, 'killpg') as probe:
            with self.assertRaises(launcher.Hold):
                launcher.require_group_absent(42)
            probe.assert_called_once_with(42, 0)

    def test_cleanup_kills_only_the_owned_child_and_closes_pipes_on_timeout(self):
        child = Mock()
        child.poll.return_value = None
        child.wait.side_effect = subprocess.TimeoutExpired('fixture', 3)
        with patch.object(launcher.subprocess, 'Popen', return_value=child) as spawn:
            with self.assertRaises(subprocess.TimeoutExpired):
                with launcher.scoped_process(Path('/fixture/bin'), 'codex', Path('/fixture/home'), [],
                                             profile=launcher.app_server_profile, own_session=True):
                    pass
        spawn.assert_called_once()
        self.assertEqual(set(spawn.call_args.kwargs['env']), {'HOME', 'TMPDIR', 'PATH', 'CODEX_HOME'})
        self.assertIs(spawn.call_args.kwargs['close_fds'], True)
        self.assertNotIn('pass_fds', spawn.call_args.kwargs)
        child.kill.assert_called_once_with()
        child.wait.assert_called_once_with(timeout=3)
        child.stdin.close.assert_called_once_with()
        child.stdout.close.assert_called_once_with()


if __name__ == '__main__':
    unittest.main()
