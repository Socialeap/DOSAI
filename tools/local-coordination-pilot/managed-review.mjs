import {
  createPilotBroker, pilotRoles, pilotScope,
} from './broker.mjs';
import { managedTurn, readManagedOutput } from './managed-turn.mjs';
import { runManagedFixtureTurn } from './managed-fixture-runner.mjs';
import { hydrogenModel, createAntigravitySdkFixtureTurn } from './antigravity-sdk-fixture.mjs';
import { createIncludedCodexFixture } from './included-codex-launcher.mjs';
import {
  runLocalMcpFixtureAcknowledgment, runLocalMcpFixtureResume, runLocalMcpFixtureReview,
} from './local-mcp-fixture-runner.mjs';
import { createReviewController } from './review-controller.mjs';

function createReview(project, publish, options) {
  return createReviewController(project, publish, {
    ...options, scope: pilotScope, makePilotBroker: createPilotBroker,
    turnRequest: managedTurn, readTurnOutput: readManagedOutput,
    resumeFixture: runLocalMcpFixtureResume, acknowledgeFixture: runLocalMcpFixtureAcknowledgment,
  });
}

export function createManagedReview(project, publish, { confirm, execute = runManagedFixtureTurn }) {
  if (project.mode !== 'managed-review') throw new Error('Each review database requires its own fixture.');
  return createReview(project, publish, { confirm, execute, roles: pilotRoles() });
}

export function createLocalMcpFixtureReview(project, publish, { confirm }) {
  if (project.mode !== 'local-mcp-review') throw new Error('A dedicated local MCP review database is required.');
  return createReview(project, publish, { confirm, coordinate: runLocalMcpFixtureReview, roles: pilotRoles() });
}

export function createRoleBasedFixtureReview(project, publish, { confirm }) {
  if (project.mode !== 'role-review' || !project.roleReview) {
    throw new Error('A dedicated role review project is required.');
  }
  return createReview(project, publish, { confirm, coordinate: runLocalMcpFixtureReview, roles: project.roleReview.roles });
}

export function createAntigravityFixtureReview(project, publish, { confirm, sdkFixture, codexFixture }) {
  if (project.mode !== 'antigravity-review') throw new Error('A dedicated Antigravity review database is required.');
  const review = createAntigravitySdkFixtureTurn(sdkFixture);
  const includedLead = codexFixture === undefined ? undefined : createIncludedCodexFixture(codexFixture);
  return createReview(project, publish, {
    confirm, roles: pilotRoles('carbon'), reviewerModel: hydrogenModel, includedLead,
    execute(turn, options) {
      return turn.actor === 'codex' ? runManagedFixtureTurn(turn, options) : review(options);
    },
  });
}
