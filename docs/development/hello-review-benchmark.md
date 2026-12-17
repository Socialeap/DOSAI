# Hello! review comparison • offline preparation

Status is **HOLD for live use**. Prepared by an unclassified assistant.
The [packet](../../src/main/hello-review/hello-review-task.mjs) is shared
with the [offline scorer](../../tests/fixtures/coordination/hello-review-benchmark.mjs).
The coordination fixture cannot read the rubric or measurements through its
packet. No client is connected and no Hello! source is executed.

## Workload

The bounded task restates button-label behavior and the three existing ASCII
test categories from Hello! revision `e17c69692fc8821da1b99e2142ab28da9802c273`
(`src/lib/textUtils.ts` and `src/lib/__tests__/textUtils.test.ts`). The
positive-limit and Unicode rules are benchmark assumptions. Product impact
depends on which limits and inputs callers actually use.

Only the fixed `task` string is review input. Keep the scorer, expected answers,
source tree and run history out of both review contexts. Use fresh sessions
with the same role assignments, prompts, model versions and settings. The lead
delegates the review, then returns a recommendation evaluating the evidence.
A digest acknowledgment alone is incomplete.

## Desktop rehearsal

Open DOSAI from the Dock. In **Hello! · Offline practice**, look for
**Do the button labels fit?** The green lead assigns the check and the purple
reviewer looks for text that breaks when shortened. Both roles use scripted
replies on this Mac. Leave the separate **Gemma 4 on M1** controls alone.
The dashboard uses the same
[session](../../src/main/hello-review/session.mjs) and validation rules as the
offline tests. Its delays make progress visible and must never enter the benchmark.

1. Choose **Start rehearsal**. Check the assignment in the local lead dialog.
   **Approve lead** covers assignment and recommendation for that rehearsal.
2. Check that the reviewer dialog shows the same assignment ID. Choose
   **Approve reviewer** to run the scripted coverage check. Each dialog
   defaults to Cancel and expires after 60 seconds. A denial or interruption
   leaves work on hold. Use **Stop review** to close a held rehearsal.
3. Watch the checkmarks appear as DOSAI saves each step. Expect two findings.
   Three dots overflow a two-character button, and another label cuts an emoji
   in half. Open **Lead’s test notes** to see the recommended checks. Reopen
   DOSAI to see the latest saved state.
4. Choose **New rehearsal** for a separate assignment with fresh approvals.
   Select **Stop review** during **Preparing recommendation**. After relaunch,
   expect **Stopped · Report saved**, two findings and no recommendation.
   Stopping before the report arrives leaves no findings for that rehearsal.

Each rehearsal uses a separate local SQLite journal. Only the latest appears.
Reopening cannot approve or replay work. A failed read, unknown Stop status
or mismatched record requires investigation before another attempt.

For offline QA on macOS, use pinned Node 24.18.0 and freshly built main,
preload and renderer bundles. The smoke test launches unpackaged Electron
for nine scenarios under the production URL policy with a disposable profile
and simulated dialog responses. Verify native dialogs and signing separately.

```sh
"$HOME/.local/bin/codex-heavy" node --test --test-concurrency=1 tests/review/hello-review-ipc.test.mjs
"$HOME/.local/bin/codex-heavy" node tests/runtime/hello-dashboard-smoke.cjs
```

## Optional M1 reviewer

The separate [M1 handoff](hello-m1-review.md) uses its own plan and consent.
It cannot supply a scripted rehearsal result or replace an independent lead.
Neither the deterministic summary nor a successful handshake counts as a timed trial.

## Offline lead review

Run from the DOSAI checkout with Node 24.18.0 on PATH.

```sh
"$HOME/.local/bin/codex-heavy" node --test --test-concurrency=1 \
  tests/coordination/codex-app-server-stdio.test.mjs \
  tests/coordination/hello-review-benchmark.test.mjs
```

