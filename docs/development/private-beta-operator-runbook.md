# Supervised private-beta operator runbook

Status: **NO_GO for full functionality testing**. Source validation is distinct
from runtime acceptance. This runbook does not authorize external effects.

## Current baseline

PR #4 merged as `1afb5f989a6faeed91bcc08a27c32013f6d8fd13` after the
12 focused readiness/host-observation tests passed on pinned Node `24.18.0`.
The digest repair is commit `29f470f1a2eb36e29f2e56e4442b4319d5338e1f`.
Readiness now computes SHA-256 over the actual workflow bytes, rejects drift,
and fails closed when the workflow is missing. Regression tests first reproduced
both failures against the old implementation. These are local source results;
no workflow dispatch or builder receipt is claimed.

All nine TypeScript projects also passed on Node `24.18.0`, including
`tools/supervised-execution/tsconfig.json`. The fresh-checkout artifact checks initially failed because ignored signed
files were absent under `out/DOSAI-darwin-arm64/DOSAI.app`. The retained owner
package matched the recorded addon, service, outer-executable and ASAR hashes.
It was copied into the isolated checkout without launch or signing; all 22
architecture v28/v35/v37 and status-addon package checks then passed. No guard
was weakened and no replacement package was built or signed. The packaging
argument-admission test also requires an existing `out` directory; preserve this
fixture prerequisite when reproducing the full suite.

The broad serial pinned-Node run completed 645 tests: 640 passed, 5 failed
with `ENOENT` for the absent retained package or `out` directory. After restoring
those fixture prerequisites, the four affected artifact checks passed within a
22/22 focused run and packaging admission passed within a 5/5 focused run.
Thus all five observed failures were resolved on rerun; this is not a claim that
one full-suite invocation returned 645/645. No native workflow dispatch,
registration, package rebuild, or provider spend was performed.

## Local preflight

Use a clean isolated checkout. Preserve the owner checkout and other agents'
branches. Verify `node --version` is exactly `v24.18.0` and dependencies match
the committed lockfile before interpreting validation results.

```sh
node --test --test-concurrency=1 tests/governance/private-beta-critical-path-status.test.mjs tests/governance/p3-native-builder-host-observability-repair.test.mjs tests/governance/p3-native-builder-host-observation-verifier.test.mjs
node scripts/report-private-beta-readiness.mjs
```

The first command must pass. The second currently returns exit code 2 with
`NO_GO` and blockers `BETA-CP-004`, `BETA-CP-005`, `BETA-CP-006`. An evidence
rejection is a separate failure, not an ordinary NO_GO. Never edit a recorded
hash or status merely to make the check pass.

## Sequential release gates

1. **Native host observation — explicit owner authorization required.** PR #4
   is merged, but its source record still requires separate exact authorization
   before a new dispatch. Pin the selected merged SHA and workflow SHA-256
   `6d04426acf2f30e406a4d948861951813146c20f80196e315feec070cf101d63`.
   Recheck repository visibility, current runner billing, fixed standard
   `ubuntu-24.04` runner labels, and zero-charge eligibility. Stop if cost cannot
   be established as zero. Only after authorization, permit one manual dispatch
   of the existing two-job workflow, no retries/reruns, secrets, checkout,
   artifacts, cache, container builds, guest execution, or provider spend.
   Collect minimized output privately and verify it using
   `scripts/verify-p3-native-builder-host-observation.mjs`. A failure stops this
   attempt; obtain fresh authorization before another external attempt.
2. **Independent builders — separate bounded approval required.** Successful
   host observations qualify only candidate hosts. They produce zero builder
   receipts. Complete the accepted ADR 0018 and builder-v2 requirements for two
   distinct native-amd64 builds; review exact inputs, digests, outputs, isolation,
   cleanup, and receipt provenance before accepting execution-eligible artifacts.
3. **P3 acceptance preparation.** After prerequisite evidence exists, select one
   exact clean candidate and accepted guest artifacts. Obtain owner acceptance
   of the exact schema, manifests, and handler plan named in
   `docs/architecture/p3-acceptance-handler-implementation-proposal.json`.
   Implement and independently review the prerequisite/handler modules before
   runner activation. Source unit tests cannot replace physical acceptance.
