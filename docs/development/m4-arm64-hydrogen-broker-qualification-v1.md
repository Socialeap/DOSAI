# M4 synthetic ARM64 Hydrogen broker qualification v1

**Source-only plan. On-device qualification is on hold.**

Base `7715a0e3987afac1e0586f9c03b1266fd44a72d3` includes PR #136. Its
[offline tests](../../tests/coordination/hydrogen-provider-boundary.test.mjs)
validate the policy, custody, and Stop readbacks with synthetic inputs. A
later device test would establish whether the M4 can reproduce those
observations with the actual Linux kernel and process boundary. This plan
authorizes no VM, listener, build, provisioning, host configuration change,
activation, credentials, paid activity, or provider request.

## Go/no-go before seeking device approval

| Gate | Required evidence |
| --- | --- |
| Target and launcher | Pin the physical M4 and exact macOS build, native arm64 helper, signature, entitlement set, and configuration digest. Verify virtualization support in the helper's launch context. The existing ad hoc-signed probe established configuration inspection only. Missing support or a required paid entitlement holds the run. [M4 configuration evidence](p3-execution-service-boundary-evidence.md) |
| Guest artifact and authority | Require a reviewed, reproducible ARM64 artifact set and supply-chain record. Pin the kernel, initramfs, immutable root, boot arguments, supervisor, connector, broker, responder, observer, and watchdog. Verify boot composition against those digests. The current v2 guest artifact schema fixes runtime eligibility to false. A reviewed successor must explicitly admit this exact synthetic profile before a VM starts. An opaque image, runtime download, or source fixture cannot supply that admission. [Guest schema v2](../architecture/schemas/v2/guest-artifact-manifest.schema.json) · [ADR 0015](../decisions/0015-reproducible-linux-guest-supply-chain.md) |
| Scope and recovery | Review a single-use plan for one disposable VM on the M4 using the shared Mac workload gate. Pin the case sequence, CPU, RAM, disk and output ceilings, lifetime, per-case deadlines, and maximum teardown time. Name the helper that owns the VM handle and the independent Stop path. Establish a clean scoped baseline. [ADR 0003](../decisions/0003-execution-isolation-cancellation-and-watchdog.md) · [ADR 0014](../decisions/0014-linux-microvm-isolation-backend.md) |
| Local approval | After the preceding gates pass, seek fresh owner approval for that exact synthetic plan, including its internal responders and rollback. Bind the approval to the plan digest, artifact set, target, attempt, and expiry, then durably reserve it before VM creation. Declined, expired, reused, or mismatched approval holds launch. The proposal and offline tests grant no execution authority. [ADR 0002](../decisions/0002-typed-operations-policy-and-grants.md) |

## Proposed guest-only boundary

