"""Inert tests of signed-out delivery. No real child, SSH, or model."""

from contextlib import ExitStack, nullcontext
from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

PILOT = Path(__file__).resolve().parents[3] / 'tools/local-coordination-pilot'


def load(name):
    spec = importlib.util.spec_from_file_location(name, PILOT / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


inbox = load('codex-gemma-inbox-probe')
peer = load('gemma-artifact-probe')
startup = inbox.startup


def replies():
    thread = {'id': 'isolated_fixture', 'ephemeral': True, 'path': None, 'turns': [],
              'modelProvider': startup.APP_SERVER_PROVIDER}
    return [
        {'id': 1, 'result': {'userAgent': 'fixture'}},
        {'id': 2, 'result': {'requirements': None}},
        {'id': 3, 'result': {
            'model': startup.APP_SERVER_MODEL, 'modelProvider': startup.APP_SERVER_PROVIDER,
            'thread': dict(thread), 'sandbox': {'type': 'readOnly', 'networkAccess': False},
            'approvalPolicy': 'never', 'instructionSources': [],
        }},
        {'id': 4, 'result': {'thread': dict(thread)}},
        {'id': 5, 'result': {}},
        {'id': 6, 'result': {'thread': dict(thread)}},
    ]


class TransportTest(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.sent = []
        self.policy = stack.enter_context(patch.object(startup, 'require_no_managed_codex_policy'))
        stack.enter_context(patch.object(startup, 'send', side_effect=lambda _, m: self.sent.append(m)))
        self.request = inbox.challenge()

    def deliver(self, frames, accept=True):
        self.sent.clear()
        return inbox.deliver(None, iter(frames), self.request, lambda _: accept)

    def methods(self):
        return [message['method'] for message in self.sent]

    def test_no_turn_or_peer_payload_in_single_scoped_write(self):
        self.assertTrue(self.deliver(replies()))
        self.assertEqual(self.methods(), ['initialize', 'initialized', 'configRequirements/read',
                                         'thread/start', 'thread/read', 'thread/inject_items', 'thread/read'])
        self.assertEqual(self.sent[3]['params']['environments'], [])
        for msg in self.sent[4:]:
            self.assertEqual(msg['params']['threadId'], 'isolated_fixture')
        self.assertFalse(self.sent[4]['params']['includeTurns'])
        self.assertFalse(self.sent[6]['params']['includeTurns'])
        self.assertEqual(self.sent[5]['params']['items'], [{
            'role': 'user', 'type': 'message', 'content': [{'type': 'input_text', 'text':
                'DOSAI synthetic transport check only. No task or authority. ' + sha256(self.request).hexdigest()}],
        }])

    def test_thread_or_policy_drift_prevents_delivery(self):
        for index, field, value in [
            (1, 'requirements', {}), (2, 'model', 'other'), (2, 'modelProvider', 'other'),
            (2, 'sandbox', {'type': 'readOnly', 'networkAccess': True}),
            (2, 'approvalPolicy', 'on-request'), (2, 'instructionSources', ['other']),
        ]:
            frames = replies()
            frames[index]['result'][field] = value
            with self.assertRaises(startup.Hold):
                self.deliver(frames)
            self.assertNotIn('thread/inject_items', self.methods())
        for field, value in [('id', 'wrong'), ('path', 'disk'), ('ephemeral', False),
                             ('turns', [{}]), ('modelProvider', 'other')]:
            frames = replies()
            frames[3]['result']['thread'][field] = value
            with self.assertRaises(startup.Hold):
                self.deliver(frames)
            self.assertNotIn('thread/inject_items', self.methods())
        self.policy.side_effect = startup.Hold('policy changed')
        with self.assertRaises(startup.Hold):
            self.deliver(replies())
        self.assertNotIn('thread/inject_items', self.methods())

    def test_queued_warning_rpc_or_turn_cannot_be_mistaken_for_a_reply(self):
        for method in ['configWarning', 'turn/started', 'item/tool/requestUserInput']:
            frames = replies()
            frames.insert(3, {'method': method})
            with self.assertRaises(startup.Hold):
                self.deliver(frames)
            self.assertNotIn('thread/inject_items', self.methods())

    def test_no_retry_if_delivery_is_ambiguous(self):
        for change in [{'id': 4, 'result': {}}, {'id': 5, 'result': {'extra': 1}},
                       {'id': 5, 'error': {}}]:
            frames = replies()
            frames[4] = change
            with self.assertRaises(startup.Hold):
                self.deliver(frames)
            self.assertEqual(self.methods().count('thread/inject_items'), 1)
        frames = replies()
        frames[5]['result']['thread']['id'] = 'other'
        with self.assertRaises(startup.Hold):
            self.deliver(frames)
        self.assertEqual(self.methods().count('thread/inject_items'), 1)

    def test_stop_during_wait_does_not_inject(self):
        self.assertFalse(self.deliver(replies(), False))
        self.assertEqual(self.methods()[-1], 'thread/start')

    def test_native_scope_requires_clean_eof_and_reap(self):
        with tempfile.TemporaryDirectory() as folder, ExitStack() as stack:
            home = Path(folder)
            (home / 'config').mkdir()
            child = Mock(pid=5)
            stack.enter_context(patch.object(startup, 'staged_app_server',
                                             return_value=nullcontext(('app', home))))
            stack.enter_context(patch.object(startup, 'scoped_process', return_value=nullcontext(child)))
            stack.enter_context(patch.object(os, 'getpgid', return_value=5))
            reader = stack.enter_context(patch.object(startup, 'read_messages'))
            stop = stack.enter_context(patch.object(startup, 'terminate_ready'))
            reap = stack.enter_context(patch.object(startup, 'wait_for_cancellation'))
            group = stack.enter_context(patch.object(startup, 'require_group_absent'))
            reader.return_value = (frame for frame in replies())
            self.assertTrue(inbox.probe('app', 'node', lambda _: True))
            stop.assert_called_once_with(child, 'app')
            reap.assert_called_once()
            group.assert_called_once_with(5)
            for tail in [{'method': 'configWarning'}, {'id': 7, 'result': {}}]:
                reader.return_value = (frame for frame in [*replies(), tail])
                with self.assertRaisesRegex(startup.Hold, 'TRAILING'):
                    inbox.probe('app', 'node', lambda _: True)
            reader.return_value = (frame for frame in replies())
            group.side_effect = startup.Hold('group remains')
            with self.assertRaisesRegex(startup.Hold, 'group remains'):
                inbox.probe('app', 'node', lambda _: True)

    def test_exact_single_echo_no_second_frame_or_replay(self):
        expected = inbox.expected_echo(self.request)
        for data in [expected, b'', expected[:-1], expected + b'x', expected * 2,
                     inbox.expected_echo(inbox.challenge()), b'APPROVE', b'{"finding":1}']:
            read_fd, write_fd = os.pipe()
            with os.fdopen(read_fd, 'rb') as pipe:
                with os.fdopen(write_fd, 'wb') as writer:
                    writer.write(data)
                if data in (b'', expected):
                    self.assertEqual(inbox.read_echo(pipe.fileno(), expected), bool(data))
                else:
                    with self.assertRaises(startup.Hold):
                        inbox.read_echo(pipe.fileno(), expected)

    def test_timeout_even_when_exact_bytes_arrive_without_eof(self):
        expected = inbox.expected_echo(self.request)
        read_fd, write_fd = os.pipe()
        with os.fdopen(read_fd, 'rb') as pipe, os.fdopen(write_fd, 'wb') as writer:
            writer.write(expected)
            writer.flush()
            with self.assertRaisesRegex(startup.Hold, 'TIMEOUT'):
                inbox.read_echo(pipe.fileno(), expected, timeout=0.02)

    def test_non_assignment_request_and_peer_agreement(self):
        with patch.object(peer, 'inspect_stage') as inspect:
            for value in [self.request + b'x', self.request[:-1], self.request * 2, b'APPROVE',
                          self.request.replace(peer.PLAN.encode(), b'0' * 64), b'{"assignmentId":"fake"}']:
                with self.assertRaises(ValueError):
                    peer.respond(value, 'fixture')
            inspect.assert_not_called()
            self.assertEqual(peer.respond(self.request, 'fixture'), inbox.expected_echo(self.request))
            inspect.assert_called_once_with('fixture')

    def test_file_identity_length_digest_and_links(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'data'
            path.write_bytes(b'abc')
            path.chmod(0o600)
            digest = sha256(b'abc').hexdigest()
            directory = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
            try:
                peer.measure(directory, 'data', 3, digest)
                for size, checksum in [(4, digest), (3, '0' * 64)]:
                    with self.assertRaises(ValueError):
                        peer.measure(directory, 'data', size, checksum)
                path.chmod(0o644)
                with self.assertRaises(ValueError):
                    peer.measure(directory, 'data', 3, digest)
                path.chmod(0o600)
                (path.parent / 'alias').symlink_to(path)
                with self.assertRaises(OSError):
                    peer.measure(directory, 'alias', 3, digest)
                os.link(path, path.parent / 'copy')
                with self.assertRaises(ValueError):
                    peer.measure(directory, 'data', 3, digest)
            finally:
                os.close(directory)


if __name__ == '__main__':
    if sys.argv[1:] == ['--check-pins']:
        print(json.dumps({'leadPlan': inbox.PLAN, 'workerPlan': peer.PLAN, 'pins': peer.PINS}))
    else:
        unittest.main()
