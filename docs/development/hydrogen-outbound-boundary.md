# Proposed boundary for one direct Hydrogen review

Status: offline validation. This proposal requires owner review before a
network or credential handler is implemented. ADR 0002 governs approval and
grant consumption. ADR 0003 governs isolation and cancellation.

See [Hydrogen feasibility without Apple Developer membership](hydrogen-no-membership-feasibility.md)
for the source-only assessment of an alternative to the held macOS filter.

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

## Proposed egress and credential custody

Keep the renderer and review agents outside the egress and credential
boundary. The renderer requests the fixed review and receives only a bounded
status or finding. The trusted supervisor verifies the exact candidate, the
enrolled credential scope and generation, the selected resolver and egress
policy, current $0 evidence for both providers, and the local approval. A
durable reservation precedes resolving or connecting for the review.

1. **Connect.** A dedicated, credential-free connector resolves only
   `generativelanguage.googleapis.com` through the reviewed resolver. The
   initial pilot selects one canonical, globally reachable IPv4 address from
   that answer. Reject expired or ambiguous observations, special-purpose
   addresses, IPv6 and alternate ports. Bind network enforcement to that
   single numeric peer on TCP 443. Deny proxy configuration, redirects,
   retries, a second resolution, and alternate addresses or providers.
2. **Transfer and verify.** Pass the owned connected socket over authenticated
   local IPC. Bind its custody to the attempt and positively identify the
   peer. Verify the connector released its copy before granting use. The
   credential broker has no independent dial path. It verifies
   that same peer and performs a TLS 1.3 client handshake on that socket
   using the exact hostname for SNI and certificate verification and the
   reviewed system trust roots. Network identity comes from the held socket
   and verified handshake. The egress connector never handles credential
   values or application request bytes.
3. **Use.** Before the first credential-bearing byte, the broker checks the
   same socket, the current egress lease, the exact request and the enrolled
   credential generation. It retrieves the one approved item and performs
   the fixed request over the held connection. Keep the credential and
   `x-goog-api-key` header within the broker. Return only the validated
   finding or a closed error. Disable credential-bearing diagnostics and
   prevent secret persistence in logs, audit, crash dumps, and child state.
4. **Stop.** Revoke use, close the owned socket and reject late replies.
   Verify socket and process cleanup before allowing reuse of resources.
   Uncertain delivery or cleanup consumes the attempt. A request already
   sent may finish remotely.

### Enrollment and verification

