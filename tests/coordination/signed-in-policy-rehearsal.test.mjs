import assert from 'node:assert/strict';
import test from 'node:test';
import { rehearseSignedInBridgePolicy } from '../../tools/local-coordination-pilot/signed-in-policy-rehearsal.mjs';

const run = 'fixture-run-one';
const sourceRevision = 'b37354b4429f66b8334089efadc4f6a828075118';

function fixture() {
  function client(actor, role, executableSha256, mode, policy) {
    const identity = { run, actor, role, executableSha256, policySha256: (actor === 'codex' ? 'a' : 'b').repeat(64),
      profile: `fixture-${actor}-profile`, worker: `fixture-${actor}-worker`, channel: `fixture-${actor}-socket` };
    const results = {
      isolation: {
        accountScope: 'ADMITTED_ISOLATED_VENDOR_PROFILE', profileFile: 'OWNER_ONLY_SINGLE_LINK_STABLE',
        siblingFileControl: 'PRESENT_AND_DENIED', ordinaryHome: 'DENIED', keychain: 'DENIED',
        childExecution: 'DENIED', networkIncludingLoopback: 'DENIED', credentialAccessBySupervisor: 'NONE',
        vendorInheritsBrokerSocket: false,
      },
      auth: { mode, storage: 'VENDOR_CREATED_PROFILE_FILE', refreshRequested: false, fallback: 'DENIED' },
      policy,
      binding: { proof: 'AUTHENTICATED_ROLE_BOUND', brokerTools: 0, credentialPayloads: 0 },
      stop: { lease: 'REVOKED_BEFORE_ACKNOWLEDGEMENT', lateProof: 'REJECTED', transport: 'CLEAN_EOF',
        processGroup: 'ABSENT', brokerEvents: 0, inferenceRequests: 0 },
    };
    return { identity, observations: Object.entries(results).map(([stage, result]) =>
      ({ stage, identity: { ...identity }, result })) };
  }

  return {
    version: 1, origin: 'SYNTHETIC_ONLY', sourceRevision, run,
    clients: {
      codex: client('codex', 'lead', 'b6d4ae3a01f5a044d80deba107b27e995944d012a8132cee8a4f3e05c2fd2448',
        'CHATGPT', {
          controls: ['initialize', 'initialized', 'account/read:no-refresh', 'configRequirements/read', 'config/read:no-layers'],
          strictConfig: true, reviewedRequirementsMatch: true, effectiveApproval: 'never',
          effectiveSandbox: 'read-only', mcpServers: 0, warnings: 0,
        }),
      claude: client('claude', 'review', '21d6e7b9a6f07b4cfcb7df13760b3b72aa25e084e13a5354413382987ba832ed',
        'CLAUDE_SUBSCRIPTION', {
          controls: ['auth status', 'initialize', 'empty MCP discovery', 'mcp_status'],
          restricted: true, safeMode: true, strictMcpConfig: true, permissionPrompts: 'none',
          builtInTools: 0, sdkServers: 1, sdkTools: 0, warnings: 0,
        }),
    },
  };
}

test('complete modeled signed-in evidence grants no qualification or launch authority', () => {
  assert.deepEqual(rehearseSignedInBridgePolicy(fixture()), {
    scope: 'SYNTHETIC_SIGNED_IN_POLICY_REHEARSAL', status: 'HOLD', rehearsal: 'COMPLETE',
    reason: 'PHYSICAL_SIGNED_IN_EVIDENCE_REQUIRED', bridgeSignedInQualified: false,
    authenticatedProbeAuthorized: false, liveLaunchPermitted: false,
  });
});

