# Proposed boundary for one direct Hydrogen review

Status: offline validation. This proposal requires owner review before a
network or credential handler is implemented. ADR 0002 governs approval and
grant consumption. ADR 0003 governs isolation and cancellation.

## Exact operation

The worker receives the existing synthetic empty-input review. The outbound
request uses HTTPS POST on the default TLS port of
`generativelanguage.googleapis.com` and the exact path
`/v1beta/models/gemini-4-hydrogen:generateContent`. Bind the full request
body to the approved plan. The body contains the fixed fixture, one
candidate, the finding schema, and the existing token cap. Reject URL,
model, query, body, or method changes. The broker must verify TLS and deny
redirects, proxy inheritance, and paid or provider fallback.
[Gemini API request reference](https://aistudio.google.com/api-reference/generate-content/generate-content)

## Credential and spend prerequisites

Use an owner-controlled credential broker with an opaque reference to the
selected Journal AI test project's Gemini API key. Resolve project ownership
and the key's current API restriction through trusted provider metadata. The
approved scope must restrict the key to the Gemini API and bind its resource
identity to that exact project. Keep the key and request header inside the
reviewed broker and outside the renderer, agent processes, environment,
command arguments, approval plan, and evidence. Scope digests are identifiers
for verified metadata. They grant zero credential access.
[Google Cloud API key restrictions](https://docs.cloud.google.com/api-keys/docs/add-restrictions-api-keys)

Immediately before use, verify the project is still unbilled Free tier with
quota for the exact Hydrogen request. Separately verify that the intended
Codex session has included allowance and cannot fall back to paid credits.
Unknown, stale, or changed evidence holds the run. Keep the account settings
as configured. Use synthetic inputs for the Free tier proof.
[Hydrogen pricing](https://aistudio.google.com/docs/models/gemini-4-hydrogen#pricing) ·
[Project rate limits](https://aistudio.google.com/docs/rate-limits)

## Approval, reservation, and Stop

Bind the candidate commit, attempt, exact request, verified scopes, expiry,
and $0 ceiling to the local approval. Obtain the audited single-use grant
before dispatch and consume it durably before the first send. Failed,
cancelled, and uncertain attempts exhaust the grant. Stop revokes admission,
cancels local I/O, and rejects late results. An already dispatched remote
request can finish after local cancellation.

The offline fixture checks the immutable plan, scope drift, expiry, and
Stop. A dedicated owner-only SQLite fixture can record one terminal
disposition in its directory. Reservation or Stop commits before it is
acknowledged. Reopen the same fixture to reject later attempts, including
fresh synthetic approvals. A missing or unrecognized database blocks reopening.

The result carries `executionPermitted: false` and contains only synthetic
facts and a plan digest. This local storage proof assumes custody of the
same fixture directory. Live authorization still requires canonical,
audited grants, trusted project and quota readback, TLS transport confinement,
and a signed-in Codex spend check. Google privilege verification applies
when enrolling a real credential. The offline fixture uses no credentials,
and the Antigravity ACP and native-builder gates remain independent.

The standalone sender fixture accepts only a matching plan digest. It commits
the fixture reservation before calling an injected in-process exchange with
the fixed request. Redirects and unsuccessful responses exhaust the
reservation. Stop aborts the wait and discards late replies. This test
exercises dispatch ordering and rejection.

The transport qualification tests carry actual HTTP over TLS 1.3 between
paired memory streams. They generate disposable certificates and supply
explicit trust roots. The client verifies the hostname before the fixture
receives any HTTP. Tests cover an untrusted certificate, hostname mismatch,
redirects, oversized replies, and Stop during an exchange. The fixture uses
no DNS, TCP listener, provider socket, or provider credential. Enforcement
on a production socket and secret custody require their own review and evidence.

## Apple silicon loopback qualification

Run from the repository root with a TLS 1.3-capable Python 3 and the pinned
Apple silicon Node 24.18.0 binary. The runner checks the Node binary size and
SHA-256 before staging it. Use the existing Homebrew Python if the system
Python lacks TLS 1.3.

```sh
"$HOME/.local/bin/codex-heavy" /opt/homebrew/bin/python3 -I -B \
  tests/fixtures/coordination/hydrogen-loopback-tls-probe.py "$node_binary"
```

The disposable receiver binds to an ephemeral port on `127.0.0.1`. The
worker starts with a default-deny profile and one outbound loopback port.
Each case checks that a second listening port, a worker bind, a sibling file,
and another executable are denied. The receiver checks the exact synthetic
request and TLS version. The client uses the numeric loopback address and
verifies the pinned hostname using an ephemeral test certificate. The six
cases cover the synthetic reply, wrong hostname, untrusted certificate,
redirect, response size limit, and Stop. Stop requires the receiver to observe
disconnection, the worker group to be absent, and the result stream to be empty.

This is a transport fixture run under the local workload gate. It uses
disposable keys for fixture TLS and requires zero provider credentials. Its
listener, trust, and port rule apply only to the loopback test. The durable
reservation and late-result checks remain in the separate coordination suite.
Production egress enforcement, trusted spend evidence, credential custody, and
local owner approval remain prerequisites for a live exchange.
