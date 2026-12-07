# Testing

Where the tests are that cover storage, TTL and host behaviour. Every contract
test runs against the in-memory Soroban `Env`, so the host's storage, auth,
ledger and event rules are the real ones, not mocks.

## Running them

```sh
nix develop -c cargo test
```

`cargo test` and `cargo clippy` need no extra variable.
`SOROBAN_SDK_BUILD_SYSTEM_SUPPORTS_SPEC_SHAKING_V2=1` matters only when `cargo`
itself builds a contract for the Wasm target (see [AGENTS.md](../AGENTS.md)).
The tests that upgrade the vault, the share token, the oracle and the feed to
a real WASM build run only with `--features upgrade_wasm`, after seven
builds: the share token, the oracle, the feed, and a probe build of the
token, of the oracle, of the vault and of the feed, each a stand-in for its
next version. Inside `nix develop`:

```sh
stellar contract build --package share-token
stellar contract build --package nav-oracle
stellar contract build --package sep40-feed
CARGO_TARGET_DIR=target/upgrade-probe stellar contract build --package share-token --features upgrade_probe
CARGO_TARGET_DIR=target/upgrade-probe stellar contract build --package nav-oracle --features upgrade_probe
CARGO_TARGET_DIR=target/upgrade-probe stellar contract build --package async-vault --features upgrade_probe
CARGO_TARGET_DIR=target/upgrade-probe stellar contract build --package sep40-feed --features upgrade_probe
cargo test -p async-vault -p nav-oracle -p sep40-feed --features upgrade_wasm with_wasm
```

CI runs the same command and then `scripts/ci/check-tests-ran.sh`, which fails
the step unless all three `with_wasm` modules ran a passing test, because a
filter that matches nothing makes `cargo test` pass.

The `short_wind_down` feature builds a vault whose wind-down minimum is zero,
for a local harness only; its WASM carries the meta entry `build = short
wind-down; local tests only`. Check that it compiles with
`cargo check -p async-vault --features short_wind_down`. Do not run the test
suite under it: tests that subtract from the minimum assume seven days.

CI also runs three checks that fail on any finding. Run them before pushing,
inside `nix develop`:

```sh
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo deny --locked check
```

`deny.toml` lists the allowed licences and every ignored advisory with its
reason.

## Kit-spec invariants

