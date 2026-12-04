# Security scan

The results of the self-service security tools from
[Stellar's list](https://developers.stellar.org/docs/tools/developer-tools/security-tools)
on Strata's contracts, every finding with its triage, and the plan for what
stays open. Scout is the tool of record: its version, command and raw report
are below. Three more ran on the same code: Almanax, Certora Sunbeam, and a
check against the Soroban Security Portal. On the final code, Scout and the
portal check have run again;
[Re-running on the final code](#re-running-on-the-final-code) says what
Almanax and Certora Sunbeam need.

Every finding was checked by hand against the code. A tool's severity is its
own label; the triage is ours.

## Scope

- **First run: code.** The `tranche2` tag, commit `db90b95`. Almanax, Certora
  and the portal check ran on it on 10 November 2026. Scout ran on 12 November
  2026 on a copy of commit `56b22d1`, whose contracts, crates and lockfile are
  the same as the tag's.
- **First run: contracts.** `async-vault`, `share-token`, `nav-oracle`,
  `identity-verifier` (then an allowlist stub) and `compliance`, and the shared
  crates `strata-bindings`, `strata-storage` and `strata-timelock`.
- **Re-run on the final code.** Commit `019394a`. Its contracts and crates are
  the same as the `tranche-3` branch at `c57fd07`, except for tests. It adds
  the identity stack (`identity-registry`, `claim-topics`, `claim-issuer`,
  `investor-identity` and the production `identity-verifier`), the
  `sep40-feed` contract and its `sep40` crate, and seven contract changes
  merged since the first run (listed under the portal check). The portal check
  ran again on 1 December 2026 and Scout on 2 December 2026. Almanax and
  Certora Sunbeam did not: their results below are from the first run, on the
  Tranche 2 code, and do not cover the identity stack or the SEP-40 feed.
- **Not covered.** The web app, the deployment scripts and settings, and the
  OpenZeppelin libraries themselves. This is an automated sweep with a manual
  triage, not an audit.

## Result

- On the final code, neither Scout nor the portal check found a real bug.
  Scout reports 41 hits, against 28 on the first run: 3 are gone, 25 remain
  with the same triage, and 16 are new, in code the first run did not have.
  Almanax and Certora Sunbeam have not run on it.
- On the first run, every critical, high and medium finding from Scout and
  Almanax is a false positive or behaviour the design chose.
- One new bug, rated low: a zero-asset redemption from a delisted holder stays
  stuck ([#445](https://github.com/BootNodeDev/strata-vault-kit/issues/445)).
  Fixed in [#458](https://github.com/BootNodeDev/strata-vault-kit/pull/458).
- Certora proved the pricing and oracle guard math, reproduced the known
  [#434](https://github.com/BootNodeDev/strata-vault-kit/issues/434), and showed
  the state behind [#435](https://github.com/BootNodeDev/strata-vault-kit/issues/435)
  is reachable. Both are medium bugs, fixed in
  [#458](https://github.com/BootNodeDev/strata-vault-kit/pull/458) and
  [#459](https://github.com/BootNodeDev/strata-vault-kit/pull/459).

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
- **Two runs, same image, steps and command.** Each is one run over the whole
  Cargo workspace.
  - **Final code.** 2 December 2026, commit `019394a`. Scout reports 16 crates
    analysed: the ten contracts, the shared crates `strata-bindings`,
    `strata-storage`, `strata-timelock` and `sep40`, the test double
    `allowlist-verifier` (never deployed), and the example `sep40-consumer`
    (not part of the kit). Raw report in
    [`evidence/scout/final-code/`](./evidence/scout/final-code/command.txt).
  - **First run.** 12 November 2026, a copy of commit `56b22d1`, whose
    contracts are the same as the `tranche2` tag's. Eight crates: the five
    contracts of the time and the three shared crates. Raw report in
    [`evidence/scout/`](./evidence/scout/command.txt).
- **Command.**

  ```sh
  docker run --rm --platform linux/amd64 \
    -e INPUT_TARGET=/scoutme -e INPUT_SCOUT_ARGS="--output-format json,md" \
    -v "<copy of the repository>:/scoutme" coinfabrik/scout:0.3.17
  ```

  It runs on a copy of the repository so its build output stays out of the
  working tree. A git hook works around a branch rename in one of Scout's
  dependencies: dylint checks out rust-clippy's `master` branch, which is now
  `main`. Each run's `command.txt` has every step.
- **Raw reports.** For each run, `scout-report.json`, `scout-report.md` and the
  console output `scout-console.log`, in the folders above. The summary list at
  the top of each markdown report miscounts categories; its sections and the
  JSON give the right counts.

On the final code: 41 hits from 7 detectors, none of them a real bug. Against
the first run's 28, matched by detector, file and code:

- **3 gone.** `contracts/async-vault/src/treasury.rs:38` (`uncovered`) and
  `contracts/nav-oracle/src/guards.rs:148-149` (the deviation check) now use
  checked arithmetic
  ([#498](https://github.com/BootNodeDev/strata-vault-kit/issues/498),
  [#497](https://github.com/BootNodeDev/strata-vault-kit/issues/497)).
- **25 remain**, the same code with the same triage; some lines moved. The
  tables below give each hit's line in both runs.
- **16 new**, all in code the first run did not have: one Soroban-version hit
  for each of the eight new crates, the pending-change list of the four new
  governed contracts, two subtractions in the SEP-40 feed's price conversion,
  the list of claims `onboard` takes, and `lift_veto`'s event.

In the seven areas changed since the first run, the only difference is the
three lines gone. No hit falls on the lines the other changes touched: the
registry's ownership check, the topics contract's read, the share token's
`transfer_from`, the SEP-40 feed's quote and the three doc comments.

### Integer overflow or underflow: 8 hits, Scout "Critical", false positive

The release build sets `overflow-checks = true` ([`Cargo.toml`](../Cargo.toml)),
so an overflow aborts the transaction instead of producing a wrong number. None
of these lines can reach the limits with real values.

| Location | First run | Code | Why it cannot overflow |
| --- | --- | --- | --- |
| `contracts/async-vault/src/treasury.rs:25` | Same line | `held(e) - state::cancellable_escrow(e)` | Two amounts of the deposit asset, bounded by its supply |
| `contracts/async-vault/src/treasury.rs:31` | Same line | `(liquid_reserve(e) - state::committed(e) - wind_down::owed(e)).max(0)` | Amounts of the asset; the result stops at zero |
| `contracts/async-vault/src/lock_policy.rs:158` | Line 100 | `(balance - frozen).max(0)` | Share amounts; the result stops at zero |
| `contracts/async-vault/src/wind_down.rs:173` | Line 188 | `wd.round += 1` | A `u32` round counter: about 4 billion rounds |
| `crates/strata-timelock/src/queue.rs:53` | Same line | `id + 1` | A `u32` change id: about 4 billion proposals |
| `contracts/async-vault/src/governance.rs:185` | Line 181 | `i + 1` | An index in a check over four addresses |
| `contracts/sep40-feed/src/price.rs:14` | New | `share_decimals - asset_decimals` | Runs only when `share_decimals >= asset_decimals` |
| `contracts/sep40-feed/src/price.rs:17` | New | `asset_decimals - share_decimals` | Runs only in the other branch, where `asset_decimals > share_decimals` |

Gone since the first run, because the code now uses checked arithmetic:
`contracts/async-vault/src/treasury.rs:38`
(`(state::committed(e) - liquid_reserve(e)).max(0)`, now `checked_add` and
`checked_sub` in `uncovered`), and `contracts/nav-oracle/src/guards.rs:148` and
`:149` (`nav_per_share - last.nav_per_share` and
`last.nav_per_share * (bps as i128) / BPS_DENOM`, now `checked_mul` and
`abs_diff` in `within_caps`).

### Storage operation without access control: 9 hits, Scout "Medium", false positive

None of the nine lets an outsider grow storage or make others' calls fail.

| Location | First run | Code | Why |
| --- | --- | --- | --- |
| `crates/strata-timelock/src/queue.rs:51` | Same line | `open.push_back(id)` when a change is proposed | Only the admin proposes, and the queue refuses a new entry once 16 wait (`MAX_PENDING`, checked at `queue.rs:41`) |
| `contracts/async-vault/src/governance.rs:334` | Line 312 | `out.push_back` in `pending()` | A list built in memory for a read-only view, over at most 16 ids |
| `contracts/compliance/src/governance.rs:173` | Line 145 | `out.push_back` in `pending()` | Same |
| `contracts/nav-oracle/src/governance.rs:162` | Line 157 | `out.push_back` in `pending()` | Same |
| `contracts/share-token/src/governance.rs:174` | Same line | `out.push_back` in `pending()` | Same |
| `contracts/identity-registry/src/governance.rs:180` | New | `out.push_back` in `pending()` | Same |
| `contracts/claim-topics/src/governance.rs:203` | New | `out.push_back` in `pending()` | Same |
| `contracts/identity-verifier/src/governance.rs:169` | New | `out.push_back` in `pending()` | Same |
| `contracts/sep40-feed/src/governance.rs:89` | New | `out.push_back` in `pending()` | Same |

### List parameter not validated: 1 hit, new, Scout "Medium", false positive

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
The first run saw `26.1.1` against `29.0.1`, with OpenZeppelin `0.7.2`, in its
eight crates. The eight new hits are in `identity-registry`, `claim-topics`,
`claim-issuer`, `investor-identity`, `sep40-feed`, `sep40`,
`allowlist-verifier` and `sep40-consumer`.

### No event on a storage change: 5 hits, Scout "Enhancement", false positive

| Location | First run | Entrypoint | Events it publishes |
| --- | --- | --- | --- |
| `contracts/async-vault/src/lib.rs:884` | Line 891 | `claim_deposit` | `DepositClaimed`, or `DepositRefunded`; `EpochSharesReconciled` for the epoch's last deposit and `EpochReconciled` when the epoch settles |
| `contracts/async-vault/src/lib.rs:916` | Line 923 | `cancel_deposit` | `DepositCancelled` |
| `contracts/async-vault/src/lib.rs:951` | Line 956 | `cancel_redeem` | `RedeemCancelled` |
| `contracts/async-vault/src/lib.rs:1031` | Line 1030 | `claim_redeem` | `RedeemClaimed`, or `RedeemCancelled` when a zero-asset claim returns the shares; `EpochCashReconciled` for the epoch's last redemption and `EpochReconciled` when the epoch settles |
| `contracts/identity-registry/src/lib.rs:478` | New | `lift_veto` | `VetoSet` with `vetoed: false`, when a veto existed; with none, nothing changes and nothing is published |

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

`crates/strata-bindings/src/errors.rs:54` (line 39 in the first run). The
`assert!` sits inside a `const _: () = { … }` block, so it runs when the crate
compiles: it stops the build if two contracts' error-code ranges overlap, and
never runs on chain.

### Unused return enum: 1 hit, Scout "Minor", accepted

`contracts/async-vault/src/lib.rs:1338` (line 1307 in the first run),
`Ok(governance::clock(e))`. `clock()` returns a `Result` because it implements
the shared `TimelockHost` trait, where another contract's clock can fail. The
vault's never does; the `Result` costs nothing.

## Almanax

An AI auditor that reads the whole repository. 12 findings, all closed.

| Id | Finding | Almanax | Triage | Why | Where we checked |
| --- | --- | --- | --- | --- | --- |
| A1 | The constructor can be called after deploy and reset the admin | High | False positive | `__constructor` runs only when the contract is created and never again, not even on an upgrade. Even if it ran, OpenZeppelin's `set_admin` refuses when an admin exists. | `contracts/share-token/src/contract.rs:48-66`; `stellar-access` `access_control/storage.rs:151-155` |
| A2 | The compliance hooks do not check the token's signature | Medium | False positive | The hooks `transferred`, `created` and `destroyed` start with `require_auth_from_bound_token`: only the bound token can call them. | `contracts/compliance/src/lib.rs:468-529`; `stellar-tokens` `rwa/compliance/storage.rs:194, 224, 254, 361-369` |
| A3 | Cancellation reopens when the oracle becomes unreadable | Medium | Accepted | The design reopens cancellation when the vault can no longer price a sealed epoch, so escrow is never stuck behind a dead feed. Only trusted roles or a report's expiry make the feed unreadable, and anyone can price while it is readable. | `contracts/async-vault/src/epoch.rs:28-63`; design doc, cancellation |
| A4 | Anyone can time which report prices an epoch | Medium | Accepted | An epoch is priced at the latest valid report at fulfil time. Requests are fixed at the seal; the only choice left is among reports accepted after it, limited by the cooldown and the maximum move. A keeper that fulfils as soon as the notice ends removes the choice (remediation plan). | `contracts/async-vault/src/epoch.rs:45-151`; `contracts/async-vault/src/lib.rs:1098` |
| A5 | The custodian can be set to the vault itself | Medium | False positive | A custodian change is checked when proposed and again when applied, and both refuse the vault's own address with `InvalidCustodian`. | `contracts/async-vault/src/treasury.rs:10-74`; `contracts/async-vault/src/guards.rs:159-163` |
| A6 | Anyone can finalize a wind-down round and lock reserves | Medium | Accepted | Finalizing is open so the operator cannot stall payouts once the cash is in. It uses only free reserve, which already leaves out priced redemptions and escrow that can still be cancelled. | `contracts/async-vault/src/wind_down.rs:163-200`; `contracts/async-vault/src/treasury.rs:30-31` |
| A7 | Settlement entries can be spammed in each epoch | Medium | False positive | Only the manager seals at will; anyone else waits the minimum epoch duration, 1 to 30 days, or cannot seal if none is set. Requests need a listed holder and real escrow, entries are never looped over, and the writer pays their rent. | `contracts/async-vault/src/settlement.rs:24-74`; `contracts/async-vault/src/lib.rs:1061` |
| A8 | Shares are minted without a compliance check | Medium | False positive | The share token's `mint` goes through `mint_shares`, which refuses a frozen holder, checks the identity verifier and runs the compliance contract's `created` hook; a module that refuses fails the mint. | `contracts/async-vault/src/deposit.rs:104-106`; `contracts/share-token/src/contract.rs:1187-1201` |
| A9 | Persistent storage grows with each request | Low | False positive | Each entry needs the holder's signature, a listing, real escrow and room under the deposit cap, one per side per epoch. Entries are never looped over, the creator pays the rent, and untouched ones archive. | `contracts/async-vault/src/state.rs:112-134`; `contracts/async-vault/src/deposit.rs:17-28` |
| A10 | The NAV pause can be lost when a key expires | Low | False positive | Instance storage is one ledger entry with one lifetime. If it archives, the whole contract stops until it is restored, and restoring brings the pause back. | `contracts/nav-oracle/src/state.rs`, `nav_paused` |
| A11 | Position storage has no bound | Low | False positive | One entry per holder, written only by that holder's own signed call, never looped over. It must outlive a single payout, since the holder takes part in every later round. | `contracts/async-vault/src/wind_down.rs:146-274` |
| A12 | Settlement amounts accept negative values | Low | False positive | Every caller passes zero or a pricing result built from stored positive amounts and a positive price; no entrypoint forwards a caller's amount. A total that would go below zero aborts with `AccountingMismatch`. | `contracts/async-vault/src/settlement.rs:76-101`; `contracts/async-vault/src/state.rs:10-14` |

**Not re-run on the final code.** Almanax is an online service that needs an
account, and none was set up for the re-run on 1 December 2026. The 12
findings above are from 10 November 2026, on the Tranche 2 code; Almanax has
not read the identity stack or the SEP-40 feed. Of the seven contract changes
since, one touches a finding's area: wind-down rounds now count as uncovered
([#498](https://github.com/BootNodeDev/strata-vault-kit/issues/498)). A6's
triage still holds, because finalizing a round still uses only free reserve,
which already left out what rounds owe.

## Soroban Security Portal

The [Soroban Security Portal](https://sorobansecurity.com) is a public database of
vulnerabilities found in audits of other Stellar projects, not a scanner. Of
its 954 published vulnerabilities, the 340 rated critical, high or medium were
grouped into 16 kinds, and each kind was checked against Strata.

### First check, on the Tranche 2 code

| Kind | Example in the portal | Triage | Why | Where we checked |
| --- | --- | --- | --- | --- |
| A zero-asset redemption from a blocked holder stays stuck (P0A) | Found while checking rounding and claims | Fixed: [#445](https://github.com/BootNodeDev/strata-vault-kit/issues/445) in [#458](https://github.com/BootNodeDev/strata-vault-kit/pull/458), low | Returning the shares needs an eligible holder, and cancelling is closed once the epoch is priced. The epoch then never reconciles, which also defeats the fix for #434. The fix burns the shares and settles the request when the identity verifier answers that the holder is not eligible, or the compliance rules refuse the move back, as a wind-down claim does. | `contracts/async-vault/src/redeem.rs` `claim` → `deliver`; `contracts/async-vault/src/guards.rs:356-365` |
| Missing signature check | #735 Reflector | False positive | Every entrypoint that moves funds or changes state asks the holder or the role holder to sign first. | `contracts/async-vault/src/deposit.rs:21`; `redeem.rs:17`; `lib.rs:1062` |
| Admin takeover or renounce | #746 Verseprop | False positive | `renounce_admin` always refuses, `set_role_admin` refuses, and a new admin goes through the timelock and must accept. | `contracts/async-vault/src/lib.rs:1223, 1236` |
| Unauthorized upgrade | #305 Wombat, #456 Axelar | False positive | An upgrade is a timelocked change, checked when proposed and when applied. | `contracts/async-vault/src/governance.rs:270-274` |
| Front-running or repeating initialization | #618 EquitX | False positive | Setup runs in `__constructor`, once, in the transaction that creates the contract. There is no `initialize` to front-run. | `contracts/async-vault/src/lib.rs:144`; `contracts/nav-oracle/src/lib.rs:392` |
| Expired or archived storage | #1018 Peridot | False positive | Every read and write goes through `strata-storage`, which extends the entry's lifetime. | `crates/strata-storage/src/lib.rs` |
| Instance storage that grows without limit | #834 HiYield | False positive | The only list in instance storage is the timelock queue, which refuses new entries once 16 wait. | `crates/strata-timelock/src/queue.rs:12, 41` |
| Loops that grow until they fail | #1029 Peridot, #559 GrantPicks | False positive | Epochs keep running totals, not lists of requests, so pricing and settlement never loop over holders. | `contracts/async-vault/src/epoch.rs`; `settlement.rs` |
| Rounding and precision | #778 OctoLend | False positive | Both directions round down, so the vault never pays more than it holds; the dust is tracked. | `contracts/async-vault/src/pricing.rs:23, 33` |
| Decimals mismatch between asset and shares | #484 Untangled, #841 HiYield | False positive | Setup requires the asset and the share token to have the same decimals. | `contracts/async-vault/src/governance.rs:215` |
| Arithmetic overflow | #494, #676 | False positive | The release build has `overflow-checks = true`, and pricing uses checked math that fails with `AmountTooLarge`. | `Cargo.toml:11`; `contracts/async-vault/src/pricing.rs:24` |
| Missing value read as zero | #773 OctoLend | False positive | A default of zero is used only for running totals that start at zero; a missing contract address aborts with `NotInitialized`. | `contracts/async-vault/src/state.rs:72, 142, 152, 172, 180` |
| Stale or manipulated price | #1025, #1038 Peridot | False positive | The vault prices only when the oracle reports a valid state, and the oracle enforces expiry, the band, the maximum move and the cooldown. The known gap was #435, fixed in [#459](https://github.com/BootNodeDev/strata-vault-kit/pull/459). | `contracts/async-vault/src/epoch.rs:33-36`; `contracts/nav-oracle/src/guards.rs:142-150` |
| Failing call to another contract | #1022 Peridot | False positive | Calls to the oracle and the verifier use the `try_` form and turn a failure into a named error or a safe default (the holder treated as delisted). | `contracts/async-vault/src/pricing.rs:48`; `epoch.rs:33`; `lock_policy.rs:27` |
| Share price inflation by donation | #801 Alula, #486, #1036 | False positive | The share price comes from the oracle, not the vault's balance. A donation can only use up the deposit cap. | `contracts/async-vault/src/pricing.rs:42-55` |
| Claiming twice | #920 Matrixdock, #1019 Peridot | False positive | Each request is marked claimed when paid and refused afterwards. | `contracts/async-vault/src/deposit.rs:95`; `redeem.rs:88`; `wind_down.rs:239` |
| Fee-on-transfer token | #944 SODAX, #1030 Peridot | Accepted | The deposit asset is assumed to be a Stellar Asset Contract, which charges no fee on transfer. Nothing checks it on chain, so an operator must not configure a token with fees. | `contracts/async-vault/src/deposit.rs:55` |

Slippage and sandwich attacks (Strata has no AMM) and off-chain event handling
(Strata has no backend) do not apply.

### Re-check on the final code

Run on 1 December 2026 on commit `019394a`. The portal still lists the same
340 critical, high and medium entries: none is dated after 1 October 2026, and
its own count of new entries is zero. So the 16 kinds above are still the whole
list. Each was checked again, against the identity stack and the SEP-40 feed,
which the first check did not cover, and against the seven contract changes
merged since it:

- the registry checks that a wallet owns the identity it is listed under
  ([#488](https://github.com/BootNodeDev/strata-vault-kit/issues/488));
- the topics contract extends its instance on the read every verification
  makes ([#494](https://github.com/BootNodeDev/strata-vault-kit/issues/494));
- the share token refuses a frozen spender in `transfer_from`
  ([#495](https://github.com/BootNodeDev/strata-vault-kit/issues/495));
- the SEP-40 feed quotes a report for its own life
  ([#496](https://github.com/BootNodeDev/strata-vault-kit/issues/496));
- a report after a cleared one waits the cooldown or the timelock
  ([#497](https://github.com/BootNodeDev/strata-vault-kit/issues/497));
- wind-down rounds count as owed in `uncovered`
  ([#498](https://github.com/BootNodeDev/strata-vault-kit/issues/498));
- three doc comments corrected
  ([#501](https://github.com/BootNodeDev/strata-vault-kit/issues/501)).

No new finding. The command and the portal's data are in
[`evidence/soroban-security-portal`](./evidence/soroban-security-portal/command.txt).

| Kind | Triage | Why, on the final code | Where we checked |
| --- | --- | --- | --- |
| A zero-asset redemption from a blocked holder stays stuck (P0A) | Fixed, unchanged | The fix in the first table holds. No new contract touches redemption claims. | `contracts/async-vault/src/redeem.rs`; `a_zero_asset_redemption_the_holder_cannot_take_back_burns_and_settles` in `contracts/async-vault/src/test/settlement.rs` |
| Missing signature check | False positive | Every call that changes state asks for a signature: the provider's on its claim issuer, the investor's on its identity and on `onboard` and `attach`, the compliance authority's on `add_identity`, `batch_add_identity`, `remove_identity` and `lift_veto`, and governance's on every admin call, the SEP-40 feed's change queue included. Since the first check, listing a wallet also checks that it owns the identity (#488), and a frozen account cannot spend an allowance (#495). | `contracts/claim-issuer/src/lib.rs:88-115`; `contracts/investor-identity/src/lib.rs:65, 96`; `contracts/identity-registry/src/lib.rs:404, 441, 478, 641, 685, 733`; `contracts/claim-topics/src/lib.rs:404-534`; `contracts/sep40-feed/src/lib.rs:161-216` |
| Admin takeover or renounce | False positive | The topics, registry and verifier contracts take their admin at construction and offer no `renounce_admin`. After setup a hand-over waits for the vault's timelock, and the nominee must accept, never during a wind-down. A claim issuer and an investor identity have one owner, set at construction, with no transfer. The SEP-40 feed has no admin of its own: it follows the vault's governance. | `contracts/claim-topics/src/lib.rs:329-356`; `contracts/identity-registry/src/lib.rs:538-565`; `contracts/identity-verifier/src/lib.rs:405-432`; `contracts/sep40-feed/src/guards.rs:30-36` |
| Unauthorized upgrade | False positive | The identity contracts have no upgrade: a new version is a new deployment, swapped in through the timelock. The SEP-40 feed upgrades only through its change queue, signed by the vault's governance and timelocked on the vault's clock. | `contracts/sep40-feed/src/governance.rs:71`; `contracts/sep40-feed/src/lib.rs:161-216` |
| Front-running or repeating initialization | False positive | Every new contract sets up in `__constructor`. The SEP-40 feed binds its vault and closes its setup there. The registry deploys each investor's identity from its own address, with a salt taken from the wallet, so nobody else can deploy at that address. | `contracts/sep40-feed/src/lib.rs:135`; `contracts/identity-registry/src/registry.rs:25-50` |
| Expired or archived storage | False positive | The kit's own entries go through `strata-storage`, which extends them. OpenZeppelin extends its identity entries when it reads them, and the kit reads back each one it creates. Each new contract extends its instance on its calls; the topics contract now also on the read every verification makes (#494). An archived persistent entry or instance keeps its value and comes back when a transaction restores it ([X11](./THREAT_MODEL.md#x11-storage-that-expires)). | `crates/strata-storage/src/lib.rs`; `contracts/claim-topics/src/extend.rs`; `contracts/claim-topics/src/lib.rs:549`; `contracts/investor-identity/src/lib.rs:117` |
| Instance storage that grows without limit | False positive | The identity contracts keep their lists in persistent entries, which OpenZeppelin caps at 15 topics and 50 issuers. Each wallet's link and veto, and each protocol address, is its own entry. The instance holds the timelock queue, capped at 16, and single values. | `contracts/identity-registry/src/registry.rs`; `contracts/identity-verifier/src/protocol.rs`; `stellar-tokens` `claim_topics_and_issuers/mod.rs:335-336` |
| Loops that grow until they fail | False positive | The verifier loops over the required topics and each topic's trusted issuers, at most 15 and 50, and only governance changes them, through the timelock. It reads one claim id per topic and issuer, never the identity's list, so an investor cannot add work. | `contracts/identity-verifier/src/verification.rs:85-101` |
| Rounding and precision | False positive | The SEP-40 price is the oracle's NAV, shifted by the decimals difference and rounded down. The vault requires equal decimals, so the kit never shifts. | `contracts/sep40-feed/src/price.rs` |
| Decimals mismatch between asset and shares | False positive | The feed reads both tokens' decimals and shifts by the difference. | `contracts/sep40-feed/src/price.rs`; `contracts/sep40-feed/src/quote.rs:52-55` |
| Arithmetic overflow | False positive | The feed uses `checked_pow` and `checked_mul` and answers no price on overflow. Since the first check, the oracle's deviation check (#497) and the vault's `uncovered` (#498) use checked arithmetic too. | `contracts/sep40-feed/src/price.rs`; `contracts/nav-oracle/src/guards.rs` `within_caps`; `contracts/async-vault/src/treasury.rs` `uncovered` |
| Missing value read as zero | False positive | A missing veto or protocol mark reads as false, the right default. The feed answers no price rather than a zero price. Its `resolution` answers 0 when the oracle cannot be read, and its doc comment tells callers to check for 0 before dividing. | `contracts/identity-registry/src/registry.rs:139`; `contracts/identity-verifier/src/protocol.rs:16`; `contracts/sep40-feed/src/lib.rs:268-273` |
| Stale or manipulated price | False positive | The feed answers only while the oracle reports `Valid` and no wind-down is under way, stamped with the report's attestation time, for the report's own life (#496). A report after a cleared one waits the cooldown, or the timelock for a bigger jump (#497). | `contracts/sep40-feed/src/quote.rs:31-71`; `contracts/nav-oracle/src/guards.rs` `jump_after_clear_allowed` |
| Failing call to another contract | False positive | The verifier calls the registry, the topics contract, each identity and each issuer with `try_`, and turns a failure into a fault (`Unavailable`), never a refusal. The feed reads the vault, the oracle and the tokens with `try_` and answers no price. | `contracts/identity-verifier/src/verification.rs:49-125`; `contracts/sep40-feed/src/quote.rs` |
| Share price inflation by donation | False positive | The feed's price comes from the oracle, not a balance. | `contracts/sep40-feed/src/quote.rs:52` |
| Claiming twice | False positive | No new contract pays anything. A signed claim names its identity, so it cannot be used for another. | `contracts/claim-issuer/src/lib.rs:124-157` |
| Fee-on-transfer token | Accepted, unchanged | No new contract moves the deposit asset. | None |

## Certora Sunbeam

Formal verification: each rule is checked for every input, and each rule that
asserts something has a companion check that its path can be reached. The rules
and the jobs are not committed; each line gives the job id.

| Rule | Contract | Result | Triage | Job |
| --- | --- | --- | --- | --- |
| A deposit gets the exact rounded-down share amount | vault | Proven | No finding | `deposit_shares_is_exact_floor` · 3060a11a · 27b09142 |
| A redemption pays the exact rounded-down asset amount | vault | Proven | No finding | `redeem_assets_is_exact_floor` · 3060a11a |
| A deposit then a redemption never returns more than went in | vault | Proven | No finding | `pricing_round_trip_never_gains` · 3060a11a |
| A new price moves by no more than the maximum | oracle | Proven | No finding | `deviation_guard_enforces_cap` · b3c20188 |
| A new price sits inside the band | oracle | Proven | No finding | `band_guard_enforces_band` · c4b67354 |
| Only a valid oracle config is accepted | oracle | Proven | No finding | `config_guard_admits_only_valid` · e9b55faa |
| A new report waits for the cooldown | oracle | Proven | No finding | `cooldown_guard_enforces_wait` · 439001d7 · 6ca705ec |
| A zero-share deposit refund can be blocked by cash dust | vault | Violated | Fixed: [#434](https://github.com/BootNodeDev/strata-vault-kit/issues/434) in [#458](https://github.com/BootNodeDev/strata-vault-kit/pull/458) | `issue434_core_refund_covered` · a8adccfa · 2fe243c2 |
| A stale report inside its cooldown, with a valid fresh one refused | oracle | Reachable | Fixed: [#435](https://github.com/BootNodeDev/strata-vault-kit/issues/435) in [#459](https://github.com/BootNodeDev/strata-vault-kit/pull/459) | `stale_in_cooldown_state_reachable` · 08800b56 |
| Epoch fulfil, end-of-epoch cleanup, full deposit and claim flows | vault | No result | Not decided | 5f779e40 · 9f195846 · 64042512 · 77518228 |
| Free reserve is never negative | vault | No result | Not decided | `free_reserve_never_negative` · 9c0cd8f7 |
| A full `attest`: pause, expiry, signer, stored report | oracle | No result | Not decided | `attest_can_succeed` · e4f92083 |
| Share token: supply, mint and burn roles, timelock | share token | No result | Not decided | 96fbf222 · 5b0cb834 · 874d8237 · dbfa52ac |

"No result" is not a pass. The prover loses fields of a struct it writes to
storage and reads back, so rules that store and re-read state are out of its
reach. Flows over whole entrypoints timed out after 50 to 90 minutes, and on the
share token the prover reverts the token's call to the compliance contract.

**Not re-run on the final code.** Certora needs an account key and its
command-line tool, neither of which was set up for the re-run on 1 December
2026, and the rules were never committed. The results above are from 10
November 2026, on the Tranche 2 code. Since then the oracle's deviation check
was rewritten with checked arithmetic, and a report after a cleared one has a
new wait ([#497](https://github.com/BootNodeDev/strata-vault-kit/issues/497)).
The proof of `deviation_guard_enforces_cap` was made on the earlier code, and
`cooldown_guard_enforces_wait` never covered the wait after a clear, so neither
says anything about the new code until it runs again. No rule covers the
identity stack or the SEP-40 feed.

## Re-running on the final code

Scout and the portal check have run on the final code. What each of the other
two needs. Run each on the commit under test, keep its command and raw output
under [`evidence/`](./evidence/) as the first run did, and triage every new
finding in this document.

- **Almanax.** Needs an Almanax account that can start a scan. The repository
  is public, so the account needs no access to private code. Scan
  `BootNodeDev/strata-vault-kit` at the commit under test, export the findings
  to `evidence/almanax/`, and compare them with A1 to A12 above.
- **Certora Sunbeam.** Needs a Certora key (`CERTORAKEY`), the Certora
  command-line tool with its Soroban prover (`certoraSorobanProver`, from the
  `certora-cli` Python package), and the rule files. The first run's rules and
  configuration were not committed, only the job ids above, so a re-run needs
  those files from whoever ran it, or new rules for the final code. With the
  files at hand, each rule is one `certoraSorobanProver <rule>.conf` run; keep
  each job's link and result under `evidence/certora/`.

## Remediation plan

Every critical, high and medium finding from Scout and Almanax is closed,
Scout's on the final code included. The three bugs the sweep found or
confirmed are fixed. What stays open is two recommendations and the two tools
not yet run on the final code.

| Item | Severity | Fix | Who | Tracked in | By |
| --- | --- | --- | --- | --- | --- |
| A zero-share deposit refund blocked by cash dust | Medium | Each side of an epoch releases its rounding remainder once its own last request settles, so the refund pays; in the same change as the next row | Strata team (BootNode) | [#434](https://github.com/BootNodeDev/strata-vault-kit/issues/434) | Fixed in [#458](https://github.com/BootNodeDev/strata-vault-kit/pull/458) |
| A zero-asset redemption from a delisted holder stays stuck (P0A) | Low | Burn the shares and settle the request when the identity verifier answers that the holder is not eligible, or the compliance rules refuse the move back, as a wind-down claim does, so the epoch reconciles. Any other verifier failure refuses the claim and leaves the request open | Strata team (BootNode) | [#445](https://github.com/BootNodeDev/strata-vault-kit/issues/445) | Fixed in [#458](https://github.com/BootNodeDev/strata-vault-kit/pull/458) |
| A stale report cannot be replaced inside its cooldown | Medium | Refuse a report that would expire before the cooldown ends, so a stale report can always be replaced at once. A timelocked raise of the cooldown can still leave a short stale window, no longer than the new cooldown ([O4](./THREAT_MODEL.md#o4-the-feed-goes-stale)) | Strata team (BootNode) | [#435](https://github.com/BootNodeDev/strata-vault-kit/issues/435) | Fixed in [#459](https://github.com/BootNodeDev/strata-vault-kit/pull/459) |
| Who picks the pricing report (A4) | Medium (Almanax), accepted | Run a keeper that fulfils each epoch as soon as its notice ends | The operator of each deployment | [O13](./THREAT_MODEL.md#o13-choosing-which-report-prices-an-epoch); [STRIDE Tamper.3.R.2](./STRIDE-threat-model.md#what-are-we-going-to-do-about-it) | Before going live |
| Rules Certora could not decide | Not decided | Rerun with a verification-only mock of the compliance call, and once the prover reads stored structs back | Strata team (BootNode) | [STRIDE IP.7](./STRIDE-threat-model.md#investigation-points) | No date |
| Almanax and Certora Sunbeam on the final code | Not run | Run each as [Re-running on the final code](#re-running-on-the-final-code) says, and triage every new finding here | Strata team (BootNode) | This document | No date |
