# Hydrogen feasibility without Apple Developer membership

**Native macOS live route on hold. Linux ARM64 broker eligible for source-only design.**

Reviewed merged main at `389c13d609e79998746801f0f7dc7947114e8256`.
Local Apple silicon packaging and synthetic dashboard QA can proceed without
paid membership. This assessment covers the production-shaped boundary for
one supervised Hydrogen review. It authorizes no code execution, provisioning,
host changes, credential enrollment, activation, provider requests, or spend.

## Native macOS assessment

| Option | Finding |
| --- | --- |
| App Sandbox and TLS | The outbound client entitlement allows initiation of outbound connections. It has no numeric peer or port selector. Verifying the expected TLS hostname protects the approved connection while leaving the dialing process's authority unchanged. The existing `sandbox-exec` probe on the target Mac rejected the literal IPv4 rule. Loopback fixtures remain useful for testing custody and Stop. [Apple outbound entitlement](https://developer.apple.com/documentation/BundleResources/Entitlements/com.apple.security.network.client) · [DOSAI native socket qualification](hydrogen-outbound-boundary.md#native-mac-socket-qualification) |
| macOS Packet Filter | Apple documents PF as an administration facility outside its supported application API and warns of conflicts with other rules. A host firewall change would exceed the scope of this proof. [Apple TN3165](https://developer.apple.com/documentation/technotes/tn3165-packet-filter-is-not-api) |
| Network Extension | The reviewed system-extension design requires the matching entitlement profiles and Developer ID signing for the host and filter. The ad hoc rehearsal provides structural evidence only. [Apple Network Extension deployment](https://developer.apple.com/documentation/technotes/tn3134-network-extension-provider-deployment) · [Filter signing and rollback](hydrogen-test-filter-rollback.md) |
| Keychain | The proposed broker relies on a provisioned application identity and a data-protection access group. The legacy file-based keychain has a different ACL model. No existing evidence binds that alternative ACL to the exact broker and excludes the renderer, another local process, and a replaced broker. An API key in a user file, an environment variable, or the renderer would expose it outside the defined boundary. [Apple TN3137](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains) · [DOSAI enrollment and custody requirements](hydrogen-outbound-boundary.md#enrollment-and-verification) |

No reviewed native macOS combination currently clears both gates without
membership. Keep the existing native socket, signing, and Keychain holds.

## Local Linux ARM64 broker candidate

Keep the native macOS app as the coordinator. Assess one dedicated service
VM on the M4 for the fixed Hydrogen request. Apple provides native ARM64
Linux virtualization on Apple silicon. DOSAI previously inspected a
configuration with an ad hoc-signed entitlement fixture. That inspection
proved no VM lifecycle, network control, or credential custody. The
networked service would require a separate reviewed contract under ADR 0003
and ADR 0014. The existing arbitrary-code VM profile stays network-denied.
[Apple Linux virtualization](https://developer.apple.com/documentation/virtualization/creating-and-running-a-linux-virtual-machine) ·
[DOSAI ad hoc configuration evidence](p3-execution-service-boundary-evidence.md) ·
[ADR 0003](../decisions/0003-execution-isolation-cancellation-and-watchdog.md) ·
[ADR 0014](../decisions/0014-linux-microvm-isolation-backend.md)

| Gate | Evidence a later candidate would need |
| --- | --- |
| Exact peer | After durable reservation and reviewed resolution, a trusted guest supervisor applies a default-deny Linux network policy to an isolated connector's sole egress path. Install and read back the exact policy before exposing that path to the connector. Only the supervisor can write the policy. Allow one selected IPv4 address on TCP 443 for one attempt. Neither connector nor broker can change the filter, join another network namespace, or use a proxy, alternate address family, second resolution, or alternate interface. Retire the permit at Stop or expiry. NAT supplies connectivity only. [Netfilter nftables reference](https://netfilter.org/projects/nftables/manpage.html) |
| Socket custody | The credential-free connector transfers one owned connected socket over private, authenticated IPC and releases its copy. The broker has no independent dial path. Verify the actual peer, TLS 1.3, expected hostname, and trust roots before permitting use. Keep the approved HTTP method, model path and request bytes fixed. Reject redirects, retries, and provider fallback. |
| Credential custody | Use a separate non-admin broker identity with private process and filesystem access. Admit a synthetic value through a supervisor-owned handle only after broker identity and scope readback. Prove other identities and replaced binaries cannot read it through files, descriptors, process inspection, dumps, or logs. Guest kernel and supervisor are trusted. A later, separately approved enrollment must bind the installed value to the exact API-restricted Journal AI key resource and generation. Avoid host Keychain, shared directories, and credential transfer through the dashboard or agents. |
| Approval and Stop | Bind the authenticated host-to-guest request to the approved attempt, capsule and policy generations. Revoke before further credential use, close the socket, reject late writes, and independently verify guest and resource cleanup. Cleanup uncertainty consumes the attempt and holds reuse. A sent HTTPS request may finish remotely. [ADR 0006](../decisions/0006-authenticated-packet-transport.md) |

## First go/no-go checkpoint

The [Hydrogen provider-boundary tests](../../tests/coordination/hydrogen-provider-boundary.test.mjs)
exercise the proposed guest readbacks with an in-process synthetic endpoint,
invented credential scope, and a disposable SQLite reservation. They require
the exact peer policy before simulated dial and recheck it before synthetic
use. They cover broker identity, key generation, enrollment, and custody.
Stop tests verify that the permit retires and an owned peer closes even while
a simulated reply is pending. Cleanup uncertainty withholds the finding and
consumes the attempt. The fixture uses no VM, listener, or provider credential.

Run the suite on the repository's pinned Node 24.18.0 with the Mac workload gate.

```sh
"$HOME/.local/bin/codex-heavy" "$node_binary" --test tests/coordination/hydrogen-provider-boundary.test.mjs
```

These readback tests establish fixture behavior. Only consider a separately
approved synthetic on-device qualification if a
pinned ARM64 guest and boundary can be supplied without paid activity. That
later test must independently observe wrong-peer denial, denied credential
reads, and complete teardown on the exact host. Hold if any gate lacks proof.

The M4 candidate satisfies no native x86-64 builder requirement. Builder
independence, single-mount and writer exclusion remain governed separately.
The disposable-login and PR #52/#53 draft holds remain in force. No live run
without qualified egress and custody, current Journal AI Hydrogen Free tier
quota on the exact credential, a verified included-only Codex session, and
fresh explicit local approval. [ADR 0018](../decisions/0018-native-linux-independent-builders.md) ·
[Hydrogen spend prerequisites](hydrogen-outbound-boundary.md#credential-and-spend-prerequisites)
