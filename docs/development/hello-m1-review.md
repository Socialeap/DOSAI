# Hello! button-label review on the M1

**Hold for owner approval.** This is a supervised, single-request pilot. The
blue **Gemma 4 on M1** panel is separate from **Start rehearsal** and the
older first-or-zero exercise. Only the fixed Hello! sample is eligible.
The Mac running DOSAI shows a rule-based summary of validated examples.
The summary is not an independent lead review. No repository, credentials,
Gmail, live ledger, external provider or paid fallback is involved.

## Operator sequence

1. Verify the reviewed app and matching sources on both Macs. Follow the
   [existing M1 staging and identity checks](m1-local-gemma-review-preflight.md)
   using a fresh private directory for this pairing. Include the Hello! worker,
   contract and task sources. Set `stage` to that same absolute M1 path in
   both terminals. The M4 checkout must have pinned Node 24.18.0 on PATH.
   Verify the pinned host and dedicated SSH key, private profile, source hashes,
   model and runner pins. Stop on drift or an unverified prior worker exit.
2. On M1, check the Hello! plan without opening an approval or running inference.

   ```sh
   "$HOME/.local/bin/codex-heavy" "$stage/node-24.18.0" \
     "$stage/source/tools/local-coordination-pilot/run-local-gemma-review.mjs" \
     --hello-probe-only "$stage/llama-b13171-bin-macos-arm64.tar.gz"
   ```

   Require zero requests and all three checks true. The plan digest is
   `2e7866fe1b41be7b7ddf1d2754e90649464033d3604d9d01ed594c1339e9db92`.
   Inference requires at least 70% free-memory estimate and kernel level 1.
3. After authorization for the supervised trial, open the reviewed Dock app.
   Start a one-use pairing from the M4 local Terminal in the matching checkout.

   ```sh
   node tools/local-coordination-pilot/pair-gemma-dashboard.mjs --hello "$stage"
   ```

   Within 120 seconds select **Send Hello! to M1**. Confirm the native
   transfer dialog only for this sample. Cancel leaves the prior review intact.
   The dashboard cannot launch SSH or approve inference. The relay claims
   one assignment and waits up to five minutes. It sends only fixed contract
   identifiers and digests. The M1 reconstructs the prompt locally.
4. Once **Sent** appears, the owner may open the separate M1 approval from
   Terminal on the local M1 desktop. Never run this command over SSH.

   ```sh
   "$HOME/.local/bin/codex-heavy" "$stage/node-24.18.0" \
     "$stage/source/tools/local-coordination-pilot/run-local-gemma-review.mjs" \
     --one-native-approved-hello-relay "$stage/llama-b13171-bin-macos-arm64.tar.gz"
   ```

   Match the entire M1 approval digest against **Approval fingerprint** on
   the M4. Deny if anything differs. Only the M1 native approval permits
   one local request, up to 128 generated tokens, 60 seconds, 512 reply bytes
   and zero incremental external charges. No retry after a denial or failure.
5. Check the report after clean SSH closure and again after relaunch. Only
   validated counterexamples for the exact claim can produce regression
   recommendations. Clean and incomplete responses require follow-up.

## Stop and evidence

**Stop M1 review** closes local intake, interrupts the relay and ends
heartbeats. The M1 supervisor watches the link and cancels its own child.
Loss of dashboard ownership or ambiguous transport leaves a hold. No work
restarts automatically. Verify the matching M1 receipt and process exit
independently before any new stage. Missing evidence or STOP_UNCONFIRMED
means worker exit remains unknown. Use Control-C in the original M1 Terminal
if needed. Never reuse an old stage or delete unresolved evidence.

The signed local app, operator and stage are trusted. Local SQLite journals
and SSH do not independently attest model execution by a same-user process.
The `hello-m1` directory holds reviews, one-use offers and owner liveness
in separate private SQLite files. No existing journal migration is required.

Offline tests exercise the real IPC and mailbox logic using simulated decisions
and a fake completion. Use pinned Node on Apple silicon.

```sh
"$HOME/.local/bin/codex-heavy" node --test --test-concurrency=1 \
  tests/review/hello-review-ipc.test.mjs tests/review/offline-review-roundtrip.test.mjs
```
