# P3 gated acceptance test packet v1

**Status** `SOURCE_ONLY_HOLD` · **Reviewed main** `1054e698022584c5ab23249eb936b5b2e23effbe` · PR #143

This packet sequences the existing P3 proposal and checklist. It has no
execution authority. Keep #52 and #53 in draft and keep dispatch, provisioning,
builds, VM use, activation, paid activity, and live runs on hold.

## Gate order

1. **Preserve the completed prerequisites.** BETA-CP-001 integration,
   BETA-CP-002 packaged macOS lifecycle, and BETA-CP-003 Debian trust roots
   are PASS in the [critical-path checkpoint](private-beta-critical-path-status-v2.json).
   Gate v4 produced a consumed `REGISTERED_AND_CLEANED` receipt with terminal
   `NOT_REGISTERED`. Preserve that receipt without replaying the lifecycle
   operation. [Gate-v4 evidence](p3-v50-gate-v4-lifecycle-proof-evidence.md)
2. **Hold at BETA-CP-004 until both native builder receipts are accepted.**
   The checkpoint has **0 of 2** qualifying native Linux AMD64 builder
   receipts. Require the reviewed zero-cost basis, distinct fresh native
   environments using identical pinned inputs, the single-mount and
   writer-exclusion gates, matching artifact bytes, and complete cleanup.
   Candidate-host qualification, a packaged lifecycle receipt, synthetic
   provenance, and an Apple Silicon M4 proof each supply zero builder
   receipts. [ADR 0018](../decisions/0018-native-linux-independent-builders.md) ·
   [Native host intake](p3-native-builder-topology-result-and-next-step.md)
3. **Accept the exact physical inputs and proposal before implementation.**
   Require an accepted execution-eligible guest artifact set, an exact signed
   test candidate, and a clean pinned commit. After those prerequisites,
   obtain explicit owner acceptance of the exact schema, proposed manifests,
   assertion map, handler plan, and prerequisite receipts. The historical
   proposal's pending lifecycle snapshot predates the consumed gate-v4 proof.
   [Handler proposal and input pins](../architecture/p3-acceptance-handler-implementation-proposal.json)
4. **Require separate implementation, activation, and test authorization.**
   The accepted runner is 0.2 and P3 stays `NOT_IMPLEMENTED`. Its refusal is
   `DOSAI_ACCEPTANCE_SUITE_NOT_IMPLEMENTED_0001` with exit 2. After the owner
   accepts the preceding inputs, the proposed successor adds a prerequisite
   verifier and fixed P3 suite handler, registry v19, catalog v6, accepted
   v4 fixture successors, and runner 0.3. Preserve the P1/P2 accepted bytes and
   the P3 proposal bytes. Independently review and accept the exact activation
   generation, then obtain authorization to run on one exact clean candidate
   before any suite action. [Implementation sequence](p3-acceptance-handler-implementation-plan.md) ·
   [Fixture proposal](p3-acceptance-fixture-generation-proposal.md)

## Future authorized test matrix

| Suite and exact cases | Evidence to collect |
| --- | --- |
| [P3-AT-001](../../tests/acceptance/manifests/p3-at-001.json) · `P3-AT-001-S01-C01`, `P3-AT-001-S02-C01` | 9 occurrences. Typed admission and plan/grant/generation binding, exact capsule configuration, expected guest result, denial of forbidden execution and scope changes, and clean teardown. |
| [P3-AT-002](../../tests/acceptance/manifests/p3-at-002.json) · `P3-AT-002-S01-C01`, `P3-AT-002-S02-C01` | 9 occurrences. Cancellation stages and deadlines, owned descendant and handle termination, quarantine on uncertainty, survival of unrelated canaries, scoped remote reconciliation, and worktree integrity. |
| [P3-AT-003](../../tests/acceptance/manifests/p3-at-003.json) · `P3-AT-003-S01-C01`, `P3-AT-003-S02-C01` | 9 occurrences. Independent watchdog deadlines under bounded saturation, output and queue limits, crash and orphan reconciliation, truthful uncertain outcomes, and cleanup. |

**Run and retain evidence.** A future authorized operator uses both platform
profiles named by the manifests, `MACOS_ARM64_V1` and `LINUX_AMD64_V1`, and
the fixed hash-bound cases. Supply the required report, assertion, command,
environment, journal, manifest, performance, and cleanup evidence as specified
by each manifest and occurrence. Use the full suite/scenario/case/assertion
tuple for all 27 rows, including each separate worktree-clean occurrence.
Keep sanitized test evidence in ignored local storage under the declared
retention profile. [Evidence checklist](p3-acceptance-evidence-checklist-v1.md)

**Stop and decide.** Deny before any action on missing prerequisites or
candidate drift. During an authorized test, stop on missing, duplicate,
contradictory, malformed, or uncertain evidence, unintended effects, deadline
failure, or incomplete cleanup. Cancel only owned resources and quarantine
uncertain cleanup under the isolation policy. Preserve the sanitized receipt
and seek reconciliation before any further attempt. A planned uncertainty
case must prove its prescribed quarantine and unrelated-resource survival.
No automatic retry. Owner acceptance of all three suite results and complete
evidence precedes any request for the BETA-CP-006 representative workflow.
[ADR 0003](../decisions/0003-execution-isolation-cancellation-and-watchdog.md)

**Current result** `NO_GO` for formal P3. The matching source proposals and
negative vectors are preparation evidence. Formal P3 has 0 of 27 proven
occurrences in the checkpoint, and the representative workflow remains held.
This documentation-only packet requires no migration, configuration,
deployment, or Lovable Publish.
