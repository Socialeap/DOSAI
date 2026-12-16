# Hello! review comparison • offline preparation

Status is **HOLD for live use**. Prepared by an unclassified assistant.
The [packet and scorer](../../tests/fixtures/coordination/hello-review-benchmark.mjs)
are test fixtures. No client is connected and no source is executed.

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

## Readiness

- The current Codex lead in `included-codex-launcher.mjs` accepts offline
  observations only. Its Gemma turn schema permits assignment and acknowledgment.
  It has no live synthesis route. Keep the existing synthetic fixture unchanged.
- Before any trial, separately qualify an independent lead for included-only
  usage, identity, bounded input, no tools, cancellation and a structured
  recommendation. Require verified zero incremental billing for each participant.
  Unknown exposure means hold. The separate Terra/Claude exception does not apply.
- A new assignment and output contract must bind this packet and role to fresh
  approvals. Never substitute the packet into the first-or-zero Gemma plan.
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