4. **P3 acceptance execution — bounded approval required.** Run the three suites
   on the same signed candidate only after all prerequisites and activation
   approvals pass. Require admission, useful execution, cancellation, watchdog,
   crash recovery, unrelated-resource survival, and cleanup evidence. Missing,
   malformed, contradictory, or uncertain results remain NO_GO; never blindly
   retry an unknown effect.
5. **Representative beta workflow and owner QA.** Advance BETA-CP-006 only after
   BETA-CP-004/005 are accepted. Verify the full supervised request, policy,
   approval, execution, receipt, denial, recovery, and cleanup path. Keep owner
   acceptance separate from merge, packaging, signing, installation, and runtime
   activation. No public production release is implied.

## Tagged dashboard release QA

### Open it in DOSAI

Launch the standard DOSAI app and expand **Dot–Muse offline rehearsal**. Select
**Run rehearsal** and approve the tagged $0 fixture in the native dialog. Use
**Stop rehearsal** while the dashboard is watching for a late update. The
result and receipts remain visible after quitting and relaunching DOSAI. An
interrupted rehearsal stays held until you explicitly approve **Resume rehearsal**.

The standard app and the release QA bundle use the same local relay. The
rehearsal uses separate SQLite journals in the app profile and synthetic
fixtures. Live use requires separate provider, spend, and approval evidence.

### Run the packaged release check

Run this check on Apple silicon before delivering the offline tagged dashboard.
Use pinned Node and pnpm with the repository's installed dependencies. Packaging
and native QA use separate Mac workload preflights.

```sh
"$HOME/.local/bin/codex-heavy" pnpm run package:qa:tagged-dashboard
```

Copy the printed **Bundle** path into the second command. The audit checks the
arm64 bundle, signature, ASAR integrity, and packaged source before opening it.

```sh
"$HOME/.local/bin/codex-heavy" pnpm run audit:release:tagged-dashboard "/absolute/path/to/DOSAI Tagged Dashboard QA.app"
```

1. Click **Run rehearsal**, verify the dialog names the tagged fixture and $0,
   and click **Cancel**. Wait for the audit to confirm that both journals are empty.
2. Click **Run rehearsal** again and click **Start rehearsal**. When the saved
   result appears and DOSAI is watching for a late update, click **Stop**.
3. Wait for the audit to confirm that the valid delayed reply left both journals
   unchanged, then quit. It relaunches the same disposable profile. Verify
   **Stopped**, four receipts, and **2 batches, 6 rows, 5 unique IDs, duplicate
   F-202**, then quit again.
4. Require the PASS receipt with the ASAR digest, one approval, the late
   readback, and unchanged journal state after relaunch. Retain it as local
   release QA evidence.

The normal Node suite also exercises the tagged relay, including stale A-001
rejection and Stop before and after a verified result. The native fixture uses
Electron's sandbox and an offline session with an exact asset allowlist. The
separate QA bundle contains synthetic data and uses a fresh temporary profile.
Provider execution, billing, Gmail, the live ledger, and the private-beta and
native-builder gates remain independently governed.

## Known limitations and handoffs

- Local typed fixtures and source tests do not prove real agent connectivity,
  native execution, independent builders, or full application integration.
- The v50 lifecycle result proves its recorded registration and cleanup; it does
  not authorize another registration, launch, or execution attempt.
- Retained package evidence may be unavailable after temporary directories are
  removed. Report missing artifacts; do not recreate or resign them implicitly.
- No backend migration, secret, provider configuration, server deployment,
  Lovable activation, or frontend Publish is required by this documentation and
  digest repair. Native packaging/activation and owner QA remain separate gates.
- The 120-credit mission ceiling remains. No account reset, paid service,
  upgrade, auto-recharge, or provider spend is authorized.

## Supplemental runner observation (2026-10-27)

