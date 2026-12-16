# One local Gemma coverage review on the M1

## Historical qualification of the combined Ollama artifact

The M1 has 16 GiB of RAM and an existing Gemma 4 GGUF in Ollama’s model store.
The installed model is Q4_K_M and the model file is 9,608,338,848 bytes. Its
streamed SHA-256 matches the Ollama manifest layer. The read-only Ollama
inventory reported version 0.40.19 with no loaded model. No prompt was sent.

| Artifact | Measured identity |
| --- | --- |
| Ollama Gemma manifest | `c6eb396dbd5992bbe3f5cdb947e8bbc0ee413d7c17e2beaae69f5d569cf982eb` |
| Gemma GGUF | `4c27e0f5b5adf02ac956c7322bd2ee7636fe3f45a8512c9aba5385242cb6e09a` |
| Apple silicon llama.cpp b13171 release archive | `2aabc6be47f7287c30c734c6af2118a765b8e1db17bde84af3a34c134561d84b` |
| Extracted llama-completion | `3c190feb33577352ec6035943d9b2efab868ae3369b0fc73796ea8593bce763c` |

Ollama’s loopback listener does not establish an egress boundary. A trial
sandbox rule using `localhost` allowed wildcard binding and a connection
attempt to the Mac’s LAN address. The numeric loopback rule was rejected by
the sandbox compiler. Hold the shared Ollama route. The existing service and
its configuration stayed as found. [Ollama local configuration](https://docs.ollama.com/faq)

A disposable copy of `llama-completion` passed the published archive hash and
GitHub build attestation. Its version and help ran on the M1 from a clean
working directory under network and write denial. Synthetic canaries verified
that TCP bind and connect, writes, and reading a separate home file were
denied. Only the selected GGUF header was read. No model weights were loaded
into a runtime. The qualification provides no result for memory fit during
inference, output visibility or reviewer quality. [Pinned runner release](https://github.com/ggml-org/llama.cpp/releases/tag/b13171)

## Bound the first reviewer request

The plan in [gemma-review-preflight.mjs](../../tools/local-coordination-pilot/gemma-review-preflight.mjs)
pins the model, runner, prompt and output schema. It asks for one test-coverage
finding on a fixed synthetic example. It sends no tool list or repository
context and limits context, output and elapsed time. Keep raw replies transient.
Admit only the exact structured coverage outcome. The trusted DOSAI adapter
must bind any future outcome to its fresh approved handoff before report
intake. This rehearsal returns a verdict and finding count as data. It grants
no review authority.

Run the source checks with Node 24.18.0:

```sh
node --test tests/coordination/gemma-review-preflight.test.mjs
```

The rehearsal uses injected approval and completion doubles. It checks
approval expiry, Stop, a single attempt, rejected replies and the expected
coverage finding. The read-only probe validates the native dialog and checks the standalone runner version without an inference request.

## First-request gate

The standalone launcher verifies the archived runner and hashes a private
copy-on-write model snapshot once before approval. The worker reads that
snapshot with user home access denied. The launcher then
enforces the network- and write-denied sandbox before running the pinned CLI.
It requires the local M1 console user to start the one-run command from
Terminal. Run it under the shared workload gate. A fresh native dialog shows the
scope and full plan digest. **Deny** is the default. Approval permits one
bounded request for the synthetic fixture. Control-C stops the attempt. After preflight, the launcher checks memory before writing the one-use marker and opening the dialog. It checks memory again immediately before model launch. The approved plan requires at least 70% on the free-memory estimate and kernel pressure level 1.
A denial, timeout, failed containment check, or wrong reply ends it.
There is no retry or provider fallback.

Start with `--probe-only` and the published archive. This mode checks the model
layout and launcher and validates the native dialog binary without displaying it.
Use `--one-native-approved-review` for the one-shot trial only after the
probe and review gates pass. The launcher applies the sandbox to individual
children because macOS rejected a nested sandbox. The trial prints a redacted coverage outcome.
The redacted receipt indicates whether a model launch was attempted. It does not record outcomes in DOSAI or dispatch a second review.

This proof is bounded to the M1. Gmail, the live ledger, account settings and
native-builder gates are outside its execution scope.


## Response capture correction

The first approved M1 attempt remained consumed. The worker process started
and the receipt ended with no admitted report. Platform logs show the sandbox
continuing to deny terminal and filesystem writes. The first receipt did not
capture the worker's exit status or reply length, so it cannot establish
whether the model produced a finding.

The pinned completion runner routes generated text through its generic log
channel. A model-free test against the release's logging library confirmed
that pausing logging suppresses that channel. The launcher now keeps generic
stdout with bounded error verbosity, simple subprocess I/O and colors off.
It still parses only the bounded JSON stdout. Future receipts distinguish an
empty or invalid reply, a fixture mismatch and process failure, with byte
counts and allowlisted exit metadata. They omit raw output and diagnostics.
The corrected plan requires a new one-use stage and fresh native approval.
[Completion output](https://github.com/ggml-org/llama.cpp/blob/b13171/tools/completion/completion.cpp#L637-L659)
and [logger behavior](https://github.com/ggml-org/llama.cpp/blob/b13171/common/log.cpp#L223-L231)

## Tensor layout hold

The later approved attempt, stage `HQ6BGBXr`, exited 1 with zero reply bytes
and 691 stderr bytes. Its original diagnostic text is unavailable. The local
GGUF inventory contained 720 text tensors and 1,411 audio and vision
tensors. On the M1, the pinned standalone loader returned exit 1 on a sparse
fixture with that metadata and tensor inventory. It reported an expected
count of 2,131 and a loaded count of 720. A second sparse fixture with
the text inventory passed the layout check. Both fixtures contained zero
source weight bytes. This establishes incompatibility with the measured
combined artifact. Review quality and live execution remain unverified.
[Pinned tensor count check](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-model-loader.cpp#L1454-L1463)

Plan v2 pins `llama-fit-params` from the same verified archive. The preflight
runs it in the worker sandbox before opening approval or consuming the
one-use marker. The pinned code uses `no_alloc` and `LLAMA_LOAD_MODE_NONE`.
A failed check stops both modes with a redacted message. The completion
version probe also parses the exact reply schema. The revised M1
`--probe-only` rejected the installed artifact with the tensor layout
diagnostic and left the prior receipt and attempt marker intact.
[Pinned fit checker](https://github.com/ggml-org/llama.cpp/blob/b13171/common/fit.cpp#L51-L69)

## Standalone text-only model

Plan v3 pins ggml-org’s standalone `gemma-4-E4B-it-Q4_0.gguf` at
revision `8903cb408c7df39cde2ed15fac397e6d7be92951`. Its measured size and
SHA-256 match the publisher’s `4,590,807,392` bytes and
`a555b900214b477d8880e7832e0b8925e139b0159640036b09fe472b6f2097f2`.
The audio and vision projector is a separate artifact with no role in this
text review. [Published model file](https://huggingface.co/ggml-org/gemma-4-E4B-it-GGUF/blob/8903cb408c7df39cde2ed15fac397e6d7be92951/gemma-4-E4B-it-Q4_0.gguf)

Stage the exact GGUF alongside the pinned runner archive in the private
`/private/tmp/dosai-gemma-pilot.*` directory. The launcher takes the model
only from that directory, hashes its private copy-on-write snapshot, and
denies worker access to the original stage and the macOS home directory.
The worker still runs with network, filesystem write, and fork denials.
Allow space for the GGUF and scratch artifacts. Docker and Ollama are outside
this standalone launcher’s dependencies.

The M1 preflight uses `--probe-only` under the shared workload gate. It
checks the layout and estimates fit without loading tensor data through the
runner. It also validates the native dialog entry point and parses the exact
reply schema. A later inference attempt requires the reviewed source, a
fresh unused stage, the memory gate, and one explicit approval from the
M1 console. Reviewer quality and result intake require separate evidence.

The M1 passed this preflight on December 13, 2026. The shared workload gate
reported 72% and kernel level 1. The preflight reported
`GEMMA_PROBE_ONLY` with plan SHA-256
`e44c88dd4b423f064a719f2352b15c9d1d363d61d2e92ff99ae05a4450c92f0e`,
zero model requests, and successful layout, dialog, and containment checks.
The attempt marker and review receipt were absent afterward. All 12 focused
tests passed with Node 24.18.0 on both Macs.

## Manual dashboard-issued synthetic assignment

Open **Bounded Gemma assignment** in the dashboard and choose **Issue Gemma
assignment**. The native dialog shows the assignment ID and SHA-256 and
defaults to Deny. Issuing an assignment saves the exact fixture and v3
execution plan locally. The dashboard does not start the M1 or send work
over the network.

For a separately authorized M1 run, save the displayed JSON as
`assignment.json` beside the pinned model and runner archive in a fresh
private pilot directory. Stage the reviewed launcher and its source imports
from the same Git candidate. Use `--one-native-approved-assignment` in place
of `--one-native-approved-review` in the locally gated M1 command. Confirm
that the M1 native dialog displays the assignment SHA-256 before approving
the one-use stage. Control-C stops an active local M1 attempt.

Select **Import assigned Gemma receipt** and choose the M1's `result.json`.
The result must be completed and match the current assignment ID, assignment
SHA-256, and execution plan. **Stop Gemma assignment** closes the dashboard's
intake for that assignment. Stopping a dashboard assignment does not send a
signal to a manually launched M1 process.

The dashboard saves one scoped finding with the assignment and the receipt
fingerprint. The receipt is unsigned and the task is a synthetic fixture.
An unbound standalone receipt stays in its separate dashboard panel. The
assigned finding grants no patch-review authority.

## One-use dashboard connection

This pilot moves one synthetic assignment and its unsigned receipt between
the two Macs. Only the operator helper opens SSH. Electron cannot start the
helper, supply a command or target, read keys, or launch inference. The
operator trusts the local account, the existing pinned SSH host and the
reviewed files on both machines. A nonce detects mismatched streams. It
does not attest a model or authenticate a local process running as the user.

1. Verify the same reviewed source on both Macs and the local DOSAI build.
   Use a private M4 DOSAI profile with no open or completed assignment.
   Keep any existing completed record intact. A separate standalone
   fixture result is fine. Verify the dedicated M1 key and known host
   using the established read-only check. Hold on unknown identity,
   denied access or changed pins. Never accept a new host key here.
2. Prepare a fresh, owner-only M1 stage using
   `mktemp -d /private/tmp/dosai-gemma-pilot.XXXXXXXX`. Use its exact path
   as `stage` on both Macs. Verify pinned Node as `$stage/node-24.18.0`,
   the reviewed tree under `$stage/source` and the qualified model and
   archive above. Run the usual probe before allowing inference. Never
   reuse an attempt, relay marker or receipt from another directory.
3. From the reviewed checkout in the M4 console, with `node24` pointing to
   the verified Node 24.18.0 executable, run the foreground pairing helper.
   This starts only a passive mailbox on the M1. The mailbox uses an
   inherited pipe, has no network or fork access and writes only in its stage.

   ```sh
   "$HOME/.local/bin/codex-heavy" "$node24" tools/local-coordination-pilot/pair-gemma-dashboard.mjs "$stage"
   ```

4. Within two minutes open **Gemma synthetic review → Bounded Gemma
   assignment → Send to M1**. Review the ID and fingerprint in the M4
   dialog. Deny sends nothing. Consent queues that assignment for up to
   30 seconds. Only the paired helper may claim it once. The dashboard
   shows the fingerprint while waiting up to five minutes for the receipt.
5. **Hold here for a separately authorized model run.** Only after delivery
   and with the reviewer preflight passed, the local M1 console operator
   can request the native approval below. Compare its SHA-256 to the M4
   display. Deny on mismatch. SSH cannot approve or run this command.

   ```sh
   "$HOME/.local/bin/codex-heavy" "$stage/node-24.18.0" \
     "$stage/source/tools/local-coordination-pilot/run-local-gemma-review.mjs" \
     --one-native-approved-relay "$stage/llama-b13171-bin-macos-arm64.tar.gz"
   ```

6. DOSAI saves one exact matching receipt after clean transport closure and
   displays the finding automatically. Reopen to check its assignment ID.
   **Stop Gemma assignment** closes intake and ends heartbeats. The M1
   observes closure, a stale heartbeat or a stalled heartbeat read (five
   seconds) and requests local cancellation. Check the M1 stage's local
   `result.json` for the matching assignment digest. Under `HELD_OR_STOPPED`,
   `failure.reason` can be `STOP_WORKER_EXIT_CONFIRMED` only after the
   supervisor signals its own no-fork worker and observes both exit and
   stream closure by SIGKILL within three seconds. This is local evidence.
   The dashboard confirms only closed intake. Treat `STOP_UNCONFIRMED`,
   absent evidence or a mismatched digest as requiring an independent
   M1 check. Use Control-C in the original M1 terminal if necessary.
   A hold, loss of contact or uncertain exit never
   authorizes retry. Stop any pending intake before a new stage and approval.

Offline regression coverage uses disposable profiles, simulated consent and
synthetic receipts. The active cancellation case uses an inert sleep
process with the launcher’s supervisor and a disposable SQLite journal.
Run `tests/review/offline-review-roundtrip.test.mjs`
under the workload gate on Apple silicon with pinned Node and `--test`.
Passing those tests does not qualify SSH, native consent or inference.