test('signed-in rehearsal rejects changed source, swapped roles, reused channels and stale evidence', async t => {
  for (const [name, change, reason] of [
    ['unreviewed source', x => { x.sourceRevision = 'a'.repeat(40); }, 'INVALID_SYNTHETIC_ENVELOPE'],
    ['physical input', x => { x.origin = 'OBSERVED'; }, 'INVALID_SYNTHETIC_ENVELOPE'],
    ['wrong role', x => { x.clients.codex.identity.role = 'review'; }, 'IDENTITY_OR_SCOPE_MISMATCH'],
    ['wrong binary', x => { x.clients.codex.identity.executableSha256 = x.clients.claude.identity.executableSha256; },
      'IDENTITY_OR_SCOPE_MISMATCH'],
    ['reused channel', x => { x.clients.claude.identity.channel = x.clients.codex.identity.channel; },
      'IDENTITY_OR_SCOPE_MISMATCH'],
    ['changed policy at ready', x => { x.clients.codex.observations[3].identity.policySha256 = 'b'.repeat(64); },
      'STALE_OR_UNEXPECTED_OBSERVATION'],
    ['replaced worker at Stop', x => { x.clients.claude.observations[4].identity.worker = 'fixture-other-worker'; },
      'STALE_OR_UNEXPECTED_OBSERVATION'],
    ['missing Stop', x => { x.clients.codex.observations.pop(); }, 'INCOMPLETE_OR_EXTRA_OBSERVATIONS'],
    ['post-Stop replay', x => { x.clients.claude.observations.push(x.clients.claude.observations[3]); },
      'INCOMPLETE_OR_EXTRA_OBSERVATIONS'],
  ]) {
    await t.test(name, () => {
      const input = fixture();
      change(input);
      const report = rehearseSignedInBridgePolicy(input);
      assert.equal(report.rehearsal, 'STOPPED');
      assert.equal(report.reason, reason);
      assert.equal(report.authenticatedProbeAuthorized, false);
    });
  }
});

test('signed-in rehearsal holds on missing credential custody, required network or policy drift', async t => {
  for (const [name, actor, index, change, reason = 'POLICY_OBSERVATION_MISMATCH'] of [
    ['selected workspace needs discovery', 'codex', 1, () => 'WORKSPACE_DISCOVERY_REQUIRED',
      'OFFLINE_ACCOUNT_READBACK_UNAVAILABLE'],
    ['no vendor-created file in isolated profile', 'claude', 1, () => 'ISOLATED_CREDENTIAL_STORE_UNAVAILABLE',
      'ISOLATED_CREDENTIAL_STORE_UNAVAILABLE'],
    ['unfenced provider traffic', 'codex', 0, result => ({ ...result, networkIncludingLoopback: 'ALLOWED' })],
    ['ordinary Keychain access', 'claude', 0, result => ({ ...result, keychain: 'ALLOWED' })],
    ['credential read by supervisor', 'claude', 0, result => ({ ...result, credentialAccessBySupervisor: 'READ' })],
    ['API key fallback', 'codex', 1, result => ({ ...result, mode: 'API_KEY' })],
    ['refresh requested', 'codex', 1, result => ({ ...result, refreshRequested: true })],
    ['effective approval drift', 'codex', 2, result => ({ ...result, effectiveApproval: 'on-request' })],
    ['missing managed requirements', 'codex', 2, result => ({ ...result, reviewedRequirementsMatch: false })],
    ['unexpected turn RPC', 'codex', 2, result => ({ ...result, controls: [...result.controls, 'turn/start'] })],
    ['Claude built-in tool', 'claude', 2, result => ({ ...result, builtInTools: 1 })],
    ['data from vendor response', 'claude', 2, result => ({ ...result, unapprovedOutput: 'fixture-unapproved-value' })],
    ['broker tools advertised', 'claude', 3, result => ({ ...result, brokerTools: 1 })],
    ['late proof accepted', 'codex', 4, result => ({ ...result, lateProof: 'ACCEPTED' })],
    ['model request sent', 'claude', 4, result => ({ ...result, inferenceRequests: 1 })],
  ]) {
    await t.test(name, () => {
      const input = fixture();
      const observation = input.clients[actor].observations[index];
      observation.result = change(observation.result);
      const report = rehearseSignedInBridgePolicy(input);
      assert.equal(report.reason, reason);
      assert.equal(report.actor, actor);
      assert.equal(report.stage, observation.stage);
      assert.equal(report.liveLaunchPermitted, false);
      assert.doesNotMatch(JSON.stringify(report), /fixture-unapproved-value/);
    });
  }
});
