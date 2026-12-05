# Hydrogen test filter signing and rollback

This plan follows the [Network Extension exact-peer qualification](hydrogen-outbound-boundary.md#network-extension-exact-peer-candidate).
It covers one credential-free test on an explicitly approved Mac with
synthetic endpoints. Activation and live use have separate approval gates.

The current DOSAI path uses local Apple silicon packages and offline
synthetic reviews with no paid Apple Developer Program membership. Continue
that work without a Team ID or Developer ID certificate. The activation-capable
filter lane is on hold unless the owner later authorizes an eligible Apple
Developer team. The local rehearsal and dashboard QA provide no evidence of
live provider egress or credential custody.

## Inactive rehearsal

```sh
"$HOME/.local/bin/codex-heavy" /opt/homebrew/bin/python3 -I -B \
  tests/fixtures/coordination/hydrogen-inactive-filter.py
```

The runner stages an arm64 app and nested arm64 system-extension bundle in a
private temporary directory. It ad hoc-signs and verifies both, checks that
both have empty entitlement sets, and runs their status and refusal paths
with networking denied. The extension bootstrap is inert and its provider
rejects start. The runner checks the exact extension is unregistered before
and after staging. The receipt records `activationPermitted: false`.

## Developer ID materials for a future filter test

Proceed here only if the owner later authorizes an eligible Apple Developer
Program team for the filter. If that team has no local signing identity,
its Account Holder can create a Developer ID
**Application** certificate with a CSR generated on the M4 and install the
certificate alongside that Mac's existing matching private key. Keep the
key in the Mac Keychain. Apple Developer membership, agreement acceptance
and any purchase are separate owner decisions.
[Apple Developer ID Application certificates](https://developer.apple.com/help/account/certificates/create-developer-id-certificates)

Register or reuse the two explicit App IDs in the table below on the same
team. Select Network Extensions with Content Filter for both. The host
also needs System Extension installation. Generate a macOS Developer ID
distribution profile for each App ID using the same Developer ID
Application certificate. Leave the profiles outside the repository. Use
`DOSAI-Hydrogen-Host.provisionprofile` and
`DOSAI-Hydrogen-Filter.provisionprofile` in Downloads for local verification.
If the team or portal lacks a required capability, hold and identify the
missing item before creating more signing resources.
[Apple explicit App IDs](https://developer.apple.com/help/account/identifiers/register-an-app-id) ·
[Apple Network Extension provisioning](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.networking.networkextension)

Provide only the Team ID and confirmation that the identity and both profile
files are available on the M4. The local preflight reads the selected profiles
and valid identity inventory and prints sanitized status:

```sh
/opt/homebrew/bin/python3 -I -B \
  tests/fixtures/coordination/hydrogen-filter-signing-preflight.py \
  --team TEAM_ID \
  --host-profile "$HOME/Downloads/DOSAI-Hydrogen-Host.provisionprofile" \
  --filter-profile "$HOME/Downloads/DOSAI-Hydrogen-Filter.provisionprofile"
```

The preflight compares the decoded profile metadata and the certificate
selector for both profiles with one local signing identity. macOS still
validates the actual profiles and signed code. The activation candidate needs
reviewed provider, activation and rollback code beyond the inert rehearsal.
Recheck the exact profile and certificate matches at signing and keep the
resulting candidate inactive pending separate approval.

## Admission requirements for a later signed test

| Item | Required readback |
| --- | --- |
| Host | Exact bundle ID `com.socialeap.dosai.hydrogen-peer-fixture`, approved Developer ID Application identity, same Team ID as the extension, and authorization for `com.apple.developer.system-extension.install` and `content-filter-provider-systemextension`. |
| Filter | Exact ID `com.socialeap.dosai.hydrogen-peer-fixture.filter`, Developer ID profile authorizing `content-filter-provider-systemextension`, and native arm64 executable under the host's `Contents/Library/SystemExtensions`. |
| Profiles | For every restricted entitlement, read back the exact app identifier, signing team, permitted entitlement and validity. Match the profile's allowed certificate to the actual signature. Check host filter-management entitlements against the reviewed host implementation. |
| Bundle | Verify both code signatures, embedded provisioning, expected entitlements, and the activation-ready artifact's required Apple validation. Bind the exact signed candidate and one test window into the local approval. |
| Target | Record the selected Mac, authorization for the test and its rollback, and a safe local recovery session. Capture the extension registration and filter configuration baseline. Hold if either fixture ID already exists or unrelated filter state cannot be protected. |

Signing identity discovery and local profile inventory report sanitized
metadata only. A certificate alone cannot establish provisioning of a
restricted entitlement. Check the exact app and profile pair before any
installation. The rehearsal contains no restricted entitlement, provisioning
profile, activation API, or filter settings operation.
[Apple provisioning profiles](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles) ·
[Apple Network Extension entitlements](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.networking.networkextension) ·
[Apple system extension signing](https://developer.apple.com/documentation/SystemExtensions)

## Held device qualification

With separate local approval of the signed test and rollback, install and
activate only the reviewed fixture. Read back the exact identifier, team,
version and effective filter configuration before launching the synthetic
connector. Stop on wrong identity, unexpected filter state, or a request
that can complete only after reboot. Require independently enforced
outbound matching using an approved synthetic address and fixed port. Check
wrong peer, port, family, protocol, process identity, expired lease and
replay, and confirm unrelated synthetic traffic continues unchanged.
Exercise filter loss and Stop with a connection open. A missing or
ambiguous verdict leaves the protected connector closed. Throughout the
test use zero credentials, provider traffic, or actual model requests.

## Rollback

1. Revoke the fixture lease and close the connector and broker. Verify the
   owned process groups and sockets are gone before changing filter state.
2. Reload Network Extension preferences. Verify the fixture still owns
   the exact disposable configuration created for this test. Disable and
   remove that configuration only, then reload preferences and compare
   with the captured baseline. Hold on drift and avoid writing over
   unrelated or managed filter state.
3. Submit deactivation for the exact test extension from the reviewed
   host. Wait for the result, then verify the extension's registration is
   absent and its provider has exited. A pending reboot leaves rollback
   incomplete and the connector blocked. Any restart requires separate
   approval.
4. Verify no fixture profile or enabled filter remains and recheck the
   unrelated synthetic traffic control. Remove the disposable app only
   after rollback is confirmed. Preserve a sanitized receipt of the
   baseline, owned changes and final state. On uncertain cleanup, lock
   the test out and stop for reconciliation.

[Apple filter preferences](https://developer.apple.com/documentation/networkextension/nefiltermanager) ·
[Apple system extension deactivation and completion](https://developer.apple.com/documentation/systemextensions/ossystemextensionrequest/result)

This does not change native-builder admission, the disposable-login hold,
or the draft holds for PRs #52 and #53. Production egress and Keychain
custody require their own qualification. Verified $0 eligibility and fresh
local approval still govern any live review.
