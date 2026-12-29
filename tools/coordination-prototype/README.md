# Offline coordination and shared checklist

Open [index.html](index.html) directly in a browser. GPT Codex, Claude Code, and Antigravity Carbon are the three display identities. Use the role menus to swap any two roles before clicking **Run demo**. The lead assigns separate review and testing tasks. Both specialists report progress and return their fixture results automatically. **Session activity** shows all six messages and their senders and recipients. **Stop session** prevents further messages from the current run.

This source-only prototype uses three independent in-memory adapter instances over two fixed fixture tasks. The broker binds roles for the life of a session and admits only three ordered message types per task. The labels represent simulated agents. They do not connect to native clients or identify the models those clients are running. Existing native approval, transport, provider, and builder gates apply to live use.

## Try a saved project on macOS

Run from the repository root with its pinned Electron runtime installed. Use a fresh, private directory under ignored local evidence. Enter only synthetic test data in this prototype.

```sh
mkdir -p evidence
project_dir=$(mktemp -d "$PWD/evidence/coordination-project.XXXXXXXX")
echo "$project_dir"
"$HOME/.local/bin/codex-heavy" "$PWD/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" \
  "$PWD/tools/coordination-prototype/local-app.mjs" "$project_dir"
```

1. Pick the lead and specialists, then choose **Run demo**. The **Shared checklist** shows each assignee's saved note and completion status.
2. Close the window while work is in progress. Relaunch with the same project directory and select **Resume demo**. Completed tasks and prior notes remain saved.
3. Use **Stop session** to end an unfinished project. Stopping is recorded on disk. Start a separate directory for a new demo.

The desktop host uses a private SQLite file, a sandboxed renderer, and a fixed, local IPC bridge. Changes are committed before being displayed. Internal actor handles enforce assignment and update permissions, and per-task revisions reject stale writes without blocking a separate task. Actor handles are for the local test host. A separately approved authenticated adapter is required before a real model can use one. This slice adds no remote listener, automatic Git writes, provider credentials, or live authority.

## Run one managed review offline

Use the same pinned Electron runtime from the repository root. The managed
mode creates a separate `managed-review.sqlite` file in the private directory.
It displays GPT Codex as lead and Claude Code as review specialist. Both roles
use disposable stand-ins that emit the documented CLI response formats.

```sh
mkdir -p evidence
review_dir=$(mktemp -d "$PWD/evidence/managed-review.XXXXXXXX")
echo "$review_dir"
"$HOME/.local/bin/codex-heavy" "$PWD/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" \
  "$PWD/tools/coordination-prototype/local-app.mjs" --managed-review "$review_dir"
```

1. Click **Run review** and **Cancel**. The checklist should remain blank. Click **Run review** again and approve the one synthetic review locally.
2. Look for the assignment arrow to Claude Code and progress back to GPT Codex. The checklist ends with one checked review and “The fixture needs an empty-input check.” Expand **Session activity** to see the three saved events.
3. Relaunch with the same `review_dir` to verify the saved result. The completed review cannot dispatch again.
4. **Stop session** revokes the run and prevents further updates. The fast fixture can finish before a manual click. Use the automated Stop test below for the reproducible late-result race. An interrupted saved review can be closed with Stop. A new run uses a fresh private directory and a new approval.

The supervisor dispatches at most three turns. It publishes the assignment,
observed reviewer launch, and result as committed checklist updates. The final
turn acknowledges the exact finding ID before DOSAI records completion. Only
the validated synthetic data reaches each next turn. The dashboard uses
committed updates without polling in managed mode.

The managed entry point launches fixed, offline stand-ins. Authenticated
Codex and Claude Code require a separately reviewed worker boundary and exact
executor policy. Before a live test, prove credential confinement, prohibited
tool and startup behavior, cancellation, and dedicated subscription-only
accounts with included allowance and paid fallback disabled. Require fresh
local approval of that exact live plan. The native-builder and private-beta
release gates apply independently. See the [pilot contract](../local-coordination-pilot/README.md).

### Mac-only coordination between two processes

Use the managed launch command with `--local-mcp-review` and a fresh private
directory. Approve **Run review** locally. The two stand-ins run as separate
processes and use their own private channels to exchange MCP tool calls with
the DOSAI broker. GPT Codex assigns the review. Claude Code reads its
assignment, reports progress and submits the finding. Both see the committed
checklist. Relaunch with the same directory to read the result from
`local-mcp-review.sqlite`. **Stop session** revokes both process endpoints.

