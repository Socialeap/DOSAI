import type { ReviewSnapshot } from '../contracts/review-session';

export function createReviewSummary(session: ReviewSnapshot | null) {
  if (!session || (session.status !== 'complete' && session.status !== 'stopped') ||
      session.reports.length !== 2) return null;
  const config = 'plan' in session ? session.plan.config : session.config;

  const { repository, base, head, patchSha256, correctness, testCoverage } = config;
  return {
    version: 1,
    status: 'both-reports-recorded',
    repository,
    base,
    candidate: head,
    patchSha256,
    effects: 'MANUAL_REVIEW_COORDINATION_ONLY',
    reports: session.reports.map(({ lane, verdict, findings, provenance }) => ({
      lane,
      reviewer: lane === 'correctness' ? correctness : testCoverage,
      verdict,
      findings,
      provenance,
    })),
  };
}
