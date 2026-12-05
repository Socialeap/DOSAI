"""Offline checks for the startup-only RPC and dashboard control channel."""

import importlib.util
from contextlib import closing, nullcontext
import os
from pathlib import Path
import unittest
from unittest.mock import Mock, patch


source = Path(__file__).resolve().parents[3] / 'tools/local-coordination-pilot/dashboard-client-startup.py'
spec = importlib.util.spec_from_file_location('dashboard_startup', source)
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)


class DashboardStartupTest(unittest.TestCase):
    def test_google_connection_sends_only_initialize_without_client_tools(self):
        child = Mock()
        reply = {'jsonrpc': '2.0', 'id': 1, 'result': {
            'protocolVersion': 1, 'agentInfo': {'name': 'Antigravity ACP Server', 'version': '1.5.24'},
        }}
        with patch.object(check.startup, 'send') as send:
            check.read_google_startup(child, iter([reply]))
        send.assert_called_once_with(child, {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {
            'protocolVersion': 1, 'clientCapabilities': {},
            'clientInfo': {'name': 'dosai-startup-only', 'version': '1'},
        }})

    def test_google_rejects_version_drift_and_agent_requests(self):
        identity = {'name': 'Antigravity ACP Server', 'version': '1.5.24'}
        replies = (
            None,
            {'jsonrpc': '2.0', 'id': 1, 'method': 'session/request_permission', 'params': {}},
            {'jsonrpc': '2.0', 'id': True, 'result': {'protocolVersion': 1, 'agentInfo': identity}},
            {'jsonrpc': '2.0', 'id': 1, 'result': {'protocolVersion': 2, 'agentInfo': identity}},
            {'jsonrpc': '2.0', 'id': 1, 'result': {'protocolVersion': 1, 'agentInfo': {**identity, 'version': '1.5.25'}}},
        )
        for reply in replies:
            with self.subTest(reply=reply), patch.object(check.startup, 'send') as send:
                with self.assertRaises(check.startup.Hold):
                    check.read_google_startup(Mock(), iter([reply]))
                self.assertEqual(send.call_count, 1)

    def test_shutdown_gets_a_fresh_deadline_and_checks_buffered_output(self):
        for trailing, rejection in (
            (b'', None),
            (b'{"method":"session/request_permission"}\n', 'Unexpected worker shutdown output'),
            (b'{"method":', 'Incomplete startup reply'),
        ):
            with self.subTest(trailing=trailing):
                reader, writer = os.pipe()
                clock = [0]
                with os.fdopen(reader, 'rb') as stdout, os.fdopen(writer, 'wb') as pipe, \
                        patch.object(check.time, 'monotonic', side_effect=lambda: clock[0]), \
                        patch.object(check.startup, 'terminate_ready', side_effect=lambda *_: pipe.close()), \
                        patch.object(check.startup, 'wait_for_cancellation') as wait, \
                        patch.object(check.startup, 'require_group_absent') as absent:
                    child = Mock(stdout=stdout, pid=123)
                    deadline = check.WorkerReplyDeadline()
                    clock[0] = 9
                    pipe.write(b'{"id":1,"result":{}}\n' + trailing)
                    pipe.flush()
                    with closing(check.startup.read_messages(child, lines=True, deadline=deadline)) as replies:
                        self.assertEqual(next(replies), {'id': 1, 'result': {}})
                        clock[0] = 21
                        if rejection:
                            with self.assertRaisesRegex(check.startup.Hold, rejection):
                                check.finish_worker(child, Path('/fixture/agy'), replies, deadline)
                            wait.assert_not_called()
                            absent.assert_not_called()
                        else:
                            check.finish_worker(child, Path('/fixture/agy'), replies, deadline)
                            wait.assert_called_once()
                            absent.assert_called_once_with(123)
                    self.assertEqual(deadline(), 24)

    def test_codex_connection_sends_only_fixed_no_turn_messages(self):
        child = Mock()
        replies = iter([
            {'id': 1, 'result': {'userAgent': 'fixture'}},
            {'method': 'remoteControl/status/changed', 'params': {'status': 'disabled'}},
            {'id': 2, 'result': {'requirements': None}},
        ])
        with patch.object(check.startup, 'send') as send:
            check.read_codex_startup(child, replies)
        self.assertEqual([call.args[1]['method'] for call in send.call_args_list],
                         ['initialize', 'initialized', 'configRequirements/read'])
        self.assertTrue(all(call.args[0] is child for call in send.call_args_list))

    def test_codex_rejects_managed_requirements_or_unexpected_notification(self):
        for response in [
            {'id': 2, 'result': {'requirements': {}}},
            {'method': 'configWarning', 'params': {}},
            {'id': 2, 'method': 'item/tool/requestUserInput', 'params': {}},
        ]:
            with self.subTest(response=response), patch.object(check.startup, 'send'):
                with self.assertRaises(check.startup.Hold):
                    check.read_codex_startup(Mock(), iter([{'id': 1, 'result': {'userAgent': 'fixture'}}, response]))

    def test_control_channel_only_accepts_eof(self):
        reader, writer = os.pipe()
        with os.fdopen(reader, 'rb') as input_stream, os.fdopen(writer, 'wb') as output_stream:
            with patch.object(check.sys, 'stdin', input_stream):
                self.assertFalse(check.stop_requested())
                output_stream.write(b'x')
                output_stream.flush()
                with self.assertRaisesRegex(check.startup.Hold, 'only EOF'):
                    check.stop_requested()
                output_stream.close()
                self.assertTrue(check.stop_requested())

    def exercise_startup_path(self, *, google_acp):
        codex, google = Mock(), Mock()
        milestones = []
        launcher = check.startup
        with patch.object(launcher, 'private_directory'), \
                patch.object(launcher, 'stage_pinned_executable', side_effect=lambda _p, root, pin: root / pin[0]), \
                patch.object(launcher, 'verify_app_server_signer'), patch.object(check.subprocess, 'run'), \
                patch.object(launcher, 'require_no_managed_codex_policy'), \
                patch.object(launcher, 'verify_app_server_fence'), patch.object(check, 'stop_requested', return_value=False), \
                patch.object(launcher, 'read_messages', side_effect=lambda *_a, **_k: (item for item in [])), \
                patch.object(check, 'read_codex_startup'), patch.object(check, 'wait_for_worker'), \
                patch.object(check, 'read_google_startup', side_effect=lambda *_: milestones.append('ACP initialized')), \
                patch.object(check, 'finish_worker', side_effect=lambda child, *_: milestones.append(child)), \
                patch.object(check, 'report', side_effect=milestones.append), \
                patch.object(launcher, 'scoped_process', side_effect=[nullcontext(codex), nullcontext(google)]) as spawn:
            check.run(Path('/fixture'), google_acp=google_acp)
        return milestones, codex, google, spawn.call_args

    def test_google_is_reaped_before_announcing_codex_readiness(self):
        milestones, codex, google, spawn = self.exercise_startup_path(google_acp=False)
        self.assertEqual(milestones, [google, b'CLIENTS_READY\n', codex])
        self.assertEqual(spawn.args[3], [])

    def test_google_acp_stays_connected_until_stop_and_uses_the_network_denied_profile(self):
        milestones, codex, google, spawn = self.exercise_startup_path(google_acp=True)
        self.assertEqual(milestones, ['ACP initialized', b'CLIENTS_READY\n', google, codex])
        self.assertEqual(spawn.args[0].name, 'agy')
        self.assertEqual(spawn.args[3], ['acp', '--disable-telemetry'])
        self.assertIs(spawn.kwargs['profile'], check.startup.app_server_profile)


if __name__ == '__main__':
    unittest.main()