This check runs entirely on macOS. It uses a fixed synthetic review and two
repository-owned clients, with no provider calls or network listener. A
signed-in app needs a separately qualified adapter for its actual execution
location, even when its window is open on the Mac. Live spend verification
and local approval remain required. The [native-builder pair](../../docs/decisions/0018-native-linux-independent-builders.md)
qualifies reproducible Linux guest artifacts independently of this checklist.

### Run a role-based review offline

Use the pinned Electron runtime and a fresh private project directory. Copy
the [example configuration](role-review.example.json) into that directory.
It assigns a lead and a reviewer from the listed fixture profiles.

```sh
mkdir -p evidence
role_review_dir=$(mktemp -d "$PWD/evidence/role-review.XXXXXXXX")
install -m 0600 tools/coordination-prototype/role-review.example.json "$role_review_dir/role-review.json"
"$HOME/.local/bin/codex-heavy" "$PWD/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" \
  "$PWD/tools/coordination-prototype/local-app.mjs" --role-review "$role_review_dir"
```

1. Select **Run review** and approve the named pair in the native dialog.
   The diagram and shared checklist show the saved assignment, progress, and
   result from two fixed local fixture processes.
2. Relaunch with the same directory and configuration to see the result in
   `role-review.sqlite`. Use **Stop** to close an interrupted review. The
   automated Stop test exercises cancellation between progress and result.
3. To swap reviewers, prepare a fresh directory with the command above
   through the file copy. Set `assignments.reviewer` to `reviewer-b` in that
   copy before launching, then approve the new session locally.

The approval plan binds the configuration digest and the reviewed context
catalog digest. Once the lead assigns the task, the reviewer fetches
`live-plan` / `delivery-rules` through `dosai_context_get` before reporting
progress. The broker checks the assigned reviewer and returns just that
section as untrusted text with its source digest. A changed catalog, missing
or changed source, out-of-scope request, or stopped review withholds the text.
Review any catalog update alongside the fixture's scope pin in
[`broker.mjs`](../local-coordination-pilot/broker.mjs).

Expand **Session activity** to see which reviewer requested the section
successfully. DOSAI commits one local receipt per assignment before returning
the section. It records the reviewer, section reference, assignment sequence,
and source and catalog digests. The receipt contains metadata only. It
survives Stop and relaunch and records the broker read, with delivery to the
worker outside its assurance. Repeat reads of the same version share one
receipt.

New role review folders initialize a local receipt table. Earlier projects
remain available for viewing and Stop with their original schema and activity.
Use a fresh folder to start a review with receipts.

#### Test two reviewers in one session

Copy the same example configuration into a fresh private directory. Set
`"version": 2` and use these assignments with the existing profiles:

```json
{
  "lead": "lead-fixture",
  "reviewer": "reviewer-a",
  "coverageReviewer": "reviewer-b"
}
```

Launch with `--role-review` as above. A single local approval names both lanes.
Reviewer A checks the fixture and can fetch `live-plan#delivery-rules`.
Reviewer B checks test coverage and can fetch `security#phase-zero`. Both
reviewers report to the same lead over separate private process channels.
**Session activity** shows one receipt per assignment. Relaunch with the same
directory to read both receipts. The version 2 fixture has its own local
database identity and schema.

#### Check the lead inbox

Use a fresh two-reviewer folder with the configuration above. This pilot
uses local stand-ins and costs $0. It has no model, Gmail or live ledger
connection. The installed Dock app is a separate release.

1. Approve **Run review**. The checklist becomes one **Lead inbox** card
   when both findings are saved. The simulated lead reads them together.
   Both still show as pending. Reading alone never acknowledges a finding.
2. Choose **Confirm receipt of 2 findings** and approve the two listed
   results in one local dialog. The simulated lead reads the pair and
   acknowledges both findings together. Cancel leaves both pending.
3. Quit and reopen the same folder after confirming. Both findings should
   be visible as acknowledged with zero pending. If a saved inbox has one
   finding pending, its individual **Acknowledge** action is available.
   Acknowledgment records receipt only. Execution requires its own approval.
4. To check cancellation, use a new project. Choose **Stop session** with
   findings pending. Reopen it and verify the saved findings remain visible,
   the session stays stopped and acknowledgment is unavailable.

