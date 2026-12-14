# Local agent connector

The owner approved proceeding with the two-agent pilot. This increment implements its application adapter and verifies it with two offline MCP clients. Live activation still needs an accepted protected launcher and current cost evidence for the exact client sessions.

The broker works against one admitted SQLite fixture project. A trusted host binds one endpoint to Codex as lead and one to Claude Code as review specialist. The lead assigns the fixed review. The specialist can save bounded progress and a result using the last observed task revision. Both can read the same saved state. The second specialist lane remains pending during this two-agent test. Notes use fixture value IDs so the pilot does not persist free-form model output.

The MCP handler consumes one complete message from an injected control endpoint. It supports initialization, ping, and the scoped tool list and calls. A payload field, client name, or project path cannot choose an actor. Rebinding requires a fresh in-process generation. Expiry is rechecked within the write transaction. Stop revokes endpoints and persists the project stop. A process restart restores the checklist, while any later live session must establish fresh approval and endpoint binding.

## Antigravity Hydrogen fixture

The host-only `createAntigravityFixtureReview` entry reuses the managed
checklist and a dedicated fixture database. The local approval plan pins
`gemini-4-hydrogen`, the synthetic input, three fixture turns, and a $0
external cost limit. The Codex stand-in assigns the task, the SDK fixture
reports one allowed finding, and the Codex stand-in acknowledges it.
Only the supervisor applies progress and result updates. Stop cancels the
review wait, revokes the checklist lease, and rejects a late result before
a Codex acknowledgement or a database write.

