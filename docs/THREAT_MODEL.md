# Threat model

What can go wrong in a Strata vault, what stops it, what is left, and the test
that shows each control. It covers the oracle, the roles and the redemption
paths, and places each threat under STRIDE ([STRIDE](#stride)). The
[threat-to-test matrix](#threat-to-test-matrix) lists, for each threat, every
test that exercises it.

## Scope

- **Contracts.** The kit's ten contracts at `main` commit `f669377`:
  `async-vault`, `share-token`, `nav-oracle`, `sep40-feed` and `compliance`,
  and the identity stack, which is `identity-registry`, `identity-verifier`,
  `claim-topics`, `claim-issuer` and `investor-identity`. Also the shared
  crates `strata-timelock`, `strata-bindings`, `strata-storage` and `sep40`.
  The crate `allowlist-verifier` is a test double, never deployed: most vault
  and share token tests use it in place of the identity stack, and
  `identity_stack.rs` runs the vault against the real one.
- **The console**, as far as signing goes: the `/sign` page that collects an
  authority's signatures (R12).
- **Not the deployed instances.** The testnet deployment listed in the
  [README](../README.md) was built from `tranche-3` at `fedb336`, and the
  mainnet reference deployment from `c253604` (whose `contracts/` and `crates/`
  match `f669377`). A later change reaches either only through another redeploy.

The design doc
([§8.9](./strata-product-and-architecture.md#89-trust-boundaries--failure-modes)),
the [kit spec](./kit-spec.md), the
[authorization matrix](./AUTHORIZATION_MATRIX.md), the
[compliance matrix](./COMPLIANCE_MATRIX.md) and the `//! # Design` notes at the
top of each contract's `lib.rs` describe many of these controls in more detail.
Where a document and the code disagree, this document follows the code.

## How to read it

Each threat has an id: O for the oracle, R for the roles, X for the redemption
paths. Under it:

- **Control:** what stops it, and where.
- **Residual:** what is left when the control works.
- **Tests:** the tests that show the control, or "none" and why.

Vault tests live in `contracts/async-vault/src/test/` and are cited by file name
alone, such as `cancel.rs`. Other Rust tests are cited by their path under
`contracts/` or `crates/`. `cargo test` from the repository root runs them all;
[TESTING.md](./TESTING.md) gives the environment variable `cargo` needs and the
builds the `upgrade_wasm` tests need. Harness tests, cited by title, run against
a local network ([scripts/harness/README.md](../scripts/harness/README.md)).
Console tests, also cited by title, run with `npm run test`. The
[threat-to-test matrix](#threat-to-test-matrix) names each test by its full
path.

## Assets

- **Investor cash.** Deposit escrow that can still be cancelled
  (`cancellable_escrow`), the reserve, cash owed to priced exits (`committed`),
  and what wind-down rounds have credited but holders have not collected
  (`wind_down_owed`).
- **Shares.** In wallets, escrowed in the vault by a redemption, and priced for
  a deposit but not yet minted (`pending_mint_shares`).
- **The share price.** The oracle's latest report.
- **Capital at the custodian** (`net_deployed`). Off chain once sent.
- **Privileged powers.** Upgrades, role grants, the custodian slot, contract
  swaps, pauses, freezes, legal transfers and the wind-down.

## Actors

| Actor | What it can do on chain |
| --- | --- |
| Governance | Admin of the vault. By deploy, also admin of the share token, the oracle, the compliance contract and the three governed identity contracts (claim topics, identity registry, identity verifier); the vault's `finish_setup` checks the last four. |
| Guardian | Pauses the vault (vault `guardian`). By deploy, also pauses the NAV (oracle `guardian`). |
| Manager | Seals the open epoch with `close_epoch` (vault `manager`) at any time; "sealed" below means closed by the manager or by anyone once the minimum epoch duration has run. A role, not one of the five authorities. |
| Treasury | Sends free reserve to the custodian (vault `treasury`). |
| Attester | Posts the share price (oracle `attester`). |
| Compliance | Freezes holders, and with governance makes legal transfers and recoveries (share token `compliance`). By deploy, also the identity registry's compliance authority: delists and vetoes wallets, lifts vetoes, and lists wallets whose claims pass, each under an identity that wallet owns. |
| KYC provider | Owns a claim issuer: allows its signing keys per topic, signs claims off-chain, revokes a claim or invalidates an identity's claims on a topic. Governance decides which topics trust its issuer. |
| The vault contract | Mints, burns and moves escrowed shares (share token `manager`, which `finish_setup` requires it to hold alone). |
| Anyone | Prices a sealed epoch, funds the vault, activates a wind-down once it is due, finalizes a round, seals an epoch that has been open for the minimum epoch duration once governance has set one. Each holder signs their own requests, cancellations and claims. Each investor onboards itself on the identity registry and owns its identity contract. |
| Outside the kit | The custodian, the deposit asset's issuer, external compliance or identity contracts, wallets, and whoever hosts a frontend. |

"By deploy" means the deploy script sets it and no contract checks it (R5). The
deploy creates no multisig account: its local and testnet deploys give each of
the five authorities one key, and on mainnet each is an address the owner
supplies. `npm run multisig` sets each up as a native Stellar multisig account
and the mainnet deploy refuses unless all but governance pass its policy, but
no contract can check it (R4).

## Assumptions

- The Soroban host checks each `require_auth` against the account's signers and
  thresholds. It refuses to re-enter a contract already in the call stack, so a
  token or compliance hook cannot call back into the vault during a claim.
- Ledger time comes from network consensus. The cooldown, expiry, notice and
  timelock windows all read it.
- The deposit asset is a Stellar Asset Contract, such as USDC. Its issuer's
  controls are outside the kit (X10).
- OpenZeppelin's Stellar libraries, at the versions pinned in `Cargo.toml`,
  behave as documented.

## Oracle

### O1. One false report within the limits

The attester, compromised or careless, posts a price that passes every check.

- **Control:** Only an `attester` can post. A report must sit in the band
  `[min_answer, max_answer]`, move from the last report by no more than
  `max_up_bps` up or `max_down_bps` down (both required, 1 to 10,000 basis
  points), and come at least `cooldown_secs` after it. The oracle stamps the
  acceptance time itself. The vault prices an epoch only after its notice, and
  only from a report accepted at or after the epoch was sealed. The guardian or
  the oracle admin can pause the NAV at once, and revoking the attester is
  instant.
- **Residual:** A report inside the limits is taken as true. Every request in an
  epoch priced from it gets that price, so value moves between the holders who
  enter or leave then and the holders who stay. Nothing on chain compares the
  price with its evidence (O10).
- **Tests:** "cannot attest a price" in
  [`scripts/harness/guards.test.ts`](../scripts/harness/guards.test.ts);
  `attest_rejects_out_of_band` (only the floor and zero, through `attest`),
  `attest_enforces_cooldown_and_deviation` and
  `a_configured_downside_still_bounds_a_fall` in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs);
  `nav_in_band_refuses_a_value_outside_the_band` (both ends of the band) in
  [`nav-oracle/src/test/guards.rs`](../contracts/nav-oracle/src/test/guards.rs);
  `an_epoch_is_not_priced_against_a_valuation_older_than_its_close` in
  [`oracle_pricing.rs`](../contracts/async-vault/src/test/oracle_pricing.rs);
  `an_epoch_cannot_be_priced_inside_its_notice` in
  [`notice.rs`](../contracts/async-vault/src/test/notice.rs).

### O2. A walk of reports

A compromised attester moves the price in many steps, each inside the caps.

- **Control:** The cooldown limits how often a report lands, the caps limit
  each step, and the band limits the price. A NAV pause stops the walk, and
  revoking the attester is instant.
- **Residual:** The price can move by one cap per cooldown, and the steps
  compound. With the shortest cooldown, one second, a report can land in every
  ledger. The band is the only absolute limit. Nothing on chain raises an
  alarm; alerts on large moves belong to the
  [monitoring plan](./MONITORING_PLAN.md#v5-a-run-of-reports-one-way).
- **Tests:** `two_reports_in_one_ledger_are_refused_at_the_shortest_cooldown`
  and `attest_enforces_cooldown_and_deviation` in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs).

### O3. A real move larger than a cap

The asset really loses, or gains, more than one report may show.

- **Control:** Governance chooses the caps. A fall cap of 10,000 basis points
  lets a loss of any size land in one report. With a lower cap, the oracle admin
  can pause the NAV, which stops pricing, and call `clear_latest`. After setup,
  a clear does not land the move at once: a report within the caps of the
  cleared price waits the cooldown from the clear, and one beyond them waits
  one governance delay from the clear (O8). After setup, changing a cap waits
  for the timelock, tightening included.
- **Residual:** With a fall cap below 10,000, a large loss lands over several
  reports, one cap per cooldown. Holders who leave meanwhile are paid above
  value, at the cost of those who stay, unless someone pauses the NAV. A capped
  rise does the same in reverse for those who enter. With a fall cap of 10,000,
  one false report can drop the price to `min_answer`. After setup, the other
  way to land the whole move in one report is to pause and clear, and then the
  oracle has no price for one governance delay.
- **Tests:** `a_full_downside_cap_lets_a_large_loss_land_at_once`,
  `a_full_downside_cap_leaves_min_answer_as_the_only_floor` and
  `a_configured_downside_still_bounds_a_fall` in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs);
  `a_tighter_cap_or_band_waits_after_setup` in
  [`nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs).

### O4. The feed goes stale

The attester stops reporting, or the last report expires.

- **Control:** A report expires at the earlier of its own `expires_at` and its
  acceptance plus `freshness_duration`. `attest` refuses a stored expiry that
  would fall before `cooldown_secs` has run from acceptance, so a report
  always outlives its own cooldown and the next one is never blocked by
  `CooldownActive` once this one has gone stale — while `cooldown_secs` stays
  the value the report was accepted under. Applying a timelocked raise of
  `cooldown_secs` stores the new value without rechecking the stored report
  (`apply` in `nav-oracle/src/governance.rs`), so a report accepted just before the
  change lands can go stale under the old cooldown before the new, longer one
  ends: a bounded stale window, no longer than the new cooldown. A stale feed makes
  `fulfill_epoch` fail, and requests in a sealed epoch can be cancelled again. A
  stale feed also makes `request_deposit` refuse (`FeedNotValid`), so no new
  deposit waits on it. Priced claims still pay: no claim reads the oracle.
  Governance revokes the attester at once. `health()` reports `feed_valid`, and
  `freshness_covers_notice` is false when the freshness window is shorter than
  the notice.
- **Residual:** Holders with shares cannot exit until a report lands, or until
  a wind-down pays them pro rata (X8). After setup, granting a new attester
  waits for the timelock: at least seven days, plus any time the vault spends
  paused.
- **Tests:** `heartbeat_expiry_makes_it_stale`,
  `an_expiry_inside_its_own_cooldown_is_refused` and
  `a_lapsed_report_is_refreshed_at_once_with_no_cooldown_wait` in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs);
  `fulfill_is_rejected_once_the_feed_goes_stale` in
  [`oracle_pricing.rs`](../contracts/async-vault/src/test/oracle_pricing.rs);
  `a_sealed_epoch_cancels_once_the_feed_goes_stale` in
  [`cancel.rs`](../contracts/async-vault/src/test/cancel.rs);
  `a_deposit_is_refused_while_the_feed_is_stale` and
  `a_deposit_is_refused_before_the_first_report` in
  [`deposit.rs`](../contracts/async-vault/src/test/deposit.rs);
  `a_notice_longer_than_a_report_lives_is_reported` in
  [`health.rs`](../contracts/async-vault/src/test/health.rs).

### O5. Time games

The attester gives a report a far expiry, or prices a sealed epoch with a
valuation made before the seal.

- **Control:** The oracle stores the earlier of the given expiry and acceptance
  plus `freshness_duration` (at most 35 days), and refuses an expiry that has
  already passed. The attester gives no time of its own: the oracle records the
  ledger time it accepted the report, and the vault compares that time with the
  seal.
- **Residual:** The chain knows when a report was accepted, not when its
  valuation was made. A report accepted after the seal can carry a valuation
  made before it.
- **Tests:** `a_reporter_expiry_past_the_window_is_cut_to_the_window` and
  `attested_at_is_when_the_contract_took_the_report` in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs);
  `expires_in_future_refuses_a_report_born_stale` in
  [`nav-oracle/src/test/guards.rs`](../contracts/nav-oracle/src/test/guards.rs);
  `an_attestation_before_the_close_does_not` in
  [`timing.rs`](../contracts/async-vault/src/test/timing.rs).

### O6. Declining a price after seeing it

A holder learns the price of a sealed epoch and cancels if it does not suit
them.

- **Control:** Once a sealed epoch's price is readable, cancellation closes,
  even while the notice runs. A price is readable when the feed holds a valid
  report accepted at or after the seal and the vault is not paused.
  Cancellation opens again only when that stops being true: the report expires
  or falls out of the band, the NAV or the vault is paused, the report is
  cleared, or an oracle swap leaves no such report. A wind-down opens it too.
  Apart from activating a wind-down that is already due, no holder can cause
  any of these. Anyone can price the epoch once its notice ends.
- **Residual:** Whoever knows the price before the report lands, such as the
  attester or anyone the valuation reaches early, can cancel first. If the
  report that closed the window expires before anyone prices the epoch,
  cancellation opens again; keep `freshness_duration` longer than the notice. A
  guardian can reopen cancellation by pausing the vault, and only governance
  lifts that pause. An epoch takes the latest valid report at the moment someone
  prices it, so a later report can replace the one that closed the window.
- **Tests:** `a_sealed_epoch_cannot_be_cancelled_while_it_can_be_priced`,
  `cancellation_reopens_when_the_price_that_closed_it_expires` and
  `a_paused_vault_reopens_cancellation_of_an_epoch_it_could_price` in
  [`cancel.rs`](../contracts/async-vault/src/test/cancel.rs);
  `the_notice_does_not_reopen_the_cancellation_window` in
  [`notice.rs`](../contracts/async-vault/src/test/notice.rs);
  `anyone_may_fulfill_a_closed_epoch` in
  [`epochs.rs`](../contracts/async-vault/src/test/epochs.rs).

### O7. The NAV pause used to stall pricing

A compromised guardian pauses the NAV, again and again.

- **Control:** The NAV pause stops only new reports, pricing and new deposits.
  Redemption requests, claims and cancellations go on, and sealed epochs can be
  cancelled again.
  Only the oracle admin lifts it (`set_nav_paused(false)`), and revoking the
  oracle's guardian is instant.
- **Residual:** Pricing waits until governance lifts the pause. Revoking the
  guardian stops further pauses but does not lift this one. The oracle's
  guardian is the vault's guardian by deploy only.
- **Tests:** `pausing_the_nav_is_limited_to_the_guardian` and
  `the_guardian_pauses_the_nav_but_unpausing_needs_governance` in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs);
  `revoking_an_attester_or_a_guardian_stays_instant_after_setup` in
  [`nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs);
  `fulfill_is_rejected_while_the_nav_is_paused` in
  [`oracle_pricing.rs`](../contracts/async-vault/src/test/oracle_pricing.rs);
  `a_sealed_epoch_cancels_while_the_nav_is_paused` in
  [`cancel.rs`](../contracts/async-vault/src/test/cancel.rs);
  `a_deposit_is_refused_while_the_nav_is_paused` in
  [`deposit.rs`](../contracts/async-vault/src/test/deposit.rs).

### O8. Clearing the stored report

`clear_latest` removes the last report, so the next one is not capped by it.

- **Control:** Only the oracle admin clears, and only while the NAV is paused,
  so lifting the pause and posting the next report are separate acts. The
  oracle publishes `LatestCleared`. The band still bounds the next report.
  `clear_latest` keeps the cleared price and the time of the clear. After
  setup, every wait runs from the clear, in plain ledger time: a vault pause
  does not stretch it. A next report within `max_up_bps` / `max_down_bps` of
  the cleared price fails with `CooldownActive` until `cooldown_secs` has run
  from the clear, not from the last report, so this wait is never shorter
  than without the clear and can be longer. Any other fails with
  `ClearDelayActive` until the governance delay, as it stands when the report
  is attested, has run. If the cleared entry holds no price the oracle can
  read, every report waits that delay. A second clear, with no report stored,
  does not move the time of the clear. An accepted report ends the wait.
- **Residual:** The first report after deployment can land anywhere in the
  band, and so can the first report after a clear while setup is open. After
  setup, the oracle admin and an attester acting together can move the price
  one cap per cooldown, as an attester alone can, or to any price in the band
  one governance delay after a clear that `LatestCleared` announces. The cost:
  after a real jump larger than the caps, the oracle has no price for one
  delay. Alerts on `LatestCleared` and on the report after it belong to the
  [monitoring plan](./MONITORING_PLAN.md#v6-the-stored-report-is-cleared).
- **Tests:** `the_record_clears_only_while_the_nav_is_paused` and
  `only_admin_can_clear_latest` in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs);
  `the_nav_pause_and_clearing_stay_instant_after_setup`,
  `a_jump_after_a_clear_waits_one_delay`,
  `a_price_within_the_caps_waits_the_cooldown_after_a_clear`,
  `repeated_clears_cannot_walk_the_price_faster_than_the_cooldown`,
  `a_report_after_a_clear_ends_the_wait`,
  `a_clear_during_setup_does_not_make_the_first_report_wait`,
  `a_second_clear_does_not_move_the_wait`,
  `a_vault_pause_does_not_stretch_the_wait_after_a_clear`,
  `a_report_that_cannot_be_read_is_cleared_and_the_next_one_waits`,
  `a_stored_entry_that_is_not_a_map_is_cleared_with_no_price` and
  `a_price_field_that_is_not_an_i128_is_cleared_with_no_price` in
  [`nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs).

### O9. Governance changes the limits or the feed

Governance loosens the caps or the band, or points the vault at a feed it
controls.

- **Control:** After setup, every change to the oracle's config except a
  shorter `freshness_duration` waits for the vault's timelock (R1), and its
  bounds are checked again when it applies. A shorter freshness window stays
  instant: later reports expire sooner, and no value moves. Swapping the vault's
  oracle is a timelocked change too. The new feed must name this vault, have
  finished its setup and answer `state()` and `freshness_duration()`, both when
  the swap is proposed and when it applies. No config sets a floor below
  `MIN_ANSWER`.
- **Residual:** The feed checks catch wiring mistakes, not intent: a contract
  governance writes can answer them and report any price. The delay is notice,
  not a guaranteed exit (R1). An epoch sealed before the swap is priced by
  whichever feed stands when it is priced.

  The checks do not ask for `attested_at()` or `nav_per_share()`: a freshly
  deployed oracle has no report yet and refuses both, so asking would refuse a
  sound swap. A feed that traps on either view, or answers a share price of
  zero or less, is still installed. The
  vault reads it as having no price: cancellation on a sealed epoch stays
  open, and `fulfill_epoch` refuses with `FeedNotValid`, or with
  `InvalidSharePrice` for a price of zero or less. Deposits still land while
  its `state()` answers `Valid`, and each can be cancelled. A feed that starts
  trapping on `state()` after the swap is read the same way, but deposits fail
  too. In every case, the way back to pricing is a second timelocked swap to a
  working feed.
- **Tests:** `a_tighter_cap_or_band_waits_after_setup`,
  `a_shorter_freshness_window_stays_instant_after_setup` and
  `a_config_outside_the_bounds_is_refused_when_it_applies` in
  [`nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs);
  `a_floor_below_a_millionth_of_an_asset_unit_per_share_is_refused` and
  `a_stored_floor_below_the_minimum_stays_until_a_config_change_raises_it` in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs);
  `the_oracle_changes_only_through_the_timelock`,
  `a_feed_outside_this_vault_is_never_proposed`,
  `a_feed_that_stops_naming_this_vault_is_never_installed`,
  `a_contract_that_is_not_a_feed_is_refused_when_proposed_and_when_applied`,
  `a_sealed_epoch_is_priced_by_the_feed_standing_at_fulfilment`,
  `a_sealed_deposit_cancels_when_the_feed_traps`,
  `a_sealed_redemption_cancels_when_the_feed_traps`,
  `a_feed_that_traps_on_its_attestation_refuses_fulfilment`,
  `a_feed_that_traps_on_its_price_refuses_fulfilment`,
  `a_feed_that_traps_on_its_state_neither_prices_nor_blocks_a_cancel`,
  `a_deposit_still_lands_and_can_leave_when_the_feed_traps`,
  `both_sides_of_a_sealed_epoch_cancel_when_the_feed_traps_on_its_price`,
  `both_sides_of_a_sealed_epoch_cancel_when_the_feed_prices_at_zero_or_less`
  and `a_feed_that_prices_at_zero_or_less_refuses_fulfilment` in
  [`oracle_swap.rs`](../contracts/async-vault/src/test/oracle_swap.rs);
  "governance cannot loosen the feed config at once" in
  [`scripts/harness/guards.test.ts`](../scripts/harness/guards.test.ts).

### O10. The proof proves nothing on chain

A report's evidence is missing, wrong, or has nothing to do with the price.

- **Control:** Each report carries a proof hash, which must not be all zeros,
  and an optional URI of at most 256 bytes. The oracle stores both with the
  report, returns them from `latest()` and publishes them in `NavAttested`.
- **Residual:** The oracle never checks the hash against a document. Any
  non-zero hash passes, and the URI may stop working. A reader fetches the
  evidence and compares the hash off chain.
- **Tests:** `a_report_without_a_proof_hash_is_refused`,
  `a_proof_uri_past_the_limit_is_refused`,
  `the_latest_report_carries_its_proof`,
  `attesting_publishes_the_stored_valuation` and
  `a_proof_uri_at_the_limit_is_stored_and_published` (both check that
  `NavAttested` carries the proof) in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs).

### O11. An oracle upgraded in place cannot read its old report

Releases before the proof reference stored the report in another shape. An
oracle upgraded in place from one of them cannot read it, so every read of the
report fails, and pricing stops. Cancelling a request in a sealed epoch fails
too while the vault is unpaused and not winding down, because the vault then
asks the feed's state first. A cancellation in the open epoch, in a paused
vault or during a wind-down still works: the vault does not ask the feed then.

- **Control:** The recovery in the
  [kit spec](./kit-spec.md#upgrading-the-oracle-from-an-earlier-release): pause
  the NAV before the upgrade applies, apply it, call `clear_latest`, lift the
  pause, and attest. While the NAV is paused, `state()` answers `Paused` without
  reading the report, and `pause_nav` does not read it. `clear_latest` reads
  only the price field of the stored entry and never decodes the whole report,
  so a report of the earlier shape is still cleared. After setup the upgrade
  itself waits for the timelock.
- **Residual:** If the upgrade lands before the NAV pause, pricing and those
  cancellations fail until the NAV is paused. Deposits are refused while the
  NAV is paused (`FeedNotValid`) or the feed cannot answer, so the vault takes
  none from the upgrade or the pause until the first report after the clear.
  After setup, that report waits `cooldown_secs` from the clear if it stays
  within the caps of the old report's price, and otherwise the governance
  delay, as it stands when the report is attested. If the old entry holds no
  price the oracle can read, it always waits the delay (O8). A fresh
  deployment has no old report.
- **Tests:** `a_report_of_the_earlier_shape_is_cleared_and_replaced` in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs);
  `an_earlier_shape_price_caps_the_next_report_after_setup` and
  `a_report_that_cannot_be_read_is_cleared_and_the_next_one_waits` in
  [`nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs).

### O12. An integrator reads a price the vault would refuse

A contract that reads the share price takes `nav_per_share()` or `latest()`
without checking the feed's state.

- **Control:** `state()` answers `Valid`, `Stale` or `Paused`, and
  `ensure_consumable()` fails unless the feed is valid. `latest()` returns the
  report's `accepted_at` and `expires_at`. The vault checks `state()` before it
  prices.
- **Residual:** `nav_per_share()`, `attested_at()` and `latest()` return the
  stored report even when it is stale, out of band or paused. An integrator
  who skips `state()` reads a price the vault would refuse. The SEP-40 feed
  (O14) answers this for a reader who goes through it instead of the oracle
  directly.
- **Tests:** `the_nav_pause_holds_regardless_of_freshness`,
  `heartbeat_expiry_makes_it_stale` and
  `the_value_views_still_answer_while_paused_stale_or_out_of_band` in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs);
  `fulfill_is_rejected_while_the_nav_is_paused` in
  [`oracle_pricing.rs`](../contracts/async-vault/src/test/oracle_pricing.rs).

### O13. Choosing which report prices an epoch

Once an epoch's notice ends, whoever calls `fulfill_epoch` picks the moment,
and with it which valid report prices the epoch.

- **Control:** Requests are fixed when the epoch is sealed, and only a report
  accepted at or after the seal can price it. Between the end of the notice and
  the call, the cooldown limits how many reports can land and the caps limit
  how far each one moves. Anyone may call `fulfill_epoch` as soon as the notice
  ends.
- **Residual:** Whoever fulfils chooses among the reports accepted by then. A
  holder who waits for a better report can be beaten by anyone who fulfils
  first. A keeper that fulfils as soon as the notice ends removes the choice;
  the kit runs none.
- **Tests:** `an_epoch_cannot_be_priced_inside_its_notice` in
  [`notice.rs`](../contracts/async-vault/src/test/notice.rs);
  `anyone_may_fulfill_a_closed_epoch` in
  [`epochs.rs`](../contracts/async-vault/src/test/epochs.rs);
  `attest_enforces_cooldown_and_deviation` in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs).
  A keeper: none, because the kit runs no keeper.

### O14. An integrator relies on the SEP-40 feed

An integrator reads the vault's share price through `sep40-feed` instead of
the oracle directly.

- **Control:** A price answers only when seven conditions all hold: the asset
  asked for is the vault's share token or its base asset; the vault's
  `share_token`, `asset`, `wind_down` and `oracle` reads all succeed; no
  wind-down is active; the oracle reports `Valid`; the oracle's own reads
  succeed and the converted price is above zero; and, for `price(asset, ts)`
  only, `ts` is no earlier than `attested_at` and not later than the current
  ledger time. `price` keeps no window of its own: the oracle ends a report
  at its stored expiry by leaving `Valid`, so a shorter `freshness_duration`
  does not cut a standing report short. Any failed read, anywhere in that
  chain, answers `None` rather than a stale or wrong price. Upgrading the
  feed goes through the vault's timelock and is signed by the vault's current
  `governance()`. The feed follows an oracle swap on its own: it reads
  `vault.oracle()` fresh on every call, so the vault's own timing of the swap
  is what an integrator sees too.
- **Residual:** A vault pause and a proposed wind-down keep the price: both
  hold the vault's own operations, not the feed's reads, so `lastprice`
  answers through either. `resolution()` is the oracle's current
  `freshness_duration`, the longest life of a report accepted under it,
  which moves when governance changes the window or swaps the oracle; a
  caller that reads it once and keeps it can be wrong after such a change,
  which SEP-40's own text does not anticipate. Whoever
  holds the vault's governance also upgrades the feed, and a vault admin
  hand-over moves that power at once, with no delay of the feed's own. `base()`
  and `assets()` fail outright, rather than answering `None`, when the vault
  cannot answer them. A read that exhausts its resource
  budget still fails the caller's whole transaction, feed or no feed. A feed
  deployed against a different vault answers `base()` and `assets()` the same
  as the real one whenever that vault returns the same `asset()` and
  `share_token()`: those two calls alone do not identify a feed. An integrator
  should pin the feed's contract ID from the README's
  [Deployed addresses](../README.md#deployed-addresses), or check the feed's
  own `vault()` against the vault it expects. The feed also reads both
  tokens' `decimals()` on every quote: an upgradeable asset token that
  changed its decimals would shift the feed's price by a power of ten with no
  change to the vault's NAV; the vault itself does not depend on this.
- **Tests:** `a_stale_or_paused_oracle_gives_no_price`,
  `an_active_wind_down_gives_no_price`,
  `a_proposed_wind_down_or_a_vault_pause_keeps_the_price`,
  `a_failing_read_gives_no_price`, `a_time_after_the_ledger_gives_no_price`,
  `price_answers_from_the_reports_time_onward`,
  `a_shorter_freshness_window_keeps_the_price_of_a_valid_report`,
  `a_report_is_quoted_for_as_long_as_the_oracle_is_valid` and
  `the_feed_follows_an_oracle_swap` in
  [`sep40-feed/src/test/quotes.rs`](../contracts/sep40-feed/src/test/quotes.rs);
  `a_shorter_freshness_window_keeps_the_standing_reports_price` and
  `the_quote_ends_when_the_report_expires` in
  [`sep40-feed/src/test/kit.rs`](../contracts/sep40-feed/src/test/kit.rs);
  `only_the_vaults_governance_proposes_cancels_and_applies` and
  `the_feed_follows_a_governance_hand_over_on_the_vault` in
  [`sep40-feed/src/test/timelock.rs`](../contracts/sep40-feed/src/test/timelock.rs).

## Roles

### R1. Governance compromised: the changes that wait

Someone takes governance's keys and changes code, roles or wiring.

- **Control:** After each contract's setup, these changes wait in a public queue
  (`propose_change`, then `apply_change`) on the vault's clock:
  - vault: an upgrade, the upgrade delay, a role grant, revoking `manager`, an
    admin hand-over, the custodian, a lower notice or wind-down delay, the
    oracle;
  - share token: an upgrade, a role grant (a second minter included), revoking
    `manager`, an admin hand-over, a compliance or verifier swap;
  - oracle: an upgrade, a role grant, an admin hand-over, a config change other
    than a shorter freshness window;
  - the kit's compliance contract: adding or removing a module, binding or
    unbinding a token, an admin hand-over;
  - the identity contracts: a required topic, a trusted issuer or the trusted
    issuer code (topics); the identity code, the verifier or the compliance
    authority (registry); a protocol address, the registry or the topics
    contract read (verifier); an admin hand-over on each.

  The delay is 7 to 90 days, and never shorter than the notice when the change
  applies. Time the vault spends paused does not count, nothing applies while it
  is paused, and no admin hand-over is accepted during a wind-down. Of the
  changes above, only a grant of the token's `compliance` role and removing a
  compliance module, a topic, a trusted issuer or a protocol address are
  proposed or applied then; everything else is refused for the rest of an
  active wind-down. One code change waits at a time. No
  contract offers an immediate upgrade. Renouncing the admin and setting a
  role admin are always refused. Every proposal is published
  (`ChangeProposed`) and listed by `pending_changes()`.
- **Residual:** The delay is notice, not a guaranteed exit: leaving needs a
  sealed epoch, a valid price accepted after the seal, and cash. Once the delay
  runs, an upgrade can do anything, and a vault upgrade can also change the
  clock the other three contracts read. A second `manager` on the token could
  mint shares and redeem them against the reserve;
  `health().sole_token_manager` turns false only when the grant lands. Revoking
  the vault's `manager` role on the token, or unbinding the token from the
  compliance contract, stops every request, claim and cancellation that mints,
  burns or moves shares. During a wind-down, governance can still grant
  `compliance` to an account it controls after one published delay, then sign
  `legal_transfer` or `recover_balance` with it alone. Holders who are not
  frozen can surrender their shares to `claim_wind_down` meanwhile, once a
  round is finalised. A protocol address governance names on the verifier
  holds and moves shares with no claims once the change lands. Trusting a
  provider's issuer, or removing a required topic, changes who qualifies for
  every later check.
- **Tests:** `grants_and_manager_revokes_wait_for_the_timelock`,
  `a_change_shorter_than_a_raised_notice_never_lands`,
  `nothing_timelocked_moves_during_a_wind_down_a_manager_revoke_included` and
  `an_admin_hand_over_cannot_be_accepted_during_a_wind_down` in
  [`governance.rs`](../contracts/async-vault/src/test/governance.rs);
  `applying_before_the_eta_is_refused`, `applying_while_paused_is_refused`,
  `a_pause_freezes_the_upgrade_timelock_clock`,
  `a_second_code_change_while_one_stands_is_refused`,
  `the_vault_exposes_no_immediate_upgrade`,
  `the_vault_reports_its_clock_to_the_token_and_the_oracle` and, with
  `--features upgrade_wasm`, `the_token_exposes_no_immediate_upgrade` in
  [`upgrade.rs`](../contracts/async-vault/src/test/upgrade.rs);
  `governance_cannot_renounce_itself_out_of_the_vault` in
  [`controls.rs`](../contracts/async-vault/src/test/controls.rs);
  `grants_and_manager_revokes_wait_after_setup`,
  `rule_and_verifier_swaps_wait_after_setup`,
  `a_second_manager_that_renounces_leaves_the_vault_its_role` and
  `an_admin_hand_over_cannot_be_accepted_while_the_vault_winds_down` in
  [`share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs);
  `grants_wait_after_setup_and_land_through_the_timelock`,
  `an_admin_hand_over_cannot_be_accepted_while_the_vault_winds_down` and, with
  `upgrade_wasm`, `the_oracle_exposes_no_immediate_upgrade` in
  [`nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs);
  `after_setup_rule_changes_wait_for_the_timelock` and
  `an_admin_hand_over_cannot_be_accepted_while_the_vault_winds_down` in
  [`compliance/src/test/changes.rs`](../contracts/compliance/src/test/changes.rs);
  `every_change_lands_through_the_timelock` and
  `a_wind_down_refuses_all_but_removals` in
  [`identity-verifier/src/test/changes.rs`](../contracts/identity-verifier/src/test/changes.rs)
  and
  [`claim-topics/src/test/changes.rs`](../contracts/claim-topics/src/test/changes.rs);
  `a_wind_down_refuses_every_change` in
  [`identity-registry/src/test/changes.rs`](../contracts/identity-registry/src/test/changes.rs);
  `time_spent_paused_does_not_count_toward_the_delay` in
  [`strata-timelock/src/test/schedule.rs`](../crates/strata-timelock/src/test/schedule.rs);
  `a_delay_from_seven_to_ninety_days_is_in_bounds` in
  [`strata-timelock/src/test/delay.rs`](../crates/strata-timelock/src/test/delay.rs).

### R2. Governance compromised: the powers that act at once

Someone takes governance's keys and uses the powers that need no delay.

- **Control:** The instant powers either move no value by themselves or are
  emergency tools:
  - unpause the vault, lift a NAV pause, call `clear_latest` while the NAV is
    paused, pause or unpause the share token's transfers;
  - set the deposit cap, up or down; raise the notice (up to 30 days, and never
    above the upgrade delay) or the wind-down delay; shorten the oracle's
    freshness window;
  - revoke the vault's treasury or guardian, the oracle's attester or guardian,
    or the token's compliance role;
  - propose or cancel a queued change; propose a wind-down, which waits its own
    delay of 7 to 90 days and which governance may cancel until then;
  - co-sign a legal transfer or a recovery (`recover_balance`) with compliance
    (R10).
- **Residual:** With an attester, governance can move the price one cap per
  cooldown, or to any price in the band one governance delay after a clear
  (O8). With compliance, it can move any holder's wallet shares at once (R10).
  A raised notice delays pricing for every epoch sealed afterwards, and holds
  back queued changes with a shorter delay. A token pause stops trading
  between holders, though not entries or exits.
- **Tests:** `the_deposit_cap_stays_instant_both_ways`,
  `raising_the_notice_is_instant_and_lowering_waits` and
  `revoking_treasury_or_guardian_stays_instant` in
  [`governance.rs`](../contracts/async-vault/src/test/governance.rs);
  `the_nav_pause_and_clearing_stay_instant_after_setup`,
  `a_jump_after_a_clear_waits_one_delay` and
  `revoking_an_attester_or_a_guardian_stays_instant_after_setup` in
  [`nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs);
  `revoking_compliance_stays_instant_after_setup` in
  [`share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs);
  `governance_cancels_a_proposal_before_activation` in
  [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs).

### R3. Setup left open, or wired wrong

A deployment takes deposits while admin changes are still instant, or with a
binding missing.

- **Control:** The vault, the share token, the oracle, the compliance contract
  and the three governed identity contracts each start in a setup window in
  which admin changes are instant.
  `finish_setup` closes it once, and it never reopens. The vault refuses
  deposits, redemptions, and sealing or pricing an epoch until its own setup
  is finished (`SetupOpen`). Its `finish_setup` refuses (`SetupIncomplete`)
  unless:
  - the token and the oracle name this vault and have finished their own setup;
  - the vault is the token's only `manager`, and no shares exist yet;
  - the vault passes the identity check and is not frozen on the token;
  - the token's verifier reports the identity stack ready (`ready_for`):
    governance administers the verifier, the registry and the topics contract,
    each is bound to this vault with its setup finished, every required topic
    has a trusted issuer, the vault is a protocol address, and the registry
    asks this verifier;
  - the token is in its compliance contract's `linked_tokens`, governance is
    that contract's admin, and a compliance contract that answers both
    `VaultBinding` views names this vault with its setup finished (one that
    leaves either view unanswered is accepted as external);
  - the asset and the token have the same decimals, and the asset, the token,
    the oracle and the vault are four different addresses;
  - the oracle answers `state()` and `freshness_duration()`, and a custodian
    other than the vault is set;
  - the vault's own books are empty: the first epoch, with no deposit or
    redemption booked in it, nothing committed, and no shares owed or to burn.

  It also refuses while an admin hand-over offered during setup is still open.
  `health()` reports each of these checks except three: that no shares exist
  yet, that the vault's own books are empty, and that no hand-over is pending.
- **Residual:** Before `finish_setup`, the admin changes anything at once. The
  checks read only the token's `manager` list: a second attester, treasury or
  guardian is not checked, though each contract shows its role holders. An
  external compliance contract changes its modules off the vault's clock, and
  has no exit rule. A vault built with the
  `short_wind_down` feature, meant for local tests and marked so in its contract
  meta, activates a wind-down with no delay, and nothing on chain refuses that
  build.
- **Tests:** `a_deposit_before_setup_finishes_is_refused`,
  `a_redemption_before_setup_finishes_is_refused`,
  `no_epoch_is_sealed_or_priced_before_setup_finishes`,
  `a_redemption_planted_during_setup_never_reaches_a_depositor`,
  `setup_finishes_after_cash_is_funded_during_it`,
  `every_wiring_step_is_checked_before_setup_finishes`,
  `a_compliance_contract_from_outside_the_kit_is_accepted`,
  `a_compliance_contract_from_outside_the_kit_needs_governance_as_its_admin`,
  `setup_cannot_finish_while_a_hand_over_is_pending` and
  `setup_never_finishes_twice` in
  [`setup.rs`](../contracts/async-vault/src/test/setup.rs);
  `finish_setup_needs_the_identity_stack_ready`,
  `finish_setup_needs_compliance_governed_by_governance` and
  `the_identity_stack_must_answer_to_the_vaults_governance` in
  [`identity_stack.rs`](../contracts/async-vault/src/test/identity_stack.rs);
  the `ready_for_needs_*` tests in
  [`identity-verifier/src/test/readiness.rs`](../contracts/identity-verifier/src/test/readiness.rs);
  `each_missing_wiring_step_shows_in_its_own_flag` in
  [`health.rs`](../contracts/async-vault/src/test/health.rs);
  `the_setup_window_closes_once` in
  [`strata-timelock/src/test/setup.rs`](../crates/strata-timelock/src/test/setup.rs).

### R4. An authority's keys

An authority is a single key, its keys collude, or a call takes more signatures
than it shows.

- **Control:** Each privileged call asks each account it needs for exactly one
  signature, on that call only; `legal_transfer` and `recover_balance` ask
  compliance and the token admin once each. The network checks each account's
  signers and thresholds.
- **Residual:** The deploy creates no multisig account. Its local and testnet
  deploys give each authority one key, so one stolen key acts as that
  authority; on mainnet each is an address the owner supplies. `npm run
  multisig` sets each authority up as a native Stellar multisig account, the
  mainnet deploy refuses unless all but governance pass its policy, and
  governance follows after the hand-over.
  No contract can check that an authority is a multisig, or how many keys it
  needs. Keys that reach an authority's threshold act for it. No test reads
  each authority's signers and thresholds on the network, since the kit sets
  none.
  No test submits a privileged call through a relayer that pays the fee
  while the authority signs only its authorization. None is planned: the kit
  runs no relayer or backend, and whoever sends a transaction pays its fee.
- **Tests:** `each_setup_call_asks_the_admin_for_one_signature` (the setters,
  a grant, a revoke, a hand-over offer and its cancellation, `finish_setup`),
  `each_admin_call_after_setup_asks_the_admin_for_one_signature` (the change
  queue, `unpause`, a wind-down proposal and its cancellation, accepting a
  hand-over) and `each_role_call_asks_its_holder_for_one_signature`
  (`close_epoch`, `deploy_to_custodian`, `pause`, `renounce_role`) in
  [`signatures.rs`](../contracts/async-vault/src/test/signatures.rs);
  `each_role_call_asks_its_holder_for_one_signature` (mint, burn, forced
  transfer, the freezes, `renounce_role`) and
  `a_legal_transfer_or_a_recovery_asks_each_signer_once` in
  [`share-token/src/test.rs`](../contracts/share-token/src/test.rs);
  `each_admin_call_asks_the_admin_for_one_signature` (setup, the change queue,
  roles, the transfer pause, both swaps) in
  [`share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs);
  `each_admin_call_asks_the_admin_for_one_signature` (setup, the change queue,
  roles, `set_config`, the NAV pause, `clear_latest`) and
  `each_role_call_asks_its_holder_for_one_signature` (`attest`, `pause_nav`,
  `renounce_role`, accepting a hand-over) in
  [`nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs);
  `each_admin_call_asks_the_admin_for_one_signature` (setup, bindings, modules,
  the change queue) in
  [`compliance/src/test/changes.rs`](../contracts/compliance/src/test/changes.rs);
  `each_admin_call_asks_the_admin_for_one_signature` in
  [`identity-verifier/src/test/changes.rs`](../contracts/identity-verifier/src/test/changes.rs),
  [`claim-topics/src/test/changes.rs`](../contracts/claim-topics/src/test/changes.rs)
  and
  [`identity-registry/src/test/changes.rs`](../contracts/identity-registry/src/test/changes.rs),
  with `each_compliance_call_asks_the_authority_for_one_signature` in the
  last; `onboarding_asks_the_investor_for_one_signature` and
  `attaching_asks_the_investor_for_one_signature` in
  [`identity-registry/src/test/onboarding.rs`](../contracts/identity-registry/src/test/onboarding.rs).
  Signers and thresholds on the network: read by `npm run multisig -- verify`,
  and a testnet test of a 2-of-3 account passing `require_auth`; the deploy
  itself creates no multisig account.

### R5. One account in several seats

One key holds several roles, within a contract or across contracts, so one
compromise reaches several powers.

- **Control:** The vault's constructor refuses four pairs of equal addresses:
  treasury and guardian, treasury and governance, compliance and governance,
  compliance and treasury. It compares nothing else, and it is the only check
  on who holds which role. Separately, the share token refuses a legal
  transfer or a recovery signed by one account in both seats, compliance and
  admin (R10); that check does not stop the grant itself.
- **Residual:** Nothing checks later grants or hand-overs: governance can grant
  itself the vault's treasury role, at once during setup or through the
  timelock after it. Separation is not enforced across contracts either: the
  oracle's and the token's roles and the registry's compliance authority are
  constructor parameters, equal to the vault's authorities by deploy only. The
  vault's setup does check that governance administers the compliance
  contract and the three governed identity contracts. Governance may also be the
  guardian, and the manager may be anyone. Every check compares addresses, and
  two Stellar accounts can share a signer, so distinct addresses do not prove
  distinct keys. The checks are being redesigned so that a deployment may
  choose to run every role from one key, which the four refusals forbid today
  at construction. Until then, holders read each contract's role holders and
  admin.
- **Tests:** `the_treasury_may_not_also_be_the_guardian`,
  `the_treasury_may_not_also_be_governance`,
  `compliance_may_not_also_be_governance`,
  `compliance_may_not_also_be_the_treasury` and
  `the_guardian_may_be_governance` in
  [`constructor.rs`](../contracts/async-vault/src/test/constructor.rs);
  `one_account_cannot_co_sign_with_itself` (the grant of `compliance` to the
  admin goes through; the call it then signs alone is refused) in
  [`share-token/src/test.rs`](../contracts/share-token/src/test.rs). Later
  grants and other contracts: none, because nothing checks them.

### R6. Guardian compromised

The guardian pauses the vault or the NAV to stall it.

- **Control:** The guardian can pause the vault and pause the NAV, and nothing
  else. A vault pause stops deposit requests, pricing and applying queued
  changes, and stops the timelock's clock. Redemption requests, claims,
  cancellations, deployments to the custodian, funding and the wind-down go on.
  Only governance unpauses, and it revokes the guardian at once.
- **Residual:** A pause delays pricing and every queued change, fixes included,
  until governance acts, and the paused time is added to every queued change's
  wait. While the vault is paused, sealed epochs can be cancelled again.
- **Tests:** `only_the_guardian_pauses`,
  `the_guardian_pauses_but_only_governance_unpauses`,
  `a_paused_vault_still_takes_redeem_requests`,
  `a_paused_vault_still_pays_redemptions` and
  `a_paused_vault_does_not_fulfill_epochs` in
  [`controls.rs`](../contracts/async-vault/src/test/controls.rs);
  `the_pause_never_blocks_a_cancellation` in
  [`cancel.rs`](../contracts/async-vault/src/test/cancel.rs);
  `the_pause_does_not_block_a_wind_down_claim` in
  [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs);
  `revoking_treasury_or_guardian_stays_instant` in
  [`governance.rs`](../contracts/async-vault/src/test/governance.rs);
  `a_pause_freezes_the_upgrade_timelock_clock` in
  [`upgrade.rs`](../contracts/async-vault/src/test/upgrade.rs).

### R7. Treasury compromised

The treasury drains the reserve.

- **Control:** `deploy_to_custodian` moves at most the free reserve: what the
  vault holds, less cancellable escrow, `committed` and `wind_down_owed`. It
  sends only to the stored custodian, and never during a wind-down. While
  anything is uncovered, the free reserve is zero. After setup the custodian
  changes only through the timelock, and never to the vault itself.
- **Residual:** The treasury can send the whole free reserve to the custodian at
  any time; exits priced later wait until the cash comes back through `fund`.
  What the custodian does with the money is off chain.
- **Tests:** `assets_owed_to_a_priced_redemption_cannot_be_deployed` and
  `deploying_needs_the_treasury_role` in
  [`treasury.rs`](../contracts/async-vault/src/test/treasury.rs);
  `refundable_escrow_is_not_free_reserve` in
  [`cancel.rs`](../contracts/async-vault/src/test/cancel.rs);
  `the_treasury_cannot_deploy_while_anything_is_uncovered` in
  [`multi_epoch.rs`](../contracts/async-vault/src/test/multi_epoch.rs);
  `the_custodian_changes_through_the_timelock` and
  `a_custodian_change_to_the_vault_is_refused_when_proposed_and_when_applied` in
  [`governance.rs`](../contracts/async-vault/src/test/governance.rs);
  `an_active_wind_down_sends_nothing_to_the_custodian` in
  [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs).

### R8. The manager stops sealing, or picks the moment

The manager stops sealing, so nothing is priced, or seals when it suits someone.

- **Control:** The manager can seal the open epoch at any time; once governance
  sets a minimum epoch duration, anyone else may seal an epoch that has been
  open that long. Neither can set the price: anyone prices a sealed epoch from
  the oracle. Requests in the open epoch can be cancelled at any time, apart
  from the holds in X3 and X4.
- **Residual:** The manager decides which requests share a price until the
  minimum has run. A manager who stops sealing holds priced exits back for up
  to the minimum epoch duration; once it has run, anyone seals. Without a
  minimum set, exits at a price wait until governance replaces the manager
  through the timelock, at least seven days. Holders can still cancel at any
  time: a deposit comes back as cash, a redemption as shares. Once the minimum
  has run, anyone can seal at a moment chosen to match a valuation they
  already know, the ordering O5 names: a report accepted after the seal can
  carry a valuation made before it. Before this branch only the manager could
  pick that moment; now any outsider can too. Holders still get no price
  older than the seal, so the risk falls on the operator's own cut-off
  routine, which must now assume an outsider may seal first. `health()`
  reports `min_epoch_duration_set`, false while no minimum is set.
- **Tests:** `a_non_manager_cannot_close` and
  `anyone_may_fulfill_a_closed_epoch` in
  [`epochs.rs`](../contracts/async-vault/src/test/epochs.rs);
  `a_raised_minimum_counts_from_the_epochs_start`,
  `an_outsider_seals_once_the_minimum_has_run` and
  `with_no_manager_anyone_still_seals_after_the_minimum` in
  [`sealing.rs`](../contracts/async-vault/src/test/sealing.rs);
  `cancelling_a_deposit_returns_the_asset` and
  `cancelling_a_redemption_returns_the_shares` in
  [`cancel.rs`](../contracts/async-vault/src/test/cancel.rs);
  `grants_and_manager_revokes_wait_for_the_timelock` in
  [`governance.rs`](../contracts/async-vault/src/test/governance.rs);
  `a_vault_with_no_minimum_set_is_reported` and
  `setting_the_minimum_during_setup_clears_the_flag` in
  [`health.rs`](../contracts/async-vault/src/test/health.rs).

### R9. Compliance compromised

Compliance freezes or delists holders wrongly, lifts a veto it should not, or
lists an address it should not.

- **Control:** Freezes need the token's `compliance` role; they act at once and
  are published. The vault's own address cannot be frozen once the token knows
  its vault. Compliance cannot mint, burn, use `forced_transfer` or swap the
  token's rules or verifier, and it moves a holder's shares only with
  governance's signature in the same call (R10). Governance revokes the token's
  `compliance` role at once. The token's last `compliance` holder cannot
  renounce (`LastComplianceHolder`). A grant of `compliance` goes through the
  token's timelock even during a wind-down, after the normal delay. The deploy
  grants a cold backup holder during setup. A delisted holder still leaves in
  cash (X4), and what a frozen holder is owed stays recorded (X3). On the
  identity registry, compliance lists a wallet only to a kit identity that
  wallet owns (`NotIdentityOwner`) and whose claims pass the verifier, so it
  cannot let in a wallet the providers have not vouched for, or let one wallet
  pass on another investor's claims. Delisting the vault's own address
  changes nothing: the verifier passes the vault as a protocol address, which
  no listing action removes. Every listing act is published (R14).
- **Residual:** A wrongful freeze holds all of a holder's exits, covered claims
  included, until it is lifted; nothing on chain checks for a legal order. A
  frozen holder's exits, a wind-down claim included, wait for a live
  `compliance` holder. If governance revokes the last one or its key is lost, a
  freeze stays until a grant lands one delay later; with no backup and no
  governance action, it stays for good. The backup holder carries every
  `compliance` power the primary does: it freezes at once and co-signs legal
  transfers (R10), so it is one more key to guard, not a spare with less
  reach. The registry's compliance authority, the compliance key by deploy,
  delists, vetoes and lifts a veto at once, during a wind-down too; replacing
  it waits for the registry's timelock after setup, and none lands during a
  wind-down. A lifted veto lets the wallet onboard again with its old identity
  and any claims that still pass.
- **Tests:** `the_vault_address_cannot_be_frozen`,
  `compliance_alone_cannot_move_shares`, `compliance_no_longer_forces_transfers`,
  `the_compliance_authority_cannot_mint_burn_or_swap_the_rules` and
  `the_last_compliance_holder_cannot_renounce` in
  [`share-token/src/test.rs`](../contracts/share-token/src/test.rs);
  `revoking_compliance_stays_instant_after_setup`,
  `governance_still_revokes_the_last_compliance_holder_at_once`,
  `a_compliance_grant_lands_through_the_timelock_during_a_wind_down`,
  `a_compliance_grant_proposed_before_the_wind_down_lands_during_it` and
  `a_paused_vault_still_holds_a_compliance_grant_in_a_wind_down` in
  [`share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs);
  `a_frozen_holder_is_paid_once_a_compliance_holder_granted_in_the_wind_down_lifts_the_freeze`
  in [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs);
  `a_redemption_request_works_whatever_the_vault_listing` in
  [`identity_stack.rs`](../contracts/async-vault/src/test/identity_stack.rs);
  `only_compliance_lists_and_delists`, `compliance_lists_a_wallet_whose_claims_pass`,
  `compliance_cannot_list_a_wallet_under_another_wallets_identity`,
  `a_batch_refuses_an_identity_owned_by_another_wallet`,
  `only_compliance_lifts_a_veto` and
  `delisting_and_lifting_act_at_once_during_a_wind_down` in
  [`identity-registry/src/test/platform.rs`](../contracts/identity-registry/src/test/platform.rs);
  `a_new_compliance_authority_takes_over` in
  [`identity-registry/src/test/changes.rs`](../contracts/identity-registry/src/test/changes.rs);
  "governance and the vault manager cannot freeze a holder" in
  [`scripts/harness/guards.test.ts`](../scripts/harness/guards.test.ts).

### R10. Compliance and governance move a holder's shares together

The two authorities, colluding or both compromised, take a holder's shares.

- **Control:** `legal_transfer` needs the `compliance` role and the token
  admin's signature in the same call, from two different accounts. It never
  moves shares out of or into the vault's address, so it cannot reach escrow,
  priced cash, unminted shares or a wind-down credit. The destination must pass
  the identity check. Each transfer publishes `LegalTransfer` with an order
  reference of 1 to 128 bytes.
- **Residual:** Together the two can move any amount of any holder's wallet
  shares at once, with no delay, frozen shares included. The destination must
  pass the identity check, and compliance can list it only with claims that
  pass. Nothing on chain checks that a legal order exists. `recover_balance`
  needs the same two signatures and a recovery account named by the verifier;
  the kit's verifier names none, so recovery always fails. Governance can grant
  `compliance` to an account it controls after one published delay, a
  wind-down included (R1), reaching both signatures alone.
- **Tests:** `compliance_and_the_admin_move_shares_together`,
  `one_account_cannot_co_sign_with_itself`, `nothing_leaves_the_vault_address`,
  `nothing_lands_on_the_vault_address`,
  `the_destination_must_pass_the_identity_check`,
  `the_order_reference_is_required_and_bounded` and
  `recovery_needs_the_admin_too` in
  [`share-token/src/test.rs`](../contracts/share-token/src/test.rs).

### R11. Swapping the token's compliance contract or verifier

Governance installs rules or a verifier that block exits, let anyone in, or
change without notice.

- **Control:** After setup a swap waits for the vault's timelock. It is checked
  when proposed and again when applied. New rules must list the token in
  `linked_tokens`. If they answer both of the kit's `VaultBinding` views,
  `vault()` and `setup_open()`, they must name this vault with their setup
  finished. A compliance contract that leaves either view unanswered is
  accepted as external, as `finish_setup` accepts one. A new verifier must
  accept the vault's address.
- **Residual:** The checks catch wiring mistakes, not intent. An external
  compliance contract keeps its own governance: its module changes do not wait
  for the vault's timelock, and it has no exit rule, so its modules can stop
  exits. The swap does not check who administers the new rules;
  `health().compliance_governed` turns false if governance does not. The
  binding views prove nothing either: rules that name another vault, or whose
  setup is open, pass as soon as they stop answering one view, even between
  proposal and apply. A new verifier can refuse every holder, which stops
  deposits but leaves exits in cash, or accept anyone; one that reports a
  fault as 304 or 321 makes the vault convert or burn on a fault, and one that
  does not answer `ready_for` turns `health().identity_ready` false. Any
  verifier not bound to this vault can also stop accepting the vault after
  the swap checked it. The swap asks only whether the verifier accepts the
  vault then, and a verifier refuses to remove only the vault it is bound to
  (`VaultIsProtocol`). So a verifier from outside the kit, or a kit verifier
  bound to another vault that lists this one as a protocol address, can drop
  it later; the second through its own timelock, on the other vault's clock.
  The token then refuses every redemption request with the verifier's
  refusal (304 or 321), and a delisted holder's conversion to an exit, until
  the verifier accepts the vault again. Priced claims, deposit claims,
  cancellations and the wind-down still pay. An operator sees
  `health().identity_ready` false from the moment such a verifier lands,
  unless it comes from outside the kit and itself answers that it is ready
  (the kit's `ready_for` needs a verifier bound to this vault), and
  `health().allowlisted` false once it drops the vault. The kit's verifier
  bound to this vault always accepts it, and the vault cannot be removed
  from it.
- **Tests:** `rules_off_this_vaults_clock_or_without_the_token_are_never_proposed`,
  `rules_that_stop_qualifying_are_never_installed`,
  `rules_from_outside_the_kit_are_installed_while_they_list_the_token`,
  `rules_that_stop_answering_a_binding_view_are_installed_as_external`,
  `a_verifier_that_refuses_the_vault_or_cannot_answer_is_never_proposed` and
  `a_verifier_that_stops_accepting_the_vault_is_never_installed` in
  [`share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs);
  `an_unbound_compliance_swap_is_refused_and_every_move_goes_on`,
  `a_verifier_that_stops_accepting_the_vault_takes_no_redemption_request`,
  `a_verifier_that_stops_accepting_the_vault_still_pays_claims_and_cancellations`,
  `a_verifier_that_stops_accepting_the_vault_still_pays_a_wind_down` and
  `a_verifier_that_stops_accepting_the_vault_holds_a_delisted_holders_conversion`
  in [`compliance.rs`](../contracts/async-vault/src/test/compliance.rs);
  `a_delisted_vault_still_returns_escrowed_shares` in
  [`share_returns.rs`](../contracts/async-vault/src/test/share_returns.rs);
  `a_kit_verifier_bound_to_another_vault_can_drop_this_one` in
  [`identity_stack.rs`](../contracts/async-vault/src/test/identity_stack.rs);
  `the_vault_is_verified_while_every_contract_it_could_read_fails` and
  `the_bound_vault_cannot_be_removed_as_protocol_address` in
  [`identity-verifier/src/test/protocol.rs`](../contracts/identity-verifier/src/test/protocol.rs);
  "refuses an instant verifier swap, even from governance" in
  [`scripts/harness/guards.test.ts`](../scripts/harness/guards.test.ts).

### R12. A crafted transaction on the console's signing page

An authority opens a shared `/sign` link, sees one operation and signs another.

- **Control:** The page decodes the transaction before anyone signs. It refuses
  a fee-bump envelope, more than one operation, an operation that is not a
  contract call, an operation whose source differs from the transaction's, an
  authorization entry that is not the source account's, and a transaction not
  yet valid. It also refuses a contract other than the configured vault,
  oracle, share token and identity registry, an operation the console does not
  offer, and arguments of the wrong shape. It shows the operation in the
  console's terms.
- **Residual:** A signer may sign in the wallet without reading it. A tampered
  or impersonated console can show anything; each operator hosts its own. The
  console builds no `legal_transfer`, so a co-signed order is built outside it.
- **Tests:** "refuses a fee bump envelope", "refuses a transaction with more
  than one operation", "refuses a host function that is not a contract
  invocation", "refuses an operation with a source other than the
  transaction's", "refuses an auth entry with address credentials" and
  "refuses a transaction that is not valid yet" in
  [`app-lib/multisig.test.ts`](../app-lib/multisig.test.ts); "refuses a contract
  that is not one of the configured four", "refuses an operation the console
  does not propose" and "refuses arguments of the wrong shape" in
  [`app/src/pages/sign.test.ts`](../app/src/pages/sign.test.ts).

### R13. A signing link read before the call lands

Whoever holds an authority's `/sign` link can read the call in it before it
lands.

- **Control:** The console puts the transaction after the link's `#`, which a
  browser does not send to the server that hosts the console. The signers pass
  the link to each other themselves. The transaction expires seven days after
  the console builds it, and the page then refuses to sign it.
- **Residual:** Anyone who sees the link, in a chat or an email, can read the
  call until it lands or expires. A holder who learns of a coming freeze can
  collect a covered claim, or move wallet shares to another listed account,
  before the freeze lands. If a report's link goes round while the epoch it
  will price is still open, whoever reads it can join that epoch knowing its
  price (O5). Nothing on chain shows who read a link.
- **Tests:** "shows the pending operation in the console's terms" and "signs,
  updates the link and submits at the threshold" (the transaction follows
  `/sign#`), and "sends an expired link back to the proposer without a share
  row", in
  [`app/src/pages/SignPage.test.tsx`](../app/src/pages/SignPage.test.tsx).
  Who reads a link: none, because nothing can observe it.

### R14. A listing change nobody sees

The registry's compliance authority delists, vetoes or lifts a veto, an
investor onboards, or governance changes a protocol address, and nobody
notices, or the signer later denies it.

- **Control:** Each act publishes an event with the account as a topic.
  `IdentityRegistered` (with the identity) when a wallet is linked, by
  onboarding or by compliance; `IdentityRemoved` when compliance unlinks one;
  `VetoSet` with `vetoed` true or false on every veto and every lifted veto;
  `ProtocolAddressAdded` and `ProtocolAddressRemoved` on the verifier, once per
  real change. A watcher filters on those topics
  ([monitoring plan P14](./MONITORING_PLAN.md#p14-an-address-listed-or-delisted)).
  `stored_identity`, `is_vetoed` and `is_protocol_address` give the current
  answer for any address, and the signed transaction stays in the network's
  history ([Repudiation](#repudiation)). OpenZeppelin's code publishes the
  rest: topic and trusted-issuer changes on the topics contract, each claim
  added or removed on an identity, and each allowed key, revocation
  (`ClaimRevoked`) and invalidation (`SignaturesInvalidated`) on an issuer.
- **Residual:** The kit runs no watcher. An RPC serves the event for about
  seven days; after that only a watcher's own records, a history archive or a
  full-history indexer have it. The event says what changed, not whose keys
  signed; the transaction does (R4). A claim that expires publishes nothing:
  the wallet stays linked and the verifier starts refusing it. No event says
  when the compliance contract ignored a module's refusal (X6).
- **Tests:** `onboarding_deploys_the_identity_adds_claims_and_registers` in
  [`identity-registry/src/test/onboarding.rs`](../contracts/identity-registry/src/test/onboarding.rs);
  `removal_vetoes_and_a_vetoed_wallet_cannot_onboard_or_attach`,
  `only_compliance_lifts_a_veto` and `a_wallet_can_be_vetoed_before_it_onboards`
  in
  [`identity-registry/src/test/platform.rs`](../contracts/identity-registry/src/test/platform.rs);
  `binding_the_vault_publishes_it_as_a_protocol_address` and
  `only_a_real_change_is_published` in
  [`identity-verifier/src/test/protocol.rs`](../contracts/identity-verifier/src/test/protocol.rs).

### R15. A claim issuer signs wrongly, fails, or runs other code

A KYC provider vouches for investors who should not hold shares, its issuer
contract breaks, or its code is not the kit's.

- **Control:** The topics contract trusts only issuers that run the kit
  issuer's Wasm (`NotKitIssuer`), and each only for the topics governance
  names; adding one waits for the timelock after setup, and removing one lands
  even during a wind-down. The verifier counts only the kit issuer's refusal
  codes (`ISSUER_REFUSALS`) and OpenZeppelin's `ClaimNotFound` as a "no".
  Anything else, a trap, a missing contract or a signature that fails at check
  time, is a fault: `Unavailable`, never 304 or 321. So is a required topic
  with no trusted issuer, or no required topic at all: nobody answered, so it
  is not a refusal. A code from `ISSUER_REFUSALS` counts as a "no" only from
  an issuer, never from the registry, the topics contract or an identity. A
  fault lets no one in,
  and the vault converts or burns no position on it: a priced deposit waits,
  outside a wind-down, and a zero-asset claim waits. Revoking and invalidating
  refuse with contract errors. An invalidation also refuses every claim
  created up to that moment, and the issuer refuses a claim dated in the
  future, so no stored claim escapes a later invalidation. A revocation or an
  invalidation is kept in a persistent entry, which keeps its value when it
  archives (X11), so it never lapses into a "yes".
- **Residual:** The provider's off-chain checks are trusted: its keys can make
  anyone pass the topics it is trusted for. An issuer deployed through an
  executable reference passes the code check, and its owner can swap the code
  later. Beyond the keys it holds, swapped code can make the issuer trap,
  which kit code cannot: a fault that holds priced deposits and share returns
  for every holder relying on it until governance replaces the issuer. So
  governance trusts only issuers deployed straight from the kit's Wasm, and
  checks it before proposing one: the issuer's contract instance entry
  (`stellar ledger entry fetch contract-data --contract <issuer> --instance`,
  or RPC `getLedgerEntries`) must show the executable `wasm` equal to the
  topics contract's `issuer_wasm()`, not a reference. Unless another trusted
  issuer of the same topic vouches for the holder, a broken issuer holds
  priced deposits outside a wind-down, and refuses new deposit requests, until
  it is fixed or replaced. Removing it is not a cure. A topic left with no
  trusted issuer is a fault too, so no one gets in and priced deposits keep
  waiting. If another issuer remains, a holder whose only claim came from the
  removed one is refused (304), and its priced deposits convert. So governance
  proposes the replacement and the removal together, applies the addition
  first, and has the new provider sign for those holders before the removal
  lands. Swapping the verifier's registry refuses every wallet the new
  registry does not link (321), so holders `attach` to the new registry before
  that swap lands, or their priced deposits convert. A claim issued in the
  same second as an invalidation is refused. A lost owner key means a new
  issuer and new claims for every investor it served. The provider allows a
  signing key per topic under a topics contract it names, and the issuer then
  accepts that key on the topic whichever verifier asks. So a key allowed
  under several topics contracts keeps signing on the topic until the
  provider removes it under each of them. Removing a key only stops its
  claims while it stays removed: allowed again, its claims count again
  unless revoked or invalidated. During a wind-down, removing an issuer still
  lands, but not while the vault is paused.
- **Tests:** `a_trapping_issuer_is_unavailable_not_304`,
  `a_missing_issuer_contract_is_unavailable`,
  `a_signature_failing_at_check_time_is_unavailable`,
  `every_kit_refusal_code_is_a_no`, `any_other_issuer_error_is_unavailable`,
  `one_failing_and_one_refusing_issuer_is_unavailable`,
  `one_failing_and_one_valid_issuer_is_verified`,
  `a_refusing_topic_wins_over_a_failing_one`,
  `a_topic_with_no_trusted_issuer_is_unavailable`,
  `no_required_topic_is_unavailable` and
  `an_issuer_refusal_code_from_any_other_contract_is_unavailable` in
  [`identity-verifier/src/test/faults.rs`](../contracts/identity-verifier/src/test/faults.rs);
  `an_invalidated_claim_is_refused_with_304` and
  `a_topics_only_issuer_moved_to_other_topics_leaves_it_unavailable` in
  [`identity-verifier/src/test/verification.rs`](../contracts/identity-verifier/src/test/verification.rs);
  `moving_a_topics_only_issuer_to_other_topics_leaves_it_incomplete` and
  `a_removal_in_a_wind_down_waits_while_the_vault_is_paused` in
  [`claim-topics/src/test/changes.rs`](../contracts/claim-topics/src/test/changes.rs);
  `a_claim_dated_in_the_future_is_refused`,
  `a_bumped_nonce_invalidates_earlier_signatures`,
  `a_revoked_claim_stays_refused_after_its_marker_ttl_runs_out`,
  `an_invalidated_claim_stays_refused_after_the_cutoff_ttl_runs_out`,
  `a_key_allowed_under_two_registries_signs_until_removed_from_both` and
  `the_refusal_codes_match_the_error_enum` in
  [`claim-issuer/src/test.rs`](../contracts/claim-issuer/src/test.rs);
  `a_trusted_issuer_must_run_the_kit_issuer_code` and
  `new_issuer_code_lands_through_the_timelock` in
  [`claim-topics/src/test/issuer_code.rs`](../contracts/claim-topics/src/test/issuer_code.rs);
  `a_verifier_fault_holds_a_priced_deposit_claim_open`,
  `a_verifier_fault_lets_no_one_in` and
  `a_verifier_fault_in_a_wind_down_surrenders_the_deposit` in
  [`identity_stack.rs`](../contracts/async-vault/src/test/identity_stack.rs).
  An issuer swapped through an executable reference: none, because the limit
  is stated, not guarded.

### R16. Self-service undoes a platform decision

A vetoed wallet lists itself again, a wallet is linked without valid claims,
or an investor shapes its own identity to fail or to cost too much.

- **Control:** `remove_identity` unlinks and vetoes in one call. Every path that
  links a wallet (`onboard`, `attach`, `add_identity`, `batch_add_identity`)
  refuses a vetoed wallet and asks the verifier's `check_claims`, reverting the
  whole transaction if it does not pass; only the compliance authority lifts a
  veto. Each links a wallet only to an identity that wallet owns: `onboard`
  deploys one, and the other three refuse another owner's identity
  (`NotIdentityOwner`), so no wallet is verified on another investor's
  claims. The registry links only identities running the kit's identity code
  (`NotKitIdentity`), records that code's hash, and stops answering for the
  wallet (321) if the code later changes, so an investor cannot turn its own
  refusal into a fault that holds a deposit open. The verifier reads only the
  claim id OpenZeppelin derives from each required topic and trusted issuer,
  never the identity's list, so added claims cannot push a check over budget.
  The claim it reads cannot grow either: the issuer checks its signature and
  data when it is added, and the identity refuses a URI over 256 bytes
  (`ClaimUriTooLong`), the one field the signature does not cover.
  The registry never calls `verify_identity`, which would read it back
  mid-call.
- **Residual:** After a lifted veto, the wallet onboards again with the
  identity it had, even on older kit code. A wallet whose identity code
  changed reads 321 while still linked, so `onboard` refuses it as already
  registered until compliance removes it and lifts the veto; only the investor
  can cause that. Each verification extends the identity it reads, so an
  investor who keeps using the vault keeps it alive. One nobody reads archives:
  `npm run extend` keeps the identity Wasm alive, not the identities, and the
  next transaction that needs it restores it.
- **Tests:** `removal_vetoes_and_a_vetoed_wallet_cannot_onboard_or_attach`,
  `onboarding_again_after_a_lifted_veto_keeps_the_identity`,
  `a_wallet_can_be_vetoed_before_it_onboards`,
  `compliance_cannot_list_a_wallet_under_another_wallets_identity` and
  `a_batch_refuses_an_identity_owned_by_another_wallet` in
  [`identity-registry/src/test/platform.rs`](../contracts/identity-registry/src/test/platform.rs);
  `onboarding_without_a_valid_claim_reverts_and_registers_nothing`,
  `attach_needs_the_identity_owner`,
  `attach_needs_the_kit_identity_code`,
  `attaching_an_identity_without_passing_claims_is_refused` and
  `an_identity_whose_code_changed_is_not_found` in
  [`identity-registry/src/test/onboarding.rs`](../contracts/identity-registry/src/test/onboarding.rs);
  `check_claims_never_calls_the_registry` and
  `a_claim_naming_another_topic_or_issuer_is_a_no` in
  [`identity-verifier/src/test/`](../contracts/identity-verifier/src/test/);
  `a_uri_over_the_cap_is_refused` in
  [`investor-identity/src/test.rs`](../contracts/investor-identity/src/test.rs).
  An identity stuffed with claims to exhaust the budget: none, because the
  verifier never reads the list.

## Redemption paths

### X1. The reserve cannot pay a priced exit

Priced exits owe more cash than the vault holds.

- **Control:** Pricing fixes the cash owed (`committed`) whether or not the cash
  is there. A claim pays when the liquid reserve (what the vault holds, less
  cancellable escrow) covers that claim's own amount; otherwise it fails with
  `ClaimNotCovered` and stays owed. Claims pay in any order, so a covered claim
  never waits behind a larger one. While anything is uncovered, nothing goes to
  the custodian. `uncovered()` shows the gap, and anyone can `fund` the vault.
- **Residual:** An exit waits for the treasury or the custodian, with no
  deadline. Being uncovered is not insolvency; whether the vault's assets cover
  its liabilities is for the attested price and governance.
- **Tests:** `a_claim_waits_until_the_reserve_covers_it`,
  `a_covered_claim_pays_while_a_larger_one_waits` and
  `the_treasury_cannot_deploy_while_anything_is_uncovered` in
  [`multi_epoch.rs`](../contracts/async-vault/src/test/multi_epoch.rs);
  `the_epoch_prices_but_the_claim_waits_for_the_cash` in
  [`redeem.rs`](../contracts/async-vault/src/test/redeem.rs); "the large claim
  waits" and "pays once the capital returns" in
  [`scripts/harness/guards.test.ts`](../scripts/harness/guards.test.ts).

### X2. A pause, a stale feed or a delisting blocks a covered claim

An administrative act stops a holder from collecting a priced, covered exit.

- **Control:** `claim_redeem` has no pause check and does not read the oracle.
  It asks the verifier about the holder but pays a delisted holder like a listed
  one, and one the verifier fails on too; only a claim that pays nothing waits
  for the verifier's answer (X4). Of the holder's own standing, only a freeze
  holds the claim (X3). The burn checks no identity, so the claim pays even
  while a verifier refuses the vault itself (R11).
- **Residual:** The claim still needs the liquid reserve to cover it, or it
  fails with `ClaimNotCovered` (X1). It also calls the share token, to check
  the freeze and burn the escrow, and the token calls the compliance contract.
  The kit's compliance contract ignores a module's refusal of the burn, but a
  module that runs the transaction out of budget still blocks it (X6), and so
  would a timelocked revoke of the vault's `manager` role on the token or an
  unbinding of the token from its compliance contract (R1).
- **Tests:** `a_paused_vault_still_pays_redemptions` in
  [`controls.rs`](../contracts/async-vault/src/test/controls.rs);
  `a_delisted_holder_can_still_claim_their_exit` and
  `a_verifier_that_stops_accepting_the_vault_still_pays_claims_and_cancellations`
  in [`compliance.rs`](../contracts/async-vault/src/test/compliance.rs);
  `a_priced_claim_still_pays_during_a_wind_down` in
  [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs), which pays
  a week after the price, when the test feed's one-hour report has long
  expired; `a_priced_redemption_still_pays_while_the_nav_is_paused` and
  `a_priced_redemption_still_pays_once_the_feed_goes_stale` in
  [`oracle_pricing.rs`](../contracts/async-vault/src/test/oracle_pricing.rs).

### X3. A frozen holder

A freeze is used to take or redirect a holder's value.

- **Control:** The vault refuses a frozen holder's requests, claims and
  cancellations with `Frozen`. What it owes them stays recorded, and no other
  holder can claim that record: escrowed cash, priced but unminted shares,
  escrowed shares, priced cash in `committed`, and a wind-down credit in
  `wind_down_owed`. A partial freeze limits a redemption or a wind-down claim to
  the free shares. Lifting the freeze releases everything. A legal transfer
  reaches only wallet shares (R10). On the token, a frozen account cannot send
  or receive shares, or spend an allowance (`AddressFrozen`). A partial freeze
  locks shares in an account's own balance, not the address, so the account
  can still spend an allowance. The `manager`'s `forced_transfer` ignores a
  freeze in both directions and unfreezes what it takes; only the vault holds
  that role, and it refuses a frozen holder (`Frozen`) before it moves any
  share. A freeze keeps its value when its entry archives (X11).
- **Residual:** A freeze holds even a covered claim, for as long as it lasts.
  Lifting a freeze needs a live `compliance` holder (R9). The record is safe,
  but the cash behind it is pooled: while the reserve is short, other covered
  claims pay first (X1), and after a loss of reserve in a wind-down, claims can
  spend each other's cash (X8). The vault cannot pay an authority directly. A
  refund for a deposit worth less than one share at its price is not tracked as
  owed: it waits in the free reserve, where the treasury can deploy it or a
  wind-down round can credit it to others. Counsel must confirm the hold for
  each jurisdiction.
- **Tests:** `a_frozen_holder_is_paid_only_after_the_freeze_lifts`,
  `a_frozen_investors_escrow_stays_until_the_freeze_lifts`,
  `a_frozen_investor_is_not_minted_until_unfrozen`,
  `a_frozen_holder_cannot_queue_an_exit`,
  `a_partial_freeze_limits_an_exit_to_the_free_shares` and
  `a_frozen_investors_zero_share_refund_is_held` in
  [`compliance.rs`](../contracts/async-vault/src/test/compliance.rs);
  `a_frozen_holder_cannot_take_shares_back` in
  [`share_returns.rs`](../contracts/async-vault/src/test/share_returns.rs);
  `a_frozen_holders_slice_stays_owed_until_the_freeze_lifts` and
  `a_partial_freeze_keeps_frozen_shares_out_of_a_wind_down_claim` in
  [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs);
  `a_frozen_spender_cannot_spend_an_allowance` and
  `the_managers_forced_transfer_moves_a_frozen_holders_shares_both_ways` in
  [`share-token/src/test.rs`](../contracts/share-token/src/test.rs);
  `a_freeze_still_holds_after_its_entry_expires` and
  `a_partial_freeze_still_holds_after_its_entry_expires` in
  [`share-token/src/test_ttl.rs`](../contracts/share-token/src/test_ttl.rs).

### X4. A delisted holder

Delisting traps a holder in shares they may no longer hold, an unlisted
address gets in, or a verifier fault is read as a delisting.

- **Control:** The vault checks the identity when a deposit is requested,
  before any cash moves. A delisted holder who is not frozen can request a
  redemption, claim cash and cancel a deposit. When they claim a priced deposit,
  the vault mints the shares into its own escrow and adds them to their
  redemption in the open epoch, paid in cash at that epoch's price; in a
  wind-down they join the holder's entitlement. They cannot cancel a redemption
  back into shares. The kit's verifier passes the vault as a protocol address,
  so the conversion's mint and a redemption request work whatever the vault's
  own listing. The verifier tells a fault from a refusal: it fails with
  `Unavailable`, never 304 or 321, when a contract it depends on fails or no
  issuer can answer, and the vault then holds instead of converting or burning
  (`VerifierFailed`), outside a wind-down. The token's `manager` transfer
  checks only the receiver, so the vault can escrow a delisted holder's
  shares; the token would refuse to hand them back, and the vault refuses that
  return first (`NotAllowlisted`). A link whose entry archives keeps its value,
  so it never reads as a delisting (X11).
- **Residual:** They leave at a later epoch's price, and a fall since their
  deposit was priced is theirs. A fault holds a priced deposit, and a
  zero-asset claim, until the verifier answers; in a wind-down a fault counts
  as a refusal and surrenders the deposit into the payout, which pays the same.
  A redemption priced at zero assets cannot give its shares back to a delisted
  holder, so its claim burns them, as a wind-down claim does: the holder loses
  shares worth less than one asset unit, and the request settles. Of the
  verifier's results, only an answer burns them, and only two codes count as
  one: `RWAError::IdentityVerificationFailed` (304), the standard refusal, and
  `IRSError::IdentityNotFound` (321), the answer for an address the registry
  does not link. Anything else is a failure: the claim fails (`VerifierFailed`),
  nothing moves, and the request waits for a retry. A third-party verifier that
  refuses with another code leaves such a request, and its epoch's cash
  remainder, open until it answers with one of the two. The vault takes both
  codes at their word: a verifier from outside the kit that reports a failing
  issuer as 304, as OpenZeppelin's default does, burns a zero-asset claim on a
  fault, a loss under one asset unit that needs the holder's own signed claim.
  Only the holder can start an exit: nothing lets compliance or governance
  redeem a holder who is no longer eligible. If a fund's terms require that, it
  needs a new power, and counsel must confirm the process.
- **Tests:** `an_investor_who_was_never_allowlisted_is_refused_before_any_cash_moves`,
  `a_delisted_holder_can_still_queue_an_exit`,
  `a_delisted_holder_cannot_cancel_redemption_back_to_shares` and
  `a_verifier_that_cannot_answer_refuses_a_deposit_as_a_fault` in
  [`compliance.rs`](../contracts/async-vault/src/test/compliance.rs);
  `a_delisted_holders_priced_deposit_joins_their_redemption_in_the_open_epoch`,
  `a_verifier_fault_for_one_holder_holds_the_priced_deposit_open`,
  `a_verifier_fault_for_every_address_fails_the_deposit_claim` and
  `in_a_wind_down_a_verifier_fault_surrenders_the_priced_deposit` in
  [`delisted.rs`](../contracts/async-vault/src/test/delisted.rs);
  `a_kyc_refusal_still_converts_a_priced_deposit`,
  `a_redemption_request_works_whatever_the_vault_listing` and
  `a_verifier_fault_holds_a_priced_deposit_claim_open` in
  [`identity_stack.rs`](../contracts/async-vault/src/test/identity_stack.rs);
  `a_zero_asset_redemption_the_holder_cannot_take_back_burns_and_settles` in
  [`settlement.rs`](../contracts/async-vault/src/test/settlement.rs);
  `a_delisted_holder_cannot_take_shares_back`,
  `a_worthless_exit_burns_for_a_holder_with_no_identity`,
  `a_worthless_exit_waits_while_the_verifier_cannot_answer` and
  `a_worthless_exit_waits_while_the_verifier_fails_with_any_other_code` in
  [`share_returns.rs`](../contracts/async-vault/src/test/share_returns.rs);
  `the_manager_escrows_a_delisted_holders_shares_but_cannot_return_them` in
  [`share-token/src/test.rs`](../contracts/share-token/src/test.rs);
  `the_vault_is_verified_without_any_claim` and
  `the_bound_vault_cannot_be_removed_as_protocol_address` in
  [`identity-verifier/src/test/protocol.rs`](../contracts/identity-verifier/src/test/protocol.rs);
  `a_link_whose_ttl_ran_out_still_answers` in
  [`identity-registry/src/test/ttl.rs`](../contracts/identity-registry/src/test/ttl.rs).

### X5. Escrowed shares that should come back

A token pause, the vault's own delisting or the rules stop a cancelled
redemption from returning.

- **Control:** Outside a wind-down, `cancel_redeem` checks the holder itself
  (not frozen, passes the identity check) and returns the shares with the
  manager's `forced_transfer`, which the compliance modules judge as a forced
  move. Neither the token pause nor the vault's own listing applies to that
  move.
- **Residual:** A return that fails, whether a module refuses it or fails,
  is refused with `HolderNotEligible`; the request stays and is paid in cash
  once priced. If that price pays nothing, the claim burns the shares instead
  of returning them, so a module that fails costs the holder shares worth
  under one asset unit, and only on the holder's own signed claim. In a
  wind-down no shares come back: the escrow is burned into the holder's
  entitlement.
- **Tests:** `a_token_pause_stops_trading_but_not_a_share_return`,
  `a_delisted_vault_still_returns_escrowed_shares`,
  `a_return_the_compliance_rules_refuse_stays_escrowed`,
  `a_worthless_exit_the_compliance_rules_refuse_to_return_burns`,
  `a_worthless_exit_burns_like_a_refusal_when_the_compliance_rules_fail` and
  `a_partial_freeze_does_not_stop_a_return` in
  [`share_returns.rs`](../contracts/async-vault/src/test/share_returns.rs);
  `an_escrowed_redemption_cancelled_in_a_wind_down_joins_the_payout` in
  [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs).

### X6. A compliance module blocks exits

A module on the compliance contract refuses or fails, so the token's calls fail.

- **Control:** The exit rule. Once the kit's compliance contract is bound to its
  vault, it calls every module with `try_` and ignores a refusal or a failure
  on any move into the vault (a redemption request's escrow, a conversion's
  escrow, of any `TransferKind`), on a mint to the vault and on every burn (a
  claim's burn, a wind-down surrender or payout). The modules still see those
  moves, so counters stay right, and a refusing module's own changes roll back
  for that move only. Only the token's `manager` burns, and the vault's setup
  requires the vault to hold that role alone. On the kit's compliance
  contract, modules change only through the vault's timelock after setup,
  never while the vault is paused. A wind-down refuses every module, binding
  or admin change except removing a module: governance may remove any module,
  failing or not, after the normal delay, the same power it already has
  outside a wind-down. The kit registers no modules.
- **Residual:**
  - `try_` cannot catch a module that runs the transaction out of budget or
    resource limits, or that hits another error the host does not recover
    from, such as touching a ledger entry outside the footprint. Such a module
    still blocks even a covered exit until its removal lands, the normal delay
    after it is proposed, in a wind-down too. A vault pause holds the removal
    as it holds every change, and adds the time paused, until governance
    lifts the pause.
  - Every other move still runs all modules and stops at a refusal: a mint to a
    holder at a share claim blocks that claim and keeps its epoch's share side
    open, and a share return refused or failed leaves the holder in the queue
    to exit in cash (X5).
  - The rule keys on the bound vault and on the token's `manager` role. Another
    token bound to the same compliance contract would also skip refusals on
    its burns and moves into the vault; binding one is timelocked, and the
    vault's setup requires its own token among the linked tokens, not alone
    in them. A second
    `manager` granted after setup (timelocked, and shown by
    `health().sole_token_manager`) would burn past modules too, but it can burn
    anyway.
  - No event records an ignored refusal, so a counter module can drift
    without anyone seeing it.
  - Because removal is not conditioned on the module failing, a compromised or
    adversarial governance could remove a working module during a wind-down to
    drop a rule it enforced (a holder limit, a transfer restriction) for the
    rest of it. What stays protected: exits keep working either way, the
    vault's own checks (the identity check, a freeze, reserve coverage) are not
    modules and cannot be removed this way, and the delay still gives holders
    and the operator notice before the removal lands.
  - An external compliance contract changes its modules under its own
    governance and has no exit rule (R11).
- **Tests:** `a_module_refusing_burns_does_not_block_a_redemption_claim`,
  `a_module_refusing_mints_does_not_block_a_conversion_to_an_exit` and
  `a_compliance_module_that_refuses_the_mint_blocks_a_priced_claim` in
  [`compliance.rs`](../contracts/async-vault/src/test/compliance.rs);
  `a_module_refusing_returns_still_blocks_a_cancellation` in
  [`share_returns.rs`](../contracts/async-vault/src/test/share_returns.rs);
  `a_module_refusing_burns_does_not_block_a_wind_down_claim` and
  `a_module_still_comes_off_through_the_timelock_in_a_wind_down` in
  [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs);
  `a_refused_mint_keeps_a_priced_deposit_epoch_open` in
  [`settlement.rs`](../contracts/async-vault/src/test/settlement.rs);
  `a_refusing_module_does_not_stop_a_move_into_the_vault`,
  `a_refusing_module_does_not_stop_a_mint_to_the_vault`,
  `a_refusing_module_does_not_stop_a_burn`,
  `a_refusing_module_still_stops_a_move_to_a_holder` and
  `a_counting_module_sees_moves_into_the_vault` in
  [`compliance/src/test/exit_rule.rs`](../contracts/compliance/src/test/exit_rule.rs);
  `after_setup_rule_changes_wait_for_the_timelock`,
  `nothing_lands_while_the_vault_is_paused_or_winding_down`,
  `removing_a_module_still_lands_through_the_timelock_during_a_wind_down` and
  `removing_a_module_in_a_wind_down_waits_while_the_vault_is_paused` in
  [`compliance/src/test/changes.rs`](../contracts/compliance/src/test/changes.rs).
  A module that exhausts the budget: none; removal is the defense, and its
  path through the timelock in a wind-down is tested above.

### X7. Escrow behind stalled pricing

A stale feed, a stopped manager or a pause keeps escrowed cash or shares from
coming back.

- **Control:** Cancelling is one atomic step that returns the whole escrow. It
  is open while the epoch is open. For a sealed epoch it stays open until a
  valid report accepted at or after the seal can be read with the vault
  unpaused, even during the notice (O6). It opens again if that report expires
  or falls out of the band, if the NAV or the vault is paused, or if the report
  is cleared, an oracle swap leaves none, or the feed traps or answers a share
  price of zero or less (O9). It stays open throughout a wind-down.
- **Residual:** Between a readable report and the end of the notice, a request
  can be neither cancelled nor priced; the notice is at most 30 days. A frozen
  holder cannot cancel (X3). A delisted holder's redemption does not come back
  as shares; it is paid in cash (X4). Nobody exits at a price until pricing
  resumes.
- **Tests:** `a_sealed_epoch_is_still_cancellable`,
  `a_sealed_epoch_cancels_once_the_feed_goes_stale`,
  `a_sealed_epoch_cancels_while_the_nav_is_paused` and
  `the_pause_never_blocks_a_cancellation` in
  [`cancel.rs`](../contracts/async-vault/src/test/cancel.rs);
  `the_notice_does_not_reopen_the_cancellation_window` in
  [`notice.rs`](../contracts/async-vault/src/test/notice.rs);
  `a_sealed_deposit_cancels_when_the_feed_traps`,
  `a_sealed_redemption_cancels_when_the_feed_traps`,
  `a_feed_that_traps_on_its_state_neither_prices_nor_blocks_a_cancel`,
  `both_sides_of_a_sealed_epoch_cancel_when_the_feed_traps_on_its_price` and
  `both_sides_of_a_sealed_epoch_cancel_when_the_feed_prices_at_zero_or_less`
  in [`oracle_swap.rs`](../contracts/async-vault/src/test/oracle_swap.rs);
  `an_epoch_sealed_before_the_announcement_is_still_cancellable` in
  [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs); "the deposit
  can now be cancelled and the asset returns" in
  [`scripts/harness/guards.test.ts`](../scripts/harness/guards.test.ts).

### X8. Wind-down

A wind-down is used to trap holders, is stalled, or pays some holders at
others' cost.

- **Control:** Governance proposes it. Once its delay of 7 to 90 days has run,
  anyone can activate it; until then governance may cancel it. From the
  proposal on, the vault takes no new deposit. Once active, it cannot be
  undone. It takes no new requests, prices nothing and sends nothing to the
  custodian, while priced claims, cancellations and funding go on. Anyone
  finalizes a round. Each round credits only the free reserve, pro rata to a
  supply snapshot taken at the first round, and every payment rounds in the
  vault's favour. The snapshot counts holders' shares only: the share token
  refuses a transfer into the vault. A round claim pays only when the liquid
  reserve covers it, as a priced claim does, so it never takes escrow a
  depositor can still cancel; one that pays nothing needs no cover.
  `uncovered()` counts what the rounds owe.
- **Residual:**
  - It pays out only what is on chain. The vault cannot make the custodian
    return capital.
  - A holder who never claims is never paid. Rounding leaves less than one unit
    per holder in `wind_down_owed` at any price the oracle allows, plus the
    value of any shares the snapshot counted that were never minted.
  - No queued change applies during a wind-down except a grant of the token's
    `compliance` role and removing a compliance module, a claim topic, a
    trusted issuer or a protocol address, so nothing else can be fixed then
    (X6, R15). A verifier fault counts as a refusal then, so a broken issuer
    cannot hold a deposit open for the rest of the wind-down.
  - After a loss of reserve, such as an issuer clawback (X10), priced claims
    and round claims draw on the same liquid reserve, and whoever claims first
    is paid. The vault does not decide who bears the loss (X10).
    `uncovered()` shows the gap, and funding it lifts the refusals.
  - Shares sent to a vault before its token was upgraded stay in the snapshot,
    and no one can claim their slice.
- **Tests:** `only_governance_proposes`,
  `governance_proposes_and_anyone_activates_after_the_delay`,
  `governance_cancels_a_proposal_before_activation`,
  `an_active_wind_down_cannot_be_cancelled`, `anyone_may_finalise_a_round`,
  `a_round_leaves_priced_liabilities_alone`,
  `uncovered_counts_what_the_rounds_owe`,
  `a_round_claim_waits_rather_than_spend_deposit_escrow`,
  `a_round_claim_passes_when_cover_equals_the_payout`,
  `a_round_claim_that_pays_nothing_needs_no_cover`,
  `the_payouts_never_exceed_what_the_rounds_credited`,
  `multiple_rounds_with_floor_dust_remain_solvent_for_last_claimant`,
  `a_round_of_one_unit_at_the_lowest_price_still_credits_it`,
  `at_the_lowest_price_holders_collect_the_reserve_less_a_unit_each`,
  `the_claimable_view_and_the_claim_fail_alike_at_the_overflow_edge`,
  `the_claimable_view_shows_what_the_claim_then_pays` and
  `the_vault_cannot_claim_against_its_own_escrowed_shares` in
  [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs);
  `wind_down_delay_elapsed_refuses_before_the_activation_time` (the guard
  `activate_wind_down` runs) and
  `holder_not_the_vault_refuses_the_vault_itself` in
  [`guards.rs`](../contracts/async-vault/src/test/guards.rs).

### X9. Rounding and amounts below one share

Rounding lets a claim take more than its share, or a tiny deposit is lost.

- **Control:** Conversions round down, in the vault's favour. Claims round one
  by one, so together they never pay more than pricing promised. Each side of
  an epoch releases its remainder once its own requests settle, and only once:
  the cash remainder leaves `committed` after the last redemption and stays in
  the reserve (`EpochCashReconciled`), the share remainder leaves
  `pending_mint_shares` after the last deposit (`EpochSharesReconciled`). A
  running total that would go below zero fails (`AccountingMismatch`) instead
  of being clamped. A deposit worth less than one share mints nothing and is
  refunded at claim, from the free reserve.
- **Residual:** Rounding remainders stay with the fund. A request that never
  settles keeps its side's remainder in the totals. The refund for a deposit
  below one share is not set aside when the epoch is priced: the treasury or a
  wind-down round can spend that cash first, and the claim then waits for the
  free reserve. It waits on its own epoch's cash remainder only until that
  epoch's last redemption settles.
- **Tests:** `deposit_and_redeem_round_trip_never_manufactures_assets` and
  `conversion_rounds_down_in_the_vaults_favour` in
  [`conversions.rs`](../contracts/async-vault/src/test/conversions.rs);
  `the_last_redemption_claim_clears_the_cash_remainder_and_says_so_once`,
  `a_zero_share_refund_is_paid_once_its_epochs_redemptions_settle`,
  `each_remainder_leaves_once_whichever_side_settles_last`,
  `a_settled_epoch_leaves_no_remainder_in_the_totals` and
  `a_total_that_would_go_below_zero_fails_loudly` in
  [`settlement.rs`](../contracts/async-vault/src/test/settlement.rs);
  `a_deposit_below_one_share_is_refunded_at_claim` and
  `a_refund_after_pricing_leaves_the_priced_total_unchanged` in
  [`deposit.rs`](../contracts/async-vault/src/test/deposit.rs);
  `a_dust_refund_never_takes_committed_money` in
  [`cancel.rs`](../contracts/async-vault/src/test/cancel.rs);
  `a_zero_share_refund_is_refused_once_a_round_has_taken_the_reserve` in
  [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs).

### X10. The deposit asset's issuer freezes or claws back the vault's cash

The issuer of the deposit asset freezes the vault's balance or takes it back.

- **Control:** The kit cannot stop the issuer; it is a declared risk of the
  chosen asset. A payout goes only to the holder's own address. After a
  clawback, the vault pays in this order and refuses the rest by name:
  1. Escrow a depositor can still cancel. `cancel_deposit` pays when the
     vault's balance covers that deposit's own amount; otherwise
     `EscrowNotCovered`. While the balance is below the total cancellable
     escrow, `request_deposit` refuses with `EscrowNotCovered`, so a new
     deposit never pays an earlier cancellation.
  2. Priced redemptions. `claim_redeem` pays when the liquid reserve (the
     balance less cancellable escrow) covers its own amount; otherwise
     `ClaimNotCovered`, and the claim stays owed in `committed`.
  3. What wind-down rounds owe sits beside priced redemptions. `claim_wind_down`
     pays when the liquid reserve covers its own amount; otherwise
     `ClaimNotCovered`, and the payout stays owed in `wind_down_owed`.
  4. Last, and only from the free reserve: a refund of a deposit below one
     share (`claim_deposit`, `ClaimNotCovered`) and a transfer to the custodian
     (`deploy_to_custodian`, `ReserveCommittedToExits`).

  `uncovered()` shows the gap,
  `committed + wind_down_owed + cancellable_escrow - balance` when positive.
  Once the treasury funds it with `fund`, the refusals for cancellations,
  priced claims, wind-down claims and new deposits lift. A refund of a deposit
  below one share and a transfer to the custodian also need free reserve, which
  `uncovered()` does not show.
- **Residual:**
  - Within each class, whoever acts first is paid first. The vault does not
    decide who finally bears the loss.
  - Pricing does not read the balance. An epoch priced during the gap mints its
    deposits in full, and the loss reaches holders through the NAV.
  - A freeze leaves the vault's balance readable, so the vault's checks pass
    and the transfer fails inside the asset with the asset's own error. Every
    cash exit waits until the freeze lifts.
  - A mainnet deploy reads the issuer's authorization flags and prints what
    each allows, as the design doc's §8.10 says; it refuses on none.
- **Tests:** `a_cancellation_the_balance_cannot_cover_is_refused_by_name`,
  `cancellations_are_paid_in_the_order_they_come_while_the_balance_lasts`,
  `no_deposit_is_taken_while_the_balance_is_below_the_escrow`,
  `a_priced_redemption_waits_while_the_issuer_has_taken_the_escrow`,
  `a_refund_below_one_share_waits_while_the_issuer_has_taken_the_escrow`,
  `nothing_goes_to_the_custodian_while_the_issuer_has_taken_the_escrow` and
  `pricing_ignores_a_shortfall_and_mints_the_full_deposit` and
  `a_frozen_vault_balance_holds_every_cash_exit_until_it_lifts` in
  [`clawback.rs`](../contracts/async-vault/src/test/clawback.rs);
  `a_claim_waits_until_the_reserve_covers_it` in
  [`multi_epoch.rs`](../contracts/async-vault/src/test/multi_epoch.rs);
  `uncovered_counts_what_the_rounds_owe` and
  `a_round_claim_waits_rather_than_spend_deposit_escrow` in
  [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs). The
  mainnet deploy's read of the flags: "a real deploy prints the flags before
  its first transaction, records them, and refuses on none" and "an issuer
  with no account stops a real deploy and is listed in a dry run" in
  [`scripts/harness/lib/mainnet.test.ts`](../scripts/harness/lib/mainnet.test.ts),
  against a stubbed network.

### X11. Storage that expires

An idle contract's instance, code or entries archive, so a transaction that
needs them must restore them first, or a temporary entry expires.

- **Control:** On the pinned protocol (`soroban-env-host` 28.0.2), an archived
  persistent entry, contract instance or Wasm keeps its value. A transaction
  that touches it brings it back when the transaction includes the restore,
  and pays for it; simulation adds the restore to such a transaction. Nothing
  is lost: a request, an epoch, a link, a veto, a freeze, a revocation or a
  queued change reads the same once restored. Only a temporary entry reads as
  absent when it expires. The kit's own code keeps no temporary entry.
  OpenZeppelin keeps two kinds, and both expire on purpose: a share token
  allowance, at the ledger its owner chose, and a pending admin hand-over, at
  the offer's last ledger. To keep restores rare, each contract extends its instance and the
  kit's own entries on the calls kit spec §5 lists: on the vault, every call
  that reads or writes them; on the token, every call that moves shares or
  changes a setting; on the topics contract, every admin call and the read of
  its topics and issuers that every verification makes. OpenZeppelin extends
  an entry when it reads it, and the kit reads back each entry it creates
  through OpenZeppelin, so a new entry gets its full lifetime in the
  transaction that creates it. Role entries are the exception: after a
  grant, a role check extends only that account's role entry, and a revoke
  rewrites the member list without extending it.
  `npm run extend -w scripts/harness` restores and extends each instance, its
  Wasm and each pending change
  ([kit spec §5](./kit-spec.md#5-storage-lifetime-ttl-policy)).
- **Residual:** An entry nobody touches archives 30 days after its last renewal
  (90 for a role), and on mainnet no sooner than 120 days after it was created.
  The next transaction that needs it pays the restore, and restoring many
  entries can take separate transactions. A client that does not send the
  transaction as simulated, with its restore, fails until the entry is
  restored. Each investor's identity contract extends its instance when its
  owner entry or a claim is read, so every verification renews it.
  `npm run extend` does not cover identities, so one nobody verifies archives,
  and the next transaction that needs it restores it. A compliance contract
  or identity registry from outside the kit should extend its own entries the
  same way, or each transaction that reads them pays to restore them.
- **Tests:** `any_vault_read_restores_the_instance_ttl`,
  `a_pending_request_still_claims_after_most_of_a_month`,
  `a_request_still_claims_after_its_entries_archive` and
  `an_open_request_still_cancels_after_its_entry_archives` in
  [`ttl.rs`](../contracts/async-vault/src/test/ttl.rs);
  `reading_a_decayed_entry_restores_the_full_ttl` in
  [`strata-storage/src/test.rs`](../crates/strata-storage/src/test.rs);
  `a_change_whose_entry_ttl_ran_out_still_lands` in
  [`strata-timelock/src/test/queue.rs`](../crates/strata-timelock/src/test/queue.rs);
  `a_freeze_still_holds_after_its_entry_expires` and
  `a_partial_freeze_still_holds_after_its_entry_expires` in
  [`share-token/src/test_ttl.rs`](../contracts/share-token/src/test_ttl.rs);
  `a_link_whose_ttl_ran_out_still_answers` and
  `a_veto_whose_ttl_ran_out_still_refuses_onboarding` in
  [`identity-registry/src/test/ttl.rs`](../contracts/identity-registry/src/test/ttl.rs);
  `a_revoked_claim_stays_refused_after_its_marker_ttl_runs_out` and
  `an_invalidated_claim_stays_refused_after_the_cutoff_ttl_runs_out` in
  [`claim-issuer/src/test.rs`](../contracts/claim-issuer/src/test.rs);
  `reading_a_claim_extends_the_instance` in
  [`investor-identity/src/test.rs`](../contracts/investor-identity/src/test.rs);
  `reading_the_topics_and_issuers_extends_the_instance` in
  [`claim-topics/src/test/ttl.rs`](../contracts/claim-topics/src/test/ttl.rs).
  The test environment reads an entry past its lifetime with its value, as
  the network does once the restore is in the transaction. So the tests that
  read entries after their lifetime ran out show that nothing is lost; the
  restore itself is the network's, and no test runs it.

### X12. Resource limits, contention and griefing

Many requests in one epoch, or someone who wants to get in the way, push calls
past a transaction's limits, make them compete for the same entries, or keep
others out.

- **Control:** Pricing and wind-down rounds read only running totals, so their
  cost does not grow with the number of requests, and each holder mints, burns
  or is paid in their own call
  ([design doc §8.4](./strata-product-and-architecture.md#84-request-lifecycle)).
  No call walks over holders or requests. A holder has at most one deposit and
  one redemption request per epoch. Whoever sends a request pays its fee and
  the storage for its entry. Deposits need a verified address, and
  redemptions need shares. An investor pays for its own onboarding, and the
  verifier's work per check is bounded by the topics and issuers governance
  chose, not by how many claims an identity holds (R16).
- **Residual:** Requests, cancellations and claims write entries that all
  holders share: the running totals in the vault's instance, each epoch's
  record and settlement record, and the vault's own asset and share balances.
  Calls in the same ledger compete for those entries, and nothing has measured
  how many fit in one ledger. Anyone holding the asset can call `fund` with one
  unit, and a verified investor can request and cancel a deposit again and
  again, paying only fees. A verified investor can also fill the deposit
  cap with a deposit and cancel it before pricing, keeping others out of that
  epoch. Governance can raise the cap at once, and compliance can delist the
  investor.
- **Tests:** none yet for cost or contention; a measurement is planned.
  `cancellation_frees_capacity` in
  [`deposit_cap.rs`](../contracts/async-vault/src/test/deposit_cap.rs) shows a
  deposit holding the whole cap and its cancellation freeing it;
  `the_same_investor_can_request_again_after_cancelling` in
  [`cancel.rs`](../contracts/async-vault/src/test/cancel.rs).

### X13. An upgrade cannot read what the vault stored

An upgrade changes the shape of a stored type, so the new code cannot read
entries the old code wrote: requests, settlement records, wind-down positions,
or queued changes.

- **Control:** After setup, upgrades wait for the timelock (R1). The vault, the
  share token and the oracle each keep a `schema_version`. The kit spec says
  this release is deployed fresh rather than upgraded in place over an earlier
  vault, because its settlement record cannot count requests made before it
  existed
  ([kit spec, Invariant 7](./kit-spec.md#invariant-7-directional-rounding--non-creation-of-value)).
  The oracle's own case has a written recovery (O11). This release also
  changes a stored type: the vault's settlement record (`EpochSettlement`)
  replaces `reconciled` with `shares_reconciled` and `cash_reconciled`. It is
  therefore deployed fresh, as the rule above already requires; it is never
  upgraded in place over a vault that stored records of the old shape. A
  share token deployed on OpenZeppelin 0.7.2 is not upgraded in place either:
  0.7.2 kept the supply in the token's instance, and this release reads it
  from its own entry, so it would read a supply of zero.
- **Residual:** No release ships a `migrate`; only test builds have one. If an
  upgrade changes a stored struct's fields or a variant's payload, every entry
  of the old shape fails to decode. Read from the code, not from a test, that
  would mean: claims and cancellations on old requests revert, and so do
  `pending_changes()`, applying a queued change of the old shape, and proposing
  a code change while any change of the old shape is queued (an upgrade, or on
  the vault also an upgrade-delay change). Cancelling such a change still
  works, since cancelling does not read it. Recovery needs a migration written
  for that release.
- **Tests:** `applying_a_wasm_change_replaces_the_code` (a probe build of the
  vault with a test-only `migrate`),
  `the_token_upgrades_under_live_balances_and_open_requests`
  (a token upgrade that keeps the storage shape, under live balances and open
  requests), and `the_vault_upgrades_under_open_requests_and_a_proposed_wind_down`
  (a vault upgrade that keeps an open epoch, a priced redemption, a queued
  change and a proposed wind-down, and lets the new code pay, apply, price and
  wind down from them), all with `--features upgrade_wasm`, in
  [`upgrade.rs`](../contracts/async-vault/src/test/upgrade.rs);
  `the_oracle_upgrades_under_a_live_valuation`, also with `upgrade_wasm`, in
  [`nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs).
  A vault upgrade over stored entries of another shape: none. This release
  changes `EpochSettlement` but is deployed fresh, so no vault ever holds both
  shapes; the failures above are read from the code. A test belongs with the
  first release that must upgrade a live vault across a changed type, together
  with the migration it needs.

### X14. A call made in a holder's name

Someone requests, cancels or claims for a holder who did not sign, to move the
holder's escrow or take their payout.

- **Control:** Each request, cancellation and claim names its holder and asks
  that holder to sign. The vault has no operators or approvals, so no other
  account can act for a holder. A claim pays the holder, never the caller. A
  wind-down claim for the vault's own address is refused (`NoEntitlement`).
- **Residual:** Whoever holds a holder's keys acts as that holder. A wallet that
  signs without showing the call is outside the kit.
- **Tests:** `request_deposit_needs_the_investor_authorisation`,
  `one_investor_signature_covers_the_request_and_the_transfer` and
  `claiming_needs_the_investor_authorisation` in
  [`deposit.rs`](../contracts/async-vault/src/test/deposit.rs);
  `request_redeem_needs_the_holder_authorisation` in
  [`redeem.rs`](../contracts/async-vault/src/test/redeem.rs);
  `cancel_deposit_asks_the_holder_for_one_signature`,
  `cancel_redeem_asks_the_holder_for_one_signature`,
  `claim_redeem_asks_the_holder_for_one_signature` and
  `claim_wind_down_asks_the_holder_for_one_signature` in
  [`signatures.rs`](../contracts/async-vault/src/test/signatures.rs);
  `the_vault_cannot_claim_against_its_own_escrowed_shares` in
  [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs).

## STRIDE

STRIDE sorts threats into six kinds: spoofing, tampering, repudiation,
information disclosure, denial of service and elevation of privilege. The
threats above are grouped by area instead. The table places each one under the
kinds it belongs to. The sections after it say what each kind covers here, and
cover in full the three that the threats above cover least: spoofing,
repudiation and information disclosure.
[`STRIDE-threat-model.md`](./STRIDE-threat-model.md) presents the same threats
in the format of Stellar's STRIDE template, with a data flow diagram.

### Map

S: spoofing. T: tampering. R: repudiation. I: information disclosure. D: denial
of service. E: elevation of privilege.

| Threat | S | T | R | I | D | E |
| --- | --- | --- | --- | --- | --- | --- |
| [O1](#o1-one-false-report-within-the-limits) One false report within the limits |   | x |   |   |   |   |
| [O2](#o2-a-walk-of-reports) A walk of reports |   | x |   |   |   |   |
| [O3](#o3-a-real-move-larger-than-a-cap) A real move larger than a cap |   | x |   |   | x |   |
| [O4](#o4-the-feed-goes-stale) The feed goes stale |   |   |   |   | x |   |
| [O5](#o5-time-games) Time games |   | x |   |   |   |   |
| [O6](#o6-declining-a-price-after-seeing-it) Declining a price after seeing it |   |   |   | x |   |   |
| [O7](#o7-the-nav-pause-used-to-stall-pricing) The NAV pause used to stall pricing |   |   |   |   | x |   |
| [O8](#o8-clearing-the-stored-report) Clearing the stored report |   | x |   |   |   |   |
| [O9](#o9-governance-changes-the-limits-or-the-feed) Governance changes the limits or the feed | x | x |   |   |   |   |
| [O10](#o10-the-proof-proves-nothing-on-chain) The proof proves nothing on chain |   | x | x |   |   |   |
| [O11](#o11-an-oracle-upgraded-in-place-cannot-read-its-old-report) An oracle upgraded in place cannot read its old report |   |   |   |   | x |   |
| [O12](#o12-an-integrator-reads-a-price-the-vault-would-refuse) An integrator reads a price the vault would refuse |   | x |   |   |   |   |
| [O13](#o13-choosing-which-report-prices-an-epoch) Choosing which report prices an epoch |   | x |   |   |   |   |
| [O14](#o14-an-integrator-relies-on-the-sep-40-feed) An integrator relies on the SEP-40 feed | x | x |   |   | x |   |
| [R1](#r1-governance-compromised-the-changes-that-wait) Governance compromised: the changes that wait |   | x |   |   |   | x |
| [R2](#r2-governance-compromised-the-powers-that-act-at-once) Governance compromised: the powers that act at once |   | x |   |   | x | x |
| [R3](#r3-setup-left-open-or-wired-wrong) Setup left open, or wired wrong |   | x |   |   |   | x |
| [R4](#r4-an-authoritys-keys) An authority's keys | x |   |   |   |   | x |
| [R5](#r5-one-account-in-several-seats) One account in several seats |   |   |   |   |   | x |
| [R6](#r6-guardian-compromised) Guardian compromised |   |   |   |   | x | x |
| [R7](#r7-treasury-compromised) Treasury compromised |   |   |   |   | x | x |
| [R8](#r8-the-manager-stops-sealing-or-picks-the-moment) The manager stops sealing, or picks the moment |   | x |   |   | x |   |
| [R9](#r9-compliance-compromised) Compliance compromised | x |   |   |   | x | x |
| [R10](#r10-compliance-and-governance-move-a-holders-shares-together) Compliance and governance move a holder's shares together |   | x |   |   |   | x |
| [R11](#r11-swapping-the-tokens-compliance-contract-or-verifier) Swapping the token's compliance contract or verifier | x | x |   |   | x |   |
| [R12](#r12-a-crafted-transaction-on-the-consoles-signing-page) A crafted transaction on the console's signing page | x | x |   |   |   |   |
| [R13](#r13-a-signing-link-read-before-the-call-lands) A signing link read before the call lands |   |   |   | x |   |   |
| [R14](#r14-a-listing-change-nobody-sees) A listing change nobody sees |   |   | x |   |   |   |
| [R15](#r15-a-claim-issuer-signs-wrongly-fails-or-runs-other-code) A claim issuer signs wrongly, fails, or runs other code | x |   |   |   | x |   |
| [R16](#r16-self-service-undoes-a-platform-decision) Self-service undoes a platform decision | x |   |   |   | x | x |
| [X1](#x1-the-reserve-cannot-pay-a-priced-exit) The reserve cannot pay a priced exit |   |   |   |   | x |   |
| [X2](#x2-a-pause-a-stale-feed-or-a-delisting-blocks-a-covered-claim) A pause, a stale feed or a delisting blocks a covered claim |   |   |   |   | x |   |
| [X3](#x3-a-frozen-holder) A frozen holder |   | x |   |   | x |   |
| [X4](#x4-a-delisted-holder) A delisted holder | x |   |   |   | x |   |
| [X5](#x5-escrowed-shares-that-should-come-back) Escrowed shares that should come back |   |   |   |   | x |   |
| [X6](#x6-a-compliance-module-blocks-exits) A compliance module blocks exits |   |   |   |   | x |   |
| [X7](#x7-escrow-behind-stalled-pricing) Escrow behind stalled pricing |   |   |   |   | x |   |
| [X8](#x8-wind-down) Wind-down |   | x |   |   | x |   |
| [X9](#x9-rounding-and-amounts-below-one-share) Rounding and amounts below one share |   | x |   |   |   |   |
| [X10](#x10-the-deposit-assets-issuer-freezes-or-claws-back-the-vaults-cash) The deposit asset's issuer freezes or claws back the vault's cash |   | x |   |   | x |   |
| [X11](#x11-storage-that-expires) Storage that expires |   |   |   |   | x |   |
| [X12](#x12-resource-limits-contention-and-griefing) Resource limits, contention and griefing |   |   |   |   | x |   |
| [X13](#x13-an-upgrade-cannot-read-what-the-vault-stored) An upgrade cannot read what the vault stored |   |   |   |   | x |   |
| [X14](#x14-a-call-made-in-a-holders-name) A call made in a holder's name | x |   |   |   |   |   |

### Spoofing

Acting as another account, contract or person. What proves who is calling:

- **Holders.** Each request, cancellation and claim names a holder, and the
  vault asks that holder to sign (`holder.require_auth()`). The vault has no
  operators, so no one else can act for a holder (X14). The calls anyone may
  make check no role: pricing a sealed epoch, funding the vault, activating a
  wind-down that is due, finalizing a round, and sealing an epoch that has run
  the minimum epoch duration. They act on ledger time and stored state, and
  `fund` asks only the payer to sign.
- **Authorities.** Each privileged call checks that the account holds the role,
  or is the admin, and asks that account for one signature
  ([authorization matrix](./AUTHORIZATION_MATRIX.md)). The Soroban host checks
  the signature against the account's signers and thresholds; the kit takes
  that check on trust ([Assumptions](#assumptions)). No contract can check that
  an authority is a multisig, or how many keys it needs (R4).
- **Contracts.** The share token accepts a mint, a burn or a forced transfer
  only from its `manager`, the vault. The host accepts a contract's
  authorization only when that contract makes the call, so no account can pose
  as the vault. The other way round, the vault and the token believe whatever
  answers at the oracle, compliance and verifier addresses governance set, and
  the verifier believes the registry, the topics contract and the issuers it
  reads; only issuers running the kit's code can be trusted (R15). After setup,
  changing those waits for the timelock (O9, R11), and `finish_setup` checks
  that each one answers what it should (R3). An
  integrator who picks the SEP-40 feed by what it answers can be handed a copy
  bound to another vault; pinning the feed's contract ID, or checking its
  `vault()`, tells the two apart (O14).
- **Investors.** The identity verifier says who may hold shares: a wallet the
  registry links to an identity with a valid claim from a trusted issuer for
  every required topic, or a protocol address. A provider that signs for the
  wrong person (R15), a compliance key that lifts a veto it should not (R9), a
  protocol address governance names (R1), a verifier that lets anyone in
  (R11), or an unlisted address that gets in (X4) lets someone pose as a
  verified investor. Self-service cannot list a wallet without valid claims
  (R16).
- **The console.** The `/sign` page decodes a transaction and shows it in the
  console's terms before anyone signs, and refuses one it cannot show (R12). A
  copy of the console hosted by someone else can show anything; each operator
  hosts its own.

R4, R12 and X14 hold the tests: one signature per account for each privileged
call, the signing page's refusals, and the holder's signature on each of their
calls.

### Tampering

Changing the price, the books, the code, or a transaction before it is signed:

- the price: O1, O2, O3, O5, O8, O9, O10, O12, O13, O14;
- code, roles and wiring: R1, R2, R3, R11;
- what a holder is owed or paid: R10, X3, X8, X9, X10;
- when an epoch is sealed: R8;
- the transaction a signer approves: R12.

### Repudiation

Denying an act, or an act no one can trace. What the chain records:

- **Events.** Every privileged call that changes state publishes an event.
  That covers the setup setters and
  `finish_setup`; the change queue (`ChangeProposed`, `ChangeApplied`,
  `ChangeCancelled`; an upgrade's `ChangeApplied` carries the new code's hash);
  role grants, revocations and admin hand-overs; the vault's, the token's and
  the NAV's pauses; reports, `clear_latest` and `set_config`; sealing an epoch
  and deploying to the custodian; the wind-down; freezes, legal transfers and
  recoveries; the compliance contract's modules and bindings; and the
  registry's listings and vetoes and the verifier's protocol addresses (R14).
  Holders' requests, cancellations and claims publish events too, and so do
  onboarding and the calls anyone may make. Some calls succeed without an
  event because they change nothing: granting a role already held, a recovery
  from an empty balance, lifting a veto that is not set, and adding a protocol
  address that is one already or removing one that is not. A refused call
  publishes nothing, because its transaction rolls back.
- **Who signed.** An event says what happened, not whose keys approved it. The
  transaction does: it carries a signature from each account the call needs
  (R4) and, for a multisig, shows which of its keys signed. A legal transfer
  or a recovery carries both compliance's and governance's signatures (R10).
  A report carries a proof hash that ties the attester to its evidence (O10).
- **After the RPC drops them.** An RPC serves events and transactions for about
  seven days by default
  ([monitoring plan](./MONITORING_PLAN.md#how-events-are-read-and-kept)). After
  that, three things still prove an act:
  - the network's history archives, which keep every transaction with its
    signatures and its result. Reading one back takes the archive files or an
    indexer that keeps full history, not an RPC;
  - the state the act left, which the getters show: role holders, freezes,
    queued changes, the stored report. It shows the outcome, not who caused it
    or when;
  - the records a watcher keeps as it reads each event. The monitoring plan
    lists the [events it reads](./MONITORING_PLAN.md#events-the-plan-reads).
- **Residual:** The kit runs no watcher, so history past the RPC's window
  depends on one the operator runs, or on the archives. A change to an
  authority's signers or thresholds is a Stellar account operation, not a
  contract event; the monitoring plan leaves it to an account-history service
  (R4).
- **Tests:** `a_refused_call_publishes_nothing` in
  [`events.rs`](../contracts/async-vault/src/test/events.rs);
  `finishing_setup_publishes_it` in
  [`setup.rs`](../contracts/async-vault/src/test/setup.rs);
  `applying_a_custodian_change_publishes_both_events` in
  [`governance.rs`](../contracts/async-vault/src/test/governance.rs);
  `proposing_and_applying_publish_the_change` and
  `cancelling_publishes_the_change_id` in
  [`upgrade.rs`](../contracts/async-vault/src/test/upgrade.rs), and
  `proposing_and_applying_publish_the_change` in
  [`share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs),
  [`nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs)
  and
  [`compliance/src/test/changes.rs`](../contracts/compliance/src/test/changes.rs);
  `attesting_publishes_the_stored_valuation` in
  [`nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs);
  `a_zero_share_legal_transfer_passes_and_is_published` in
  [`share-token/src/test.rs`](../contracts/share-token/src/test.rs). The
  pause, role, hand-over, freeze and recovery events come from OpenZeppelin's
  libraries ([Assumptions](#assumptions)). The kit's own `LatestCleared`,
  `NavPausedSet`, `Deployed`, `DepositCapUpdated`, `NoticeSet`,
  `WindDownDelaySet` and `VaultBound`, and the wind-down's events: none yet.

### Information disclosure

Revealing what should stay private, or revealing it too early. Everything a
contract stores or publishes can be read by anyone, now and later. That is the
design: anyone can check the books without trusting the operator. On chain:

- each holder's shares and frozen shares, requests per epoch, what is owed to
  them, and wind-down credits;
- each wallet's link to its identity contract, and each veto; the registry
  stores no country data;
- each identity's claims: the topic, the issuer, the signature, the creation
  and expiry times, and the provider's payload, which the kit never reads;
- each report: the price, its times, the proof hash and, when the attester
  gives one, the proof URI;
- the role holders, the queued changes, and every event with its addresses and
  amounts.

Off chain: the KYC data behind each claim, and the valuation's inputs behind
each report. A claim attests only that its topic holds, and the oracle keeps
only a hash and an optional URI per report. What a provider puts in a claim's
payload is its own choice; the kit asks for no personal data there. The quality of the KYC and
of the valuation is out of scope ([Out of scope](#out-of-scope)); this section
says only where the data stays.

- **Residual:** An address is not a name, but anyone who links one to a person
  sees that person's position and its history. A listed address shows that its
  owner passed a provider's KYC, and which topics and providers vouched for
  it; a fund-specific topic, such as an approved jurisdiction, says that much
  about the investor. A payload a provider fills with personal data is public
  too. A holder who needs more privacy than a
  public ledger gives cannot get it from the kit. What the proof URI points to
  is public as well; an attester that wants the evidence kept private publishes
  the hash alone and shows the evidence to whoever checks it.

Two threats are about learning something too early: O6, a sealed epoch's price
read while its holders can still cancel, and R13, a signing link read before
its call lands.

### Denial of service

Stopping pricing, exits or calls:

- pricing stops: O3, O4, O7, O11;
- an authority stalls the vault, holds back a holder or leaves the reserve
  short: R2, R6, R7, R8, R9, R11;
- a broken issuer holds deposits: R15;
- exits are held: X1 to X8, X10;
- calls fail: X12, X13, O14;
- a call must restore what it needs while that is archived, and fails for a
  client that leaves the restore out: X11.

### Elevation of privilege

Gaining a power one should not hold, or using one beyond its purpose:

- an authority's keys are taken: R1, R2, R6, R7, R9;
- an investor undoes a veto or lists itself without valid claims: R16;
- setup is left open: R3;
- one key acts alone, or a call takes more signatures than it shows: R4;
- one account holds several seats: R5;
- two authorities act together: R10.

No threat covers a holder gaining a role: every privileged call checks the role
and asks its holder to sign (R4). Onboarding gives an investor no role, only a
link the verifier checks on every move (R16).

## Threat-to-test matrix

One row per threat. A Rust test is named `path::test`, with its path from the
repository root; a harness or console test is named by its title, in quotes.
A row names the tests in its threat's **Tests** line, and those tests of the
[invariant table](./TESTING.md#kit-spec-invariants) that exercise the same
threat. A cell part that starts `none:` says what no test covers, and why. A
test marked (`upgrade_wasm`) runs only with `--features upgrade_wasm` and the
builds [TESTING.md](./TESTING.md#running-them) lists, and a harness test runs
against a local network ([How to read it](#how-to-read-it)).

| Threat | Tests |
| --- | --- |
| [O1](#o1-one-false-report-within-the-limits) One false report within the limits | `scripts/harness/guards.test.ts::"cannot attest a price"`<br>`contracts/nav-oracle/src/test/oracle.rs::attest_rejects_out_of_band`<br>`contracts/nav-oracle/src/test/oracle.rs::attest_enforces_cooldown_and_deviation`<br>`contracts/nav-oracle/src/test/oracle.rs::a_configured_downside_still_bounds_a_fall`<br>`contracts/nav-oracle/src/test/guards.rs::nav_in_band_refuses_a_value_outside_the_band`<br>`contracts/async-vault/src/test/oracle_pricing.rs::an_epoch_is_not_priced_against_a_valuation_older_than_its_close`<br>`contracts/async-vault/src/test/notice.rs::an_epoch_cannot_be_priced_inside_its_notice`<br>`contracts/nav-oracle/src/test/properties.rs::every_accepted_report_meets_the_rules` |
| [O2](#o2-a-walk-of-reports) A walk of reports | `contracts/nav-oracle/src/test/oracle.rs::two_reports_in_one_ledger_are_refused_at_the_shortest_cooldown`<br>`contracts/nav-oracle/src/test/oracle.rs::attest_enforces_cooldown_and_deviation`<br>`contracts/nav-oracle/src/test/properties.rs::every_accepted_report_meets_the_rules`<br>none: alerts on a run of reports belong to the monitoring plan, not the contracts. |
| [O3](#o3-a-real-move-larger-than-a-cap) A real move larger than a cap | `contracts/nav-oracle/src/test/oracle.rs::a_full_downside_cap_lets_a_large_loss_land_at_once`<br>`contracts/nav-oracle/src/test/oracle.rs::a_full_downside_cap_leaves_min_answer_as_the_only_floor`<br>`contracts/nav-oracle/src/test/oracle.rs::a_configured_downside_still_bounds_a_fall`<br>`contracts/nav-oracle/src/test/governance.rs::a_tighter_cap_or_band_waits_after_setup` |
| [O4](#o4-the-feed-goes-stale) The feed goes stale | `contracts/nav-oracle/src/test/oracle.rs::heartbeat_expiry_makes_it_stale`<br>`contracts/nav-oracle/src/test/oracle.rs::an_expiry_inside_its_own_cooldown_is_refused`<br>`contracts/nav-oracle/src/test/oracle.rs::a_lapsed_report_is_refreshed_at_once_with_no_cooldown_wait`<br>`contracts/async-vault/src/test/oracle_pricing.rs::fulfill_is_rejected_once_the_feed_goes_stale`<br>`contracts/async-vault/src/test/cancel.rs::a_sealed_epoch_cancels_once_the_feed_goes_stale`<br>`contracts/async-vault/src/test/deposit.rs::a_deposit_is_refused_while_the_feed_is_stale`<br>`contracts/async-vault/src/test/deposit.rs::a_deposit_is_refused_before_the_first_report`<br>`contracts/async-vault/src/test/health.rs::a_notice_longer_than_a_report_lives_is_reported` |
| [O5](#o5-time-games) Time games | `contracts/nav-oracle/src/test/oracle.rs::a_reporter_expiry_past_the_window_is_cut_to_the_window`<br>`contracts/nav-oracle/src/test/oracle.rs::attested_at_is_when_the_contract_took_the_report`<br>`contracts/nav-oracle/src/test/guards.rs::expires_in_future_refuses_a_report_born_stale`<br>`contracts/async-vault/src/test/timing.rs::an_attestation_before_the_close_does_not`<br>`contracts/async-vault/src/test/oracle_pricing.rs::a_valuation_taken_in_the_closing_ledger_prices_the_epoch`<br>`contracts/async-vault/src/test/oracle_pricing.rs::a_valuation_that_lands_after_the_close_prices_the_epoch`<br>`contracts/async-vault/src/test/oracle_pricing.rs::an_epoch_is_not_priced_against_a_valuation_older_than_its_close`<br>`contracts/nav-oracle/src/test/oracle.rs::attest_stamps_its_own_timestamp`<br>`contracts/nav-oracle/src/test/properties.rs::every_accepted_report_meets_the_rules` |
| [O6](#o6-declining-a-price-after-seeing-it) Declining a price after seeing it | `contracts/async-vault/src/test/cancel.rs::a_sealed_epoch_cannot_be_cancelled_while_it_can_be_priced`<br>`contracts/async-vault/src/test/cancel.rs::cancellation_reopens_when_the_price_that_closed_it_expires`<br>`contracts/async-vault/src/test/cancel.rs::a_paused_vault_reopens_cancellation_of_an_epoch_it_could_price`<br>`contracts/async-vault/src/test/notice.rs::the_notice_does_not_reopen_the_cancellation_window`<br>`contracts/async-vault/src/test/epochs.rs::anyone_may_fulfill_a_closed_epoch`<br>`contracts/async-vault/src/test/cancel.rs::a_priced_epoch_is_not_cancellable`<br>`contracts/async-vault/src/test/cancel.rs::a_sealed_epoch_cancels_while_the_nav_is_paused`<br>`contracts/async-vault/src/test/cancel.rs::a_sealed_epoch_cancels_once_the_feed_goes_stale` |
| [O7](#o7-the-nav-pause-used-to-stall-pricing) The NAV pause used to stall pricing | `contracts/nav-oracle/src/test/oracle.rs::pausing_the_nav_is_limited_to_the_guardian`<br>`contracts/nav-oracle/src/test/oracle.rs::the_guardian_pauses_the_nav_but_unpausing_needs_governance`<br>`contracts/nav-oracle/src/test/governance.rs::revoking_an_attester_or_a_guardian_stays_instant_after_setup`<br>`contracts/async-vault/src/test/oracle_pricing.rs::fulfill_is_rejected_while_the_nav_is_paused`<br>`contracts/async-vault/src/test/cancel.rs::a_sealed_epoch_cancels_while_the_nav_is_paused`<br>`contracts/async-vault/src/test/deposit.rs::a_deposit_is_refused_while_the_nav_is_paused` |
| [O8](#o8-clearing-the-stored-report) Clearing the stored report | `contracts/nav-oracle/src/test/oracle.rs::the_record_clears_only_while_the_nav_is_paused`<br>`contracts/nav-oracle/src/test/oracle.rs::only_admin_can_clear_latest`<br>`contracts/nav-oracle/src/test/governance.rs::the_nav_pause_and_clearing_stay_instant_after_setup`<br>`contracts/nav-oracle/src/test/governance.rs::a_jump_after_a_clear_waits_one_delay`<br>`contracts/nav-oracle/src/test/governance.rs::a_price_within_the_caps_waits_the_cooldown_after_a_clear`<br>`contracts/nav-oracle/src/test/governance.rs::repeated_clears_cannot_walk_the_price_faster_than_the_cooldown`<br>`contracts/nav-oracle/src/test/governance.rs::a_report_after_a_clear_ends_the_wait`<br>`contracts/nav-oracle/src/test/governance.rs::a_clear_during_setup_does_not_make_the_first_report_wait`<br>`contracts/nav-oracle/src/test/governance.rs::a_second_clear_does_not_move_the_wait`<br>`contracts/nav-oracle/src/test/governance.rs::a_vault_pause_does_not_stretch_the_wait_after_a_clear`<br>`contracts/nav-oracle/src/test/governance.rs::a_report_that_cannot_be_read_is_cleared_and_the_next_one_waits`<br>`contracts/nav-oracle/src/test/governance.rs::a_stored_entry_that_is_not_a_map_is_cleared_with_no_price`<br>`contracts/nav-oracle/src/test/governance.rs::a_price_field_that_is_not_an_i128_is_cleared_with_no_price`<br>none: alerts on `LatestCleared` and on the report after it belong to the monitoring plan, not the contracts. |
| [O9](#o9-governance-changes-the-limits-or-the-feed) Governance changes the limits or the feed | `contracts/nav-oracle/src/test/governance.rs::a_tighter_cap_or_band_waits_after_setup`<br>`contracts/nav-oracle/src/test/governance.rs::a_shorter_freshness_window_stays_instant_after_setup`<br>`contracts/nav-oracle/src/test/governance.rs::a_config_outside_the_bounds_is_refused_when_it_applies`<br>`contracts/nav-oracle/src/test/oracle.rs::a_floor_below_a_millionth_of_an_asset_unit_per_share_is_refused`<br>`contracts/nav-oracle/src/test/oracle.rs::a_stored_floor_below_the_minimum_stays_until_a_config_change_raises_it`<br>`contracts/async-vault/src/test/oracle_swap.rs::the_oracle_changes_only_through_the_timelock`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_feed_outside_this_vault_is_never_proposed`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_feed_that_stops_naming_this_vault_is_never_installed`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_contract_that_is_not_a_feed_is_refused_when_proposed_and_when_applied`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_sealed_epoch_is_priced_by_the_feed_standing_at_fulfilment`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_sealed_deposit_cancels_when_the_feed_traps`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_sealed_redemption_cancels_when_the_feed_traps`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_feed_that_traps_on_its_attestation_refuses_fulfilment`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_feed_that_traps_on_its_price_refuses_fulfilment`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_feed_that_traps_on_its_state_neither_prices_nor_blocks_a_cancel`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_deposit_still_lands_and_can_leave_when_the_feed_traps`<br>`contracts/async-vault/src/test/oracle_swap.rs::both_sides_of_a_sealed_epoch_cancel_when_the_feed_traps_on_its_price`<br>`contracts/async-vault/src/test/oracle_swap.rs::both_sides_of_a_sealed_epoch_cancel_when_the_feed_prices_at_zero_or_less`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_feed_that_prices_at_zero_or_less_refuses_fulfilment`<br>`scripts/harness/guards.test.ts::"governance cannot loosen the feed config at once"`<br>`contracts/nav-oracle/src/test/governance.rs::only_a_shorter_freshness_window_is_instant`<br>`contracts/nav-oracle/src/test/governance.rs::a_loosened_config_lands_through_the_timelock`<br>`contracts/nav-oracle/src/test/governance.rs::a_vault_pause_moves_the_eta_and_holds_the_change` |
| [O10](#o10-the-proof-proves-nothing-on-chain) The proof proves nothing on chain | `contracts/nav-oracle/src/test/oracle.rs::a_report_without_a_proof_hash_is_refused`<br>`contracts/nav-oracle/src/test/oracle.rs::a_proof_uri_past_the_limit_is_refused`<br>`contracts/nav-oracle/src/test/oracle.rs::the_latest_report_carries_its_proof`<br>`contracts/nav-oracle/src/test/oracle.rs::attesting_publishes_the_stored_valuation`<br>`contracts/nav-oracle/src/test/oracle.rs::a_proof_uri_at_the_limit_is_stored_and_published` |
| [O11](#o11-an-oracle-upgraded-in-place-cannot-read-its-old-report) An oracle upgraded in place cannot read its old report | `contracts/nav-oracle/src/test/oracle.rs::a_report_of_the_earlier_shape_is_cleared_and_replaced`<br>`contracts/nav-oracle/src/test/governance.rs::an_earlier_shape_price_caps_the_next_report_after_setup`<br>`contracts/nav-oracle/src/test/governance.rs::a_report_that_cannot_be_read_is_cleared_and_the_next_one_waits` |
| [O12](#o12-an-integrator-reads-a-price-the-vault-would-refuse) An integrator reads a price the vault would refuse | `contracts/nav-oracle/src/test/oracle.rs::the_nav_pause_holds_regardless_of_freshness`<br>`contracts/nav-oracle/src/test/oracle.rs::heartbeat_expiry_makes_it_stale`<br>`contracts/nav-oracle/src/test/oracle.rs::the_value_views_still_answer_while_paused_stale_or_out_of_band`<br>`contracts/async-vault/src/test/oracle_pricing.rs::fulfill_is_rejected_while_the_nav_is_paused` |
| [O13](#o13-choosing-which-report-prices-an-epoch) Choosing which report prices an epoch | `contracts/async-vault/src/test/notice.rs::an_epoch_cannot_be_priced_inside_its_notice`<br>`contracts/async-vault/src/test/epochs.rs::anyone_may_fulfill_a_closed_epoch`<br>`contracts/nav-oracle/src/test/oracle.rs::attest_enforces_cooldown_and_deviation`<br>`contracts/async-vault/src/test/notice.rs::it_is_priced_once_the_notice_elapses`<br>`contracts/async-vault/src/test/timing.rs::standard_priceable_at_never_precedes_the_close`<br>`contracts/async-vault/src/test/timing.rs::standard_check_accepts_exactly_when_both_rules_hold`<br>none: no keeper is tested, because the kit runs none. |
| [O14](#o14-an-integrator-relies-on-the-sep-40-feed) An integrator relies on the SEP-40 feed | `contracts/sep40-feed/src/test/quotes.rs::a_stale_or_paused_oracle_gives_no_price`<br>`contracts/sep40-feed/src/test/quotes.rs::an_active_wind_down_gives_no_price`<br>`contracts/sep40-feed/src/test/quotes.rs::a_proposed_wind_down_or_a_vault_pause_keeps_the_price`<br>`contracts/sep40-feed/src/test/quotes.rs::a_failing_read_gives_no_price`<br>`contracts/sep40-feed/src/test/quotes.rs::a_time_after_the_ledger_gives_no_price`<br>`contracts/sep40-feed/src/test/quotes.rs::price_answers_from_the_reports_time_onward`<br>`contracts/sep40-feed/src/test/quotes.rs::a_shorter_freshness_window_keeps_the_price_of_a_valid_report`<br>`contracts/sep40-feed/src/test/quotes.rs::a_report_is_quoted_for_as_long_as_the_oracle_is_valid`<br>`contracts/sep40-feed/src/test/quotes.rs::the_feed_follows_an_oracle_swap`<br>`contracts/sep40-feed/src/test/kit.rs::a_shorter_freshness_window_keeps_the_standing_reports_price`<br>`contracts/sep40-feed/src/test/kit.rs::the_quote_ends_when_the_report_expires`<br>`contracts/sep40-feed/src/test/timelock.rs::only_the_vaults_governance_proposes_cancels_and_applies`<br>`contracts/sep40-feed/src/test/timelock.rs::the_feed_follows_a_governance_hand_over_on_the_vault` |
| [R1](#r1-governance-compromised-the-changes-that-wait) Governance compromised: the changes that wait | `contracts/async-vault/src/test/governance.rs::grants_and_manager_revokes_wait_for_the_timelock`<br>`contracts/async-vault/src/test/governance.rs::a_change_shorter_than_a_raised_notice_never_lands`<br>`contracts/async-vault/src/test/governance.rs::nothing_timelocked_moves_during_a_wind_down_a_manager_revoke_included`<br>`contracts/async-vault/src/test/governance.rs::an_admin_hand_over_cannot_be_accepted_during_a_wind_down`<br>`contracts/async-vault/src/test/upgrade.rs::applying_before_the_eta_is_refused`<br>`contracts/async-vault/src/test/upgrade.rs::applying_while_paused_is_refused`<br>`contracts/async-vault/src/test/upgrade.rs::a_pause_freezes_the_upgrade_timelock_clock`<br>`contracts/async-vault/src/test/upgrade.rs::a_second_code_change_while_one_stands_is_refused`<br>`contracts/async-vault/src/test/upgrade.rs::the_vault_exposes_no_immediate_upgrade`<br>`contracts/async-vault/src/test/upgrade.rs::the_vault_reports_its_clock_to_the_token_and_the_oracle`<br>`contracts/async-vault/src/test/upgrade.rs::the_token_exposes_no_immediate_upgrade` (`upgrade_wasm`)<br>`contracts/async-vault/src/test/controls.rs::governance_cannot_renounce_itself_out_of_the_vault`<br>`contracts/share-token/src/test_governance.rs::grants_and_manager_revokes_wait_after_setup`<br>`contracts/share-token/src/test_governance.rs::rule_and_verifier_swaps_wait_after_setup`<br>`contracts/share-token/src/test_governance.rs::a_second_manager_that_renounces_leaves_the_vault_its_role`<br>`contracts/share-token/src/test_governance.rs::an_admin_hand_over_cannot_be_accepted_while_the_vault_winds_down`<br>`contracts/nav-oracle/src/test/governance.rs::grants_wait_after_setup_and_land_through_the_timelock`<br>`contracts/nav-oracle/src/test/governance.rs::an_admin_hand_over_cannot_be_accepted_while_the_vault_winds_down`<br>`contracts/nav-oracle/src/test/governance.rs::the_oracle_exposes_no_immediate_upgrade` (`upgrade_wasm`)<br>`contracts/compliance/src/test/changes.rs::after_setup_rule_changes_wait_for_the_timelock`<br>`contracts/compliance/src/test/changes.rs::an_admin_hand_over_cannot_be_accepted_while_the_vault_winds_down`<br>`contracts/identity-verifier/src/test/changes.rs::every_change_lands_through_the_timelock`<br>`contracts/identity-verifier/src/test/changes.rs::a_wind_down_refuses_all_but_removals`<br>`contracts/claim-topics/src/test/changes.rs::every_change_lands_through_the_timelock`<br>`contracts/claim-topics/src/test/changes.rs::a_wind_down_refuses_all_but_removals`<br>`contracts/identity-registry/src/test/changes.rs::a_wind_down_refuses_every_change`<br>`crates/strata-timelock/src/test/schedule.rs::time_spent_paused_does_not_count_toward_the_delay`<br>`crates/strata-timelock/src/test/delay.rs::a_delay_from_seven_to_ninety_days_is_in_bounds`<br>`contracts/async-vault/src/test/upgrade.rs::a_delay_below_the_minimum_is_refused`<br>`contracts/async-vault/src/test/upgrade.rs::a_delay_above_the_maximum_is_refused`<br>`contracts/async-vault/src/test/upgrade.rs::a_delay_below_the_standing_notice_is_refused`<br>`contracts/async-vault/src/test/upgrade.rs::applying_a_delay_change_checks_the_notice_again`<br>`contracts/async-vault/src/test/governance.rs::a_wind_down_delay_below_the_minimum_cannot_be_proposed`<br>`contracts/async-vault/src/test/sealing.rs::after_setup_the_minimum_changes_only_through_the_timelock`<br>`crates/strata-timelock/src/test/schedule.rs::the_eta_never_comes_before_proposal_plus_delay`<br>`contracts/share-token/src/test_governance.rs::a_grant_lands_one_vault_delay_after_it_was_proposed`<br>`contracts/share-token/src/test_governance.rs::a_vault_pause_moves_the_eta_and_holds_the_change`<br>`contracts/share-token/src/test_governance.rs::nothing_is_proposed_or_applied_while_the_vault_winds_down`<br>`contracts/share-token/src/test.rs::the_admin_cannot_renounce_itself_out_of_the_token`<br>`contracts/nav-oracle/src/test/governance.rs::a_loosened_config_lands_through_the_timelock`<br>`contracts/nav-oracle/src/test/governance.rs::a_vault_pause_moves_the_eta_and_holds_the_change`<br>`contracts/nav-oracle/src/test/oracle.rs::the_oracle_admin_cannot_renounce_itself_away`<br>`contracts/compliance/src/test/changes.rs::nothing_lands_while_the_vault_is_paused_or_winding_down`<br>`contracts/compliance/src/test/changes.rs::a_vault_pause_pushes_the_change_back`<br>`contracts/claim-topics/src/test/changes.rs::setup_calls_act_at_once_then_need_the_timelock`<br>`contracts/claim-topics/src/test/changes.rs::a_vault_pause_pushes_the_change_back`<br>`contracts/identity-verifier/src/test/changes.rs::a_removal_in_a_wind_down_waits_while_the_vault_is_paused`<br>`contracts/claim-topics/src/test/changes.rs::a_removal_in_a_wind_down_waits_while_the_vault_is_paused`<br>`contracts/compliance/src/test/changes.rs::removing_a_module_in_a_wind_down_waits_while_the_vault_is_paused` |
| [R2](#r2-governance-compromised-the-powers-that-act-at-once) Governance compromised: the powers that act at once | `contracts/async-vault/src/test/governance.rs::the_deposit_cap_stays_instant_both_ways`<br>`contracts/async-vault/src/test/governance.rs::raising_the_notice_is_instant_and_lowering_waits`<br>`contracts/async-vault/src/test/governance.rs::revoking_treasury_or_guardian_stays_instant`<br>`contracts/nav-oracle/src/test/governance.rs::the_nav_pause_and_clearing_stay_instant_after_setup`<br>`contracts/nav-oracle/src/test/governance.rs::a_jump_after_a_clear_waits_one_delay`<br>`contracts/nav-oracle/src/test/governance.rs::revoking_an_attester_or_a_guardian_stays_instant_after_setup`<br>`contracts/share-token/src/test_governance.rs::revoking_compliance_stays_instant_after_setup`<br>`contracts/async-vault/src/test/wind_down.rs::governance_cancels_a_proposal_before_activation` |
| [R3](#r3-setup-left-open-or-wired-wrong) Setup left open, or wired wrong | `contracts/async-vault/src/test/setup.rs::a_deposit_before_setup_finishes_is_refused`<br>`contracts/async-vault/src/test/setup.rs::a_redemption_before_setup_finishes_is_refused`<br>`contracts/async-vault/src/test/setup.rs::no_epoch_is_sealed_or_priced_before_setup_finishes`<br>`contracts/async-vault/src/test/setup.rs::a_redemption_planted_during_setup_never_reaches_a_depositor`<br>`contracts/async-vault/src/test/setup.rs::setup_finishes_after_cash_is_funded_during_it`<br>`contracts/async-vault/src/test/setup.rs::every_wiring_step_is_checked_before_setup_finishes`<br>`contracts/async-vault/src/test/setup.rs::a_compliance_contract_from_outside_the_kit_is_accepted`<br>`contracts/async-vault/src/test/setup.rs::a_compliance_contract_from_outside_the_kit_needs_governance_as_its_admin`<br>`contracts/async-vault/src/test/setup.rs::setup_cannot_finish_while_a_hand_over_is_pending`<br>`contracts/async-vault/src/test/setup.rs::setup_never_finishes_twice`<br>`contracts/async-vault/src/test/identity_stack.rs::finish_setup_needs_the_identity_stack_ready`<br>`contracts/async-vault/src/test/identity_stack.rs::finish_setup_needs_compliance_governed_by_governance`<br>`contracts/async-vault/src/test/identity_stack.rs::the_identity_stack_must_answer_to_the_vaults_governance`<br>`contracts/identity-verifier/src/test/readiness.rs::ready_for_needs_governance_to_admin_the_verifier`<br>`contracts/identity-verifier/src/test/readiness.rs::ready_for_needs_governance_to_admin_the_registry`<br>`contracts/identity-verifier/src/test/readiness.rs::ready_for_needs_governance_to_admin_the_topics`<br>`contracts/identity-verifier/src/test/readiness.rs::ready_for_needs_an_issuer_for_every_topic`<br>`contracts/identity-verifier/src/test/readiness.rs::ready_for_needs_the_verifier_bound_with_setup_closed`<br>`contracts/identity-verifier/src/test/readiness.rs::ready_for_needs_the_verifier_bound_to_this_vault`<br>`contracts/identity-verifier/src/test/readiness.rs::ready_for_needs_the_registry_bound_with_setup_closed`<br>`contracts/identity-verifier/src/test/readiness.rs::ready_for_needs_the_registry_bound_to_this_vault`<br>`contracts/identity-verifier/src/test/readiness.rs::ready_for_needs_the_topics_bound_with_setup_closed`<br>`contracts/identity-verifier/src/test/readiness.rs::ready_for_needs_the_topics_bound_to_this_vault`<br>`contracts/identity-verifier/src/test/readiness.rs::ready_for_needs_the_registry_to_ask_this_verifier`<br>`contracts/async-vault/src/test/health.rs::each_missing_wiring_step_shows_in_its_own_flag`<br>`crates/strata-timelock/src/test/setup.rs::the_setup_window_closes_once` |
| [R4](#r4-an-authoritys-keys) An authority's keys | `contracts/async-vault/src/test/signatures.rs::each_setup_call_asks_the_admin_for_one_signature`<br>`contracts/async-vault/src/test/signatures.rs::each_admin_call_after_setup_asks_the_admin_for_one_signature`<br>`contracts/async-vault/src/test/signatures.rs::each_role_call_asks_its_holder_for_one_signature`<br>`contracts/share-token/src/test.rs::each_role_call_asks_its_holder_for_one_signature`<br>`contracts/share-token/src/test.rs::a_legal_transfer_or_a_recovery_asks_each_signer_once`<br>`contracts/share-token/src/test_governance.rs::each_admin_call_asks_the_admin_for_one_signature`<br>`contracts/nav-oracle/src/test/governance.rs::each_admin_call_asks_the_admin_for_one_signature`<br>`contracts/nav-oracle/src/test/governance.rs::each_role_call_asks_its_holder_for_one_signature`<br>`contracts/compliance/src/test/changes.rs::each_admin_call_asks_the_admin_for_one_signature`<br>`contracts/identity-verifier/src/test/changes.rs::each_admin_call_asks_the_admin_for_one_signature`<br>`contracts/claim-topics/src/test/changes.rs::each_admin_call_asks_the_admin_for_one_signature`<br>`contracts/identity-registry/src/test/changes.rs::each_admin_call_asks_the_admin_for_one_signature`<br>`contracts/identity-registry/src/test/changes.rs::each_compliance_call_asks_the_authority_for_one_signature`<br>`contracts/identity-registry/src/test/onboarding.rs::onboarding_asks_the_investor_for_one_signature`<br>`contracts/identity-registry/src/test/onboarding.rs::attaching_asks_the_investor_for_one_signature`<br>`scripts/harness/multisig-auth.test.ts` (a 2-of-3 account passes `require_auth` with two signatures and fails with one, on testnet); `npm run multisig -- verify` reads each authority's signers and thresholds, which the deploy does not create; no call goes through a relayer, because the kit runs none. |
| [R5](#r5-one-account-in-several-seats) One account in several seats | `contracts/async-vault/src/test/constructor.rs::the_treasury_may_not_also_be_the_guardian`<br>`contracts/async-vault/src/test/constructor.rs::the_treasury_may_not_also_be_governance`<br>`contracts/async-vault/src/test/constructor.rs::compliance_may_not_also_be_governance`<br>`contracts/async-vault/src/test/constructor.rs::compliance_may_not_also_be_the_treasury`<br>`contracts/async-vault/src/test/constructor.rs::the_guardian_may_be_governance`<br>`contracts/share-token/src/test.rs::one_account_cannot_co_sign_with_itself`<br>none: later grants and the other contracts' roles are not tested, because no contract checks them. |
| [R6](#r6-guardian-compromised) Guardian compromised | `contracts/async-vault/src/test/controls.rs::only_the_guardian_pauses`<br>`contracts/async-vault/src/test/controls.rs::the_guardian_pauses_but_only_governance_unpauses`<br>`contracts/async-vault/src/test/controls.rs::a_paused_vault_still_takes_redeem_requests`<br>`contracts/async-vault/src/test/controls.rs::a_paused_vault_still_pays_redemptions`<br>`contracts/async-vault/src/test/controls.rs::a_paused_vault_does_not_fulfill_epochs`<br>`contracts/async-vault/src/test/cancel.rs::the_pause_never_blocks_a_cancellation`<br>`contracts/async-vault/src/test/wind_down.rs::the_pause_does_not_block_a_wind_down_claim`<br>`contracts/async-vault/src/test/governance.rs::revoking_treasury_or_guardian_stays_instant`<br>`contracts/async-vault/src/test/upgrade.rs::a_pause_freezes_the_upgrade_timelock_clock`<br>`contracts/async-vault/src/test/controls.rs::a_paused_vault_takes_no_deposits`<br>`contracts/async-vault/src/test/controls.rs::a_paused_vault_still_lets_investors_claim`<br>`contracts/async-vault/src/test/cancel.rs::a_paused_vault_reopens_cancellation_of_an_epoch_it_could_price` |
| [R7](#r7-treasury-compromised) Treasury compromised | `contracts/async-vault/src/test/treasury.rs::assets_owed_to_a_priced_redemption_cannot_be_deployed`<br>`contracts/async-vault/src/test/treasury.rs::deploying_needs_the_treasury_role`<br>`contracts/async-vault/src/test/cancel.rs::refundable_escrow_is_not_free_reserve`<br>`contracts/async-vault/src/test/multi_epoch.rs::the_treasury_cannot_deploy_while_anything_is_uncovered`<br>`contracts/async-vault/src/test/governance.rs::the_custodian_changes_through_the_timelock`<br>`contracts/async-vault/src/test/governance.rs::a_custodian_change_to_the_vault_is_refused_when_proposed_and_when_applied`<br>`contracts/async-vault/src/test/wind_down.rs::an_active_wind_down_sends_nothing_to_the_custodian`<br>`contracts/async-vault/src/test/guards.rs::within_free_reserve_refuses_more_than_the_free_reserve` |
| [R8](#r8-the-manager-stops-sealing-or-picks-the-moment) The manager stops sealing, or picks the moment | `contracts/async-vault/src/test/epochs.rs::a_non_manager_cannot_close`<br>`contracts/async-vault/src/test/epochs.rs::anyone_may_fulfill_a_closed_epoch`<br>`contracts/async-vault/src/test/sealing.rs::a_raised_minimum_counts_from_the_epochs_start`<br>`contracts/async-vault/src/test/sealing.rs::an_outsider_seals_once_the_minimum_has_run`<br>`contracts/async-vault/src/test/sealing.rs::with_no_manager_anyone_still_seals_after_the_minimum`<br>`contracts/async-vault/src/test/cancel.rs::cancelling_a_deposit_returns_the_asset`<br>`contracts/async-vault/src/test/cancel.rs::cancelling_a_redemption_returns_the_shares`<br>`contracts/async-vault/src/test/governance.rs::grants_and_manager_revokes_wait_for_the_timelock`<br>`contracts/async-vault/src/test/health.rs::a_vault_with_no_minimum_set_is_reported`<br>`contracts/async-vault/src/test/health.rs::setting_the_minimum_during_setup_clears_the_flag` |
| [R9](#r9-compliance-compromised) Compliance compromised | `contracts/share-token/src/test.rs::the_vault_address_cannot_be_frozen`<br>`contracts/share-token/src/test.rs::compliance_alone_cannot_move_shares`<br>`contracts/share-token/src/test.rs::compliance_no_longer_forces_transfers`<br>`contracts/share-token/src/test.rs::the_compliance_authority_cannot_mint_burn_or_swap_the_rules`<br>`contracts/share-token/src/test.rs::the_last_compliance_holder_cannot_renounce`<br>`contracts/share-token/src/test_governance.rs::revoking_compliance_stays_instant_after_setup`<br>`contracts/share-token/src/test_governance.rs::governance_still_revokes_the_last_compliance_holder_at_once`<br>`contracts/share-token/src/test_governance.rs::a_compliance_grant_lands_through_the_timelock_during_a_wind_down`<br>`contracts/share-token/src/test_governance.rs::a_compliance_grant_proposed_before_the_wind_down_lands_during_it`<br>`contracts/share-token/src/test_governance.rs::a_paused_vault_still_holds_a_compliance_grant_in_a_wind_down`<br>`contracts/async-vault/src/test/wind_down.rs::a_frozen_holder_is_paid_once_a_compliance_holder_granted_in_the_wind_down_lifts_the_freeze`<br>`contracts/async-vault/src/test/identity_stack.rs::a_redemption_request_works_whatever_the_vault_listing`<br>`contracts/identity-registry/src/test/platform.rs::only_compliance_lists_and_delists`<br>`contracts/identity-registry/src/test/platform.rs::compliance_lists_a_wallet_whose_claims_pass`<br>`contracts/identity-registry/src/test/platform.rs::compliance_cannot_list_a_wallet_under_another_wallets_identity`<br>`contracts/identity-registry/src/test/platform.rs::a_batch_refuses_an_identity_owned_by_another_wallet`<br>`contracts/identity-registry/src/test/platform.rs::only_compliance_lifts_a_veto`<br>`contracts/identity-registry/src/test/platform.rs::delisting_and_lifting_act_at_once_during_a_wind_down`<br>`contracts/identity-registry/src/test/changes.rs::a_new_compliance_authority_takes_over`<br>`scripts/harness/guards.test.ts::"governance and the vault manager cannot freeze a holder"` |
| [R10](#r10-compliance-and-governance-move-a-holders-shares-together) Compliance and governance move a holder's shares together | `contracts/share-token/src/test.rs::compliance_and_the_admin_move_shares_together`<br>`contracts/share-token/src/test.rs::one_account_cannot_co_sign_with_itself`<br>`contracts/share-token/src/test.rs::nothing_leaves_the_vault_address`<br>`contracts/share-token/src/test.rs::nothing_lands_on_the_vault_address`<br>`contracts/share-token/src/test.rs::the_destination_must_pass_the_identity_check`<br>`contracts/share-token/src/test.rs::the_order_reference_is_required_and_bounded`<br>`contracts/share-token/src/test.rs::recovery_needs_the_admin_too` |
| [R11](#r11-swapping-the-tokens-compliance-contract-or-verifier) Swapping the token's compliance contract or verifier | `contracts/share-token/src/test_governance.rs::rules_off_this_vaults_clock_or_without_the_token_are_never_proposed`<br>`contracts/share-token/src/test_governance.rs::rules_that_stop_qualifying_are_never_installed`<br>`contracts/share-token/src/test_governance.rs::rules_from_outside_the_kit_are_installed_while_they_list_the_token`<br>`contracts/share-token/src/test_governance.rs::rules_that_stop_answering_a_binding_view_are_installed_as_external`<br>`contracts/share-token/src/test_governance.rs::a_verifier_that_refuses_the_vault_or_cannot_answer_is_never_proposed`<br>`contracts/share-token/src/test_governance.rs::a_verifier_that_stops_accepting_the_vault_is_never_installed`<br>`contracts/async-vault/src/test/compliance.rs::an_unbound_compliance_swap_is_refused_and_every_move_goes_on`<br>`contracts/async-vault/src/test/compliance.rs::a_verifier_that_stops_accepting_the_vault_takes_no_redemption_request`<br>`contracts/async-vault/src/test/compliance.rs::a_verifier_that_stops_accepting_the_vault_still_pays_claims_and_cancellations`<br>`contracts/async-vault/src/test/compliance.rs::a_verifier_that_stops_accepting_the_vault_still_pays_a_wind_down`<br>`contracts/async-vault/src/test/compliance.rs::a_verifier_that_stops_accepting_the_vault_holds_a_delisted_holders_conversion`<br>`contracts/async-vault/src/test/share_returns.rs::a_delisted_vault_still_returns_escrowed_shares`<br>`contracts/async-vault/src/test/identity_stack.rs::a_kit_verifier_bound_to_another_vault_can_drop_this_one`<br>`contracts/identity-verifier/src/test/protocol.rs::the_vault_is_verified_while_every_contract_it_could_read_fails`<br>`contracts/identity-verifier/src/test/protocol.rs::the_bound_vault_cannot_be_removed_as_protocol_address`<br>`scripts/harness/guards.test.ts::"refuses an instant verifier swap, even from governance"` |
| [R12](#r12-a-crafted-transaction-on-the-consoles-signing-page) A crafted transaction on the console's signing page | `app-lib/multisig.test.ts::"refuses a fee bump envelope"`<br>`app-lib/multisig.test.ts::"refuses a transaction with more than one operation"`<br>`app-lib/multisig.test.ts::"refuses a host function that is not a contract invocation"`<br>`app-lib/multisig.test.ts::"refuses an operation with a source other than the transaction's"`<br>`app-lib/multisig.test.ts::"refuses an auth entry with address credentials"`<br>`app-lib/multisig.test.ts::"refuses a transaction that is not valid yet"`<br>`app/src/pages/sign.test.ts::"refuses a contract that is not one of the configured four"`<br>`app/src/pages/sign.test.ts::"refuses an operation the console does not propose"`<br>`app/src/pages/sign.test.ts::"refuses arguments of the wrong shape"` |
| [R13](#r13-a-signing-link-read-before-the-call-lands) A signing link read before the call lands | `app/src/pages/SignPage.test.tsx::"shows the pending operation in the console's terms"`<br>`app/src/pages/SignPage.test.tsx::"signs, updates the link and submits at the threshold"`<br>`app/src/pages/SignPage.test.tsx::"sends an expired link back to the proposer without a share row"`<br>none: who reads a link is not tested, because nothing on chain can observe it. |
| [R14](#r14-a-listing-change-nobody-sees) A listing change nobody sees | `contracts/identity-registry/src/test/onboarding.rs::onboarding_deploys_the_identity_adds_claims_and_registers`<br>`contracts/identity-registry/src/test/platform.rs::removal_vetoes_and_a_vetoed_wallet_cannot_onboard_or_attach`<br>`contracts/identity-registry/src/test/platform.rs::only_compliance_lifts_a_veto`<br>`contracts/identity-registry/src/test/platform.rs::a_wallet_can_be_vetoed_before_it_onboards`<br>`contracts/identity-verifier/src/test/protocol.rs::binding_the_vault_publishes_it_as_a_protocol_address`<br>`contracts/identity-verifier/src/test/protocol.rs::only_a_real_change_is_published` |
| [R15](#r15-a-claim-issuer-signs-wrongly-fails-or-runs-other-code) A claim issuer signs wrongly, fails, or runs other code | `contracts/identity-verifier/src/test/faults.rs::a_trapping_issuer_is_unavailable_not_304`<br>`contracts/identity-verifier/src/test/faults.rs::a_missing_issuer_contract_is_unavailable`<br>`contracts/identity-verifier/src/test/faults.rs::a_signature_failing_at_check_time_is_unavailable`<br>`contracts/identity-verifier/src/test/faults.rs::every_kit_refusal_code_is_a_no`<br>`contracts/identity-verifier/src/test/faults.rs::any_other_issuer_error_is_unavailable`<br>`contracts/identity-verifier/src/test/faults.rs::one_failing_and_one_refusing_issuer_is_unavailable`<br>`contracts/identity-verifier/src/test/faults.rs::one_failing_and_one_valid_issuer_is_verified`<br>`contracts/identity-verifier/src/test/faults.rs::a_refusing_topic_wins_over_a_failing_one`<br>`contracts/identity-verifier/src/test/faults.rs::a_topic_with_no_trusted_issuer_is_unavailable`<br>`contracts/identity-verifier/src/test/faults.rs::no_required_topic_is_unavailable`<br>`contracts/identity-verifier/src/test/faults.rs::an_issuer_refusal_code_from_any_other_contract_is_unavailable`<br>`contracts/identity-verifier/src/test/verification.rs::an_invalidated_claim_is_refused_with_304`<br>`contracts/identity-verifier/src/test/verification.rs::a_topics_only_issuer_moved_to_other_topics_leaves_it_unavailable`<br>`contracts/claim-topics/src/test/changes.rs::moving_a_topics_only_issuer_to_other_topics_leaves_it_incomplete`<br>`contracts/claim-topics/src/test/changes.rs::a_removal_in_a_wind_down_waits_while_the_vault_is_paused`<br>`contracts/claim-issuer/src/test.rs::a_claim_dated_in_the_future_is_refused`<br>`contracts/claim-issuer/src/test.rs::a_bumped_nonce_invalidates_earlier_signatures`<br>`contracts/claim-issuer/src/test.rs::a_revoked_claim_stays_refused_after_its_marker_ttl_runs_out`<br>`contracts/claim-issuer/src/test.rs::an_invalidated_claim_stays_refused_after_the_cutoff_ttl_runs_out`<br>`contracts/claim-issuer/src/test.rs::a_key_allowed_under_two_registries_signs_until_removed_from_both`<br>`contracts/claim-issuer/src/test.rs::the_refusal_codes_match_the_error_enum`<br>`contracts/claim-topics/src/test/issuer_code.rs::a_trusted_issuer_must_run_the_kit_issuer_code`<br>`contracts/claim-topics/src/test/issuer_code.rs::new_issuer_code_lands_through_the_timelock`<br>`contracts/async-vault/src/test/identity_stack.rs::a_verifier_fault_holds_a_priced_deposit_claim_open`<br>`contracts/async-vault/src/test/identity_stack.rs::a_verifier_fault_lets_no_one_in`<br>`contracts/async-vault/src/test/identity_stack.rs::a_verifier_fault_in_a_wind_down_surrenders_the_deposit`<br>`contracts/identity-verifier/src/test/properties.rs::a_wallet_verifies_exactly_when_the_rule_says`<br>none: an issuer swapped through an executable reference after it is trusted is not tested, because no contract refuses one; governance checks the issuer's executable before it proposes the issuer. |
| [R16](#r16-self-service-undoes-a-platform-decision) Self-service undoes a platform decision | `contracts/identity-registry/src/test/platform.rs::removal_vetoes_and_a_vetoed_wallet_cannot_onboard_or_attach`<br>`contracts/identity-registry/src/test/platform.rs::onboarding_again_after_a_lifted_veto_keeps_the_identity`<br>`contracts/identity-registry/src/test/platform.rs::a_wallet_can_be_vetoed_before_it_onboards`<br>`contracts/identity-registry/src/test/platform.rs::compliance_cannot_list_a_wallet_under_another_wallets_identity`<br>`contracts/identity-registry/src/test/platform.rs::a_batch_refuses_an_identity_owned_by_another_wallet`<br>`contracts/identity-registry/src/test/onboarding.rs::onboarding_without_a_valid_claim_reverts_and_registers_nothing`<br>`contracts/identity-registry/src/test/onboarding.rs::attach_needs_the_identity_owner`<br>`contracts/identity-registry/src/test/onboarding.rs::attach_needs_the_kit_identity_code`<br>`contracts/identity-registry/src/test/onboarding.rs::attaching_an_identity_without_passing_claims_is_refused`<br>`contracts/identity-registry/src/test/onboarding.rs::an_identity_whose_code_changed_is_not_found`<br>`contracts/identity-verifier/src/test/verification.rs::check_claims_never_calls_the_registry`<br>`contracts/identity-verifier/src/test/faults.rs::a_claim_naming_another_topic_or_issuer_is_a_no`<br>`contracts/investor-identity/src/test.rs::a_uri_over_the_cap_is_refused`<br>`contracts/identity-registry/src/test/onboarding.rs::onboarding_reverts_when_the_verifier_refuses`<br>`contracts/identity-verifier/src/test/properties.rs::a_wallet_verifies_exactly_when_the_rule_says`<br>none: an identity stuffed with claims is not tested, because the verifier reads one claim per topic and issuer, never the list, so the number of claims cannot change its cost. |
| [X1](#x1-the-reserve-cannot-pay-a-priced-exit) The reserve cannot pay a priced exit | `contracts/async-vault/src/test/multi_epoch.rs::a_claim_waits_until_the_reserve_covers_it`<br>`contracts/async-vault/src/test/multi_epoch.rs::a_covered_claim_pays_while_a_larger_one_waits`<br>`contracts/async-vault/src/test/multi_epoch.rs::the_treasury_cannot_deploy_while_anything_is_uncovered`<br>`contracts/async-vault/src/test/redeem.rs::the_epoch_prices_but_the_claim_waits_for_the_cash`<br>`scripts/harness/guards.test.ts::"the large claim waits"`<br>`scripts/harness/guards.test.ts::"pays once the capital returns"` |
| [X2](#x2-a-pause-a-stale-feed-or-a-delisting-blocks-a-covered-claim) A pause, a stale feed or a delisting blocks a covered claim | `contracts/async-vault/src/test/controls.rs::a_paused_vault_still_pays_redemptions`<br>`contracts/async-vault/src/test/compliance.rs::a_delisted_holder_can_still_claim_their_exit`<br>`contracts/async-vault/src/test/compliance.rs::a_verifier_that_stops_accepting_the_vault_still_pays_claims_and_cancellations`<br>`contracts/async-vault/src/test/wind_down.rs::a_priced_claim_still_pays_during_a_wind_down`<br>`contracts/async-vault/src/test/oracle_pricing.rs::a_priced_redemption_still_pays_while_the_nav_is_paused`<br>`contracts/async-vault/src/test/oracle_pricing.rs::a_priced_redemption_still_pays_once_the_feed_goes_stale` |
| [X3](#x3-a-frozen-holder) A frozen holder | `contracts/async-vault/src/test/compliance.rs::a_frozen_holder_is_paid_only_after_the_freeze_lifts`<br>`contracts/async-vault/src/test/compliance.rs::a_frozen_investors_escrow_stays_until_the_freeze_lifts`<br>`contracts/async-vault/src/test/compliance.rs::a_frozen_investor_is_not_minted_until_unfrozen`<br>`contracts/async-vault/src/test/compliance.rs::a_frozen_holder_cannot_queue_an_exit`<br>`contracts/async-vault/src/test/compliance.rs::a_partial_freeze_limits_an_exit_to_the_free_shares`<br>`contracts/async-vault/src/test/compliance.rs::a_frozen_investors_zero_share_refund_is_held`<br>`contracts/async-vault/src/test/share_returns.rs::a_frozen_holder_cannot_take_shares_back`<br>`contracts/async-vault/src/test/wind_down.rs::a_frozen_holders_slice_stays_owed_until_the_freeze_lifts`<br>`contracts/async-vault/src/test/wind_down.rs::a_partial_freeze_keeps_frozen_shares_out_of_a_wind_down_claim`<br>`contracts/share-token/src/test.rs::a_frozen_spender_cannot_spend_an_allowance`<br>`contracts/share-token/src/test.rs::the_managers_forced_transfer_moves_a_frozen_holders_shares_both_ways`<br>`contracts/share-token/src/test_ttl.rs::a_freeze_still_holds_after_its_entry_expires`<br>`contracts/share-token/src/test_ttl.rs::a_partial_freeze_still_holds_after_its_entry_expires`<br>`contracts/async-vault/src/test/compliance.rs::a_frozen_or_delisted_holder_cannot_transfer_shares`<br>`contracts/async-vault/src/test/compliance.rs::rules_with_no_modules_accept_any_pair_yet_the_token_still_checks_both_sides`<br>`contracts/share-token/src/test_properties.rs::supply_and_freezes_hold_over_any_sequence` |
| [X4](#x4-a-delisted-holder) A delisted holder | `contracts/async-vault/src/test/compliance.rs::an_investor_who_was_never_allowlisted_is_refused_before_any_cash_moves`<br>`contracts/async-vault/src/test/compliance.rs::a_delisted_holder_can_still_queue_an_exit`<br>`contracts/async-vault/src/test/compliance.rs::a_delisted_holder_cannot_cancel_redemption_back_to_shares`<br>`contracts/async-vault/src/test/compliance.rs::a_verifier_that_cannot_answer_refuses_a_deposit_as_a_fault`<br>`contracts/async-vault/src/test/delisted.rs::a_delisted_holders_priced_deposit_joins_their_redemption_in_the_open_epoch`<br>`contracts/async-vault/src/test/delisted.rs::a_verifier_fault_for_one_holder_holds_the_priced_deposit_open`<br>`contracts/async-vault/src/test/delisted.rs::a_verifier_fault_for_every_address_fails_the_deposit_claim`<br>`contracts/async-vault/src/test/delisted.rs::in_a_wind_down_a_verifier_fault_surrenders_the_priced_deposit`<br>`contracts/async-vault/src/test/identity_stack.rs::a_kyc_refusal_still_converts_a_priced_deposit`<br>`contracts/async-vault/src/test/identity_stack.rs::a_redemption_request_works_whatever_the_vault_listing`<br>`contracts/async-vault/src/test/identity_stack.rs::a_verifier_fault_holds_a_priced_deposit_claim_open`<br>`contracts/async-vault/src/test/settlement.rs::a_zero_asset_redemption_the_holder_cannot_take_back_burns_and_settles`<br>`contracts/async-vault/src/test/share_returns.rs::a_delisted_holder_cannot_take_shares_back`<br>`contracts/async-vault/src/test/share_returns.rs::a_worthless_exit_burns_for_a_holder_with_no_identity`<br>`contracts/async-vault/src/test/share_returns.rs::a_worthless_exit_waits_while_the_verifier_cannot_answer`<br>`contracts/async-vault/src/test/share_returns.rs::a_worthless_exit_waits_while_the_verifier_fails_with_any_other_code`<br>`contracts/share-token/src/test.rs::the_manager_escrows_a_delisted_holders_shares_but_cannot_return_them`<br>`contracts/identity-verifier/src/test/protocol.rs::the_vault_is_verified_without_any_claim`<br>`contracts/identity-verifier/src/test/protocol.rs::the_bound_vault_cannot_be_removed_as_protocol_address`<br>`contracts/identity-registry/src/test/ttl.rs::a_link_whose_ttl_ran_out_still_answers`<br>`contracts/async-vault/src/test/wind_down.rs::a_delisted_holders_worthless_redemption_burns_in_a_wind_down`<br>`contracts/identity-verifier/src/test/faults.rs::a_trapping_issuer_is_unavailable_not_304`<br>`contracts/identity-verifier/src/test/faults.rs::a_topic_with_no_trusted_issuer_is_unavailable`<br>`contracts/identity-verifier/src/test/faults.rs::no_required_topic_is_unavailable`<br>`contracts/identity-verifier/src/test/properties.rs::a_wallet_verifies_exactly_when_the_rule_says` |
| [X5](#x5-escrowed-shares-that-should-come-back) Escrowed shares that should come back | `contracts/async-vault/src/test/share_returns.rs::a_token_pause_stops_trading_but_not_a_share_return`<br>`contracts/async-vault/src/test/share_returns.rs::a_delisted_vault_still_returns_escrowed_shares`<br>`contracts/async-vault/src/test/share_returns.rs::a_return_the_compliance_rules_refuse_stays_escrowed`<br>`contracts/async-vault/src/test/share_returns.rs::a_worthless_exit_the_compliance_rules_refuse_to_return_burns`<br>`contracts/async-vault/src/test/share_returns.rs::a_worthless_exit_burns_like_a_refusal_when_the_compliance_rules_fail`<br>`contracts/async-vault/src/test/share_returns.rs::a_partial_freeze_does_not_stop_a_return`<br>`contracts/async-vault/src/test/wind_down.rs::an_escrowed_redemption_cancelled_in_a_wind_down_joins_the_payout`<br>`contracts/async-vault/src/test/identity_stack.rs::a_verifier_fault_keeps_a_redemption_in_escrow_until_it_is_paid`<br>`contracts/async-vault/src/test/compliance.rs::a_delisted_holder_cannot_cancel_redemption_back_to_shares` |
| [X6](#x6-a-compliance-module-blocks-exits) A compliance module blocks exits | `contracts/async-vault/src/test/compliance.rs::a_module_refusing_burns_does_not_block_a_redemption_claim`<br>`contracts/async-vault/src/test/compliance.rs::a_module_refusing_mints_does_not_block_a_conversion_to_an_exit`<br>`contracts/async-vault/src/test/compliance.rs::a_compliance_module_that_refuses_the_mint_blocks_a_priced_claim`<br>`contracts/async-vault/src/test/share_returns.rs::a_module_refusing_returns_still_blocks_a_cancellation`<br>`contracts/async-vault/src/test/wind_down.rs::a_module_refusing_burns_does_not_block_a_wind_down_claim`<br>`contracts/async-vault/src/test/wind_down.rs::a_module_still_comes_off_through_the_timelock_in_a_wind_down`<br>`contracts/async-vault/src/test/settlement.rs::a_refused_mint_keeps_a_priced_deposit_epoch_open`<br>`contracts/compliance/src/test/exit_rule.rs::a_refusing_module_does_not_stop_a_move_into_the_vault`<br>`contracts/compliance/src/test/exit_rule.rs::a_refusing_module_does_not_stop_a_mint_to_the_vault`<br>`contracts/compliance/src/test/exit_rule.rs::a_refusing_module_does_not_stop_a_burn`<br>`contracts/compliance/src/test/exit_rule.rs::a_refusing_module_still_stops_a_move_to_a_holder`<br>`contracts/compliance/src/test/exit_rule.rs::a_counting_module_sees_moves_into_the_vault`<br>`contracts/compliance/src/test/changes.rs::after_setup_rule_changes_wait_for_the_timelock`<br>`contracts/compliance/src/test/changes.rs::nothing_lands_while_the_vault_is_paused_or_winding_down`<br>`contracts/compliance/src/test/changes.rs::removing_a_module_still_lands_through_the_timelock_during_a_wind_down`<br>`contracts/compliance/src/test/changes.rs::removing_a_module_in_a_wind_down_waits_while_the_vault_is_paused`<br>`contracts/compliance/src/test/exit_rule.rs::a_refusing_module_still_stops_a_mint_to_a_holder`<br>`contracts/compliance/src/test/exit_rule.rs::a_refusing_module_stops_every_move_before_a_vault_is_bound`<br>none: a module that exhausts the budget is not tested, because it is an accepted limit (Known limits, item 1): a test could only show the exit failing. |
| [X7](#x7-escrow-behind-stalled-pricing) Escrow behind stalled pricing | `contracts/async-vault/src/test/cancel.rs::a_sealed_epoch_is_still_cancellable`<br>`contracts/async-vault/src/test/cancel.rs::a_sealed_epoch_cancels_once_the_feed_goes_stale`<br>`contracts/async-vault/src/test/cancel.rs::a_sealed_epoch_cancels_while_the_nav_is_paused`<br>`contracts/async-vault/src/test/cancel.rs::the_pause_never_blocks_a_cancellation`<br>`contracts/async-vault/src/test/notice.rs::the_notice_does_not_reopen_the_cancellation_window`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_sealed_deposit_cancels_when_the_feed_traps`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_sealed_redemption_cancels_when_the_feed_traps`<br>`contracts/async-vault/src/test/oracle_swap.rs::a_feed_that_traps_on_its_state_neither_prices_nor_blocks_a_cancel`<br>`contracts/async-vault/src/test/oracle_swap.rs::both_sides_of_a_sealed_epoch_cancel_when_the_feed_traps_on_its_price`<br>`contracts/async-vault/src/test/oracle_swap.rs::both_sides_of_a_sealed_epoch_cancel_when_the_feed_prices_at_zero_or_less`<br>`contracts/async-vault/src/test/wind_down.rs::an_epoch_sealed_before_the_announcement_is_still_cancellable`<br>`scripts/harness/guards.test.ts::"the deposit can now be cancelled and the asset returns"`<br>`contracts/async-vault/src/test/cancel.rs::an_open_epoch_cancels_with_a_healthy_feed`<br>`contracts/async-vault/src/test/cancel.rs::a_sealed_epoch_cannot_be_cancelled_while_it_can_be_priced`<br>`contracts/async-vault/src/test/cancel.rs::cancellation_reopens_when_the_price_that_closed_it_expires`<br>`contracts/async-vault/src/test/cancel.rs::a_paused_vault_reopens_cancellation_of_an_epoch_it_could_price` |
| [X8](#x8-wind-down) Wind-down | `contracts/async-vault/src/test/wind_down.rs::only_governance_proposes`<br>`contracts/async-vault/src/test/wind_down.rs::governance_proposes_and_anyone_activates_after_the_delay`<br>`contracts/async-vault/src/test/wind_down.rs::governance_cancels_a_proposal_before_activation`<br>`contracts/async-vault/src/test/wind_down.rs::an_active_wind_down_cannot_be_cancelled`<br>`contracts/async-vault/src/test/wind_down.rs::anyone_may_finalise_a_round`<br>`contracts/async-vault/src/test/wind_down.rs::a_round_leaves_priced_liabilities_alone`<br>`contracts/async-vault/src/test/wind_down.rs::uncovered_counts_what_the_rounds_owe`<br>`contracts/async-vault/src/test/wind_down.rs::a_round_claim_waits_rather_than_spend_deposit_escrow`<br>`contracts/async-vault/src/test/wind_down.rs::a_round_claim_passes_when_cover_equals_the_payout`<br>`contracts/async-vault/src/test/wind_down.rs::a_round_claim_that_pays_nothing_needs_no_cover`<br>`contracts/async-vault/src/test/wind_down.rs::the_payouts_never_exceed_what_the_rounds_credited`<br>`contracts/async-vault/src/test/wind_down.rs::multiple_rounds_with_floor_dust_remain_solvent_for_last_claimant`<br>`contracts/async-vault/src/test/wind_down.rs::a_round_of_one_unit_at_the_lowest_price_still_credits_it`<br>`contracts/async-vault/src/test/wind_down.rs::at_the_lowest_price_holders_collect_the_reserve_less_a_unit_each`<br>`contracts/async-vault/src/test/wind_down.rs::the_claimable_view_and_the_claim_fail_alike_at_the_overflow_edge`<br>`contracts/async-vault/src/test/wind_down.rs::the_claimable_view_shows_what_the_claim_then_pays`<br>`contracts/async-vault/src/test/wind_down.rs::the_vault_cannot_claim_against_its_own_escrowed_shares`<br>`contracts/async-vault/src/test/guards.rs::wind_down_delay_elapsed_refuses_before_the_activation_time`<br>`contracts/async-vault/src/test/guards.rs::holder_not_the_vault_refuses_the_vault_itself`<br>`contracts/async-vault/src/test/wind_down.rs::owed_stays_below_the_holder_count_once_every_share_is_surrendered`<br>`contracts/async-vault/src/test/conversions.rs::wind_down_accumulator_never_pays_more_than_it_credits`<br>`contracts/async-vault/src/test/wind_down.rs::a_proposed_wind_down_takes_no_new_deposit`<br>`contracts/async-vault/src/test/wind_down.rs::cancelling_the_proposal_reopens_deposits`<br>`contracts/async-vault/src/test/delisted.rs::a_credit_before_the_first_round_leaves_every_holder_their_share`<br>`contracts/async-vault/src/test/wind_down.rs::a_redemption_that_pays_nothing_returns_no_shares_in_a_wind_down`<br>`contracts/async-vault/src/test/wind_down.rs::a_delisted_holders_worthless_redemption_burns_in_a_wind_down`<br>`contracts/async-vault/src/test/wind_down.rs::shares_sent_to_the_vault_are_refused_so_the_snapshot_counts_holders_only`<br>`contracts/async-vault/src/test/wind_down.rs::a_later_round_needs_the_units_an_earlier_round_left_in_owed`<br>`contracts/async-vault/src/test/wind_down.rs::a_frozen_holder_is_paid_once_a_compliance_holder_granted_in_the_wind_down_lifts_the_freeze`<br>`contracts/share-token/src/test.rs::a_transfer_into_the_vault_is_refused` |
| [X9](#x9-rounding-and-amounts-below-one-share) Rounding and amounts below one share | `contracts/async-vault/src/test/conversions.rs::deposit_and_redeem_round_trip_never_manufactures_assets`<br>`contracts/async-vault/src/test/conversions.rs::conversion_rounds_down_in_the_vaults_favour`<br>`contracts/async-vault/src/test/settlement.rs::the_last_redemption_claim_clears_the_cash_remainder_and_says_so_once`<br>`contracts/async-vault/src/test/settlement.rs::a_zero_share_refund_is_paid_once_its_epochs_redemptions_settle`<br>`contracts/async-vault/src/test/settlement.rs::each_remainder_leaves_once_whichever_side_settles_last`<br>`contracts/async-vault/src/test/settlement.rs::a_settled_epoch_leaves_no_remainder_in_the_totals`<br>`contracts/async-vault/src/test/settlement.rs::a_total_that_would_go_below_zero_fails_loudly`<br>`contracts/async-vault/src/test/deposit.rs::a_deposit_below_one_share_is_refunded_at_claim`<br>`contracts/async-vault/src/test/deposit.rs::a_refund_after_pricing_leaves_the_priced_total_unchanged`<br>`contracts/async-vault/src/test/cancel.rs::a_dust_refund_never_takes_committed_money`<br>`contracts/async-vault/src/test/wind_down.rs::a_zero_share_refund_is_refused_once_a_round_has_taken_the_reserve`<br>`contracts/async-vault/src/test/conversions.rs::conversion_arithmetic_holds_its_rounding_direction`<br>`contracts/async-vault/src/test/conversions.rs::redeem_and_deposit_round_trip_never_manufactures_shares`<br>`contracts/async-vault/src/test/conversions.rs::deposit_floor_is_strictly_tight`<br>`contracts/async-vault/src/test/settlement.rs::a_refused_mint_keeps_a_priced_deposit_epoch_open` |
| [X10](#x10-the-deposit-assets-issuer-freezes-or-claws-back-the-vaults-cash) The deposit asset's issuer freezes or claws back the vault's cash | `contracts/async-vault/src/test/clawback.rs::a_cancellation_the_balance_cannot_cover_is_refused_by_name`<br>`contracts/async-vault/src/test/clawback.rs::cancellations_are_paid_in_the_order_they_come_while_the_balance_lasts`<br>`contracts/async-vault/src/test/clawback.rs::no_deposit_is_taken_while_the_balance_is_below_the_escrow`<br>`contracts/async-vault/src/test/clawback.rs::a_priced_redemption_waits_while_the_issuer_has_taken_the_escrow`<br>`contracts/async-vault/src/test/clawback.rs::a_refund_below_one_share_waits_while_the_issuer_has_taken_the_escrow`<br>`contracts/async-vault/src/test/clawback.rs::nothing_goes_to_the_custodian_while_the_issuer_has_taken_the_escrow`<br>`contracts/async-vault/src/test/clawback.rs::pricing_ignores_a_shortfall_and_mints_the_full_deposit`<br>`contracts/async-vault/src/test/clawback.rs::a_frozen_vault_balance_holds_every_cash_exit_until_it_lifts`<br>`contracts/async-vault/src/test/multi_epoch.rs::a_claim_waits_until_the_reserve_covers_it`<br>`contracts/async-vault/src/test/wind_down.rs::uncovered_counts_what_the_rounds_owe`<br>`contracts/async-vault/src/test/wind_down.rs::a_round_claim_waits_rather_than_spend_deposit_escrow`<br>`scripts/harness/lib/mainnet.test.ts::"a real deploy prints the flags before its first transaction, records them, and refuses on none"`<br>`scripts/harness/lib/mainnet.test.ts::"an issuer with no account stops a real deploy and is listed in a dry run"` |
| [X11](#x11-storage-that-expires) Storage that expires | `contracts/async-vault/src/test/ttl.rs::any_vault_read_restores_the_instance_ttl`<br>`contracts/async-vault/src/test/ttl.rs::a_pending_request_still_claims_after_most_of_a_month`<br>`contracts/async-vault/src/test/ttl.rs::a_request_still_claims_after_its_entries_archive`<br>`contracts/async-vault/src/test/ttl.rs::an_open_request_still_cancels_after_its_entry_archives`<br>`crates/strata-storage/src/test.rs::reading_a_decayed_entry_restores_the_full_ttl`<br>`crates/strata-timelock/src/test/queue.rs::a_change_whose_entry_ttl_ran_out_still_lands`<br>`contracts/share-token/src/test_ttl.rs::a_freeze_still_holds_after_its_entry_expires`<br>`contracts/share-token/src/test_ttl.rs::a_partial_freeze_still_holds_after_its_entry_expires`<br>`contracts/identity-registry/src/test/ttl.rs::a_link_whose_ttl_ran_out_still_answers`<br>`contracts/identity-registry/src/test/ttl.rs::a_veto_whose_ttl_ran_out_still_refuses_onboarding`<br>`contracts/claim-issuer/src/test.rs::a_revoked_claim_stays_refused_after_its_marker_ttl_runs_out`<br>`contracts/claim-issuer/src/test.rs::an_invalidated_claim_stays_refused_after_the_cutoff_ttl_runs_out`<br>`contracts/investor-identity/src/test.rs::reading_a_claim_extends_the_instance`<br>`contracts/claim-topics/src/test/ttl.rs::reading_the_topics_and_issuers_extends_the_instance`<br>none: a restore on the network is not tested, because the Rust tests run no network: the test environment reads a lapsed entry with its value. |
| [X12](#x12-resource-limits-contention-and-griefing) Resource limits, contention and griefing | `contracts/async-vault/src/test/deposit_cap.rs::cancellation_frees_capacity`<br>`contracts/async-vault/src/test/cancel.rs::the_same_investor_can_request_again_after_cancelling`<br>none: the cost of a call and contention between calls in one ledger are not tested, because both depend on the network's fees and load, which the test environment does not model. |
| [X13](#x13-an-upgrade-cannot-read-what-the-vault-stored) An upgrade cannot read what the vault stored | `contracts/async-vault/src/test/upgrade.rs::applying_a_wasm_change_replaces_the_code` (`upgrade_wasm`)<br>`contracts/async-vault/src/test/upgrade.rs::the_token_upgrades_under_live_balances_and_open_requests` (`upgrade_wasm`)<br>`contracts/async-vault/src/test/upgrade.rs::the_vault_upgrades_under_open_requests_and_a_proposed_wind_down` (`upgrade_wasm`)<br>`contracts/nav-oracle/src/test/governance.rs::the_oracle_upgrades_under_a_live_valuation` (`upgrade_wasm`)<br>none: a vault upgrade over entries stored in another shape is not tested, because no release changes a stored type in place: this one is deployed fresh. |
| [X14](#x14-a-call-made-in-a-holders-name) A call made in a holder's name | `contracts/async-vault/src/test/deposit.rs::request_deposit_needs_the_investor_authorisation`<br>`contracts/async-vault/src/test/deposit.rs::one_investor_signature_covers_the_request_and_the_transfer`<br>`contracts/async-vault/src/test/deposit.rs::claiming_needs_the_investor_authorisation`<br>`contracts/async-vault/src/test/redeem.rs::request_redeem_needs_the_holder_authorisation`<br>`contracts/async-vault/src/test/signatures.rs::cancel_deposit_asks_the_holder_for_one_signature`<br>`contracts/async-vault/src/test/signatures.rs::cancel_redeem_asks_the_holder_for_one_signature`<br>`contracts/async-vault/src/test/signatures.rs::claim_redeem_asks_the_holder_for_one_signature`<br>`contracts/async-vault/src/test/signatures.rs::claim_wind_down_asks_the_holder_for_one_signature`<br>`contracts/async-vault/src/test/wind_down.rs::the_vault_cannot_claim_against_its_own_escrowed_shares` |

## Known limits

These are decided, and stated as they stand:

1. A compliance module that runs the transaction out of budget or resource
   limits can still block a redemption request or a covered exit, and removing
   it waits for the timelock; the exit rule ignores only a module's refusal or
   failure (X6).
2. A stopped manager holds exits at a price back until the open epoch has run
   the minimum epoch duration, then anyone seals; with none set, holders wait
   until governance replaces the manager (R8).
3. A broken claim issuer holds priced deposits and refuses new deposits until
   it is fixed or replaced through the timelock; a fault never converts or
   burns a position. Removing it alone leaves a topic with no issuer, still a
   fault, or refuses the holders who relied on it (R15). Governance trusts
   only issuers deployed straight from the kit's issuer Wasm, because an
   executable reference passes the code check once and its owner can swap the
   code later.
4. The vault's constructor is the only check on who holds which role, for four
   pairs; later grants and the other contracts' roles are not checked (R5). The
   share token does refuse a legal transfer or recovery signed by one account
   as both compliance and admin (R10). The checks are being redesigned so that
   a deployment may choose to run every role from one key, which the
   constructor's four refusals forbid today at construction.
5. No test signs through a relayer: the kit runs none, and whoever sends a
   transaction pays its fee (R4).
6. The testnet deployment in the README runs `tranche-3` at `fedb336` and the
   mainnet reference deployment runs `c253604` (same `contracts/` and `crates/`
   as `f669377`); a later change reaches either only through another redeploy
   ([Scope](#scope)).
7. A clawback of the vault's cash by the asset's issuer is a loss of the fund
   that the vault does not assign. While it lasts, the vault refuses by name
   what its balance cannot cover: `EscrowNotCovered` for cancellations and new
   deposits, `ClaimNotCovered` for claims, a wind-down claim included (X10).
8. Wallet recovery is not offered: a lost wallet's shares move by a legal
   transfer, and the investor onboards a new wallet with a new identity (R10).
9. An investor's identity contract that nobody verifies or changes archives,
   and the next transaction that needs it restores it: `npm run extend` keeps
   the identity Wasm alive, not the identities (X11).
10. Governance may also be the guardian: the vault's constructor allows it, so
    one account can then pause the vault and lift the pause (R5).
11. A frozen holder waits in a wind-down: `claim_wind_down` refuses it
    (`Frozen`), and its slice stays owed until a `compliance` holder lifts the
    freeze. During a wind-down a new `compliance` holder lands only through
    the timelock (R9, X3).
12. A redemption priced at zero assets and claimed during a wind-down burns
    its shares and pays nothing, and no wind-down round credits them: the
    snapshot leaves escrowed shares out (X4, X8).
13. No release ships a migration, so a release that changes a stored type
    needs one written for it. This release is deployed fresh: the vault and
    the share token are never upgraded in place over an earlier release, and
    the oracle only through the recovery in O11 (X13).
14. Any verifier not bound to this vault, from outside the kit or a kit
    verifier bound to another vault, can stop accepting the vault after the
    swap checked it: the swap asks only whether it accepts the vault then.
    Redemption requests and conversions to an exit then wait until it
    accepts the vault again; `health().identity_ready` is false from the
    moment such a verifier lands, unless it comes from outside the kit and
    itself answers that it is ready. The kit's verifier bound to this vault always
    accepts it (R11).

## What has no test yet

The [matrix](#threat-to-test-matrix) shows these gaps under their threats:

- Each authority's signers and thresholds, read on the network: the deploy
  creates no multisig account; `npm run multisig -- verify` reads them, and
  the mainnet deploy refuses unless all but governance pass (R4).
- A privileged call sent through a relayer: dropped, since the kit runs no
  relayer (R4).
- Role separation after construction and across contracts, which nothing
  checks yet (R5).
- The cost of a call, and contention between calls in one ledger (X12).
- A compliance module that runs an exit out of budget (X6), and an issuer whose
  code is swapped through an executable reference after it is trusted (R15).
- A vault upgrade over requests, positions or queued changes stored in an
  earlier shape (X13).
- Alerts on large price moves, on `LatestCleared` and on the report after it
  (O2, O8), which belong to the [monitoring plan](./MONITORING_PLAN.md).
- The events of the kit's own `LatestCleared`, `NavPausedSet`, `Deployed`,
  `DepositCapUpdated`, `NoticeSet`, `WindDownDelaySet` and `VaultBound`, and
  of the wind-down ([Repudiation](#repudiation)).

## Out of scope

The quality of the KYC behind each claim; the data and method behind each
valuation; the custodian's operations and solvency; the deposit asset's issuer
beyond X10; how the authorities keep and rotate their keys; who hosts a
frontend, and how; external compliance and identity contracts beyond the checks
in R11; OpenZeppelin's libraries and the Stellar network itself.