- Configure zero virtual network devices, no NAT or bridge, and no shared
  folders, login, clipboard, or host credential access. Use one private
  virtio socket control channel for typed authenticated operations and
  receipts. Bind it to the staged instance and attempt with freshness and
  replay checks. A socket address alone conveys no identity or authority.
  [Apple virtio socket configuration](https://developer.apple.com/documentation/virtualization/vzvirtiosocketdeviceconfiguration) ·
  [ADR 0006](../decisions/0006-authenticated-packet-transport.md)
- Keep traffic inside the guest. A supervisor-owned Linux network namespace
  routes one isolated connector to a synthetic peer namespace over guest-only
  virtual links. Use `192.0.2.44:443/TCP` as the permitted endpoint and ready
  in-guest synthetic decoys for the wrong-address and wrong-port checks. Use
  a fixed test hostname and per-run synthetic TLS trust material. Use zero
  DNS, external routes, or provider forwarding in this proof.
  [Linux network namespaces](https://man7.org/linux/man-pages/man7/network_namespaces.7.html) ·
  [Netfilter policy reference](https://netfilter.org/projects/nftables/manpage.html)
- The trusted supervisor alone applies the default-deny policy and exposes
  the path after independent readback. The connector has zero credential
  access. A separate, non-admin broker receives one authenticated socket
  handoff. It cannot dial independently. The connector releases its copy
  before any credential operation. A memory-only, clearly synthetic marker
  is supplied through one supervisor-owned handle to the pinned broker.
  The observer has readback authority for metadata and counters only. It
  cannot configure policy, fetch the marker, or authorize a run.

## One authorized sequence and required observations

Run each listed case once under the approved plan. Give each request its own
reservation, case identity and permit generation. The approved peer and
decoys must be ready and observable before the deny cases. A missing route,
inactive decoy, timeout, or broker self-report alone cannot prove denial.

| Order | Check | Required observation |
| --- | --- | --- |
| 1 | Baseline | Read back native guest architecture, admitted boot identity, zero virtual network devices, exact guest links, workload identities, no ambient descriptors, and default-deny policy. Verify the independent observers and Stop path before opening a permit. |
| 2 | Exact peer | Read back one fresh IPv4/TCP permit for the approved peer before exposing the connector path. The allowed peer sees a connection. Wrong address and wrong port are denied with kernel counter evidence correlated to the case, while the corresponding decoys see no connection from the connector. Confirm an alternate route and policy writes by the workload are unavailable. |
| 3 | TLS and handoff | At the approved tuple, present an untrusted test certificate and verify zero marker use. With the approved test identity, require TLS 1.3, exact peer and hostname, one authenticated transfer, and connector-copy absence. Read back the same live policy generation again before use. Changed or expired policy holds the attempt. |
| 4 | Custody | Verify a wrong broker identity and a replaced broker cannot access the handle. Check denial for the connector and an unrelated test process across the agreed file, descriptor, and process read surfaces. The pinned broker uses the synthetic marker once on the held connection and only the known sanitized reply reaches the coordinator. Record no marker or key bytes. |
| 5 | Stop | While the synthetic responder holds a reply, the local operator presses Stop. Observe revocation before further use, permit retirement, owned socket closure and responder disconnect before the reply is released. Reject a queued completion or replay for the revoked attempt without reopening the transport. A bounded watchdog owns the stop path if the broker stalls or the coordinator loses contact. |
| 6 | Teardown | Obtain independent guest readback of socket, permit, marker-handle, listener, and case-resource absence. Stop and dispose of the exact VM. Independently read back VM, control-channel, helper-owned resources and temporary-storage absence at the host. Compare to the baseline for unrelated state. Missing guest readback remains uncertain even if the host destroyed the VM. |

Any unexpected allow, identity or policy drift, unrelated state change, lost
observer, expired budget, or uncertain cleanup ends the sequence. Block new
authority and retire only the owned resources. Preserve the terminal evidence
and hold reuse pending reconciliation. No retries or host fallback.

## Evidence and offline contract

Record a bounded receipt with the approved digest and redacted host/guest
identities, artifact and policy digests, case IDs, observed kernel verdicts,
allowed and denied result counts, Stop ordering, and guest and host cleanup
verdicts. Store it in ignored local evidence. Export no marker, trust private
key, raw packet, personal path, or credential material. A pass applies only
to the pinned M4 synthetic boundary. Provider routing, real credential
enrollment and custody, and live execution retain separate gates.

The [versioned broker contract](../../tools/local-coordination-pilot/m4-arm64-hydrogen-broker-contract.mjs)
accepts three separate strict JSON byte records of at most 8 KiB each.
Each record uses schema version 1 and `SYNTHETIC_ONLY` scope.

| Record | Required contents |
| --- | --- |
| `plan:1` | Candidate commit, fixture attempt and time window, exact target and artifact pins, guest-only profile, resource and time limits, ordered case IDs, and runtime eligibility set to false. |
| `preflight:1` | Exact plan digest, matching observed pins and profile, fresh readback time, matching baseline, virtualization support, and Stop readiness. |
| `receipt:1` | Exact plan and preflight digests, attempt and pinned identities, ordered case evidence with kernel drop deltas, matching policy and permit-generation readbacks before dial and use, Stop event order, and separately bound guest and host absence readbacks within the teardown budget. |

Digest inputs are the UTF-8 schema ID followed by a NUL byte and the exact
record bytes. Reformatting a record changes its digest. Times in the fixtures
share one attempt clock. The verifier returns a redacted `result:1` with
`HOLD` status even when synthetic evidence matches. It correlates supplied
records and supplies no attestation, approval, reservation, or runtime grant.
Repeated verification is read-only. Launch and replay prevention remain
responsibilities of a separately authorized runtime.

### Synthetic guest manifest and boot composition

The [guest manifest checker](../../tools/local-coordination-pilot/m4-arm64-hydrogen-guest-manifest.mjs)
first requires a matching synthetic preflight. The `guest-manifest:1` and
`guest-inventory:1` records use the same version 1 namespace and exact-byte
digest convention. The manifest must match `plan.pins.artifactManifest`,
the pinned ARM64 image roles, and every planned installed component digest.
The command line and configuration fixtures match their raw byte sizes and
SHA-256 pins. The only modeled chain runs `/init` into the fixed supervisor
on read-only `/dev/vda` SquashFS.

Each inventory binds to its image role, size, and digest. The checker
requires the fixed ordered paths, object types, ownership, modes, sizes and
digests, including the early init, supervisor, connector, broker,
responder, observer, watchdog and policy. A different order, extra
executable, symlink, writable policy, or changed installed digest holds
the check even when the fixture record digests are recomputed.

This is a separate, runtime-ineligible Hydrogen proposal. It leaves the
[accepted p3 guest manifest v2](../architecture/schemas/v2/guest-artifact-manifest.schema.json)
and its disabled network stack intact. `inspectArm64HydrogenGuestManifest`
checks supplied declarations. `inspectArm64HydrogenGuestImages` derives both
inventories from caller-supplied image buffers and compares their exact
digests and contents to the same manifest. Invalid or missing image bytes
hold the image route even when matching declared inventory records are supplied.

The [in-memory readers](../../tools/local-coordination-pilot/m4-arm64-hydrogen-guest-inventory.mjs)
produce the existing ordered `guest-inventory:1` records, including the raw
image SHA-256 and the SHA-256 of each decoded regular file.

| Image | Offline reader profile |
| --- | --- |
| Initramfs | One raw `070701` newc CPIO archive with four-byte alignment, one trailer and zero-only padding. Directories and single-link regular files only. Compressed, CRC-format and concatenated archives are outside this profile. [Linux initramfs buffer format](https://www.kernel.org/doc/html/v6.12/driver-api/early-userspace/buffer-format.html) |
| SquashFS | Little-endian 4.0 with basic directory and file inodes, stored or zlib-compressed blocks, and a UID/GID table. This profile excludes fragments, sparse blocks, hard links, extended inodes, xattrs, and export tables. References and recorded sizes must cover their tables and data without overlap. [SquashFS on-disk layout](https://github.com/AgentD/squashfs-tools-ng/blob/master/doc/format.adoc) |

Both readers limit image size to 16 MiB and inventory size to 256 entries.
SquashFS also caps metadata blocks and total decoded file bytes. They reject
unsafe or duplicate names and unsupported entry types. No files are unpacked,
images mounted, or guest code executed.

### Kernel configuration and ARM64 ELF

The image route also checks the pinned fixture configuration as generated
Kconfig text. It requires built-in ARM64 direct-boot, SquashFS/zlib, virtio
block and socket, network namespace, veth, and IPv4 nftables support. It
requires explicit disabled settings for modules, debugfs, VT, and virtio
network. Conflicting settings, built-in boot arguments or initramfs sources,
and enabled debug, user namespace, or alternate execution controls hold the
check. One configured ARM64 page size governs the ELF load checks. The
accepted P3 kernel profile retains its separate network-stack hold.
[Linux ARM64 Kconfig](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/Kconfig) ·
[Linux virtio socket Kconfig](https://github.com/torvalds/linux/blob/v6.12/net/vmw_vsock/Kconfig) ·
[Linux IPv4 netfilter Kconfig](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/netfilter/Kconfig)

The image readers provide in-memory copies of the installed `/init` and root
executable bytes after hashing them. Each pinned guest executable must be
little-endian AArch64 ELF64, with a static `ET_EXEC` layout, bounded segments,
a file-backed executable entry, and a declared non-executable stack. The
checker rejects interpreters, dynamic headers, overlapping load pages and
writable executable loads. The policy file stays data. These are fixture
format and composition checks. They establish no boot behavior, effective
kernel policy, or executable admission. Matching evidence returns `HOLD`.
[Arm AArch64 ELF ABI](https://github.com/ARM-software/abi-aa/blob/main/aaelf64/aaelf64.rst) ·
[System V ELF program headers](https://refspecs.linuxfoundation.org/elf/gabi4+/ch5.pheader.html)

### Guest build manifest and provenance fixtures

The [guest build manifest checker](../../tools/local-coordination-pilot/m4-arm64-hydrogen-guest-build-manifest.mjs)
requires the working-plan digest, the matching byte-derived guest composition,
and a separately selected `guest-build-manifest:1` digest. The manifest
requires the governed Buildroot release, an exact Linux 6.12 patch, and a
source-built musl toolchain declaration. It binds the sealed source bundle,
source manifest, recipe, toolchain manifest, builder image, defconfig and
external parameters to their supplied byte lengths and SHA-256 digests. It
also pins supplied SBOM, license, and vulnerability disposition fixtures.
These pins identify bytes. They establish no upstream authenticity, SPDX
validity, license compliance, or accepted vulnerability disposition.
[ADR 0015](../decisions/0015-reproducible-linux-guest-supply-chain.md)

Two ordered `guest-build-provenance:1` fixture records must correlate to that
manifest, its exact input pins, and the same output pins. Output pins cover
the raw kernel fixture, inspected image bytes and components, boot arguments,
kernel configuration, and both derived inventories. Builder scopes must
remain distinct across host, instance, daemon, writer, and writable resources.
The records must preserve the native Linux AMD64 builder profile, no emulation,
no implicit pulls, no external networking, no shared cache, one sealed
read-only input mount and an exclusive writer. Separate scope digests alone
cannot establish physical independence or actual mount and writer isolation.
[ADR 0018](../decisions/0018-native-linux-independent-builders.md)

The records use the version 1 `SYNTHETIC_ONLY` scope and the existing exact-byte
digest convention. Raw material pins are separate from record digests. Record
buffers are bounded to 8 KiB and individual material fixtures to 16 MiB.
Both provenance records must say that a build was unobserved and signatures
were unverified. Even matching records return `HOLD`, with no authenticated
provenance, reproducibility proof, build authority, or qualifying builder
receipts. No tool is invoked to stage, compile, sign, or launch the guest.

### Declarative recipe and sealed source fixture

The [recipe and seal checker](../../tools/local-coordination-pilot/m4-arm64-hydrogen-guest-build-inputs.mjs)
checks the same digest-pinned byte snapshots used for provenance. A
`guest-build-recipe:1` record fixes the single recursive read-only input mount,
private staging and download paths, exclusive writer, and ordered phases from
seal verification through cleanup. It accepts no executable command input.
The `guest-build-parameters:1` record fixes environment and resource settings,
including `SOURCE_DATE_EPOCH`, and bounds parallelism by the selected CPU count.
The supplied defconfig must declare ARM64, reproducible Buildroot, and a musl
toolchain with no external toolchain selection. [Buildroot reproducibility option](https://github.com/buildroot/buildroot/blob/2025.02.16/Config.in) ·
[Buildroot musl option](https://github.com/buildroot/buildroot/blob/2025.02.16/toolchain/toolchain-buildroot/Config.in)

The `guest-source-lock:1` record binds the candidate revision to an exact,
ordered USTAR inventory. The checker decodes the pinned `.tar.zst` fixture
entirely in memory with a 16 MiB output ceiling. It checks regular-file
headers, checksums, deterministic metadata, padding and terminators, plus
each member's byte length and SHA-256. The recipe, defconfig, parameters and
toolchain manifest inside the seal must match the separately pinned bytes.
The nested source archives remain opaque. This profile verifies fixture
closure and rejects added, missing, aliased, or changed members. Real upstream
signature validation, dependency closure, image preparation and build execution
remain subject to ADRs 0015 and 0018.

Run the [offline contract tests](../../tests/coordination/m4-arm64-hydrogen-broker-contract.test.mjs)
with pinned Node 24.18.0.

```sh
"$node_binary" --test tests/coordination/m4-arm64-hydrogen-broker-contract.test.mjs \
  tests/coordination/m4-arm64-hydrogen-guest-inventory.test.mjs \
  tests/coordination/m4-arm64-hydrogen-guest-binaries.test.mjs
```

On-device work stays on hold while approved boot artifacts or launch
authority are missing. The M4 VM cannot supply independent native x86-64
builder, single-mount, or writer-exclusion evidence. Keep those gates, the
disposable-login hold, and PRs #52/#53 in draft. Any later live review still
requires the exact Journal AI scope and Free tier quota, included-only Codex
with paid fallback blocked, verified $0 spend, and fresh explicit local
approval. [ADR 0018](../decisions/0018-native-linux-independent-builders.md) ·
[Hydrogen boundary and spend prerequisites](hydrogen-outbound-boundary.md#credential-and-spend-prerequisites)
