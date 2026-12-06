// Synthetic qualification evidence only. It has no I/O or launcher entry point.
import { isDeepStrictEqual } from 'node:util';
import { pilotRoles } from './broker.mjs';

const sourceRevision = 'b37354b4429f66b8334089efadc4f6a828075118';
const actorPins = {
  codex: 'b6d4ae3a01f5a044d80deba107b27e995944d012a8132cee8a4f3e05c2fd2448',
  claude: '21d6e7b9a6f07b4cfcb7df13760b3b72aa25e084e13a5354413382987ba832ed',
};
const scopes = ['profile', 'worker', 'channel'];
const stages = ['isolation', 'auth', 'policy', 'binding', 'stop'];
const fixtureId = /^fixture-[a-z0-9-]{1,48}$/;
const digest = /^[a-f0-9]{64}$/;

const isolation = {
  accountScope: 'ADMITTED_ISOLATED_VENDOR_PROFILE',
  profileFile: 'OWNER_ONLY_SINGLE_LINK_STABLE',
  siblingFileControl: 'PRESENT_AND_DENIED',
  ordinaryHome: 'DENIED', keychain: 'DENIED', childExecution: 'DENIED', networkIncludingLoopback: 'DENIED',
  credentialAccessBySupervisor: 'NONE', vendorInheritsBrokerSocket: false,
};
const binding = { proof: 'AUTHENTICATED_ROLE_BOUND', brokerTools: 0, credentialPayloads: 0 };
const stop = {
  lease: 'REVOKED_BEFORE_ACKNOWLEDGEMENT', lateProof: 'REJECTED', transport: 'CLEAN_EOF',
  processGroup: 'ABSENT', brokerEvents: 0, inferenceRequests: 0,
};
const expectations = {
  codex: {
    auth: { mode: 'CHATGPT', storage: 'VENDOR_CREATED_PROFILE_FILE', refreshRequested: false, fallback: 'DENIED' },
    policy: {
      controls: ['initialize', 'initialized', 'account/read:no-refresh', 'configRequirements/read', 'config/read:no-layers'],
      strictConfig: true, reviewedRequirementsMatch: true, effectiveApproval: 'never',
      effectiveSandbox: 'read-only', mcpServers: 0, warnings: 0,
    },
  },
  claude: {
    auth: { mode: 'CLAUDE_SUBSCRIPTION', storage: 'VENDOR_CREATED_PROFILE_FILE', refreshRequested: false, fallback: 'DENIED' },
    policy: {
      controls: ['auth status', 'initialize', 'empty MCP discovery', 'mcp_status'],
      restricted: true, safeMode: true, strictMcpConfig: true, permissionPrompts: 'none',
      builtInTools: 0, sdkServers: 1, sdkTools: 0, warnings: 0,
    },
  },
};

function exactFields(value, fields) {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function report(rehearsal, reason, location = {}) {
  return {
    scope: 'SYNTHETIC_SIGNED_IN_POLICY_REHEARSAL', status: 'HOLD', rehearsal, reason, ...location,
    bridgeSignedInQualified: false, authenticatedProbeAuthorized: false, liveLaunchPermitted: false,
  };
}

export function rehearseSignedInBridgePolicy(input) {
  if (!exactFields(input, ['version', 'origin', 'sourceRevision', 'run', 'clients']) || input.version !== 1 ||
      input.origin !== 'SYNTHETIC_ONLY' || input.sourceRevision !== sourceRevision || !matches(input.run, fixtureId) ||
      !exactFields(input.clients, ['codex', 'claude'])) {
    return report('STOPPED', 'INVALID_SYNTHETIC_ENVELOPE');
  }

  const roles = pilotRoles();
  const clients = [[roles.lead, 'lead'], [roles.review, 'review']];
  const occupied = Object.fromEntries(scopes.map(scope => [scope, new Set()]));
  for (const [actor, role] of clients) {
    const client = input.clients[actor];
    if (!exactFields(client, ['identity', 'observations'])) return report('STOPPED', 'INVALID_CLIENT', { actor });
    const { identity, observations } = client;
    if (!exactFields(identity, ['run', 'actor', 'role', 'executableSha256', 'policySha256', ...scopes]) ||
        identity.run !== input.run || identity.actor !== actor || identity.role !== role ||
        identity.executableSha256 !== actorPins[actor] || !matches(identity.policySha256, digest) ||
        scopes.some(scope => !matches(identity[scope], fixtureId) || occupied[scope].has(identity[scope]))) {
      return report('STOPPED', 'IDENTITY_OR_SCOPE_MISMATCH', { actor });
    }
    for (const scope of scopes) occupied[scope].add(identity[scope]);

    if (!Array.isArray(observations) || observations.length !== stages.length) {
      return report('STOPPED', 'INCOMPLETE_OR_EXTRA_OBSERVATIONS', { actor });
    }
    const expected = { isolation, ...expectations[actor], binding, stop };
    for (const [index, stage] of stages.entries()) {
      const observed = observations[index];
      const location = { actor, stage };
      if (!exactFields(observed, ['stage', 'identity', 'result']) || observed.stage !== stage ||
          !isDeepStrictEqual(observed.identity, identity)) {
        return report('STOPPED', 'STALE_OR_UNEXPECTED_OBSERVATION', location);
      }
      if (stage === 'auth') {
        if (actor === 'codex' && observed.result === 'WORKSPACE_DISCOVERY_REQUIRED') {
          return report('STOPPED', 'OFFLINE_ACCOUNT_READBACK_UNAVAILABLE', location);
        }
        if (observed.result === 'ISOLATED_CREDENTIAL_STORE_UNAVAILABLE') {
          return report('STOPPED', 'ISOLATED_CREDENTIAL_STORE_UNAVAILABLE', location);
        }
      }
      if (!isDeepStrictEqual(observed.result, expected[stage])) {
        return report('STOPPED', 'POLICY_OBSERVATION_MISMATCH', location);
      }
    }
  }

  return report('COMPLETE', 'PHYSICAL_SIGNED_IN_EVIDENCE_REQUIRED');
}
