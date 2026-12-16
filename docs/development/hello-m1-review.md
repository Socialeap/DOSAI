# Hello! button-label review on the M1

This is a supervised pilot for one sanitized exercise. The **Gemma 4 on M1**
panel tracks the two Macs. **Start rehearsal** uses only scripted local roles.
DOSAI checks proposed examples and summarizes them with local rules. It has
no authority to edit Hello!, use a provider, contact Gmail or the live ledger,
or retry an attempt.

## Using the prepared shortcuts

Wait for the operator to verify the build and prepare a fresh pair of Finder
shortcuts. The shortcuts open foreground Terminal windows to retain the
local desktop, TTY and workload checks. No command entry is needed.
Keep those windows open until the attempt ends.

1. On the M4, open DOSAI from the Dock and double-click **DOSAI-Link**.
   If **M4 ready** does not appear, stop. Check the local gate and shortcut.
   An idle dashboard cannot distinguish an unopened helper from a blocked one.
2. Choose **Connect M1** when ready. There is no countdown while the
   current DOSAI-Link is waiting. Confirm **Pair M1** within 60 seconds in
   the local dialog. Cancel leaves the helper waiting. Wait for **M1 connected**.
   If memory, identity, reachability or staging checks fail, stop before
   sending. The memory threshold is 70% with kernel level 1.
3. Within the new two-minute window click **Send Hello! to M1** and
   confirm **Send to M1** for the fixed sample. Wait for **Delivered**.
   A transfer approval alone does not prove delivery.
4. **For a no-inference rehearsal, stop here.** Verify **Delivered** while
   **M1 approved** and **Report saved** remain unchecked. Choose **Stop M1
   review** and verify the M1 relay ended. Leave DOSAI-Reviewer closed.
5. Only for a separately authorized model review, on the local M1 desktop, double-click **DOSAI-Reviewer** promptly. The
   five-minute relay window starts at claim. Match the entire **Approval
   fingerprint** on the M4 to the **Approval SHA-256** in the M1 dialog.
   Deny any mismatch. Only the M1 owner can choose **Approve one review**
   within 60 seconds. The request allows 128 generated tokens, 512 reply
   bytes, 60 seconds, zero incremental external charges and no model tools,
   network or file writes.
6. Wait for **M1 report saved** and **Local lead received report**. Check the
   finding count and summary after reopening DOSAI. The local lead uses a
   fixed rule to summarize the validated report. It cannot call a model or
   launch another task. A clean or incomplete response needs human review.

The foreground helper holds the shared M4 workload gate until it exits.
Use **Stop M1 review** to end standby if you need the Mac for another job.
A closed or stalled helper loses readiness within 30 seconds. Prepare a
fresh link after expiry. Never reuse an old launcher.

## Stop and recovery

Use **Stop M1 review** to close intake and end the heartbeat. The M1
supervisor watches the link and cancels its own child. Use Control-C in
the original M1 window if needed. Verify actual worker exit separately.
**Intake stopped** means the M4 recorded Stop and rejects later reports.
Verify M1 worker exit separately. **Outcome unknown** means the M4 never
verified a result or a Stop for this assignment. Check both Macs before
taking another action. Never reuse an unresolved stage.

Missing acknowledgments, denial, a timeout and an ambiguous disconnect
never authorize a retry. Check the last confirmed milestone, the private
M1 receipt and worker exit before preparing a new stage and approvals.
An approval request indicates the supervisor requested the dialog. It
does not attest actual presentation or an owner decision. Older receipts
do not acquire approval evidence retroactively.

## Operator preparation

Keep the existing [M1 staging and identity checks](m1-local-gemma-review-preflight.md).
Use the same reviewed Git tree on both Macs. Verify the signed installed
app and ASAR hash, dedicated SSH identity, pinned host key, local logins,
private DOSAI profile, installed workload gates and previous worker exit.

- Prepare two private, owner-only directories. Use the prefixes
  `/private/tmp/dosai-hello-operator.` on M4 and
  `/private/tmp/dosai-gemma-pilot.` on M1, each followed by eight random
  alphanumeric characters. Put the pinned arm64 `node-24.18.0` and a
  clean `source/` tree containing the exact `companionFiles` list from
  `tools/local-coordination-pilot/hello-shortcuts.mjs` in each. Include the
  pinned model and runner archive only on M1. Never copy secrets.
- Under the local gate on the M1 use the existing runner's
  `--hello-probe-only` mode. Require zero requests, valid model layout,
  containment and native dialog checks, and the reviewed plan digest
  `2e7866fe1b41be7b7ddf1d2754e90649464033d3604d9d01ed594c1339e9db92`.
  This plan digest is distinct from the per-assignment approval fingerprint.
- Use pinned Node to run `tools/local-coordination-pilot/hello-shortcuts.mjs`
  from the reviewed checkout with four positional arguments in order.
  Supply a new private output folder, M4 operator path, M1 stage path and
  reviewed ASAR SHA-256. This emits two files without executing them.
  Verify the manifest and each shortcut hash. Place `DOSAI-Link.command`
  in the operator directory and `DOSAI-Reviewer.command` in the M1 stage,
  mode 0500. Present Finder aliases to these exact files. Do not install
  services, weaken Gatekeeper, or change credentials.
- In standby the foreground operator refreshes only its own local readiness
  every 15 seconds. It cannot revive an expired link or renew a decision.
  There is no SSH probe during standby. The 30-second connection deadline
  starts after native confirmation. A successful handshake starts a separate
  two-minute transfer window. Older timed invitations retain their deadline.
- Only the foreground operator can arm a fresh invitation. Electron can
  request a single connection after a focused native decision. It cannot
  spawn SSH or a worker, choose the endpoint or approve inference. The
  operator checks the M1 over SSH before opening the isolated mailbox.
  The tracked v2 channel rejects a v1 greeting. The old manual v1 route
  remains separate for compatibility.
- Local private SQLite journals retain review state and pairing diagnostics.
  Status frames are bounded, ordered and bound to the assignment digest.
  They are observations. Only a validated matching receipt after clean
  transport closure can complete the review.
- The fixed local lead reads that completion from the M4 journal and saves
  one delivery receipt in `lead-completions.sqlite`. The receipt binds the
  assignment, report digest and originating journal revision. Reopening
  can finish a pending delivery or show the same saved delivery. It cannot
  reopen the link, claim the assignment, or launch the model. Stop and
  unknown outcomes create no lead completion. The prior receipt is saved
  before another approved transfer can replace the current review.
- Existing review journals and the M1 transport format stay compatible.
  The private lead journal is created on first delivery. No hosted
  migration or configuration is required. The local account and prepared
  sources are trusted. No hardware attestation or independent lead model
  review is claimed.

## Offline verification

Use Node 24.18.0 and the shared workload gate for each phase. Run the
review tests, Gemma preflight fixtures, renderer authority and ownership
tests with Node test concurrency 1. Type-check main, preload and renderer
then build each bundle sequentially. Run `tests/runtime/hello-dashboard-smoke.cjs`
under a fresh gate. The unpackaged harness uses disposable profiles, scripted
decisions and inert responses. Physical pairing, signed packaged QA, live
approval, inference and physical cancellation remain separate checks.