This table maps each invariant in
[section 1 of the kit spec](./kit-spec.md#1-protocol-invariants--testable-properties)
to the tests that check it. A test is named `file::test`, where the file is one
the Tests column links; where two linked files share a name, the crate comes
first, as in `claim_topics::changes::test`. "(property)" marks a property test:
it checks a rule over random inputs. † marks the three property tests added
before launch, for the oracle, the share token and the identity stack. Each one
runs random sequences of calls to its contracts. It compares every outcome with
a model of the rules, written in the test, and checks the invariants after
every call. Each `cargo test` runs 64 sequences on the oracle, 24 on the share
token and 16 on the identity stack. To run more, set `PROPTEST_CASES`; this
runs each of the three 1,000 times:

```sh
PROPTEST_CASES=1000 cargo test --locked -p nav-oracle -p share-token -p identity-verifier properties
```

| Invariant | Tests | Key test names |
| --- | --- | --- |
| 1. Escrow stays, only free reserve moves: nothing goes to the custodian beyond the free reserve; while the vault holds less than it owes, it pays by class and refuses the rest by name | [`contracts/async-vault/src/test/treasury.rs`](../contracts/async-vault/src/test/treasury.rs), [`cancel.rs`](../contracts/async-vault/src/test/cancel.rs), [`multi_epoch.rs`](../contracts/async-vault/src/test/multi_epoch.rs), [`guards.rs`](../contracts/async-vault/src/test/guards.rs), [`clawback.rs`](../contracts/async-vault/src/test/clawback.rs), [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs) | `treasury::assets_owed_to_a_priced_redemption_cannot_be_deployed`, `cancel::refundable_escrow_is_not_free_reserve`, `multi_epoch::the_treasury_cannot_deploy_while_anything_is_uncovered`, `guards::within_free_reserve_refuses_more_than_the_free_reserve`, `clawback::nothing_goes_to_the_custodian_while_the_issuer_has_taken_the_escrow`, `clawback::a_cancellation_the_balance_cannot_cover_is_refused_by_name`, `clawback::cancellations_are_paid_in_the_order_they_come_while_the_balance_lasts`, `clawback::no_deposit_is_taken_while_the_balance_is_below_the_escrow`, `clawback::a_priced_redemption_waits_while_the_issuer_has_taken_the_escrow`, `clawback::a_refund_below_one_share_waits_while_the_issuer_has_taken_the_escrow`, `clawback::pricing_ignores_a_shortfall_and_mints_the_full_deposit`, `wind_down::uncovered_counts_what_the_rounds_owe` |
| 2. Notice period respected | [`contracts/async-vault/src/test/notice.rs`](../contracts/async-vault/src/test/notice.rs), [`timing.rs`](../contracts/async-vault/src/test/timing.rs) | `notice::an_epoch_cannot_be_priced_inside_its_notice`, `notice::it_is_priced_once_the_notice_elapses`, `notice::a_later_notice_does_not_move_an_epoch_that_closed`, `notice::an_epoch_whose_notice_would_end_past_the_clock_stays_open`, `timing::standard_priceable_at_never_precedes_the_close` (property), `timing::standard_a_longer_notice_never_prices_sooner` (property), `timing::standard_check_accepts_exactly_when_both_rules_hold` (property) |
| 3. Post-close valuation timing: an epoch is priced only by a report accepted at or after its close; the oracle stamps acceptance itself and stores the earlier of the reporter's expiry and acceptance plus `freshness_duration` | [`contracts/async-vault/src/test/oracle_pricing.rs`](../contracts/async-vault/src/test/oracle_pricing.rs), [`contracts/nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs), [`properties.rs`](../contracts/nav-oracle/src/test/properties.rs) | `oracle_pricing::an_epoch_is_not_priced_against_a_valuation_older_than_its_close`, `oracle_pricing::a_valuation_taken_in_the_closing_ledger_prices_the_epoch`, `oracle_pricing::a_valuation_that_lands_after_the_close_prices_the_epoch`, `oracle::attest_stamps_its_own_timestamp`, `oracle::a_reporter_expiry_past_the_window_is_cut_to_the_window`, `properties::every_accepted_report_meets_the_rules` † |
| 4. Covered claims always pay: a vault pause, a stale or paused feed and a delisting stop no covered claim; a zero-asset claim returns or burns the shares, and only the verifier's answers 304 and 321 burn them; the kit's verifier answers `Unavailable` for a fault, for no required topic and for a required topic with no trusted issuer | [`contracts/async-vault/src/test/controls.rs`](../contracts/async-vault/src/test/controls.rs), [`oracle_pricing.rs`](../contracts/async-vault/src/test/oracle_pricing.rs), [`compliance.rs`](../contracts/async-vault/src/test/compliance.rs), [`settlement.rs`](../contracts/async-vault/src/test/settlement.rs), [`share_returns.rs`](../contracts/async-vault/src/test/share_returns.rs), [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs), [`contracts/identity-verifier/src/test/faults.rs`](../contracts/identity-verifier/src/test/faults.rs), [`properties.rs`](../contracts/identity-verifier/src/test/properties.rs) | `controls::a_paused_vault_still_pays_redemptions`, `oracle_pricing::a_priced_redemption_still_pays_while_the_nav_is_paused`, `oracle_pricing::a_priced_redemption_still_pays_once_the_feed_goes_stale`, `compliance::a_delisted_holder_can_still_claim_their_exit`, `compliance::a_verifier_that_stops_accepting_the_vault_still_pays_claims_and_cancellations`, `compliance::a_frozen_holder_is_paid_only_after_the_freeze_lifts`, `settlement::a_zero_asset_redemption_the_holder_cannot_take_back_burns_and_settles`, `share_returns::a_worthless_exit_the_compliance_rules_refuse_to_return_burns`, `share_returns::a_worthless_exit_burns_for_a_holder_with_no_identity`, `share_returns::a_worthless_exit_waits_while_the_verifier_cannot_answer`, `share_returns::a_worthless_exit_waits_while_the_verifier_fails_with_any_other_code`, `share_returns::a_worthless_exit_burns_like_a_refusal_when_the_compliance_rules_fail`, `wind_down::a_delisted_holders_worthless_redemption_burns_in_a_wind_down`, `faults::a_trapping_issuer_is_unavailable_not_304`, `faults::a_topic_with_no_trusted_issuer_is_unavailable`, `faults::no_required_topic_is_unavailable`, `properties::a_wallet_verifies_exactly_when_the_rule_says` † |
| 5. A vault pause never traps an investor: deposits stop; redemption requests, claims and cancellations go on | [`contracts/async-vault/src/test/controls.rs`](../contracts/async-vault/src/test/controls.rs), [`cancel.rs`](../contracts/async-vault/src/test/cancel.rs) | `controls::a_paused_vault_takes_no_deposits`, `controls::a_paused_vault_still_takes_redeem_requests`, `controls::a_paused_vault_still_lets_investors_claim`, `controls::a_paused_vault_still_pays_redemptions`, `cancel::the_pause_never_blocks_a_cancellation`, `cancel::a_paused_vault_reopens_cancellation_of_an_epoch_it_could_price` |
| 6. Single-step atomic cancellation, open exactly while the vault could not price the epoch; the oracle reads a report as valid only while it is stored, unexpired and in the band, and the NAV is not paused | [`contracts/async-vault/src/test/cancel.rs`](../contracts/async-vault/src/test/cancel.rs), [`oracle_swap.rs`](../contracts/async-vault/src/test/oracle_swap.rs), [`share_returns.rs`](../contracts/async-vault/src/test/share_returns.rs), [`compliance.rs`](../contracts/async-vault/src/test/compliance.rs), [`identity_stack.rs`](../contracts/async-vault/src/test/identity_stack.rs), [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs), [`contracts/nav-oracle/src/test/properties.rs`](../contracts/nav-oracle/src/test/properties.rs) | `cancel::an_open_epoch_cancels_with_a_healthy_feed`, `cancel::a_sealed_epoch_cannot_be_cancelled_while_it_can_be_priced`, `cancel::cancellation_reopens_when_the_price_that_closed_it_expires`, `cancel::a_sealed_epoch_cancels_while_the_nav_is_paused`, `cancel::a_sealed_epoch_cancels_once_the_feed_goes_stale`, `cancel::a_paused_vault_reopens_cancellation_of_an_epoch_it_could_price`, `cancel::a_priced_epoch_is_not_cancellable`, `oracle_swap::a_sealed_deposit_cancels_when_the_feed_traps`, `oracle_swap::both_sides_of_a_sealed_epoch_cancel_when_the_feed_prices_at_zero_or_less`, `share_returns::a_token_pause_stops_trading_but_not_a_share_return`, `share_returns::a_delisted_vault_still_returns_escrowed_shares`, `compliance::a_delisted_holder_cannot_cancel_redemption_back_to_shares`, `share_returns::a_return_the_compliance_rules_refuse_stays_escrowed`, `identity_stack::a_verifier_fault_keeps_a_redemption_in_escrow_until_it_is_paid`, `compliance::a_frozen_holder_is_paid_only_after_the_freeze_lifts`, `wind_down::an_escrowed_redemption_cancelled_in_a_wind_down_joins_the_payout`, `properties::every_accepted_report_meets_the_rules` † |
| 7. Directional rounding and no value created; each side of an epoch releases its remainder once | [`contracts/async-vault/src/test/conversions.rs`](../contracts/async-vault/src/test/conversions.rs), [`settlement.rs`](../contracts/async-vault/src/test/settlement.rs), [`deposit.rs`](../contracts/async-vault/src/test/deposit.rs), [`cancel.rs`](../contracts/async-vault/src/test/cancel.rs), [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs), [`identity_stack.rs`](../contracts/async-vault/src/test/identity_stack.rs) | `conversions::conversion_arithmetic_holds_its_rounding_direction` (property), `conversions::deposit_and_redeem_round_trip_never_manufactures_assets` (property), `conversions::redeem_and_deposit_round_trip_never_manufactures_shares` (property), `conversions::deposit_floor_is_strictly_tight` (property), `settlement::a_settled_epoch_leaves_no_remainder_in_the_totals` (property), `settlement::each_remainder_leaves_once_whichever_side_settles_last`, `settlement::a_total_that_would_go_below_zero_fails_loudly`, `settlement::a_refused_mint_keeps_a_priced_deposit_epoch_open`, `identity_stack::a_verifier_fault_holds_a_priced_deposit_claim_open`, `deposit::a_deposit_below_one_share_is_refunded_at_claim`, `cancel::a_dust_refund_never_takes_committed_money`, `wind_down::a_zero_share_refund_is_refused_once_a_round_has_taken_the_reserve`, `settlement::a_zero_share_refund_is_paid_once_its_epochs_redemptions_settle` |
| 8. Bounded governance timelocks, on the vault: delays within bounds and never below the notice; setup closes once, only when the wiring is complete; a change waits its eta, paused time does not count, nothing moves in a wind-down, one code change at a time, and the admin never renounces | [`contracts/async-vault/src/test/upgrade.rs`](../contracts/async-vault/src/test/upgrade.rs), [`governance.rs`](../contracts/async-vault/src/test/governance.rs), [`setup.rs`](../contracts/async-vault/src/test/setup.rs), [`sealing.rs`](../contracts/async-vault/src/test/sealing.rs), [`controls.rs`](../contracts/async-vault/src/test/controls.rs), [`guards.rs`](../contracts/async-vault/src/test/guards.rs), [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs), [`crates/strata-timelock/src/test/schedule.rs`](../crates/strata-timelock/src/test/schedule.rs) | `upgrade::a_delay_below_the_minimum_is_refused`, `upgrade::a_delay_above_the_maximum_is_refused`, `upgrade::a_delay_below_the_standing_notice_is_refused`, `upgrade::applying_a_delay_change_checks_the_notice_again`, `governance::a_wind_down_delay_below_the_minimum_cannot_be_proposed`, `guards::wind_down_delay_in_bounds_refuses_a_delay_outside_the_bounds`, `wind_down::the_delay_cannot_exceed_the_maximum`, `setup::every_wiring_step_is_checked_before_setup_finishes`, `setup::setup_never_finishes_twice`, `setup::setup_cannot_finish_while_a_hand_over_is_pending`, `governance::grants_and_manager_revokes_wait_for_the_timelock`, `governance::the_custodian_changes_through_the_timelock`, `governance::raising_the_notice_is_instant_and_lowering_waits`, `sealing::the_minimum_stays_between_one_and_thirty_days`, `sealing::after_setup_the_minimum_changes_only_through_the_timelock`, `upgrade::applying_before_the_eta_is_refused`, `governance::a_change_shorter_than_a_raised_notice_never_lands`, `upgrade::a_pause_freezes_the_upgrade_timelock_clock`, `upgrade::applying_while_paused_is_refused`, `governance::nothing_timelocked_moves_during_a_wind_down_a_manager_revoke_included`, `upgrade::a_second_code_change_while_one_stands_is_refused`, `controls::governance_cannot_renounce_itself_out_of_the_vault`, `schedule::the_eta_never_comes_before_proposal_plus_delay` (property) |
| 8. On the share token: changes wait on the vault's clock, a wind-down lets only a `compliance` grant through, the last `compliance` holder cannot renounce, and a swap must fit the vault when proposed and when applied | [`contracts/share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs), [`test.rs`](../contracts/share-token/src/test.rs) | `test_governance::a_grant_lands_one_vault_delay_after_it_was_proposed`, `test_governance::a_vault_pause_moves_the_eta_and_holds_the_change`, `test_governance::nothing_is_proposed_or_applied_while_the_vault_winds_down`, `test_governance::a_compliance_grant_lands_through_the_timelock_during_a_wind_down`, `test::the_last_compliance_holder_cannot_renounce`, `test::the_admin_cannot_renounce_itself_out_of_the_token`, `test_governance::rules_that_stop_qualifying_are_never_installed`, `test_governance::a_verifier_that_stops_accepting_the_vault_is_never_installed` |
| 8. On the oracle: only a shorter `freshness_duration` is instant after setup; the NAV pause and the clear stay instant; after a clear the next report waits the cooldown within the cleared price's caps and the governance delay otherwise | [`contracts/nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs), [`oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs), [`properties.rs`](../contracts/nav-oracle/src/test/properties.rs) | `governance::only_a_shorter_freshness_window_is_instant`, `governance::a_loosened_config_lands_through_the_timelock`, `governance::a_vault_pause_moves_the_eta_and_holds_the_change`, `governance::the_nav_pause_and_clearing_stay_instant_after_setup`, `governance::a_jump_after_a_clear_waits_one_delay`, `governance::a_price_within_the_caps_waits_the_cooldown_after_a_clear`, `governance::a_clear_during_setup_does_not_make_the_first_report_wait`, `governance::a_vault_pause_does_not_stretch_the_wait_after_a_clear`, `oracle::the_oracle_admin_cannot_renounce_itself_away`, `properties::every_accepted_report_meets_the_rules` † |
| 8. On the compliance contract and the identity contracts: changes wait on the vault's clock once each setup closes; a wind-down lets through only removing a module, a topic, a trusted issuer or a protocol address; delisting and lifting a veto stay instant | [`contracts/compliance/src/test/changes.rs`](../contracts/compliance/src/test/changes.rs), [`contracts/claim-topics/src/test/changes.rs`](../contracts/claim-topics/src/test/changes.rs), [`contracts/identity-verifier/src/test/changes.rs`](../contracts/identity-verifier/src/test/changes.rs), [`contracts/identity-registry/src/test/changes.rs`](../contracts/identity-registry/src/test/changes.rs), [`platform.rs`](../contracts/identity-registry/src/test/platform.rs) | `compliance::changes::after_setup_rule_changes_wait_for_the_timelock`, `compliance::changes::nothing_lands_while_the_vault_is_paused_or_winding_down`, `compliance::changes::removing_a_module_still_lands_through_the_timelock_during_a_wind_down`, `claim_topics::changes::setup_calls_act_at_once_then_need_the_timelock`, `identity_verifier::changes::setup_calls_act_at_once_then_need_the_timelock`, `identity_registry::changes::setup_calls_act_at_once_then_need_the_timelock`, `identity_verifier::changes::a_vault_pause_pushes_the_change_back`, `claim_topics::changes::a_wind_down_refuses_all_but_removals`, `identity_verifier::changes::a_wind_down_refuses_all_but_removals`, `identity_registry::changes::a_wind_down_refuses_every_change`, `compliance::changes::removing_a_module_in_a_wind_down_waits_while_the_vault_is_paused`, `claim_topics::changes::a_removal_in_a_wind_down_waits_while_the_vault_is_paused`, `identity_verifier::changes::a_removal_in_a_wind_down_waits_while_the_vault_is_paused`, `platform::delisting_and_lifting_act_at_once_during_a_wind_down` |
| 9. Wind-down pro-rata solvency: the rounds never pay more than they credited, and the snapshot counts holders' shares only | [`contracts/async-vault/src/test/wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs), [`conversions.rs`](../contracts/async-vault/src/test/conversions.rs), [`delisted.rs`](../contracts/async-vault/src/test/delisted.rs), [`contracts/share-token/src/test_properties.rs`](../contracts/share-token/src/test_properties.rs) | `wind_down::the_payouts_never_exceed_what_the_rounds_credited`, `wind_down::multiple_rounds_with_floor_dust_remain_solvent_for_last_claimant`, `wind_down::owed_stays_below_the_holder_count_once_every_share_is_surrendered` (property), `conversions::wind_down_accumulator_never_pays_more_than_it_credits` (property), `wind_down::a_round_of_one_unit_at_the_lowest_price_still_credits_it`, `wind_down::at_the_lowest_price_holders_collect_the_reserve_less_a_unit_each`, `wind_down::an_active_wind_down_cannot_be_cancelled`, `wind_down::the_claimable_view_and_the_claim_fail_alike_at_the_overflow_edge`, `wind_down::a_round_claim_waits_rather_than_spend_deposit_escrow`, `wind_down::the_vault_cannot_claim_against_its_own_escrowed_shares`, `wind_down::a_proposed_wind_down_takes_no_new_deposit`, `wind_down::cancelling_the_proposal_reopens_deposits`, `delisted::a_credit_before_the_first_round_leaves_every_holder_their_share`, `wind_down::a_redemption_that_pays_nothing_returns_no_shares_in_a_wind_down`, `wind_down::shares_sent_to_the_vault_are_refused_so_the_snapshot_counts_holders_only`, `wind_down::a_later_round_needs_the_units_an_earlier_round_left_in_owed`, `wind_down::a_frozen_holder_is_paid_once_a_compliance_holder_granted_in_the_wind_down_lifts_the_freeze`, `test_properties::supply_and_freezes_hold_over_any_sequence` † |
| 10. Compliance modules never stop an exit: a refusal is ignored on a move into the bound vault, a mint to it and every burn, and every other move still stops at a refusal; only the vault burns | [`contracts/compliance/src/test/exit_rule.rs`](../contracts/compliance/src/test/exit_rule.rs), [`contracts/async-vault/src/test/compliance.rs`](../contracts/async-vault/src/test/compliance.rs), [`share_returns.rs`](../contracts/async-vault/src/test/share_returns.rs), [`wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs), [`contracts/share-token/src/test_properties.rs`](../contracts/share-token/src/test_properties.rs) | `exit_rule::a_refusing_module_does_not_stop_a_move_into_the_vault`, `exit_rule::a_refusing_module_does_not_stop_a_mint_to_the_vault`, `exit_rule::a_refusing_module_does_not_stop_a_burn`, `exit_rule::a_counting_module_sees_moves_into_the_vault`, `exit_rule::a_refusing_module_still_stops_a_move_to_a_holder`, `exit_rule::a_refusing_module_still_stops_a_mint_to_a_holder`, `exit_rule::a_refusing_module_stops_every_move_before_a_vault_is_bound`, `compliance::a_module_refusing_burns_does_not_block_a_redemption_claim`, `compliance::a_module_refusing_mints_does_not_block_a_conversion_to_an_exit`, `share_returns::a_module_refusing_returns_still_blocks_a_cancellation`, `wind_down::a_module_refusing_burns_does_not_block_a_wind_down_claim`, `wind_down::a_module_still_comes_off_through_the_timelock_in_a_wind_down`, `test_properties::supply_and_freezes_hold_over_any_sequence` † (the clause "only the vault burns"; the test registers no module) |

The kit spec states two more rules outside section 1, one for the share token
and one for the identity stack. Their tests are below.

| Rule | Tests | Key test names |
| --- | --- | --- |
| The share token ([transfer modes](./kit-spec.md#transfer-modes), [authorities](./kit-spec.md#authority-capabilities--anti-capabilities)): the supply equals the sum of the balances; no frozen amount exceeds its balance; a transfer between holders needs both listed and neither frozen, never moves frozen shares, and `transfer_from` refuses a frozen spender; only the vault, as sole `manager`, mints and burns | [`contracts/share-token/src/test.rs`](../contracts/share-token/src/test.rs), [`test_properties.rs`](../contracts/share-token/src/test_properties.rs), [`contracts/async-vault/src/test/compliance.rs`](../contracts/async-vault/src/test/compliance.rs) | `test::unauthorized_caller_cannot_mint`, `test::unauthorized_caller_cannot_burn`, `test::a_burn_lowers_the_supply_by_the_amount_burned`, `test::a_frozen_spender_cannot_spend_an_allowance`, `test::a_transfer_into_the_vault_is_refused`, `compliance::a_frozen_or_delisted_holder_cannot_transfer_shares`, `compliance::rules_with_no_modules_accept_any_pair_yet_the_token_still_checks_both_sides`, `test_properties::supply_and_freezes_hold_over_any_sequence` † |
| The identity stack ([authorities](./kit-spec.md#authority-capabilities--anti-capabilities)): a wallet verifies exactly when it is registered, not vetoed, and holds for every required topic a valid claim (not expired, revoked or invalidated) from an issuer trusted for that topic, signed by a key that issuer allows; no wallet is linked while its claims fail, or under an identity it does not own, and a vetoed wallet is not linked again until the veto lifts | [`contracts/identity-verifier/src/test/verification.rs`](../contracts/identity-verifier/src/test/verification.rs), [`properties.rs`](../contracts/identity-verifier/src/test/properties.rs), [`contracts/identity-registry/src/test/onboarding.rs`](../contracts/identity-registry/src/test/onboarding.rs), [`platform.rs`](../contracts/identity-registry/src/test/platform.rs) | `verification::a_holder_with_valid_claims_for_every_topic_is_verified`, `verification::an_invalidated_claim_is_refused_with_304`, `onboarding::onboarding_reverts_when_the_verifier_refuses`, `onboarding::attach_needs_the_identity_owner`, `platform::compliance_cannot_list_a_wallet_under_another_wallets_identity`, `platform::removal_vetoes_and_a_vetoed_wallet_cannot_onboard_or_attach`, `properties::a_wallet_verifies_exactly_when_the_rule_says` † |

## Storage and TTL

The contracts read and write through the shared helpers in
[`crates/strata-storage`](../crates/strata-storage/src/lib.rs). A write extends the entry to
30 days; a read that finds the entry extends it again once it has fallen more
than a day short. The instance follows the same rule. The
[TTL policy](./kit-spec.md#5-storage-lifetime-ttl-policy) says what each
contract extends, who pays, and how to restore an archived one.

| Behaviour | Tests | Key test names |
| --- | --- | --- |
| Persistent entries round-trip and get the full TTL on write | [`crates/strata-storage/src/test.rs`](../crates/strata-storage/src/test.rs) | `persistent_round_trips`, `writing_sets_the_full_ttl` |
| A read restores a decayed entry; a missing entry is not created | [`crates/strata-storage/src/test.rs`](../crates/strata-storage/src/test.rs) | `reading_a_decayed_entry_restores_the_full_ttl`, `reading_a_missing_entry_creates_nothing` |
| Instance writes and reads extend the contract instance | [`crates/strata-storage/src/test.rs`](../crates/strata-storage/src/test.rs) | `instance_writes_bump_the_instance`, `reading_the_instance_restores_its_ttl` |
| The share token, the compliance contract and the identity verifier, registry and topics contract extend their own instance on every call that does work; the topics contract also does on the read of its topics and issuers that every verification makes | [`contracts/share-token/src/test.rs`](../contracts/share-token/src/test.rs), [`contracts/share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs), [`contracts/compliance/src/test.rs`](../contracts/compliance/src/test.rs), [`contracts/compliance/src/test/changes.rs`](../contracts/compliance/src/test/changes.rs), [`contracts/identity-verifier/src/test/`](../contracts/identity-verifier/src/test/), [`contracts/identity-registry/src/test/changes.rs`](../contracts/identity-registry/src/test/changes.rs), [`contracts/claim-topics/src/test/changes.rs`](../contracts/claim-topics/src/test/changes.rs), [`contracts/claim-topics/src/test/ttl.rs`](../contracts/claim-topics/src/test/ttl.rs) | `a_transfer_restores_the_instance_ttl`, `the_vaults_mint_burn_and_escrow_restore_the_instance_ttl`, `every_admin_call_restores_the_instance_ttl`, `the_hooks_a_token_calls_after_moving_shares_restore_the_instance_ttl`, `verifying_restores_the_instance_ttl`, `every_call_restores_the_instance_ttl`, `reading_the_topics_and_issuers_extends_the_instance` |
| The identity contracts give each new entry its full TTL and renew it when read: a registry link and veto, a protocol address on the verifier, a topic and a trusted issuer on the topics contract, during setup and through the timelock; reading a claim renews an investor identity's instance | [`contracts/identity-registry/src/test/ttl.rs`](../contracts/identity-registry/src/test/ttl.rs), [`contracts/identity-verifier/src/test/ttl.rs`](../contracts/identity-verifier/src/test/ttl.rs), [`contracts/claim-topics/src/test/ttl.rs`](../contracts/claim-topics/src/test/ttl.rs), [`contracts/investor-identity/src/test.rs`](../contracts/investor-identity/src/test.rs) | `a_link_is_written_with_the_full_ttl`, `reading_a_veto_restores_the_full_ttl`, `a_protocol_address_added_through_the_timelock_gets_the_full_ttl`, `verifying_a_protocol_address_renews_its_entry`, `a_topic_added_during_setup_gets_the_full_ttl`, `an_issuer_added_through_the_timelock_gets_the_full_ttl`, `reading_a_claim_extends_the_instance` |
| Vault requests and epochs are written with the full TTL | [`contracts/async-vault/src/test/ttl.rs`](../contracts/async-vault/src/test/ttl.rs) | `a_request_and_its_epoch_are_written_with_the_full_ttl`, `a_redemption_request_is_written_with_the_full_ttl` |
| Reading a vault request, epoch or the instance restores its TTL | [`contracts/async-vault/src/test/ttl.rs`](../contracts/async-vault/src/test/ttl.rs) | `reading_a_decayed_request_restores_its_full_ttl`, `reading_a_decayed_epoch_restores_its_full_ttl`, `any_vault_read_restores_the_instance_ttl` |
| A request still claims, and a wind-down position still pays, after most of a month | [`contracts/async-vault/src/test/ttl.rs`](../contracts/async-vault/src/test/ttl.rs), [`contracts/async-vault/src/test/wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs) | `a_pending_request_still_claims_after_most_of_a_month`, `a_position_survives_the_ledger_advancing` |
| The oracle's latest valuation keeps a full TTL while it is read | [`contracts/nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs) | `the_latest_valuation_keeps_a_full_ttl_while_it_is_read` |
| The oracle's setup, grant, hand-over and change calls extend its instance | [`contracts/nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs) | `setup_grants_hand_overs_and_changes_restore_the_instance_ttl` |
| The SEP-40 feed extends its instance on a price read and on each governance call | [`contracts/sep40-feed/src/test/quotes.rs`](../contracts/sep40-feed/src/test/quotes.rs), [`contracts/sep40-feed/src/test/timelock.rs`](../contracts/sep40-feed/src/test/timelock.rs) | `a_price_read_restores_the_instance_ttl`, `governance_calls_restore_the_instance_ttl` |
| Every call that writes a share balance, the supply or a freeze gives a new one its full TTL, under testnet's minimum lifetime; so do a deposit claim and the first redemption, through the vault | [`contracts/share-token/src/test_ttl.rs`](../contracts/share-token/src/test_ttl.rs), [`contracts/async-vault/src/test/ttl.rs`](../contracts/async-vault/src/test/ttl.rs) | `a_mint_writes_the_new_balance_with_the_full_ttl`, `the_first_mint_writes_the_supply_with_the_full_ttl`, `an_escrow_writes_the_receiving_balance_with_the_full_ttl`, `a_recovery_writes_the_new_balance_with_the_full_ttl`, `sending_nothing_from_an_empty_account_writes_its_balance_with_the_full_ttl`, `a_partial_freeze_writes_its_entry_with_the_full_ttl`, `the_first_redemption_writes_the_vaults_share_balance_with_the_full_ttl` |
| Every role grant in the vault, the token and the oracle gives the role's entries their full TTL: in the constructor, during setup and through the timelock | [`contracts/share-token/src/test_ttl.rs`](../contracts/share-token/src/test_ttl.rs), [`contracts/async-vault/src/test/ttl.rs`](../contracts/async-vault/src/test/ttl.rs), [`contracts/nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs) | `the_constructor_writes_each_role_with_the_full_ttl`, `a_grant_during_setup_writes_the_role_with_the_full_ttl`, `a_grant_through_the_timelock_writes_the_role_with_the_full_ttl` |
| Binding a token or adding a module gives each new compliance entry its full TTL, under testnet's minimum lifetime: during setup and through the timelock | [`contracts/compliance/src/test/ttl.rs`](../contracts/compliance/src/test/ttl.rs) | `a_binding_during_setup_writes_the_bound_tokens_with_the_full_ttl`, `a_binding_through_the_timelock_writes_the_bound_tokens_with_the_full_ttl`, `a_module_added_during_setup_writes_the_hooks_modules_with_the_full_ttl`, `a_module_added_through_the_timelock_writes_the_hooks_modules_with_the_full_ttl` |
| Under mainnet's longer minimum a new entry starts at that minimum; a balance is first renewed on day 91, a role on day 31 | [`contracts/share-token/src/test_ttl.rs`](../contracts/share-token/src/test_ttl.rs) | `under_mainnets_minimum_a_new_balance_is_first_renewed_on_day_91`, `under_mainnets_minimum_a_new_role_is_first_renewed_on_day_31` |
| An epoch that was never written reads as nothing | [`contracts/async-vault/src/test/constructor.rs`](../contracts/async-vault/src/test/constructor.rs) | `unwritten_epoch_reads_as_none`, `epoch_zero_is_the_absent_id` |

The test `Env` does not archive an entry whose TTL runs out; it still reads it.
So these tests check the TTL numbers the contracts set, not what the network
does once an entry is archived.

The share token's balances, supply and freezes, the compliance contract's
modules and bound tokens, the topics contract's topic and issuer lists, and the
roles of the vault, the token and the oracle, are
stored by the OpenZeppelin Stellar library. It extends an entry when it reads it, not when it
creates it, so the contracts read back each one they create. Without that, a
new entry would start at the network's minimum lifetime. The tests for it set
the ledger's minimum to testnet's 120,960 ledgers; the test `Env` defaults to
4,096. OpenZeppelin never extends the instance, so the token, the compliance
contract and the governed identity contracts extend their own on every call
that does work.

## Authorization

Authorization is tested in two separate layers.

**Who may call (roles).** Each privileged entrypoint is called by an account
that holds the role and by accounts that do not: an unrelated address, or
another authority such as governance calling a manager-only entrypoint. Role
membership is the contract's real state, not a mock. Most of these tests run
with `mock_all_auths`, so every signature is granted and a refusal can only
come from the role check.

**Which signatures a call needs.** A refusal test signs the call as another
account only (`mock_auths`), or clears all signatures with `set_auths(&[])`,
and checks the call fails and changes nothing, which proves the entrypoint
requires the right address to sign. A signature test reads `e.auths()` right
after a call and expects one entry per account the call needs, on that call
only.

The per-entrypoint role matrix, with the refusal test for each, is in
[AUTHORIZATION_MATRIX.md](./AUTHORIZATION_MATRIX.md).

| Behaviour | Tests | Key test names |
| --- | --- | --- |
| Every privileged call asks each account it needs for one signature: an admin call asks the admin once, a role call asks the role holder once, and `legal_transfer` and `recover_balance` ask compliance and the admin once each. `cancel_deposit`, `cancel_redeem`, `claim_redeem` and `claim_wind_down` each refuse an unsigned call and record the holder's signature on a normal one | [`contracts/async-vault/src/test/signatures.rs`](../contracts/async-vault/src/test/signatures.rs), [`contracts/share-token/src/test.rs`](../contracts/share-token/src/test.rs), [`contracts/share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs), [`contracts/nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs), [`contracts/compliance/src/test/changes.rs`](../contracts/compliance/src/test/changes.rs), [`contracts/identity-verifier/src/test.rs`](../contracts/identity-verifier/src/test.rs) | `each_setup_call_asks_the_admin_for_one_signature`, `each_admin_call_after_setup_asks_the_admin_for_one_signature`, `each_admin_call_asks_the_admin_for_one_signature`, `each_role_call_asks_its_holder_for_one_signature`, `a_legal_transfer_or_a_recovery_asks_each_signer_once`, `a_hand_over_asks_each_side_for_one_signature`, `each_hook_asks_the_bound_token_for_one_signature`, `cancel_deposit_asks_the_holder_for_one_signature`, `cancel_redeem_asks_the_holder_for_one_signature`, `claim_redeem_asks_the_holder_for_one_signature`, `claim_wind_down_asks_the_holder_for_one_signature` |
| An account other than the admin cannot pause, unpause or swap the token's rules or verifier, or unpause the vault, even when it signs | [`contracts/async-vault/src/test/controls.rs`](../contracts/async-vault/src/test/controls.rs), [`contracts/share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs) | `a_caller_other_than_the_admin_cannot_unpause_even_when_it_signs`, `a_caller_other_than_the_admin_is_refused_even_when_it_signs` |
| A deposit is one investor signature that covers the vault call and the asset transfer inside it | [`contracts/async-vault/src/test/deposit.rs`](../contracts/async-vault/src/test/deposit.rs) | `one_investor_signature_covers_the_request_and_the_transfer` |
| Investor calls refuse without the investor's signature | [`contracts/async-vault/src/test/deposit.rs`](../contracts/async-vault/src/test/deposit.rs), [`contracts/async-vault/src/test/redeem.rs`](../contracts/async-vault/src/test/redeem.rs) | `request_deposit_needs_the_investor_authorisation`, `claiming_needs_the_investor_authorisation`, `request_redeem_needs_the_holder_authorisation` |
| Role calls refuse without the role holder's signature | [`contracts/async-vault/src/test/epochs.rs`](../contracts/async-vault/src/test/epochs.rs), [`contracts/async-vault/src/test/notice.rs`](../contracts/async-vault/src/test/notice.rs), [`contracts/async-vault/src/test/treasury.rs`](../contracts/async-vault/src/test/treasury.rs), [`contracts/async-vault/src/test/deposit_cap.rs`](../contracts/async-vault/src/test/deposit_cap.rs) | `closing_needs_the_manager_authorisation`, `setting_the_notice_needs_governance_authorisation`, `setting_the_custodian_needs_the_admin_signature`, `unauthorized_caller_rejected` |
| Guardian, governance and upgrade powers stay with their role | [`contracts/async-vault/src/test/controls.rs`](../contracts/async-vault/src/test/controls.rs), [`contracts/async-vault/src/test/upgrade.rs`](../contracts/async-vault/src/test/upgrade.rs), [`contracts/async-vault/src/test/wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs) | `the_guardian_pauses_but_only_governance_unpauses`, `only_governance_proposes_and_cancels`, `only_governance_applies`, `only_governance_sets_the_delay` |
| Roles that must stay separate are refused at deployment | [`contracts/async-vault/src/test/constructor.rs`](../contracts/async-vault/src/test/constructor.rs) | `the_treasury_may_not_also_be_the_guardian`, `compliance_may_not_also_be_governance` |
| Share token: only the right role mints, burns, pauses, freezes or moves shares | [`contracts/share-token/src/test.rs`](../contracts/share-token/src/test.rs) | `unauthorized_caller_cannot_mint`, `unauthorized_caller_cannot_burn`, `unauthorized_caller_cannot_forced_transfer`, `unauthorized_caller_cannot_freeze_or_recover`, `a_batch_call_takes_the_role_of_its_single_call` |
| Share token: compliance moves a holder's shares only with the admin's signature in the same call, never out of or into the vault's address, by order or by transfer, and cannot freeze the vault | [`contracts/share-token/src/test.rs`](../contracts/share-token/src/test.rs) | `compliance_alone_cannot_move_shares`, `one_account_cannot_co_sign_with_itself`, `nothing_leaves_the_vault_address`, `a_transfer_into_the_vault_is_refused`, `a_batch_transfer_into_the_vault_is_refused`, `recovery_needs_the_admin_too`, `the_vault_address_cannot_be_frozen`, `the_vault_address_cannot_be_frozen_in_a_batch` |
| Share token: only the admin binds the vault, finishes setup and runs the timelock | [`contracts/share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs) | `only_the_admin_binds_and_finishes`, `only_the_admin_proposes_cancels_and_applies` |
| Oracle: only the attester posts, only the guardian pauses the NAV | [`contracts/nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs) | `attest_is_role_gated`, `pausing_the_nav_is_limited_to_the_guardian`, `only_admin_can_set_config` |
| Oracle: only the admin binds the vault, finishes setup, runs the timelock and revokes a role | [`contracts/nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs) | `only_the_admin_binds_and_finishes`, `only_the_admin_proposes_cancels_and_applies`, `only_the_admin_revokes_a_role` |
| Compliance contract: only the admin binds the vault, finishes setup, runs the timelock and offers or cancels a hand-over; only the nominee accepts it | [`contracts/compliance/src/test/changes.rs`](../contracts/compliance/src/test/changes.rs) | `only_the_admin_binds_and_finishes`, `only_the_admin_proposes_cancels_and_applies`, `only_the_admin_offers_or_cancels_a_hand_over`, `only_the_nominee_accepts_a_hand_over`, `an_admin_hand_over_cannot_be_accepted_while_the_vault_winds_down` |
| Vault: only the admin finishes setup; after it, the custodian, grants, `manager` revokes, hand-overs and a lower notice or wind-down delay go through the timelock, while revoking the treasury or the guardian stays instant | [`contracts/async-vault/src/test/setup.rs`](../contracts/async-vault/src/test/setup.rs), [`contracts/async-vault/src/test/governance.rs`](../contracts/async-vault/src/test/governance.rs) | `only_governance_finishes_setup`, `the_custodian_changes_through_the_timelock`, `grants_and_manager_revokes_wait_for_the_timelock`, `revoking_treasury_or_guardian_stays_instant`, `only_the_admin_revokes_a_role`, `an_admin_hand_over_cannot_be_accepted_during_a_wind_down`, `cancelling_a_hand_over_stays_open_during_a_wind_down` |
| Identity verifier, registry and topics contract: only the admin binds the vault, finishes setup, runs the timelock and changes protocol addresses, topics and trusted issuers; OpenZeppelin's `operator` must be the admin | [`contracts/identity-verifier/src/test/changes.rs`](../contracts/identity-verifier/src/test/changes.rs), [`contracts/identity-registry/src/test/changes.rs`](../contracts/identity-registry/src/test/changes.rs), [`contracts/claim-topics/src/test/changes.rs`](../contracts/claim-topics/src/test/changes.rs) | `only_the_admin_binds_and_finishes`, `only_the_admin_proposes_cancels_and_applies`, `only_the_admin_changes_protocol_addresses_and_topics`, `only_the_admin_changes_topics`, `each_admin_call_asks_the_admin_for_one_signature` |
| Identity registry: only the compliance authority lists, delists and lifts a veto; only the wallet onboards or attaches itself; a vetoed wallet cannot list itself again | [`contracts/identity-registry/src/test/platform.rs`](../contracts/identity-registry/src/test/platform.rs), [`contracts/identity-registry/src/test/onboarding.rs`](../contracts/identity-registry/src/test/onboarding.rs) | `only_compliance_lists_and_delists`, `only_compliance_lifts_a_veto`, `only_the_wallet_onboards_or_attaches_itself`, `removal_vetoes_and_a_vetoed_wallet_cannot_onboard_or_attach`, `each_compliance_call_asks_the_authority_for_one_signature`, `onboarding_asks_the_investor_for_one_signature` |
| Claim issuer and investor identity: only the owner manages keys and revocations, or adds and removes claims; a claim URI over 256 bytes is refused, also when it comes through onboarding | [`contracts/claim-issuer/src/test.rs`](../contracts/claim-issuer/src/test.rs), [`contracts/investor-identity/src/test.rs`](../contracts/investor-identity/src/test.rs), [`contracts/identity-registry/src/test/onboarding.rs`](../contracts/identity-registry/src/test/onboarding.rs) | `only_the_owner_manages_keys_and_revocations`, `only_the_owner_adds_a_claim`, `only_the_owner_removes_a_claim`, `a_uri_up_to_the_cap_is_stored`, `a_uri_over_the_cap_is_refused`, `onboarding_with_an_overlong_claim_uri_is_refused` |
| SEP-40 feed: no stored admin — only the vault's current governance proposes, cancels and applies a change, read fresh and asked to sign on each call, and that follows a hand-over on the vault at once | [`contracts/sep40-feed/src/test/timelock.rs`](../contracts/sep40-feed/src/test/timelock.rs), [`contracts/sep40-feed/src/test/kit.rs`](../contracts/sep40-feed/src/test/kit.rs) | `only_the_vaults_governance_proposes_cancels_and_applies`, `each_change_call_asks_the_vaults_governance_for_one_signature`, `the_feed_follows_a_governance_hand_over_on_the_vault`, `an_upgrade_is_signed_by_the_kit_vaults_governance` |

## Ledger time and sequence

The vault fixture's `advance` moves the ledger timestamp and sequence together,
so time rules and TTL can be reached in one test.

| Behaviour | Tests | Key test names |
| --- | --- | --- |
| The test clock moves time and sequence | [`contracts/async-vault/src/test/controls.rs`](../contracts/async-vault/src/test/controls.rs) | `the_clock_helper_moves_time_and_sequence` |
| Closing records the ledger time; pricing waits for the notice period | [`contracts/async-vault/src/test/notice.rs`](../contracts/async-vault/src/test/notice.rs) | `closing_records_the_moment_and_the_wait`, `an_epoch_cannot_be_priced_inside_its_notice`, `it_is_priced_once_the_notice_elapses`, `an_epoch_whose_notice_would_end_past_the_clock_stays_open` |
| The manager seals at any time; anyone else once the open epoch has run the minimum epoch duration, counted from the end of setup or the last seal; the minimum stays within 1 to 30 days and, after setup, changes only through the timelock | [`contracts/async-vault/src/test/sealing.rs`](../contracts/async-vault/src/test/sealing.rs) | `an_outsider_seals_once_the_minimum_has_run`, `an_outsider_cannot_seal_before_the_minimum`, `the_manager_seals_before_the_minimum`, `a_raised_minimum_counts_from_the_epochs_start`, `an_upgraded_vault_lets_anyone_seal_a_minimum_after_it_lands` |
| A sealed epoch is never sealed again: pointed back at it, `close_epoch` refuses with `EpochNotOpen` and leaves its record as it was | [`contracts/async-vault/src/test/epochs.rs`](../contracts/async-vault/src/test/epochs.rs) | `a_sealed_epoch_cannot_be_closed_again` |
| A valuation must be newer than the epoch close | [`contracts/async-vault/src/test/oracle_pricing.rs`](../contracts/async-vault/src/test/oracle_pricing.rs) | `an_epoch_is_not_priced_against_a_valuation_older_than_its_close`, `a_valuation_taken_in_the_closing_ledger_prices_the_epoch` |
| Oracle freshness, cooldown and its own timestamp | [`contracts/nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs) | `heartbeat_expiry_makes_it_stale`, `attest_enforces_cooldown_and_deviation`, `attest_stamps_its_own_timestamp`, `a_reporter_expiry_past_the_window_is_cut_to_the_window`, `two_reports_in_one_ledger_are_refused_at_the_shortest_cooldown`, `an_expiry_inside_its_own_cooldown_is_refused`, `an_expiry_exactly_at_the_cooldown_is_accepted`, `a_lapsed_report_is_refreshed_at_once_with_no_cooldown_wait` |
| Upgrade and wind-down timelocks follow the ledger clock | [`contracts/async-vault/src/test/upgrade.rs`](../contracts/async-vault/src/test/upgrade.rs), [`contracts/async-vault/src/test/wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs) | `applying_before_the_eta_is_refused`, `a_pause_freezes_the_upgrade_timelock_clock`, `governance_proposes_and_anyone_activates_after_the_delay`, `a_proposals_eta_matches_the_pending_change_until_a_pause_moves_it` |
| The share token's changes wait on the vault's clock: a vault pause moves the eta, a wind-down refuses them, except a `compliance` grant; the last `compliance` holder cannot renounce, and a frozen holder is paid once a new one lifts the freeze | [`contracts/share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs), [`contracts/share-token/src/test.rs`](../contracts/share-token/src/test.rs), [`contracts/async-vault/src/test/wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs) | `a_grant_lands_one_vault_delay_after_it_was_proposed`, `a_vault_pause_moves_the_eta_and_holds_the_change`, `nothing_is_proposed_or_applied_while_the_vault_winds_down`, `an_admin_hand_over_cannot_be_accepted_while_the_vault_winds_down`, `a_compliance_grant_lands_through_the_timelock_during_a_wind_down`, `a_compliance_grant_proposed_before_the_wind_down_lands_during_it`, `a_paused_vault_still_holds_a_compliance_grant_in_a_wind_down`, `governance_still_revokes_the_last_compliance_holder_at_once`, `the_last_compliance_holder_cannot_renounce`, `a_frozen_holder_is_paid_once_a_compliance_holder_granted_in_the_wind_down_lifts_the_freeze`, `the_proposal_event_carries_the_eta_pending_changes_reports_then` |
| The oracle's changes wait on the vault's clock the same way | [`contracts/nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs) | `a_loosened_config_lands_through_the_timelock`, `a_vault_pause_moves_the_eta_and_holds_the_change`, `nothing_is_proposed_or_applied_while_the_vault_winds_down`, `an_admin_hand_over_cannot_be_accepted_while_the_vault_winds_down` |
| So do the identity contracts' changes once each one's setup is finished: a wind-down lets through only removing a topic or a trusted issuer (topics) and removing a protocol address (verifier), and refuses every registry change; delisting and lifting a veto act at once, during a wind-down too | [`contracts/claim-topics/src/test/changes.rs`](../contracts/claim-topics/src/test/changes.rs), [`contracts/identity-verifier/src/test/changes.rs`](../contracts/identity-verifier/src/test/changes.rs), [`contracts/identity-registry/src/test/changes.rs`](../contracts/identity-registry/src/test/changes.rs), [`contracts/identity-registry/src/test/platform.rs`](../contracts/identity-registry/src/test/platform.rs) | `setup_calls_act_at_once_then_need_the_timelock`, `a_vault_pause_pushes_the_change_back`, `a_wind_down_refuses_all_but_removals`, `a_wind_down_refuses_every_change`, `delisting_and_lifting_act_at_once_during_a_wind_down` |
| So do the compliance contract's module, token-binding and admin changes, once its setup is finished, except removing a module: a wind-down still refuses the rest but lets that one land after the normal delay | [`contracts/compliance/src/test/changes.rs`](../contracts/compliance/src/test/changes.rs) | `after_setup_rule_changes_wait_for_the_timelock`, `a_proposed_binding_lands_after_the_delay`, `a_vault_pause_pushes_the_change_back`, `nothing_lands_while_the_vault_is_paused_or_winding_down`, `removing_a_module_still_lands_through_the_timelock_during_a_wind_down`, `an_admin_hand_over_cannot_be_accepted_while_the_vault_winds_down` |
| The vault's own changes wait on its clock: a raised notice blocks a shorter change, a pause holds one, a wind-down refuses them, and a wind-down waits at least seven days | [`contracts/async-vault/src/test/governance.rs`](../contracts/async-vault/src/test/governance.rs), [`contracts/async-vault/src/test/wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs) | `a_change_shorter_than_a_raised_notice_never_lands`, `a_pending_role_change_lands_after_a_pause`, `nothing_timelocked_moves_during_a_wind_down_a_manager_revoke_included`, `governance_proposes_and_anyone_activates_after_the_delay`, `governance_sets_the_delay_within_the_maximum`, `wind_down.rs::a_delay_below_the_minimum_is_refused`, `an_admin_hand_over_cannot_be_accepted_during_a_wind_down` |
| Timing rules hold for any clock values (property tests) | [`contracts/async-vault/src/test/timing.rs`](../contracts/async-vault/src/test/timing.rs) | `standard_priceable_at_never_precedes_the_close`, `a_notice_that_would_overflow_has_no_end` |

## Events

| Behaviour | Tests | Key test names |
| --- | --- | --- |
| The vault publishes each step of a deposit with its amounts, a cancellation of either side, and a refund for a deposit priced at zero shares | [`contracts/async-vault/src/test/events.rs`](../contracts/async-vault/src/test/events.rs) | `requesting_a_deposit_publishes_the_request`, `closing_an_epoch_publishes_its_totals`, `pricing_an_epoch_publishes_the_share_price`, `claiming_the_last_deposit_publishes_the_shares_paid_and_the_settlement`, `cancelling_a_deposit_publishes_the_cancellation`, `a_deposit_priced_at_zero_shares_publishes_a_refund_not_a_cancellation`, `cancelling_a_redemption_publishes_the_cancellation` |
| A refused call publishes nothing | [`contracts/async-vault/src/test/events.rs`](../contracts/async-vault/src/test/events.rs) | `a_refused_call_publishes_nothing` |
| Each side of an epoch releases its rounding remainder once that side's requests settle, and only once: the cash remainder after the last redemption, the share remainder after the last deposit, whichever order the claims come in and with a later epoch still open (property test, checked after every claim). Each side publishes its own event exactly once, zero included, and `EpochReconciled` follows once, after both. A refund below one share is paid once its epoch's redemptions settle. A zero-asset redemption the holder cannot take back burns and settles; a refused mint keeps only the deposit side open | [`contracts/async-vault/src/test/settlement.rs`](../contracts/async-vault/src/test/settlement.rs) | `the_last_redemption_claim_clears_the_cash_remainder_and_says_so_once`, `an_epoch_with_no_requests_settles_when_it_is_priced`, `the_share_remainder_leaves_once_the_deposits_settle`, `the_cash_remainder_leaves_once_the_redemptions_settle`, `each_remainder_leaves_once_whichever_side_settles_last`, `a_zero_share_refund_is_paid_once_its_epochs_redemptions_settle`, `a_settled_epoch_leaves_no_remainder_in_the_totals`, `a_zero_asset_redemption_the_holder_cannot_take_back_burns_and_settles`, `a_refused_mint_keeps_a_priced_deposit_epoch_open` |
| The oracle publishes the valuation it stored, with its proof reference | [`contracts/nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs) | `attesting_publishes_the_stored_valuation`, `a_proof_uri_at_the_limit_is_stored_and_published` |
| The vault publishes the end of its setup, and an applied change publishes its own event before `ChangeApplied` | [`contracts/async-vault/src/test/setup.rs`](../contracts/async-vault/src/test/setup.rs), [`contracts/async-vault/src/test/governance.rs`](../contracts/async-vault/src/test/governance.rs) | `finishing_setup_publishes_it`, `applying_a_custodian_change_publishes_both_events` |
| The identity registry publishes each link, removal, veto and lifted veto with the account as a topic; the verifier publishes each real protocol address change | [`contracts/identity-registry/src/test/onboarding.rs`](../contracts/identity-registry/src/test/onboarding.rs), [`contracts/identity-registry/src/test/platform.rs`](../contracts/identity-registry/src/test/platform.rs), [`contracts/identity-verifier/src/test/protocol.rs`](../contracts/identity-verifier/src/test/protocol.rs) | `onboarding_deploys_the_identity_adds_claims_and_registers`, `removal_vetoes_and_a_vetoed_wallet_cannot_onboard_or_attach`, `only_compliance_lifts_a_veto`, `binding_the_vault_publishes_it_as_a_protocol_address`, `only_a_real_change_is_published` |

## Calls between contracts

The vault tests deploy the real share token, compliance contract and oracle,
plus a Stellar Asset Contract for the deposit asset. For the identity check
most of them use a simple allowlist verifier from the test-only crate
`crates/allowlist-verifier`, which is never deployed; `identity_stack.rs` runs
the vault on the real identity contracts instead, with an issuer whose code
can be made to trap. The
fixture wires them as the deploy does, finishes the vault's setup, then posts
an opening report and moves the clock one second on, so deposits are taken and
the next sealed epoch is not priced by that report. `setup_unfinished()` and
`miswired(…)` leave the setup open.

| Behaviour | Tests | Key test names |
| --- | --- | --- |
| Deposit asset (Stellar Asset Contract) moves in and out | [`contracts/async-vault/src/test/deposit.rs`](../contracts/async-vault/src/test/deposit.rs), [`contracts/async-vault/src/test/treasury.rs`](../contracts/async-vault/src/test/treasury.rs), [`contracts/async-vault/src/test/clawback.rs`](../contracts/async-vault/src/test/clawback.rs) | `request_deposit_updates_epoch_and_user_state`, `capital_makes_the_round_trip_to_the_custodian`, `a_cancellation_the_balance_cannot_cover_is_refused_by_name` |
| The vault mints and burns shares through its role on the share token | [`contracts/async-vault/src/test/constructor.rs`](../contracts/async-vault/src/test/constructor.rs), [`contracts/async-vault/src/test/redeem.rs`](../contracts/async-vault/src/test/redeem.rs) | `the_vault_holds_the_manager_role_on_the_share_token`, `claim_redeem_pays_assets_and_burns_the_shares` |
| The vault checks the identity verifier at request; the share token checks it on mint and transfer | [`contracts/async-vault/src/test/compliance.rs`](../contracts/async-vault/src/test/compliance.rs), [`contracts/share-token/src/test.rs`](../contracts/share-token/src/test.rs) | `an_investor_who_was_never_allowlisted_is_refused_before_any_cash_moves`, `a_frozen_or_delisted_holder_cannot_transfer_shares`, `manager_mints_to_allowlisted_account` |
| The vault checks the receiver's freeze and identity itself, then returns escrowed shares as the token's `manager`, and the compliance modules judge that move; neither its own listing nor the token pause stops a return. A zero-asset redemption claim burns the shares instead when the holder is delisted or the return fails, and always in a wind-down. A verifier that fails instead of answering fails the claim and moves nothing, and only the verifier codes 304 and 321 count as an answer; a compliance module that fails burns the shares, as one that refuses does | [`contracts/async-vault/src/test/share_returns.rs`](../contracts/async-vault/src/test/share_returns.rs), [`contracts/async-vault/src/test/cancel.rs`](../contracts/async-vault/src/test/cancel.rs), [`contracts/async-vault/src/test/wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs) | `a_delisted_vault_still_returns_escrowed_shares`, `a_token_pause_stops_trading_but_not_a_share_return`, `a_return_the_compliance_rules_refuse_stays_escrowed`, `a_worthless_exit_the_compliance_rules_refuse_to_return_burns`, `a_worthless_exit_burns_for_a_holder_with_no_identity`, `a_worthless_exit_waits_while_the_verifier_cannot_answer`, `a_worthless_exit_waits_while_the_verifier_fails_with_any_other_code`, `a_worthless_exit_burns_like_a_refusal_when_the_compliance_rules_fail`, `a_delisted_holders_redemption_that_pays_nothing_settles_without_waiting`, `a_delisted_holders_worthless_redemption_burns_in_a_wind_down` |
| The vault reads the oracle and refuses a stale or paused feed, one that traps, or one that answers a share price of zero or less; each of these leaves sealed requests cancellable, and a feed whose `state()` still answers `Valid` still takes deposits | [`contracts/async-vault/src/test/oracle_pricing.rs`](../contracts/async-vault/src/test/oracle_pricing.rs), [`contracts/async-vault/src/test/deposit.rs`](../contracts/async-vault/src/test/deposit.rs), [`contracts/async-vault/src/test/oracle_swap.rs`](../contracts/async-vault/src/test/oracle_swap.rs) | `the_epoch_is_priced_at_the_attestation`, `fulfill_is_rejected_once_the_feed_goes_stale`, `fulfill_is_rejected_while_the_nav_is_paused`, `a_deposit_is_refused_while_the_feed_is_stale`, `a_deposit_is_refused_while_the_nav_is_paused`, `a_deposit_is_refused_before_the_first_report`, `a_feed_that_traps_on_its_attestation_refuses_fulfilment`, `a_feed_that_traps_on_its_price_refuses_fulfilment`, `a_feed_that_traps_on_its_state_neither_prices_nor_blocks_a_cancel`, `a_feed_that_traps_on_its_state_refuses_a_deposit_request`, `a_sealed_deposit_cancels_when_the_feed_traps`, `a_sealed_redemption_cancels_when_the_feed_traps`, `a_deposit_still_lands_and_can_leave_when_the_feed_traps`, `both_sides_of_a_sealed_epoch_cancel_when_the_feed_traps_on_its_price`, `both_sides_of_a_sealed_epoch_cancel_when_the_feed_prices_at_zero_or_less`, `a_feed_that_prices_at_zero_or_less_refuses_fulfilment` |
| A priced, covered claim pays while the NAV is paused or the feed is stale: the claim never reads the oracle | [`contracts/async-vault/src/test/oracle_pricing.rs`](../contracts/async-vault/src/test/oracle_pricing.rs) | `a_priced_redemption_still_pays_while_the_nav_is_paused`, `a_priced_redemption_still_pays_once_the_feed_goes_stale`, `a_priced_deposit_still_claims_while_the_nav_is_paused` |
| The vault finishes setup only once the token and the oracle report it with their own setup closed, it is the token's only `manager`, the token has no shares outstanding, it passes the identity check, the token's verifier reports the identity stack ready under the vault's governance, its address is not frozen, the token is bound to compliance (which runs on this vault's clock with its setup closed unless it is an external module that does not answer `VaultBinding`) and governance administers that compliance contract, the asset has the token's decimals, the asset, token, oracle and vault have four different addresses, the oracle answers as a feed, a custodian other than the vault is set, and the vault's own books are empty (the first epoch, with no deposit or redemption booked in it, nothing committed, and no shares owed or to burn). `health()` reports each check, and before setup finishes the vault takes no request and moves no epoch. `health().min_epoch_duration_set` also shows whether governance has set a minimum epoch duration, whether at setup or after | [`contracts/async-vault/src/test/setup.rs`](../contracts/async-vault/src/test/setup.rs), [`contracts/async-vault/src/test/health.rs`](../contracts/async-vault/src/test/health.rs) | `every_wiring_step_is_checked_before_setup_finishes`, `each_missing_wiring_step_shows_in_its_own_flag`, `a_token_that_cannot_answer_fails_its_checks_instead_of_trapping`, `a_compliance_contract_from_outside_the_kit_is_accepted`, `a_compliance_contract_from_outside_the_kit_needs_governance_as_its_admin`, `finish_setup_needs_the_identity_stack_ready`, `finish_setup_needs_compliance_governed_by_governance`, `a_deposit_before_setup_finishes_is_refused`, `a_redemption_before_setup_finishes_is_refused`, `no_epoch_is_sealed_or_priced_before_setup_finishes`, `a_redemption_planted_during_setup_never_reaches_a_depositor`, `setup_finishes_after_cash_is_funded_during_it`, `setup_cannot_finish_while_a_hand_over_is_pending`, `a_vault_with_no_minimum_set_is_reported`, `setting_the_minimum_during_setup_clears_the_flag` |
| On the real identity stack, a verifier fault refuses a deposit request, holds a priced deposit's claim open until the issuer is fixed, still refunds a deposit worth no shares and keeps a redemption in escrow until it is paid; in a wind-down it surrenders the deposit. An expired claim still converts a priced deposit, and a redemption request goes through whatever the registry holds for the vault | [`contracts/async-vault/src/test/identity_stack.rs`](../contracts/async-vault/src/test/identity_stack.rs) | `the_vault_runs_on_the_production_stack`, `a_verifier_fault_lets_no_one_in`, `a_verifier_fault_holds_a_priced_deposit_claim_open`, `a_verifier_fault_still_refunds_a_deposit_worth_no_shares`, `a_verifier_fault_keeps_a_redemption_in_escrow_until_it_is_paid`, `a_verifier_fault_in_a_wind_down_surrenders_the_deposit`, `a_kyc_refusal_still_converts_a_priced_deposit`, `a_redemption_request_works_whatever_the_vault_listing` |
| The verifier answers verified, refused or failed: an issuer that traps or is missing, a signature that fails at check time, a failing registry, topics contract or identity, a required topic with no trusted issuer, and no required topic read as `Unavailable`, never 304; only a kit issuer refusal code from the issuer, or `ClaimNotFound` from the identity, is a no; a refusing topic wins over a failing one | [`contracts/identity-verifier/src/test/faults.rs`](../contracts/identity-verifier/src/test/faults.rs), [`contracts/identity-verifier/src/test/verification.rs`](../contracts/identity-verifier/src/test/verification.rs) | `a_trapping_issuer_is_unavailable_not_304`, `a_missing_issuer_contract_is_unavailable`, `a_signature_failing_at_check_time_is_unavailable`, `every_kit_refusal_code_is_a_no`, `any_other_issuer_error_is_unavailable`, `one_failing_and_one_refusing_issuer_is_unavailable`, `a_refusing_topic_wins_over_a_failing_one`, `the_host_reports_each_issuer_fault_as_one_generic_error`, `a_topic_with_no_trusted_issuer_is_unavailable`, `no_required_topic_is_unavailable`, `an_issuer_refusal_code_from_any_other_contract_is_unavailable`, `a_topics_only_issuer_moved_to_other_topics_leaves_it_unavailable`, `an_invalidated_claim_is_refused_with_304` |
| The registry asks the verifier's `check_claims` before it links a wallet, and the verifier never calls the registry back; onboarding works through the real registry and verifier, and one identity serves two registries | [`contracts/identity-verifier/src/test/verification.rs`](../contracts/identity-verifier/src/test/verification.rs), [`contracts/identity-registry/src/test/onboarding.rs`](../contracts/identity-registry/src/test/onboarding.rs) | `onboarding_through_the_registry_with_this_verifier`, `check_claims_never_calls_the_registry`, `onboarding_reverts_when_the_verifier_refuses`, `one_identity_serves_two_registries` |
| The topics contract trusts only issuers running the kit issuer's code, and an identity is linked only if it runs the kit identity code, with its code hash pinned | [`contracts/claim-topics/src/test/issuer_code.rs`](../contracts/claim-topics/src/test/issuer_code.rs), [`contracts/identity-registry/src/test/onboarding.rs`](../contracts/identity-registry/src/test/onboarding.rs) | `a_trusted_issuer_must_run_the_kit_issuer_code`, `new_issuer_code_lands_through_the_timelock`, `attach_needs_the_kit_identity_code`, `an_identity_whose_code_changed_is_not_found` |
| The exit rule: the compliance contract still calls every module, but ignores a refusal on a move into the vault, a mint to it and a burn, and rolls back only the refusing module's own changes; a move or a mint to a holder still stops at a refusal. From the vault's side, a module refusing burns or the conversion's mint blocks no claim, and one refusing a return still blocks the cancellation | [`contracts/compliance/src/test/exit_rule.rs`](../contracts/compliance/src/test/exit_rule.rs), [`contracts/async-vault/src/test/compliance.rs`](../contracts/async-vault/src/test/compliance.rs), [`contracts/async-vault/src/test/share_returns.rs`](../contracts/async-vault/src/test/share_returns.rs), [`contracts/async-vault/src/test/wind_down.rs`](../contracts/async-vault/src/test/wind_down.rs) | `a_refusing_module_does_not_stop_a_move_into_the_vault`, `a_refusing_module_does_not_stop_a_mint_to_the_vault`, `a_refusing_module_does_not_stop_a_burn`, `a_refusing_module_still_stops_a_move_to_a_holder`, `a_counting_module_sees_moves_into_the_vault`, `a_module_refusing_burns_does_not_block_a_redemption_claim`, `a_module_refusing_mints_does_not_block_a_conversion_to_an_exit`, `a_module_refusing_returns_still_blocks_a_cancellation`, `a_module_refusing_burns_does_not_block_a_wind_down_claim` |
| The vault is never its own custodian: the direct setter, during setup and after, and a `Custodian` change, when proposed and when applied, refuse it with `InvalidCustodian` | [`contracts/async-vault/src/test/treasury.rs`](../contracts/async-vault/src/test/treasury.rs), [`contracts/async-vault/src/test/governance.rs`](../contracts/async-vault/src/test/governance.rs), [`contracts/async-vault/src/test/guards.rs`](../contracts/async-vault/src/test/guards.rs) | `setting_the_vault_as_its_own_custodian_is_refused`, `a_custodian_change_to_the_vault_is_refused_when_proposed_and_when_applied`, `custodian_not_the_vault_refuses_the_vault_itself` |
| The share token swaps to new compliance rules only if they list the token and, when they answer `vault()` and `setup_open()`, run on the vault's clock with their setup closed (`ComplianceNotBound`); as at setup, rules that do not answer them count as an external module and are accepted. It swaps to a new verifier only if the verifier accepts the vault (`VerifierRefusesVault`). Both are checked when proposed and again when applied; rules that do not answer `linked_tokens` and a verifier that does not answer are refused | [`contracts/share-token/src/test_governance.rs`](../contracts/share-token/src/test_governance.rs), [`contracts/share-token/src/test_guards.rs`](../contracts/share-token/src/test_guards.rs), [`contracts/async-vault/src/test/compliance.rs`](../contracts/async-vault/src/test/compliance.rs) | `rules_off_this_vaults_clock_or_without_the_token_are_never_proposed`, `rules_that_stop_qualifying_are_never_installed`, `rules_from_outside_the_kit_are_installed_while_they_list_the_token`, `rules_that_stop_answering_a_binding_view_are_installed_as_external`, `a_verifier_that_refuses_the_vault_or_cannot_answer_is_never_proposed`, `a_verifier_that_stops_accepting_the_vault_is_never_installed`, `applied_rule_and_verifier_changes_take_effect`, `an_unbound_compliance_swap_is_refused_and_every_move_goes_on` |
| Upgrading replaces the vault's code and migrates once; an upgrade under an open epoch, a priced redemption, a queued change and a proposed wind-down keeps them, and the new code pays, prices and winds down from them | [`contracts/async-vault/src/test/upgrade.rs`](../contracts/async-vault/src/test/upgrade.rs) (needs `upgrade_wasm`) | `applying_a_wasm_change_replaces_the_code`, `the_vault_upgrades_under_open_requests_and_a_proposed_wind_down` |
| The share token upgrades through the vault's timelock under live balances, an open deposit and an open redemption, and migrates once; called directly, `upgrade` does not exist | [`contracts/async-vault/src/test/upgrade.rs`](../contracts/async-vault/src/test/upgrade.rs) (needs `upgrade_wasm`) | `the_token_upgrades_under_live_balances_and_open_requests`, `the_token_exposes_no_immediate_upgrade` |
| The oracle upgrades through the vault's timelock under a live valuation, keeps its config, roles and vault, and migrates once; called directly, `upgrade` does not exist | [`contracts/nav-oracle/src/test/governance.rs`](../contracts/nav-oracle/src/test/governance.rs) (needs `upgrade_wasm`) | `the_oracle_upgrades_under_a_live_valuation`, `the_oracle_exposes_no_immediate_upgrade` |
| An oracle upgraded in place cannot read a report an earlier release stored; pausing the NAV, clearing the report and lifting the pause let the attester post a new one | [`contracts/nav-oracle/src/test/oracle.rs`](../contracts/nav-oracle/src/test/oracle.rs) | `a_report_of_the_earlier_shape_is_cleared_and_replaced` |
| The SEP-40 feed reads the vault's asset, share token, wind-down state and oracle on every quote, so a failing read anywhere in that chain gives no price rather than a stale one, and it follows an oracle swap without any change of its own | [`contracts/sep40-feed/src/test/quotes.rs`](../contracts/sep40-feed/src/test/quotes.rs), [`contracts/sep40-feed/src/test/kit.rs`](../contracts/sep40-feed/src/test/kit.rs) | `a_failing_read_gives_no_price`, `the_feed_follows_an_oracle_swap`, `the_feed_quotes_a_kit_vault_through_its_oracle` |
| Proposing the feed's upgrade against a real kit vault asks that vault's governance to sign, the same as against the stubs; called directly, `upgrade` does not exist | [`contracts/sep40-feed/src/test/kit.rs`](../contracts/sep40-feed/src/test/kit.rs), [`contracts/sep40-feed/src/test/timelock.rs`](../contracts/sep40-feed/src/test/timelock.rs) (needs `upgrade_wasm`) | `an_upgrade_is_signed_by_the_kit_vaults_governance`, `the_feed_exposes_no_immediate_upgrade` |
| A third-party contract that knows only the `sep40` crate reads a quoted or missing price, an unknown asset, a feed that traps, and a feed address that is not a contract (e.g. an account), always recording exactly one of `PriceRecorded` or `NoPrice`; a feed that uses up the whole budget still fails the call. The harness repeats the quoted-price case against the deployed feed | [`examples/sep40-consumer/src/test.rs`](../examples/sep40-consumer/src/test.rs), [`scripts/harness/sep40-consumer.test.ts`](../scripts/harness/sep40-consumer.test.ts) | `a_quoted_asset_records_its_price`, `a_missing_price_records_no_price`, `an_unknown_asset_records_no_price`, `a_feed_that_fails_records_no_price`, `an_account_address_records_no_price` |