Fresh two-reviewer databases use schema 5. Each result and its delivery row
commit in one SQLite transaction. A delivery binds this session, the configured
team, assignment, context receipt and exact result. Each lead read gets a new
generation. A grouped approval binds the exact delivery IDs and result
digests under one claim and read generation. Both acknowledgments commit in
one transaction. The inbox count changes independently of the six
review events. The local database is trusted storage, with consistency checks
and no remote attestation. Existing databases are never migrated automatically.
Schema 4 inboxes keep their saved findings and Stop control. New sends from
those inboxes are blocked because they lack the transfer record.

#### Recover a held review

- **Delivery unconfirmed** means the app recorded the packet before releasing
  it to the lead, but never committed a matching receipt. The lead may or may
  not have seen it. The hold survives relaunch. Inspect the saved findings,
  then use **Stop session** to close. There is no resend or override.
- **Database busy** means a write failed. Wait for the other writer to
  finish. Check the pending count before approving an available action again.
  The packet receipt records delivery. The separate acknowledgment closes
  the scoped findings and remains saved after disconnect.
- **Stop not saved** means this window has blocked further work, but the
  database is locked. Keep the window open, release the lock and select
  **Retry Stop**. Verify the stopped state before closing. The pending Stop
  notice is local to that window until it is saved.

The offline tests simulate an unavailable M1 and unverified cost. The Gemma
supervisor checks its local route before approval and again before dispatch.
An abort after a launch attempt leaves worker termination unconfirmed. A local
Stop cannot establish that a separate machine has stopped.

#### Resume an interrupted two-reviewer session

In a fresh two-reviewer project started with this version, Resume appears
after an interruption when one review is complete, the other has reported
progress, and both context receipts are saved. Select **Resume review** and
approve the named reviewer and update in the local dialog. A declined
approval leaves the checkpoint available for another decision.

The resumed process reads its original scoped section and appends its result.
The earlier result, assignments, progress, and both receipts stay in place.
In a new project the completed pair appears in the inbox. Resume starts only
the unfinished reviewer. A lead read after Resume requires the separate
acknowledgment approval. Quitting cancels active fixture processes and leaves
the last committed state. Only the specific checkpoint above can resume work.
Only one window can claim the fixture for execution. **Stop** closes the
review permanently. Earlier two-reviewer projects retain their original
view-and-Stop behavior.

A saved review holds when reopened with different configuration bytes, so its
recorded attribution is preserved. The config accepts fixture IDs, display
names, and the two role assignments. Both workers use the same private local
fixture channels and revision checks as the local MCP review. All live client,
spend, and native-builder gates apply independently.

### Codex → Hydrogen offline review

From the repository root, open a dedicated Hydrogen review project.

```sh
mkdir -p evidence
review_dir=$(mktemp -d "$PWD/evidence/hydrogen-review.XXXXXXXX")
"$HOME/.local/bin/codex-heavy" "$PWD/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" \
  "$PWD/tools/coordination-prototype/local-app.mjs" --hydrogen-review "$review_dir"
```

Choose **Run review** and approve the single offline review in the native
dialog. The two nodes show Codex assigning the task and Hydrogen returning
progress and a finding. The checklist saves the result in
`antigravity-review.sqlite`. Relaunch with the same directory to read it back.
**Stop session** rejects late replies. The automated test holds the reviewer
reply so Stop can be tested reliably. This mode uses only stand-ins and
requires zero provider spend. Live use remains separately gated.

### Credential-free client startup check

