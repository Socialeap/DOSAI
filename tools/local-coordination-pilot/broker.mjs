import { readPinnedContextSection } from '../context/context.mjs';
import { createFixtureBroker, resumableFixtureTask } from './fixture-broker.mjs';

// Only a trusted supervisor may call bind(). It is not part of the agent API.
const assignment = 'Review the synthetic input handling fixture.';
export const reviewStudy = 'synthetic-empty-input-review';
export const reviewFixture = Object.freeze({ suppliedInput: '', expected: 'reject empty input', observed: 'accepted' });
export const reviewContextScope = Object.freeze({
  id: 'live-plan',
  section: 'delivery-rules',
  catalogSha256: '981d546512ede89ed3c966428f5853055616d70c636616e6276b84041db75a59',
});
export const coverageContextScope = Object.freeze({
  id: 'security',
  section: 'phase-zero',
  catalogSha256: reviewContextScope.catalogSha256,
});
export const coverageFixture = Object.freeze({ requiredCase: 'empty input', coveredCases: 'valid input' });

const notes = Object.freeze({
  progress: Object.freeze({
    checking: 'Checking the synthetic empty-input case.',
    compared: 'Compared the observed and expected fixture behavior.',
  }),
  result: Object.freeze({
    missing_validation: 'The fixture needs an empty-input check.',
    no_issue: 'No issue found in the supplied fixture.',
  }),
});
export const reviewFindings = Object.freeze(Object.keys(notes.result));
const fixtures = {
  review: { assignment, notes, fixture: reviewFixture, context: reviewContextScope },
  test: {
    assignment: 'Review coverage for the synthetic input handling fixture.',
    fixture: coverageFixture, context: coverageContextScope,
    notes: {
      progress: { checking: 'Checking coverage for the synthetic empty-input case.' },
      result: { missing_coverage: 'The test suite lacks an empty-input case.' },
    },
  },
};
export const pilotScope = Object.freeze({ study: reviewStudy, fixtures, readContext: readPinnedContextSection });

export function pilotRoles(reviewer = 'claude') {
  if (reviewer !== 'claude' && reviewer !== 'carbon') throw new Error('Pilot reviewer rejected.');
  return Object.freeze({ lead: 'codex', review: reviewer, test: reviewer === 'claude' ? 'carbon' : 'claude' });
}

export function createPilotBroker(project, { clock, lifetimeMs, reviewer } = {}) {
  const roles = pilotRoles(reviewer);
  if (project.mode === 'role-review') throw new Error('A role review broker is required.');
  if (roles.review === 'carbon' && project.mode !== 'antigravity-review') {
    throw new Error('A dedicated Antigravity review database is required.');
  }
  return createFixtureBroker(project, roles, pilotScope, { clock, lifetimeMs });
}

export function resumableRoleReviewTask(project, saved) {
  return resumableFixtureTask(project, saved, pilotScope);
}

export function createRoleReviewBroker(project, options = {}) {
  if (project.mode !== 'role-review' || !project.roleReview) {
    throw new Error('A dedicated role review project is required.');
  }
  return createFixtureBroker(project, project.roleReview.roles, pilotScope, options);
}