The [session](../../tools/local-coordination-pilot/codex-gemma-fixture.mjs)
exposes `createHelloReviewFixture` to a trusted test host. It uses simulated
consent, in-memory Codex App Server streams, an inert reviewer and disposable
SQLite. It is separate from the Dock app and the M1 execution plan.

1. Both roles must pass the existing offline cost and availability checks.
   One approval binds the lead's two turns and one review. Reviewer approval
   separately binds its assignment digest. The lead delegates once.
2. The [review contract](../../src/main/hello-review/hello-review.mjs)
   accepts a bounded report for that assignment. A star represents one emoji
   and A represents a single ASCII letter. The supervisor checks proposed
   counterexamples against the stated behavior before saving them. It rejects
   duplicates, unsupported claims, extra fields and unscoped text.
3. The lead receives the fixed task and validated report. It selects a
   disposition and orders regression checks. Each reported issue must map
   to exactly one supported check. DOSAI renders the saved choices as a
   readable recommendation. A digest acknowledgment cannot complete this turn.
4. Reopen reads the saved report and recommendation without dispatch. Stop
   cancels pending fixture work and fences later replies. If synthesis fails,
   retain the saved report on hold. No automatic resend is permitted.

`complete` describes the exchange. A `request-review` recommendation sets
`needsFollowUp` and must never count as a successfully resolved benchmark
task. An incomplete report always requires follow-up, including when some
examples were valid. A clean report means the reviewer supplied no findings.
The validator cannot establish that every possible issue was found.

## Readiness

- The current Codex lead in `included-codex-launcher.mjs` accepts offline
  observations only. Its Gemma turn schema permits assignment and acknowledgment.
  It has no live synthesis route. Keep the existing synthetic fixture unchanged.
- Before any trial, separately qualify an independent lead for included-only
  usage, identity, bounded input, no tools, cancellation and a structured
  recommendation. Require verified zero incremental billing for each participant.
  Unknown exposure means hold. The separate Terra/Claude exception does not apply.
- The offline assignment and output contract has no execution authority.
  Qualify it separately with fresh approvals before any live work.
  Never substitute the packet into the first-or-zero Gemma plan.
  Native M4 transfer consent does not authorize M1 inference. Keep all current
  workload, host, isolation and spending gates. No automated retries.
- Before claiming active model cancellation, independently exercise Stop during
  inference on an approved disposable run. Verify the owned process exited,
  no late result was accepted and reopening performs no work. Keep that negative
  check outside the timed trials.

## Measurement

Use three consecutive paired trials, alternating which workflow goes first.
Time from task submission through the saved recommendation, including approvals
and waiting. Count each owner action beyond initial submission once, including
each approval and manual message relay. Count each relay as a forward too.
Retain every outcome in order, including holds and failures. No discarded
attempts or substitution of simulated trials for observed work.

An independent reviewer awards one point each for a correct short-limit
counterexample, a correct split-surrogate example, and actionable regression
tests preserving exact-fit behavior. Award zero for incomplete work or invented
execution claims. For calibration, a three-letter label at limit two yields
three dots. An emoji occupying two UTF-16 units followed by three ASCII letters
at limit four leaves an unmatched surrogate before the dots.

Pass six records as one bounded JSON buffer to `summarizeHelloTrials`.
Use `workflow` (manual or dosai), `trial` (1–3), `taskSha256`, `elapsedMs`,
`interventions`, `forwards`, `incrementalCents`, `tokens` (null when unreported),
`completed` and `quality` (0–3). Keep any provider-specific quota observations
separate and never convert unknown token counts to zero. No raw replies or
identifiers. Keep the underlying receipts privately for independent comparison.

The comparison uses aggregate elapsed time and owner interventions across
equal trial counts. Targets are 25% less time, 50% fewer interventions, no
DOSAI forwards, zero incremental charges, three completions per workflow and
positive DOSAI quality at least as high as each paired baseline. An incomplete
baseline cannot demonstrate improvement. This small comparison is descriptive
and grants no authority to launch, spend or release.

Run the offline scorer checks with Node 24.18.0.

```sh
node --test tests/coordination/hello-review-benchmark.test.mjs
```