Use the same Electron command with `--client-check "$review_dir"` in place
of the offline review flag. Use a private directory containing the pinned
Apple Silicon `codex-app-server-aarch64-apple-darwin`, Node 24.18.0 `node`,
and the verified `localharness` member of the Google Antigravity 0.1.24
macOS ARM64 wheel. Verify the wheel SHA-256
`9c359bfa7b752ad3417da1a455a114dca643d02bdea7281e8de8d0d0f44c9cca`
before extracting that member.
[Google SDK wheel provenance](https://pypi.org/project/google-antigravity/0.1.24/#provenance)

**Check connections** asks for native approval of a startup-only check.
The supervisor verifies both executable identities in separate empty profiles.
Codex completes its strict stdio handshake. The supervisor verifies and
reaps the Google harness with empty stdin. The SDK handshake needs an
independently reviewed loopback boundary. **Stop** closes Codex and checks
its exit. A dedicated supervisor pipe carries the sanitized status. The
check also ends automatically after 12 seconds of readiness.
This mode sends zero model requests and creates no project database.

### Antigravity ACP startup check

Use `--client-acp-check "$review_dir"` for the stdio variant. Supply the same
pinned Codex App Server and Node 24.18.0 builds. The third file is `agy`, the
`antigravity` member of the Google CLI 1.5.24 macOS ARM64 archive. Stage that
single file in the private input directory without running the installer.

- [Google CLI release archive](https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/darwin-arm/cli_mac_arm64.tar.gz)
- Archive SHA-512
  `5cb17fd5932e686d715b87eb4a5b901d8d23a3350aad73210f4e1ec8efdce9058a0d2401084598eecfea6bd074b0efac2c5ae874a56ea3552d4af96091197e28`

The supervisor rechecks both workers' executable digests and signatures.
Approve **Check connections** in the native dialog. Antigravity receives
one ACP v1 `initialize` request with empty client capabilities. Both workers
run with networking denied and fresh private profiles. **Stop** closes the
startup check after both workers exit, stdout reaches EOF, and their process
groups are absent. The check also stops automatically after 12 seconds of
readiness.

This verifies the Google client transport and cancellation. Model selection,
authentication, session creation, and inference remain gated. The ACP check
requires no provider credentials and creates no project database.
[Google ACP documentation](https://antigravity.google/docs/cli/acp)

### Signed-out ACP session qualification

From the repository root, use the same pinned CLI and Node builds in the
standalone no-model probe.

```sh
"$HOME/.local/bin/codex-heavy" /usr/bin/python3 -I -B \
  tests/fixtures/coordination/antigravity-acp-session-probe.py "$agy_binary" "$node_binary"
```

The probe uses the dashboard's network-denied profile and sends ACP initialize
and one `session/new` with an empty workspace and no MCP servers. It accepts
only recognized hold outcomes and verifies worker exit, stdout EOF, and scratch
cleanup. Agent callbacks terminate the probe without invoking tools or prompting
for permissions.

On the M4, Antigravity CLI 1.5.24 returned `LOCAL_TRANSPORT_BLOCKED` while
starting an internal TCP language server on localhost. Authentication and
effective signed-in tool access remain unverified. The dashboard's ACP check
remains initialize-only. A later session proof needs a separately reviewed local
transport fence that confines the internal listener and denies provider egress.
[ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup)

### Direct Hydrogen review fixture

The offline API fixture exercises the same synthetic checklist review using the
Gemini Developer API's `gemini-4-hydrogen:generateContent` JSON format. The
request contains one synthetic input, one candidate, a 256-token output limit,
and the existing finding schema. It supplies no tools, grounding, or attachments.
The parser requires the pinned model identifier, one completed text candidate,
and an allowlisted finding. Provider error responses and late results are held.

The fixture runs in process through the existing approval, assignment, progress,
result, and Stop checks. It has no HTTP transport, credential handling, or
dashboard mode. A live variant requires a separately reviewed outbound boundary,
fresh readback of the selected AI Studio project's Free tier and Hydrogen quota,
the Codex spend gate, and explicit local approval. Use only synthetic data with a
Free tier project. Keep the Antigravity ACP session qualification separate.
[Gemini API request format](https://aistudio.google.com/api-reference/generate-content/generate-content) ·
[Hydrogen model and pricing](https://aistudio.google.com/docs/models/gemini-4-hydrogen#pricing)

## Scope of the first real-agent pilot

Use one synthetic project and two confirmed local executor sessions first. Both Codex and Claude Code document local stdio MCP support. That establishes a candidate transport. The pilot still needs to prove identity binding, update delivery from each actual executor, catch-up after a restart, and automatic task pickup in an already-running session. A project path or model-supplied role field cannot grant write authority. Keep the interface limited to reading the shared record, assigning a fixture task as the lead, and saving status or completion as its assignee. Review the adapter contract before configuring either client, then add the third agent after the two-agent path passes. [Codex MCP](https://developers.openai.com/codex/mcp) · [Claude Code MCP](https://code.claude.com/docs/en/mcp)

## Verify

Run the focused tests with Node 24.18.0. The shared workload gate covers their disposable SQLite databases.

```sh
"$HOME/.local/bin/codex-heavy" node --test --test-concurrency=1 tests/coordination/*.test.mjs
```
