# Isolated vendor-created credential files

**Status** — Source-only proposal. Existing executable pins and launch gates remain in force.

**Baseline** — PR #148 merge `5a43e3676e8bc686d303587833301e5a8c560225` and the
[offline signed-in policy checks](protected-bridge-signed-in-policy-v1.md).

## Codex pin candidates

Both Apple silicon executable variants are 278,958,208 bytes. The verified
standalone release reports `codex-cli 0.174.0-alpha.17` under the offline fence.

| Distribution | Full executable SHA-256 | Disposition |
| --- | --- | --- |
| Installed ChatGPT-bundled Codex CLI | `fc619f029971ada5ad68194b4fef0155f84d08d24378d8e07fde30ebf240ca30` | Measured, with release-matched code and signer. Hold this packaging variant for the file-only lane. |
| Public OpenAI standalone CLI | `c0fc1890b1675edf8ec32491d8dedda41e6c03f23f3566a57a970203ff6abf06` | Proposed file-only pin. Require a separate pin review and the signed-out startup regression before use. |

The public `.zst` archive matched OpenAI's published SHA-256
`ea65fe47fe6d0d7cbfe4f4ca564c79a7c6c72bbbe86a122b89a7deea43cca11c`.
Both Mach-O files have identical bytes before the embedded signature. An
offline comparison validated both CMS signatures against their respective
CodeDirectories and matched the signer certificates. The installed executable's
signed code-page and entitlement hashes verified. Its embedded identifier is
`codex` and its team identifier is `2DC432GLL2`. The desktop variant adds
signed application-identifier, team-identifier, and Keychain access-group
entitlements. The standalone release lacks those additions. [OpenAI release](https://github.com/openai/codex/releases/tag/rust-v0.174.0-alpha.17)

Apple's strict `codesign` check was inconclusive under full Keychain denial
because the known pinned App Server also failed as a positive control. The
offline evidence above covers the executable and the compared signature
material. Full desktop bundle trust remains outside this check. The installed
executable was inspected without launching it. Only the published standalone
binary ran `--version` in a fresh empty profile with network, Keychain,
off-profile file access and child execution denied.

This is a CLI pin proposal. The protected Codex App Server pin remains separate,
and this evidence does not establish that the App Server can use this CLI's
future isolated login under the approved offline policy.

## Profile preparation and admission

These steps define a future reviewed procedure. Authentication stays held
until the exact executable, isolation policy, vendor-supported credential
route, and local owner session are approved under
[ADR 0022](../decisions/0022-one-run-existing-account-coordination-review.md).

1. **Separate the clients.** Prepare fresh canonical `0700` profile, config,
   work, and scratch directories for each client. Start with empty work and
   config directories and an explicit environment. Check the reviewed signed
   executable and the policy at startup. Use synthetic positive controls to
   distinguish actual denial from a missing file. Require denial of ordinary
   home and sibling profile access, credential services, child execution and
   networking including loopback for the offline worker.
2. **Identify the stock-vendor file route.** For Codex, review the standalone
   candidate with `CODEX_HOME` set to its private config directory and explicit
   `cli_auth_credentials_store="file"` and `forced_login_method="chatgpt"`.
   Its expected vendor-created entry is `CODEX_HOME/auth.json`. For Claude Code,
   the expected entry is `CLAUDE_CONFIG_DIR/.credentials.json` for a Claude
   subscription. Anthropic documents a file fallback in current releases.
   Require confirmation for the exact pinned 2.1.314 client and isolated
   Keychain-denied setup before any sign-in. If the pin cannot use a supported
   file route, hold or review a different stock version. Leave the shared
   Keychain unchanged. [Pinned Codex config](https://github.com/openai/codex/blob/rust-v0.174.0-alpha.17/codex-rs/config/src/config_toml.rs) · [Claude credential storage](https://code.claude.com/docs/en/authentication#credential-management)
3. **Keep custody with the vendor.** After separate authorization, the owner
   authenticates directly in the stock client using its own supported flow.
   Only the vendor client may create and read the credential file. Check
   metadata after closing the sign-in process and again at offline readback.
   Require a canonical, regular, owner-owned `0600` file with one link and
   stable device and file identity within the intended profile. Hold on a
   missing, replaced, symlinked, linked, or wrong-scope file. Keep secrets out
   of DOSAI, environment injection, commands, receipts, and broker messages.
   Reject copied credentials, credential relays, and API-key fallback.
4. **Prove readback offline.** Use the reviewed network- and Keychain-denied
   policy with only cached auth and startup controls. Reduce responses to
   fixed status labels in the credential-owning client boundary. A CLI
   status only describes that CLI's cache. The protected App Server still
   needs same-session account and effective policy evidence. Hold if workspace
   discovery, refresh, or any other check requires network or Keychain
   access. Leave broker tools at zero and verify role binding, revocation,
   EOF, process exit and zero model requests before recording a receipt.

The protected bridge stays signed out pending these checks. Any later live
run requires verified spend and fresh local approval. P5/P10 and native-builder
gates remain in force. PRs #52 and #53 remain outside this proposal.

### Claude vendor-source check

Anthropic's current authentication documentation describes a macOS file
fallback when a Keychain write is rejected and places the file under
`CLAUDE_CONFIG_DIR` when set. The changelog tagged `v2.1.314` includes a
historical macOS credential-file fix from 2.1.286. The 2.1.314 entry does
not confirm that stock subscription login creates the file under the required
sandbox denial. That exact setup remains on hold pending vendor confirmation
or separately authorized qualification. [Anthropic authentication](https://code.claude.com/docs/en/authentication#credential-management) · [Changelog at v2.1.314](https://github.com/anthropics/claude-code/blob/v2.1.314/CHANGELOG.md)
