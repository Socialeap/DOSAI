# Zero-cost native AMD64 builder pair screen

**Result `NO_GO` · 0 of 2 qualifying builder receipts.** Reviewed on December
5, 2026 against merged main `1054e698022584c5ab23249eb936b5b2e23effbe`
(PR #143). GitHub reports DOSAI is public. The owner has reported no Linux
host pair available to borrow. Public product documentation supplies an
initial feasibility screen. It supplies zero instance, billing, or policy
receipts. No provider account, billing, network, workflow, or host state was
changed. [Current checkpoint](private-beta-critical-path-status-v2.json)

## Screened pairs

| Candidate pair | Documented $0 basis and fit | Disposition |
| --- | --- | --- |
| GitHub Actions standard `ubuntu-24.04` x64, two fresh jobs | Standard hosted compute is free for public repositories. This exact class already had one authorized diagnostic. | **Reject the observed profile.** Both jobs exposed `autofs` and `binfmt_misc` at the target. The single-mount requirement failed before writer exclusion could be proven. The diagnostic authorization is consumed. [Recorded result](p3-native-builder-topology-result-and-next-step.md) · [GitHub billing](https://docs.github.com/en/actions/concepts/billing-and-usage) |
| GitHub Actions standard `ubuntu-22.04` or `ubuntu-26.04` x64, two jobs using one selected label | GitHub lists standard public x64 virtual machines at 4 CPUs, 16 GB RAM, and 14 GB SSD for both labels. | **Hold.** Different images are possible, with no published evidence of a qualifying single mount or effective writer controls on either. A different image label supplies no comparability or capacity receipt. Preserve the existing documented-profile prerequisite for reconsidering hosted runners. [GitHub runner specs](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) · [Candidate intake](p3-native-builder-topology-result-and-next-step.md#next-source-only-step) |
| CircleCI Linux machine x86 `medium.gen2`, two separate VM jobs | Published 2 vCPU, 8 GiB RAM and 150 GB. At 18 credits/minute, two one-hour jobs would draw 2,160 CircleCI compute credits before transfer or storage. CircleCI documents a Free plan allowance and a one-hour Free job limit. | **Priority for documentation screening.** This is a different VM profile with more listed disk space. Actual Free-plan availability for the exact class and account, zero-cost resource budget, distinct host state, guest kernel and mount proof, and a provider-backed writer boundary are unknown. Full build fit within one hour is unproved. Treat even a short diagnostic as held. [Linux machine classes](https://circleci.com/docs/guides/execute/using-linuxvm/) · [Price list](https://circleci.com/pricing/price-list/) · [Free usage](https://circleci.com/docs/guides/plans-pricing/credits/) · [Job limit](https://circleci.com/docs/reference/configuration-reference/) |
| Oracle Always Free AMD `VM.Standard.E2.1.Micro`, two instances | Oracle offers up to two AMD Micros in the home region, each with 1 GB RAM and one-eighth OCPU. Free block storage is pooled. | **Hold for capacity and fit.** Available hosts, bounded build fit, kernel provenance, single mount, and enforced writer exclusion are unproved. ARM Always Free shapes are ineligible by architecture. [Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) |
| GCE Free Tier `e2-micro`, two short-lived x86 instances | Eligible instance hours are pooled. Two bounded instances could fit inside the shared monthly compute allowance, and standard persistent disk has a separate 30 GB-month allowance. Each predefined `e2-micro` has 1 GB and 0.25 sustained vCPU. | **Hold for fit, cost, and host proof.** No confirmed remaining allowance, charge-free disk and network design, pinned build fit, or two qualified host profiles. Trial credits do not establish a recurring zero-cost pair. [Google Free Tier](https://docs.cloud.google.com/free/docs/free-cloud-features) · [E2 specifications](https://docs.cloud.google.com/compute/docs/general-purpose-machines) |
| GitLab.com shared Linux x86 runners, two jobs | The Linux offering uses fresh GCE VMs with jobs in Docker containers and plan-dependent compute quota. | **Hold.** The documented job view supplies no proof for the effective host registry or for an approved issuer and writer boundary. A Docker-in-Docker or namespace view is insufficient. [GitLab hosted Linux](https://docs.gitlab.com/ci/runners/hosted_runners/linux/) · [Compute minutes](https://docs.gitlab.com/ci/pipelines/compute_minutes/) |
| Azure Pipelines hosted Ubuntu x64, two fresh jobs | Microsoft documents fresh VMs per job, 2 cores, 7 GB RAM, and 14 GB SSD. New public projects are retired. Private Free grants and job limits depend on account eligibility. | **Hold.** No existing eligible grant, candidate profile, bounded build fit, or equivalent mount or writer proof is established. A subscription link or billing change is outside this work. [Hosted agents](https://learn.microsoft.com/en-us/azure/devops/pipelines/agents/hosted) · [Public project retirement](https://learn.microsoft.com/en-us/azure/devops/organizations/projects/public-projects-retirement) |
| Sponsored native x86 pair or borrowed machines | OSU Open Source Lab documents KVM hosting and x86 infrastructure for eligible projects. A pair provided under an explicit no-charge grant could allow direct work with an accountable administrator. | **Hold as a fallback.** Project eligibility, available independent instances, no-charge terms, and the administrator's ability to enforce and attest the exact boundary are unconfirmed. No outreach occurred. [Hosting details](https://osuosl.org/services/hosting/details/) · [Hosting policy](https://osuosl.org/services/hosting/policy/) |
| Existing M1 and M4 Macs | Available local Apple Silicon resources, with no new provider cost. | **Ineligible as native AMD64 builders.** An M4 ARM64 guest, emulation, or two containers on one native host cannot earn the independent x86 receipts. [ADR 0018](../decisions/0018-native-linux-independent-builders.md) |

## Minimum evidence before a candidate advances

1. Obtain a documented exact runner or VM profile and an accountable
   administrator. Establish a current zero-dollar basis that covers the full
   proposed scope, both jobs, storage, data movement and retention, with
   chargeable overages excluded. Confirm the reviewed recipe can fit the
   actual time, disk and memory budget before requesting a build.
2. Bind two fresh native Linux AMD64 instances to distinct daemons, disks,
   writable roots and leases. Identify a supported path to a single
   full-root `binfmt_misc` mount, zero submounts and zero registrations in the
   same effective registry that the eventual build would use. Evidence from a
   filtered view or a replacement empty mount cannot establish this gate.
3. Pin the deployed kernel and reviewed source. Identify an independent
   issuer and privileged-writer inventory. Require enforceable exclusion
   across the complete evidence and build interval, with no DOSAI registry
   write authority. Pin freshness, revocation, and replay handling and seek
   explicit owner acceptance of any residual provider trust.
4. Only after a candidate closes the source screen, prepare a separately
   authorized read-only qualification of that exact pair. Reuse the existing
   collectors or propose an additive adapter with equivalent checks for
   every original predicate. A host qualification receipt cannot serve as a
   build receipt. No automatic retry or fallback.

The next work that can move the builder gate is documenting the exact
CircleCI Gen2 profile and entitlement or establishing an administrator-backed
sponsored pair. If either lacks access to the same mount and writer boundary,
keep it held. The [host profile](../architecture/p3-native-host-profile-v1.json)
and [writer design](../architecture/p3-native-writer-boundary-design-v1.json)
still govern admission. The [P3 test packet](p3-gated-acceptance-test-packet-v1.md)
and [M4 test packet](m4-arm64-hydrogen-synthetic-test-packet-v1.md) can be
reviewed in parallel. Neither requests a dispatch, build, VM, activation,
paid action, or live run. Keep PRs #52 and #53 in draft.
