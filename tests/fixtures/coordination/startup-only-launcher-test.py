"""Regression checks for the fixed startup protocol and profile admission."""

import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch


SOURCE = Path(__file__).resolve().parents[3] / 'tools/local-coordination-pilot/startup-only-launcher.py'
spec = importlib.util.spec_from_file_location('startup_launcher', SOURCE)
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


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
                patch.object(launcher, 'scoped_process', return_value=contextlib.nullcontext(child)), \
                patch.object(launcher, 'read_messages', return_value=(row for row in [event])), \
                patch.object(launcher, 'send') as send, patch.object(launcher, 'cancel_ready') as cancel:
            self.assertEqual(launcher.claude_startup('/pinned/claude', Path('/isolated')), 'CLAUDE_SUBSCRIPTION')
        send.assert_called_once_with(child, {'type': 'control_request', 'request_id': 'dosai-startup-only',
                                             'request': {'subtype': 'initialize'}})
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

    def test_signed_out_cannot_pass_the_signed_in_gate(self):
        receipt = io.StringIO()
        with patch.object(launcher, 'validate_profile'), patch.object(launcher, 'validate_credential_metadata'), \
                patch.object(launcher, 'verify_fence'), \
                patch.object(launcher, 'codex_startup', return_value='CHATGPT'), \
                patch.object(launcher, 'claude_startup', return_value='SIGNED_OUT'), \
                contextlib.redirect_stdout(receipt):
            self.assertEqual(launcher.verify(Path('/isolated'), (None, None, None), rehearsal=False), 2)
        self.assertIn('"live_launch_permitted": false', receipt.getvalue())
        self.assertIn('"status": "HOLD"', receipt.getvalue())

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
                launcher.app_server_startup(Path('/fixture/app-server'), home, strict_config=True)
        self.assertEqual([call.args[1]['method'] for call in send.call_args_list], ['initialize', 'initialized'])
        self.assertEqual(spawn.call_args.args[3], ['--strict-config', *launcher.APP_SERVER_ARGS])
        self.assertIs(spawn.call_args.kwargs['profile'], launcher.app_server_profile)
        self.assertIs(spawn.call_args.kwargs['own_session'], True)
        cancel.assert_called_once_with(child, Path('/fixture/app-server'), (0, -launcher.signal.SIGTERM))
        absent.assert_called_once_with(child.pid)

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
                    patch.object(launcher, 'verify_app_server_fence'), \
                    patch.object(launcher, 'app_server_startup') as launch, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(launcher.main([flag, '/fixture/app-server', '/fixture/node']), 0)
            self.assertEqual(launch.call_args.kwargs, {'strict_config': strict_config})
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
        child.kill.assert_called_once_with()
        child.wait.assert_called_once_with(timeout=3)
        child.stdin.close.assert_called_once_with()
        child.stdout.close.assert_called_once_with()


if __name__ == '__main__':
    unittest.main()