The harness's own attestations, from its tests and `npm run seed`, carry the
SHA-256 of [`docs/evidence/sample-valuation.md`](./evidence/sample-valuation.md),
a sample marked as test data, and a URL to it. By default the URL is the file's
raw copy on `main`, which resolves once the file is on `main`; the hash then
matches only while that copy is unchanged. With `PROOF_URI` pointing at a
release tag's copy, the URL and the hash name the same bytes for good.

## SEP-1 metadata

The `stellar.toml` renderer behind `npm run sep1 -w scripts/harness` turns a
deployment's chain reads and an operator's JSON into the file wallets and
explorers read. See [Asset metadata (SEP-1)](../README.md#asset-metadata-sep-1)
for how to generate and publish it.

| Behaviour | Tests | Key test names |
| --- | --- | --- |
| A full deployment fills every chain field; a deployment with no report yet, or an empty `proof_uri`, leaves `attestation_of_reserve` open with a reason instead of a broken link; a record with no SEP-40 feed omits the feed comment; every operator field is listed as missing when none are supplied; a `symbol()`/`name()` past the SEP-1 length limit stays a placeholder with its reason, exactly at the limit it is kept; the operator can set `code`, `name` and `status`, overriding the chain; a lone surrogate throws, naming the field; an operator JSON that is not an object, has an unknown key, a non-string, empty, or otherwise invalid value (a bad `anchor_asset_type`, a non-`https://` `ORG_URL`, an over-limit `code`/`name`, an unknown `status`) is refused and names the key; the generated file's header carries no "regenerate" instruction; the committed template is exactly what the renderer writes with no inputs at all | [`scripts/harness/lib/stellar-toml.test.ts`](../scripts/harness/lib/stellar-toml.test.ts) | `a full deployment fills every chain field`, `no attestation leaves the proof open`, `no feed omits its comment`, `lists every operator field as missing when none are supplied`, `the generated header carries no deployment instruction`, `an empty proof_uri leaves the attestation open`, `values past SEP-1 limits stay open`, `code and name at the limit are kept, one past it is not`, `the operator can set code, name and status, overriding the chain`, `a lone surrogate throws, naming the field`, `operator values are checked`, `the committed template is the empty render` |
| A real resolver — the one wallets built on the JS SDK use — fetches and parses the rendered file over HTTP, with quotes, backslashes, newlines and U+007F in chain or operator values coming back exactly as given, and every field open when nothing was supplied | [`scripts/harness/lib/stellar-toml.test.ts`](../scripts/harness/lib/stellar-toml.test.ts) | `values are escaped`, `escapes U+007F so the output still parses`, `wallets parse the output` |
| `toSep1Inputs` maps the share token, report (including its expiry) and feed from fake client results, and omits report and feed when the chain has neither; `latestReport` returns no report on a `NoRecord` refusal, throws on any other, and maps an accepted report | [`scripts/harness/lib/sep1-reads.test.ts`](../scripts/harness/lib/sep1-reads.test.ts) | `maps share token, report and feed from fake client results`, `omits report and feed when the chain has neither`, `returns no report when the contract refuses with NoRecord`, `throws on any other refusal`, `maps an accepted report` |
| `SEP1_OPERATOR` resolves against the caller's directory (`INIT_CWD`), not the harness workspace's, and a JSON syntax error names the configured file | [`scripts/harness/lib/sep1-operator.test.ts`](../scripts/harness/lib/sep1-operator.test.ts) | `returns no values when SEP1_OPERATOR is unset`, `resolves a relative path from INIT_CWD, not process.cwd()`, `falls back to process.cwd() without INIT_CWD`, `names the file when its JSON is malformed`, `checks the parsed values the same as a direct call` |

## Contract spec docs and error codes

The contract spec keeps the first 1,024 bytes of each doc and drops the rest
without a warning. Each contract's error codes stay inside the block
`crates/strata-bindings` gives it.

| Behaviour | Tests | Key test names |
| --- | --- | --- |
| Every entrypoint and error variant doc of the six contracts, plus the SEP-40 consumer example, fits in 1,024 bytes | [`crates/strata-bindings/tests/spec_docs.rs`](../crates/strata-bindings/tests/spec_docs.rs) | `every_contract_doc_fits_the_spec` |
| An error enum declared through `error_enum!` compiles only while every code stays in its contract's block | [`crates/strata-bindings/src/errors.rs`](../crates/strata-bindings/src/errors.rs) (doctests) | the in-range example compiles; the out-of-range one fails with `E0080` |
| Every `#[only_role]` string literal matches one of its contract's role constants | [`crates/strata-bindings/tests/role_checks.rs`](../crates/strata-bindings/tests/role_checks.rs) | `every_only_role_literal_matches_its_role_constant` |

## Wind-down on the network

`scripts/harness/wind-down.test.ts` deploys a throwaway vault set on the local
network from a vault built with `--features short_wind_down`. That build drops
the seven-day minimum and carries a `build` meta entry, and is never deployed
elsewhere. The test runs a deposit, a claim, a redeem request, a wind-down, a
round and a claim, then checks that every function in the vault's spec was
called through the generated client's typed methods, so a renamed method or a
changed argument fails the typecheck. The full wind-down logic is tested in
Rust (`contracts/async-vault/src/test/wind_down.rs`), down to a round of one
asset unit at the lowest price the oracle allows
(`a_round_of_one_unit_at_the_lowest_price_still_credits_it`,
`at_the_lowest_price_holders_collect_the_reserve_less_a_unit_each`) and a claim
view that shows what the claim pays and fails where it fails
(`the_claimable_view_shows_what_the_claim_then_pays`,
`the_claimable_view_and_the_claim_fail_alike_at_the_overflow_edge`), and a
claim by the vault against its own escrow, which is refused
(`the_vault_cannot_claim_against_its_own_escrowed_shares`). Every unit a round
credits is paid or still owed, and the vault holds what it owes
(`the_payouts_never_exceed_what_the_rounds_credited`,
`multiple_rounds_with_floor_dust_remain_solvent_for_last_claimant`). The
testnet run is spread over seven days in the Tranche 2 release.

## Configuration matrix

CI runs the end-to-end scenarios on the local network under three named
configurations, defined in
[`scripts/harness/lib/configuration.ts`](../scripts/harness/lib/configuration.ts).
`HARNESS_CONFIGURATION` picks one for the deploy and the scenarios. The harness
refuses any but `default` off the local network, so a testnet or mainnet deploy
always uses the default settings.

| Configuration | Transfers    | Deposit cap     | Notice | Minimum epoch duration | Compliance module     |
| ------------- | ------------ | --------------- | ------ | ---------------------- | --------------------- |
| `default`     | open         | none            | 10 s   | 1 day                  | none                  |
| `capped`      | open         | 500 asset units | 10 s   | 1 day                  | failing, on two hooks |
| `paused`      | token paused | none            | 0 s    | unset                  | failing, on two hooks |

CI runs `capped` and `paused` in the `configurations` job, each with the happy
path and the wind-down scenario. It runs `default` in the `network` job (the
happy path, SEP-40, the app against the deployment, the guards, the wind-down
and the hand-over) and, for `test:queue` after a seed, in the
`configurations` job. The other scenarios stay under `default`:

- `test:guards` expects a minimum epoch duration and a notice above zero.
- `test:sep40` reads the feed, which none of the settings the configurations
  change reaches.
- `test:queue` needs the seed, whose deposits pass the `capped` cap, and its
  moves are the happy path's, which runs under every configuration.
- `test:handover` checks its set against the default settings, the only ones
  a mainnet deploy uses.

The deploy writes the configuration's name into the deployment record
(`configuration` in `deployed.local.json`). A scenario reads it from there and
refuses a record made under another configuration than `HARNESS_CONFIGURATION`
names. `test:guards`, `test:queue` and the seed refuse any record but a
`default` one, and `test:handover`, which deploys its own set, any
`HARNESS_CONFIGURATION` but `default`.

Each entry of the `configurations` job starts its own local network, deploys,
and runs its scenarios. The happy path and the wind-down scenario first check
that the chain shows the configuration: the notice, the minimum epoch
duration, the cap, the token pause and the modules on each hook. A scenario
reads each value from the configuration; none is loosened to pass.

What the kit offers in each dimension, and what covers it:

- **Transfer mode.** The kit has no transfer-mode setting (kit spec
  [Transfer Modes](./kit-spec.md#transfer-modes)). A transfer between holders
  is allowed when both pass the identity verifier, or stopped by the share
  token's pause, which governance sets at once. `paused` pauses the token after
  the deploy. The happy path sends one share base unit from one holder to
  another: it moves under `default`, the failing module stops it under
  `capped`, and the pause refuses it with `EnforcedPause` under `paused`. Under
  all three, deposits, deposit claims, redemption requests and redemption
  claims go through. Under the pause, a frozen holder's transfer is refused by
  the pause, which the token checks first.
- **Deposit cap.** `set_deposit_cap` caps deposited capital: the asset the
  vault holds plus `net_deployed()`, less `committed()`. Under `capped` the
  happy path asks for one base unit more than the room left and is refused
  with `DepositCapExceeded`, then asks for exactly the room left, which is
  taken, and cancels it before it subscribes within the cap.
- **Notice.** From 0 to 30 days, and never above the upgrade delay. The local
  network's default is 10 seconds, twice the oracle cooldown. `paused` sets 0,
  so an epoch is priced as soon as a report lands after its close: under it,
  each scenario fails if the notice holds its first pricing attempt after the
  report. A notice of days is not run: the local network's clock would have
  to wait it out.
- **Minimum epoch duration.** Unset, or 1 to 30 days. Every network deploys
  the 1-day floor; `paused` leaves it unset. The happy path checks that an
  account with no role cannot seal the open epoch: `MinEpochDurationNotElapsed`
  with the minimum set, `Unauthorized` without. That anyone may seal once the
  minimum has run is not run end to end, since it takes a day of ledger time;
  the Rust tests cover it.
- **Compliance modules.** The kit's compliance contract registers no module,
  and the kit ships no module contract: a working module needs a contract
  written for it, which this matrix does not build. What the matrix runs
  without new code is the exit rule. `capped` and `paused` register the set's
  claim topics contract as a module on the `Transferred` and `Destroyed`
  hooks. It has no module interface, so every call to it fails
  (`Error(WasmVm, MissingValue)`). Redemption requests, which move shares into
  the vault, and redemption and wind-down claims, which burn, go through it; a
  transfer between holders fails. It is not on the `Created` hook: a mint to a
  holder would fail too, and no holder could ever hold a share.
- **Wind-down.** The wind-down scenario deploys a set of its own, under the
  same configuration, from a vault built without the seven-day minimum, and
  runs under all three configurations. In a wind-down a cancelled redemption
  is always surrendered: the vault burns the escrowed shares and credits them
  to the holder, so neither the pause nor the failing module holds it. The
  scenario checks that the holder's shares do not come back and that what
  they are owed rises by those shares' part of the rounds.

Three configurations cover the pairs of values that act on the same move:
open transfers with and without a failing module, and the pause with one (the
token checks the pause before any module runs); each restriction with a
wind-down; and a notice of 0 with no minimum epoch duration. The deposit cap
acts only on deposit requests, which no other dimension changes, so it needs
no pair. The full product of these values is not run.

To run an entry on a local network, set the same configuration for the deploy
and for each scenario. Under `default`, run `npm run seed` right after the
deploy, then `test:queue`.

```sh
HARNESS_CONFIGURATION=capped npm run deploy -w scripts/harness
HARNESS_CONFIGURATION=capped npm run test:happy-path -w scripts/harness
HARNESS_CONFIGURATION=capped npm run test:wind-down -w scripts/harness
```

Measured on a laptop against the pinned quickstart image, the deploy and the
scenarios of each entry take about 3 to 5 minutes:

| Configuration | Deploy   | Scenarios                               | Total  |
| ------------- | -------- | --------------------------------------- | ------ |
| `default`     | 74–98 s  | seed 42–51 s, `test:queue` 44–49 s      | ~3 min |
| `capped`      | 75–119 s | happy path 82–97 s, wind-down 103–107 s | ~5 min |
| `paused`      | 75–88 s  | happy path 58–65 s, wind-down 88–98 s   | ~4 min |

CI adds its own set-up to each entry: installing the packages, building the
contracts and starting the network.

## The app against a deployment

`e2e/tests/` checks that the app shell renders. `e2e/live/` runs only when
`E2E_DEPLOYMENT` names a harness deployment record and the app is built
against that deployment's contracts. It reads the chain through the generated
clients, then checks that the investor page shows the same: the share price
and its attestation note, the withdrawable, committed and uncovered figures,
the economic supply and the net deployed, the authorities the vault names,
and the contract ids. It requires a valid report, since the app shows no price
both for an expired report and for a failed read. CI runs it in the `network`
job after `test:sep40`, which leaves a valid report, once the CLI's aliases
point at the harness's set. The tests are grouped under the configuration the
record names.

Nothing that needs a wallet is covered. The app has no test signer, and the
console's surfaces, its health flags and epochs, and the investor's requests
and position show only once a wallet connects. No test signs a transaction
through the app.
