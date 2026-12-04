"""Offline checks for the startup-only RPC and dashboard control channel."""

import importlib.util
import os
from pathlib import Path
import unittest
from unittest.mock import Mock, patch


source = Path(__file__).resolve().parents[3] / 'tools/local-coordination-pilot/dashboard-client-startup.py'
spec = importlib.util.spec_from_file_location('dashboard_startup', source)
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)


class DashboardStartupTest(unittest.TestCase):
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


if __name__ == '__main__':
    unittest.main()