The Python adapter translates one exact request into the documented SDK
session API. Its source configuration disables tool access, subagents,
and retries. The SDK port returns bounded raw bytes for DOSAI to validate.
The Python test harness supplies the simulated SDK API. The desktop
`--hydrogen-review` mode uses a fixed in-process SDK reply and the existing
Codex stand-in. The native approval dialog labels both as stand-ins.
[Antigravity SDK](https://antigravity.google/docs/sdk/overview/) ·
[SDK tool controls](https://antigravity.google/docs/sdk/tools/) ·
[SDK retry configuration](https://github.com/google-antigravity/antigravity-sdk-python/blob/main/google/antigravity/types.py)

Run the offline checks with Python 3 and Node 24.18.0.

```sh
/usr/bin/python3 -I -B tests/fixtures/coordination/antigravity-sdk-adapter-test.py
"$HOME/.local/bin/codex-heavy" node --test --test-concurrency=1 tests/coordination/antigravity-fixture-review.test.mjs tests/coordination/managed-review.test.mjs tests/coordination/local-agent-connector.test.mjs
```

A live pilot requires separate provider scope approval. Review the exact
SDK and runtime identity, effective tool restrictions, process isolation,
approved egress, and cancellation. Verify Hydrogen free-tier eligibility
for the exact Gemini API project and the Codex spend basis while keeping
billing settings intact. Hold on unknown or metered exposure. Obtain fresh
explicit local approval for one exact run only after those checks pass.
[Gemini API pricing](https://aistudio.google.com/docs/pricing#gemini-4-hydrogen) ·
[Existing one-run decision](../../docs/decisions/0022-one-run-existing-account-coordination-review.md)

Native-builder gates and private-beta release acceptance still apply.

## Included-only Codex launcher fixture

The optional host-only Codex fixture runs the two lead turns of the Hydrogen
review through an injected App Server port. The existing local approval
digest binds the executable, app registration digest, observed app limit,
fixed model and turns, Hydrogen reviewer, and zero external cost ceiling.
The same evidence must pass before a prompt appears, after approval, and
before and after each Codex turn. It expires after 60 seconds. A positive
app limit below 100% blocks purchased credit use on the documented personal
plan route. Remaining included usage comes from a separate observation.
None of these observations reserves allowance. Exhaustion, uncertain
availability, identity changes, inconsistent replies, and Stop end the run
without retry, provider fallback, or credit or reset requests.
[App usage controls](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)

The binary pin is OpenAI's standalone Codex App Server 0.172.0 for Apple
Silicon. On 2026-11-24 the downloaded release archive matched GitHub's
published SHA-256. The named Mach-O member was measured and passed strict
macOS signature verification against the Apple chain and OpenAI team ID
`2DC432GLL2`. The pin records both hashes. The measurement did not install or
execute the binary. The proposed model is `gpt-6.2-sol`, which OpenAI uses in
the plan-sharing examples. Account-specific model availability remains a
preflight requirement.
[OpenAI release assets](https://github.com/openai/codex/releases/expanded_assets/rust-v0.172.0) ·
[App Server configuration](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) ·
[Plan-sharing model discovery](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)

The stdio adapter implements the pinned App Server JSON-RPC exchange over
supplied streams. The fixture supplies a fresh in-memory channel for each
Codex turn. The adapter initializes the connection and checks the returned
ephemeral thread, model, provider, approval policy, sandbox and instruction
sources before sending a fixed synthetic turn. It requests no execution
environment and carries only the bounded terminal reply forward. An
unexpected server request, tool item, retry, or scoped ID closes the channel.
Stop closes both streams and discards a late reply. These checks exercise
wire behavior and the review broker. A real process and teardown boundary
still need qualification.
[App Server protocol at the pinned tag](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server-protocol/src/protocol/v2/thread.rs)

The adapter takes already-owned streams. It grants no process launch,
credential access, provider call, or change to the desktop Run button.
Before activation, review the exact installed executable and the isolated
credential and process boundary, including verified egress, effective tool
denial, and cleanup. Confirm the exact DOSAI app registration and provider
credit controls, included availability, and the selected Hydrogen test
project's remaining quota. The existing Codex/Claude account exception does
not authorize this route. Any later one-run dispatch also requires the
accepted provider scope and fresh local approval bound to the reviewed plan.

Run the source-only integration tests under the shared Mac workload gate
with Node 24.18.0.

```sh
"$HOME/.local/bin/codex-heavy" node --test --test-concurrency=1 tests/coordination/included-codex-launcher.test.mjs tests/coordination/codex-app-server-stdio.test.mjs
```

### Codex lead and local Gemma reviewer

**On request, offline only.** `codex-gemma-fixture.mjs` connects two
in-memory App Server turns to one bounded Gemma coverage review. A DOSAI
supervisor explicitly requests the acknowledgment when the finding is
saved. Opening a project starts nothing. This tests neither an idle desktop
chat receiving a notification nor an installed app controlling another Mac.
There is no live entrypoint, model process, network transport or Dock change.

Run with Node 24.18.0 on the Mac from the repository root. The tests use
temporary private SQLite journals, simulated approvals and fake clients.

```sh
"$HOME/.local/bin/codex-heavy" /usr/bin/sandbox-exec -p '(version 1) (allow default) (deny network*)' \
  node --test --test-concurrency=1 tests/coordination/codex-app-server-stdio.test.mjs \
  tests/coordination/included-codex-launcher.test.mjs tests/coordination/gemma-review-preflight.test.mjs
```

1. Check the pinned lead identity, included-only observation, remaining
   allowance and zero-cost local worker. The first approval binds two
   lead turns, one reviewer turn, the assignment and the only permitted
   acknowledgment. The lead sees the fixture name and assignment digest.
2. Require a separate approval for Gemma's exact assignment. Send only the
   fixed synthetic example. Check the returned assignment ID, digest and
   bounded finding against the pinned plan. Save the finding before release
   to the lead. The host supplies the assignment envelope. This check
   establishes correlation, with no claim of remote authentication.
3. Recheck the approved evidence before each lead turn, including after
   thread setup. The lead receives the fixed finding description and scoped
   digests. Only an exact result acknowledgment closes the handoff. It
   grants no permission to fix code or start another task.
4. Check that reopening shows the same assignment, finding and state.
   A pending or ambiguous exchange stays on hold without automatic retry.
   Stop closes owned lead streams, signals cancellation and fences late
   replies. It cannot confirm that a separate worker has exited.

The signed-out startup check below is independent of these simulated turns.
Live use remains blocked pending account-specific identity and included-only
spend proof, a qualified worker channel, verified cancellation and fresh
local consent. The existing native-builder and release gates still apply.

### Signed-out Codex inbox and Gemma artifact diagnostic

Use this before considering a model test. It opens a disposable, idle
App Server thread, with the pinned binary, empty profile, strict policy
checks and network denial from the startup proof below. There is no
`turn/start`, provider login, Gemma launch or change to the Dock app.

**Offline regression checks** use Node 24.18.0 and system Python. The Node
test checks the worker pins against the Gemma plan and runs the Python
protocol suite with no SSH or model files.

```sh
"$HOME/.local/bin/codex-heavy" /usr/bin/sandbox-exec -p '(version 1) (allow default) (deny network*)' \
  node --test --test-concurrency=1 tests/coordination/codex-gemma-inbox.test.mjs
```

**Local transport only** uses the verified binary paths described below.

```sh
"$HOME/.local/bin/codex-heavy" /usr/bin/python3 -I -B \
  tools/local-coordination-pilot/codex-gemma-inbox-probe.py \
  --local-only "$app_server_binary" "$node_binary"
```

**Two-Mac operator check** uses the same command with `--echo-only` under
a trusted supervisor with dedicated pipes. The operator owns the existing
host-verified SSH connection. Neither probe accepts SSH options, opens a
listener or has access to a provider credential. Never pipe an agent's
output into a shell.

1. On the M4 wait for the single diagnostic line. Validate the exact
   `DOSAI_GEMMA_ARTIFACT_PROBE_V1` prefix, pinned plan and fresh 64-character
   lowercase hex challenge. This line cannot serve as a dashboard assignment.
2. Verify the intended M1 Mac mini and run the reviewed
   `gemma-artifact-probe.py --measure-only "$private_stage"` with isolated
   system Python under its own Mac workload gate. Deny network, home reads,
   writes and child creation. Limit pilot data reads to the two pinned files.
   Send the diagnostic line once and close input. The checker measures the
   model and archive in place. It never extracts them or uses a launch ticket.
3. Forward only a successful checker's single exact response and close the
   M4 input. A clean close without bytes means Stop (exit 2). A partial,
   mismatched, late, replayed or extra reply holds the check. On transport
   failure discard the response. Do not infer remote exit from local Stop.
4. The M4 rechecks scope and sends a locally constructed diagnostic tag via
   [thread/inject_items](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server-protocol/src/protocol/v2/thread.rs).
   It checks the same thread's metadata again and requires clean EOF,
   process exit, group absence and private profile removal.

**Interpretation.** The digest correlates data. An echo can be fabricated
by a peer and supplies no authentication or launch authority. RPC acceptance
and metadata readback establish transport only. They cannot prove a model
saw the tag, woke up, returned a finding or has included usage. Require
separate authenticated delivery, local approval, spend and cancellation
evidence before any live use. Keep the disposable-login experiment on hold.

### Pinned App Server startup proof

The local startup probe copies the pinned Apple Silicon App Server and Node
canary into an owner-only temporary directory. It rechecks the measurements
and verifies the App Server's Apple signature before execution. The proof
requires an empty profile and passes a fixed environment without credentials.
It uses the same default-deny policy for the canary and the App Server.
The bootstrap rules allow opening the root directory itself for the macOS
loader and reading the single `hw.pagesize_compat` value for Node's allocator.
Files below the root directory still require their own allowlist rules.
Before starting App Server, the canary must be denied an outside file read
and write, a subprocess launch, and an outbound loopback connection. The
probe opens no listener.

The supervisor sends only `initialize` and `initialized`. It checks the
owned process identity before requesting termination, reaps the direct child,
and checks that the new process group is absent. The receipt follows temporary
directory cleanup. A startup timeout, canary failure, or uncertain cleanup
holds the proof. Process-group readback and the fork canary are bounded
startup evidence. They do not qualify the independent P3 containment or
watchdog gates.

Use the executable member from the pinned release archive, with the published
archive hash verified before extraction. Set `app_server_binary` and
`node_binary` to the canonical paths of the extracted App Server and pinned
Node 24.18.0 executables. This signed-out proof does not use a saved profile.

```sh
"$HOME/.local/bin/codex-heavy" /usr/bin/python3 -I -B \
  tools/local-coordination-pilot/startup-only-launcher.py \
  --app-server-startup "$app_server_binary" "$node_binary"
```

A pass reports `STARTUP_ONLY`, zero inference requests, and
`live_launch_permitted: false`. This receipt covers the stdio connection and
cleanup. App Server can initialize that connection after falling back to
defaults.

Run the separate strict probe before evaluating an authenticated session.
It reuses the disposable managed-policy probe profile. This adds only the
two `cfprefsd` lookups and the scoped read of `apple.cfprefs.` shared memory
described below. Ordinary preference reads and writes stay denied. The
probe checks for managed policy before and after launch, runs the same
network, file and subprocess canaries, and requires `configRequirements/read`
to report no managed requirements. It sends no thread or turn requests.

```sh
"$HOME/.local/bin/codex-heavy" /usr/bin/python3 -I -B \
  tools/local-coordination-pilot/startup-only-launcher.py \
  --app-server-strict-startup "$app_server_binary" "$node_binary"
```

The base sandbox cannot synchronize macOS managed preferences. The strict
probe still rejects configuration warnings, unexpected replies, and trailing
messages through shutdown. A pass reports an empty-profile startup proof.
[Pinned App Server configuration loading](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server/src/lib.rs)

Even a `STRICT_STARTUP_ONLY` receipt leaves the effective thread settings,
signed-in credential boundary, provider egress, spend verification, and local
approval to be checked separately.

#### M4 managed-policy qualification

A disposable M4 probe qualified a candidate launch profile without changing
the launcher policy. The profile used global lookups for
`com.apple.cfprefsd.agent` and `com.apple.cfprefsd.daemon`, plus
`ipc-posix-shm-read-data` limited to the `apple.cfprefs.` namespace.
It explicitly denied ordinary preference reads and writes. The baseline,
either lookup alone with shared-memory access, and both lookups with only
shared-memory metadata access failed to synchronize a synthetic domain.
The candidate with both lookups and data reads succeeded.

The candidate denied the outside file, subprocess and loopback canaries.
Policy queries reported denial for a Keychain service lookup and for synthetic
preference reads and writes. Apple's preferences client could read a known
value from a disposable file in the control and was denied that same read
under the candidate. The fixture file was unchanged.

The signed pinned App Server passed strict startup and opened one empty
ephemeral thread under the candidate. Readback confirmed the requested
provider and model, read-only sandbox, disabled network access, no approval
prompts and no instruction sources. The supervisor reaped the App Server and
removed the temporary profile. The probe sent zero model requests.

This result covers an empty profile on the tested M4. Qualification of the
candidate for signed-in use requires review of the shared-memory boundary,
evidence that a forced test policy is honored in an isolated context, and
credential isolation and cleanup checks. Live admission requires verified
provider spend evidence and fresh local approval.
[Apple preferences sandbox observations](https://github.com/microsoft/mxc/issues/1802) ·
[Pinned Codex managed-preferences loader](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/config/src/loader/macos.rs)

#### Forced policy rehearsal fixture

The fixture emits a removable, user-scoped Mac test profile. Its one forced
value is `allowed_approval_policies = ["never"]` in
`com.openai.codex:requirements_toml_base64`. This constrains the vendor
thread setting during an empty-thread test. DOSAI approval remains required
for live work.
[Apple managed preferences](https://developer.apple.com/documentation/devicemanagement/managedpreferences) ·
[Codex managed configuration](https://learn.chatgpt.com/docs/enterprise/managed-configuration)

Run the offline checks and emit the unsigned fixture bytes for review.

```sh
/usr/bin/python3 -I -B tests/fixtures/coordination/m4-managed-policy-fixture-test.py
/usr/bin/python3 -I -B tools/local-coordination-pilot/m4-managed-policy-fixture.py --emit-profile
```

The physical rehearsal needs separate authorization for the exact profile
and an isolated, disposable Mac login. Use the same pinned App Server and
reviewed network-denied launch context throughout. Use strict configuration,
empty provider profiles and only `initialize`, `initialized`,
`configRequirements/read` and empty `thread/start` requests. Read only
the expected approval constraint and effective thread settings.

Use this credential-free control before installation and after removal,
with the pinned binary paths from the startup proof. It checks for
system policy files and forced preference markers before and after the run.
It returns `NO_MANAGED_POLICY_BASELINE` only when the empty thread reads
back the requested setting and the owned process and temporary profile
have been cleaned up.

```sh
"$HOME/.local/bin/codex-heavy" /usr/bin/python3 -I -B \
  tools/local-coordination-pilot/startup-only-launcher.py \
  --app-server-policy-baseline "$app_server_binary" "$node_binary"
```

Verify the test profile's absence in the disposable login separately.
The control holds while a forced policy is active.

| Stage | Required observation |
| --- | --- |
| Before installation | Fixture identity absent, forced key absent and no approval constraint. An empty read-only ephemeral thread requested with `on-request` reads back that policy. Stop on existing managed policy or a profile identity collision. |
| While installed | Exact user-scoped payload readback and forced-key marker. The App Server reports `allowedApprovalPolicies` as `["never"]`. An empty thread requested with `never` reads back that policy. With the same settings and a request for `on-request`, require a rejection attributable to the managed constraint or effective readback of `never`. An unrelated error is a hold. |
| After removal | The exact test profile and forced marker are absent. A fresh strict App Server reports the original approval state and the empty `on-request` control works again. Confirm the original sandbox canaries, absence of owned process groups and temporary profiles, and zero provider requests. |

If a check fails after installation, stop the owned process and remove only
the reviewed fixture. Verify removal before releasing the test context, and
hold on uncertain cleanup. The fixture validator checks synthetic observations
only. Collect and review the actual macOS and App Server observations before
relying on the result. Sign-in, $0 evidence and local approval follow the
physical proof.
[Pinned App Server configuration protocol](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server-protocol/src/protocol/v2/config.rs)

## DOSAI-managed review

The [local dashboard](../coordination-prototype/README.md#run-one-managed-review-offline)
offers a one-review fixture run. The supervisor selects the roles and project,
requests native approval, and dispatches up to three turns without polling or
retries.

| Turn | Accepted output | Saved effect |
| --- | --- | --- |
| Codex assigns | The fixed synthetic review ID | One assignment from lead to reviewer |
| Claude Code reviews | One allowlisted finding ID | Progress when the supervisor observes the worker start |
| Codex receives | The exact finding ID returned by the reviewer | The result from reviewer to lead and one completed checklist item |

The turn adapter consumes bounded Codex JSONL and Claude Code structured JSON.
It admits a closed result schema, discards process output after validation, and
passes only fixed fixture fields or the finding ID into the next turn. A native
approval request shows the fixture scope, $0 cost, and plan fingerprint. The
review uses a new, local one-task database identity. A completed, stopped, or
interrupted project cannot redispatch.

Stop aborts the owned fixture worker and revokes the broker before any late
result can schedule another turn or advance the persisted checklist. The
offline proof does not establish native-provider process isolation or durable
cross-provider transport. See the [Codex JSON output format](https://learn.chatgpt.com/docs/non-interactive-mode#make-output-machine-readable)
and [Claude Code structured output format](https://code.claude.com/docs/en/headless#get-structured-output).

### Native worker preflight

The merged offline review flow remains the entry point. The next live-candidate
check is to verify the effective tool catalog and process boundary on the exact
installed binaries. Version output, help text, and Codex feature rows provide
limited offline evidence. This preflight has no launcher or approval interface.

In the earlier M4 check, Codex `0.169.0-alpha.11.1` in an empty profile reported
`shell_tool` off and `unified_exec` on after explicit disable requests.
The current metadata preflight checks the published standalone
`0.174.0-alpha.17` executable. The earlier feature listing leaves the new
pin's effective command tool surface unresolved. Claude Code
`2.1.314` advertises restricted mode, safe mode, an empty built-in tool list,
and strict MCP configuration. Restricted mode still admits managed settings.
Verify the effective configuration before a model request. [Codex CLI
reference](https://learn.chatgpt.com/docs/cli/reference) · [Claude Code CLI
reference](https://code.claude.com/docs/en/cli-reference)

Use absolute paths to the native binaries and disposable, empty profile and
working directories for metadata capture. Create `$probe_dir/codex` before
probing and use a separate empty `CLAUDE_CONFIG_DIR` for Claude Code. Use only `--version`, Codex
`exec --help`, Claude Code `--help`, and the Codex feature listing below.
Record each binary's SHA-256 with `shasum -a 256`. Never read the provider's
auth files or use the signed-in home for this probe.

```sh
/usr/bin/env -i HOME="$probe_dir" CODEX_HOME="$probe_dir/codex" PATH=/usr/bin:/bin \
  "$codex_binary" --disable shell_tool --disable unified_exec --disable unified_exec_tty \
  --disable hooks --disable plugins --disable apps --disable multi_agent \
  -c 'web_search="disabled"' -c 'mcp_servers={}' features list
```

Provide a strict ASCII JSON object with `codex` and `claude` observations to
`node tools/local-coordination-pilot/native-review-preflight.mjs` on stdin.
Encode Unicode in help output as JSON escapes.
Both records contain `version`, `sha256` and `help` strings. The Codex record
also contains the `features` string from the command above. The report emits
sanitized findings and returns status `HOLD` (exit 2) even when all reported
settings match. Malformed observations exit 1.

Before connecting clients, require reviewed evidence of the exact per-turn tool
surface, startup configuration, process isolation and cancellation. Then verify
included-only usage for the exact accounts and obtain fresh local approval.
Native-builder admission remains separate. This source adds neither a live
route nor a desktop MCP dependency.

### Check the offline request and cancellation

The separate request/catalog fixture retains its original Codex
`0.169.0-alpha.11.1` pin. Its evidence applies to that binary. On Apple
silicon, pass the original CLI, pinned Claude Code, and Node 24.18.0 macOS
arm64 executable as absolute paths.

```sh
/usr/bin/python3 -I -B tests/fixtures/coordination/offline-native-cli-probe.py \
  "$catalog_fixture_codex_binary" "$claude_binary" "$node_binary"
```

The manual catalog test uses a temporary loopback listener with no upstream or
model response. It checks allowed loopback access and denies another loopback port,
reads and writes to a synthetic sibling, and a subprocess launch before either
client probe. Each pinned client runs with an empty environment except for
fixture settings, a private home, and a bounded first request. The report
retains tool names, process exit and connection closure. Request contents,
headers, stdout and stderr are discarded.

On the M4, the inspected Codex request with the GPT-5.2 configuration advertised
`request_user_input` only after the optional image and goal tools were disabled.
Claude Code advertised an empty tools array. Both direct CLI processes exited
after cancellation while the sink held the request, and both connections closed.
The reported `unified_exec` flag from metadata did not correspond to an
advertised command tool in this request. These observations apply to the pinned
builds and profiles for the first request only.

Run the remaining Codex tool denial check with the same pinned binaries.

```sh
/usr/bin/python3 -I -B tests/fixtures/coordination/offline-native-cli-probe.py \
  --input-denial "$codex_binary" "$node_binary"
```

The loopback fixture supplies one synthetic `request_user_input` call and
holds the headless CLI to its Default mode. The observed tool result states
that the request is unavailable in Default mode. The fixture verifies that
result without providing a user answer and closes the continuation with an
error. A separate managed-review regression verifies that a worker input
request never triggers a second approval callback, writes an assignment or
starts the specialist, even when followed by an otherwise valid assignment.

The temporary sandbox is a test fence. P3 containment and whole-capsule cleanup
still require the accepted backend and its own evidence. Live use still needs
equivalence of the reviewed worker settings in subscription mode, verified
included-only usage and fresh local approval.

## Desktop MCP proof and activation boundary

- The two installed native CLI binaries can be checked using their local version commands. A local binary is neither evidence of the agent executor's location nor a successful MCP connection.
- Use a dedicated control endpoint that meets [ADR 0006](../../docs/decisions/0006-authenticated-packet-transport.md). The application handler here assumes that its caller has already authenticated and authorized the peer. Native client stdout, an editable MCP command or a shared macOS UID cannot supply that proof. The test harness injects endpoints. It does not open sockets or configure either client.
- For the exact approved synthetic project, independently verify the trusted launcher, peer process identity, bounded lifetime and revocation, and current provider terms for zero-cost use. The proposed [pilot scope](../../docs/proposals/local-coordination-pilot-v1.md) describes the live acceptance sequence. Treat reported MCP support as feasibility until the actual client sessions prove automatic task pickup, receipt and reconnect.

### Protected signed-out startup binding

On Apple silicon, use the pinned Node 24.18.0 executable and the two pinned
client paths from the startup checks. The supervisor creates a separate
private socket for each launcher-owned adapter. The Codex App Server
adapter uses strict startup with no configured MCP servers. The Claude Code
adapter uses the signed-out control probe and its empty SDK catalog.

```sh
"$HOME/.local/bin/codex-heavy" "$node_binary" \
  tools/local-coordination-pilot/protected-startup-bridge.mjs \
  "$app_server_binary" "$claude_binary"
```

Each adapter checks the owned executable and process group while its client
is still running. It proves readiness on the separate inherited socket with
a fresh, role-scoped HMAC challenge. The supervisor picks the role, opens a
zero-tool broker lease, and closes it before acknowledging readiness. The
adapter then rechecks ownership and stops the client. The receipt requires
clean channel EOF, process teardown, and zero events in the disposable
broker project. The vendor processes inherit no broker socket and their
output supplies no role, authority, or broker messages.

`PROTECTED_SIGNED_OUT_STARTUP` covers only this one-shot enrollment check.
The test exposes zero DOSAI tools and uses no credential, listener, provider
request, or production integration. Signed-in policy, provider spend, local
approval, durable packet delivery and the native-builder gates require their
own evidence. The existing protected transport drafts stay separate.

The [offline signed-in policy proposal](../../docs/proposals/protected-bridge-signed-in-policy-v1.md)
rehearses the next evidence sequence using synthetic observations. It checks
credential isolation, effective policy, role binding, and Stop. The rehearsal
issues no vendor controls and grants no authenticated launch authority.

## Offline verification

Use Node 24.18.0. The suite opens disposable SQLite projects under the Mac workload gate.

```sh
"$HOME/.local/bin/codex-heavy" node --test --test-concurrency=1 tests/coordination/*.test.mjs
```

This source increment requires no backend migration, deployment, secret configuration, Lovable action or change to native-builder admission.

## Startup-only check for existing subscriptions

This standalone operator probe rehearses the account boundary of
[ADR 0022](../../docs/decisions/0022-one-run-existing-account-coordination-review.md).
It has no dashboard integration, spend approval, prompt input, model turn, or
provider transport. It pins the native binaries, denies network and Mach
service lookup, excludes ordinary profile and workspace data, and accepts only
fixed startup metadata over stdio. It checks cached authentication with each
native status command before the startup handshake. It checks both executable paths again after
readiness, then stops the owned processes. Only status labels leave the probe.

### Offline rehearsal

On the M4, use the canonical paths of the published standalone Codex
`0.174.0-alpha.17`, Claude Code `2.1.314`, and Node `24.18.0` binaries.
Name the staged standalone executable `codex`. Its digest comes from the
[isolated credential-file proposal](../../docs/proposals/isolated-vendor-credential-files-v1.md).
A different binary holds the probe until its digest is reviewed.

```sh
/usr/bin/python3 -I -B tests/fixtures/coordination/startup-only-launcher-test.py
"$HOME/.local/bin/codex-heavy" /usr/bin/python3 -I -B \
  tools/local-coordination-pilot/startup-only-launcher.py \
  --rehearse "$codex_binary" "$claude_binary" "$node_binary"
```

The rehearsal requires two `SIGNED_OUT` results with `startup_cancelled` true.
An unexpected cached account stops its probe before starting the control session.
Claude Code 2.1.314 enumerates time zones before sending its first control
frame. Its stream fence allows read access to the single public Apple ICU
time-zone file, resolved from `/private/var/db/timezone/icutz/icutz44l.dat`.
The probe holds if the file is missing, outside the expected versioned
directory, or writable by the local account. The network, subprocess, and
Keychain denials apply throughout. The startup timeout stays at five seconds.
The macOS test fence is limited to this startup proof. It grants no native
builder, P3 capsule, or live subscription worker authority.

### Empty Claude MCP catalog

With the same pinned Claude and Node paths, use the separate signed-out
control probe. It checks one in-process fixture MCP server with an empty tool
catalog under the existing network, subprocess and Keychain fence.

```sh
"$HOME/.local/bin/codex-heavy" /usr/bin/python3 -I -B \
  tools/local-coordination-pilot/startup-only-launcher.py \
  --claude-mcp-startup "$claude_binary" "$node_binary"
```

The pinned client may send one `ui_invalidate` notification for `ui.render`
before acknowledging initialization. The probe checks the exact shape and
discards it. It serves only MCP initialization and an empty tool listing,
then reads connection status after discovery. A short, bounded status read
window accounts for the client publishing discovery asynchronously. Replayed
control requests, unexpected servers, tool calls and trailing messages hold
the check. This probe establishes signed-out startup and cleanup without
adding a broker binding, credential access, or live authority.

### Signed-in startup check

The [isolated vendor credential-file proposal](../../docs/proposals/isolated-vendor-credential-files-v1.md)
records the proposed Codex CLI pin, Claude file-fallback dependency, and
metadata checks that must pass before a protected signed-in proof.

After source review, the owner creates a new isolated profile and authenticates
directly through the stock vendor clients. Use the existing ADR 0022
subscriptions and a separate browser profile. Keep billing settings as
configured. Run the sign-in commands only from the associated empty working
directory.

```sh
qa_profile="$(/usr/bin/python3 -I -B tools/local-coordination-pilot/startup-only-launcher.py --prepare)"
printf '%s\n' "$qa_profile"
(
  cd "$qa_profile/codex/work" &&
  /usr/bin/env -i HOME="$qa_profile/codex" CODEX_HOME="$qa_profile/codex/config" \
    TMPDIR="$qa_profile/codex/tmp" PATH=/usr/bin:/bin \
    "$codex_binary" -c 'forced_login_method="chatgpt"' \
      -c 'cli_auth_credentials_store="file"' login
)
(
  cd "$qa_profile/claude/work" &&
  /usr/bin/env -i HOME="$qa_profile/claude" CLAUDE_CONFIG_DIR="$qa_profile/claude/config" \
    TMPDIR="$qa_profile/claude/tmp" PATH=/usr/bin:/bin \
    "$claude_binary" --safe-mode auth login --claudeai
)
```

Claude Code normally uses macOS Keychain. The probe supports only a
vendor-created, owner-only file cache within the isolated profile. A
Keychain-only sign-in remains on hold until a scoped credential boundary is
reviewed. Keep the shared Keychain and credentials untouched. Share only the
profile path and sanitized receipt, never login links, codes, or file contents.
[Claude Code credential storage](https://code.claude.com/docs/en/authentication#credential-management)

```sh
/usr/bin/python3 -I -B tools/local-coordination-pilot/startup-only-launcher.py \
  --check "$qa_profile" "$codex_binary" "$claude_binary" "$node_binary"
```

A signed-in pass requires `CHATGPT`, `CLAUDE_SUBSCRIPTION`, successful
cancellation, zero inference requests, and `live_launch_permitted` false.
The launcher requires both owner-only files before starting either client.
It rechecks file metadata before each client starts and after cancellation.
A missing, replaced, or modified file holds the check. File origin needs
separate evidence from the stock vendor sign-in flow. The
`CACHED_AUTH_STARTUP_ONLY` receipt covers local startup authentication mode.
The exact signed-in runtime tool surface, provider egress, spend, and explicit
local approval still gate a live review.
