"""Offline cases for the Antigravity ACP session qualification fixture."""

import importlib.util
from pathlib import Path
import unittest
from unittest.mock import Mock, patch


spec = importlib.util.spec_from_file_location(
    'acp_session_probe', Path(__file__).with_name('antigravity-acp-session-probe.py'))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)


def error_reply(code, message):
    return {'jsonrpc': '2.0', 'id': 2, 'error': {'code': code, 'message': message}}


class AcpSessionQualificationTest(unittest.TestCase):
    def test_only_one_session_request_with_no_mcp_servers(self):
        for reply, expected in (
            (error_reply(-32000, 'Authentication required'), 'AUTHENTICATION_REQUIRED'),
            (error_reply(-32603, 'Failed to start Antigravity language server: '
                                 'failed to start: listen tcp: lookup localhost: no such host'),
             'LOCAL_TRANSPORT_BLOCKED'),
        ):
            with self.subTest(expected=expected), patch.object(fixture.startup, 'send') as send:
                child = Mock()
                self.assertEqual(fixture.request_session_hold(child, iter([reply]), Path('/fixture')), expected)
                send.assert_called_once_with(child, {'jsonrpc': '2.0', 'id': 2, 'method': 'session/new', 'params': {
                    'cwd': '/fixture/work', 'mcpServers': [],
                }})

    def test_callbacks_get_no_answer_and_cannot_invoke_owner_approval(self):
        for method in ('session/request_permission', 'terminal/create', 'fs/read_text_file',
                       'fs/write_text_file', 'session/update'):
            with self.subTest(method=method), patch.object(fixture.startup, 'send') as send:
                callback = {'jsonrpc': '2.0', 'id': 2, 'method': method, 'params': {}}
                replies = iter([callback, error_reply(-32000, 'Authentication required')])
                with self.assertRaisesRegex(fixture.startup.Hold, 'Unexpected ACP session reply'):
                    fixture.request_session_hold(Mock(), replies, Path('/fixture'))
                self.assertEqual(send.call_count, 1)
                self.assertEqual(next(replies)['error']['code'], -32000)

    def test_session_creation_and_unknown_errors_never_qualify(self):
        for response in (
            None,
            {'jsonrpc': '2.0', 'id': 2, 'result': {'sessionId': 'synthetic'}},
            {**error_reply(-32000, 'Authentication required'), 'id': 1},
            error_reply(-32603, 'Authentication required'),
            error_reply(-32603, 'Dial tcp: lookup localhost: no such host'),
            error_reply(-32603, 'Unrecognized internal error'),
        ):
            with self.subTest(response=response), patch.object(fixture.startup, 'send') as send:
                with self.assertRaises(fixture.startup.Hold):
                    fixture.request_session_hold(Mock(), iter([response]), Path('/fixture'))
                self.assertEqual(send.call_count, 1)


if __name__ == '__main__':
    unittest.main()