Select one exact Journal AI test-project key resource. A future
owner-authorized enrollment must bind the installed value to that resource
through the same trusted provider transaction. One candidate is a dedicated
enrollment helper using the separately authorized owner session to obtain the
value for that exact resource and store it directly. The runtime broker
receives zero enrollment or key-management privileges. A lookup of project
and API restrictions alone cannot establish which value is in local custody.
Keep key-string reads out of routine readback. Avoid lookup by raw key and
avoid copying a value through a clipboard, shell, chat, or config file.
Use project-scoped metadata access with only the required permissions.
Google's predefined API Keys Viewer role includes key-string access, so the
role name alone cannot establish metadata-only access.
[Google API Keys metadata and key-string methods](https://docs.cloud.google.com/api-keys/docs/get-info-api-keys) ·
[Google API Keys IAM permissions](https://docs.cloud.google.com/api-keys/docs/access-control)

Proposed macOS custody is a signed broker using its default application ID
group in the data protection Keychain and a non-synchronizing item. Read back the actual
entitlements, provisioning and item policy on the intended Mac. Prove that
the renderer, workers, a signed app without that group, and a replaced broker cannot
retrieve the item. Reject a locked, absent, revoked, re-enrolled, or rotated
item and any change to Google project or API scope. Rotation invalidates the
approved generation and requires new evidence and local approval.
[Apple TN3137](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains) ·
[Apple Keychain access groups](https://developer.apple.com/documentation/security/sharing-access-to-keychain-items-among-a-collection-of-apps/)

### Qualification sequence

| Checkpoint | Required evidence |
| --- | --- |
| Source review | Owner-reviewed trust-boundary decision. The offline model must reject destination and TLS drift, key substitution, scope and generation drift, revoked approval, and late replies. |
| Credential-free Mac qualification | Verify production-shaped process isolation and numeric egress enforcement with a synthetic endpoint. Prove single socket ownership, wrong-peer denial, no connector access to application data, and bounded cleanup. |
| Synthetic custody qualification | Verify the signed broker and access group with a disposable item. Check authenticated caller, denied non-broker access, stale generation, locked item, teardown, and redacted output. |
| Separate live gate | Obtain authorization for enrollment and permitted metadata readback. Verify the selected project's current Free tier and exact Hydrogen quota, verify included-only Codex with paid fallback prevented, and obtain fresh local approval before any live review. |

The offline harness under `tests/coordination/hydrogen-provider-boundary.test.mjs`
uses a TEST-NET address and invented scope digests. It exercises the existing
sender's durable reservation with simulated resolution, TLS peer, and typed
credential use. It carries zero credential values and starts zero sockets.
Its synthetic approval and status records grant zero runtime permission.

### Native Mac socket qualification

Run on Apple silicon with the existing TLS 1.3-capable Homebrew Python:

```sh
"$HOME/.local/bin/codex-heavy" /opt/homebrew/bin/python3 -I -B \
  tests/fixtures/coordination/hydrogen-native-egress-probe.py
```

The first check asks the kernel profile launcher to admit a rule for a
numeric IPv4 loopback address and an ephemeral TCP port. On macOS 27.2.1
(26B131), `sandbox-exec` rejected the numeric host in the
`network-outbound` selector. A wildcard or `localhost` rule cannot stand
in for that exact numeric peer requirement.

The runner independently exercises socket custody in that case. The fixture
supervisor creates one loopback socket and passes it to the connector.
Both worker processes have direct dialing denied. The connector transfers
the descriptor over a private inherited Unix socket pair with
`SCM_RIGHTS`, closes its copy, and exits. The supervisor verifies process
group exit before releasing the broker to send. The broker checks the
attempt, actual peer tuple, TLS 1.3 and the synthetic hostname before any
application bytes. Tests use real listening decoys for the denied dialing
canaries. They also check a foreign peer, foreign attempt, extra descriptor,
wrong release, wrong certificate hostname, and Stop during an active
request. Stop verifies broker process exit and peer disconnect.
[Python local descriptor transfer](https://docs.python.org/3/library/socket.html#socket.socket.recvmsg)

`NATIVE_SYNTHETIC_CUSTODY_PASSED` records the seven fixture cases. On the
tested Mac it appears after `HOLD. EXACT_IPV4_RULE_UNSUPPORTED` and the
runner exits 2. This is a partial Mac qualification. The provider dial
policy still needs a supported, independently enforceable numeric peer
restriction. The separate signed IPC and Keychain qualification remains
pending. The fixture stages zero provider credentials and uses no DNS,
provider connection, model request, or host configuration change.

### Network Extension exact-peer candidate

Apple identifies the Network Extension content filter as the supported
macOS API for TCP and UDP flow filtering. The local SDK exposes an IPv4
address, prefix, port, protocol and direction in `NENetworkRule`. A
`NEFilterDataProvider` can inspect the numeric remote endpoint and
OS-supplied source audit tokens of a socket flow. PF is outside the product
path because Apple does not support its rules as application API.
[Apple TN3165](https://developer.apple.com/documentation/technotes/tn3165-packet-filter-is-not-api) ·
[Apple socket flow API](https://developer.apple.com/documentation/networkextension/nefiltersocketflow)

```sh
"$HOME/.local/bin/codex-heavy" /opt/homebrew/bin/python3 -I -B \
  tests/fixtures/coordination/hydrogen-network-extension-peer-probe.py
```

The standalone probe compiles against the installed macOS SDK and reads back
the Apple rule object for one numeric IPv4 address, TCP port and outbound
direction. It compares real Darwin socket peer tuples against the proposed
decision logic with invented audit tokens and lease times. The fixture tests
alternate address, port, family, protocol and direction, missing endpoint or
source identity, a different source process, an unusable lease, replay, and Stop.
The rules request a callback without granting egress. Include explicit
loopback callback rules for synthetic tests because unmatched loopback
flows use the platform's default allow behavior.

**Enforcement hold.** The fixture creates no system extension and applies
no filter settings. On-device enforcement needs a signed and provisioned
content-filter system extension and separate approval for installation,
activation, and rollback. The observed Mac has no DOSAI system extension
registered. Treat SDK rule readback and local decisions as feasibility
evidence. The probe reports the hold with exit 2 after a passing fixture.
[Apple TN3134](https://developer.apple.com/documentation/technotes/tn3134-network-extension-provider-deployment) ·
[Apple system extension activation](https://developer.apple.com/documentation/systemextensions/installing-system-extensions-and-drivers)

The next native gate must observe the real callback for the isolated
connector and prove that decoy listeners receive no traffic. Verify
endpoint availability at the first verdict, direct process attribution,
and denial of another address, port, IPv6, UDP, and stale lease. Exercise
filter loss and connector Stop while the test is active. Prove the protected
connector cannot dial during loss or rollback, unrelated traffic remains
unaffected, and the original filter state is restored. Keep provider
connections and credential enrollment held through this qualification.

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

The sender has network access denied and holds the disposable SQLite
reservation. The test runner checks the empty disposition, supplies a synthetic
approval digest, then reads back the committed reservation and exact body digest
before launching the TLS worker. The receiver checks the committed reservation
again when it accepts HTTPS. Reopening the database after the first process exits
rejects a fresh synthetic approval and leaves the original reservation intact.

The receiver binds to an ephemeral port on `127.0.0.1`. The worker's default-deny
profile allows outbound TCP only to that port. The canaries check denial of a
second listening port, access to the sender database, and another executable.
The worker also checks that it cannot bind a listening socket. It verifies the
fixed hostname over TLS 1.3 using a disposable test certificate and returns a
bounded response to the sender, which admits only a known finding.

The eleven cases cover success, replay, declined and mismatched approvals,
changed scope evidence, wrong hostname, untrusted certificate, redirect,
invalid finding, oversized response, and Stop during HTTPS. Stop requires the
sender to reject the exchange, the receiver to observe disconnection, both
process groups to be absent, and no finding to be reported.

## Dashboard integration qualification

```sh
"$HOME/.local/bin/codex-heavy" /opt/homebrew/bin/python3 -I -B \
  tests/fixtures/coordination/hydrogen-loopback-tls-probe.py "$node_binary" --verify-dashboard
```

The test runs the existing dashboard renderer in its DOM fixture and uses
the managed review cycle with a disposable project database. The test
approval binds the sender's plan digest before the Codex assignment fixture
runs. The renderer shows assignment, progress, and the validated finding
returned from confined TLS. Reopening the database verifies the result.
A declined approval leaves the project idle. In the Stop case the runner
waits for the receiver to confirm the HTTPS request, then clicks the dashboard
Stop control. It verifies transport cleanup and rejects a late project write.

Both commands use synthetic approval and scope evidence, a test trust root,
and zero provider credentials. Dashboard qualification uses the DOM fixture
and keeps the packaged Electron launch path outside its scope. Production
egress enforcement, credential custody, verified spend, and local owner
approval remain prerequisites for a live exchange.
