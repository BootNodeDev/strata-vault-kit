# Security scan

The results of the self-service security tools from
[Stellar's list](https://developers.stellar.org/docs/tools/developer-tools/security-tools)
on Strata's final contracts, every finding with its triage, and the plan for
what stays open. All four tools ran on the final code: Scout, Almanax, a check
against the Soroban Security Portal, and Certora Sunbeam. Scout is the tool of
record: its version, command and raw report are below.

Every finding was checked by hand against the code. A tool's severity is its
own label; the triage is ours. The first sweep, on the Tranche 2 code, is in
this document at the
[`tranche2` tag](https://github.com/BootNodeDev/strata-vault-kit/blob/tranche2/docs/SECURITY_SCAN.md).

## Scope

- **Code.** Commit `81632ae`, the head of
  [#518](https://github.com/BootNodeDev/strata-vault-kit/pull/518). Its
  contracts and crates are the same as the `tranche-3` branch at `c57fd07`,
  except for tests and the `proptest` dev-dependency. The Scout and portal
  evidence was taken on `019394a`, an earlier head of #518 with the same
  contract code; both were run again on `81632ae` with the same result.
- **Contracts.** `async-vault`, `share-token`, `nav-oracle`, `compliance`,
  `identity-verifier`, `identity-registry`, `claim-topics`, `claim-issuer`,
  `investor-identity` and `sep40-feed`, and the shared crates
  `strata-bindings`, `strata-storage`, `strata-timelock` and `sep40`.
- **Dates.** The portal check ran on 1 and 3 December 2026, Scout on 2 and 3
  December, Almanax and Certora Sunbeam on 3 December.
- **Not covered.** The web app, the deployment scripts and settings, and the
  OpenZeppelin libraries themselves. This is an automated sweep with a manual
  triage, not an audit.

## Result

- No tool found a real bug. Scout reports 41 hits, Almanax 11 findings, and the
  portal's 16 kinds of known vulnerability: each is a false positive or
  behaviour the design chose.
- Almanax's own triage calls two of its findings real: a constructor that
  could reset the admin, and a price lost when a report is cleared. Neither
  holds; the reasons are in its table.
- Certora proved the pricing floors, the oracle's guards, the fix for
  [#435](https://github.com/BootNodeDev/strata-vault-kit/issues/435) and the
  wait after a cleared report
  ([#497](https://github.com/BootNodeDev/strata-vault-kit/issues/497)). It
  also showed that after a clear, a price jump beyond the caps waits the
  governance delay, which can be shorter than the cooldown. The code does what
  its docs say, but "one report per cooldown" does not hold across a clear
  ([remediation plan](#remediation-plan)).
- Many Certora rules gave no result, the check of the
  [#434](https://github.com/BootNodeDev/strata-vault-kit/issues/434) fix
  among them. No result is not a pass.

Triage values: **Fixed** (with its PR), **Open** (with its issue), **False
positive** (the tool is wrong, and why), **Accepted** (the tool is right about
the behaviour and the design chose it, and why).

## Scout

[Scout](https://www.coinfabrik.com/products/scout), CoinFabrik's static
analyzer, flags code patterns that are often risky without running the code.
It rates each pattern, not its real impact, so its "Critical" does not mean a
critical bug.

- **Version.** `cargo-scout-audit 0.3.17`, from the Docker image
  `coinfabrik/scout:0.3.17`
  (`sha256:216faf0b3c413cbe69770b0e2f999b9d45fa5bcb481940e8af4be1a48a7a54a5`).
  Its detectors build with the toolchain `nightly-2025-09-18`.
- **Command.** One run over the whole Cargo workspace, on a copy of the
  repository so its build output stays out of the working tree:

  ```sh
  docker run --rm --platform linux/amd64 \
    -e INPUT_TARGET=/scoutme -e INPUT_SCOUT_ARGS="--output-format json,md" \
    -v "<copy of the repository>:/scoutme" coinfabrik/scout:0.3.17
  ```

  A git hook works around a branch rename in one of Scout's dependencies:
  dylint checks out rust-clippy's `master` branch, which is now `main`.
  [`command.txt`](./evidence/scout/final-code/command.txt) has every step.
- **Coverage.** 16 crates: the ten contracts, the four shared crates, the test
  double `allowlist-verifier` (never deployed) and the example
  `sep40-consumer` (not part of the kit).
- **Raw reports.** `scout-report.json`, `scout-report.md` and the console
  output `scout-console.log` in
  [`evidence/scout/final-code/`](./evidence/scout/final-code/command.txt).
  The summary list at the top of the markdown report miscounts categories; its
  sections and the JSON give the right counts.
- **Re-run on `81632ae`.** The same version, installed with `cargo install`,
  gave the same 41 hits at the same lines
  ([`rerun-81632ae.txt`](./evidence/scout/final-code/rerun-81632ae.txt)).

41 hits from 7 detectors, none of them a real bug.

### Integer overflow or underflow: 8 hits, Scout "Critical", false positive

The release build sets `overflow-checks = true` ([`Cargo.toml`](../Cargo.toml)),
so an overflow aborts the transaction instead of producing a wrong number. None
of these lines can reach the limits with real values.

| Location | Code | Why it cannot overflow |
| --- | --- | --- |
| `contracts/async-vault/src/treasury.rs:25` | `held(e) - state::cancellable_escrow(e)` | Two amounts of the deposit asset, bounded by its supply |
| `contracts/async-vault/src/treasury.rs:31` | `(liquid_reserve(e) - state::committed(e) - wind_down::owed(e)).max(0)` | Amounts of the asset; the result stops at zero |
| `contracts/async-vault/src/lock_policy.rs:158` | `(balance - frozen).max(0)` | Share amounts; the result stops at zero |
| `contracts/async-vault/src/wind_down.rs:173` | `wd.round += 1` | A `u32` round counter: about 4 billion rounds |
| `crates/strata-timelock/src/queue.rs:53` | `id + 1` | A `u32` change id: about 4 billion proposals |
| `contracts/async-vault/src/governance.rs:185` | `i + 1` | An index in a check over four addresses |
| `contracts/sep40-feed/src/price.rs:14` | `share_decimals - asset_decimals` | Runs only when `share_decimals >= asset_decimals` |
| `contracts/sep40-feed/src/price.rs:17` | `asset_decimals - share_decimals` | Runs only in the other branch, where `asset_decimals > share_decimals` |

### Storage operation without access control: 9 hits, Scout "Medium", false positive

None of the nine lets an outsider grow storage or make others' calls fail.

| Location | Code | Why |
| --- | --- | --- |
| `crates/strata-timelock/src/queue.rs:51` | `open.push_back(id)` when a change is proposed | Only the admin proposes, and the queue refuses a new entry once 16 wait (`MAX_PENDING`, checked at `queue.rs:41`) |
| `contracts/async-vault/src/governance.rs:334` | `out.push_back` in `pending()` | A list built in memory for a read-only view, over at most 16 ids |
| `contracts/compliance/src/governance.rs:173` | `out.push_back` in `pending()` | Same |
| `contracts/nav-oracle/src/governance.rs:162` | `out.push_back` in `pending()` | Same |
| `contracts/share-token/src/governance.rs:174` | `out.push_back` in `pending()` | Same |
| `contracts/identity-registry/src/governance.rs:180` | `out.push_back` in `pending()` | Same |
| `contracts/claim-topics/src/governance.rs:203` | `out.push_back` in `pending()` | Same |
| `contracts/identity-verifier/src/governance.rs:169` | `out.push_back` in `pending()` | Same |
| `contracts/sep40-feed/src/governance.rs:89` | `out.push_back` in `pending()` | Same |

### List parameter not validated: 1 hit, Scout "Medium", false positive

`contracts/identity-registry/src/lib.rs:404`: `onboard` takes
`claims: Vec<SignedClaim>`. The investor signs `onboard` and pays for it. Each
claim goes to the new identity's `add_claim`, where the issuer checks its
signature and data and the identity refuses a URI over 256 bytes. Then the
verifier's `check_claims` must pass, or the whole transaction reverts and
nothing is kept. A long list can only run the investor's own transaction out
of budget. Tests: `onboarding_without_a_valid_claim_reverts_and_registers_nothing`
in [`onboarding.rs`](../contracts/identity-registry/src/test/onboarding.rs)
and `a_uri_over_the_cap_is_refused` in
[`investor-identity/src/test.rs`](../contracts/investor-identity/src/test.rs).

### Soroban version: 16 hits, Scout "Enhancement", accepted

One hit per crate, at `lib.rs:1`, because `soroban-sdk` is pinned to `28.0.0`
and Scout sees `30.0.0` as the latest. The pin is deliberate: it is the version
the OpenZeppelin `0.8.0` libraries use, and dependencies are never upgraded
mid-milestone, each migration as its own issue ([AGENTS.md](../AGENTS.md)).

### No event on a storage change: 5 hits, Scout "Enhancement", false positive

| Location | Entrypoint | Events it publishes |
| --- | --- | --- |
| `contracts/async-vault/src/lib.rs:884` | `claim_deposit` | `DepositClaimed`, or `DepositRefunded`; `EpochSharesReconciled` for the epoch's last deposit and `EpochReconciled` when the epoch settles |
| `contracts/async-vault/src/lib.rs:916` | `cancel_deposit` | `DepositCancelled` |
| `contracts/async-vault/src/lib.rs:951` | `cancel_redeem` | `RedeemCancelled` |
| `contracts/async-vault/src/lib.rs:1031` | `claim_redeem` | `RedeemClaimed`, or `RedeemCancelled` when a zero-asset claim returns the shares; `EpochCashReconciled` for the epoch's last redemption and `EpochReconciled` when the epoch settles |
| `contracts/identity-registry/src/lib.rs:478` | `lift_veto` | `VetoSet` with `vetoed: false`, when a veto existed; with none, nothing changes and nothing is published |

Each vault entrypoint calls into `deposit.rs` or `redeem.rs`, which publish the
events, and `lift_veto` calls into `registry.rs`; Scout does not follow the
call from `lib.rs`. Tests:
`cancelling_a_deposit_publishes_the_cancellation`,
`cancelling_a_redemption_publishes_the_cancellation` and
`claiming_the_last_deposit_publishes_the_shares_paid_and_the_settlement` in
[`events.rs`](../contracts/async-vault/src/test/events.rs);
`only_compliance_lifts_a_veto` in
[`platform.rs`](../contracts/identity-registry/src/test/platform.rs).

### `assert!` may panic: 1 hit, Scout "Enhancement", false positive

`crates/strata-bindings/src/errors.rs:54`. The `assert!` sits inside a
`const _: () = { … }` block, so it runs when the crate compiles: it stops the
build if two contracts' error-code ranges overlap, and never runs on chain.

### Unused return enum: 1 hit, Scout "Minor", accepted

`contracts/async-vault/src/lib.rs:1338`, `Ok(governance::clock(e))`. `clock()`
returns a `Result` because it implements the shared `TimelockHost` trait, where
another contract's clock can fail. The vault's never does; the `Result` costs
nothing.

## Almanax

An AI auditor that reads the whole repository. It scanned
`BootNodeDev/strata-vault-kit` at `81632ae` on 3 December 2026: 11 findings,
all closed. The export is in [`evidence/almanax/`](./evidence/almanax/findings.md).

| Id | Finding | Almanax | Triage | Why | Where we checked |
| --- | --- | --- | --- | --- | --- |
| H1 | The compliance constructor can be called after deploy and reset the admin | High | False positive | `__constructor` is reserved by the protocol: [CAP-58](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0058.md) says it "may only be called by the Soroban host environment", once, when the contract is created. It is not callable afterwards and does not run on an upgrade. Almanax's own triage called this one real. | `contracts/compliance/src/lib.rs:134-137` |
| H2 | The oracle constructor can be called after deploy and reset admin, roles and config | High | False positive | Same as H1: the host refuses any call to a `__` function it does not make itself. Even if it ran again, `set_admin` refuses when an admin exists. | `contracts/nav-oracle/src/lib.rs:409-426`; `soroban-env-host` 28.0.2 `src/host/frame.rs:36-39, 1136-1146`; `stellar-access` 0.8.0 `access_control/storage.rs:151-155` |
| M1 | Epoch records grow without bound through repeated closes | Medium | False positive | Each close writes one persistent entry, and no code loops over epochs. Anyone but the manager waits the minimum epoch duration, 1 to 30 days, or cannot seal if none is set. | `contracts/async-vault/src/epoch.rs:65-97`; `contracts/async-vault/src/guards.rs:408-420`; `contracts/async-vault/src/lib.rs:1062-1066` |
| M2 | A redemption priced at zero assets burns the holder's shares | Medium | Accepted | The fix for [#445](https://github.com/BootNodeDev/strata-vault-kit/issues/445): the shares go back to a holder who may take them, and are burned otherwise so the request settles. A verifier fault panics with `VerifierFailed` and the claim waits. | `contracts/async-vault/src/redeem.rs:58-117`; `contracts/async-vault/src/lock_policy.rs:137-151`; `a_zero_asset_redemption_the_holder_cannot_take_back_burns_and_settles` in `contracts/async-vault/src/test/settlement.rs` |
| M3 | A compliance contract whose binding views fail is accepted as external | Medium | Accepted | The design accepts an external module that does not answer `VaultBinding`, with its governance as a trust assumption. Installing it still needs the admin and the timelock, and its rules must list the token. | `contracts/share-token/src/guards.rs:99-133`; `rules_that_stop_answering_a_binding_view_are_installed_as_external` in `contracts/share-token/src/test_governance.rs` |
| M4 | The custodian setter skips the direct-change guard when reached through `apply` | Medium | False positive | The guard only stops the instant setter once setup closes; after that the timelocked path is the route. `apply` checks the change again, which refuses the vault's own address. | `contracts/async-vault/src/governance.rs:288-298`; `contracts/async-vault/src/guards.rs:156-160, 172-178`; `a_custodian_change_to_the_vault_is_refused_when_proposed_and_when_applied` in `contracts/async-vault/src/test/governance.rs` |
| M5 | Floor rounding leaves wind-down dust no holder can claim | Medium | Accepted | Each payment is the floor of a holder's total earnings minus what they were paid, so the dust stays under one unit per holder and does not grow with rounds. Rounding favours the vault, and what it keeps stays owed. | `contracts/async-vault/src/wind_down.rs:214-274`; `contracts/async-vault/src/treasury.rs:30-32`; `multiple_rounds_with_floor_dust_remain_solvent_for_last_claimant` in `contracts/async-vault/src/test/wind_down.rs` |
| L2 | `liquid_reserve` can go negative | Low | Accepted | A negative value is the signal that an issuer clawback took escrowed cash. The cover checks read it, `free_reserve` clamps it at zero and `uncovered` counts the shortfall. | `contracts/async-vault/src/treasury.rs:24-43`; `contracts/async-vault/src/guards.rs:332-350`; `a_round_claim_that_pays_nothing_needs_no_cover` in `contracts/async-vault/src/test/wind_down.rs` |
| L3 | The `short_wind_down` feature sets the wind-down delay to 0 | Low | Accepted | A test-only feature, off by default, that marks the build in its contract meta. Only the harness's wind-down test uses it; the threat model says nothing on chain refuses such a build. | `contracts/async-vault/src/wind_down.rs:24-28`; `contracts/async-vault/Cargo.toml:41-42`; `docs/THREAT_MODEL.md:686-689` |
| L4 | A zero-share refund leaves the epoch's deposit total unchanged | Low | False positive | After pricing, `total_deposited` records what was priced. The shares the refunded deposit never got leave `pending_mint_shares` as dust once the epoch's last deposit settles. | `contracts/async-vault/src/deposit.rs:84-95`; `contracts/async-vault/src/settlement.rs:113-131`; `a_refund_after_pricing_leaves_the_priced_total_unchanged` in `contracts/async-vault/src/test/deposit.rs` |
| L1 | A cleared report loses its price, so the next report always waits the governance delay | Low | False positive | `price_field` decodes the stored report as `Map<Symbol, i128>` and reads `nav_per_share`. The SDK's map conversion does not check value types, and `try_get` converts only that field, an `i128`. A test stores a report with fields of mixed types, clears it and gets the price back. Almanax's own triage called this one real. | `contracts/nav-oracle/src/state.rs:123-129`; `soroban-sdk` 28.0.0 `map.rs:176-188`; `an_earlier_shape_price_caps_the_next_report_after_setup` in `contracts/nav-oracle/src/test/governance.rs` |

## Soroban Security Portal

The [Soroban Security Portal](https://sorobansecurity.com) is a public database of
vulnerabilities found in audits of other Stellar projects, not a scanner. Of
its 954 published vulnerabilities, the 340 rated critical, high or medium were
grouped into 16 kinds, and each kind was checked against Strata.

On 1 and 3 December 2026 the portal listed the same 340 entries: none is dated
after 1 October 2026, and its own count of new entries is zero. The command
and the portal's data are in
[`evidence/soroban-security-portal`](./evidence/soroban-security-portal/command.txt),
the re-check in
[`rerun-81632ae.txt`](./evidence/soroban-security-portal/rerun-81632ae.txt).

| Kind | Example in the portal | Triage | Why | Where we checked |
| --- | --- | --- | --- | --- |
| A zero-asset redemption from a blocked holder stays stuck (P0A) | Found by this check on the Tranche 2 code | Fixed: [#445](https://github.com/BootNodeDev/strata-vault-kit/issues/445) in [#458](https://github.com/BootNodeDev/strata-vault-kit/pull/458), low | Returning the shares needs an eligible holder, and cancelling is closed once the epoch is priced, so the epoch never reconciled. The fix burns the shares and settles the request when the identity verifier answers that the holder is not eligible, or the compliance rules refuse the move back, as a wind-down claim does. | `contracts/async-vault/src/redeem.rs` `claim` → `deliver`; `a_zero_asset_redemption_the_holder_cannot_take_back_burns_and_settles` in `contracts/async-vault/src/test/settlement.rs` |
| Missing signature check | #735 Reflector | False positive | Every call that changes state asks for a signature: the holder's or role holder's on the vault, the provider's on its claim issuer, the investor's on its identity and on `onboard` and `attach`, the compliance authority's on `add_identity`, `batch_add_identity`, `remove_identity` and `lift_veto`, and governance's on every admin call. Listing a wallet checks that it owns the identity ([#488](https://github.com/BootNodeDev/strata-vault-kit/issues/488)), and a frozen account cannot spend an allowance ([#495](https://github.com/BootNodeDev/strata-vault-kit/issues/495)). | `contracts/async-vault/src/deposit.rs:21`; `redeem.rs:17`; `contracts/claim-issuer/src/lib.rs:88-115`; `contracts/investor-identity/src/lib.rs:65, 96`; `contracts/identity-registry/src/lib.rs:404, 441, 478, 641, 685, 733`; `contracts/sep40-feed/src/lib.rs:161-216` |
| Admin takeover or renounce | #746 Verseprop | False positive | `renounce_admin` always refuses and `set_role_admin` refuses. A new admin goes through the timelock and must accept, never during a wind-down. A claim issuer and an investor identity have one owner, set at construction, with no transfer. The SEP-40 feed follows the vault's governance. | `contracts/async-vault/src/lib.rs:1225, 1238`; `contracts/claim-topics/src/lib.rs:329-356`; `contracts/identity-registry/src/lib.rs:538-565`; `contracts/identity-verifier/src/lib.rs:405-432`; `contracts/sep40-feed/src/guards.rs:30-36` |
| Unauthorized upgrade | #305 Wombat, #456 Axelar | False positive | An upgrade is a timelocked change, checked when proposed and when applied. The identity contracts have no upgrade: a new version is a new deployment, swapped in through the timelock. | `contracts/async-vault/src/governance.rs:270-274`; `contracts/sep40-feed/src/governance.rs:71` |
| Front-running or repeating initialization | #618 EquitX | False positive | Every contract sets up in `__constructor`, once, in the transaction that creates it. The registry deploys each investor's identity from its own address, with a salt taken from the wallet, so nobody else can deploy at that address. | `contracts/async-vault/src/lib.rs:156`; `contracts/nav-oracle/src/lib.rs:409`; `contracts/sep40-feed/src/lib.rs:135`; `contracts/identity-registry/src/registry.rs:25-50` |
| Expired or archived storage | #1018 Peridot | False positive | The kit's own entries go through `strata-storage`, which extends them. OpenZeppelin extends its identity entries when it reads them. Each contract extends its instance on its calls, the topics contract also on the read every verification makes ([#494](https://github.com/BootNodeDev/strata-vault-kit/issues/494)). An archived entry keeps its value and comes back when a transaction restores it ([X11](./THREAT_MODEL.md#x11-storage-that-expires)). | `crates/strata-storage/src/lib.rs`; `contracts/claim-topics/src/lib.rs:549`; `contracts/investor-identity/src/lib.rs:117` |
| Instance storage that grows without limit | #834 HiYield | False positive | The only list in instance storage is the timelock queue, which refuses new entries once 16 wait. The identity contracts keep their lists in persistent entries, which OpenZeppelin caps at 15 topics and 50 issuers. | `crates/strata-timelock/src/queue.rs:12, 41`; `stellar-tokens` `claim_topics_and_issuers/mod.rs:335-336` |
| Loops that grow until they fail | #1029 Peridot, #559 GrantPicks | False positive | Epochs keep running totals, not lists of requests, so pricing and settlement never loop over holders. The verifier loops over at most 15 topics and 50 issuers, which only governance changes, and reads one claim id per pair, so an investor cannot add work. | `contracts/async-vault/src/epoch.rs`; `settlement.rs`; `contracts/identity-verifier/src/verification.rs:85-101` |
| Rounding and precision | #778 OctoLend | False positive | Both directions round down, so the vault never pays more than it holds; the dust is tracked. The SEP-40 price is the NAV shifted by the decimals difference and rounded down. | `contracts/async-vault/src/pricing.rs:23, 33`; `contracts/sep40-feed/src/price.rs` |
| Decimals mismatch between asset and shares | #484 Untangled, #841 HiYield | False positive | Setup requires the asset and the share token to have the same decimals. The feed reads both and shifts by the difference. | `contracts/async-vault/src/governance.rs:237`; `contracts/sep40-feed/src/quote.rs:52-55` |
| Arithmetic overflow | #494, #676 | False positive | The release build has `overflow-checks = true`. Pricing, the oracle's deviation check and the vault's `uncovered` use checked math; the feed answers no price on overflow. | `Cargo.toml:11`; `contracts/async-vault/src/pricing.rs:24`; `contracts/nav-oracle/src/guards.rs` `within_caps`; `contracts/sep40-feed/src/price.rs` |
| Missing value read as zero | #773 OctoLend | False positive | A default of zero is used only for running totals that start at zero; a missing contract address aborts with `NotInitialized`. A missing veto or protocol mark reads as false. The feed answers no price rather than a zero price; its `resolution` answers 0 when the oracle cannot be read, and its doc comment tells callers to check. | `contracts/async-vault/src/state.rs:72, 142, 152, 172, 180`; `contracts/identity-registry/src/registry.rs:139`; `contracts/sep40-feed/src/lib.rs:268-273` |
| Stale or manipulated price | #1025, #1038 Peridot | False positive | The vault prices only when the oracle reports a valid state, and the oracle enforces expiry, the band, the maximum move and the cooldown; #435 is fixed in [#459](https://github.com/BootNodeDev/strata-vault-kit/pull/459). The feed answers only while the oracle reports `Valid` and no wind-down is under way, for the report's own life ([#496](https://github.com/BootNodeDev/strata-vault-kit/issues/496)). | `contracts/async-vault/src/epoch.rs:33-36`; `contracts/nav-oracle/src/lib.rs:242-255`; `contracts/sep40-feed/src/quote.rs:31-71` |
| Failing call to another contract | #1022 Peridot | False positive | Calls to the oracle, the verifier, the registry, the topics contract, identities, issuers and tokens use the `try_` form. A failure becomes a named error, a safe default (the holder treated as delisted) or a fault (`Unavailable`), never a pass. The verifier refuses a registry or topics address that is not a contract. | `contracts/async-vault/src/pricing.rs:48`; `lock_policy.rs:39, 149`; `contracts/identity-verifier/src/verification.rs:41-125`; `contracts/sep40-feed/src/quote.rs` |
| Share price inflation by donation | #801 Alula, #486, #1036 | False positive | The share price comes from the oracle, not the vault's balance. A donation can only use up the deposit cap. | `contracts/async-vault/src/pricing.rs:42-55`; `contracts/sep40-feed/src/quote.rs:52` |
| Claiming twice | #920 Matrixdock, #1019 Peridot | False positive | Each request is marked claimed when paid and refused afterwards; a wind-down claim pays only what was earned minus what was paid. A signed claim names its identity, network, issuer, topic and a nonce, so it cannot be used again elsewhere. | `contracts/async-vault/src/deposit.rs:97`; `redeem.rs:94`; `wind_down.rs:223`; `contracts/claim-issuer/src/lib.rs:124-157` |
| Fee-on-transfer token | #944 SODAX, #1030 Peridot | Accepted | The deposit asset is assumed to be a Stellar Asset Contract, which charges no fee on transfer. Nothing checks it on chain, so an operator must not configure a token with fees. | `contracts/async-vault/src/deposit.rs:55` |

Slippage and sandwich attacks (Strata has no AMM) and off-chain event handling
(Strata has no backend) do not apply.

## Certora Sunbeam

Formal verification: each rule is checked for every input, and each rule that
asserts something has a companion check that its path can be reached. The
rules, the configuration and each job are in
[`evidence/certora/`](./evidence/certora/README.md).

| Rule | Contract | Result | Triage | Job |
| --- | --- | --- | --- | --- |
| A deposit gets the exact rounded-down share amount | vault | Proven | No finding | `deposit_shares_is_exact_floor` · 92aefc71 |
| A redemption pays the exact rounded-down asset amount | vault | Proven | No finding | `redeem_assets_is_exact_floor` · 92aefc71 |
| Free reserve is never negative | vault | Proven | No finding | `free_reserve_never_negative` · 15dd4efa |
| A new price sits inside the band | oracle | Proven | No finding | `band_guard_enforces_band` · 0ae1a3f9 |
| Only a valid oracle config is accepted | oracle | Proven | No finding | `config_guard_admits_only_valid` · 0ae1a3f9 |
| A new report waits for the cooldown | oracle | Proven | No finding | `cooldown_guard_enforces_wait` · 0ae1a3f9 |
| A new price moves by no more than the maximum (1) | oracle | Proven | No finding | `deviation_guard_enforces_cap_summarized` · cc2caae2 · 8b148c6b |
| A report that passed `attest` is never stale inside its cooldown | oracle | Proven | Fixed: [#435](https://github.com/BootNodeDev/strata-vault-kit/issues/435) in [#459](https://github.com/BootNodeDev/strata-vault-kit/pull/459) | `fresh_report_never_stale_in_cooldown`, `expiry_guard_covers_cooldown`, `instant_config_change_keeps_report_outliving_cooldown` · 0ae1a3f9 |
| After a clear, a move within the caps waits the cooldown, and never in the clear's ledger | oracle | Proven | No finding | `clear_wait_within_caps_waits_cooldown`, `clear_wait_never_same_second` · 770492ec |
| After a clear, every report waits a full cooldown (2) | oracle | Violated | Open: see the [remediation plan](#remediation-plan) | `clear_wait_always_waits_cooldown` · 770492ec; `clear_wait_cooldown_when_delay_covers_it` · 417001fc |
| A governance change waits its delay | share token | Proven | No finding | `apply_waits_for_delay` · 881d5043 |
| Minting adds the amount and needs the manager (3) | share token | Violated | False positive | `mint_adds_amount_to_supply`, `mint_needs_manager_auth` · 881d5043 |
| The cap for any last price; a jump beyond the caps waits the delay (4) | oracle | Violated | False positive | `deviation_guard_enforces_cap_any_last`, `clear_wait_beyond_caps_waits_delay` · 770492ec |
| Burning takes the amount and needs the manager (5) | share token | Violated | Not decided | `burn_takes_amount_from_supply`, `burn_needs_manager_auth` · 881d5043 |
| A deposit then a redemption never returns more than went in | vault | No result | Not decided | `pricing_round_trip_never_gains`, timed out · 92aefc71 |
| A zero-share refund is covered once a redemption claim settles | vault | No result | Not decided | `issue434_core_refund_covered`, timed out · 15dd4efa |
| A full `attest`, a clear, token transfers and the frozen spender ([#495](https://github.com/BootNodeDev/strata-vault-kit/issues/495)) | oracle, share token | No result | Not decided | No path reachable · 417001fc · 3ba82a5f |

1. For every last price above zero, which every stored report has: `attest`
   checks the band before the move (`contracts/nav-oracle/src/lib.rs:636-644`),
   and `valid_config` requires `min_answer >= MIN_ANSWER > 0`
   (`contracts/nav-oracle/src/guards.rs:18`). The rule replaces the `i128`
   division in `within_caps` with its bounds; `per_bps_matches_division`
   proves the real division meets them.
2. After a clear, a jump beyond the caps waits the governance delay, which can
   be shorter than the cooldown. The prover shows the wait holds whenever the
   delay covers the cooldown.
3. The prover reports its own imprecision in the counterexample. `mint` needs
   the manager role and its signature (`contracts/share-token/src/contract.rs:681-682`),
   and `mint_shares` adds the amount to supply and balance (`contract.rs:1198`).
4. Both follow from the arithmetic of `within_caps`. The counterexamples carry
   no values, and a native comparison of the code with the rule's formula on
   20 million inputs, the `i128` extremes included, found no difference
   ([`within_caps_check.rs`](./evidence/certora/within_caps_check.rs)).
5. The counterexample was not decoded. `burn` has the same manager guard
   (`contract.rs:779-780`).

"No result" is not a pass. The contracts use `soroban-sdk` 28, and Certora's
specification library (`cvlr-soroban`) supports only 26. The run used a copy
with that one requirement raised. It compiles, but with it the prover returns
no struct read from storage, so rules over a full `attest`, a clear or the
vault's flows have no reachable path, and it tracks some host calls
imprecisely. The rules for the identity stack and the SEP-40 feed are not
written.

## Remediation plan

No critical, high or medium finding from any tool is open. The three bugs the
Tranche 2 sweep found or confirmed are fixed.

| Item | Severity | Fix | Who | Tracked in | By |
| --- | --- | --- | --- | --- | --- |
| A zero-share deposit refund blocked by cash dust | Medium | Each side of an epoch releases its rounding remainder once its own last request settles, so the refund pays | Strata team (BootNode) | [#434](https://github.com/BootNodeDev/strata-vault-kit/issues/434) | Fixed in [#458](https://github.com/BootNodeDev/strata-vault-kit/pull/458) |
| A zero-asset redemption from a delisted holder stays stuck (P0A) | Low | Burn the shares and settle the request when the verifier answers that the holder is not eligible, or the compliance rules refuse the move back | Strata team (BootNode) | [#445](https://github.com/BootNodeDev/strata-vault-kit/issues/445) | Fixed in [#458](https://github.com/BootNodeDev/strata-vault-kit/pull/458) |
| A stale report cannot be replaced inside its cooldown | Medium | Refuse a report that would expire before the cooldown ends. A timelocked raise of the cooldown can still leave a short stale window, no longer than the new cooldown ([O4](./THREAT_MODEL.md#o4-the-feed-goes-stale)) | Strata team (BootNode) | [#435](https://github.com/BootNodeDev/strata-vault-kit/issues/435) | Fixed in [#459](https://github.com/BootNodeDev/strata-vault-kit/pull/459) |
| After a clear, a jump beyond the caps can land before one cooldown | Low | Wait the longer of the governance delay and the cooldown, or state in the oracle's docs that "one report per cooldown" does not hold across a clear. It needs a pause and a clear first | Strata team (BootNode) | [#525](https://github.com/BootNodeDev/strata-vault-kit/issues/525) | No date |
| Who picks the pricing report | Medium (Almanax, Tranche 2), accepted | Run a keeper that fulfils each epoch as soon as its notice ends | The operator of each deployment | [O13](./THREAT_MODEL.md#o13-choosing-which-report-prices-an-epoch); [STRIDE Tamper.3.R.2](./STRIDE-threat-model.md#what-are-we-going-to-do-about-it) | Before going live |
| Rules Certora could not decide | Not decided | Rerun once `cvlr-soroban` supports `soroban-sdk` 28, and write rules for the identity stack and the SEP-40 feed | Strata team (BootNode) | [STRIDE IP.7](./STRIDE-threat-model.md#investigation-points) | No date |
