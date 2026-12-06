# Offline signed-in policy checks for the protected bridge

**Status** — Source-only rehearsal. Authenticated execution is held.

**Baseline** — PR #147 merge `b37354b4429f66b8334089efadc4f6a828075118`.
It binds the pinned Codex App Server to lead and Claude Code 2.1.314 to
reviewer using disposable signed-out profiles and zero broker tools.

## Admission checks

1. Review the exact pair of executable pins, launcher, sandbox policy,
   startup exchanges, and rollback for this proof. Record the policy source
   and digest. Keep the two identities separate by role, isolated profile,
   live process, and inherited adapter channel. Use a fresh supervisor attempt.
2. Prove the local boundary with synthetic controls before any sign-in. Show
   that the fixture is readable in the control and denied from the worker.
   Check ordinary home, sibling profile, Keychain routes, child execution,
   and networking including loopback. Require the client to have zero broker
   descriptors. Keep the supervisor out of credential contents.
3. Once credential custody and the exact local session are separately
   approved under [ADR 0022](../decisions/0022-one-run-existing-account-coordination-review.md),
   the owner uses the stock vendor login in an admitted isolated profile.
   Verify vendor-created file storage by metadata only. It must remain
   owner-only, regular, single-linked, and stable at admission and readback.
   A missing or changed file, custom credential relay, ordinary profile, or
   fallback account path holds the check.

The startup bridge stays signed out until these conditions are met. The
current installed Codex CLI differs from the existing signed-in probe's pin,
and the pinned Claude client's vendor-created login file has not been
qualified under full Keychain denial. Vendor documentation describes a macOS
file fallback. That documentation alone supplies no evidence for this pinned
Claude version or approved profile. [Claude credential storage](https://code.claude.com/docs/en/authentication#credential-management)

## Proposed no-inference readback

These are control exchanges to review for a later offline adapter. The
rehearsal validates sanitized fixture observations and issues zero RPCs.

| Client | Observations to require |
| --- | --- |
| **Codex App Server** | Strict initialization at the pinned process and isolated profile. Cached ChatGPT authentication with refresh disabled. Candidate `account/read` uses `refreshToken: false`. `configRequirements/read` must match the reviewed policy and `config/read` with `includeLayers: false` must confirm approvals `never`, a read-only sandbox, and an empty MCP server configuration. Reject configuration warnings, policy drift, fallback auth, and unexpected controls. |
| **Claude Code** | Approved file-backed vendor subscription in the isolated profile. `auth status` must yield the sanitized subscription label under full Keychain and network denial. Keep the reviewed restricted, safe, strict MCP, no-permission-prompts and empty built-in tool settings. Complete initialization with the empty synthetic SDK catalog and confirm a single connected server with zero tools using `mcp_status`. Reject extra servers, permission requests, and unexpected frames. |

Codex can require workspace discovery even when proactive token refresh is
disabled. If account or effective policy readback requires provider access,
the check holds under complete network denial. A separate stock CLI status
check can describe cached login mode. It cannot prove the protected App
Server used that same session. `account/read` and `config/read` may contain
private fields. A later adapter needs a reviewed local reduction to the fixed
status labels before a response can cross the launcher boundary. No raw vendor
output, paths, personal identifiers, or credential material enter broker
messages or evidence. [Pinned App Server account and routing behavior](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server/README.md#account-identity) · [Pinned readback protocol](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server-protocol/src/protocol/v2/config.rs)

## Binding, Stop, and review outcome

Bind each observation to the supervisor-selected role, executable, isolated
profile, process, policy digest, and inherited channel. Any changed identity
or out-of-order observation ends the proof. Only the adapter's authenticated
proof may open the matching zero-tool lease. Revoke it before acknowledgement,
reject late or replayed proof bytes, and require clean EOF, absence of the
owned process group, zero broker events, and zero model requests. Retain only
the sanitized receipt.

Run the source rehearsal using the pinned Node 24.18.0 executable.

```sh
"$node_binary" --test tests/coordination/signed-in-policy-rehearsal.test.mjs
```

`COMPLETE` describes the synthetic evidence sequence. The returned status
stays `HOLD`. The module accepts only synthetic evidence and supplies no
authenticated or live authority. Signed-in effective tool access, any
provider egress, spend verification, explicit local approval, and the
native-builder and P5/P10 gates remain separate. PRs #52 and #53 remain
outside this change.