The separately authorized [run 40544343024](https://github.com/Socialeap/DOSAI/actions/runs/40544343024)
executed once at `1afb5f989a6faeed91bcc08a27c32013f6d8fd13`. Both jobs failed
`BINFMT_MISC_INTERPRETER_ACTIVE`; no candidate-host or builder receipts resulted.
No retry was performed. See the [source-only suitability analysis](p3-native-runner-suitability-analysis.md)
for the evidence limit and bounded diagnostic proposal. The prior one-dispatch
authorization is consumed; another dispatch or host mutation requires fresh
exact approval. The existing admission checks and NO_GO status remain in force.

## Prepared diagnostic activation successor

The [separate activation increment](p3-binfmt-workflow-activation-evidence.md)
promotes the reviewed diagnostic candidate and adds checkpoint v2 without
changing historical records or runtime gate results. Merge and a new exact
one-dispatch authorization remain separate owner gates. The reporter still
returns NO_GO; any registrations continue to trigger the original rejection.

## Proposed exact-registration preparation

The [source-only removal plan](p3-exact-binfmt-removal-plan.md) pins the four
LLVM/Python registrations observed in run 40552566410 and models fail-closed
removal followed by every original predicate. It supplies no executor or new
workflow. All actual host mutation and dispatch remain separately gated.

## Kernel and writer-boundary review

The [source-only kernel review](p3-binfmt-kernel-single-writer-review.md)
finds that successful byte counts are not removal-causality proof and the current
plan has not established a single-writer boundary. It recommends a versioned
source-contract revision before an effectful executor. No executor, dispatch,
writer exclusion or new runtime authority is supplied by that review.

## Proposed v2 removal contract

The [v2 source contract and inert race fixtures](p3-binfmt-removal-contract-v2.md)
preserve v1 history and separate request acceptance, observed absence and
unproven causality. Real trusted writer-boundary evidence remains absent;
effectful executor work is still NO_GO. No workflow or runtime authority changes.

## Prepared kernel and writer observations

The [inactive kernel/writer diagnostic](p3-kernel-writer-diagnostic-source-evidence.md)
collects bounded kernel/package, own namespace/mount and four-unit state
projections. It cannot authenticate a deployed kernel or establish single-writer
exclusion. No workflow activation, dispatch or executor authority is supplied.

## Prepared separate kernel/writer workflow

The [separate manual activation increment](p3-kernel-writer-workflow-activation-evidence.md)
adds `p3-kernel-writer-diagnostics.yml` without altering the existing host workflow
or checkpoint history. Owner-approved merge and a fresh exact zero-cost dispatch
authorization are separate gates. No executor or runtime trust proof is added.

## Kernel/writer diagnostic rejection and inactive attribution

The separately authorized [run 40563905019](https://github.com/Socialeap/DOSAI/actions/runs/40563905019)
ran once at PR #12's merged `09a44100c78999038b01084606a0e15bb8b66f9d`.
Both jobs failed the generic kernel/writer diagnostic gate, without diagnostic,
host success or builder receipts. Its internal stage and root cause remain
unknown; that dispatch authorization is consumed.

The [source-only attribution successor](p3-kernel-writer-attribution-source-evidence.md)
adds fixed rejection codes and representative offline fixtures without changing
the active collector, either workflow or the rejection predicates. A synthetic
autofs/binfmt stack remains rejected and is not confirmed runner evidence.
Owner source review precedes any separate activation preparation. A later
dispatch requires fresh exact approval; no retry, mutation or executor is
authorized. BETA-CP-004/005/006 remain NO_GO. No Lovable action is required.

## Prepared separate attribution workflow

The [failure-attribution activation increment](p3-kernel-writer-attribution-workflow-activation-evidence.md)
adds a separate manual `p3-kernel-writer-attribution-diagnostics.yml`, embedding
PR #13's exact successor while preserving both earlier workflows and all native
and binfmt rejection predicates. A narrow, hash-bound source-test successor
admits only that exact workflow; historical source-record bytes remain intact.
Owner review and merge precede fresh merged-SHA/ref/digest and zero-cost checks,
then a separate exact one-dispatch authorization. This preparation dispatches
nothing and supplies no executor, mutation, build, guest or paid authority.

## Consolidated native-host and writer-boundary feasibility

The [consolidated source-only packet](p3-native-writer-feasibility-packet.md)
reconciles the latest attributed run with the earlier registration inventory and
the unestablished kernel/writer trust boundary. Runtime remains NO_GO. It
recommends reviewing a preprovisioned clean native-amd64 host profile for two
independent hosts; availability and zero cost remain unproven. All current
predicates and historical source/workflow bytes remain intact. Source review,
host-profile/trust acceptance, activation and any exact future dispatch remain
separate gates. No executor, host change, build, guest or paid activity is added.

## Proposed native-host profile and writer-boundary design

The [source-only profile and design](p3-native-host-profile-and-writer-boundary-design.md)
define two independent clean native-amd64 host contexts, no DOSAI registry-write
capability, independent issuer/owner/verifier responsibilities and bounded
evidence lifetimes. Offline software-signature fixtures cannot establish host
truth, persistent replay protection or runtime admission. Host selection, zero
cost, enforcement, key registration and live verification remain unresolved.
Owner source review precedes those trust/profile gates and any separate
activation or exact bounded run. No provisioning or consequential action is added.

## Versioned namespace fixture correction

The [v2 fixture correction](p3-native-profile-namespace-correction-v2.md) adds
explicit string guards for mount/user namespace identities and negative tests.
V1 source, tests and hash-bound history remain unchanged. V2 preserves the
fixture protocol and valid scalar results; runtime admission and execution
authority remain false. Owner source review precedes any merge. No live verifier, workflow or
host action is activated, and the existing beta NO_GO gates remain open.

## Corrected native-host fixture functional coverage

The [v2 offline functional coverage](p3-native-profile-offline-functional-coverage-v1.md)
runs the full original adversarial corpus against the corrected model plus
multi-step trust, replay and writer-context scenarios. These are synthetic local
tests only; stateless replay and test-controlled repinning are explicit limits.
Source review/merge grants no runtime admission or host authority. Native-only
and all existing NO_GO gates remain unchanged; no Lovable or Publish action is
required for this tests-and-documentation increment.

## Native-host source integrity before local regression tests

Follow the [source-integrity operator sequence](p3-native-profile-source-integrity-v1.md):
verify pinned source bytes, run the focused tests, then check beta readiness.
The read-only integrity report runs no tests and grants no authority. A source
pass does not clear native host, writer enforcement, P3 or app-workflow gates.
No activation, Lovable action or Publish follows from this source-only increment.

## Formal P3 evidence preparation

The [P3 evidence checklist](p3-acceptance-evidence-checklist-v1.md) preserves all
27 scoped assertion occurrences and their existing artifact requirements. Its
source-consistency tests are not acceptance evidence. Keep completed lifecycle
proof intact; native builder/guest prerequisites and exact owner acceptance
must precede handler implementation or runner activation. No dispatch, build,
execution, Lovable action or Publish is authorized by this preparation.

The P3 checklist now includes [synthetic negative evidence vectors](p3-acceptance-evidence-checklist-v1.md#supplemental-synthetic-negative-evidence-vectors).
Their tests prove test-data construction only; actual receipt rejection remains
unimplemented and requires the separately accepted P3 handler generation. Do not
count these vectors as acceptance evidence or enable a runner/host action.

## Fixed source-only regression entrypoint v1

For the current native-host/evidence-preparation corpus, use exactly Node
24.18.0 with retained lockfile-matched dependencies, then run:

```sh
node scripts/report-native-profile-source-integrity.mjs
node --test --test-concurrency=1 tests/source-only/p3-beta-regression-v1.mjs
node scripts/report-private-beta-readiness.mjs
```

The middle command imports nine literal reviewed test modules and currently runs
65 focused groups: native-host v1/v2 and functional scenarios, source integrity,
critical-path readiness, P3 checklist/proposals and synthetic negative vectors.
It performs no test discovery and launches no child process. It lives outside
the normal `tests/*/*.test.mjs` glob, so the regular suite does not run the same
corpus twice. Historical tests and accepted runner bytes remain unchanged.
The entrypoint rejects an unsupported Node version before loading any corpus
module; it accepts no forwarded module arguments or caller-selected paths.
Use the exact command above rather than adding Node test-runner file arguments.

Local validation on merged PR #21 plus this entrypoint: **65/65 groups pass on
Node 24.18.0**. A direct module invocation with an extra argument rejects before
loading the corpus, and the locally available Node 26.5.1 rejects before loading
the corpus. Those negative probes are expected failures, not test passes on an
unsupported runtime. Integrity remains a separate 35-file byte check; readiness
remains a separate exit 2 / NO_GO result with BETA-CP-004/005/006.

This is a development regression convenience, not a formal P3 acceptance runner,
executor, app launch or receipt validator. Existing tests use synthetic software
keys and temporary local fixtures; their results cannot establish native host
eligibility, durable replay, writer enforcement or physical acceptance. No test
scope, schema registry, catalog, model, manifest, workflow or runtime authority
is expanded. No provisioning, dispatch, host mutation, builds, guest execution
or paid activity is authorized. Native-only and all gates remain intact.

The diff is the test-only entrypoint and this runbook section. It requires no
migration, live-state change, backend deployment, secret/environment/provider
configuration or activation. **No Lovable action is required.** No frontend
Publish or application deployment is required. Owner source review/merge is
separate from all live and acceptance gates. Native-builder evidence remains
the first prerequisite for critical-path advancement; this command clears none
of those gates.

## Source-only topology diagnostic

See [read-only topology v1](p3-read-only-topology-diagnostic-v1.md). The proposal
is outside the active workflow directory. Source review precedes separate
activation review and fresh exact dispatch authorization. No host probe is
currently authorized. Registry access is deferred to avoid automount side
effects; output grants no qualification, writer or execution authority.

## Manual topology workflow activation preparation

The [activation record](../architecture/p3-mount-topology-workflow-activation-record-v1.json)
binds the PR #23 source and the manual workflow at
`.github/workflows/p3-read-only-mount-topology.yml`. Its content matches the
reviewed proposal except for the introductory comment. The distinct filename
preserves the original proposal and its historical absence check. The workflow
collects bounded mount topology and namespace observations only.

Review and merge the activation PR before evaluating any run. At that point,
verify the exact merged commit, workflow and collector SHA-256 digests, public
repository visibility, and zero-charge eligibility of standard Ubuntu 24.04 x64
runners. Stop on drift or unverified cost. Fresh owner authorization is required
for one manual run with two fixed jobs, five minutes per job, and no retry.
Observations leave native qualification, writer exclusion, and builder receipts
unproven. BETA-CP-004/005/006 remain open.

## Topology observation result and next candidate intake

[Run 44150605303](https://github.com/Socialeap/DOSAI/actions/runs/44150605303)
completed on attempt 1. Both jobs reported stacked `autofs` and `binfmt_misc`
mounts at the target, so the observed instances fail the single-mount gate.
The authorization is consumed. Use the
[sanitized result and source-only candidate intake](p3-native-builder-topology-result-and-next-step.md)
to evaluate an already available native host pair. Require an enforceable
writer boundary before any qualification claim. Builder receipts remain 0 of 2.

### Offline candidate worksheet

The [candidate worksheet](../proposals/p3-native-builder-intake-template-v1.json)
indexes the existing documentary checks for the pair and each host. Use the
fixed host aliases and keep the corresponding sanitized source references in
the intake notes. Set `DOCUMENTED` only when the administrator or provider
documentation supports the item for that host. Use `UNKNOWN` for an unresolved
item and `CONTRADICTED` for one the source rules out.

With Node **24.18.0**, the following screens the blank template. To check a
filled worksheet, redirect stdin from its locally reviewed copy.

```sh
node scripts/screen-p3-native-builder-intake.mjs < docs/proposals/p3-native-builder-intake-template-v1.json
```

`DOCUMENTATION_INCOMPLETE` and `DOCUMENTATION_CONTRADICTED` list the affected
items. `FOR_SOURCE_REVIEW` means each row was marked documented. Review the
supporting material against the original candidate intake criteria and the
collector before proposing any live qualification. The checker evaluates the
worksheet entries only and always returns exit 2 for a structurally valid
worksheet. Exit 1 rejects malformed or oversized input, an unsupported Node
version, arguments, or interactive input. The checker adds zero receipts.
Exact owner authorization is required before any live qualification.

## Source-only functionality regression

From a clean checkout of the reviewed revision, use the repository's locked
dependencies and Node **24.18.0**:

```sh
node --version  # v24.18.0
node --test --test-concurrency=1 tests/source-only/private-beta-functional-regression-v2.mjs tests/governance/private-beta-functional-regression.test.mjs
```

The fixed corpus covers the desktop import and renderer restrictions, simulated
local approval and two-agent report recording, and the manual fixture handoff
CLI's input and noninteractive rejection paths. Version 2 runs the existing
v1 corpus unchanged and adds the native-builder intake and offline host
observation verifier checks. The new regression confirms that a documented
worksheet fails host observation verification and leaves all three beta gates
open. The entrypoint rejects other Node versions and forwarded arguments
before loading the tests.

Record the tested commit, Node version and result. Use the
[desktop review runbook](desktop-review-session-runbook.md) for native dialog
QA and the [observed review result](desktop-review-session-result.md) for the
prior on-device result. Real transport, native-builder qualification and
full functionality testing still require their own evidence and authorization.
