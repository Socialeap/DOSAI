# One local Gemma coverage review on the M1

## Read-only qualification on December 13, 2026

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
and launcher and validates the native dialog binary without displaying it.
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
